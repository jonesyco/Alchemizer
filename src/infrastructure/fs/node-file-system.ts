import { constants } from 'node:fs';
import { copyFile, link, mkdir, mkdtemp, open, readdir, rename, rm, stat, statfs, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { CollisionPolicy } from '../../core/domain/conversion';
import { ConversionError, toConversionError } from '../../core/domain/errors';
import type { FileStat, FileSystemPort } from '../../core/application/ports';
import { assertInside, sanitizeExtension, sanitizeFileName } from './path-safety';

export class NodeFileSystem implements FileSystemPort {
  /** @param tempRoot app-private temp root, e.g. <userData>/tmp. Created 0700. */
  constructor(private readonly tempRoot: string) {}

  async stat(path: string): Promise<FileStat | null> {
    try {
      const s = await stat(path);
      return { size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory() };
    } catch {
      return null;
    }
  }

  async ensureDir(path: string): Promise<void> {
    await mkdir(path, { recursive: true });
  }

  async createTempDir(prefix: string): Promise<string> {
    await mkdir(this.tempRoot, { recursive: true, mode: 0o700 });
    return mkdtemp(join(this.tempRoot, sanitizeFileName(prefix, 'job-')));
  }

  async removeDir(path: string): Promise<void> {
    // Only ever delete inside our own temp root.
    assertInside(this.tempRoot, path);
    await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }

  /** Clears stale job dirs left by a crash. Called once at startup. */
  async purgeTempRoot(): Promise<void> {
    await rm(this.tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }

  async move(src: string, dest: string, overwrite: boolean): Promise<void> {
    try {
      if (overwrite) {
        try {
          await rename(src, dest);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
          await copyFile(src, dest);
          await unlink(src);
        }
        return;
      }
      // No-clobber move: link() fails atomically with EEXIST if dest exists.
      try {
        await link(src, dest);
        await unlink(src);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') throw err;
        // Cross-device or filesystem without hard links (FAT, some network shares).
        await copyFile(src, dest, constants.COPYFILE_EXCL);
        await unlink(src);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new ConversionError('OUTPUT_EXISTS', `Output already exists: ${dest}`);
      throw toConversionError(err);
    }
  }

  async freeSpace(dir: string): Promise<number | null> {
    try {
      const s = await statfs(dir);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      return null;
    }
  }

  async canWrite(dir: string): Promise<boolean> {
    // access(W_OK) lies on Windows for directories; actually try it.
    const probe = join(dir, `.alchemizer-write-${randomBytes(6).toString('hex')}`);
    try {
      const h = await open(probe, 'wx');
      await h.close();
      await unlink(probe);
      return true;
    } catch {
      return false;
    }
  }

  async resolveOutputPath(dir: string, baseName: string, ext: string, policy: CollisionPolicy): Promise<string | null> {
    const safeBase = sanitizeFileName(baseName);
    const safeExt = sanitizeExtension(ext);
    const root = resolve(dir);
    const first = assertInside(root, join(root, `${safeBase}.${safeExt}`));
    if (policy === 'overwrite' || !(await this.stat(first))) return first;
    if (policy === 'skip') return null;
    for (let i = 1; i < 10_000; i++) {
      const candidate = assertInside(root, join(root, `${safeBase} (${i}).${safeExt}`));
      if (!(await this.stat(candidate))) return candidate;
    }
    throw new ConversionError('OUTPUT_EXISTS', 'Could not find a free output file name.');
  }

  async listFilesRecursive(dir: string, maxFiles: number): Promise<string[]> {
    const out: string[] = [];
    const walk = async (d: string, depth: number): Promise<void> => {
      if (depth > 32 || out.length >= maxFiles) return;
      let entries;
      try {
        entries = await readdir(d, { withFileTypes: true });
      } catch {
        return; // unreadable folder: skip rather than abort the whole import
      }
      for (const e of entries) {
        if (out.length >= maxFiles) return;
        if (e.name.startsWith('.') || e.isSymbolicLink()) continue; // no loops, no hidden files
        const p = join(d, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else if (e.isFile()) out.push(p);
      }
    };
    await walk(dir, 0);
    return out;
  }
}
