import { writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import type { OcrService } from '../../core/application/ports';
import { ConversionError } from '../../core/domain/errors';

/**
 * OCR with tesseract.js (WASM Tesseract in a worker thread). Language data is
 * downloaded once and cached in `cachePath`; production builds should ship
 * eng.traineddata in resources and point `langPath` at it for offline use.
 */
export class TesseractOcr implements OcrService {
  constructor(private readonly cachePath: string, private readonly langPath?: string) {}

  async recognize(images: readonly string[], language: string, opts: { pdfOut?: string; signal?: AbortSignal; onProgress?: (f: number) => void }): Promise<string> {
    if (!/^[a-z_]{3,8}(\+[a-z_]{3,8})*$/.test(language)) throw new ConversionError('INVALID_OPTIONS', `Invalid OCR language "${language}"`);
    const { createWorker } = await import('tesseract.js');
    const worker = await createWorker(language, 1, { cachePath: this.cachePath, ...(this.langPath ? { langPath: this.langPath } : {}) }).catch((err: Error) => {
      throw new ConversionError('MISSING_TOOL', `OCR language data "${language}" could not be loaded (first use needs internet access).`, err.message);
    });
    const onAbort = () => void worker.terminate();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const texts: string[] = [];
      const merged = opts.pdfOut ? await PDFDocument.create() : null;
      for (const [i, img] of images.entries()) {
        if (opts.signal?.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
        const { data } = await worker.recognize(img, {}, { text: true, pdf: !!merged });
        texts.push(data.text);
        if (merged && data.pdf) {
          const page = await PDFDocument.load(Uint8Array.from(data.pdf));
          (await merged.copyPages(page, page.getPageIndices())).forEach((p) => merged.addPage(p));
        }
        opts.onProgress?.((i + 1) / images.length);
      }
      if (merged && opts.pdfOut) await writeFile(opts.pdfOut, await merged.save({ useObjectStreams: true }));
      return texts.join('\n\f\n');
    } finally {
      opts.signal?.removeEventListener('abort', onAbort);
      await worker.terminate().catch(() => undefined);
    }
  }
}
