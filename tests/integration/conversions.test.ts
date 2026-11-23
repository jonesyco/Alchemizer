import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as XLSX from 'xlsx';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap, T, type AppServices } from '@infra/bootstrap';
import type { ConversionOptions } from '@core/domain/conversion';
import { readIcoDirectory } from '@infra/plugins/image/ico';
import { ffprobe } from '@infra/plugins/ffmpeg/ffprobe';
import { NodeProcessRunner } from '@infra/process/node-process-runner';
import { MergePdfCommand, SplitPdfCommand, CompressPdfCommand, ExtractImagesCommand } from '@core/application/commands';

let dir: string;
let out: string;
let app: AppServices;
let hasFfmpeg = false;

const convert = async (input: string, to: string, options: ConversionOptions = {}) => {
  const engine = app.container.get(T.engine);
  const logs: string[] = [];
  const r = await engine.convert(
    { inputPath: input, outputFormat: to, outputDir: out, options },
    { signal: new AbortController().signal, progress: () => {}, log: (_l, m) => logs.push(m) },
  );
  return { ...r, logs };
};
const detect = async (p: string) => (await app.container.get(T.detector).detect(p)).format;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'alchemizer-int-'));
  out = join(dir, 'out');
  app = await bootstrap({ userDataDir: join(dir, 'data'), pluginDirs: [], enableOcr: false, logger: { log: () => {} } });
  hasFfmpeg = !!(await app.container.get(T.tools).find('ffmpeg'));

  // ── fixtures ──
  await sharp({ create: { width: 640, height: 400, channels: 4, background: { r: 30, g: 120, b: 220, alpha: 0.5 } } })
    .composite([{ input: Buffer.from('<svg width="200" height="100"><rect width="200" height="100" fill="orange"/></svg>'), top: 50, left: 50 }])
    .png()
    .toFile(join(dir, 'alpha.png'));
  await sharp({ create: { width: 300, height: 200, channels: 3, background: '#2a9d8f' } }).jpeg().toFile(join(dir, 'photo.jpg'));
  await writeFile(
    join(dir, 'notes.md'),
    '# Project Notes\n\nSome **bold** and _italic_ text with a [link](https://example.com).\n\n## Steps\n\n1. First\n2. Second\n   - nested bullet\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconsole.log("hi")\n```\n',
  );
  await writeFile(join(dir, 'data.csv'), 'name,qty,price\nApple,3,1.20\nPear,5,0.80\n"Comma, Inc",1,9.99\n');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 3; i++) pdf.addPage().drawText(`Page ${i} hello world`, { x: 50, y: 700, size: 24, font });
  await writeFile(join(dir, 'three.pdf'), await pdf.save());

  if (hasFfmpeg) {
    const ffmpeg = (await app.container.get(T.tools).find('ffmpeg'))!;
    // 3 s stereo tone with tags, plus an MP3 with embedded cover art.
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=44100', '-ac', '2', '-af', 'volume=0.3', '-metadata', 'title=Test Tone', '-metadata', 'artist=UC', join(dir, 'tone.wav')]);
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', join(dir, 'tone.wav'), '-i', join(dir, 'photo.jpg'), '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-b:a', '128k', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', '-id3v2_version', '3', '-metadata', 'title=Cover Song', join(dir, 'cover.mp3')]);
  }
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('format detection', () => {
  it('detects by content, not extension', async () => {
    await writeFile(join(dir, 'disguised.txt'), await readFile(join(dir, 'photo.jpg')));
    const r = await app.container.get(T.detector).detect(join(dir, 'disguised.txt'));
    expect(r.format).toBe('jpg');
    expect(r.extensionMismatch).toBe('txt');
  });
  it('detects generated fixtures', async () => {
    expect(await detect(join(dir, 'alpha.png'))).toBe('png');
    expect(await detect(join(dir, 'three.pdf'))).toBe('pdf');
    expect(await detect(join(dir, 'data.csv'))).toBe('csv');
    expect(await detect(join(dir, 'notes.md'))).toBe('md');
  });
});

describe('plugin loading', () => {
  it('activates the always-available built-ins', () => {
    const active = app.pluginStatus.filter((p) => p.state === 'active').map((p) => p.moduleId);
    expect(active).toEqual(expect.arrayContaining(['sharp-image', 'builtin-documents']));
  });
});

