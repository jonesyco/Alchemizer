import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import type { DetectionResult } from '../../core/domain/conversion';
import type { FormatRegistry } from '../../core/application/format-registry';
import type { FormatDetector } from '../../core/application/ports';

const HEAD_BYTES = 64 * 1024;

/**
 * Detects formats from file contents. Only the first 64 KB are read, so this
 * is cheap for multi-GB files. Content wins over extension; when they
 * disagree we report the mismatch so the UI can warn the user.
 */
export class MagicFormatDetector implements FormatDetector {
  constructor(private readonly formats: FormatRegistry) {}

  async detect(path: string): Promise<DetectionResult> {
    const head = await readHead(path);
    const ext = extname(path).slice(1).toLowerCase();
    const byExt = this.formats.byExtension(ext)[0]?.id;
    const sniffed = this.sniffRegistered(head) ?? sniff(head, ext);

    if (sniffed) {
      const format = sniffed.format;
      const mismatch = byExt && byExt !== format && !this.sameFamily(byExt, format) ? byExt : undefined;
      return { format, confidence: sniffed.confidence, mime: this.formats.get(format)?.mimeTypes[0], encoding: sniffed.encoding, extensionMismatch: mismatch };
    }
    if (looksBinary(head)) {
      // Binary with an unknown signature: trust the extension only for formats
      // that genuinely lack a reliable signature (e.g. some MP3s without ID3).
      if (byExt && ['mp3', 'aac', 'raw'].includes(byExt)) return { format: byExt, confidence: 'extension' };
      return { confidence: 'none' };
    }
    return { confidence: 'none' };
  }

  /** Signatures contributed by plugin-registered formats (see FormatDescriptor.magic). */
  private sniffRegistered(head: Buffer): Sniff {
    for (const f of this.formats.list()) {
      for (const sig of f.magic ?? []) {
        const bytes = Buffer.from(sig.hex, 'hex');
        if (bytes.length && head.length >= sig.offset + bytes.length && head.subarray(sig.offset, sig.offset + bytes.length).equals(bytes)) {
          return { format: f.id, confidence: 'magic' };
        }
      }
    }
    return null;
  }

  private sameFamily(a: string, b: string): boolean {
    const families = [['m4a', 'm4b', 'alac', 'mp4'], ['tiff', 'raw'], ['ogg', 'opus', 'ogv'], ['mkv', 'webm'], ['wma', 'wmv'], ['txt', 'md', 'csv']];
    return families.some((f) => f.includes(a) && f.includes(b));
  }
}

