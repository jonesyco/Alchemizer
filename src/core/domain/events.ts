import type { JobLogEntry, JobSnapshot } from './job';

/** Domain events. The UI subscribes to these over IPC; nothing polls. */
export type DomainEvent =
  | { type: 'job.added'; job: JobSnapshot }
  | { type: 'job.updated'; job: JobSnapshot }
  | { type: 'job.removed'; jobId: string }
  | { type: 'job.log'; jobId: string; entry: JobLogEntry }
  | { type: 'queue.state'; paused: boolean; concurrency: number; running: number; queued: number };

export type DomainEventType = DomainEvent['type'];
