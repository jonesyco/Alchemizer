import type { ConversionOptions, MediaMetadata } from '../domain/conversion';
import type { FormatDescriptor } from '../domain/format';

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
    const duration = meta?.durationSec;
    if (!duration) return null;
    const channels = options.audio?.channels ?? meta?.channels ?? 2;
    const rate = options.audio?.sampleRate ?? meta?.sampleRate ?? 44100;
    if (target.id === 'wav' || target.id === 'aiff') return Math.round(rate * channels * 2 * duration) + 1024;
    if (target.id === 'flac' || target.id === 'alac') return Math.round(rate * channels * 2 * duration * 0.6);
    const kbps = options.audio?.bitrateKbps ?? target.sizeHint ?? 192;
    return Math.round((kbps * 1000 * duration) / 8) + 4096;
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
