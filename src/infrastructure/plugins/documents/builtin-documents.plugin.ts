import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import mammoth from 'mammoth';
import { marked } from 'marked';
import TurndownService from 'turndown';
import * as XLSX from 'xlsx';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import type { ConversionRequest, ConversionResult, InputFile, ValidationResult } from '../../../core/domain/conversion';
import { invalid, VALID } from '../../../core/domain/conversion';
import { ConversionError } from '../../../core/domain/errors';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import type { PluginEnvironment, PluginModule } from '../../../core/application/plugin-loader';
import type { HtmlRenderer, OcrService, PdfRasterizer } from '../../../core/application/ports';
import { epubToHtml, htmlToDocx, htmlToEpub, pptxToHtml } from './office';
import { escapeHtml, htmlDocument, htmlToText, readText, textToHtml, titleOf } from './html-utils';
import { htmlToRtf, rtfToHtml, rtfToText } from './rtf';

const stem = (p: string) => basename(p, extname(p));

// ═════════════════════════════════════════════════════════════════════════════
// Markup & office readers/writers (pure JS, always available)
// ═════════════════════════════════════════════════════════════════════════════

type Handler = (req: ConversionRequest, ctx: ConversionContext) => Promise<string[] | void>;

const MARKUP_PAIRS: Record<string, Handler> = {
  'md>html': async (req) => {
    const md = await readText(req.input.path, req.input.encoding);
    // marked does not sanitise; we never render this HTML with scripts enabled
    // (the PDF renderer runs with JavaScript disabled) and EPUB/DOCX writers drop active content.
    const body = await marked.parse(md, { gfm: true, async: true });
    await writeFile(req.outputPath, htmlDocument(titleOf(body, stem(req.input.name)), body));
  },
  'html>md': async (req) => {
    const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
    td.remove(['script', 'style', 'noscript', 'iframe', 'head']);
    await writeFile(req.outputPath, td.turndown(await readText(req.input.path, req.input.encoding)) + '\n');
  },
  'html>txt': async (req) => writeFile(req.outputPath, htmlToText(await readText(req.input.path, req.input.encoding))),
  'txt>html': async (req) => writeFile(req.outputPath, htmlDocument(stem(req.input.name), textToHtml(await readText(req.input.path, req.input.encoding)))),
  'rtf>html': async (req) => writeFile(req.outputPath, htmlDocument(stem(req.input.name), rtfToHtml(await readText(req.input.path, 'windows-1252')))),
  'rtf>txt': async (req) => writeFile(req.outputPath, rtfToText(await readText(req.input.path, 'windows-1252'))),
  'html>rtf': async (req) => writeFile(req.outputPath, htmlToRtf(await readText(req.input.path, req.input.encoding)), 'latin1'),
  'docx>html': async (req, ctx) => {
    const r = await mammoth.convertToHtml({ path: req.input.path });
    for (const m of r.messages.slice(0, 20)) ctx.log('warn', `mammoth: ${m.message}`);
    await writeFile(req.outputPath, htmlDocument(stem(req.input.name), r.value));
  },
  'docx>txt': async (req) => {
    const r = await mammoth.extractRawText({ path: req.input.path });
    await writeFile(req.outputPath, r.value.replace(/\n{3,}/g, '\n\n'));
  },
  'epub>html': async (req, ctx) => {
    const r = await epubToHtml(req.input.path);
    r.warnings.forEach((w) => ctx.log('warn', w));
    await writeFile(req.outputPath, htmlDocument(r.title, r.html));
  },
  'pptx>html': async (req, ctx) => {
    const r = await pptxToHtml(req.input.path);
    ctx.log('info', `Extracted text from ${r.slides} slides (layout and images are not preserved without LibreOffice).`);
    await writeFile(req.outputPath, htmlDocument(stem(req.input.name), r.html));
  },
  'html>docx': async (req, ctx) => {
    const r = await htmlToDocx(await readText(req.input.path, req.input.encoding), stem(req.input.name));
    r.warnings.forEach((w) => ctx.log('warn', w));
    await writeFile(req.outputPath, r.buffer);
  },
  'html>epub': async (req) => writeFile(req.outputPath, await htmlToEpub(await readText(req.input.path, req.input.encoding), stem(req.input.name))),
};

