import type { ConversionRequest, ConversionResult, InputFile, ValidationResult, VideoCodec, VideoOptions } from '../../../core/domain/conversion';
import { invalid, VALID } from '../../../core/domain/conversion';
import { ConversionError } from '../../../core/domain/errors';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import type { PluginEnvironment, PluginLoadResult, PluginModule } from '../../../core/application/plugin-loader';
import type { ProcessRunner } from '../../../core/application/ports';
import { ffprobe, listEncoders, primaryVideo, type ProbeOutput } from './ffprobe';

// ── Codec and container tables ──────────────────────────────────────────────

type Codec = Exclude<VideoCodec, 'auto'> | 'mpeg4' | 'wmv2' | 'mpeg2' | 'theora';

interface Container {
  muxer: string;
  /** Codecs this container can hold; the first is the default for 'auto'. */
  codecs: Codec[];
  audio: { encoder: string; kbps: number };
  /** ffprobe codec names that can be stream-copied in unchanged. '*' = anything. */
  copyVideo: string[] | '*';
  copyAudio: string[] | '*';
  subtitles: 'copy' | 'none';
  extraArgs?: string[];
}

const MP4_FLAGS = ['-movflags', '+faststart'];

const CONTAINERS: Record<string, Container> = {
  mp4: { muxer: 'mp4', codecs: ['h264', 'h265', 'av1'], audio: { encoder: 'aac', kbps: 160 }, copyVideo: ['h264', 'hevc', 'av1', 'mpeg4'], copyAudio: ['aac', 'mp3', 'ac3', 'eac3', 'opus', 'alac', 'flac'], subtitles: 'none', extraArgs: MP4_FLAGS },
  mov: { muxer: 'mov', codecs: ['h264', 'h265'], audio: { encoder: 'aac', kbps: 160 }, copyVideo: ['h264', 'hevc', 'mpeg4', 'prores', 'mjpeg'], copyAudio: ['aac', 'mp3', 'alac', 'pcm_s16le', 'pcm_s24le'], subtitles: 'none', extraArgs: MP4_FLAGS },
  mkv: { muxer: 'matroska', codecs: ['h264', 'h265', 'vp9', 'av1'], audio: { encoder: 'aac', kbps: 160 }, copyVideo: '*', copyAudio: '*', subtitles: 'copy' },
  webm: { muxer: 'webm', codecs: ['vp9', 'av1'], audio: { encoder: 'libopus', kbps: 128 }, copyVideo: ['vp8', 'vp9', 'av1'], copyAudio: ['opus', 'vorbis'], subtitles: 'none' },
  avi: { muxer: 'avi', codecs: ['mpeg4'], audio: { encoder: 'libmp3lame', kbps: 192 }, copyVideo: ['mpeg4', 'h264', 'mjpeg', 'msmpeg4v3'], copyAudio: ['mp3', 'ac3', 'pcm_s16le'], subtitles: 'none' },
  wmv: { muxer: 'asf', codecs: ['wmv2'], audio: { encoder: 'wmav2', kbps: 192 }, copyVideo: ['wmv1', 'wmv2', 'wmv3', 'vc1'], copyAudio: ['wmav1', 'wmav2', 'wmapro'], subtitles: 'none' },
  flv: { muxer: 'flv', codecs: ['h264'], audio: { encoder: 'aac', kbps: 128 }, copyVideo: ['h264', 'flv1'], copyAudio: ['aac', 'mp3'], subtitles: 'none' },
  mpeg: { muxer: 'vob', codecs: ['mpeg2'], audio: { encoder: 'mp2', kbps: 224 }, copyVideo: ['mpeg1video', 'mpeg2video'], copyAudio: ['mp2', 'ac3'], subtitles: 'none' },
  ts: { muxer: 'mpegts', codecs: ['h264', 'h265'], audio: { encoder: 'aac', kbps: 160 }, copyVideo: ['h264', 'hevc', 'mpeg2video'], copyAudio: ['aac', 'mp2', 'ac3', 'mp3'], subtitles: 'none' },
  '3gp': { muxer: '3gp', codecs: ['h264'], audio: { encoder: 'aac', kbps: 96 }, copyVideo: ['h264', 'h263', 'mpeg4'], copyAudio: ['aac', 'amr_nb'], subtitles: 'none', extraArgs: MP4_FLAGS },
  ogv: { muxer: 'ogg', codecs: ['theora'], audio: { encoder: 'libvorbis', kbps: 160 }, copyVideo: ['theora'], copyAudio: ['vorbis', 'opus'], subtitles: 'none' },
};

