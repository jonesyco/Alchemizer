/**
 * Ports: interfaces the application layer depends on. Infrastructure provides
 * the implementations; tests provide fakes. Nothing in core/ performs I/O or
 * imports Electron, FFmpeg or sharp (node:path is the only Node import, for path math).
 */
import type { CollisionPolicy, DetectionResult, MediaMetadata } from '../domain/conversion';
import type { DomainEvent } from '../domain/events';
import type { FormatId } from '../domain/format';
import type { JobSnapshot } from '../domain/job';
import type { LogLevel } from '../domain/plugin';

export interface Logger {
  log(level: LogLevel, message: string, data?: unknown): void;
}

export interface EventBus {
  publish(event: DomainEvent): void;
  subscribe(handler: (event: DomainEvent) => void): () => void;
}

export interface FormatDetector {
  detect(path: string): Promise<DetectionResult>;
}

export interface MetadataProbe {
  probe(path: string, format: FormatId, signal?: AbortSignal): Promise<MediaMetadata>;
}

export interface FileStat {
  size: number;
  isFile: boolean;
  isDirectory: boolean;
}

export interface FileSystemPort {
  stat(path: string): Promise<FileStat | null>;
  ensureDir(path: string): Promise<void>;
  /** Creates a private (0700) temp dir unique to one job. */
  createTempDir(prefix: string): Promise<string>;
  removeDir(path: string): Promise<void>;
  /** Moves a file, falling back to copy+delete across devices. */
  move(src: string, dest: string, overwrite: boolean): Promise<void>;
  freeSpace(dir: string): Promise<number | null>;
  canWrite(dir: string): Promise<boolean>;
  /**
   * Resolves `<dir>/<sanitised base>.<ext>` and guarantees the result is inside
   * `dir`. Applies the collision policy; returns null for 'skip' when the file exists.
   */
  resolveOutputPath(dir: string, baseName: string, ext: string, policy: CollisionPolicy): Promise<string | null>;
  listFilesRecursive(dir: string, maxFiles: number): Promise<string[]>;
}

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  cwd?: string;
  env?: Record<string, string>;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
  /** Cap on retained stdout/stderr to keep memory bounded for chatty tools. */
  maxBufferBytes?: number;
}

/** Runs an external executable. Never through a shell; arguments are passed verbatim. */
export interface ProcessRunner {
  run(executable: string, args: readonly string[], options?: RunOptions): Promise<ProcessResult>;
}

export type ToolName = 'ffmpeg' | 'ffprobe' | 'magick' | 'soffice' | 'pandoc' | 'gs' | 'fluidsynth' | 'tesseract';

export interface ToolLocator {
  find(tool: ToolName): Promise<string | null>;
  /** Resolve an arbitrary command name for manifest plugins. */
  findExecutable(command: string, candidates?: readonly string[]): Promise<string | null>;
}

export interface HtmlToPdfOptions {
  pageSize?: 'A4' | 'Letter' | 'Legal';
  marginInches?: number;
}

/** Renders HTML to PDF (Electron's printToPDF in the app). */
export interface HtmlRenderer {
  renderToPdf(htmlPath: string, outputPath: string, options: HtmlToPdfOptions, signal?: AbortSignal): Promise<void>;
}

/** Turns PDF pages into PNG files. */
export interface PdfRasterizer {
  rasterize(pdfPath: string, outDir: string, dpi: number, signal?: AbortSignal): Promise<string[]>;
}

export interface OcrService {
  /** Recognise text in images. When pdfOut is set, also writes a searchable PDF. */
  recognize(images: readonly string[], language: string, opts: { pdfOut?: string; signal?: AbortSignal; onProgress?: (f: number) => void }): Promise<string>;
}

export interface SpeechModelStatus {
  /** True when the voice model is already on disk (no download needed). */
  installed: boolean;
  /** Size of the one-time download, for the UI. */
  downloadBytes: number;
  /** 0–1 while the model is downloading. */
  downloadProgress?: number;
}

export interface SynthesizeOptions {
  voice: string;
  speed: number;
  signal?: AbortSignal;
  /** Fraction of the one-time model download, when one is in progress. */
  onDownload?: (fraction: number) => void;
}

/**
 * Text-to-speech engine. Takes one chunk of text (a sentence or two) and
 * returns mono float samples at `sampleRate`. Implementations run the model
 * out of process so a long book never stalls the app.
 */
export interface SpeechSynthesizer {
  readonly sampleRate: number;
  /** How many passages it can voice at once; callers keep this many requests in flight. */
  readonly parallelism?: number;
  status(): Promise<SpeechModelStatus>;
  synthesize(text: string, opts: SynthesizeOptions): Promise<Float32Array>;
  dispose(): Promise<void>;
}

export interface Favorite {
  id: string;
  label: string;
  from?: FormatId;
  to: FormatId;
  options: unknown;
  createdAt: number;
}

export interface AppSettings {
  outputDir: string;
  concurrency: number;
  collision: CollisionPolicy;
  maxInputBytes: number;
  soundFontPath?: string;
  ocrLanguage: string;
  theme: 'system' | 'light' | 'dark';
  /** Read aloud with several engine processes: faster on multi-core CPUs, uses more memory. */
  fasterReading?: boolean;
}

export interface HistoryRepository {
  upsertJob(job: JobSnapshot): Promise<void>;
  listRecent(limit: number): Promise<JobSnapshot[]>;
  clearHistory(): Promise<void>;
  /** Marks jobs left running/queued by a previous session as interrupted; returns them. */
  recoverInterrupted(): Promise<JobSnapshot[]>;
  listFavorites(): Promise<Favorite[]>;
  saveFavorite(fav: Favorite): Promise<void>;
  removeFavorite(id: string): Promise<void>;
  getSettings(): Promise<AppSettings>;
  saveSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
}
