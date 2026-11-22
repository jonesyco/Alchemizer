/**
 * Hidden helper page for ElectronPdfRasterizer: renders PDF pages with pdf.js.
 * Runs sandboxed with no preload and no network; driven by executeJavaScript.
 */
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

let doc: pdfjs.PDFDocumentProxy | null = null;

declare global {
  interface Window {
    __ucRaster: { open(b64: string): Promise<number>; render(page: number, scale: number): Promise<string> };
  }
}

window.__ucRaster = {
  async open(b64: string) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: false }).promise;
    return doc.numPages;
  },
  async render(pageNo: number, scale: number) {
    if (!doc) throw new Error('No document open');
    const page = await doc.getPage(pageNo);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    page.cleanup();
    return canvas.toDataURL('image/png');
  },
};