/** Software encoder per codec, in preference order. */
const SOFTWARE: Record<Codec, string[]> = {
  h264: ['libx264'],
  h265: ['libx265'],
  vp9: ['libvpx-vp9'],
  av1: ['libsvtav1', 'libaom-av1'],
  mpeg4: ['mpeg4'],
  wmv2: ['wmv2'],
  mpeg2: ['mpeg2video'],
  theora: ['libtheora'],
};

/** GPU encoders worth trying, per platform. Each is test-encoded before use. */
const HARDWARE: Partial<Record<Codec, string[]>> = {
  h264: process.platform === 'darwin' ? ['h264_videotoolbox'] : ['h264_nvenc', 'h264_qsv', 'h264_amf'],
  h265: process.platform === 'darwin' ? ['hevc_videotoolbox'] : ['hevc_nvenc', 'hevc_qsv', 'hevc_amf'],
  av1: process.platform === 'darwin' ? [] : ['av1_nvenc', 'av1_qsv', 'av1_amf'],
};

const QUALITY = { high: 0, balanced: 1, small: 2 } as const;

/** Rate-control arguments per encoder for high / balanced / small. */
function qualityArgs(encoder: string, q: 0 | 1 | 2): string[] {
  const pick = <T,>(a: T, b: T, c: T) => [a, b, c][q]!;
  switch (encoder) {
    case 'libx264':
      return ['-crf', String(pick(18, 23, 28)), '-preset', 'medium'];
    case 'libx265':
      return ['-crf', String(pick(20, 26, 30)), '-preset', 'medium'];
    case 'libvpx-vp9':
      return ['-crf', String(pick(24, 32, 38)), '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4'];
    case 'libsvtav1':
      return ['-crf', String(pick(26, 32, 40)), '-preset', '8'];
    case 'libaom-av1':
      return ['-crf', String(pick(26, 32, 40)), '-b:v', '0', '-cpu-used', '6', '-row-mt', '1'];
    case 'libtheora':
      return ['-q:v', String(pick(9, 7, 5))];
    case 'mpeg4':
    case 'wmv2':
    case 'mpeg2video':
      return ['-q:v', String(pick(2, 4, 7))];
  }
  if (encoder.endsWith('_nvenc')) return ['-preset', 'p5', '-rc', 'vbr', '-cq', String(pick(19, 25, 30)), '-b:v', '0'];
  if (encoder.endsWith('_qsv')) return ['-global_quality', String(pick(20, 25, 30)), '-preset', 'medium'];
  if (encoder.endsWith('_amf')) return ['-rc', 'cqp', '-qp_i', String(pick(20, 25, 30)), '-qp_p', String(pick(22, 27, 32))];
  if (encoder.endsWith('_videotoolbox')) return ['-q:v', String(pick(70, 55, 40))];
  return [];
}

/** Pixel format that every player can decode (8-bit 4:2:0), adjusted for GPU encoders. */
function pixelFormatArgs(encoder: string): string[] {
  if (encoder.endsWith('_qsv') || encoder.endsWith('_amf')) return ['-pix_fmt', 'nv12'];
  if (encoder.endsWith('_videotoolbox')) return [];
  return ['-pix_fmt', 'yuv420p'];
}

const FRAME_OUTPUTS = ['png', 'jpg'];
const MAX_GIF_SECONDS = 30;

// ── Plugin ──────────────────────────────────────────────────────────────────

export class FfmpegVideoPlugin implements ConverterPlugin {
  readonly id = 'ffmpeg-video';
  readonly name = 'FFmpeg';
  readonly category = 'video' as const;
  readonly supportedInputs = Object.keys(CONTAINERS);
  readonly supportedOutputs: string[];
  readonly priority = 80;
  private readonly probeCache = new Map<string, ProbeOutput>();
  private readonly hwProbe = new Map<Codec, Promise<string | null>>();

  constructor(
    private readonly runner: ProcessRunner,
    private readonly ffmpeg: string,
    private readonly ffprobePath: string,
    private readonly encoders: Set<string>,
    outputs: string[],
  ) {
    this.supportedOutputs = outputs;
  }

