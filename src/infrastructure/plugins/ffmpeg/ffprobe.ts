import type { MediaMetadata } from '../../../core/domain/conversion';
import { ConversionError } from '../../../core/domain/errors';
import type { ProcessRunner } from '../../../core/application/ports';

export interface ProbeStream {
  index: number;
  codec_type: 'audio' | 'video' | 'subtitle' | 'data' | 'attachment';
  codec_name?: string;
  sample_rate?: string;
  channels?: number;
  width?: number;
  height?: number;
  bit_rate?: string;
  disposition?: { attached_pic?: number };
}

export interface ProbeOutput {
  streams: ProbeStream[];
  format: { duration?: string; bit_rate?: string; format_name?: string; tags?: Record<string, string> };
}

export async function ffprobe(runner: ProcessRunner, ffprobePath: string, file: string, signal?: AbortSignal): Promise<ProbeOutput> {
  const r = await runner.run(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '--', file], { signal, timeoutMs: 60_000 });
  if (r.code !== 0) {
    throw new ConversionError('CORRUPT_INPUT', 'The file could not be read; it may be corrupt or not a media file.', r.stderr.trim().slice(-500));
  }
  try {
    return JSON.parse(r.stdout) as ProbeOutput;
  } catch {
    throw new ConversionError('CORRUPT_INPUT', 'Unexpected output while reading the file.');
  }
}

export function toMetadata(p: ProbeOutput): MediaMetadata {
  const audio = p.streams.find((s) => s.codec_type === 'audio');
  const tags: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.format.tags ?? {})) tags[k.toLowerCase()] = v;
  const duration = Number(p.format.duration);
  const bitrate = Number(audio?.bit_rate ?? p.format.bit_rate);
  return {
    durationSec: Number.isFinite(duration) ? duration : undefined,
    bitrateKbps: Number.isFinite(bitrate) ? Math.round(bitrate / 1000) : undefined,
    sampleRate: audio?.sample_rate ? Number(audio.sample_rate) : undefined,
    channels: audio?.channels,
    codec: audio?.codec_name,
    hasArtwork: p.streams.some((s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1),
    tags,
  };
}

/** Parse `ffmpeg -encoders` once to learn what this build can actually write. */
export async function listEncoders(runner: ProcessRunner, ffmpegPath: string): Promise<Set<string>> {
  const r = await runner.run(ffmpegPath, ['-hide_banner', '-encoders'], { timeoutMs: 30_000 });
  const set = new Set<string>();
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = /^\s*[VAS][.A-Z]{5}\s+(\S+)/.exec(line);
    if (m) set.add(m[1]!);
  }
  return set;
}
