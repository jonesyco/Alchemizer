import type { AudioOptions, ConversionRequest, ConversionResult, InputFile, ValidationResult } from '../../../core/domain/conversion';
import { invalid, VALID } from '../../../core/domain/conversion';
import { ConversionError } from '../../../core/domain/errors';
import type { ConversionContext, ConverterPlugin } from '../../../core/domain/plugin';
import type { PluginEnvironment, PluginLoadResult, PluginModule } from '../../../core/application/plugin-loader';
import type { ProcessRunner } from '../../../core/application/ports';
import { assertExitOk } from '../../process/node-process-runner';
import { ffprobe, listEncoders, type ProbeOutput } from './ffprobe';

interface EncoderProfile {
  encoder: string;
  /** ffmpeg muxer name (-f) */
  muxer: string;
  defaultBitrate?: number;
  lossless?: boolean;
  artwork: boolean;
  allowedSampleRates?: number[];
  forceMono?: boolean;
  extraArgs?: string[];
}

const PROFILES: Record<string, EncoderProfile> = {
  mp3: { encoder: 'libmp3lame', muxer: 'mp3', defaultBitrate: 192, artwork: true, extraArgs: ['-id3v2_version', '3', '-write_id3v1', '1'] },
  wav: { encoder: 'pcm_s16le', muxer: 'wav', lossless: true, artwork: false },
  flac: { encoder: 'flac', muxer: 'flac', lossless: true, artwork: true, extraArgs: ['-compression_level', '5'] },
  aac: { encoder: 'aac', muxer: 'adts', defaultBitrate: 192, artwork: false },
  m4a: { encoder: 'aac', muxer: 'ipod', defaultBitrate: 192, artwork: true, extraArgs: ['-movflags', '+faststart'] },
  m4b: { encoder: 'aac', muxer: 'ipod', defaultBitrate: 64, artwork: true, extraArgs: ['-movflags', '+faststart'] },
  alac: { encoder: 'alac', muxer: 'ipod', lossless: true, artwork: true, extraArgs: ['-movflags', '+faststart'] },
  ogg: { encoder: 'libvorbis', muxer: 'ogg', defaultBitrate: 160, artwork: false },
  opus: { encoder: 'libopus', muxer: 'opus', defaultBitrate: 128, artwork: false, allowedSampleRates: [48000, 24000, 16000, 12000, 8000] },
  aiff: { encoder: 'pcm_s16be', muxer: 'aiff', lossless: true, artwork: false, extraArgs: ['-write_id3v2', '1'] },
  wma: { encoder: 'wmav2', muxer: 'asf', defaultBitrate: 192, artwork: false },
  amr: { encoder: 'libopencore_amrnb', muxer: 'amr', defaultBitrate: 12.2, artwork: false, allowedSampleRates: [8000], forceMono: true },
};

const INPUTS = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'm4b', 'alac', 'ogg', 'opus', 'aiff', 'wma', 'amr',
  // Video containers: extracting the soundtrack is an audio conversion.
  'mp4', 'mkv', 'webm', 'mov', 'avi', 'wmv', 'flv', 'mpeg', 'ts', '3gp', 'ogv'];

export class FfmpegAudioPlugin implements ConverterPlugin {
  readonly id = 'ffmpeg-audio';
  readonly name = 'FFmpeg';
  readonly category = 'audio' as const;
  readonly supportedInputs = INPUTS;
  readonly supportedOutputs: string[];
  readonly priority = 80;
  private readonly probeCache = new Map<string, ProbeOutput>();

  constructor(
    private readonly runner: ProcessRunner,
    private readonly ffmpeg: string,
    private readonly ffprobePath: string,
    availableOutputs: string[],
  ) {
    this.supportedOutputs = availableOutputs;
  }

  async validate(input: InputFile, signal?: AbortSignal): Promise<ValidationResult> {
    let probe: ProbeOutput;
    try {
      probe = await ffprobe(this.runner, this.ffprobePath, input.path, signal);
    } catch (err) {
      if (err instanceof ConversionError) return invalid(err.code, err.message);
      throw err;
    }
    if (!probe.streams.some((s) => s.codec_type === 'audio')) return invalid('CORRUPT_INPUT', 'The file contains no audio stream.');
    this.probeCache.set(input.path, probe);
    return VALID;
  }

  async convert(req: ConversionRequest, ctx: ConversionContext): Promise<ConversionResult> {
    const profile = PROFILES[req.outputFormat];
    if (!profile) throw new ConversionError('UNSUPPORTED_FORMAT', `No audio profile for ${req.outputFormat}`);
    const probe = this.probeCache.get(req.input.path) ?? (await ffprobe(this.runner, this.ffprobePath, req.input.path, ctx.signal));
    this.probeCache.delete(req.input.path);
    const opts: AudioOptions = req.options.audio ?? {};
    const warnings: string[] = [];
    const duration = Number(probe.format.duration) || 0;

    // Two-pass peak normalisation needs a measurement first.
    let peakGainDb: number | undefined;
    if (opts.normalize === 'peak') {
      ctx.reportProgress(0, 'measuring peak');
      peakGainDb = await this.measurePeakGain(req.input.path, ctx);
      ctx.log('info', `Peak normalisation gain: ${peakGainDb.toFixed(2)} dB`);
    }

    const args = buildAudioArgs({ input: req.input.path, output: req.outputPath, profile, probe, opts, peakGainDb, warnings });
    ctx.log('debug', `ffmpeg ${args.join(' ')}`);
    const result = await this.runner.run(this.ffmpeg, args, {
      signal: ctx.signal,
      onStdoutLine: (line) => {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m && duration > 0) ctx.reportProgress(Number(m[1]) / 1e6 / duration, 'encoding');
      },
    });
    assertExitOk('FFmpeg', withCodecHint(result));
    ctx.reportProgress(1);
    return { outputs: [req.outputPath], warnings };
  }

  private async measurePeakGain(file: string, ctx: ConversionContext): Promise<number> {
    const r = await this.runner.run(this.ffmpeg, ['-hide_banner', '-nostdin', '-i', file, '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-'], { signal: ctx.signal });
    const m = /max_volume:\s*(-?[\d.]+) dB/.exec(r.stderr);
    if (!m) return 0;
    return Math.max(-60, Math.min(60, -0.1 - Number(m[1])));
  }
}