  async validate(input: InputFile, signal?: AbortSignal): Promise<ValidationResult> {
    let probe: ProbeOutput;
    try {
      probe = await ffprobe(this.runner, this.ffprobePath, input.path, signal);
    } catch (err) {
      if (err instanceof ConversionError) return invalid(err.code, err.message);
      throw err;
    }
    if (!primaryVideo(probe)) return invalid('CORRUPT_INPUT', 'The file has no video track. To convert its audio, choose an audio format.');
    this.probeCache.set(input.path, probe);
    return VALID;
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const probe = this.probeCache.get(req.input.path) ?? (await ffprobe(this.runner, this.ffprobePath, req.input.path, ctx.signal));
    this.probeCache.delete(req.input.path);
    const opts: VideoOptions = req.options.video ?? {};
    const warnings: string[] = [];
    const duration = Number(probe.format.duration) || 0;
    const trim = trimWindow(opts, duration, warnings);

    if (req.outputFormat === 'gif') return this.run(req, ctx, this.gifArgs(req, probe, opts, trim, duration, warnings), trim.length || Math.min(duration, MAX_GIF_SECONDS), warnings);
    if (FRAME_OUTPUTS.includes(req.outputFormat)) return this.run(req, ctx, this.frameArgs(req, probe, opts, trim, duration), 0, warnings);

    const container = CONTAINERS[req.outputFormat];
    if (!container) throw new ConversionError('UNSUPPORTED_FORMAT', `No video profile for ${req.outputFormat}`);
    // Same container in and out means the user wants something changed (size, codec), so never just copy.
    const sameFormat = req.input.format === req.outputFormat;
    const plan = await this.plan(container, probe, opts, trim, warnings, ctx, sameFormat);
    ctx.log('info', plan.describe);
    try {
      return await this.run(req, ctx, plan.args, trim.length || duration, warnings);
    } catch (err) {
      // A GPU encoder that passed the startup test can still fail on real input
      // (driver limits, odd resolutions). Retry once in software rather than fail the job.
      if (!plan.hardware || ctx.signal.aborted || !(err instanceof ConversionError) || err.code === 'CANCELLED') throw err;
      ctx.log('warn', `GPU encoder ${plan.encoder} failed; retrying with the software encoder.`);
      const retry = await this.plan(container, probe, { ...opts, hardware: false }, trim, warnings, ctx, sameFormat);
      warnings.push(`GPU encoding failed for this file; it was encoded in software instead.`);
      return this.run(req, ctx, retry.args, trim.length || duration, warnings);
    }
  }

  /** Build the FFmpeg arguments for a container conversion, choosing copy vs. encode per stream. */
  private async plan(container: Container, probe: ProbeOutput, opts: VideoOptions, trim: Trim, warnings: string[], ctx: ConversionContext, sameFormat: boolean) {
    const video = primaryVideo(probe)!;
    const audio = probe.streams.find((s) => s.codec_type === 'audio');
    const hasSubs = probe.streams.some((s) => s.codec_type === 'subtitle');
    const filters = videoFilters(video, opts);
    const reencodeRequired = sameFormat || filters.length > 0 || trim.length > 0 || (opts.codec && opts.codec !== 'auto');
    const remuxAllowed = opts.remux !== false && !reencodeRequired;
    const copyVideo = remuxAllowed && canCopy(container.copyVideo, video.codec_name);
    const copyAudio = !!audio && opts.remux !== false && trim.length === 0 && canCopy(container.copyAudio, audio.codec_name);

    const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats'];
    if (trim.start > 0) args.push('-ss', trim.start.toFixed(3));
    args.push('-i', '__INPUT__');
    if (trim.length > 0) args.push('-t', trim.length.toFixed(3));
    args.push('-map', `0:${video.index}`);
    if (audio && !opts.removeAudio) args.push('-map', '0:a?');
    if (hasSubs && container.subtitles === 'copy') args.push('-map', '0:s?', '-c:s', 'copy');
    else if (hasSubs) warnings.push('Subtitle tracks were not carried over (this format cannot hold them as-is); use MKV to keep them.');

    let encoder = 'copy';
    let hardware = false;
    if (copyVideo) {
      args.push('-c:v', 'copy');
    } else {
      const codec = chooseCodec(container, opts.codec, warnings);
      const chosen = await this.encoderFor(codec, opts.hardware !== false, ctx);
      encoder = chosen.encoder;
      hardware = chosen.hardware;
      if (filters.length) args.push('-vf', filters.join(','));
      args.push('-c:v', encoder, ...qualityArgs(encoder, QUALITY[opts.quality ?? 'balanced']), ...pixelFormatArgs(encoder));
      if (encoder === 'libx265' || encoder.startsWith('hevc_')) {
        if (container.muxer === 'mp4' || container.muxer === 'mov') args.push('-tag:v', 'hvc1'); // plays in QuickTime/Safari
      }
    }
    if (audio && !opts.removeAudio) {
      if (copyAudio) args.push('-c:a', 'copy');
      else args.push('-c:a', container.audio.encoder, '-b:a', `${container.audio.kbps}k`, ...(container.audio.encoder === 'libopus' ? ['-ar', '48000'] : []));
    }
    args.push('-map_metadata', '0', '-map_chapters', '0', ...(container.extraArgs ?? []), '-threads', '0', '-f', container.muxer, '__OUTPUT__');

    const describe = copyVideo
      ? `Video stream copied without re-encoding (${video.codec_name}); ${copyAudio ? 'audio copied' : 'audio re-encoded'}.`
      : `Encoding video with ${encoder}${hardware ? ' (GPU)' : ''}${filters.length ? `, filters: ${filters.join(', ')}` : ''}.`;
    return { args, encoder, hardware, describe };
  }

