import type { FormatDescriptor } from './format';

/**
 * Built-in format catalog. Plugins may register additional formats at runtime
 * (see FormatRegistry.register), so this list is a starting point, not a limit.
 */
export const BUILTIN_FORMATS: readonly FormatDescriptor[] = [
  // ── Audio ────────────────────────────────────────────────────────────────
  { id: 'mp3', name: 'MP3', category: 'audio', extensions: ['mp3'], mimeTypes: ['audio/mpeg'], lossy: true, supportsMetadata: true, supportsArtwork: true, sizeHint: 192 },
  { id: 'wav', name: 'WAV (PCM)', category: 'audio', extensions: ['wav'], mimeTypes: ['audio/wav'], supportsMetadata: true, sizeHint: 1411 },
  { id: 'flac', name: 'FLAC', category: 'audio', extensions: ['flac'], mimeTypes: ['audio/flac'], supportsMetadata: true, supportsArtwork: true, sizeHint: 850 },
  { id: 'aac', name: 'AAC (ADTS)', category: 'audio', extensions: ['aac'], mimeTypes: ['audio/aac'], lossy: true, sizeHint: 192 },
  { id: 'm4a', name: 'M4A (AAC)', category: 'audio', extensions: ['m4a'], mimeTypes: ['audio/mp4'], lossy: true, supportsMetadata: true, supportsArtwork: true, sizeHint: 192 },
  { id: 'm4b', name: 'M4B audiobook', category: 'audio', extensions: ['m4b'], mimeTypes: ['audio/mp4'], lossy: true, supportsMetadata: true, supportsArtwork: true, sizeHint: 64 },
  { id: 'alac', name: 'ALAC (Apple Lossless)', category: 'audio', extensions: ['m4a'], mimeTypes: ['audio/mp4'], supportsMetadata: true, supportsArtwork: true, sizeHint: 850 },
  { id: 'ogg', name: 'Ogg Vorbis', category: 'audio', extensions: ['ogg', 'oga'], mimeTypes: ['audio/ogg'], lossy: true, supportsMetadata: true, sizeHint: 160 },
  { id: 'opus', name: 'Opus', category: 'audio', extensions: ['opus'], mimeTypes: ['audio/opus'], lossy: true, supportsMetadata: true, sizeHint: 128 },
  { id: 'aiff', name: 'AIFF', category: 'audio', extensions: ['aiff', 'aif', 'aifc'], mimeTypes: ['audio/aiff'], supportsMetadata: true, sizeHint: 1411 },
  { id: 'wma', name: 'WMA', category: 'audio', extensions: ['wma'], mimeTypes: ['audio/x-ms-wma'], lossy: true, supportsMetadata: true, sizeHint: 192 },
  { id: 'amr', name: 'AMR-NB', category: 'audio', extensions: ['amr'], mimeTypes: ['audio/amr'], lossy: true, sizeHint: 12.2 },
  { id: 'midi', name: 'MIDI', category: 'audio', extensions: ['mid', 'midi'], mimeTypes: ['audio/midi'] },

  // ── Images ───────────────────────────────────────────────────────────────
  { id: 'jpg', name: 'JPEG', category: 'image', extensions: ['jpg', 'jpeg', 'jfif'], mimeTypes: ['image/jpeg'], lossy: true, supportsMetadata: true, sizeHint: 2.5 },
  { id: 'png', name: 'PNG', category: 'image', extensions: ['png'], mimeTypes: ['image/png'], supportsTransparency: true, supportsMetadata: true, sizeHint: 10 },
  { id: 'webp', name: 'WebP', category: 'image', extensions: ['webp'], mimeTypes: ['image/webp'], lossy: true, supportsTransparency: true, supportsMetadata: true, sizeHint: 1.8 },
  { id: 'avif', name: 'AVIF', category: 'image', extensions: ['avif'], mimeTypes: ['image/avif'], lossy: true, supportsTransparency: true, supportsMetadata: true, sizeHint: 1.2 },
  { id: 'gif', name: 'GIF', category: 'image', extensions: ['gif'], mimeTypes: ['image/gif'], supportsTransparency: true, sizeHint: 6 },
  { id: 'bmp', name: 'BMP', category: 'image', extensions: ['bmp', 'dib'], mimeTypes: ['image/bmp'], sizeHint: 24 },
  { id: 'tiff', name: 'TIFF', category: 'image', extensions: ['tiff', 'tif'], mimeTypes: ['image/tiff'], supportsTransparency: true, supportsMetadata: true, sizeHint: 24 },
  { id: 'svg', name: 'SVG', category: 'image', extensions: ['svg'], mimeTypes: ['image/svg+xml'], supportsTransparency: true, textBased: true, sizeHint: 14 },
  { id: 'heic', name: 'HEIC/HEIF', category: 'image', extensions: ['heic', 'heif'], mimeTypes: ['image/heic'], lossy: true, supportsMetadata: true, sizeHint: 1.5 },
  { id: 'ico', name: 'Windows Icon', category: 'image', extensions: ['ico'], mimeTypes: ['image/x-icon'], supportsTransparency: true, sizeHint: 32 },
  { id: 'raw', name: 'Camera RAW', category: 'image', extensions: ['cr2', 'cr3', 'nef', 'arw', 'dng', 'orf', 'rw2', 'raf', 'pef', 'srw'], mimeTypes: ['image/x-raw'], supportsMetadata: true, sizeHint: 16 },

  // ── Video ────────────────────────────────────────────────────────────────
  // sizeHint for video is unused; the estimator derives bitrate from resolution and codec.
  { id: 'mp4', name: 'MP4', category: 'video', extensions: ['mp4', 'm4v'], mimeTypes: ['video/mp4'], lossy: true, supportsMetadata: true },
  { id: 'mkv', name: 'Matroska (MKV)', category: 'video', extensions: ['mkv'], mimeTypes: ['video/x-matroska'], lossy: true, supportsMetadata: true },
  { id: 'webm', name: 'WebM', category: 'video', extensions: ['webm'], mimeTypes: ['video/webm'], lossy: true, supportsMetadata: true },
  { id: 'mov', name: 'QuickTime (MOV)', category: 'video', extensions: ['mov', 'qt'], mimeTypes: ['video/quicktime'], lossy: true, supportsMetadata: true },
  { id: 'avi', name: 'AVI', category: 'video', extensions: ['avi'], mimeTypes: ['video/x-msvideo'], lossy: true },
  { id: 'wmv', name: 'WMV', category: 'video', extensions: ['wmv', 'asf'], mimeTypes: ['video/x-ms-wmv'], lossy: true, supportsMetadata: true },
  { id: 'flv', name: 'Flash Video (FLV)', category: 'video', extensions: ['flv'], mimeTypes: ['video/x-flv'], lossy: true },
  { id: 'mpeg', name: 'MPEG-2 (MPG)', category: 'video', extensions: ['mpg', 'mpeg', 'vob'], mimeTypes: ['video/mpeg'], lossy: true },
  { id: 'ts', name: 'MPEG-TS', category: 'video', extensions: ['ts', 'mts', 'm2ts'], mimeTypes: ['video/mp2t'], lossy: true },
  { id: '3gp', name: '3GP', category: 'video', extensions: ['3gp', '3g2'], mimeTypes: ['video/3gpp'], lossy: true },
  { id: 'ogv', name: 'Ogg Theora (OGV)', category: 'video', extensions: ['ogv'], mimeTypes: ['video/ogg'], lossy: true },

  // ── Documents ────────────────────────────────────────────────────────────
  { id: 'pdf', name: 'PDF', category: 'document', extensions: ['pdf'], mimeTypes: ['application/pdf'], supportsMetadata: true },
  { id: 'docx', name: 'Word (DOCX)', category: 'document', extensions: ['docx'], mimeTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'], supportsMetadata: true },
  { id: 'doc', name: 'Word 97-2003 (DOC)', category: 'document', extensions: ['doc'], mimeTypes: ['application/msword'] },
  { id: 'odt', name: 'OpenDocument Text', category: 'document', extensions: ['odt'], mimeTypes: ['application/vnd.oasis.opendocument.text'] },
  { id: 'rtf', name: 'Rich Text (RTF)', category: 'document', extensions: ['rtf'], mimeTypes: ['application/rtf'], textBased: true },
  { id: 'txt', name: 'Plain Text', category: 'document', extensions: ['txt', 'text', 'log'], mimeTypes: ['text/plain'], textBased: true },
  { id: 'html', name: 'HTML', category: 'document', extensions: ['html', 'htm', 'xhtml'], mimeTypes: ['text/html'], textBased: true },
  { id: 'md', name: 'Markdown', category: 'document', extensions: ['md', 'markdown'], mimeTypes: ['text/markdown'], textBased: true },
  { id: 'epub', name: 'EPUB', category: 'document', extensions: ['epub'], mimeTypes: ['application/epub+zip'], supportsMetadata: true },
  { id: 'pptx', name: 'PowerPoint (PPTX)', category: 'document', extensions: ['pptx'], mimeTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'] },
  { id: 'ppt', name: 'PowerPoint 97-2003', category: 'document', extensions: ['ppt'], mimeTypes: ['application/vnd.ms-powerpoint'] },
  { id: 'xlsx', name: 'Excel (XLSX)', category: 'document', extensions: ['xlsx'], mimeTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'] },
  { id: 'xls', name: 'Excel 97-2003', category: 'document', extensions: ['xls'], mimeTypes: ['application/vnd.ms-excel'] },
  { id: 'csv', name: 'CSV', category: 'document', extensions: ['csv'], mimeTypes: ['text/csv'], textBased: true },
];
