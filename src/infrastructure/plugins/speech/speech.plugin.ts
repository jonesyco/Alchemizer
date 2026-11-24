import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import mammoth from 'mammoth';
import { marked } from 'marked';
import type { ConversionRequest, ConversionResult, InputFile, ValidationResult } from '../../../core/domain/conversion';
import { invalid, VALID } from '../../../core/domain/conversion';
import { ConversionError } from '../../../core/domain/errors';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import { DEFAULT_VOICE, VOICES } from '../../../core/domain/speech';
import type { PluginEnvironment, PluginLoadResult, PluginModule } from '../../../core/application/plugin-loader';
import type { ProcessRunner, SpeechSynthesizer } from '../../../core/application/ports';
import { assertExitOk } from '../../process/node-process-runner';
import { epubToHtml } from '../documents/office';
import { htmlDocument, readText } from '../documents/html-utils';
import { listEncoders } from '../ffmpeg/ffprobe';
import { planUnits, scriptFromHtml, scriptFromText, wordCount, type SpeechScript, type SpeechUnit } from '../../speech/script';

/** Output encoders, tuned for a single speaking voice (mono, modest bitrates). */
const OUTPUTS: Record<string, { encoder: string; muxer: string; kbps?: number; args?: string[] }> = {
  mp3: { encoder: 'libmp3lame', muxer: 'mp3', kbps: 64, args: ['-id3v2_version', '3'] },
  m4b: { encoder: 'aac', muxer: 'ipod', kbps: 64, args: ['-movflags', '+faststart'] },
  m4a: { encoder: 'aac', muxer: 'ipod', kbps: 64, args: ['-movflags', '+faststart'] },
  opus: { encoder: 'libopus', muxer: 'opus', kbps: 32 },
  ogg: { encoder: 'libvorbis', muxer: 'ogg', kbps: 64 },
  flac: { encoder: 'flac', muxer: 'flac' },
  wav: { encoder: 'pcm_s16le', muxer: 'wav' },
};

const INPUTS = ['txt', 'md', 'html', 'docx', 'epub'];
const MODEL_TAG = 'kokoro-82m-v1.0';
const stem = (p: string) => basename(p, extname(p));

interface ResumeState {
  key: string;
  done: number;
  samples: number;
  chapterStarts: number[];
  skipped: number;
}

/**
 * Reads documents aloud. The text is voiced one chunk at a time into a raw
 * sample file kept in a cache outside the job's temp folder, so a paused,
 * cancelled or crashed job picks up where it stopped instead of starting a
 * multi-hour book again. FFmpeg then encodes it with chapter markers.
 */
export class SpeechPlugin implements ConverterPlugin {
  readonly id = 'speech-kokoro';
  readonly name = 'Read aloud (Kokoro)';
  readonly category = 'audio' as const;
  readonly supportedInputs = INPUTS;
  readonly supportedOutputs: string[];
  readonly priority = 60;

  constructor(
    private readonly speech: SpeechSynthesizer,
    private readonly runner: ProcessRunner,
    private readonly ffmpeg: string | null,
    private readonly cacheRoot: string,
    outputs: string[],
  ) {
    this.supportedOutputs = outputs;
  }

