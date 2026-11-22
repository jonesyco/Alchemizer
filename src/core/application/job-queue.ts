import { randomUUID } from 'node:crypto';
import { ConversionError, toConversionError } from '../domain/errors';
import { canTransition, InvalidTransitionError, type JobKind, type JobLogEntry, type JobSnapshot, type JobStatus } from '../domain/job';
import type { LogLevel } from '../domain/plugin';
import type { EventBus } from './ports';

export interface JobExecutionContext {
  readonly signal: AbortSignal;
  progress(fraction: number, stage?: string): void;
  log(level: LogLevel, message: string): void;
}

export interface JobOutcome {
  outputs: readonly string[];
  warnings: readonly string[];
  bytesWritten?: number;
  route?: readonly string[];
}

/**
 * Command pattern: a job is a self-contained, re-runnable unit of work.
 * Re-runnable matters: pause/resume and retry simply execute it again.
 */
export interface JobCommand {
  readonly kind: JobKind;
  readonly title: string;
  readonly inputs: readonly string[];
  /** Plain-data description so the job can be re-created after a restart. */
  readonly spec: unknown;
  execute(ctx: JobExecutionContext): Promise<JobOutcome>;
}

interface JobRecord {
  snapshot: JobSnapshot;
  command: JobCommand;
  controller?: AbortController;
  /** Why the running job was aborted, so we know which status to land in. */
  abortReason?: 'pause' | 'cancel';
  logs: JobLogEntry[];
}

const MAX_LOG_ENTRIES = 500;
const PROGRESS_EVENT_INTERVAL_MS = 100;

/**
 * Runs commands with bounded concurrency and publishes every state change as
 * an event. FFmpeg, sharp/libvips, LibreOffice etc. run outside the JS thread,
 * so N concurrent jobs means N cores busy without blocking the UI.
 *
 * Pausing a *running* job aborts it and puts it back in the paused state; resume
 * re-runs it from the start. External encoders cannot be safely frozen and
 * thawed on every platform, and partial outputs only ever live in the job's
 * temp dir, so restarting is the honest, portable behaviour.
 */
export class JobQueue {
  private readonly jobs = new Map<string, JobRecord>();
  private readonly order: string[] = [];
  private running = 0;
  private paused = false;
  private lastProgressEmit = new Map<string, number>();

  constructor(private readonly bus: EventBus, private concurrency = 2) {}

  enqueue(command: JobCommand): JobSnapshot {
    const snapshot: JobSnapshot = {
      id: randomUUID(),
      kind: command.kind,
      title: command.title,
      status: 'queued',
      progress: 0,
      inputs: command.inputs,
      outputs: [],
      warnings: [],
      createdAt: Date.now(),
      spec: command.spec,
    };
    this.jobs.set(snapshot.id, { snapshot, command, logs: [] });
    this.order.push(snapshot.id);
    this.bus.publish({ type: 'job.added', job: snapshot });
    this.emitQueueState();
    this.pump();
    return snapshot;
  }

  get(id: string): JobSnapshot | undefined {
    return this.jobs.get(id)?.snapshot;
  }

  logs(id: string): JobLogEntry[] {
    return [...(this.jobs.get(id)?.logs ?? [])];
  }

  list(): JobSnapshot[] {
    return this.order.map((id) => this.jobs.get(id)!.snapshot);
  }

  pause(id: string): void {
    const rec = this.require(id);
    if (rec.snapshot.status === 'queued') this.transition(rec, 'paused', { stage: 'paused' });
    else if (rec.snapshot.status === 'running') {
      rec.abortReason = 'pause';
      rec.controller?.abort();
    }
  }

  resume(id: string): void {
    const rec = this.require(id);
    if (rec.snapshot.status !== 'paused') return;
    this.transition(rec, 'queued', { progress: 0, stage: undefined });
    this.pump();
  }

  cancel(id: string): void {
    const rec = this.require(id);
    const s = rec.snapshot.status;
    if (s === 'running') {
      rec.abortReason = 'cancel';
      rec.controller?.abort();
    } else if (s === 'queued' || s === 'paused') {
      this.transition(rec, 'cancelled', { finishedAt: Date.now(), stage: 'cancelled' });
    }
  }

  retry(id: string): void {
    const rec = this.require(id);
    if (!['failed', 'cancelled', 'completed'].includes(rec.snapshot.status)) return;
    rec.logs = [];
    this.transition(rec, 'queued', { progress: 0, stage: undefined, error: undefined, outputs: [], warnings: [], startedAt: undefined, finishedAt: undefined });
    this.pump();
  }

  /** Removes a finished job from the live list (history keeps it). */
  remove(id: string): void {
    const rec = this.jobs.get(id);
    if (!rec) return;
    if (rec.snapshot.status === 'running') throw new Error('Cancel the job before removing it');
    this.jobs.delete(id);
    this.order.splice(this.order.indexOf(id), 1);
    this.bus.publish({ type: 'job.removed', jobId: id });
    this.emitQueueState();
  }

  clearFinished(): void {
    for (const job of this.list()) if (['completed', 'failed', 'cancelled'].includes(job.status)) this.remove(job.id);
  }

