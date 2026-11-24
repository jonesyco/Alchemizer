/**
 * The contract between renderer and main. The renderer only ever sees this
 * API (exposed by the preload script); it has no Node or filesystem access.
 */
import type { ConversionOptions, MediaMetadata } from '../core/domain/conversion';
import type { DomainEvent } from '../core/domain/events';
import type { FormatDescriptor, FormatId } from '../core/domain/format';
import type { JobLogEntry, JobSnapshot } from '../core/domain/job';
import type { AppSettings, Favorite } from '../core/application/ports';
import type { PluginStatus } from '../core/application/plugin-loader';

export type { ConversionOptions, DomainEvent, FormatDescriptor, FormatId, JobLogEntry, JobSnapshot, AppSettings, Favorite, PluginStatus, MediaMetadata };

export interface InspectedFile {
  path: string;
  name: string;
  size: number;
  format?: FormatId;
  category?: string;
  confidence: string;
  encoding?: string;
  extensionMismatch?: FormatId;
  metadata?: MediaMetadata;
  availableOutputs: FormatId[];
  error?: string;
}

export interface Preview {
  kind: 'image' | 'audio' | 'video' | 'text' | 'pdf' | 'none';
  /** data: URL thumbnail (images, album art). */
  thumbnail?: string;
  /** alchemizer-media:// URL for in-app playback (audio, and video Chromium can decode). */
  mediaUrl?: string;
  text?: string;
  metadata?: MediaMetadata;
}

export interface Capabilities {
  formats: FormatDescriptor[];
  plugins: PluginStatus[];
  platform: string;
  version: string;
}

export interface QueueState {
  paused: boolean;
  concurrency: number;
  running: number;
  queued: number;
}

export interface RouteHop {
  from: FormatId;
  to: FormatId;
  pluginId: string;
  pluginName: string;
}

export interface SpeechStatus {
  /** False when read-aloud is unavailable in this build. */
  available: boolean;
  /** True once the voice model is on disk. */
  installed: boolean;
  downloadBytes: number;
  downloadProgress?: number;
}

export interface ConvertItem {
  path: string;
  to: FormatId;
}

export interface AlchemizerApi {
  capabilities(): Promise<Capabilities>;
  inspect(paths: string[]): Promise<InspectedFile[]>;
  preview(path: string): Promise<Preview>;
  estimate(path: string, to: FormatId, options: ConversionOptions): Promise<number | null>;
  /** The hops the planner would use, for the route strip. */
  route(from: FormatId, to: FormatId): Promise<RouteHop[] | null>;
  /** Pairs reachable from every given input format (for batch target pickers). */
  commonOutputs(formats: FormatId[]): Promise<FormatId[]>;

  pickFiles(): Promise<string[]>;
  pickFolder(): Promise<string | null>;
  importFolder(dir: string): Promise<string[]>;
  pickOutputDir(): Promise<string | null>;
  pathForFile(file: File): string;

  convert(items: ConvertItem[], options: ConversionOptions, outputDir: string): Promise<JobSnapshot[]>;
  pdfMerge(inputs: string[], outputDir: string): Promise<JobSnapshot>;
  pdfSplit(input: string, ranges: string, outputDir: string): Promise<JobSnapshot>;
  pdfCompress(input: string, level: 'low' | 'medium' | 'high', outputDir: string): Promise<JobSnapshot>;
  ocr(input: string, output: 'pdf' | 'txt', language: string, outputDir: string): Promise<JobSnapshot>;
  extractImages(input: string, outputDir: string): Promise<JobSnapshot>;

  jobs(): Promise<{ jobs: JobSnapshot[]; queue: QueueState }>;
  jobLogs(id: string): Promise<JobLogEntry[]>;
  jobAction(id: string, action: 'pause' | 'resume' | 'cancel' | 'retry' | 'remove'): Promise<void>;
  queueAction(action: 'pauseAll' | 'resumeAll' | 'clearFinished'): Promise<void>;
  setConcurrency(n: number): Promise<void>;

  history(limit: number): Promise<JobSnapshot[]>;
  clearHistory(): Promise<void>;
  requeue(historyId: string): Promise<JobSnapshot | null>;

  favorites(): Promise<Favorite[]>;
  saveFavorite(fav: Omit<Favorite, 'id' | 'createdAt'>): Promise<Favorite>;
  removeFavorite(id: string): Promise<void>;

  settings(): Promise<AppSettings>;
  saveSettings(patch: Partial<AppSettings>): Promise<AppSettings>;

  speechStatus(): Promise<SpeechStatus>;
  /** Speaks a short sample in the given voice; resolves to a playable URL. */
  speechSample(voice: string, speed: number): Promise<string>;

  openOutput(path: string): Promise<void>;
  showInFolder(path: string): Promise<void>;
  /** Opens the project's GitHub page in the system browser. */
  openProjectPage(): Promise<void>;

  onEvent(cb: (e: DomainEvent) => void): () => void;
}

/** The only external page the app opens; fixed here so the renderer can't ask for others. */
export const PROJECT_URL = 'https://github.com/jonesyco/alchemizer';

/** Channel names: one per method, prefixed. */
export const channel = (method: string) => `alchemizer:${method}`;
export const EVENT_CHANNEL = 'alchemizer:event';
