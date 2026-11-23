import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SpeechSynthesizer } from '../../core/application/ports';
import { ConversionError } from '../../core/domain/errors';
import { VOICES } from '../../core/domain/speech';

/**
 * A short spoken sample so people can pick a voice by ear. Samples are cached
 * per voice and speed, so replaying one is instant.
 */
export async function voiceSample(speech: SpeechSynthesizer, voice: string, speed: number, dir: string): Promise<string> {
  const info = VOICES.find((v) => v.id === voice);
  if (!info) throw new ConversionError('INVALID_OPTIONS', `Unknown voice "${voice}".`);
  const s = Math.min(1.4, Math.max(0.7, Math.round(speed * 20) / 20));
  const file = join(dir, `sample-${voice}-${s.toFixed(2)}.wav`);
  if (await stat(file).then((st) => st.size > 44, () => false)) return file;
  const text = `Hi, I'm ${info.name}. I can read your documents aloud, chapter by chapter, at whatever pace you like.`;
  const samples = await speech.synthesize(text, { voice, speed: s });
  await mkdir(dir, { recursive: true });
  await writeFile(file, encodeWav(samples, speech.sampleRate));
  return file;
}

/** 16-bit mono WAV from float samples. */
export function encodeWav(samples: Float32Array, rate: number): Buffer {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVEfmt ', 8, 'latin1');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'latin1');
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i]! * 32767))), 44 + i * 2);
  return buf;
}
