import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap, T, type AppServices } from '@infra/bootstrap';
import type { ConversionOptions } from '@core/domain/conversion';
import type { SpeechSynthesizer, SynthesizeOptions } from '@core/application/ports';
import { ConversionError } from '@core/domain/errors';
import { KokoroSynthesizer, nodeWorkerSpawner } from '@infra/speech/kokoro-synthesizer';
import { htmlToDocx, htmlToEpub } from '@infra/plugins/documents/office';
import { voiceSample } from '@infra/speech/voice-sample';
import { SpeechPool, speechLayout } from '@infra/speech/speech-pool';

const FAKE = resolve(__dirname, '../fixtures/fake-speech-worker.mjs');

let dir: string;
let out: string;
let app: AppServices;
let ffmpeg: string | null = null;
let ffprobePath: string | null = null;
let spawns = 0;
const fake = () => new KokoroSynthesizer(nodeWorkerSpawner(FAKE, { onSpawn: () => spawns++ }), join(dir, 'models'), { idleMs: 60_000 });

/** Counts calls and can abort a job after N of them (to test resuming). */
class Counting implements SpeechSynthesizer {
  calls = 0;
  abortAfter: { n: number; ctl: AbortController } | null = null;
  constructor(private readonly inner: SpeechSynthesizer) {}
  get sampleRate() {
    return this.inner.sampleRate;
  }
  status() {
    return this.inner.status();
  }
  async synthesize(text: string, o: SynthesizeOptions) {
    this.calls++;
    const r = await this.inner.synthesize(text, o);
    if (this.abortAfter && this.calls >= this.abortAfter.n) this.abortAfter.ctl.abort();
    return r;
  }
  dispose() {
    return this.inner.dispose();
  }
}
let counting: Counting;

const convert = async (input: string, to: string, options: ConversionOptions = {}, signal = new AbortController().signal) => {
  const logs: string[] = [];
  const r = await app.container.get(T.engine).convert({ inputPath: input, outputFormat: to, outputDir: out, options }, { signal, progress: () => {}, log: (_l, m) => logs.push(m) });
  return { ...r, logs: logs.join('\n') };
};

const chapters = (file: string) => {
  const json = JSON.parse(execFileSync(ffprobePath!, ['-v', 'error', '-print_format', 'json', '-show_chapters', '-show_format', file], { encoding: 'utf8' }));
  return {
    titles: (json.chapters as { tags?: { title?: string } }[]).map((c) => c.tags?.title),
    duration: Number(json.format.duration),
    tags: Object.fromEntries(Object.entries(json.format.tags ?? {}).map(([k, v]) => [k.toLowerCase(), v])) as Record<string, string>,
  };
};

const BOOK_MD = `# The Test Book

A short opening paragraph before the first chapter.

## The Beginning

It was a bright cold day in April. The clocks were striking thirteen.

## The Middle

Things happened, as they tend to do. Then more things happened.

## The End

Everyone went home. Nobody was surprised.
`;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'alchemizer-speech-'));
  out = join(dir, 'out');
  counting = new Counting(fake());
  app = await bootstrap({ userDataDir: join(dir, 'data'), pluginDirs: [], enableOcr: false, speech: counting, logger: { log: () => {} } });
  ffmpeg = await app.container.get(T.tools).find('ffmpeg');
  ffprobePath = await app.container.get(T.tools).find('ffprobe');
  await writeFile(join(dir, 'book.md'), BOOK_MD);
}, 60_000);

afterAll(async () => {
  await counting?.dispose();
  await rm(dir, { recursive: true, force: true });
});

