import type { FormatId, MediaCategory } from './format';

/** A file on disk the user supplied. We never execute it; we only read bytes. */
export interface InputFile {
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly format: FormatId;
  readonly category: MediaCategory;
  readonly encoding?: string;
}

export interface DetectionResult {
  readonly format?: FormatId;
  /** How we know: magic bytes are trusted; extension is a fallback. */
  readonly confidence: 'magic' | 'content' | 'extension' | 'none';
  readonly mime?: string;
  /** Text encoding for text-based formats (utf-8, utf-16le, windows-1252…). */
  readonly encoding?: string;
  /** Set when the extension claims a different format than the bytes do. */
  readonly extensionMismatch?: FormatId;
}

export interface MediaMetadata {
  durationSec?: number;
  bitrateKbps?: number;
  sampleRate?: number;
  channels?: number;
  codec?: string;
  width?: number;
  height?: number;
  hasAlpha?: boolean;
  pageCount?: number;
  frames?: number;
  hasArtwork?: boolean;
  hasVideo?: boolean;
  videoCodec?: string;
  fps?: number;
  /** Words of readable text (documents); drives read-aloud estimates. */
  wordCount?: number;
  /** True when wordCount was extrapolated from a sample of pages. */
  wordCountEstimated?: boolean;
  tags?: Record<string, string>;
}

export interface ValidationIssue {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly issues: readonly ValidationIssue[];
}

export const VALID: ValidationResult = Object.freeze({ valid: true, issues: [] });

export function invalid(code: string, message: string): ValidationResult {
  return { valid: false, issues: [{ severity: 'error', code, message }] };
}

// ── Options ────────────────────────────────────────────────────────────────

export interface AudioOptions {
  bitrateKbps?: number;
  sampleRate?: number;
  channels?: 1 | 2;
  normalize?: 'none' | 'loudness' | 'peak';
  preserveMetadata?: boolean;
  preserveArtwork?: boolean;
}

export type WatermarkPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';

export interface ImageOptions {
  width?: number;
  height?: number;
  /** contain = fit inside box keeping aspect; cover = fill box and crop; fill = stretch. */
  fit?: 'contain' | 'cover' | 'fill' | 'inside';
  withoutEnlargement?: boolean;
  crop?: { left: number; top: number; width: number; height: number };
  /** 1–100. Applies to lossy encoders; PNG uses it as palette quality when < 100. */
  quality?: number;
  preserveMetadata?: boolean;
  /** Background colour used when flattening transparency for formats without alpha. */
  background?: string;
  watermark?: { text: string; position: WatermarkPosition; opacity: number; fontSize?: number };
  icoSizes?: number[];
}

export type VideoCodec = 'auto' | 'h264' | 'h265' | 'vp9' | 'av1';

export interface VideoOptions {
  /** 'auto' picks the best codec the output container supports. */
  codec?: VideoCodec;
  quality?: 'high' | 'balanced' | 'small';
  /** Target height in pixels; never upscales. Width follows the aspect ratio. */
  height?: number;
  fps?: number;
  /** Seconds. */
  trimStart?: number;
  trimEnd?: number;
  removeAudio?: boolean;
  /** Use a working GPU encoder (NVENC, Quick Sync, AMF, VideoToolbox) when available. Default true. */
  hardware?: boolean;
  /** Copy streams without re-encoding when only the container changes. Default true. */
  remux?: boolean;
  /** Animated GIF output. */
  gifWidth?: number;
  gifFps?: number;
}

export interface DocumentOptions {
  /** Run OCR when a PDF has no text layer. */
  ocr?: boolean;
  ocrLanguage?: string;
  pageSize?: 'A4' | 'Letter' | 'Legal';
  /** Margins in inches for HTML→PDF rendering. */
  marginInches?: number;
  /** Dots per inch when rasterising PDF pages. */
  rasterDpi?: number;
}

export interface SpeechOptions {
  /** Kokoro voice id, e.g. "af_heart". */
  voice?: string;
  /** 0.7–1.4; 1 is natural pace. */
  speed?: number;
}

export type CollisionPolicy = 'rename' | 'overwrite' | 'skip';

export interface ConversionOptions {
  audio?: AudioOptions;
  image?: ImageOptions;
  video?: VideoOptions;
  document?: DocumentOptions;
  speech?: SpeechOptions;
  collision?: CollisionPolicy;
}

// ── Requests & results ─────────────────────────────────────────────────────

/** What a plugin is asked to do for one hop. Paths are always absolute and inside the job's temp dir. */
export interface ConversionRequest {
  readonly input: InputFile;
  readonly outputFormat: FormatId;
  readonly outputPath: string;
  readonly options: ConversionOptions;
  /** True when this hop produces the file the user asked for (vs. an intermediate). */
  readonly isFinalStep: boolean;
}

export interface ConversionResult {
  /** Primary output first. Multi-file outputs (PDF pages → PNGs) list the rest after it. */
  readonly outputs: readonly string[];
  readonly warnings: readonly string[];
}

/** What the user asks the engine to do. */
export interface ConvertSpec {
  readonly inputPath: string;
  readonly outputFormat: FormatId;
  readonly outputDir: string;
  /** Base name without extension; defaults to the input name. Sanitised before use. */
  readonly outputName?: string;
  readonly options: ConversionOptions;
}

export interface ConvertOutcome {
  readonly outputs: readonly string[];
  readonly bytesWritten: number;
  readonly warnings: readonly string[];
  readonly route: readonly string[];
  readonly skipped?: boolean;
}
