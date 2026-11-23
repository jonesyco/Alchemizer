import { access, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import type { ToolLocator, ToolName } from '../../core/application/ports';

const isWin = process.platform === 'win32';
const pf = process.env['ProgramFiles'] ?? 'C:\\Program Files';
const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
const localAppData = process.env['LOCALAPPDATA'] ?? '';

/** Names to look for on PATH, then well-known install locations per platform. */
const TOOLS: Record<ToolName, { names: string[]; paths: string[]; globs?: { dir: string; prefix: string; sub: string }[] }> = {
  ffmpeg: { names: ['ffmpeg'], paths: ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'] },
  ffprobe: { names: ['ffprobe'], paths: ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe'] },
  magick: {
    names: ['magick'],
    paths: ['/opt/homebrew/bin/magick', '/usr/local/bin/magick'],
    globs: [{ dir: pf, prefix: 'ImageMagick', sub: 'magick.exe' }],
  },
  soffice: {
    names: ['soffice', 'libreoffice'],
    paths: [join(pf, 'LibreOffice', 'program', 'soffice.exe'), join(pf86, 'LibreOffice', 'program', 'soffice.exe'), '/Applications/LibreOffice.app/Contents/MacOS/soffice'],
  },
  pandoc: { names: ['pandoc'], paths: [join(localAppData, 'Pandoc', 'pandoc.exe'), join(pf, 'Pandoc', 'pandoc.exe'), '/opt/homebrew/bin/pandoc'] },
  gs: {
    names: isWin ? ['gswin64c', 'gswin32c', 'gs'] : ['gs'],
    paths: ['/opt/homebrew/bin/gs', '/usr/local/bin/gs'],
    globs: [{ dir: join(pf, 'gs'), prefix: 'gs', sub: join('bin', 'gswin64c.exe') }],
  },
  fluidsynth: { names: ['fluidsynth'], paths: ['/opt/homebrew/bin/fluidsynth'] },
  tesseract: { names: ['tesseract'], paths: [join(pf, 'Tesseract-OCR', 'tesseract.exe'), '/opt/homebrew/bin/tesseract'] },
};

/**
 * Finds external tools. Order: explicit override (ALCHEMIZER_TOOL_<NAME> env var or
 * a bundled binary dir) → PATH → well-known install locations.
 * Results are cached for the session.
 */
export class SystemToolLocator implements ToolLocator {
  private readonly cache = new Map<string, Promise<string | null>>();

  constructor(private readonly bundledBinDir?: string) {}

  find(tool: ToolName): Promise<string | null> {
    const key = `tool:${tool}`;
    let hit = this.cache.get(key);
    if (!hit) {
      hit = this.locate(tool);
      this.cache.set(key, hit);
    }
    return hit;
  }

  findExecutable(command: string, candidates: readonly string[] = []): Promise<string | null> {
    const key = `cmd:${command}:${candidates.join('|')}`;
    let hit = this.cache.get(key);
    if (!hit) {
      hit = (async () => (await searchPath([command])) ?? (await firstExisting(candidates)))();
      this.cache.set(key, hit);
    }
    return hit;
  }

  private async locate(tool: ToolName): Promise<string | null> {
    const override = process.env[`ALCHEMIZER_TOOL_${tool.toUpperCase()}`];
    if (override && (await isExecutable(override))) return override;
    const spec = TOOLS[tool];
    if (this.bundledBinDir) {
      const bundled = await firstExisting(spec.names.map((n) => join(this.bundledBinDir!, isWin ? `${n}.exe` : n)));
      if (bundled) return bundled;
    }
    const onPath = await searchPath(spec.names);
    if (onPath) return onPath;
    const known = await firstExisting(spec.paths);
    if (known) return known;
    for (const g of spec.globs ?? []) {
      try {
        const dirs = (await readdir(g.dir)).filter((d) => d.startsWith(g.prefix)).sort().reverse();
        const found = await firstExisting(dirs.map((d) => join(g.dir, d, g.sub)));
        if (found) return found;
      } catch {
        /* dir missing */
      }
    }
    return null;
  }
}

async function searchPath(names: readonly string[]): Promise<string | null> {
  const dirs = (process.env['PATH'] ?? process.env['Path'] ?? '').split(delimiter).filter(Boolean);
  const exts = isWin ? (process.env['PATHEXT'] ?? '.EXE;.CMD;.BAT').split(';').map((e) => e.toLowerCase()) : [''];
  for (const name of names) {
    if (isAbsolute(name)) {
      if (await isExecutable(name)) return name;
      continue;
    }
    for (const dir of dirs) {
      // Only real executables: .cmd/.bat shims would need a shell, which we never use.
      for (const ext of isWin ? exts.filter((e) => e === '.exe' || e === '.com') : exts) {
        const candidate = join(dir, name + ext);
        if (await isExecutable(candidate)) return candidate;
      }
    }
  }
  return null;
}

async function firstExisting(paths: readonly string[]): Promise<string | null> {
  for (const p of paths) if (p && (await isExecutable(p))) return p;
  return null;
}

async function isExecutable(p: string): Promise<boolean> {
  try {
    await access(p, isWin ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