async function readHead(path: string): Promise<Buffer> {
  const h = await open(path, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await h.read(buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await h.close();
  }
}

type Sniff = { format: string; confidence: 'magic' | 'content' | 'extension'; encoding?: string } | null;

const RAW_EXTS = ['cr2', 'nef', 'arw', 'dng', 'orf', 'rw2', 'pef', 'srw', 'raf', 'cr3'];

export function sniff(b: Buffer, ext = ''): Sniff {
  const ascii = (start: number, end: number) => b.toString('latin1', start, end);
  const m = (format: string): Sniff => ({ format, confidence: 'magic' });
  if (b.length < 4) return b.length > 0 ? textSniff(b, ext) : null;

  // ── Images ──
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return m('jpg');
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return m('png');
  if (ascii(0, 4) === 'GIF8') return m('gif');
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return m('webp');
  if (ascii(0, 2) === 'BM' && b.length > 14 && b.readUInt32LE(2) > 14) return m('bmp');
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0 && b.length > 6 && b.readUInt16LE(4) > 0) return m('ico');
  if (ascii(0, 4) === 'II*\0' || ascii(0, 4) === 'MM\0*') {
    // Most camera RAW formats are TIFF containers; Canon CR2 marks itself.
    if (ascii(8, 10) === 'CR' || RAW_EXTS.includes(ext)) return m('raw');
    return m('tiff');
  }
  if (ascii(0, 4) === 'IIRO' || ascii(0, 4) === 'IIU\0') return m('raw'); // Olympus ORF, Panasonic RW2
  if (ascii(0, 8) === 'FUJIFILM') return m('raw');

  // ── ISO-BMFF (MP4 / M4A / HEIC / AVIF / CR3) ──
  if (ascii(4, 8) === 'ftyp') {
    const major = ascii(8, 12);
    const brands = major + ascii(16, Math.min(b.length, 64));
    if (/avif|avis/.test(brands)) return m('avif');
    if (/heic|heix|hevc|heim|heis|mif1|msf1/.test(brands)) return m('heic');
    if (/crx /.test(brands)) return m('raw');
    if (major === 'M4B ' || (/^M4[AP] /.test(major) && ext === 'm4b')) return m('m4b');
    if (/^M4[AP] /.test(major)) return m('m4a');
    if (major === 'qt  ') return m('mov');
    if (/^3g/.test(major)) return m('3gp');
    // Generic ISO brands (isom, mp42…) are used by audio-only files too; trust an audio extension.
    if (ext === 'm4b') return m('m4b');
    if (['m4a', 'aac', 'alac'].includes(ext)) return m('m4a');
    return m('mp4');
  }
  // Old QuickTime files start with an atom other than ftyp.
  if (['moov', 'mdat', 'wide', 'pnot'].includes(ascii(4, 8))) return m('mov');

  // ── Video containers ──
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return b.subarray(0, 64).includes('webm') ? m('webm') : m('mkv'); // EBML
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'AVI ') return m('avi');
  if (ascii(0, 3) === 'FLV' && b[3] === 1) return m('flv');
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && (b[3] === 0xba || b[3] === 0xb3)) return m('mpeg'); // MPEG program stream / video ES
  if (isTransportStream(b)) return m('ts');

  // ── Audio ──
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return m('wav');
  if (ascii(0, 4) === 'fLaC') return m('flac');
  if (ascii(0, 4) === 'OggS') {
    if (b.indexOf('theora', 0, 'latin1') !== -1) return m('ogv');
    return b.indexOf('OpusHead', 0, 'latin1') !== -1 && b.indexOf('OpusHead') < 200 ? m('opus') : m('ogg');
  }
  if (ascii(0, 4) === 'FORM' && /AIF[FC]/.test(ascii(8, 12))) return m('aiff');
  if (ascii(0, 4) === 'MThd') return m('midi');
  if (ascii(0, 5) === '#!AMR') return m('amr');
  if (b[0] === 0x30 && b[1] === 0x26 && b[2] === 0xb2 && b[3] === 0x75) return b.includes(ASF_VIDEO_STREAM) ? m('wmv') : m('wma'); // ASF header GUID
  if (ascii(0, 3) === 'ID3') return id3Payload(b);
  if (b[0] === 0xff && b[1] !== undefined && (b[1] & 0xf6) === 0xf0) return m('aac'); // ADTS (layer bits 00)
  if (b[0] === 0xff && b[1] !== undefined && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0) return m('mp3'); // MPEG frame sync

  // ── Documents ──
  if (ascii(0, 5) === '%PDF-') return m('pdf');
  if (ascii(0, 5) === '{\\rtf') return m('rtf');
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) {
    // OLE2 compound file: DOC, XLS or PPT. The stream names are UTF-16 in the directory.
    const s = b.toString('latin1');
    if (s.includes('W\0o\0r\0d\0D\0o\0c\0u\0m\0e\0n\0t')) return m('doc');
    if (s.includes('W\0o\0r\0k\0b\0o\0o\0k') || s.includes('B\0o\0o\0k')) return m('xls');
    if (s.includes('P\0o\0w\0e\0r\0P\0o\0i\0n\0t')) return m('ppt');
    return ['doc', 'xls', 'ppt'].includes(ext) ? m(ext) : m('doc');
  }
  if (ascii(0, 4) === 'PK\x03\x04') return zipSniff(b, ext);

  return textSniff(b, ext);
}

function id3Payload(b: Buffer): Sniff {
  // ID3 can front MP3, AAC or even FLAC; skip the tag to look at the real header.
  const size = ((b[6]! & 0x7f) << 21) | ((b[7]! & 0x7f) << 14) | ((b[8]! & 0x7f) << 7) | (b[9]! & 0x7f);
  const off = 10 + size;
  if (off + 4 <= b.length) {
    if (b.toString('latin1', off, off + 4) === 'fLaC') return { format: 'flac', confidence: 'magic' };
    if (b[off] === 0xff && (b[off + 1]! & 0xf6) === 0xf0) return { format: 'aac', confidence: 'magic' };
  }
  return { format: 'mp3', confidence: 'magic' };
}