export class MarkupPlugin implements ConverterPlugin {
  readonly id = 'builtin-markup';
  readonly name = 'Built-in';
  readonly category = 'document' as const;
  readonly supportedInputs = ['md', 'html', 'txt', 'rtf', 'docx', 'epub', 'pptx'];
  readonly supportedOutputs = ['html', 'md', 'txt', 'rtf', 'docx', 'epub'];
  readonly priority = 30;

  canConvert(from: string, to: string): boolean {
    return `${from}>${to}` in MARKUP_PAIRS;
  }

  async validate(input: InputFile): Promise<ValidationResult> {
    return input.size > 0 ? VALID : invalid('INPUT_EMPTY', 'The document is empty.');
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const handler = MARKUP_PAIRS[`${req.input.format}>${req.outputFormat}`];
    if (!handler) throw new ConversionError('UNSUPPORTED_FORMAT', `Built-in converter cannot do ${req.input.format} → ${req.outputFormat}`);
    ctx.reportProgress(0.2, 'converting');
    try {
      await handler(req, ctx);
    } catch (err) {
      if (err instanceof ConversionError) throw err;
      throw new ConversionError('CORRUPT_INPUT', `Could not read the ${req.input.format.toUpperCase()} file.`, (err as Error).message, { cause: err });
    }
    const warnings: string[] = [];
    if (req.input.format === 'pptx') warnings.push('PPTX was converted as a text outline; install LibreOffice for full slide fidelity.');
    if (req.outputFormat === 'docx' || req.outputFormat === 'rtf') warnings.push('Basic formatting only (headings, lists, tables, emphasis). Install LibreOffice or Pandoc for higher fidelity.');
    return { outputs: [req.outputPath], warnings };
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// Spreadsheets (SheetJS)
// ═════════════════════════════════════════════════════════════════════════════

export class SpreadsheetPlugin implements ConverterPlugin {
  readonly id = 'sheetjs';
  readonly name = 'SheetJS';
  readonly category = 'document' as const;
  readonly supportedInputs = ['xlsx', 'xls', 'csv', 'html'];
  readonly supportedOutputs = ['xlsx', 'csv', 'html'];
  readonly priority = 40;

  canConvert(from: string, to: string): boolean {
    if (from === to) return false;
    return from === 'html' ? to === 'xlsx' || to === 'csv' : true;
  }

  async validate(input: InputFile): Promise<ValidationResult> {
    return input.size > 0 ? VALID : invalid('INPUT_EMPTY', 'The spreadsheet is empty.');
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    let wb: XLSX.WorkBook;
    try {
      const isText = req.input.format === 'csv' || req.input.format === 'html';
      wb = isText
        ? XLSX.read(await readText(req.input.path, req.input.encoding), { type: 'string', dense: true, raw: req.input.format === 'csv' })
        : XLSX.read(await readFile(req.input.path), { type: 'buffer', dense: true, cellDates: true });
    } catch (err) {
      throw new ConversionError('CORRUPT_INPUT', 'The spreadsheet could not be read.', (err as Error).message);
    }
    if (wb.SheetNames.length === 0) throw new ConversionError('CORRUPT_INPUT', 'The spreadsheet has no sheets.');
    ctx.reportProgress(0.5, 'writing');
    const warnings: string[] = [];
    const outputs = [req.outputPath];

    if (req.outputFormat === 'xlsx') {
      await writeFile(req.outputPath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }));
    } else if (req.outputFormat === 'csv') {
      const [first, ...rest] = wb.SheetNames;
      await writeFile(req.outputPath, '﻿' + XLSX.utils.sheet_to_csv(wb.Sheets[first!]!, { blankrows: false }));
      if (req.isFinalStep) {
        for (const name of rest) {
          const p = join(ctx.tempDir, `${name.replace(/[^\w.-]+/g, '_')}.csv`);
          await writeFile(p, '﻿' + XLSX.utils.sheet_to_csv(wb.Sheets[name]!, { blankrows: false }));
          outputs.push(p);
        }
        if (rest.length) warnings.push(`CSV holds one sheet; ${rest.length} additional sheet(s) were saved as separate files.`);
      } else if (rest.length) warnings.push(`Only the first sheet ("${first}") was carried forward.`);
    } else {
      const sections = wb.SheetNames.map((n) => `<h2>${escapeHtml(n)}</h2>\n${XLSX.utils.sheet_to_html(wb.Sheets[n]!, { header: '', footer: '' })}`);
      await writeFile(req.outputPath, htmlDocument(stem(req.input.name), sections.join('\n')));
    }
    return { outputs, warnings };
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// PDF readers: text (with OCR fallback) and page images
// ═════════════════════════════════════════════════════════════════════════════

export async function loadPdfJs() {
  return import('pdfjs-dist/legacy/build/pdf.mjs');
}

export async function extractPdfText(path: string, signal?: AbortSignal, onPage?: (i: number, n: number) => void, maxPages = Infinity): Promise<{ text: string; pages: number }> {
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await readFile(path));
  // isEvalSupported:false closes the font-eval code path (CVE-2024-4367 class of bugs).
  const task = pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise.catch((err: Error) => {
    throw new ConversionError(/password/i.test(err.message) ? 'INVALID_OPTIONS' : 'CORRUPT_INPUT', /password/i.test(err.message) ? 'The PDF is password-protected.' : 'The PDF could not be parsed.', err.message);
  });
  try {
    const parts: string[] = [];
    for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
      if (signal?.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      parts.push(content.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join(''));
      page.cleanup();
      onPage?.(p, doc.numPages);
    }
    return { text: parts.join('\n\f\n'), pages: doc.numPages };
  } finally {
    await doc.destroy();
  }
}

export class PdfReaderPlugin implements ConverterPlugin {
  readonly id = 'pdf-reader';
  readonly name = 'pdf.js';
  readonly category = 'document' as const;
  readonly supportedInputs = ['pdf'];
  readonly supportedOutputs: string[];
  readonly priority = 40;

