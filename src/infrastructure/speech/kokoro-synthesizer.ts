import { fork } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SpeechModelStatus, SpeechSynthesizer, SynthesizeOptions } from '../../core/application/ports';
import { ConversionError } from '../../core/domain/errors';
import { KOKORO_MODEL_ID, KOKORO_SAMPLE_RATE, type FromWorker, type ToWorker } from './protocol';

/** A running worker process, however it was started (Electron utility process or Node child). */
export interface WorkerHandle {
  send(message: ToWorker): void;
  onMessage(cb: (message: FromWorker) => void): void;
  onExit(cb: (code: number | null) => void): void;
  kill(): void;
}

export type SpawnWorker = () => WorkerHandle;

interface Pending {
  resolve(samples: Float32Array): void;
  reject(err: Error): void;
  onDownload?: (f: number) => void;
}

/** fp32 is the larger download but runs faster than q8 on the CPUs we measured. */
const MODEL_FILES = { fp32: { file: 'model.onnx', bytes: 326_000_000 }, q8: { file: 'model_quantized.onnx', bytes: 92_400_000 } };

/**
 * Talks to the Kokoro worker process: starts it on first use, downloads the
 * model once into `cacheDir`, queues utterances, and stops the process after a
 * quiet spell so its memory goes back to the system.
 */
export class KokoroSynthesizer implements SpeechSynthesizer {
  readonly sampleRate = KOKORO_SAMPLE_RATE;
  private worker: WorkerHandle | null = null;
  private ready: Promise<void> | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private idleTimer: NodeJS.Timeout | null = null;
  private downloadListeners = new Set<(f: number) => void>();
  private downloadProgress: number | undefined;

  constructor(
    private readonly spawn: SpawnWorker,
    private readonly cacheDir: string,
    private readonly opts: { dtype?: 'fp32' | 'q8'; idleMs?: number; threads?: number } = {},
  ) {}

  private get dtype() {
    return this.opts.dtype ?? 'fp32';
  }

  async status(): Promise<SpeechModelStatus> {
    const m = MODEL_FILES[this.dtype];
    const root = join(this.cacheDir, ...KOKORO_MODEL_ID.split('/'));
    const files = [join(root, 'onnx', m.file), join(root, 'tokenizer.json'), join(root, 'config.json')];
    const present = await Promise.all(files.map((f) => stat(f).then((s) => s.size > 0, () => false)));
    return { installed: present.every(Boolean), downloadBytes: m.bytes, ...(this.downloadProgress !== undefined ? { downloadProgress: this.downloadProgress } : {}) };
  }

  async synthesize(text: string, o: SynthesizeOptions): Promise<Float32Array> {
    if (o.signal?.aborted) throw cancelled();
    this.clearIdle();
    const listener = o.onDownload;
    if (listener) this.downloadListeners.add(listener);
    try {
      await this.start(o.signal);
      const worker = this.worker!;
      const id = this.nextId++;
      return await new Promise<Float32Array>((resolve, reject) => {
        const onAbort = () => {
          // The worker finishes the utterance anyway; its result is dropped.
          this.pending.delete(id);
          reject(cancelled());
        };
        o.signal?.addEventListener('abort', onAbort, { once: true });
        this.pending.set(id, {
          resolve: (s) => {
            o.signal?.removeEventListener('abort', onAbort);
            resolve(s);
          },
          reject: (e) => {
            o.signal?.removeEventListener('abort', onAbort);
            reject(e);
          },
        });
        worker.send({ type: 'synth', id, text, voice: o.voice, speed: o.speed });
      });
    } finally {
      if (listener) this.downloadListeners.delete(listener);
      if (this.pending.size === 0) this.armIdle();
    }
  }

  async dispose(): Promise<void> {
    this.clearIdle();
    this.stop(new ConversionError('CANCELLED', 'The speech engine was shut down.'));
  }

  private start(signal?: AbortSignal): Promise<void> {
    if (this.ready) return withAbort(this.ready, signal);
    const worker = this.spawn();
    this.worker = worker;
    this.ready = new Promise<void>((resolve, reject) => {
      worker.onMessage((m) => {
        switch (m.type) {
          case 'download':
            this.downloadProgress = m.fraction;
            this.downloadListeners.forEach((l) => l(m.fraction));
            return;
          case 'ready':
            this.downloadProgress = undefined;
            return resolve();
          case 'audio': {
            const p = this.pending.get(m.id);
            this.pending.delete(m.id);
            // Structured clone may hand back a plain object for typed arrays on some IPC paths.
            p?.resolve(m.samples instanceof Float32Array ? m.samples : Float32Array.from(Object.values(m.samples as unknown as Record<string, number>)));
            return;
          }
          case 'error': {
            if (m.fatal) {
              const err = new ConversionError(
                'MISSING_TOOL',
                /fetch|network|ENOTFOUND|ECONN|getaddrinfo|Could not locate file/i.test(m.message)
                  ? 'The voice model could not be downloaded. It is needed once (about 330 MB); check your internet connection and try again.'
                  : 'The voice model could not be loaded.',
                m.message,
              );
              reject(err);
              this.stop(err);
              return;
            }
            const p = m.id !== undefined ? this.pending.get(m.id) : undefined;
            if (p) {
              this.pending.delete(m.id!);
              p.reject(new ConversionError('TOOL_FAILED', 'The voice model failed on part of the text.', m.message));
            }
            return;
          }
        }
      });
      worker.onExit((code) => {
        if (this.worker !== worker) return;
        const err = new ConversionError('TOOL_FAILED', 'The speech engine stopped unexpectedly.', `exit code ${code}`);
        reject(err);
        this.stop(err);
      });
      const threads = this.opts.threads ?? Math.max(2, Math.min(8, Math.round(availableParallelism() / 2)));
      worker.send({ type: 'init', cacheDir: this.cacheDir, modelId: KOKORO_MODEL_ID, dtype: this.dtype, threads });
    });
    // Avoid an unhandled rejection when nobody is waiting on start().
    this.ready.catch(() => undefined);
    return withAbort(this.ready, signal);
  }

  private stop(reason: Error): void {
    const w = this.worker;
    this.downloadProgress = undefined;
    this.worker = null;
    this.ready = null;
    for (const p of this.pending.values()) p.reject(reason);
    this.pending.clear();
    w?.kill();
  }

  private armIdle(): void {
    this.clearIdle();
    if (!this.worker) return;
    this.idleTimer = setTimeout(() => this.stop(new ConversionError('CANCELLED', 'Idle shutdown.')), this.opts.idleMs ?? 90_000);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}

const cancelled = () => new ConversionError('CANCELLED', 'The job was cancelled.');

function withAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(cancelled());
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** Spawner for plain Node (tests, CLI): a child process with structured-clone IPC. */
export function nodeWorkerSpawner(script: string, opts: { args?: string[]; execArgv?: string[]; onSpawn?: () => void } = {}): SpawnWorker {
  const { args = [], execArgv = [] } = opts;
  return () => {
    opts.onSpawn?.();
    const child = fork(script, args, { serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv });
    child.stderr?.resume();
    return {
      send: (m) => void child.send(m),
      onMessage: (cb) => void child.on('message', (m) => cb(m as FromWorker)),
      onExit: (cb) => void child.on('exit', (code) => cb(code)),
      kill: () => void child.kill(),
    };
  };
}
