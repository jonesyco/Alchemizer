import { open, readFile, rm, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import mammoth from 'mammoth';
import sharp from 'sharp';
import type { FormatRegistry } from '../core/application/format-registry';
import type { MetadataProbe, ProcessRunner, ToolLocator } from '../core/application/ports';
import type { MediaMetadata, Preview } from '../shared/ipc';

const THUMB = 480;

/** Builds lightweight previews. Never renders untrusted HTML; text is shown as text. */
export class PreviewService {
  constructor(
    private readonly formats: FormatRegistry,
    private readonly probe: MetadataProbe,
    private readonly tools: ToolLocator,
    private readonly runner: ProcessRunner,
    private readonly mediaUrl: (path: string) => string,
  ) {}

  async preview(path: string, format: string | undefined): Promise<Preview> {
    const f = format ? this.formats.get(format) : undefined;
    if (!f) return { kind: 'none' };
    const metadata: MediaMetadata = await this.probe.probe(path, f.id).catch(() => ({}));

    if (f.category === 'image') {
      try {
        const buf = await sharp(path, { limitInputPixels: 268_402_689 }).rotate().resize(THUMB, THUMB, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
        return { kind: 'image', thumbnail: `data:image/webp;base64,${buf.toString('base64')}`, metadata };
      } catch {
        return { kind: 'image', metadata };
      }
    }
    if (f.category === 'audio') {
      return { kind: 'audio', mediaUrl: f.id === 'midi' ? undefined : this.mediaUrl(path), thumbnail: metadata.hasArtwork ? await this.coverArt(path) : undefined, metadata };
    }
    if (f.category === 'video') {
      // Chromium plays these containers natively; others (AVI, WMV, FLV, MPEG, TS) get a poster frame only.
      const playable = ['mp4', 'webm', 'mov', 'mkv', 'ogv'].includes(f.id);
      return { kind: 'video', thumbnail: await this.frame(path, metadata.durationSec), mediaUrl: playable ? this.mediaUrl(path) : undefined, metadata };
    }
    if (f.id === 'pdf') return { kind: 'pdf', metadata };
    if (f.id === 'docx') {
      try {
        const r = await mammoth.extractRawText({ path });
        return { kind: 'text', text: r.value.slice(0, 3000), metadata };
      } catch {
        return { kind: 'none', metadata };
      }
    }
    if (f.textBased) return { kind: 'text', text: await head(path, 3000), metadata };
    return { kind: 'none', metadata };
  }

  private async frame(path: string, duration: number | undefined): Promise<string | undefined> {
    const ffmpeg = await this.tools.find('ffmpeg');
    if (!ffmpeg) return undefined;
    const dir = await mkdtemp(join(tmpdir(), 'alchemizer-frame-'));
    try {
      const out = join(dir, 'frame.png');
      const at = Math.min((duration ?? 0) * 0.1, 10).toFixed(2);
      const r = await this.runner.run(ffmpeg, ['-v', 'error', '-y', '-ss', at, '-i', path, '-map', '0:V:0', '-frames:v', '1', '-vf', `scale=${THUMB}:-2`, out], { timeoutMs: 20_000 });
      if (r.code !== 0) return undefined;
      const thumb = await sharp(await readFile(out)).webp({ quality: 80 }).toBuffer();
      return `data:image/webp;base64,${thumb.toString('base64')}`;
    } catch {
      return undefined;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async coverArt(path: string): Promise<string | undefined> {
    const ffmpeg = await this.tools.find('ffmpeg');
    if (!ffmpeg) return undefined;
    const dir = await mkdtemp(join(tmpdir(), 'alchemizer-art-'));
    try {
      const out = join(dir, 'cover.png');
      const r = await this.runner.run(ffmpeg, ['-v', 'error', '-y', '-i', path, '-an', '-map', '0:v:0', '-frames:v', '1', out], { timeoutMs: 20_000 });
      if (r.code !== 0) return undefined;
      const thumb = await sharp(await readFile(out)).resize(THUMB, THUMB, { fit: 'inside' }).webp({ quality: 80 }).toBuffer();
      return `data:image/webp;base64,${thumb.toString('base64')}`;
    } catch {
      return undefined;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

async function head(path: string, chars: number): Promise<string> {
  const h = await open(path, 'r');
  try {
    const buf = Buffer.alloc(chars * 4);
    const { bytesRead } = await h.read(buf, 0, buf.length, 0);
    return new TextDecoder('utf-8').decode(buf.subarray(0, bytesRead)).slice(0, chars);
  } finally {
    await h.close();
  }
}
