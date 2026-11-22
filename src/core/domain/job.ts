import type { ErrorCode } from './errors';
import type { LogLevel } from './plugin';

export type JobStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

export type JobKind = 'convert' | 'pdf-merge' | 'pdf-split' | 'pdf-compress' | 'ocr' | 'extract-images';

export interface JobLogEntry {
  readonly at: number;
  readonly level: LogLevel;
  readonly message: string;
}

export interface JobError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly detail?: string;
  readonly retryable: boolean;
}

/** Serialisable view of a job; this is what crosses IPC and goes into history. */
export interface JobSnapshot {
  readonly id: string;
  readonly kind: JobKind;
  readonly title: string;
  readonly status: JobStatus;
  readonly progress: number;
  readonly stage?: string;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly warnings: readonly string[];
  readonly error?: JobError;
  readonly createdAt: number;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly bytesWritten?: number;
  readonly route?: readonly string[];
  /** Serialised command so interrupted jobs can be re-queued after a restart. */
  readonly spec?: unknown;
}

export const TERMINAL_STATUSES: readonly JobStatus[] = ['completed', 'failed', 'cancelled'];

const TRANSITIONS: Readonly<Record<JobStatus, readonly JobStatus[]>> = {
  queued: ['running', 'paused', 'cancelled'],
  // running → queued happens when a running job is paused and later resumed from scratch.
  running: ['completed', 'failed', 'cancelled', 'paused', 'queued'],
  paused: ['queued', 'cancelled'],
  completed: ['queued'],
  failed: ['queued'],
  cancelled: ['queued'],
};

export function canTransition(from: JobStatus, to: JobStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(from: JobStatus, to: JobStatus) {
    super(`Job cannot move from ${from} to ${to}`);
  }
}
