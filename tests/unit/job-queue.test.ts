import { describe, expect, it } from 'vitest';
import { InMemoryEventBus } from '@core/application/event-bus';
import { JobQueue, type JobCommand, type JobExecutionContext } from '@core/application/job-queue';
import { ConversionError } from '@core/domain/errors';
import type { DomainEvent } from '@core/domain/events';

function cmd(opts: { ms?: number; fail?: Error } = {}): JobCommand & { runs: number } {
  const c = {
    kind: 'convert' as const,
    title: 'test',
    inputs: ['a'],
    spec: {},
    runs: 0,
    async execute(ctx: JobExecutionContext) {
      c.runs++;
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, opts.ms ?? 10);
        ctx.signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new ConversionError('CANCELLED', 'cancelled'));
        });
      });
      if (opts.fail) throw opts.fail;
      ctx.progress(1);
      return { outputs: ['out'], warnings: [] };
    },
  };
  return c;
}

const until = async (pred: () => boolean) => {
  for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe('JobQueue', () => {
  it('runs jobs to completion and emits events', async () => {
    const bus = new InMemoryEventBus();
    const events: DomainEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const q = new JobQueue(bus, 2);
    const job = q.enqueue(cmd());
    await q.idle();
    expect(q.get(job.id)!.status).toBe('completed');
    expect(q.get(job.id)!.outputs).toEqual(['out']);
    expect(events.some((e) => e.type === 'job.added')).toBe(true);
  });

  it('never exceeds the concurrency limit', async () => {
    const bus = new InMemoryEventBus();
    let maxRunning = 0;
    bus.subscribe((e) => {
      if (e.type === 'queue.state') maxRunning = Math.max(maxRunning, e.running);
    });
    const q = new JobQueue(bus, 2);
    for (let i = 0; i < 6; i++) q.enqueue(cmd({ ms: 20 }));
    await q.idle();
    expect(maxRunning).toBe(2);
    expect(q.list().every((j) => j.status === 'completed')).toBe(true);
  });

  it('cancels a running job', async () => {
    const q = new JobQueue(new InMemoryEventBus(), 1);
    const job = q.enqueue(cmd({ ms: 1000 }));
    await until(() => q.get(job.id)!.status === 'running');
    q.cancel(job.id);
    await q.idle();
    expect(q.get(job.id)!.status).toBe('cancelled');
  });

  it('pauses a running job and re-runs it on resume', async () => {
    const q = new JobQueue(new InMemoryEventBus(), 1);
    const c = cmd({ ms: 100 });
    const job = q.enqueue(c);
    await until(() => q.get(job.id)!.status === 'running');
    q.pause(job.id);
    await until(() => q.get(job.id)!.status === 'paused');
    q.resume(job.id);
    await q.idle();
    expect(q.get(job.id)!.status).toBe('completed');
    expect(c.runs).toBe(2);
  });

  it('holds queued work while the whole queue is paused', async () => {
    const q = new JobQueue(new InMemoryEventBus(), 1);
    q.pauseAll();
    const job = q.enqueue(cmd());
    await new Promise((r) => setTimeout(r, 30));
    expect(q.get(job.id)!.status).toBe('queued');
    q.resumeAll();
    await q.idle();
    expect(q.get(job.id)!.status).toBe('completed');
  });

  it('records a structured error and supports retry', async () => {
    const q = new JobQueue(new InMemoryEventBus(), 1);
    const job = q.enqueue(cmd({ fail: new ConversionError('TOOL_FAILED', 'boom') }));
    await q.idle();
    const failed = q.get(job.id)!;
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatchObject({ code: 'TOOL_FAILED', retryable: true });
    expect(q.logs(job.id).some((l) => l.level === 'error')).toBe(true);
    q.retry(job.id);
    expect(q.get(job.id)!.status).not.toBe('failed');
  });
});