  async validate(input: InputFile): Promise<ValidationResult> {
    return input.size > 0 ? VALID : invalid('INPUT_EMPTY', 'The document is empty.');
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const out = OUTPUTS[req.outputFormat];
    if (!out) throw new ConversionError('UNSUPPORTED_FORMAT', `Cannot read aloud to ${req.outputFormat}`);
    const voice = req.options.speech?.voice ?? DEFAULT_VOICE;
    const voiceInfo = VOICES.find((v) => v.id === voice);
    if (!voiceInfo) throw new ConversionError('INVALID_OPTIONS', `Unknown voice "${voice}".`);
    const speed = Math.min(1.4, Math.max(0.7, req.options.speech?.speed ?? 1));
    const warnings: string[] = [];

    ctx.reportProgress(0, 'reading the document');
    const script = await readScript(req.input);
    const units = planUnits(script, speed);
    if (units.length === 0) {
      throw new ConversionError('INPUT_EMPTY', 'No readable text was found. If this is a scanned PDF, turn on OCR in the document settings.');
    }
    const allText = units.map((u) => u.text).join(' ');
    if (latinShare(allText) < 0.6) warnings.push('The voices speak English; text in other scripts will not be read correctly.');
    ctx.log('info', `${wordCount(allText).toLocaleString('en')} words in ${script.chapters.length} chapter(s), ${units.length} passages, voice ${voiceInfo.name}.`);

    // ── Voice every passage, resuming from the cache when possible ─────────
    const key = createHash('sha256').update(JSON.stringify({ m: MODEL_TAG, voice, speed, units })).digest('hex');
    const dir = join(this.cacheRoot, key.slice(0, 32));
    await mkdir(dir, { recursive: true });
    const pcmPath = join(dir, 'audio.f32');
    const statePath = join(dir, 'state.json');
    const state = await loadState(statePath, pcmPath, key);
    if (state.done > 0) ctx.log('info', `Resuming at passage ${state.done + 1} of ${units.length}.`);

    const totalChars = units.reduce((s, u) => s + u.text.length, 0);
    let doneChars = units.slice(0, state.done).reduce((s, u) => s + u.text.length, 0);
    const startedChars = doneChars;
    const startedAt = Date.now();
    const rate = this.speech.sampleRate;
    const fh = await open(pcmPath, 'r+').catch(() => open(pcmPath, 'w+'));
    await fh.truncate(state.samples * 4);
    let downloading = false;
    const onDownload = (f: number) => {
      downloading = f < 1;
      ctx.reportProgress((doneChars / totalChars) * 0.95, f < 1 ? `downloading the voice model (${Math.round(f * 100)}%)` : 'loading the voice');
    };
    // With several engine processes, passages are voiced ahead and written in order,
    // so the audio file and the resume state stay sequential.
    const parallel = this.speech.parallelism ?? 1;
    const ahead = parallel > 1 ? parallel * 2 : 1;
    const inflight = new Map<number, Promise<Float32Array | null>>();
    const launch = (j: number) => {
      if (j >= units.length || inflight.has(j)) return;
      const p = this.voice(units[j]!, voice, speed, ctx, onDownload);
      p.catch(() => undefined); // awaited in order below; avoid unhandled rejections meanwhile
      inflight.set(j, p);
    };
    if (parallel > 1) ctx.log('info', `Reading with ${parallel} voice engines in parallel.`);
    try {
      for (let i = state.done; i < units.length; i++) {
        const u = units[i]!;
        if (state.chapterStarts[u.chapter] === undefined) state.chapterStarts[u.chapter] = state.samples;
        for (let j = i; j < i + ahead; j++) launch(j);
        const voiced = await inflight.get(i)!;
        inflight.delete(i);
        if (!voiced) state.skipped++;
        const body = voiced ? trimSilence(voiced, rate) : new Float32Array(0);
        const pause = new Float32Array(Math.round((u.pauseAfterMs / 1000) * rate));
        await fh.write(toBytes(body), 0, body.length * 4, state.samples * 4);
        await fh.write(toBytes(pause), 0, pause.length * 4, (state.samples + body.length) * 4);
        state.samples += body.length + pause.length;
        state.done = i + 1;
        doneChars += u.text.length;
        await writeFile(statePath, JSON.stringify(state));
        if (state.skipped > Math.max(3, units.length * 0.05)) {
          throw new ConversionError('TOOL_FAILED', 'The voice model failed on too many passages of this document.');
        }
        ctx.reportProgress((doneChars / totalChars) * 0.95, progressLabel(script, u, startedAt, doneChars - startedChars, totalChars - doneChars, downloading));
      }
    } finally {
      await fh.close();
    }
    if (state.skipped) warnings.push(`${state.skipped} passage(s) could not be read and were skipped.`);

    // ── Encode ─────────────────────────────────────────────────────────────
    ctx.reportProgress(0.95, 'encoding');
    const duration = state.samples / rate;
    if (!this.ffmpeg) {
      if (req.outputFormat !== 'wav') throw new ConversionError('MISSING_TOOL', 'FFmpeg is needed to encode speech to this format.');
      await writeWav(pcmPath, req.outputPath, rate, state.samples);
    } else {
      const metaPath = join(ctx.tempDir, 'chapters.txt');
      await writeFile(metaPath, ffmetadata(script, state.chapterStarts, state.samples, rate, voiceInfo.name));
      const kbps = req.options.audio?.bitrateKbps ?? out.kbps;
      const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', '-f', 'f32le', '-ar', String(rate), '-ac', '1', '-i', pcmPath, '-i', metaPath, '-map', '0:a', '-map_metadata', '1', '-map_chapters', '1', '-c:a', out.encoder];
      if (kbps && out.encoder !== 'flac' && out.encoder !== 'pcm_s16le') args.push('-b:a', `${kbps}k`);
      if (req.options.audio?.normalize === 'loudness') args.push('-af', 'loudnorm=I=-18:TP=-1.5:LRA=11', '-ar', String(rate));
      if (req.options.audio?.channels === 2) args.push('-ac', '2');
      args.push(...(out.args ?? []), '-f', out.muxer, req.outputPath);
      ctx.log('debug', `ffmpeg ${args.join(' ')}`);
      const r = await this.runner.run(this.ffmpeg, args, {
        signal: ctx.signal,
        onStdoutLine: (line) => {
          const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
          if (m && duration > 0) ctx.reportProgress(0.95 + Math.min(1, Number(m[1]) / 1e6 / duration) * 0.05, 'encoding');
        },
      });
      assertExitOk('FFmpeg', r);
    }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    ctx.log('info', `Audio length ${formatDuration(duration)}.`);
    ctx.reportProgress(1);
    return { outputs: [req.outputPath], warnings };
  }