  pauseAll(): void {
    this.paused = true;
    this.emitQueueState();
  }

  resumeAll(): void {
    this.paused = false;
    this.emitQueueState();
    this.pump();
  }

  setConcurrency(n: number): void {
    this.concurrency = Math.max(1, Math.min(32, Math.floor(n)));
    this.emitQueueState();
    this.pump();
  }

  /** Resolves when no jobs are queued or running (tests, graceful shutdown). */
  async idle(): Promise<void> {
    while (this.running > 0 || (!this.paused && this.list().some((j) => j.status === 'queued'))) {
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** Abort everything; used on app quit. Running jobs end as cancelled. */
  shutdown(): void {
    this.paused = true;
    for (const rec of this.jobs.values()) if (rec.snapshot.status === 'running') this.cancel(rec.snapshot.id);
  }

  private pump(): void {
    if (this.paused) return;
    while (this.running < this.concurrency) {
      const next = this.order.map((id) => this.jobs.get(id)!).find((r) => r.snapshot.status === 'queued');
      if (!next) break;
      void this.run(next);
    }
  }

  private async run(rec: JobRecord): Promise<void> {
    this.running++;
    rec.controller = new AbortController();
    rec.abortReason = undefined;
    this.transition(rec, 'running', { startedAt: Date.now(), progress: 0, stage: 'starting' });

    const ctx: JobExecutionContext = {
      signal: rec.controller.signal,
      progress: (fraction, stage) => this.updateProgress(rec, fraction, stage),
      log: (level, message) => this.appendLog(rec, level, message),
    };

    try {
      const outcome = await rec.command.execute(ctx);
      if (rec.controller.signal.aborted) throw new ConversionError('CANCELLED', 'The job was cancelled.');
      this.transition(rec, 'completed', {
        progress: 1,
        stage: 'done',
        outputs: outcome.outputs,
        warnings: outcome.warnings,
        bytesWritten: outcome.bytesWritten,
        route: outcome.route,
        finishedAt: Date.now(),
      });
    } catch (err) {
      const e = toConversionError(err);
      if (rec.abortReason === 'pause') {
        this.appendLog(rec, 'info', 'Paused; the job will restart from the beginning when resumed.');
        this.transition(rec, 'paused', { stage: 'paused', progress: 0 });
      } else if (rec.abortReason === 'cancel' || e.code === 'CANCELLED') {
        this.appendLog(rec, 'warn', 'Cancelled.');
        this.transition(rec, 'cancelled', { stage: 'cancelled', finishedAt: Date.now() });
      } else {
        this.appendLog(rec, 'error', e.detail ? `${e.message} — ${e.detail}` : e.message);
        this.transition(rec, 'failed', {
          stage: 'failed',
          finishedAt: Date.now(),
          error: { code: e.code, message: e.message, detail: e.detail, retryable: e.retryable },
        });
      }
    } finally {
      rec.controller = undefined;
      this.running--;
      this.lastProgressEmit.delete(rec.snapshot.id);
      this.emitQueueState();
      this.pump();
    }
  }

  private updateProgress(rec: JobRecord, fraction: number, stage?: string): void {
    if (rec.snapshot.status !== 'running') return;
    const progress = Math.max(rec.snapshot.progress, Math.min(1, Math.max(0, fraction)));
    rec.snapshot = { ...rec.snapshot, progress, stage: stage ?? rec.snapshot.stage };
    // Throttle: encoders report many times per second; the UI needs ~10 Hz.
    const now = Date.now();
    const last = this.lastProgressEmit.get(rec.snapshot.id) ?? 0;
    if (now - last >= PROGRESS_EVENT_INTERVAL_MS || progress >= 1) {
      this.lastProgressEmit.set(rec.snapshot.id, now);
      this.bus.publish({ type: 'job.updated', job: rec.snapshot });
    }
  }

  private appendLog(rec: JobRecord, level: LogLevel, message: string): void {
    const entry: JobLogEntry = { at: Date.now(), level, message };
    rec.logs.push(entry);
    if (rec.logs.length > MAX_LOG_ENTRIES) rec.logs.splice(0, rec.logs.length - MAX_LOG_ENTRIES);
    this.bus.publish({ type: 'job.log', jobId: rec.snapshot.id, entry });
  }

  private transition(rec: JobRecord, to: JobStatus, patch: Partial<JobSnapshot>): void {
    if (!canTransition(rec.snapshot.status, to)) throw new InvalidTransitionError(rec.snapshot.status, to);
    rec.snapshot = { ...rec.snapshot, ...patch, status: to };
    this.bus.publish({ type: 'job.updated', job: rec.snapshot });
    this.emitQueueState();
  }

  private require(id: string): JobRecord {
    const rec = this.jobs.get(id);
    if (!rec) throw new Error(`Unknown job ${id}`);
    return rec;
  }

  private emitQueueState(): void {
    const all = [...this.jobs.values()];
    this.bus.publish({
      type: 'queue.state',
      paused: this.paused,
      concurrency: this.concurrency,
      running: this.running,
      queued: all.filter((r) => r.snapshot.status === 'queued').length,
    });
  }
}