  constructor(private readonly rasterizer: PdfRasterizer | null, private readonly ocr: OcrService | null) {
    this.supportedOutputs = rasterizer ? ['txt', 'png', 'jpg'] : ['txt'];
  }

  async validate(input: InputFile): Promise<ValidationResult> {
    try {
      await PDFDocument.load(await readFile(input.path), { ignoreEncryption: true, updateMetadata: false });
      return VALID;
    } catch (err) {
      return invalid('CORRUPT_INPUT', `The PDF is damaged: ${(err as Error).message}`);
    }
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    if (req.outputFormat === 'txt') return this.toText(req, ctx);
    return this.toImages(req, ctx);
  }

  private async toText(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const { text, pages } = await extractPdfText(req.input.path, ctx.signal, (i, n) => ctx.reportProgress((i / n) * 0.5, 'extracting text'));
    const meaningful = text.replace(/\s+/g, '').length;
    const wantOcr = req.options.document?.ocr !== false;
    if (meaningful < pages * 16 && wantOcr) {
      if (!this.ocr || !this.rasterizer) {
        await writeFile(req.outputPath, text);
        return { outputs: [req.outputPath], warnings: ['This PDF appears to be scanned (no text layer) and OCR is unavailable.'] };
      }
      ctx.log('info', 'Little or no text layer found; running OCR.');
      const dir = join(ctx.tempDir, 'ocr-pages');
      await mkdir(dir, { recursive: true });
      const images = await this.rasterizer.rasterize(req.input.path, dir, req.options.document?.rasterDpi ?? 300, ctx.signal);
      const lang = req.options.document?.ocrLanguage ?? 'eng';
      const ocrText = await this.ocr.recognize(images, lang, { signal: ctx.signal, onProgress: (f) => ctx.reportProgress(0.5 + f * 0.5, 'OCR') });
      await writeFile(req.outputPath, ocrText);
      return { outputs: [req.outputPath], warnings: ['Text was recognised with OCR; check it for errors.'] };
    }
    await writeFile(req.outputPath, text);
    return { outputs: [req.outputPath], warnings: [] };
  }

