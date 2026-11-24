import { availableParallelism } from 'node:os';
import type { SpeechModelStatus, SpeechSynthesizer, SynthesizeOptions } from '../../core/application/ports';

/** How the speech engine is laid out: worker processes × CPU threads each. */
export interface SpeechLayout {
  workers: number;
  threads: number;
}

/**
 * Default: one process using half the logical cores. Faster reading: 2–3
 * processes with 4 threads each, about 1.1 GB of memory per process.
 *
 * Measured on a Core Ultra 5 125U (14 threads), 16 passages, × real time:
 * 1×7 2.19 (default) · 1×12 1.96 · 2×3 2.24 · 2×4 2.59 · 2×6 2.62 ·
 * 3×2 2.54 · 3×4 2.75 · 4×3 2.88. More threads in one process makes it slower;
 * 3×4 gives +25% for 2.2 GB extra, and 4×3 adds only 6% more for another 1.1 GB.
 */
export function speechLayout(faster: boolean, cores = availableParallelism()): SpeechLayout {
  const workers = Math.min(3, Math.floor(cores / 4));
  if (!faster || workers < 2) return { workers: 1, threads: Math.max(2, Math.min(8, Math.round(cores / 2))) };
  return { workers, threads: 4 };
}

/**
 * Spreads passages over several engine processes. Each process runs the model
 * with fewer threads, which uses a many-core CPU better than one process with
 * many threads. Changing the layout takes effect for the next passages; engines
 * from the old layout finish what they hold and then shut down when idle.
 */
export class SpeechPool implements SpeechSynthesizer {
  private engines: SpeechSynthesizer[] = [];
  private readonly all = new Set<SpeechSynthesizer>();
  private readonly busy = new Map<SpeechSynthesizer, number>();
  private installed = false;

  constructor(
    private readonly create: (threads: number) => SpeechSynthesizer,
    private layout: SpeechLayout,
  ) {}

  get sampleRate(): number {
    return this.first().sampleRate;
  }

  get parallelism(): number {
    return this.layout.workers;
  }

  setLayout(layout: SpeechLayout): void {
    if (layout.workers === this.layout.workers && layout.threads === this.layout.threads) return;
    this.layout = layout;
    this.engines = [];
  }

  status(): Promise<SpeechModelStatus> {
    return this.first().status();
  }

  async synthesize(text: string, opts: SynthesizeOptions): Promise<Float32Array> {
    // Until the model is on disk, only one engine runs, so it is downloaded once.
    if (!this.installed) this.installed = (await this.first().status()).installed;
    const engine = this.installed ? this.leastBusy() : this.first();
    this.busy.set(engine, (this.busy.get(engine) ?? 0) + 1);
    try {
      return await engine.synthesize(text, opts);
    } finally {
      this.busy.set(engine, this.busy.get(engine)! - 1);
    }
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.all].map((e) => e.dispose()));
    this.all.clear();
    this.engines = [];
  }

  private first(): SpeechSynthesizer {
    return this.engine(0);
  }

  private engine(i: number): SpeechSynthesizer {
    let e = this.engines[i];
    if (!e) {
      e = this.create(this.layout.threads);
      this.engines[i] = e;
      this.all.add(e);
    }
    return e;
  }

  private leastBusy(): SpeechSynthesizer {
    let best = this.engine(0);
    for (let i = 1; i < this.layout.workers; i++) {
      const e = this.engine(i);
      if ((this.busy.get(e) ?? 0) < (this.busy.get(best) ?? 0)) best = e;
    }
    return best;
  }
}