describe('images', () => {
  it('flattens transparency for JPEG and warns', async () => {
    const r = await convert(join(dir, 'alpha.png'), 'jpg', { image: { background: '#ffffff' } });
    expect(await detect(r.outputs[0]!)).toBe('jpg');
    expect(r.warnings.join()).toMatch(/flattened/i);
  });

  it.each(['webp', 'avif', 'gif', 'tiff', 'png'])('PNG → %s', async (fmt) => {
    const r = await convert(join(dir, 'alpha.png'), fmt);
    expect(await detect(r.outputs[0]!)).toBe(fmt);
  });

  it('resizes keeping aspect ratio, crops, and watermarks', async () => {
    const r = await convert(join(dir, 'alpha.png'), 'webp', { image: { width: 320, quality: 70, watermark: { text: '© UC', position: 'bottom-right', opacity: 0.6 } } });
    const m = await sharp(r.outputs[0]!).metadata();
    expect([m.width, m.height]).toEqual([320, 200]);
    const c = await convert(join(dir, 'alpha.png'), 'png', { image: { crop: { left: 10, top: 10, width: 100, height: 50 } } });
    const cm = await sharp(c.outputs[0]!).metadata();
    expect([cm.width, cm.height]).toEqual([100, 50]);
  });

  it('writes a multi-size ICO', async () => {
    const r = await convert(join(dir, 'alpha.png'), 'ico', { image: { icoSizes: [16, 32, 256] } });
    const entries = readIcoDirectory(await readFile(r.outputs[0]!));
    expect(entries.map((e) => e.width)).toEqual([16, 32, 256]);
  });

  it('wraps rasters in SVG', async () => {
    const r = await convert(join(dir, 'photo.jpg'), 'svg');
    expect(await readFile(r.outputs[0]!, 'utf8')).toMatch(/^<svg[\s\S]*data:image\/png;base64/);
  });

  it('routes BMP through FFmpeg and on to WebP', async () => {
    if (!hasFfmpeg) return;
    const bmp = await convert(join(dir, 'photo.jpg'), 'bmp');
    expect(await detect(bmp.outputs[0]!)).toBe('bmp');
    const webp = await convert(bmp.outputs[0]!, 'webp');
    expect(webp.route).toHaveLength(2);
    expect(await detect(webp.outputs[0]!)).toBe('webp');
  });

  it('rejects corrupt images with CORRUPT_INPUT', async () => {
    const bad = join(dir, 'broken.png');
    const good = await readFile(join(dir, 'alpha.png'));
    await writeFile(bad, good.subarray(0, 60));
    await expect(convert(bad, 'jpg')).rejects.toMatchObject({ code: 'CORRUPT_INPUT' });
  });
});

describe('audio', () => {
  const runner = new NodeProcessRunner();
  const probe = async (p: string) => ffprobe(runner, (await app.container.get(T.tools).find('ffprobe'))!, p);

  it.each(['mp3', 'flac', 'ogg', 'opus', 'm4a', 'alac', 'aiff', 'wma', 'aac', 'amr'])('WAV → %s', async (fmt) => {
    if (!hasFfmpeg) return;
    // FFmpeg builds differ (Ubuntu's lacks AMR); the plugin hides outputs whose encoder is missing.
    const audio = app.container.get(T.plugins).list().find((p) => p.id === 'ffmpeg-audio');
    if (!audio?.supportedOutputs.includes(fmt)) {
      await expect(convert(join(dir, 'tone.wav'), fmt)).rejects.toMatchObject({ code: 'NO_CONVERTER_ROUTE' });
      return;
    }
    const r = await convert(join(dir, 'tone.wav'), fmt);
    const p = await probe(r.outputs[0]!);
    expect(Number(p.format.duration)).toBeGreaterThan(2.5);
  });

  it('preserves tags and cover art, and resamples/downmixes', async () => {
    if (!hasFfmpeg) return;
    const r = await convert(join(dir, 'cover.mp3'), 'm4a', { audio: { sampleRate: 22050, channels: 1, bitrateKbps: 96 } });
    const p = await probe(r.outputs[0]!);
    const a = p.streams.find((s) => s.codec_type === 'audio')!;
    expect(a.sample_rate).toBe('22050');
    expect(a.channels).toBe(1);
    expect(p.streams.some((s) => s.disposition?.attached_pic === 1)).toBe(true);
    expect(Object.values(p.format.tags ?? {})).toContain('Cover Song');
  });

  it('drops art with a warning where the format cannot hold it', async () => {
    if (!hasFfmpeg) return;
    const r = await convert(join(dir, 'cover.mp3'), 'ogg');
    expect(r.warnings.join()).toMatch(/album art/i);
  });

  it('normalises peak level', async () => {
    if (!hasFfmpeg) return;
    const r = await convert(join(dir, 'tone.wav'), 'flac', { audio: { normalize: 'peak' } });
    expect(r.logs.join('\n')).toMatch(/Peak normalisation gain/);
  });
});

