import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_FORMATS } from '@core/domain/catalog';
import { invalid } from '@core/domain/conversion';
import { ConversionError } from '@core/domain/errors';
import { FormatRegistry } from '@core/application/format-registry';
import { PluginRegistry } from '@core/application/plugin-registry';
import { ConversionEngine } from '@core/application/conversion-engine';
import type { FileSystemPort } from '@core/application/ports';
import { extDetector, fakePlugin, noProbe, tempWorkspace, writeFile } from './fakes';

let ws: { dir: string; fs: FileSystemPort; cleanup: () => Promise<void> };
beforeEach(async () => {
  ws = await tempWorkspace();
});
afterEach(async () => ws.cleanup());

function makeEngine(fs: FileSystemPort, plugins: ReturnType<typeof fakePlugin>[], cfg = {}) {
  const formats = new FormatRegistry(BUILTIN_FORMATS);
  const registry = new PluginRegistry(formats);
  plugins.forEach((p) => registry.register(p));
  const engine = new ConversionEngine(formats, registry, extDetector, noProbe, fs, { log: () => {} }, { maxInputBytes: 1e9, diskSafetyMarginBytes: 0, ...cfg });
  return engine;
}

const ctx = () => {
  const progress: number[] = [];
  return { signal: new AbortController().signal, progress: (f: number) => progress.push(f), log: () => {}, progressValues: progress };
};

describe('ConversionEngine', () => {
  it('runs a multi-hop route and places only the final file in the output dir', async () => {
    const input = join(ws.dir, 'notes.md');
    await writeFile(input, '# hi');
    const out = join(ws.dir, 'out');
    const engine = makeEngine(ws.fs, [fakePlugin('md-html', ['md'], ['html']), fakePlugin('html-pdf', ['html'], ['pdf'])]);
    const c = ctx();
    const result = await engine.convert({ inputPath: input, outputFormat: 'pdf', outputDir: out, options: {} }, c);
    expect(result.outputs).toEqual([join(out, 'notes.pdf')]);
    expect(await readFile(result.outputs[0]!, 'utf8')).toBe('html->pdf');
    expect(await readdir(out)).toEqual(['notes.pdf']);
    expect(result.route).toHaveLength(2);
    // progress is monotonic and finishes at 1
    expect(c.progressValues.every((v, i, a) => i === 0 || v >= a[i - 1]!)).toBe(true);
    expect(c.progressValues.at(-1)).toBe(1);
  });

  it('renames on collision by default and skips when asked', async () => {
    const input = join(ws.dir, 'a.md');
    await writeFile(input, 'x');
    const out = join(ws.dir, 'out');
    const engine = makeEngine(ws.fs, [fakePlugin('md-html', ['md'], ['html'])]);
    await engine.convert({ inputPath: input, outputFormat: 'html', outputDir: out, options: {} }, ctx());
    const second = await engine.convert({ inputPath: input, outputFormat: 'html', outputDir: out, options: {} }, ctx());
    expect(second.outputs[0]).toBe(join(out, 'a (1).html'));
    const third = await engine.convert({ inputPath: input, outputFormat: 'html', outputDir: out, options: { collision: 'skip' } }, ctx());
    expect(third.skipped).toBe(true);
  });

  it('sanitises output names so they cannot escape the output dir', async () => {
    const input = join(ws.dir, 'a.md');
    await writeFile(input, 'x');
    const out = join(ws.dir, 'out');
    const engine = makeEngine(ws.fs, [fakePlugin('md-html', ['md'], ['html'])]);
    const r = await engine.convert({ inputPath: input, outputFormat: 'html', outputDir: out, outputName: '../../evil', options: {} }, ctx());
    expect(r.outputs[0]!.startsWith(out)).toBe(true);
  });

  it.each([
    ['missing input', 'nope.md', 'INPUT_NOT_FOUND'],
    ['unknown type', 'file.xyz', 'UNSUPPORTED_FORMAT'],
  ])('fails cleanly for %s', async (_label, name, code) => {
    if (name === 'file.xyz') await writeFile(join(ws.dir, name), 'x');
    const engine = makeEngine(ws.fs, [fakePlugin('md-html', ['md'], ['html'])]);
    await expect(engine.convert({ inputPath: join(ws.dir, name), outputFormat: 'html', outputDir: ws.dir, options: {} }, ctx())).rejects.toMatchObject({ code });
  });

  it('rejects empty and oversized inputs', async () => {
    await writeFile(join(ws.dir, 'empty.md'), '');
    await writeFile(join(ws.dir, 'big.md'), 'x'.repeat(100));
    const engine = makeEngine(ws.fs, [fakePlugin('md-html', ['md'], ['html'])], { maxInputBytes: 50 });
    await expect(engine.convert({ inputPath: join(ws.dir, 'empty.md'), outputFormat: 'html', outputDir: ws.dir, options: {} }, ctx())).rejects.toMatchObject({ code: 'INPUT_EMPTY' });
    await expect(engine.convert({ inputPath: join(ws.dir, 'big.md'), outputFormat: 'html', outputDir: ws.dir, options: {} }, ctx())).rejects.toMatchObject({ code: 'INPUT_TOO_LARGE' });
  });

  it('reports NO_CONVERTER_ROUTE when nothing can do the job', async () => {
    await writeFile(join(ws.dir, 'a.md'), 'x');
    const engine = makeEngine(ws.fs, [fakePlugin('md-html', ['md'], ['html'])]);
    await expect(engine.convert({ inputPath: join(ws.dir, 'a.md'), outputFormat: 'mp3', outputDir: ws.dir, options: {} }, ctx())).rejects.toMatchObject({ code: 'NO_CONVERTER_ROUTE' });
  });

  it('surfaces plugin validation errors and leaves no temp files', async () => {
    await writeFile(join(ws.dir, 'a.md'), 'x');
    const engine = makeEngine(ws.fs, [fakePlugin('md-html', ['md'], ['html'], { validate: () => invalid('CORRUPT_INPUT', 'bad bytes') })]);
    await expect(engine.convert({ inputPath: join(ws.dir, 'a.md'), outputFormat: 'html', outputDir: join(ws.dir, 'o'), options: {} }, ctx())).rejects.toMatchObject({ code: 'CORRUPT_INPUT' });
    expect(await readdir(join(ws.dir, '.tmp'))).toEqual([]);
  });

  it('turns an abort into CANCELLED and cleans up', async () => {
    await writeFile(join(ws.dir, 'a.md'), 'x');
    const engine = makeEngine(ws.fs, [fakePlugin('slow', ['md'], ['html'], { delayMs: 2000 })]);
    const ac = new AbortController();
    const p = engine.convert({ inputPath: join(ws.dir, 'a.md'), outputFormat: 'html', outputDir: join(ws.dir, 'o'), options: {} }, { ...ctx(), signal: ac.signal });
    setTimeout(() => ac.abort(), 30);
    await expect(p).rejects.toBeInstanceOf(ConversionError);
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(await readdir(join(ws.dir, '.tmp'))).toEqual([]);
  });
});
