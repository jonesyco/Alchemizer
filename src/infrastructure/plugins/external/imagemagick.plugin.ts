import { readdir } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { ConversionRequest, ConversionResult, InputFile, ValidationResult } from '../../../core/domain/conversion';
import { invalid, VALID } from '../../../core/domain/conversion';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import type { PluginModule } from '../../../core/application/plugin-loader';
import type { ProcessRunner } from '../../../core/application/ports';
import { assertExitOk } from '../../process/node-process-runner';

/**
 * ImageMagick fills the formats libvips can't legally or practically ship:
 * HEIC (via libheif + HEVC) and camera RAW (via libraw). Lower priority than
 * sharp for everything else.
 */
export class ImageMagickPlugin implements ConverterPlugin {
  readonly id = 'imagemagick';
  readonly name = 'ImageMagick';
  readonly category = 'image' as const;
  readonly supportedInputs: string[];
  readonly supportedOutputs: string[];
  readonly priority = 40;

  constructor(private readonly runner: ProcessRunner, private readonly magick: string, readable: string[], writable: string[]) {
    this.supportedInputs = readable;
    this.supportedOutputs = writable;
  }

  canConvert(from: string, to: string): boolean {
    return from !== to;
  }

  async validate(input: InputFile, signal?: AbortSignal): Promise<ValidationResult> {
    const r = await this.runner.run(this.magick, ['identify', '-ping', '-format', '%w %h\n', input.path], { signal, timeoutMs: 60_000 });
    return r.code === 0 && /^\d+ \d+/.test(r.stdout) ? VALID : invalid('CORRUPT_INPUT', 'ImageMagick could not read this image.');
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const o = req.options.image ?? {};
    const args = [req.input.path, '-auto-orient'];
    if (o.crop) args.push('-crop', `${o.crop.width}x${o.crop.height}+${o.crop.left}+${o.crop.top}`, '+repage');
    if (o.width || o.height) {
      const flag = o.fit === 'fill' ? '!' : o.fit === 'cover' ? '^' : '';
      args.push('-resize', `${o.width ?? ''}x${o.height ?? ''}${flag}${o.withoutEnlargement ? '>' : ''}`);
    }
    if (['jpg', 'bmp'].includes(req.outputFormat)) args.push('-background', o.background ?? 'white', '-alpha', 'remove', '-alpha', 'off');
    if (o.quality) args.push('-quality', String(Math.round(o.quality)));
    if (o.preserveMetadata === false) args.push('-strip');
    args.push(`${req.outputFormat === 'jpg' ? 'jpeg' : req.outputFormat}:${req.outputPath}`);

    const r = await this.runner.run(this.magick, args, { signal: ctx.signal, timeoutMs: 10 * 60_000 });
    assertExitOk('ImageMagick', r);
    // Multi-frame inputs make ImageMagick write name-0.ext, name-1.ext…; keep the first as primary.
    const outputs = await collectFrames(req.outputPath);
    return { outputs, warnings: outputs.length > 1 ? [`The input had ${outputs.length} frames; each was saved separately.`] : [] };
  }
}

async function collectFrames(outputPath: string): Promise<string[]> {
  const dir = dirname(outputPath);
  const stem = basename(outputPath, extname(outputPath));
  const files = await readdir(dir);
  if (files.includes(basename(outputPath))) return [outputPath];
  const frames = files.filter((f) => f.startsWith(`${stem}-`) && f.endsWith(extname(outputPath))).sort((a, b) => parseInt(a.slice(stem.length + 1)) - parseInt(b.slice(stem.length + 1)));
  return frames.map((f) => join(dir, f));
}

export const imageMagickModule: PluginModule = {
  id: 'imagemagick',
  name: 'ImageMagick',
  description: 'HEIC and camera RAW support, plus a fallback for other raster formats.',
  async load(env) {
    const magick = await env.tools.find('magick');
    if (!magick) return { plugins: [], notes: ['ImageMagick not found. Install it to enable HEIC and camera RAW.'] };
    const r = await env.runner.run(magick, ['-list', 'format'], { timeoutMs: 30_000 });
    // Lines look like: "     HEIC  HEIC      rw+   High Efficiency Image Format"
    const modes = new Map<string, string>();
    for (const line of r.stdout.split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9]+)\*?\s+\S+\s+([r-][w-][+-])/.exec(line);
      if (m) modes.set(m[1]!.toLowerCase(), m[2]!);
    }
    const can = (fmt: string, mode: 'r' | 'w') => (modes.get(fmt) ?? '---')[mode === 'r' ? 0 : 1] === mode;
    const map: Record<string, string> = { jpg: 'jpeg', png: 'png', webp: 'webp', tiff: 'tiff', gif: 'gif', bmp: 'bmp', heic: 'heic', avif: 'avif', ico: 'ico' };
    const readable = Object.entries(map).filter(([, im]) => can(im, 'r')).map(([id]) => id);
    const writable = Object.entries(map).filter(([, im]) => can(im, 'w')).map(([id]) => id);
    const notes: string[] = [];
    if (can('dng', 'r') || can('cr2', 'r') || can('nef', 'r')) readable.push('raw');
    else notes.push('This ImageMagick build has no RAW delegate (libraw); camera RAW stays unavailable.');
    if (!readable.includes('heic')) notes.push('This ImageMagick build cannot read HEIC.');
    return { plugins: [new ImageMagickPlugin(env.runner, magick, readable, writable)], notes };
  },
};
