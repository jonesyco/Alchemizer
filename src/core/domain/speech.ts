/**
 * Voices for the built-in text-to-speech engine (Kokoro-82M). Grades are the
 * model authors' own quality ratings; the picker lists the best ones first.
 */
export interface VoiceDescriptor {
  readonly id: string;
  readonly name: string;
  readonly accent: 'American' | 'British';
  readonly gender: 'Female' | 'Male';
  /** Authors' overall grade, A (best) to F. */
  readonly grade: string;
}

export const VOICES: readonly VoiceDescriptor[] = [
  { id: 'af_heart', name: 'Heart', accent: 'American', gender: 'Female', grade: 'A' },
  { id: 'af_bella', name: 'Bella', accent: 'American', gender: 'Female', grade: 'A-' },
  { id: 'af_nicole', name: 'Nicole', accent: 'American', gender: 'Female', grade: 'B-' },
  { id: 'af_aoede', name: 'Aoede', accent: 'American', gender: 'Female', grade: 'C+' },
  { id: 'af_kore', name: 'Kore', accent: 'American', gender: 'Female', grade: 'C+' },
  { id: 'af_sarah', name: 'Sarah', accent: 'American', gender: 'Female', grade: 'C+' },
  { id: 'af_alloy', name: 'Alloy', accent: 'American', gender: 'Female', grade: 'C' },
  { id: 'af_nova', name: 'Nova', accent: 'American', gender: 'Female', grade: 'C' },
  { id: 'am_fenrir', name: 'Fenrir', accent: 'American', gender: 'Male', grade: 'C+' },
  { id: 'am_michael', name: 'Michael', accent: 'American', gender: 'Male', grade: 'C+' },
  { id: 'am_puck', name: 'Puck', accent: 'American', gender: 'Male', grade: 'C+' },
  { id: 'am_echo', name: 'Echo', accent: 'American', gender: 'Male', grade: 'D' },
  { id: 'am_eric', name: 'Eric', accent: 'American', gender: 'Male', grade: 'D' },
  { id: 'am_liam', name: 'Liam', accent: 'American', gender: 'Male', grade: 'D' },
  { id: 'am_onyx', name: 'Onyx', accent: 'American', gender: 'Male', grade: 'D' },
  { id: 'bf_emma', name: 'Emma', accent: 'British', gender: 'Female', grade: 'B-' },
  { id: 'bf_isabella', name: 'Isabella', accent: 'British', gender: 'Female', grade: 'C' },
  { id: 'bf_alice', name: 'Alice', accent: 'British', gender: 'Female', grade: 'D' },
  { id: 'bf_lily', name: 'Lily', accent: 'British', gender: 'Female', grade: 'D' },
  { id: 'bm_fable', name: 'Fable', accent: 'British', gender: 'Male', grade: 'C' },
  { id: 'bm_george', name: 'George', accent: 'British', gender: 'Male', grade: 'C' },
  { id: 'bm_daniel', name: 'Daniel', accent: 'British', gender: 'Male', grade: 'D' },
  { id: 'bm_lewis', name: 'Lewis', accent: 'British', gender: 'Male', grade: 'D+' },
];

export const DEFAULT_VOICE = 'af_heart';
export const VOICE_IDS: readonly string[] = VOICES.map((v) => v.id);

/** Words per second read aloud at speed 1 (about 155 words per minute). */
export const WORDS_PER_SECOND = 2.6;

/** Rough read-aloud duration, for estimates. */
export function speechSeconds(words: number, speed = 1): number {
  return words / (WORDS_PER_SECOND * Math.max(0.5, speed));
}