function zipSniff(b: Buffer, ext: string): Sniff {
  const s = b.toString('latin1');
  // ODF and EPUB store an uncompressed "mimetype" entry first.
  if (s.startsWith('mimetype', 30)) {
    const mime = s.slice(38, 38 + 80);
    if (mime.startsWith('application/epub+zip')) return { format: 'epub', confidence: 'magic' };
    if (mime.startsWith('application/vnd.oasis.opendocument.text')) return { format: 'odt', confidence: 'magic' };
  }
  if (s.includes('word/')) return { format: 'docx', confidence: 'magic' };
  if (s.includes('xl/')) return { format: 'xlsx', confidence: 'magic' };
  if (s.includes('ppt/')) return { format: 'pptx', confidence: 'magic' };
  // [Content_Types].xml can push the part names past our window; trust an OOXML extension.
  if (['docx', 'xlsx', 'pptx', 'epub', 'odt'].includes(ext)) return { format: ext, confidence: 'content' };
  return null;
}

/** ASF stream-type GUID for video (BC19EFC0-5B4D-11CF-A8FD-00805F5CDF2B), as stored on disk. */
const ASF_VIDEO_STREAM = Buffer.from('c0ef19bc4d5bcf11a8fd00805f5c442b', 'hex');

/** MPEG-TS: 0x47 sync every 188 bytes (or 192 for M2TS, offset by a 4-byte timestamp). */
function isTransportStream(b: Buffer): boolean {
  for (const [start, stride] of [[0, 188], [4, 192]] as const) {
    if (b.length < start + stride * 4 + 1) continue;
    let ok = true;
    for (let i = 0; i < 5 && ok; i++) ok = b[start + i * stride] === 0x47;
    if (ok) return true;
  }
  return false;
}

function looksBinary(b: Buffer): boolean {
  const n = Math.min(b.length, 8192);
  if (detectBom(b)) return false;
  let suspicious = 0;
  for (let i = 0; i < n; i++) {
    const c = b[i]!;
    if (c === 0) return true;
    if (c < 7 || (c > 13 && c < 32 && c !== 27)) suspicious++;
  }
  return suspicious / Math.max(1, n) > 0.1;
}

function detectBom(b: Buffer): string | null {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return 'utf-8';
  if (b[0] === 0xff && b[1] === 0xfe) return 'utf-16le';
  if (b[0] === 0xfe && b[1] === 0xff) return 'utf-16be';
  return null;
}

export function detectTextEncoding(b: Buffer): string {
  const bom = detectBom(b);
  if (bom) return bom;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(trimPartialUtf8(b));
    return 'utf-8';
  } catch {
    return 'windows-1252';
  }
}

/** Don't fail UTF-8 validation just because our 64 KB window cut a character in half. */
function trimPartialUtf8(b: Buffer): Buffer {
  let end = b.length;
  for (let i = 1; i <= 3 && end - i >= 0; i++) {
    const c = b[end - i]!;
    if ((c & 0xc0) === 0xc0) return b.subarray(0, end - i);
    if ((c & 0x80) === 0) break;
  }
  return b;
}

function textSniff(b: Buffer, ext: string): Sniff {
  if (looksBinary(b)) return null;
  const encoding = detectTextEncoding(b);
  const text = new TextDecoder(encoding === 'windows-1252' ? 'latin1' : encoding).decode(b.subarray(0, 4096)).replace(/^﻿/, '').trimStart();
  const lower = text.slice(0, 1024).toLowerCase();
  const c = (format: string): Sniff => ({ format, confidence: 'content', encoding });
  if (/^<\?xml[^>]*>\s*(<!--[\s\S]*?-->\s*)*<svg[\s>]/.test(lower) || lower.startsWith('<svg')) return c('svg');
  if (lower.startsWith('<!doctype html') || lower.startsWith('<html') || /^<\?xml[\s\S]{0,200}<html/.test(lower)) return c('html');
  if (lower.startsWith('{\\rtf')) return c('rtf');
  // Plain-text formats are indistinguishable by bytes; the extension decides.
  const textual: Record<string, string> = { md: 'md', markdown: 'md', csv: 'csv', txt: 'txt', text: 'txt', log: 'txt', htm: 'html', html: 'html', svg: 'svg' };
  if (textual[ext]) return { format: textual[ext]!, confidence: 'extension', encoding };
  if (looksLikeCsv(text)) return c('csv');
  return c('txt');
}

function looksLikeCsv(text: string): boolean {
  const lines = text.split(/\r?\n/).filter(Boolean).slice(0, 10);
  if (lines.length < 2) return false;
  const counts = lines.map((l) => (l.match(/,/g) ?? []).length);
  return counts[0]! > 0 && counts.every((n) => n === counts[0]);
}