  private async toImages(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const dir = join(ctx.tempDir, `pages-${Date.now()}`);
    await mkdir(dir, { recursive: true });
    const pngs = await this.rasterizer!.rasterize(req.input.path, dir, req.options.document?.rasterDpi ?? 150, ctx.signal);
    if (pngs.length === 0) throw new ConversionError('TOOL_FAILED', 'No pages were rendered.');
    const outputs: string[] = [];
    for (const [i, png] of pngs.entries()) {
      const target = i === 0 ? req.outputPath : join(ctx.tempDir, `page-${String(i + 1).padStart(3, '0')}.${req.outputFormat}`);
      if (req.outputFormat === 'jpg') await sharp(png).flatten({ background: '#ffffff' }).jpeg({ quality: req.options.image?.quality ?? 88, mozjpeg: true }).toFile(target);
      else await sharp(png).toFile(target);
      outputs.push(target);
      ctx.reportProgress((i + 1) / pngs.length, 'writing pages');
    }
    return { outputs, warnings: pngs.length > 1 ? [`${pngs.length} pages were saved as separate images.`] : [] };
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// PDF writers: images → PDF (pdf-lib) and HTML → PDF (Chromium)
// ═════════════════════════════════════════════════════════════════════════════

export class ImagesToPdfPlugin implements ConverterPlugin {
  readonly id = 'pdf-lib-images';
  readonly name = 'pdf-lib';
  readonly category = 'document' as const;
  readonly supportedInputs = ['jpg', 'png'];
  readonly supportedOutputs = ['pdf'];
  readonly priority = 50;

  async validate(): Promise<ValidationResult> {
    return VALID;
  }

  async convert(req: ConversionRequest): Promise<ConversionResult> {
    const pdf = await PDFDocument.create();
    const bytes = await readFile(req.input.path);
    const img = req.input.format === 'jpg' ? await pdf.embedJpg(bytes) : await pdf.embedPng(bytes);
    const page = pdf.addPage([img.width, img.height]);
    page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    pdf.setProducer('Universal Converter');
    await writeFile(req.outputPath, await pdf.save({ useObjectStreams: true }));
    return { outputs: [req.outputPath], warnings: [] };
  }
}

export class HtmlToPdfPlugin implements ConverterPlugin {
  readonly id = 'chromium-pdf';
  readonly name = 'Chromium';
  readonly category = 'document' as const;
  readonly supportedInputs = ['html'];
  readonly supportedOutputs = ['pdf'];
  readonly priority = 35;

  constructor(private readonly renderer: HtmlRenderer) {}

  async validate(): Promise<ValidationResult> {
    return VALID;
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    ctx.reportProgress(0.2, 'rendering');
    await this.renderer.renderToPdf(req.input.path, req.outputPath, { pageSize: req.options.document?.pageSize ?? 'A4', marginInches: req.options.document?.marginInches ?? 0.6 }, ctx.signal);
    return { outputs: [req.outputPath], warnings: [] };
  }
}

export const builtinDocumentsModule: PluginModule = {
  id: 'builtin-documents',
  name: 'Built-in documents',
  description: 'Markdown, HTML, TXT, RTF, DOCX, EPUB, PPTX (text), XLSX/CSV, PDF text and page images, image → PDF, HTML → PDF. No external tools needed.',
  async load(env: PluginEnvironment) {
    const plugins: ConverterPlugin[] = [new MarkupPlugin(), new SpreadsheetPlugin(), new PdfReaderPlugin(env.rasterizer, env.ocr), new ImagesToPdfPlugin()];
    const notes: string[] = [];
    if (env.htmlRenderer) plugins.push(new HtmlToPdfPlugin(env.htmlRenderer));
    else notes.push('HTML → PDF rendering is unavailable outside the desktop app.');
    if (!env.rasterizer) notes.push('PDF → image and OCR need a PDF rasteriser (Ghostscript, or the desktop app).');
    return { plugins, notes };
  },
};