  /** Voices one passage, retrying once. Returns null if it still fails. */
  private async voice(u: SpeechUnit, voice: string, speed: number, ctx: ConversionContext, onDownload: (f: number) => void): Promise<Float32Array | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.speech.synthesize(u.text, { voice, speed, signal: ctx.signal, onDownload });
      } catch (err) {
        if (!(err instanceof ConversionError) || err.code !== 'TOOL_FAILED' || ctx.signal.aborted) throw err;
        if (/stopped unexpectedly/.test(err.message) && attempt === 1) throw err;
        ctx.log('warn', `Passage failed (${err.detail ?? err.message}): "${u.text.slice(0, 80)}"`);
      }
    }
    return null;
  }
}

async function readScript(input: InputFile): Promise<SpeechScript> {
  const title = stem(input.name);
  try {
    switch (input.format) {
      case 'txt':
        return scriptFromText(await readText(input.path, input.encoding), title);
      case 'md':
        return scriptFromHtml(await marked.parse(await readText(input.path, input.encoding), { gfm: true, async: true }), title);
      case 'html':
        return scriptFromHtml(await readText(input.path, input.encoding), title);
      case 'docx':
        return scriptFromHtml((await mammoth.convertToHtml({ path: input.path })).value, title);
      case 'epub': {
        const r = await epubToHtml(input.path);
        return scriptFromHtml(htmlDocument(r.title, r.html), title);
      }
    }
  } catch (err) {
    if (err instanceof ConversionError) throw err;
    throw new ConversionError('CORRUPT_INPUT', `Could not read the ${input.format.toUpperCase()} file.`, (err as Error).message, { cause: err });
  }
  throw new ConversionError('UNSUPPORTED_FORMAT', `Cannot read ${input.format} aloud.`);
}

async function loadState(statePath: string, pcmPath: string, key: string): Promise<ResumeState> {
  const fresh: ResumeState = { key, done: 0, samples: 0, chapterStarts: [], skipped: 0 };
  try {
    const s = JSON.parse(await readFile(statePath, 'utf8')) as ResumeState;
    const size = (await stat(pcmPath)).size;
    if (s.key === key && Number.isInteger(s.done) && Number.isInteger(s.samples) && size >= s.samples * 4) return { ...fresh, ...s, chapterStarts: Array.isArray(s.chapterStarts) ? s.chapterStarts : [] };
  } catch {
    /* nothing to resume */
  }
  return fresh;
}

/** Removes Kokoro's leading/trailing near-silence so our own pauses set the pace. */
export function trimSilence(samples: Float32Array, rate: number, threshold = 0.004): Float32Array {
  const keep = Math.round(rate * 0.03);
  let a = 0;
  let b = samples.length - 1;
  while (a < b && Math.abs(samples[a]!) < threshold) a++;
  while (b > a && Math.abs(samples[b]!) < threshold) b--;
  return samples.subarray(Math.max(0, a - keep), Math.min(samples.length, b + 1 + keep));
}

const toBytes = (f: Float32Array) => new Uint8Array(f.buffer, f.byteOffset, f.byteLength);

