/**
 * Format model. A format is identified by a short, stable id ("mp3", "docx").
 * Formats are data, not code: plugins declare which ids they read and write,
 * and the FormatRegistry is the single source of truth for what an id means.
 */
export type FormatId = string;

export type MediaCategory = 'audio' | 'image' | 'video' | 'document';

export interface FormatDescriptor {
  readonly id: FormatId;
  readonly name: string;
  readonly category: MediaCategory;
  /** Lower-case extensions without the dot. The first one is used for output files. */
  readonly extensions: readonly string[];
  readonly mimeTypes: readonly string[];
  readonly lossy?: boolean;
  readonly supportsTransparency?: boolean;
  readonly supportsMetadata?: boolean;
  readonly supportsArtwork?: boolean;
  /** Plain-text formats have no reliable magic bytes; verification falls back to extension. */
  readonly textBased?: boolean;
  /** Typical compressed bits-per-pixel (images) or kbps (audio) used by the size estimator. */
  readonly sizeHint?: number;
  /** Optional byte signatures, so formats added by plugins can be detected too. */
  readonly magic?: readonly { offset: number; hex: string }[];
}

export function primaryExtension(format: FormatDescriptor): string {
  const ext = format.extensions[0];
  if (!ext) throw new Error(`Format ${format.id} has no extensions`);
  return ext;
}