  private gifArgs(req: ConversionRequest, probe: ProbeOutput, opts: VideoOptions, trim: Trim, duration: number, warnings: string[]): string[] {
    const video = primaryVideo(probe)!;
    const width = Math.min(opts.gifWidth ?? 480, video.width ?? 480);
    const fps = opts.gifFps ?? 12;
    let length = trim.length;
    if (!length && duration > MAX_GIF_SECONDS) {
      length = MAX_GIF_SECONDS;
      warnings.push(`Only the first ${MAX_GIF_SECONDS} seconds were converted; set a trim range for a different section.`);
    }
    // Two-pass palette in one filter graph: far better colours than FFmpeg's default GIF palette.
    const graph = `[0:${video.index}]fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`;
    const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats'];
    if (trim.start > 0) args.push('-ss', trim.start.toFixed(3));
    args.push('-i', '__INPUT__');
    if (length) args.push('-t', length.toFixed(3));
    args.push('-filter_complex', graph, '-loop', '0', '-f', 'gif', '__OUTPUT__');
    void req;
    return args;
  }

  private frameArgs(req: ConversionRequest, probe: ProbeOutput, opts: VideoOptions, trim: Trim, duration: number): string[] {
    const video = primaryVideo(probe)!;
    // A frame from early in the video, but past black intros/fades.
    const at = trim.start > 0 ? trim.start : Math.min(duration * 0.1, 10);
    const filters = videoFilters(video, { height: opts.height });
    const args = ['-hide_banner', '-nostdin', '-y', '-ss', at.toFixed(3), '-i', '__INPUT__', '-map', `0:${video.index}`, '-frames:v', '1'];
    if (filters.length) args.push('-vf', filters.join(','));
    if (req.outputFormat === 'jpg') args.push('-c:v', 'mjpeg', '-q:v', '2', '-pix_fmt', 'yuvj420p', '-f', 'image2', '__OUTPUT__');
    else args.push('-c:v', 'png', '-f', 'image2', '__OUTPUT__');
    return args;
  }

