import { isAbsolute, normalize } from 'node:path';
import type { ConversionOptions } from '../core/domain/conversion';
import { ConversionError } from '../core/domain/errors';
import { VOICE_IDS } from '../core/domain/speech';

/**
 * Everything arriving over IPC is untrusted input. These helpers coerce it
 * into known shapes, clamp numbers, and drop unknown fields.
 */
const bad = (msg: string): never => {
  throw new ConversionError('INVALID_OPTIONS', msg);
};

export function str(v: unknown, name: string, max = 4096): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) bad(`${name} must be a non-empty string`);
  return v as string;
}

/** Absolute local path; rejects device namespaces and NUL bytes. */
export function localPath(v: unknown, name = 'path'): string {
  const s = str(v, name, 32_767);
  if (s.includes('\0')) bad(`${name} contains a NUL byte`);
  if (/^\\\\[?.]\\/.test(s)) bad(`${name} uses a device path`);
  if (!isAbsolute(s)) bad(`${name} must be an absolute path`);
  return normalize(s);
}

export function pathList(v: unknown, max = 10_000): string[] {
  if (!Array.isArray(v) || v.length > max) bad('expected a list of paths');
  return (v as unknown[]).map((p) => localPath(p));
}

export function oneOf<T extends string>(v: unknown, allowed: readonly T[], name: string): T {
  if (!allowed.includes(v as T)) bad(`${name} must be one of ${allowed.join(', ')}`);
  return v as T;
}

const num = (v: unknown, min: number, max: number, int = true): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  const c = Math.min(max, Math.max(min, n));
  return int ? Math.round(c) : c;
};
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const color = (v: unknown): string | undefined => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : undefined);

export function conversionOptions(raw: unknown): ConversionOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, unknown> | undefined>;
  const a = o.audio ?? {};
  const i = o.image ?? {};
  const d = o.document ?? {};
  const v = o.video ?? {};
  const sp = o.speech ?? {};
  const crop = i.crop as Record<string, unknown> | undefined;
  const wm = i.watermark as Record<string, unknown> | undefined;
  const opts: ConversionOptions = {
    collision: ['rename', 'overwrite', 'skip'].includes(o.collision as unknown as string) ? (o.collision as unknown as ConversionOptions['collision']) : 'rename',
    audio: {
      bitrateKbps: num(a.bitrateKbps, 6, 512),
      sampleRate: num(a.sampleRate, 8000, 192000),
      channels: a.channels === 1 || a.channels === 2 ? a.channels : undefined,
      normalize: ['none', 'loudness', 'peak'].includes(a.normalize as string) ? (a.normalize as 'none') : undefined,
      preserveMetadata: bool(a.preserveMetadata),
      preserveArtwork: bool(a.preserveArtwork),
    },
    image: {
      width: num(i.width, 1, 65535),
      height: num(i.height, 1, 65535),
      fit: ['contain', 'cover', 'fill', 'inside'].includes(i.fit as string) ? (i.fit as 'contain') : undefined,
      withoutEnlargement: bool(i.withoutEnlargement),
      quality: num(i.quality, 1, 100),
      preserveMetadata: bool(i.preserveMetadata),
      background: color(i.background),
      crop:
        crop && [crop.left, crop.top, crop.width, crop.height].every((x) => Number.isFinite(Number(x)))
          ? { left: num(crop.left, 0, 65535)!, top: num(crop.top, 0, 65535)!, width: num(crop.width, 1, 65535)!, height: num(crop.height, 1, 65535)! }
          : undefined,
      watermark:
        wm && typeof wm.text === 'string' && wm.text.trim()
          ? {
              text: wm.text.slice(0, 200),
              position: ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center'].includes(wm.position as string) ? (wm.position as 'center') : 'bottom-right',
              opacity: num(wm.opacity, 0, 1, false) ?? 0.5,
              fontSize: num(wm.fontSize, 6, 512),
            }
          : undefined,
      icoSizes: Array.isArray(i.icoSizes) ? (i.icoSizes as unknown[]).map((s) => num(s, 1, 256)).filter((s): s is number => !!s).slice(0, 12) : undefined,
    },
    video: {
      codec: ['auto', 'h264', 'h265', 'vp9', 'av1'].includes(v.codec as string) ? (v.codec as 'auto') : undefined,
      quality: ['high', 'balanced', 'small'].includes(v.quality as string) ? (v.quality as 'balanced') : undefined,
      height: num(v.height, 64, 8640),
      fps: num(v.fps, 1, 240),
      trimStart: num(v.trimStart, 0, 86_400, false),
      trimEnd: num(v.trimEnd, 0, 86_400, false),
      removeAudio: bool(v.removeAudio),
      hardware: bool(v.hardware),
      remux: bool(v.remux),
      gifWidth: num(v.gifWidth, 32, 1920),
      gifFps: num(v.gifFps, 1, 50),
    },
    document: {
      ocr: bool(d.ocr),
      ocrLanguage: typeof d.ocrLanguage === 'string' && /^[a-z_+]{3,40}$/.test(d.ocrLanguage) ? d.ocrLanguage : undefined,
      pageSize: ['A4', 'Letter', 'Legal'].includes(d.pageSize as string) ? (d.pageSize as 'A4') : undefined,
      marginInches: num(d.marginInches, 0, 3, false),
      rasterDpi: num(d.rasterDpi, 36, 600),
    },
    speech: {
      voice: typeof sp.voice === 'string' && VOICE_IDS.includes(sp.voice) ? sp.voice : undefined,
      speed: num(sp.speed, 0.7, 1.4, false),
    },
  };
  return opts;
}
