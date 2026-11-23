import { writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, session } from 'electron';
import type { HtmlRenderer, HtmlToPdfOptions } from '../core/application/ports';
import { ConversionError } from '../core/domain/errors';

const PARTITION = 'alchemizer-render';

/**
 * HTML → PDF with Chromium's print pipeline. The document is untrusted, so:
 * JavaScript is disabled, the window is sandboxed and never shown, and the
 * session only permits file: URLs inside the document's own folder plus data:.
 * No network, no other local files.
 */
export class ElectronHtmlRenderer implements HtmlRenderer {
  private readonly allowedRoots = new Set<string>();
  private configured = false;

  private configure(): void {
    if (this.configured) return;
    this.configured = true;
    const ses = session.fromPartition(PARTITION);
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.webRequest.onBeforeRequest((details, cb) => {
      const url = details.url;
      if (url.startsWith('data:') || url.startsWith('devtools:')) return cb({});
      if (url.startsWith('file:')) {
        try {
          const p = resolve(fileURLToPath(url));
          for (const root of this.allowedRoots) if (p === root || p.startsWith(root + sep)) return cb({});
        } catch {
          /* fall through to cancel */
        }
      }
      cb({ cancel: true });
    });
  }

  async renderToPdf(htmlPath: string, outputPath: string, options: HtmlToPdfOptions, signal?: AbortSignal): Promise<void> {
    this.configure();
    const root = resolve(dirname(htmlPath));
    this.allowedRoots.add(root);
    const win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 1400,
      webPreferences: { partition: PARTITION, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, images: true, spellcheck: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    const onAbort = () => win.destroy();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await win.loadFile(htmlPath);
      if (signal?.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
      const m = options.marginInches ?? 0.6;
      const pdf = await win.webContents.printToPDF({
        pageSize: options.pageSize ?? 'A4',
        printBackground: true,
        margins: { top: m, bottom: m, left: m, right: m },
        generateDocumentOutline: true,
      });
      await writeFile(outputPath, pdf);
    } catch (err) {
      if (signal?.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
      throw err instanceof ConversionError ? err : new ConversionError('TOOL_FAILED', 'Rendering the document to PDF failed.', (err as Error).message);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.allowedRoots.delete(root);
      if (!win.isDestroyed()) win.destroy();
    }
  }
}
