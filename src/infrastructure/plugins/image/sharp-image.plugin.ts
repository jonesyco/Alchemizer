import { writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import sharp, { type Sharp } from 'sharp';
import type { ConversionRequest, ConversionResult, ImageOptions, InputFile, MediaMetadata, ValidationResult, WatermarkPosition } from '../../../core/domain/conversion';
import { invalid, VALID } from '../../../core/domain/conversion';
import { ConversionError } from '../../../core/domain/errors';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import type { PluginModule } from '../../../core/application/plugin-loader';
import { encodeIco } from './ico';

/** Decompression-bomb guard: refuse images over ~268 megapixels (libvips default). */
const MAX_PIXELS = 268_402_689;
const NO_ALPHA = new Set(['jpg', 'bmp']);
const ANIMATED = new Set(['gif', 'webp']);

export async function sharpMetadata(path: string): Promise<MediaMetadata> {
  const m = await sharp(path, { limitInputPixels: MAX_PIXELS }).metadata();
  // EXIF orientations 5–8 are rotated 90°; report what the user will see.
  const swap = (m.orientation ?? 1) >= 5;
  return {
    width: swap ? m.height : m.width,
    height: swap ? m.width : m.height,
    hasAlpha: m.hasAlpha,
    frames: m.pages,
    codec: m.format,
  };
}

export class SharpImagePlugin implements ConverterPlugin {
  readonly id = 'sharp-image';
  readonly name = 'libvips';
  readonly category = 'image' as const;
  readonly supportedInputs = ['jpg', 'png', 'webp', 'avif', 'gif', 'tiff', 'svg'];
  readonly supportedOutputs = ['jpg', 'png', 'webp', 'avif', 'gif', 'tiff', 'ico', 'svg'];
  readonly priority = 70;

  canConvert(from: string, to: string): boolean {
    return !(from === 'svg' && to === 'svg');
  }

  async validate(input: InputFile): Promise<ValidationResult> {
    try {
      const m = await sharp(input.path, { limitInputPixels: false }).metadata();
      if (!m.width || !m.height) return invalid('CORRUPT_INPUT', 'The image has no readable dimensions.');
      if (m.width * m.height > MAX_PIXELS) return invalid('INPUT_TOO_LARGE', `The image is ${m.width}×${m.height}; that exceeds the safe decoding limit.`);
      return VALID;
    } catch (err) {
      return invalid('CORRUPT_INPUT', `The image could not be decoded: ${(err as Error).message}`);
    }
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const opts: ImageOptions = req.options.image ?? {};
    const warnings: string[] = [];
    const to = req.outputFormat;
    const animated = ANIMATED.has(req.input.format) && ANIMATED.has(to);

    ctx.reportProgress(0.1, 'decoding');
    let img = sharp(req.input.path, { animated, limitInputPixels: MAX_PIXELS, failOn: 'error' }).rotate(); // apply EXIF orientation

    if (opts.crop) {
      const { left, top, width, height } = opts.crop;
      if ([left, top, width, height].some((n) => !Number.isInteger(n) || n < 0) || width === 0 || height === 0) {
        throw new ConversionError('INVALID_OPTIONS', 'Crop values must be non-negative whole numbers with a non-zero size.');
      }
      img = img.extract({ left, top, width, height });
    }
    if (opts.width || opts.height) {
      const fit = opts.fit === 'contain' || !opts.fit ? 'inside' : opts.fit;
      img = img.resize({ width: opts.width, height: opts.height, fit, withoutEnlargement: opts.withoutEnlargement ?? false });
    }
    if (NO_ALPHA.has(to)) {
      const meta = await sharp(req.input.path, { limitInputPixels: MAX_PIXELS }).metadata();
      if (meta.hasAlpha) {
        img = img.flatten({ background: opts.background ?? '#ffffff' });
        warnings.push(`Transparency flattened onto ${opts.background ?? 'white'} (${to.toUpperCase()} has no alpha channel).`);
      }
    }
    if (opts.preserveMetadata !== false) img = img.withMetadata();

    if (opts.watermark?.text) {
      // Render the base first so we know final dimensions, then composite text over it.
      const { data, info } = await img.png().toBuffer({ resolveWithObject: true });
      img = sharp(data).composite([{ input: watermarkSvg(opts.watermark, info.width, info.height), gravity: gravityFor(opts.watermark.position) }]);
      if (opts.preserveMetadata !== false) img = img.withMetadata();
    }
    if (ctx.signal.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
    ctx.reportProgress(0.4, 'encoding');

    if (to === 'ico') return this.writeIco(img, req, opts, warnings);
    if (to === 'svg') {
      const { data, info } = await img.png().toBuffer({ resolveWithObject: true });
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${info.width}" height="${info.height}" viewBox="0 0 ${info.width} ${info.height}"><image width="${info.width}" height="${info.height}" href="data:image/png;base64,${data.toString('base64')}"/></svg>`;
      await writeFile(req.outputPath, svg);
      warnings.push('SVG output embeds the raster image; it is not vectorised.');
      return { outputs: [req.outputPath], warnings };
    }

    await applyEncoder(img, to, opts.quality).toFile(req.outputPath);
    ctx.reportProgress(1);
    return { outputs: [req.outputPath], warnings };
  }

  private async writeIco(img: Sharp, req: ConversionRequest, opts: ImageOptions, warnings: string[]): Promise<ConversionResult> {
    const base = await img.png().toBuffer();
    const { width = 256, height = 256 } = await sharp(base).metadata();
    const requested = (opts.icoSizes?.length ? opts.icoSizes : [16, 24, 32, 48, 64, 128, 256]).filter((s) => s >= 1 && s <= 256);
    const largest = Math.max(width, height);
    const sizes = requested.filter((s) => s <= Math.max(largest, 16));
    if (sizes.length < requested.length) warnings.push(`Icon sizes larger than the source (${largest}px) were skipped.`);
    const images = await Promise.all(
      sizes.map(async (size) => ({
        size,
        png: await sharp(base).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer(),
      })),
    );
    await writeFile(req.outputPath, encodeIco(images));
    return { outputs: [req.outputPath], warnings };
  }
}

function applyEncoder(img: Sharp, to: string, quality = 82): Sharp {
  const q = Math.max(1, Math.min(100, Math.round(quality)));
  switch (to) {
    case 'jpg':
      return img.jpeg({ quality: q, mozjpeg: true });
    case 'png':
      return q < 100 ? img.png({ compressionLevel: 9, palette: true, quality: q }) : img.png({ compressionLevel: 9 });
    case 'webp':
      return img.webp({ quality: q, lossless: q === 100 });
    case 'avif':
      return img.avif({ quality: q, effort: 4, lossless: q === 100 });
    case 'gif':
      return img.gif();
    case 'tiff':
      return img.tiff({ compression: q < 100 ? 'jpeg' : 'lzw', quality: q });
    default:
      throw new ConversionError('UNSUPPORTED_FORMAT', `sharp cannot write ${to}`);
  }
}

function gravityFor(pos: WatermarkPosition): string {
  return { 'top-left': 'northwest', 'top-right': 'northeast', 'bottom-left': 'southwest', 'bottom-right': 'southeast', center: 'centre' }[pos];
}

function watermarkSvg(w: NonNullable<ImageOptions['watermark']>, width: number, height: number): Buffer {
  const fontSize = w.fontSize ?? Math.max(12, Math.round(Math.min(width, height) / 20));
  const text = w.text.slice(0, 200).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
  const pad = Math.round(fontSize * 0.6);
  const boxW = Math.min(width, Math.round(text.length * fontSize * 0.62) + pad * 2);
  const boxH = Math.min(height, fontSize + pad * 2);
  const opacity = Math.max(0, Math.min(1, w.opacity));
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${boxW}" height="${boxH}">` +
      `<text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" font-family="sans-serif" font-size="${fontSize}" ` +
      `fill="white" fill-opacity="${opacity}" stroke="black" stroke-opacity="${opacity * 0.5}" stroke-width="${Math.max(1, fontSize / 24)}">${text}</text></svg>`,
  );
}

export const sharpImageModule: PluginModule = {
  id: 'sharp-image',
  name: 'sharp / libvips',
  description: 'JPEG, PNG, WebP, AVIF, GIF, TIFF, SVG input; ICO and SVG output. Resize, crop, quality, watermark, metadata, transparency.',
  async load() {
    // libvips spawns its own thread pool per operation; share cores across parallel jobs.
    sharp.concurrency(Math.max(1, Math.floor(availableParallelism() / 2)));
    sharp.cache({ memory: 64, files: 0, items: 100 });
    const notes: string[] = [];
    if (!sharp.format.heif.input.fileSuffix?.includes('.heic')) notes.push('HEIC decoding is not in the bundled libvips (patent-encumbered HEVC); install ImageMagick for HEIC.');
    return { plugins: [new SharpImagePlugin()], notes };
  },
};