describe('speech engine process', () => {
  it('starts the worker, reports the download, and returns samples', async () => {
    const s = fake();
    const progress: number[] = [];
    const samples = await s.synthesize('Hello there.', { voice: 'af_heart', speed: 1, onDownload: (f) => progress.push(f) });
    expect(samples).toBeInstanceOf(Float32Array);
    expect(samples.length).toBeGreaterThan(24000 * 0.2);
    expect(progress).toEqual([0.25, 0.5, 1]);
    expect((await s.status()).downloadProgress).toBeUndefined();
    await s.dispose();
  });

  it('cancels promptly when the job is aborted', async () => {
    const s = fake();
    const ctl = new AbortController();
    const p = s.synthesize('Some words.', { voice: 'af_heart', speed: 1, signal: ctl.signal });
    ctl.abort();
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' });
    await s.dispose();
  });

  it('survives a worker crash: the call fails, the next one starts a fresh worker', async () => {
    const before = spawns;
    const s = fake();
    await expect(s.synthesize('CRASH now', { voice: 'af_heart', speed: 1 })).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect((await s.synthesize('Fine again.', { voice: 'af_heart', speed: 1 })).length).toBeGreaterThan(0);
    expect(spawns - before).toBe(2);
    await s.dispose();
  });

  it('explains a failed model download', async () => {
    const s = new KokoroSynthesizer(nodeWorkerSpawner(FAKE, { args: ['fail-init'] }), join(dir, 'models'));
    const err = (await s.synthesize('Hi.', { voice: 'af_heart', speed: 1 }).catch((e) => e)) as ConversionError;
    expect(err.code).toBe('MISSING_TOOL');
    expect(err.message).toMatch(/could not be downloaded.*internet/);
    await s.dispose();
  });

  it('shuts the worker down when idle', async () => {
    const before = spawns;
    const s = new KokoroSynthesizer(nodeWorkerSpawner(FAKE, { onSpawn: () => spawns++ }), join(dir, 'models'), { idleMs: 50 });
    await s.synthesize('One.', { voice: 'af_heart', speed: 1 });
    await new Promise((r) => setTimeout(r, 200));
    await s.synthesize('Two.', { voice: 'af_heart', speed: 1 });
    expect(spawns - before).toBe(2);
    await s.dispose();
  });

  it('reports the model as not installed until its files exist', async () => {
    expect(await fake().status()).toMatchObject({ installed: false, downloadBytes: expect.any(Number) });
  });

  it('caches voice samples per voice and speed', async () => {
    const s = fake();
    const a = await voiceSample(s, 'bf_emma', 1, join(dir, 'samples'));
    const b = await voiceSample(s, 'bf_emma', 1.0, join(dir, 'samples'));
    expect(a).toBe(b);
    expect(a).toMatch(/sample-bf_emma-1\.00\.wav$/);
    await expect(voiceSample(s, 'nope', 1, join(dir, 'samples'))).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await s.dispose();
  });
});

