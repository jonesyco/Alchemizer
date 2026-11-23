import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap, T, type AppServices } from '@infra/bootstrap';
import type { ConversionOptions } from '@core/domain/conversion';
import { ffprobe, primaryVideo } from '@infra/plugins/ffmpeg/ffprobe';
import { NodeProcessRunner } from '@infra/process/node-process-runner';
import { estimateOutputBytes } from '@core/application/size-estimator';

let dir: string;
let out: string;
let app: AppServices;
let ffprobePath: string | null = null;
let clip: string;
const runner = new NodeProcessRunner();

const convert = async (input: string, to: string, options: ConversionOptions = {}) => {
  const logs: string[] = [];
  const r = await app.container.get(T.engine).convert(
    { inputPath: input, outputFormat: to, outputDir: out, options },
    { signal: new AbortController().signal, progress: () => {}, log: (_l, m) => logs.push(m) },
  );
  return { ...r, logs: logs.join('\n') };
};
const probe = (p: string) => ffprobe(runner, ffprobePath!, p);
const detect = async (p: string) => (await app.container.get(T.detector).detect(p)).format;
const videoPlugin = () => app.container.get(T.plugins).list().find((p) => p.id === 'ffmpeg-video');
const can = (fmt: string) => !!videoPlugin()?.supportedOutputs.includes(fmt);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'alchemizer-video-'));
  out = join(dir, 'out');
  app = await bootstrap({ userDataDir: join(dir, 'data'), pluginDirs: [], enableOcr: false, logger: { log: () => {} } });
  const ffmpeg = await app.container.get(T.tools).find('ffmpeg');
  ffprobePath = await app.container.get(T.tools).find('ffprobe');
  if (!ffmpeg) return;
  clip = join(dir, 'clip.mp4');
  // 3 s, 640×360, 30 fps test pattern with a tone: H.264 + AAC, the most common real-world input.
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-metadata', 'title=Test Clip', clip]);
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe.runIf(!!process.env['PATH'])('video', () => {
  it('detects MP4 video as mp4, not m4a audio', async () => {
    if (!ffprobePath) return;
    expect(await detect(clip)).toBe('mp4');
    const meta = await app.container.get(T.probe).probe(clip, 'mp4');
    expect(meta).toMatchObject({ hasVideo: true, videoCodec: 'h264', width: 640, height: 360, fps: 30 });
  });

  it.each([
    ['mkv', ['h264']],
    ['webm', ['vp9', 'av1']],
    ['mov', ['h264']],
    ['avi', ['mpeg4', 'h264']],
    ['wmv', ['wmv2']],
    ['flv', ['h264']],
    ['mpeg', ['mpeg2video']],
    ['ts', ['h264']],
    ['3gp', ['h264']],
    ['ogv', ['theora']],
  ])('MP4 → %s', async (fmt, codecs) => {
    if (!ffprobePath) return;
    if (!can(fmt)) {
      await expect(convert(clip, fmt)).rejects.toMatchObject({ code: 'NO_CONVERTER_ROUTE' });
      return;
    }
    const r = await convert(clip, fmt);
    expect(await detect(r.outputs[0]!)).toBe(fmt);
    const p = await probe(r.outputs[0]!);
    expect(codecs).toContain(primaryVideo(p)?.codec_name);
    expect(p.streams.some((s) => s.codec_type === 'audio')).toBe(true);
    expect(Number(p.format.duration)).toBeGreaterThan(2.5);
  }, 120_000);

  it('remuxes without re-encoding when only the container changes', async () => {
    if (!ffprobePath) return;
    const r = await convert(clip, 'mkv');
    expect(r.logs).toMatch(/copied without re-encoding/);
    const p = await probe(r.outputs[0]!);
    expect(primaryVideo(p)?.codec_name).toBe('h264');
    expect(p.format.tags?.['title'] ?? p.format.tags?.['TITLE']).toBe('Test Clip');
  });

  it('re-encodes same-format jobs, scales down, never up', async () => {
    if (!ffprobePath) return;
    const small = await convert(clip, 'mp4', { video: { height: 180, hardware: false } });
    expect(small.logs).toMatch(/Encoding video with libx264/);
    expect(primaryVideo(await probe(small.outputs[0]!))).toMatchObject({ width: 320, height: 180 });
    const big = await convert(clip, 'mp4', { video: { height: 1080, hardware: false } });
    expect(primaryVideo(await probe(big.outputs[0]!))).toMatchObject({ height: 360 });
  }, 60_000);

  it('trims, changes frame rate and removes audio', async () => {
    if (!ffprobePath) return;
    const r = await convert(clip, 'mkv', { video: { trimStart: 1, trimEnd: 2, fps: 15, removeAudio: true, hardware: false } });
    const p = await probe(r.outputs[0]!);
    expect(Number(p.format.duration)).toBeGreaterThan(0.8);
    expect(Number(p.format.duration)).toBeLessThan(1.3);
    expect(p.streams.some((s) => s.codec_type === 'audio')).toBe(false);
    expect(primaryVideo(p)?.avg_frame_rate).toBe('15/1');
  }, 60_000);

  it('honours an explicit codec and falls back with a warning when the container cannot hold it', async () => {
    if (!ffprobePath || !can('mkv')) return;
    const hevc = await convert(clip, 'mkv', { video: { codec: 'h265', hardware: false } });
    expect(primaryVideo(await probe(hevc.outputs[0]!))?.codec_name).toBe('hevc');
    if (!can('webm')) return;
    const webm = await convert(clip, 'webm', { video: { codec: 'h264', hardware: false } });
    expect(webm.warnings.join()).toMatch(/isn't supported in this format/);
    expect(primaryVideo(await probe(webm.outputs[0]!))?.codec_name).toBe('vp9');
  }, 120_000);

  it('uses a working GPU encoder when one exists', async () => {
    if (!ffprobePath) return;
    const hw = await (videoPlugin() as unknown as { hardwareSummary(): Promise<string[]> }).hardwareSummary();
    if (!hw.some((e) => e.startsWith('h264_'))) return; // no GPU here (e.g. CI)
    const r = await convert(clip, 'mp4', { video: { height: 240 } });
    expect(r.logs).toMatch(/\(GPU\)/);
    expect(primaryVideo(await probe(r.outputs[0]!))).toMatchObject({ codec_name: 'h264', height: 240 });
  }, 60_000);

  it('makes an animated GIF and a still frame', async () => {
    if (!ffprobePath) return;
    const gif = await convert(clip, 'gif', { video: { gifWidth: 240, gifFps: 10 } });
    const gm = await sharp(gif.outputs[0]!, { animated: true }).metadata();
    expect(gm.format).toBe('gif');
    expect(gm.width).toBe(240);
    expect(gm.pages).toBeGreaterThan(20);
    const png = await convert(clip, 'png');
    expect(await sharp(png.outputs[0]!).metadata()).toMatchObject({ format: 'png', width: 640, height: 360 });
  }, 60_000);

  it('extracts the soundtrack to an audio format', async () => {
    if (!ffprobePath) return;
    const r = await convert(clip, 'mp3');
    expect(r.route[0]).toMatch(/ffmpeg-audio/);
    const p = await probe(r.outputs[0]!);
    expect(p.streams.map((s) => s.codec_type)).toEqual(['audio']);
  });

  it('offers video, audio and image targets for a video file', () => {
    if (!ffprobePath) return;
    const reach = app.container.get(T.plugins).reachableFrom('mp4');
    expect(reach).toEqual(expect.arrayContaining(['mp4', 'mkv', 'mov', 'mp3', 'flac', 'gif', 'png']));
  });

  it('rejects corrupt video and audio-only files with clear errors', async () => {
    if (!ffprobePath) return;
    const bad = join(dir, 'bad.mp4');
    await writeFile(bad, (await readFile(clip)).subarray(0, 2000));
    await expect(convert(bad, 'mkv')).rejects.toMatchObject({ code: 'CORRUPT_INPUT' });
    const soundOnly = (await convert(clip, 'mp3')).outputs[0]!;
    await expect(convert(soundOnly, 'mkv')).rejects.toMatchObject({ code: 'NO_CONVERTER_ROUTE' });
  });

  it('estimates sizes sensibly', async () => {
    if (!ffprobePath) return;
    const meta = await app.container.get(T.probe).probe(clip, 'mp4');
    const mkv = app.container.get(T.formats).get('mkv')!;
    const size = 500_000;
    expect(estimateOutputBytes(size, meta, mkv, {})).toBe(size); // remux keeps the bitstream
    const small = estimateOutputBytes(size, meta, mkv, { video: { height: 180, quality: 'small' } })!;
    const high = estimateOutputBytes(size, meta, mkv, { video: { height: 360, quality: 'high' } })!;
    expect(small).toBeLessThan(high);
  });
});
