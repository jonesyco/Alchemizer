/**
 * Speech worker: runs the Kokoro voice model in its own process.
 *
 * Running inference in the app's main process stalls its event loop for
 * seconds at a time, and onnxruntime-node cannot run in worker threads. A
 * separate process also lets the OS reclaim the model's memory (about
 * 600 MB) when nobody is listening.
 *
 * Works as an Electron utility process (process.parentPort) and as a plain
 * Node child process (process.send), so tests can run it without Electron.
 * It imports nothing from the app: it must stay self-contained.
 */
import type { FromWorker, ToWorker } from './protocol';

interface ParentPort {
  postMessage(m: unknown): void;
  on(event: 'message', cb: (e: { data: unknown }) => void): void;
}
interface Tts {
  generate(text: string, o: { voice: string; speed: number }): Promise<{ audio: Float32Array }>;
}

const port = (process as unknown as { parentPort?: ParentPort }).parentPort;
const send = (m: FromWorker) => (port ? port.postMessage(m) : process.send?.(m));

let model: Promise<Tts> | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function load(m: Extract<ToWorker, { type: 'init' }>): Promise<Tts> {
  const transformers = await import('@huggingface/transformers');
  const { KokoroTTS } = await import('kokoro-js');
  const env = transformers.env;
  env.cacheDir = m.cacheDir;
  env.allowRemoteModels = true;
  env.allowLocalModels = false;
  let last = -1;
  const progress_callback = (p: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (p.status !== 'progress' || !p.file?.endsWith('.onnx') || !p.total) return;
    const f = Math.min(1, (p.loaded ?? 0) / p.total);
    if (f - last >= 0.01 || f === 1) {
      last = f;
      send({ type: 'download', fraction: f });
    }
  };
  const [net, tokenizer] = await Promise.all([
    transformers.StyleTextToSpeech2Model.from_pretrained(m.modelId, {
      dtype: m.dtype,
      device: 'cpu',
      progress_callback,
      session_options: { intraOpNumThreads: m.threads, interOpNumThreads: 1 },
    }),
    transformers.AutoTokenizer.from_pretrained(m.modelId, { progress_callback }),
  ]);
  return new KokoroTTS(net as never, tokenizer) as unknown as Tts;
}

async function handle(m: ToWorker): Promise<void> {
  if (m.type === 'init') {
    if (model) return;
    model = load(m);
    try {
      await model;
      send({ type: 'ready' });
    } catch (err) {
      model = null;
      send({ type: 'error', message: (err as Error).message ?? String(err), fatal: true });
    }
    return;
  }
  if (m.type === 'synth') {
    // One utterance at a time: the model already uses every thread it was given.
    queue = queue.then(async () => {
      try {
        if (!model) throw new Error('Speech model is not loaded.');
        const tts = await model;
        const { audio } = await tts.generate(m.text, { voice: m.voice, speed: m.speed });
        send({ type: 'audio', id: m.id, samples: audio });
      } catch (err) {
        send({ type: 'error', id: m.id, message: (err as Error).message ?? String(err) });
      }
    });
  }
}

if (port) port.on('message', (e) => void handle(e.data as ToWorker));
else process.on('message', (m) => void handle(m as ToWorker));
process.on('disconnect', () => process.exit(0));
