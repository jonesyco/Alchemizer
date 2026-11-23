import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import type { MediaMetadata } from '../../core/domain/conversion';
import type { FormatRegistry } from '../../core/application/format-registry';
import type { MetadataProbe, ProcessRunner, ToolLocator } from '../../core/application/ports';
import { ffprobe, toMetadata } from '../plugins/ffmpeg/ffprobe';
import { sharpMetadata } from '../plugins/image/sharp-image.plugin';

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
        return { pageCount: doc.getPageCount(), tags };
      }
    } catch {
      /* metadata is best-effort */
    }
    return {};
  }
}