  private async run(req: ConversionRequest, ctx: ConversionContext, template: string[], seconds: number, warnings: string[]): Promise<ConversionResult> {
    const args = template.map((a) => (a === '__INPUT__' ? req.input.path : a === '__OUTPUT__' ? req.outputPath : a));
    ctx.log('debug', `ffmpeg ${args.join(' ')}`);
    const r = await this.runner.run(this.ffmpeg, args, {
      signal: ctx.signal,
      onStdoutLine: (line) => {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m && seconds > 0) ctx.reportProgress(Number(m[1]) / 1e6 / seconds, 'encoding');
      },
    });
    if (r.code !== 0) {
      const tail = r.stderr.trim().split(/\r?\n/).slice(-8).join('\n');
      if (/Invalid data found|moov atom not found|could not find codec parameters/i.test(r.stderr)) throw new ConversionError('CORRUPT_INPUT', 'The video data is corrupt or truncated.', tail);
      throw new ConversionError('TOOL_FAILED', `FFmpeg failed (exit code ${r.code}).`, tail);
    }
    ctx.reportProgress(1);
    return { outputs: [req.outputPath], warnings };
  }

  /** GPU encoder if one works on this machine (tested once, then cached), else software. */
  private async encoderFor(codec: Codec, allowHardware: boolean, ctx: ConversionContext): Promise<{ encoder: string; hardware: boolean }> {
    if (allowHardware && HARDWARE[codec]?.length) {
      let probe = this.hwProbe.get(codec);
      if (!probe) {
        probe = this.findWorkingHardware(codec);
        this.hwProbe.set(codec, probe);
      }
      const hw = await probe;
      if (hw) return { encoder: hw, hardware: true };
    }
    const sw = SOFTWARE[codec].find((e) => this.encoders.has(e));
    if (!sw) throw new ConversionError('MISSING_CODEC', `This FFmpeg build has no ${codec.toUpperCase()} encoder.`);
    void ctx;
    return { encoder: sw, hardware: false };
  }

  private async findWorkingHardware(codec: Codec): Promise<string | null> {
    for (const enc of (HARDWARE[codec] ?? []).filter((e) => this.encoders.has(e))) {
      // Listed ≠ usable: the build may include NVENC on a machine without an NVIDIA GPU.
      const r = await this.runner
        .run(this.ffmpeg, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=0.2', ...pixelFormatArgs(enc), '-c:v', enc, '-f', 'null', '-'], { timeoutMs: 15_000 })
        .catch(() => null);
      if (r?.code === 0) return enc;
    }
    return null;
  }

  /** For the Formats page: which GPU encoders actually work here. */
  async hardwareSummary(): Promise<string[]> {
    const results = await Promise.all(
      (['h264', 'h265', 'av1'] as const).map((codec) => {
        let p = this.hwProbe.get(codec);
        if (!p) {
          p = this.findWorkingHardware(codec);
          this.hwProbe.set(codec, p);
        }
        return p;
      }),
    );
    return results.filter((e): e is string => !!e);
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

interface Trim {
  start: number;
  /** 0 = to the end. */
  length: number;
}

function trimWindow(opts: VideoOptions, duration: number, warnings: string[]): Trim {
  const start = Math.max(0, opts.trimStart ?? 0);
  const end = opts.trimEnd && opts.trimEnd > 0 ? opts.trimEnd : 0;
  if (duration && start >= duration) throw new ConversionError('INVALID_OPTIONS', `Trim start (${start}s) is past the end of the video (${duration.toFixed(1)}s).`);
  if (end && end <= start) throw new ConversionError('INVALID_OPTIONS', 'Trim end must be after trim start.');
  if (end && duration && end > duration) warnings.push('Trim end is past the end of the video; converted to the end.');
  return { start, length: end ? Math.min(end, duration || end) - start : 0 };
}

function videoFilters(video: { height?: number }, opts: Pick<VideoOptions, 'height' | 'fps'>): string[] {
  const f: string[] = [];
  // Never upscale; -2 keeps the width even (required by 4:2:0 encoders).
  if (opts.height && video.height && opts.height < video.height) f.push(`scale=-2:${opts.height}:flags=lanczos`);
  if (opts.fps) f.push(`fps=${opts.fps}`);
  return f;
}

function canCopy(allowed: string[] | '*', codec: string | undefined): boolean {
  if (!codec) return false;
  return allowed === '*' || allowed.includes(codec);
}

function chooseCodec(container: Container, requested: VideoCodec | undefined, warnings: string[]): Codec {
  if (!requested || requested === 'auto') return container.codecs[0]!;
  if (container.codecs.includes(requested)) return requested;
  warnings.push(`${requested.toUpperCase()} isn't supported in this format; used ${container.codecs[0]!.toUpperCase()} instead.`);
  return container.codecs[0]!;
}

// ── Module ──────────────────────────────────────────────────────────────────

export const ffmpegVideoModule: PluginModule = {
  id: 'ffmpeg-video',
  name: 'FFmpeg (video)',
  description: 'Video conversion between containers and codecs (H.264, H.265, VP9, AV1…), lossless remux, resize, frame rate, trim, GPU encoding, animated GIF and still frames.',
  async load(env: PluginEnvironment): Promise<PluginLoadResult> {
    const [ffmpeg, ffprobePath] = await Promise.all([env.tools.find('ffmpeg'), env.tools.find('ffprobe')]);
    if (!ffmpeg || !ffprobePath) return { plugins: [], notes: ['FFmpeg/FFprobe not found. Install FFmpeg to enable video conversion.'] };
    const encoders = await listEncoders(env.runner, ffmpeg);
    const outputs: string[] = [];
    const notes: string[] = [];
    for (const [fmt, c] of Object.entries(CONTAINERS)) {
      const codec = c.codecs[0]!;
      if (SOFTWARE[codec].some((e) => encoders.has(e))) outputs.push(fmt);
      else notes.push(`${fmt.toUpperCase()} output unavailable: no ${codec.toUpperCase()} encoder in this FFmpeg build.`);
    }
    if (encoders.has('gif')) outputs.push('gif');
    if (encoders.has('png')) outputs.push('png');
    if (encoders.has('mjpeg')) outputs.push('jpg');
    const plugin = new FfmpegVideoPlugin(env.runner, ffmpeg, ffprobePath, encoders, outputs);
    // Each candidate GPU encoder is test-encoded once (a fraction of a second, in parallel with other plugins loading).
    const hw = await plugin.hardwareSummary();
    notes.push(hw.length ? `GPU encoding available: ${hw.join(', ')}.` : 'No working GPU encoder found; video is encoded on the CPU.');
    return { plugins: [plugin], notes };
  },
};