export function buildAudioArgs(p: {
  input: string;
  output: string;
  profile: EncoderProfile;
  probe: ProbeOutput;
  opts: AudioOptions;
  peakGainDb?: number;
  warnings: string[];
}): string[] {
  const { profile, probe, opts, warnings } = p;
  const preserveMeta = opts.preserveMetadata !== false;
  const art = probe.streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1);
  const keepArt = preserveMeta && opts.preserveArtwork !== false && !!art && profile.artwork;
  if (art && opts.preserveArtwork !== false && !profile.artwork) warnings.push('Album art is not supported by the output format and was dropped.');

  const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', '-i', p.input, '-map', '0:a:0'];
  if (keepArt) args.push('-map', `0:${art!.index}`, '-c:v', 'copy', '-disposition:v:0', 'attached_pic');
  args.push('-c:a', profile.encoder);

  if (!profile.lossless) {
    const kbps = opts.bitrateKbps ?? profile.defaultBitrate;
    if (kbps) args.push('-b:a', `${kbps}k`);
  } else if (opts.bitrateKbps) {
    warnings.push('Bitrate is ignored for lossless formats.');
  }

  // Sample rate: snap to what the encoder accepts.
  const srcRate = Number(probe.streams.find((s) => s.codec_type === 'audio')?.sample_rate) || undefined;
  let rate = opts.sampleRate;
  if (profile.allowedSampleRates) {
    const want = rate ?? srcRate ?? profile.allowedSampleRates[0]!;
    const snapped = profile.allowedSampleRates.includes(want) ? want : profile.allowedSampleRates[0]!;
    if (snapped !== want && opts.sampleRate) warnings.push(`Sample rate ${want} Hz is not supported by this format; using ${snapped} Hz.`);
    rate = snapped;
  }
  if (rate) args.push('-ar', String(rate));

  const channels = profile.forceMono ? 1 : opts.channels;
  if (profile.forceMono && opts.channels === 2) warnings.push('This format is mono-only; output was downmixed.');
  if (channels) args.push('-ac', String(channels));

  const filters: string[] = [];
  if (opts.normalize === 'loudness') filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
  if (opts.normalize === 'peak' && p.peakGainDb !== undefined && Math.abs(p.peakGainDb) > 0.05) filters.push(`volume=${p.peakGainDb.toFixed(2)}dB`);
  if (filters.length) args.push('-af', filters.join(','));

  args.push('-map_metadata', preserveMeta ? '0' : '-1');
  args.push(...(profile.extraArgs ?? []));
  args.push('-threads', '0', '-f', profile.muxer, p.output);
  return args;
}

function withCodecHint(r: { code: number | null; stdout: string; stderr: string }) {
  if (r.code !== 0 && /Unknown encoder|Encoder not found/i.test(r.stderr)) {
    throw new ConversionError('MISSING_CODEC', 'The FFmpeg build on this machine lacks the encoder for this format.', r.stderr.slice(-400));
  }
  if (r.code !== 0 && /Invalid data found|could not find codec parameters|moov atom not found/i.test(r.stderr)) {
    throw new ConversionError('CORRUPT_INPUT', 'The audio data is corrupt or truncated.', r.stderr.slice(-400));
  }
  return r;
}

export const ffmpegAudioModule: PluginModule = {
  id: 'ffmpeg-audio',
  name: 'FFmpeg (audio)',
  description: 'Audio conversion, resampling, channel mixing, loudness/peak normalisation, tag and cover-art preservation.',
  async load(env: PluginEnvironment): Promise<PluginLoadResult> {
    const [ffmpeg, ffprobePath] = await Promise.all([env.tools.find('ffmpeg'), env.tools.find('ffprobe')]);
    if (!ffmpeg || !ffprobePath) return { plugins: [], notes: ['FFmpeg/FFprobe not found. Install FFmpeg to enable audio conversion.'] };
    const encoders = await listEncoders(env.runner, ffmpeg);
    const outputs: string[] = [];
    const notes: string[] = [];
    for (const [fmt, profile] of Object.entries(PROFILES)) {
      if (encoders.has(profile.encoder)) outputs.push(fmt);
      else notes.push(`${fmt.toUpperCase()} output unavailable: encoder "${profile.encoder}" missing from this FFmpeg build.`);
    }
    return { plugins: [new FfmpegAudioPlugin(env.runner, ffmpeg, ffprobePath, outputs)], notes };
  },
};
