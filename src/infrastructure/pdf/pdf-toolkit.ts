import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { extname, join, posix } from 'node:path';
import { PDFDocument, PDFName, PDFRawStream, PDFDict, PDFNumber, PDFArray, decodePDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import type { CompressionLevel, DocumentToolkit } from '../../core/application/commands';
import type { JobExecutionContext } from '../../core/application/job-queue';
import type { FormatDetector, OcrService, PdfRasterizer, ProcessRunner } from '../../core/application/ports';
import { ConversionError } from '../../core/domain/errors';
import { assertExitOk } from '../process/node-process-runner';
import { loadZip } from '../plugins/documents/office';

const loadPdf = async (path: string) => {
  try {
    return await PDFDocument.load(await readFile(path), { updateMetadata: false });
  } catch (err) {
    const msg = (err as Error).message;
    if (/encrypt/i.test(msg)) throw new ConversionError('INVALID_OPTIONS', 'The PDF is encrypted; remove the password first.', msg);
    throw new ConversionError('CORRUPT_INPUT', 'The PDF could not be read.', msg);
  }
};

const abortCheck = (ctx: JobExecutionContext) => {
  if (ctx.signal.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
};

/** Parse "1-3,5,8-" into zero-based page index groups. "each" → one group per page. */
export function parseRanges(spec: string, pageCount: number): number[][] {
  const s = spec.trim().toLowerCase();
  if (s === 'each' || s === '') return Array.from({ length: pageCount }, (_, i) => [i]);
  const groups: number[][] = [];
  for (const part of s.split(',').map((p) => p.trim()).filter(Boolean)) {
    const m = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw new ConversionError('INVALID_OPTIONS', `Invalid page range "${part}". Use e.g. 1-3,5,8-`);
    const start = m[1] ? Number(m[1]) : 1;
    const end = m[2] ? (m[3] ? Number(m[3]) : pageCount) : start;
    if (start < 1 || end > pageCount || start > end) throw new ConversionError('INVALID_OPTIONS', `Page range "${part}" is outside 1–${pageCount}.`);
    groups.push(Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i));
  }
  return groups;
}

export class PdfToolkit implements DocumentToolkit {
  constructor(
    private readonly detector: FormatDetector,
    private readonly runner: ProcessRunner,
    private readonly ghostscript: string | null,
    private readonly rasterizer: PdfRasterizer | null,
    private readonly ocrService: OcrService | null,
  ) {}

  async merge(inputs: readonly string[], outputPath: string, ctx: JobExecutionContext): Promise<void> {
    const out = await PDFDocument.create();
    for (const [i, path] of inputs.entries()) {
      abortCheck(ctx);
      const src = await loadPdf(path);
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach((p) => out.addPage(p));
      ctx.log('info', `Added ${pages.length} page(s) from ${posix.basename(path.replace(/\\/g, '/'))}`);
      ctx.progress((i + 1) / (inputs.length + 1), 'merging');
    }
    out.setProducer('Universal Converter');
    await writeFile(outputPath, await out.save({ useObjectStreams: true }));
  }

  async split(input: string, outDir: string, ranges: string, ctx: JobExecutionContext): Promise<string[]> {
    const src = await loadPdf(input);
    const groups = parseRanges(ranges, src.getPageCount());
    const files: string[] = [];
    for (const [i, group] of groups.entries()) {
      abortCheck(ctx);
      const doc = await PDFDocument.create();
      (await doc.copyPages(src, group)).forEach((p) => doc.addPage(p));
      const label = group.length === 1 ? `p${group[0]! + 1}` : `p${group[0]! + 1}-${group[group.length - 1]! + 1}`;
      const path = join(outDir, `${label}.pdf`);
      await writeFile(path, await doc.save({ useObjectStreams: true }));
      files.push(path);
      ctx.progress((i + 1) / groups.length, 'splitting');
    }
    return files;
  }

  /**
   * With Ghostscript: real compression (image downsampling + recompression).
   * Without: lossless restructuring with pdf-lib (object streams, metadata),
   * and we say so, because the saving is usually modest.
   */
  async compress(input: string, outputPath: string, level: CompressionLevel, ctx: JobExecutionContext): Promise<string> {
    const before = (await readFile(input)).length;
    let method: string;
    if (this.ghostscript) {
      const preset = { low: '/printer', medium: '/ebook', high: '/screen' }[level];
      const r = await this.runner.run(
        this.ghostscript,
        ['-dSAFER', '-dBATCH', '-dNOPAUSE', '-dQUIET', '-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.6', `-dPDFSETTINGS=${preset}`, '-dDetectDuplicateImages=true', `-sOutputFile=${outputPath}`, input],
        { signal: ctx.signal, timeoutMs: 30 * 60_000 },
      );
      assertExitOk('Ghostscript', r);
      method = `Ghostscript ${preset}`;
    } else {
      const doc = await loadPdf(input);
      if (level !== 'low') {
        doc.setTitle(doc.getTitle() ?? '');
        doc.setKeywords([]);
        doc.setSubject('');
      }
      await writeFile(outputPath, await doc.save({ useObjectStreams: true, addDefaultPage: false }));
      method = 'lossless restructuring (install Ghostscript for image recompression)';
    }
    let after = (await readFile(outputPath)).length;
    if (after >= before) {
      await copyFile(input, outputPath);
      after = before;
      return `The PDF is already well compressed (${method}); the original was kept.`;
    }
    const pct = Math.round((1 - after / before) * 100);
    ctx.log('info', `Compressed ${before} → ${after} bytes (−${pct}%) using ${method}.`);
    return `Reduced by ${pct}% using ${method}.`;
  }

  async extractImages(input: string, outDir: string, ctx: JobExecutionContext): Promise<string[]> {
    const det = await this.detector.detect(input);
    if (det.format === 'pdf') return this.extractPdfImages(input, outDir, ctx);
    const mediaDirs: Record<string, RegExp> = {
      docx: /^word\/media\//,
      xlsx: /^xl\/media\//,
      pptx: /^ppt\/media\//,
      odt: /^Pictures\//,
      epub: /\.(png|jpe?g|gif|svg|webp)$/i,
    };
    const pattern = det.format ? mediaDirs[det.format] : undefined;
    if (!pattern) throw new ConversionError('UNSUPPORTED_FORMAT', 'Image extraction supports PDF, DOCX, XLSX, PPTX, ODT and EPUB.');
    const zip = await loadZip(input);
    const entries = Object.values(zip.files).filter((f) => !f.dir && pattern.test(f.name) && /\.(png|jpe?g|gif|bmp|tiff?|svg|webp|emf|wmf)$/i.test(f.name));
    const out: string[] = [];
    for (const [i, entry] of entries.entries()) {
      abortCheck(ctx);
      // Name from our counter, never from the archive path (zip-slip protection).
      const target = join(outDir, `image-${String(i + 1).padStart(3, '0')}${extname(entry.name).toLowerCase()}`);
      await writeFile(target, await entry.async('nodebuffer'));
      out.push(target);
      ctx.progress((i + 1) / entries.length, 'extracting');
    }
    return out;
  }

  private async extractPdfImages(input: string, outDir: string, ctx: JobExecutionContext): Promise<string[]> {
    const doc = await loadPdf(input);
    const out: string[] = [];
    let skipped = 0;
    const objects = doc.context.enumerateIndirectObjects();
    for (const [, obj] of objects) {
      abortCheck(ctx);
      if (!(obj instanceof PDFRawStream)) continue;
      const dict = obj.dict;
      if (dict.get(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
      const filter = dict.get(PDFName.of('Filter'));
      const filters = filter instanceof PDFArray ? filter.asArray().map(String) : filter ? [String(filter)] : [];
      const n = out.length + 1;
      const base = join(outDir, `image-${String(n).padStart(3, '0')}`);
      try {
        if (filters.includes('/DCTDecode')) {
          await writeFile(`${base}.jpg`, obj.contents);
          out.push(`${base}.jpg`);
        } else if (filters.includes('/JPXDecode')) {
          await writeFile(`${base}.jp2`, obj.contents);
          out.push(`${base}.jp2`);
        } else {
          const png = await rawImageToPng(obj, dict);
          if (!png) {
            skipped++;
            continue;
          }
          await writeFile(`${base}.png`, png);
          out.push(`${base}.png`);
        }
      } catch {
        skipped++;
      }
    }
    if (skipped) ctx.log('warn', `${skipped} image(s) used colour spaces or encodings that can't be exported directly and were skipped.`);
    return out;
  }

  async ocr(input: string, outputPath: string, output: 'pdf' | 'txt', language: string, ctx: JobExecutionContext): Promise<void> {
    if (!this.ocrService) throw new ConversionError('MISSING_TOOL', 'OCR is not available.');
    const det = await this.detector.detect(input);
    let images: string[];
    const work = join(outputPath, '..', 'ocr-work');
    await mkdir(work, { recursive: true });
    if (det.format === 'pdf') {
      if (!this.rasterizer) throw new ConversionError('MISSING_TOOL', 'OCR of PDFs needs a PDF rasteriser (Ghostscript, or the desktop app).');
      ctx.progress(0.02, 'rendering pages');
      images = await this.rasterizer.rasterize(input, work, 300, ctx.signal);
    } else if (det.format && ['png', 'jpg', 'tiff', 'bmp', 'webp', 'gif'].includes(det.format)) {
      // Normalise to PNG so tesseract never has to parse exotic variants itself.
      const png = join(work, 'page-001.png');
      await sharp(input).rotate().png().toFile(png);
      images = [png];
    } else {
      throw new ConversionError('UNSUPPORTED_FORMAT', 'OCR works on PDFs and images.');
    }
    const text = await this.ocrService.recognize(images, language, {
      pdfOut: output === 'pdf' ? outputPath : undefined,
      signal: ctx.signal,
      onProgress: (f) => ctx.progress(0.1 + f * 0.85, 'recognising text'),
    });
    if (output === 'txt') await writeFile(outputPath, text);
  }
}

/** Uncompressed or Flate-compressed DeviceRGB/DeviceGray 8-bit images → PNG. */
async function rawImageToPng(obj: PDFRawStream, dict: PDFDict): Promise<Buffer | null> {
  const width = (dict.get(PDFName.of('Width')) as PDFNumber | undefined)?.asNumber();
  const height = (dict.get(PDFName.of('Height')) as PDFNumber | undefined)?.asNumber();
  const bpc = (dict.get(PDFName.of('BitsPerComponent')) as PDFNumber | undefined)?.asNumber();
  const cs = String(dict.get(PDFName.of('ColorSpace')) ?? '');
  const channels = cs === '/DeviceRGB' ? 3 : cs === '/DeviceGray' ? 1 : cs === '/DeviceCMYK' ? 4 : 0;
  if (!width || !height || bpc !== 8 || !channels) return null;
  const data = Buffer.from(decodePDFRawStream(obj).decode());
  if (data.length < width * height * channels) return null;
  const img = sharp(data, { raw: { width, height, channels: channels as 1 | 3 | 4 } });
  return (channels === 4 ? img.toColourspace('srgb') : img).png().toBuffer();
}
