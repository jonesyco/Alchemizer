import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { JobSnapshot } from '../../core/domain/job';
import type { AppSettings, Favorite, HistoryRepository } from '../../core/application/ports';

interface StoreShape {
  version: 1;
  jobs: JobSnapshot[];
  favorites: Favorite[];
  settings: Partial<AppSettings>;
}

const MAX_JOBS = 1000;

/**
 * JSON-file persistence behind the HistoryRepository port. Writes are
 * debounced and atomic (write temp + rename). The production roadmap swaps
 * this for SQLite (schema in docs/architecture.md) without touching callers.
 */
export class JsonHistoryRepository implements HistoryRepository {
  private data: StoreShape | null = null;
  private writeTimer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string, private readonly defaults: AppSettings) {}

  private async load(): Promise<StoreShape> {
    if (this.data) return this.data;
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as StoreShape;
      this.data = { version: 1, jobs: parsed.jobs ?? [], favorites: parsed.favorites ?? [], settings: parsed.settings ?? {} };
    } catch {
      this.data = { version: 1, jobs: [], favorites: [], settings: {} };
    }
    return this.data;
  }

  private scheduleWrite(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => void this.flush(), 300);
  }

  async flush(): Promise<void> {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = null;
    const snapshot = JSON.stringify(this.data, null, 1);
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, snapshot, { mode: 0o600 });
      await rename(tmp, this.file);
    });
    return this.writing.catch(() => undefined);
  }

  async upsertJob(job: JobSnapshot): Promise<void> {
    const d = await this.load();
    const i = d.jobs.findIndex((j) => j.id === job.id);
    if (i >= 0) d.jobs[i] = job;
    else d.jobs.unshift(job);
    if (d.jobs.length > MAX_JOBS) d.jobs.length = MAX_JOBS;
    this.scheduleWrite();
  }

  async listRecent(limit: number): Promise<JobSnapshot[]> {
    return (await this.load()).jobs.slice(0, limit);
  }

  async clearHistory(): Promise<void> {
    (await this.load()).jobs = [];
    this.scheduleWrite();
  }

  async recoverInterrupted(): Promise<JobSnapshot[]> {
    const d = await this.load();
    const interrupted: JobSnapshot[] = [];
    d.jobs = d.jobs.map((j) => {
      if (j.status !== 'running' && j.status !== 'queued' && j.status !== 'paused') return j;
      const fixed: JobSnapshot = {
        ...j,
        status: 'failed',
        stage: 'interrupted',
        error: { code: 'INTERRUPTED', message: 'The app closed before this job finished.', retryable: true },
        finishedAt: j.finishedAt ?? Date.now(),
      };
      interrupted.push(fixed);
      return fixed;
    });
    if (interrupted.length) this.scheduleWrite();
    return interrupted;
  }

  async listFavorites(): Promise<Favorite[]> {
    return [...(await this.load()).favorites];
  }

  async saveFavorite(fav: Favorite): Promise<void> {
    const d = await this.load();
    d.favorites = [fav, ...d.favorites.filter((f) => f.id !== fav.id)].slice(0, 100);
    this.scheduleWrite();
  }

  async removeFavorite(id: string): Promise<void> {
    const d = await this.load();
    d.favorites = d.favorites.filter((f) => f.id !== id);
    this.scheduleWrite();
  }

  async getSettings(): Promise<AppSettings> {
    return { ...this.defaults, ...(await this.load()).settings };
  }

  async saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    const d = await this.load();
    d.settings = { ...d.settings, ...patch };
    this.scheduleWrite();
    return { ...this.defaults, ...d.settings };
  }
}
