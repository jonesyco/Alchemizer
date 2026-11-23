import { readFile, stat } from 'node:fs/promises';
import mammoth from 'mammoth';
import { PDFDocument } from 'pdf-lib';
import type { MediaMetadata } from '../../core/domain/conversion';
import type { FormatRegistry } from '../../core/application/format-registry';
import type { MetadataProbe, ProcessRunner, ToolLocator } from '../../core/application/ports';
import { ffprobe, toMetadata } from '../plugins/ffmpeg/ffprobe';
import { sharpMetadata } from '../plugins/image/sharp-image.plugin';
import { extractPdfText } from '../plugins/documents/builtin-documents.plugin';
import { htmlToText, readText } from '../plugins/documents/html-utils';
import { epubToHtml } from '../plugins/documents/office';
import { rtfToText } from '../plugins/documents/rtf';
import { wordCount } from '../speech/script';

/** PDFs longer than this are word-counted from a sample of pages. */
const PDF_SAMPLE_PAGES = 12;

/** Dispatches to the right reader per category. Failures return {} rather than throwing. */
export class CompositeMetadataProbe implements MetadataProbe {
  constructor(private readonly formats: FormatRegistry, private readonly tools: ToolLocator, private readonly runner: ProcessRunner) {}

  async probe(path: string, format: string, signal?: AbortSignal): Promise<MediaMetadata> {
    const f = this.formats.get(format);
    try {
      if ((f?.category === 'audio' && format !== 'midi') || f?.category === 'video') {
        const exe = await this.tools.find('ffprobe');
        return exe ? toMetadata(await ffprobe(this.runner, exe, path, signal)) : {};
      }
      if (f?.category === 'image' && !['heic', 'raw', 'bmp', 'ico'].includes(format)) return await sharpMetadata(path);
      if (format === 'pdf') {
        const doc = await PDFDocument.load(await readFile(path), { ignoreEncryption: true, updateMetadata: false });
        const tags: Record<string, string> = {};
        const title = doc.getTitle();
        const author = doc.getAuthor();
        if (title) tags['title'] = title;
        if (author) tags['author'] = author;
        const pageCount = doc.getPageCount();
        const sample = await extractPdfText(path, signal, undefined, PDF_SAMPLE_PAGES).catch(() => null);
        if (!sample || pageCount === 0) return { pageCount, tags };
        const sampled = Math.min(pageCount, PDF_SAMPLE_PAGES);
        const words = Math.round((wordCount(sample.text) / sampled) * pageCount);
        return { pageCount, tags, wordCount: words, wordCountEstimated: pageCount > sampled };
      }
      if (f?.category === 'document') {
        const words = await documentWords(path, format);
        if (words !== null) return { wordCount: words };
      }
    } catch {
      /* metadata is best-effort */
    }
    return {};
  }
}

/** Readable words in a document, or null for formats we don't count. Skips very large files. */
async function documentWords(path: string, format: string, encoding?: string): Promise<number | null> {
  if ((await stat(path)).size > 64 * 1024 * 1024) return null;
  switch (format) {
    case 'txt':
    case 'md':
      return wordCount(await readText(path, encoding));
    case 'html':
      return wordCount(htmlToText(await readText(path, encoding)));
    case 'rtf':
      return wordCount(rtfToText(await readText(path, 'windows-1252')));
    case 'docx':
      return wordCount((await mammoth.extractRawText({ path })).value);
    case 'epub':
      return wordCount(htmlToText((await epubToHtml(path)).html));
    default:
      return null;
  }
}
