import type { ConversionOptions, MediaMetadata } from '../domain/conversion';
import type { FormatDescriptor } from '../domain/format';
import { speechSeconds } from '../domain/speech';

/**
 * Rough output-size estimates for the UI and the pre-flight disk-space check.
 * Deliberately simple: users want "about 4 MB", not a promise.
 */
export function estimateOutputBytes(
  inputBytes: number,
  meta: MediaMetadata | undefined,
  target: FormatDescriptor,
  options: ConversionOptions,
): number | null {
  if (target.category === 'audio') {
    // A document read aloud: duration follows the word count, the voice is mono 24 kHz.
    const spoken = !meta?.durationSec && meta?.wordCount ? speechSeconds(meta.wordCount, options.speech?.speed) : undefined;
    const duration = meta?.durationSec ?? spoken;
    if (!duration) return null;
    const channels = options.audio?.channels ?? meta?.channels ?? (spoken ? 1 : 2);
    const rate = options.audio?.sampleRate ?? meta?.sampleRate ?? (spoken ? 24000 : 44100);
    if (spoken && !options.audio?.bitrateKbps) {
      const speechKbps: Record<string, number> = { mp3: 64, m4b: 64, m4a: 64, opus: 32, ogg: 64 };
      const k = speechKbps[target.id];
      if (k) return Math.round((k * 1000 * duration) / 8) + 4096;
    }
    if (target.id === 'wav' || target.id === 'aiff') return Math.round(rate * channels * 2 * duration) + 1024;
    if (target.id === 'flac' || target.id === 'alac') return Math.round(rate * channels * 2 * duration * 0.6);
    const kbps = options.audio?.bitrateKbps ?? target.sizeHint ?? 192;
    return Math.round((kbps * 1000 * duration) / 8) + 4096;
  }

  if (target.category === 'video' || ((target.id === 'gif' || target.id === 'png' || target.id === 'jpg') && meta?.hasVideo)) {
    return estimateVideo(inputBytes, meta, target, options);
  }

  if (target.category === 'image') {
    const { width, height } = scaledDimensions(meta, options);
    if (!width || !height) return null;
    const bpp = target.sizeHint ?? 8;
    const q = options.image?.quality ?? 80;
    const qualityFactor = target.lossy ? 0.4 + (q / 100) * 1.2 : 1;
    if (target.id === 'ico') return (options.image?.icoSizes ?? [16, 32, 48, 64, 128, 256]).reduce((s, d) => s + d * d * 1.2, 0);
    return Math.round((width * height * bpp * qualityFactor) / 8);
  }

  // Document output size depends on content (fonts, embedded images), not on input size.
  void inputBytes;
  return null;
}

/** Bits per pixel per frame at "balanced" quality, by codec family. */
const VIDEO_BPPF: Record<string, number> = { h264: 0.07, h265: 0.045, vp9: 0.048, av1: 0.038, legacy: 0.12 };
const DEFAULT_CODEC: Record<string, string> = { mp4: 'h264', mov: 'h264', mkv: 'h264', flv: 'h264', ts: 'h264', '3gp': 'h264', webm: 'vp9' };

function estimateVideo(inputBytes: number, meta: MediaMetadata | undefined, target: FormatDescriptor, options: ConversionOptions): number | null {
  const v = options.video ?? {};
  const full = meta?.durationSec;
  if (!full || !meta?.width || !meta.height) return null;
  const start = v.trimStart ?? 0;
  const end = v.trimEnd && v.trimEnd > start ? Math.min(v.trimEnd, full) : full;
  const seconds = Math.max(0, end - start);
  const h = v.height && v.height < meta.height ? v.height : meta.height;
  const w = Math.round((meta.width * h) / meta.height);

  if (target.id === 'png' || target.id === 'jpg') return Math.round(w * h * (target.id === 'png' ? 1.5 : 0.25));
  if (target.id === 'gif') {
    const gw = Math.min(v.gifWidth ?? 480, meta.width);
    const gh = Math.round((meta.height * gw) / meta.width);
    return Math.round(gw * gh * Math.min(seconds, 30) * (v.gifFps ?? 12) * 0.12);
  }
  // Remux (container change only) keeps the bitstream, so size tracks the input.
  const untouched = !v.height && !v.fps && !v.trimStart && !v.trimEnd && (!v.codec || v.codec === 'auto') && v.remux !== false;
  if (untouched) return inputBytes;
  const fps = v.fps ?? meta.fps ?? 30;
  const codec = v.codec && v.codec !== 'auto' ? v.codec : (DEFAULT_CODEC[target.id] ?? 'legacy');
  const quality = { high: 1.8, balanced: 1, small: 0.55 }[v.quality ?? 'balanced'];
  const videoBits = w * h * fps * (VIDEO_BPPF[codec] ?? VIDEO_BPPF['legacy']!) * quality * seconds;
  const audioBits = v.removeAudio ? 0 : 160_000 * seconds;
  return Math.round((videoBits + audioBits) / 8);
}

export function scaledDimensions(meta: MediaMetadata | undefined, options: ConversionOptions): { width?: number; height?: number } {
  let w = options.image?.crop?.width ?? meta?.width;
  let h = options.image?.crop?.height ?? meta?.height;
  const tw = options.image?.width;
  const th = options.image?.height;
  if (!w || !h) return { width: tw, height: th };
  const fit = options.image?.fit ?? 'inside';
  if (tw && th) {
    if (fit === 'fill' || fit === 'cover') return { width: tw, height: th };
    const s = Math.min(tw / w, th / h);
    return { width: Math.round(w * s), height: Math.round(h * s) };
  }
  if (tw) {
    h = Math.round((h * tw) / w);
    w = tw;
  } else if (th) {
    w = Math.round((w * th) / h);
    h = th;
  }
  return { width: w, height: h };
}