describe.runIf(!!process.env['PATH'])('read aloud', () => {
  const need = () => !!ffmpeg && !!ffprobePath;

  it('offers audio targets for documents', async () => {
    const plugins = app.container.get(T.plugins);
    expect(plugins.reachableFrom('docx')).toEqual(expect.arrayContaining(['wav']));
    if (!need()) return;
    expect(plugins.reachableFrom('pdf')).toEqual(expect.arrayContaining(['mp3', 'm4b']));
    expect(plugins.planRoute('md', 'm4b')!.map((s) => s.plugin.id)).toEqual(['speech-kokoro']);
    expect(plugins.planRoute('pdf', 'mp3')!.map((s) => `${s.from}>${s.to}`)).toEqual(['pdf>txt', 'txt>mp3']);
  });

  it('turns Markdown into an M4B audiobook with one chapter per section', async () => {
    if (!need()) return;
    const r = await convert(join(dir, 'book.md'), 'm4b', { speech: { voice: 'bf_emma' } });
    expect(r.outputs[0]).toMatch(/book\.m4b$/);
    expect((await app.container.get(T.detector).detect(r.outputs[0]!)).format).toBe('m4b');
    const c = chapters(r.outputs[0]!);
    expect(c.titles).toEqual(['The Test Book', 'The Beginning', 'The Middle', 'The End']);
    expect(c.tags.title).toBe('The Test Book');
    expect(c.tags.genre).toBe('Audiobook');
    expect(c.duration).toBeGreaterThan(3);
    expect(r.logs).toMatch(/4 chapter\(s\).*voice Emma/);
  });

  it('writes MP3 chapters too, and reads faster at a higher speed', async () => {
    if (!need()) return;
    const normal = chapters((await convert(join(dir, 'book.md'), 'mp3')).outputs[0]!);
    const fast = chapters((await convert(join(dir, 'book.md'), 'mp3', { speech: { speed: 1.4 } })).outputs[0]!);
    expect(normal.titles).toHaveLength(4);
    expect(fast.duration).toBeLessThan(normal.duration * 0.85);
  });

  it('reads DOCX, EPUB and HTML', async () => {
    if (!need()) return;
    const html = '<h1>Report</h1><h2>Summary</h2><p>Sales went up. Costs went down.</p><h2>Outlook</h2><p>We expect more of the same.</p>';
    await writeFile(join(dir, 'report.docx'), (await htmlToDocx(html, 'Report')).buffer);
    await writeFile(join(dir, 'story.epub'), await htmlToEpub(html, 'Story'));
    await writeFile(join(dir, 'page.html'), `<!doctype html><title>Page</title><body>${html}<script>alert(1)</script></body>`);
    const docx = chapters((await convert(join(dir, 'report.docx'), 'opus')).outputs[0]!);
    // "Report" has no text of its own, so it's read at the start of the first chapter rather than being a chapter.
    expect(docx.titles).toEqual(['Summary', 'Outlook']);
    expect(chapters((await convert(join(dir, 'story.epub'), 'm4b')).outputs[0]!).duration).toBeGreaterThan(1);
    const wav = await convert(join(dir, 'page.html'), 'wav');
    expect((await app.container.get(T.detector).detect(wav.outputs[0]!)).format).toBe('wav');
  });

  it('reads a PDF through its text layer, without page numbers or running headers', async () => {
    if (!need()) return;
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 4; i++) {
      const page = pdf.addPage([400, 400]);
      page.drawText('Quarterly Report', { x: 40, y: 370, size: 10, font });
      page.drawText(`This is the body of page ${['one', 'two', 'three', 'four'][i]}.`, { x: 40, y: 200, size: 12, font });
      page.drawText(String(i + 1), { x: 200, y: 20, size: 10, font });
    }
    await writeFile(join(dir, 'report.pdf'), await pdf.save());
    const meta = await app.container.get(T.probe).probe(join(dir, 'report.pdf'), 'pdf');
    expect(meta.wordCount).toBeGreaterThan(20);
    const r = await convert(join(dir, 'report.pdf'), 'mp3');
    expect(r.route).toEqual(['pdf→txt (pdf-reader)', 'txt→mp3 (speech-kokoro)']);
    // Title comes from the user's file name, not the intermediate "step1.txt".
    expect(chapters(r.outputs[0]!).tags.title).toBe('report');
  });

  it('resumes an interrupted job instead of starting over', async () => {
    if (!need()) return;
    const long = Array.from({ length: 12 }, (_, i) => `## Section ${i + 1}\n\nParagraph number ${i + 1} is here. It has two sentences.\n`).join('\n');
    await writeFile(join(dir, 'long.md'), `# Long\n\n${long}`);
    const ctl = new AbortController();
    counting.calls = 0;
    counting.abortAfter = { n: 10, ctl };
    await expect(convert(join(dir, 'long.md'), 'mp3', { speech: { voice: 'am_michael' } }, ctl.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
    counting.abortAfter = null;
    const firstRun = counting.calls;
    counting.calls = 0;
    const r = await convert(join(dir, 'long.md'), 'mp3', { speech: { voice: 'am_michael' } });
    // 25 passages: the book title, then a heading and a paragraph per section.
    expect(r.logs).toMatch(/Resuming at passage 11 of 25/);
    // Ten passages were voiced; the eleventh call saw the cancellation.
    expect(firstRun).toBe(11);
    expect(counting.calls).toBe(15);
    expect(chapters(r.outputs[0]!).titles).toHaveLength(12);
  });

  it('skips a passage the model cannot read, with a warning', async () => {
    if (!need()) return;
    await writeFile(join(dir, 'broken.txt'), 'A fine sentence.\n\nA BROKEN sentence.\n\nAnother fine one.\n\nAnd one more.\n\nThe last one.');
    const r = await convert(join(dir, 'broken.txt'), 'mp3');
    expect(r.warnings.join(' ')).toMatch(/1 passage\(s\) could not be read/);
  });

  it('refuses a document with nothing to read', async () => {
    await writeFile(join(dir, 'empty.html'), '<html><body><img src="x.png"><p> </p></body></html>');
    await expect(convert(join(dir, 'empty.html'), 'wav')).rejects.toMatchObject({ code: 'INPUT_EMPTY' });
  });

  it('estimates the audio size before converting', async () => {
    const info = await app.container.get(T.engine).inspect(join(dir, 'book.md'));
    expect(info.metadata?.wordCount).toBeGreaterThan(40);
    expect(app.container.get(T.engine).estimate(info, 'wav', {})).toBeGreaterThan(24000 * 2 * 10);
  });
});

describe('faster read-aloud (several engines)', () => {
  const opts = { voice: 'af_heart', speed: 1 };
  /** Puts stand-in model files where status() looks, as after a finished download. */
  const installModel = async (root: string) => {
    const m = join(root, 'onnx-community', 'Kokoro-82M-v1.0-ONNX');
    await mkdir(join(m, 'onnx'), { recursive: true });
    await Promise.all([writeFile(join(m, 'onnx', 'model.onnx'), 'x'), writeFile(join(m, 'tokenizer.json'), '{}'), writeFile(join(m, 'config.json'), '{}')]);
  };

  it('downloads with one engine, then spreads passages across the pool', async () => {
    const models = join(dir, 'pool-models');
    let n = 0;
    const pool = new SpeechPool((threads) => new KokoroSynthesizer(nodeWorkerSpawner(FAKE, { args: ['jitter'], onSpawn: () => n++ }), models, { threads, idleMs: 60_000 }), { workers: 3, threads: 2 });
    await pool.synthesize('First.', opts);
    expect(n).toBe(1); // model not on disk yet: only one engine, so it downloads once
    await installModel(models);
    const many = await Promise.all(Array.from({ length: 6 }, (_, i) => pool.synthesize(`Passage number ${i}.`, opts)));
    expect(many.every((a) => a.length > 0)).toBe(true);
    expect(n).toBe(3);
    expect(pool.parallelism).toBe(3);
    pool.setLayout({ workers: 1, threads: 4 });
    expect(pool.parallelism).toBe(1);
    await pool.synthesize('After the switch.', opts);
    expect(n).toBe(4); // a fresh engine with the new thread count
    await pool.dispose();
  });

  it('produces exactly the same audio as reading one passage at a time', async () => {
    if (!ffmpeg) return;
    const models = join(dir, 'par-models');
    await installModel(models);
    const pool = new SpeechPool((threads) => new KokoroSynthesizer(nodeWorkerSpawner(FAKE, { args: ['jitter'] }), models, { threads, idleMs: 60_000 }), { workers: 3, threads: 2 });
    const parApp = await bootstrap({ userDataDir: join(dir, 'par-data'), pluginDirs: [], enableOcr: false, speech: pool, logger: { log: () => {} } });
    const long = Array.from({ length: 8 }, (_, i) => `## Part ${i + 1}\n\nSentence ${i + 1} of the story. Another line follows it here.\n`).join('\n');
    await writeFile(join(dir, 'par.md'), `# Parallel\n\n${long}`);
    const logs: string[] = [];
    const par = await parApp.container.get(T.engine).convert({ inputPath: join(dir, 'par.md'), outputFormat: 'wav', outputDir: join(dir, 'par-out'), options: {} }, { signal: new AbortController().signal, progress: () => {}, log: (_l, m) => logs.push(m) });
    const seq = await convert(join(dir, 'par.md'), 'wav');
    expect(logs.join('\n')).toMatch(/Reading with 3 voice engines/);
    expect((await readFile(par.outputs[0]!)).equals(await readFile(seq.outputs[0]!))).toBe(true);
    await pool.dispose();
  });

  it('chooses a layout from the core count', () => {
    expect(speechLayout(false, 14)).toEqual({ workers: 1, threads: 7 });
    expect(speechLayout(true, 4)).toEqual(speechLayout(false, 4));
    expect(speechLayout(true, 14)).toEqual({ workers: 3, threads: 4 });
    expect(speechLayout(true, 8)).toEqual({ workers: 2, threads: 4 });
    expect(speechLayout(true, 32)).toEqual({ workers: 3, threads: 4 });
  });
});

// Real model: opt-in (downloads about 330 MB once). ALCHEMIZER_TEST_TTS=1 npm test
describe.runIf(process.env['ALCHEMIZER_TEST_TTS'] === '1')('Kokoro voice (real model)', () => {
  const worker = resolve(__dirname, '../../src/infrastructure/speech/kokoro-worker.ts');
  const cache = process.env['ALCHEMIZER_TTS_CACHE'] ?? resolve(__dirname, '../.tmp/models');

  it('speaks a sentence', async () => {
    expect(existsSync(worker)).toBe(true);
    const s = new KokoroSynthesizer(nodeWorkerSpawner(worker), cache);
    try {
      const samples = await s.synthesize('The quick brown fox jumps over the lazy dog.', { voice: 'af_heart', speed: 1 });
      const seconds = samples.length / s.sampleRate;
      const rms = Math.sqrt(samples.reduce((a, x) => a + x * x, 0) / samples.length);
      expect(seconds).toBeGreaterThan(1.5);
      expect(seconds).toBeLessThan(6);
      expect(rms).toBeGreaterThan(0.01);
      expect((await s.status()).installed).toBe(true);
    } finally {
      await s.dispose();
    }
  }, 600_000);

  it('reads a document into an audiobook at a natural pace', async () => {
    if (!ffmpeg) return;
    const real = new KokoroSynthesizer(nodeWorkerSpawner(worker), cache);
    const realApp = await bootstrap({ userDataDir: join(dir, 'real'), pluginDirs: [], enableOcr: false, speech: real, logger: { log: () => {} } });
    try {
      const r = await realApp.container.get(T.engine).convert(
        { inputPath: join(dir, 'book.md'), outputFormat: 'm4b', outputDir: join(dir, 'real-out'), options: { speech: { voice: 'af_heart' } } },
        { signal: new AbortController().signal, progress: () => {}, log: () => {} },
      );
      const c = chapters(r.outputs[0]!);
      expect(c.titles).toEqual(['The Test Book', 'The Beginning', 'The Middle', 'The End']);
      // 47 words at roughly 2–3.5 words a second, plus pauses.
      expect(c.duration).toBeGreaterThan(12);
      expect(c.duration).toBeLessThan(35);
    } finally {
      await real.dispose();
    }
  }, 600_000);
});
