import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BrowserWindow, session } from 'electron';
import type { PdfRasterizer } from '../core/application/ports';
import { ConversionError } from '../core/domain/errors';

const PARTITION = 'alchemizer-raster';

/**
 * Renders PDF pages to PNG with pdf.js in a hidden, sandboxed, offline window.
 * Used for OCR and PDF → image when Ghostscript isn't installed.
 * The page (src/renderer/raster.html) exposes window.__ucRaster.
 */
export class ElectronPdfRasterizer implements PdfRasterizer {
  constructor(private readonly loadPage: (win: BrowserWindow) => Promise<void>) {}

  async rasterize(pdfPath: string, outDir: string, dpi: number, signal?: AbortSignal): Promise<string[]> {
    const ses = session.fromPartition(PARTITION);
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|ftp|wss?):/i.test(d.url) }));
    const win = new BrowserWindow({ show: false, webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const onAbort = () => win.destroy();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await this.loadPage(win);
      const b64 = (await readFile(pdfPath)).toString('base64');
      const pages: number = await win.webContents.executeJavaScript(`window.__ucRaster.open(${JSON.stringify(b64)})`);
      const scale = Math.max(0.5, Math.min(6, dpi / 72));
      const files: string[] = [];
      for (let i = 1; i <= pages; i++) {
        if (signal?.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
        const dataUrl: string = await win.webContents.executeJavaScript(`window.__ucRaster.render(${i}, ${scale})`);
        const file = join(outDir, `page-${String(i).padStart(3, '0')}.png`);
        await writeFile(file, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
        files.push(file);
      }
      return files;
    } catch (err) {
      if (signal?.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
      throw err instanceof ConversionError ? err : new ConversionError('TOOL_FAILED', 'Rendering PDF pages failed.', (err as Error).message);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (!win.isDestroyed()) win.destroy();
    }
  }
}
