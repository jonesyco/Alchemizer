import { mkdtemp, mkdir, rm, rename, stat, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import type { ConversionRequest, ConversionResult, DetectionResult, InputFile, ValidationResult } from '@core/domain/conversion';
import { VALID } from '@core/domain/conversion';
import type { ConversionContext, ConverterPlugin } from '@core/domain/plugin';
import type { FormatId, MediaCategory } from '@core/domain/format';
import type { FileSystemPort, FormatDetector, MetadataProbe } from '@core/application/ports';
import { NodeFileSystem } from '@infra/fs/node-file-system';

export function fakePlugin(
  id: string,
  inputs: FormatId[],
  outputs: FormatId[],
  opts: { priority?: number; category?: MediaCategory; delayMs?: number; validate?: (i: InputFile) => ValidationResult; fail?: Error } = {},
): ConverterPlugin & { calls: ConversionRequest[] } {
  const calls: ConversionRequest[] = [];
  return {
    id,
    name: id,
    category: opts.category ?? 'document',
    supportedInputs: inputs,
    supportedOutputs: outputs,
    priority: opts.priority,
    calls,
    async validate(input) {
      return opts.validate ? opts.validate(input) : VALID;
    },
    async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
      calls.push(req);
      if (opts.delayMs) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, opts.delayMs);
          ctx.signal.addEventListener('abort', () => {
            clearTimeout(t);
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        });
      }
      if (opts.fail) throw opts.fail;
      ctx.reportProgress(0.5);
      await writeFile(req.outputPath, `${req.input.format}->${req.outputFormat}`);
      return { outputs: [req.outputPath], warnings: [] };
    },
  };
}

/** Detects by extension only — good enough for engine tests. */
export const extDetector: FormatDetector = {
  async detect(path: string): Promise<DetectionResult> {
    const ext = extname(path).slice(1).toLowerCase();
    const map: Record<string, string> = { md: 'md', html: 'html', pdf: 'pdf', txt: 'txt', docx: 'docx', png: 'png', jpg: 'jpg' };
    return map[ext] ? { format: map[ext], confidence: 'extension' } : { confidence: 'none' };
  },
};

export const noProbe: MetadataProbe = { probe: async () => ({}) };

export async function tempWorkspace(): Promise<{ dir: string; fs: FileSystemPort; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'alchemizer-test-'));
  const fs = new NodeFileSystem(join(dir, '.tmp'));
  return { dir, fs, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export { mkdir, writeFile, stat, rename, copyFile };