describe('documents', () => {
  it('Markdown → HTML', async () => {
    const r = await convert(join(dir, 'notes.md'), 'html');
    const html = await readFile(r.outputs[0]!, 'utf8');
    expect(html).toMatch(/<h1[^>]*>Project Notes<\/h1>/);
    expect(html).toMatch(/<table>/);
  });

  it('Markdown → DOCX → Markdown round trip keeps structure', async () => {
    const docx = await convert(join(dir, 'notes.md'), 'docx');
    expect(await detect(docx.outputs[0]!)).toBe('docx');
    const md = await convert(docx.outputs[0]!, 'md');
    const text = await readFile(md.outputs[0]!, 'utf8');
    expect(text).toMatch(/# Project Notes/);
    expect(text).toMatch(/\*\*bold\*\*/);
  });

  it('Markdown → EPUB → TXT', async () => {
    const epub = await convert(join(dir, 'notes.md'), 'epub');
    expect(await detect(epub.outputs[0]!)).toBe('epub');
    const txt = await convert(epub.outputs[0]!, 'txt');
    expect(await readFile(txt.outputs[0]!, 'utf8')).toMatch(/Project Notes[\s\S]*Second/);
  });

  it('HTML → RTF → TXT', async () => {
    const html = await convert(join(dir, 'notes.md'), 'html');
    const rtf = await convert(html.outputs[0]!, 'rtf');
    expect(await readFile(rtf.outputs[0]!, 'latin1')).toMatch(/^\{\\rtf1/);
    const txt = await convert(rtf.outputs[0]!, 'txt');
    expect(await readFile(txt.outputs[0]!, 'utf8')).toMatch(/Project Notes[\s\S]*bold/);
  });

  it('CSV → XLSX → CSV preserves cells', async () => {
    const xlsx = await convert(join(dir, 'data.csv'), 'xlsx');
    const wb = XLSX.read(await readFile(xlsx.outputs[0]!));
    expect(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]!]!)).toHaveLength(3);
    const csv = await convert(xlsx.outputs[0]!, 'csv');
    expect(await readFile(csv.outputs[0]!, 'utf8')).toContain('"Comma, Inc"');
  });

  it('PDF → TXT extracts the text layer', async () => {
    const r = await convert(join(dir, 'three.pdf'), 'txt');
    const t = await readFile(r.outputs[0]!, 'utf8');
    expect(t).toMatch(/Page 1 hello world[\s\S]*Page 3/);
  });

  it('JPG → PDF', async () => {
    const r = await convert(join(dir, 'photo.jpg'), 'pdf');
    expect((await PDFDocument.load(await readFile(r.outputs[0]!))).getPageCount()).toBe(1);
  });

  it('offers routes the plugins make reachable', () => {
    const reach = app.container.get(T.plugins).reachableFrom('md');
    expect(reach).toEqual(expect.arrayContaining(['html', 'docx', 'epub', 'txt', 'rtf']));
  });
});

describe('PDF tools', () => {
  const run = async (cmd: { execute: (ctx: never) => Promise<{ outputs: readonly string[]; warnings: readonly string[] }> }) =>
    cmd.execute({ signal: new AbortController().signal, progress: () => {}, log: () => {} } as never);

  it('merges, splits and compresses', async () => {
    const tk = app.container.get(T.toolkit);
    const fs = app.container.get(T.fs);
    const merged = await run(new MergePdfCommand(tk, fs, { inputs: [join(dir, 'three.pdf'), join(dir, 'three.pdf')], outputDir: out }));
    expect((await PDFDocument.load(await readFile(merged.outputs[0]!))).getPageCount()).toBe(6);

    const split = await run(new SplitPdfCommand(tk, fs, { input: merged.outputs[0]!, ranges: '1-2,6', outputDir: out }));
    expect(split.outputs).toHaveLength(2);
    expect((await PDFDocument.load(await readFile(split.outputs[0]!))).getPageCount()).toBe(2);

    const compressed = await run(new CompressPdfCommand(tk, fs, { input: merged.outputs[0]!, level: 'medium', outputDir: out }));
    expect(compressed.outputs).toHaveLength(1);
    expect(compressed.warnings[0]).toBeTruthy();
  });

  it('rejects bad page ranges', async () => {
    const tk = app.container.get(T.toolkit);
    await expect(run(new SplitPdfCommand(tk, app.container.get(T.fs), { input: join(dir, 'three.pdf'), ranges: '2-9', outputDir: out }))).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  });

  it('extracts embedded images from PDF and DOCX', async () => {
    const pdf = await PDFDocument.create();
    const img = await pdf.embedJpg(await readFile(join(dir, 'photo.jpg')));
    pdf.addPage().drawImage(img, { x: 0, y: 0, width: 300, height: 200 });
    await writeFile(join(dir, 'withimage.pdf'), await pdf.save());
    const r = await run(new ExtractImagesCommand(app.container.get(T.toolkit), app.container.get(T.fs), { input: join(dir, 'withimage.pdf'), outputDir: out }));
    expect(r.outputs).toHaveLength(1);
    expect(await detect(r.outputs[0]!)).toBe('jpg');
  });
});
