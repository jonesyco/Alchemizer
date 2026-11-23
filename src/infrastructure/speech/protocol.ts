/** Messages between the app and the speech worker process. Types only. */

export const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const KOKORO_SAMPLE_RATE = 24_000;

export type ToWorker =
  | { type: 'init'; cacheDir: string; modelId: string; dtype: 'fp32' | 'q8'; threads: number }
  | { type: 'synth'; id: number; text: string; voice: string; speed: number };

export type FromWorker =
  | { type: 'download'; fraction: number }
  | { type: 'ready' }
  | { type: 'audio'; id: number; samples: Float32Array }
  | { type: 'error'; id?: number; message: string; fatal?: boolean };
