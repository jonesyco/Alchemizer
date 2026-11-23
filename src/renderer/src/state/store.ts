import { useSyncExternalStore } from 'react';
import type { AppSettings, Capabilities, ConversionOptions, DomainEvent, Favorite, InspectedFile, JobLogEntry, JobSnapshot, QueueState } from '@shared/ipc';

export type View = 'convert' | 'pdf' | 'jobs' | 'history' | 'formats' | 'settings';

export interface FileEntry extends InspectedFile {
  /** Per-file target; falls back to the batch target. */
  target?: string;
  estimate?: number | null;
}

export interface Toast {
  id: number;
  kind: 'info' | 'error';
  text: string;
}

export interface State {
  view: View;
  caps: Capabilities | null;
  settings: AppSettings | null;
  files: FileEntry[];
  selected: string | null;
  batchTarget: string | null;
  options: ConversionOptions;
  jobs: JobSnapshot[];
  queue: QueueState;
  logs: Record<string, JobLogEntry[]>;
  favorites: Favorite[];
  history: JobSnapshot[];
  toasts: Toast[];
  busy: boolean;
}

const initial: State = {
  view: 'convert',
  caps: null,
  settings: null,
  files: [],
  selected: null,
  batchTarget: null,
  options: { audio: { preserveMetadata: true, preserveArtwork: true, normalize: 'none' }, image: { quality: 82, fit: 'contain', preserveMetadata: true }, video: { codec: 'auto', hardware: true, remux: true }, document: { ocr: true, pageSize: 'A4' }, speech: { voice: 'af_heart', speed: 1 } },
  jobs: [],
  queue: { paused: false, concurrency: 2, running: 0, queued: 0 },
  logs: {},
  favorites: [],
  history: [],
  toasts: [],
  busy: false,
};

/** Tiny observable store: one state object, immutable updates, React subscribes. */
class Store {
  private state = initial;
  private readonly listeners = new Set<() => void>();
  private toastId = 0;

  get = () => this.state;

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  set(patch: Partial<State> | ((s: State) => Partial<State>)): void {
    const p = typeof patch === 'function' ? patch(this.state) : patch;
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l());
  }

  toast(text: string, kind: Toast['kind'] = 'info'): void {
    const id = ++this.toastId;
    this.set((s) => ({ toasts: [...s.toasts, { id, kind, text }].slice(-4) }));
    setTimeout(() => this.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 7000 : 3500);
  }

  apply(e: DomainEvent): void {
    switch (e.type) {
      case 'job.added':
        return this.set((s) => ({ jobs: [...s.jobs, e.job] }));
      case 'job.updated':
        return this.set((s) => {
          const wasDone = s.jobs.find((j) => j.id === e.job.id)?.status;
          const jobs = s.jobs.map((j) => (j.id === e.job.id ? e.job : j));
          // Finished jobs become history entries without a refetch.
          const finished = ['completed', 'failed', 'cancelled'].includes(e.job.status) && wasDone !== e.job.status;
          return finished ? { jobs, history: [e.job, ...s.history.filter((h) => h.id !== e.job.id)] } : { jobs };
        });
      case 'job.removed':
        return this.set((s) => ({ jobs: s.jobs.filter((j) => j.id !== e.jobId) }));
      case 'job.log':
        return this.set((s) => (s.logs[e.jobId] ? { logs: { ...s.logs, [e.jobId]: [...s.logs[e.jobId]!, e.entry].slice(-500) } } : {}));
      case 'queue.state':
        return this.set({ queue: { paused: e.paused, concurrency: e.concurrency, running: e.running, queued: e.queued } });
    }
  }
}

export const store = new Store();

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}

export const api = window.alchemizer;

/** Errors from main carry {code, message}; show the message, keep the code for logs. */
export function errorText(err: unknown): string {
  const e = err as { message?: string; code?: string };
  return e?.message ?? String(err);
}

export async function addPaths(paths: string[]): Promise<void> {
  const known = new Set(store.get().files.map((f) => f.path));
  const fresh = paths.filter((p) => !known.has(p));
  if (fresh.length === 0) return;
  store.set({ busy: true });
  try {
    const inspected = await api.inspect(fresh);
    const unsupported = inspected.filter((f) => f.error || f.availableOutputs.length === 0);
    store.set((s) => ({ files: [...s.files, ...inspected], selected: s.selected ?? inspected.find((f) => !f.error)?.path ?? null }));
    if (unsupported.length) store.toast(`${unsupported.length} file(s) can't be converted: ${unsupported.slice(0, 3).map((f) => f.name).join(', ')}${unsupported.length > 3 ? '…' : ''}`, 'error');
  } catch (err) {
    store.toast(errorText(err), 'error');
  } finally {
    store.set({ busy: false });
  }
}