/** FFmpeg metadata file: tags plus one [CHAPTER] per chapter. */
export function ffmetadata(script: SpeechScript, chapterStarts: number[], totalSamples: number, rate: number, voiceName: string): string {
  const esc = (s: string) => s.replace(/[=;#\\\n]/g, (c) => (c === '\n' ? ' ' : `\\${c}`));
  const lines = [';FFMETADATA1', `title=${esc(script.title)}`, `album=${esc(script.title)}`, 'genre=Audiobook', `comment=${esc(`Read aloud by the Kokoro voice ${voiceName}`)}`];
  const starts = script.chapters.map((_, i) => chapterStarts[i]).filter((s): s is number => s !== undefined);
  if (script.chapters.length > 1 && starts.length === script.chapters.length) {
    const ms = (n: number) => Math.round((n / rate) * 1000);
    script.chapters.forEach((ch, i) => {
      const end = i + 1 < starts.length ? starts[i + 1]! : totalSamples;
      lines.push('', '[CHAPTER]', 'TIMEBASE=1/1000', `START=${ms(starts[i]!)}`, `END=${ms(end)}`, `title=${esc(ch.title)}`);
    });
  }
  return lines.join('\n') + '\n';
}

/** Writes a 16-bit WAV straight from the float samples (used when FFmpeg is missing). */
async function writeWav(pcmPath: string, outPath: string, rate: number, samples: number): Promise<void> {
  const header = Buffer.alloc(44);
  const dataBytes = samples * 2;
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(dataBytes, 40);
  const out = createWriteStream(outPath);
  out.write(header);
  let carry = Buffer.alloc(0);
  for await (const chunk of createReadStream(pcmPath, { end: samples * 4 - 1 })) {
    const buf = Buffer.concat([carry, chunk as Buffer]);
    const whole = buf.length - (buf.length % 4);
    const pcm = Buffer.alloc(whole / 2);
    for (let i = 0; i < whole; i += 4) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(buf.readFloatLE(i) * 32767))), i / 2);
    carry = buf.subarray(whole);
    if (!out.write(pcm)) await new Promise<void>((r) => out.once('drain', () => r()));
  }
  await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
}

function progressLabel(script: SpeechScript, u: SpeechUnit, startedAt: number, charsThisRun: number, charsLeft: number, downloading: boolean): string {
  const ch = script.chapters.length > 1 ? `chapter ${u.chapter + 1} of ${script.chapters.length}` : 'reading';
  const elapsed = (Date.now() - startedAt) / 1000;
  if (downloading || elapsed < 20 || charsThisRun === 0) return ch;
  return `${ch}, about ${formatDuration((charsLeft / charsThisRun) * elapsed)} left`;
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${s} s`;
}

function latinShare(text: string): number {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  return letters ? latin / letters : 1;
}

/** Deletes resume caches nobody came back for. */
async function purgeStale(root: string, maxAgeMs: number): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const now = Date.now();
  await Promise.all(
    entries
      .filter((e) => e.isDirectory())
      .map(async (e) => {
        const p = join(root, e.name);
        const s = await stat(p).catch(() => null);
        if (s && now - s.mtimeMs > maxAgeMs) await rm(p, { recursive: true, force: true }).catch(() => undefined);
      }),
  );
}

export const speechModule: PluginModule = {
  id: 'speech',
  name: 'Read aloud',
  description: 'Reads TXT, Markdown, HTML, DOCX, EPUB and PDF text aloud with natural English voices (Kokoro, runs offline after a one-time model download). Chapters become audiobook chapter markers.',
  async load(env: PluginEnvironment): Promise<PluginLoadResult> {
    if (!env.speech) return { plugins: [], notes: ['Read-aloud is not available in this build.'] };
    const cacheRoot = join(env.cacheDir, 'speech-resume');
    await mkdir(cacheRoot, { recursive: true });
    await purgeStale(cacheRoot, 14 * 24 * 3600 * 1000);
    const ffmpeg = await env.tools.find('ffmpeg');
    const notes: string[] = [];
    let outputs = ['wav'];
    if (ffmpeg) {
      const encoders = await listEncoders(env.runner, ffmpeg);
      outputs = Object.entries(OUTPUTS)
        .filter(([, o]) => encoders.has(o.encoder))
        .map(([f]) => f);
    } else notes.push('Install FFmpeg to save speech as MP3, M4B audiobooks or other compressed formats (WAV works without it).');
    const status = await env.speech.status();
    if (!status.installed) notes.push(`The voice model downloads the first time you use it (about ${Math.round(status.downloadBytes / 1e6)} MB), then works offline.`);
    return { plugins: [new SpeechPlugin(env.speech, env.runner, ffmpeg, cacheRoot, outputs)], notes };
  },
};
