import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { PdfRasterizer, ProcessRunner } from '../../core/application/ports';
import { assertExitOk } from '../process/node-process-runner';

/** Renders PDF pages with Ghostscript in -dSAFER mode (no file access beyond in/out). */
export class GhostscriptRasterizer implements PdfRasterizer {
  constructor(private readonly runner: ProcessRunner, private readonly gs: string) {}

  async rasterize(pdfPath: string, outDir: string, dpi: number, signal?: AbortSignal): Promise<string[]> {
    const r = await this.runner.run(
      this.gs,
      ['-dSAFER', '-dBATCH', '-dNOPAUSE', '-dQUIET', '-sDEVICE=png16m', `-r${Math.round(dpi)}`, '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', `-sOutputFile=${join(outDir, 'page-%03d.png')}`, pdfPath],
      { signal, timeoutMs: 30 * 60_000 },
    );
    assertExitOk('Ghostscript', r);
    return (await readdir(outDir)).filter((f) => /^page-\d+\.png$/.test(f)).sort().map((f) => join(outDir, f));
  }
}

/** Prefer the first rasteriser that works; fall back to the next on failure. */
export class FallbackRasterizer implements PdfRasterizer {
  constructor(private readonly chain: PdfRasterizer[]) {}

  async rasterize(pdfPath: string, outDir: string, dpi: number, signal?: AbortSignal): Promise<string[]> {
    let lastError: unknown;
    for (const r of this.chain) {
      try {
        return await r.rasterize(pdfPath, outDir, dpi, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        lastError = err;
      }
    }
    throw lastError ?? new Error('No PDF rasteriser available');
  }
}
