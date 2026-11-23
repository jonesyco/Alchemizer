import { useEffect, useRef, useState } from 'react';
import type { ConversionOptions, SpeechStatus } from '@shared/ipc';
import { VOICES } from '@core/domain/speech';
import { api, errorText, store, useStore } from '../state/store';
import { Icon } from './Icon';

type Opts = Required<Pick<ConversionOptions, 'audio' | 'image' | 'video' | 'document' | 'speech'>>;

function useOpts(): [Opts, <K extends keyof Opts>(k: K, patch: Partial<Opts[K]>) => void] {
  const options = useStore((s) => s.options) as Opts;
  const update = <K extends keyof Opts>(k: K, patch: Partial<Opts[K]>) => store.set((s) => ({ options: { ...s.options, [k]: { ...(s.options[k] ?? {}), ...patch } } }));
  return [options, update];
}

const numOrUndef = (v: string) => (v === '' ? undefined : Number(v));

export function AudioOptions() {
  const [{ audio }, set] = useOpts();
  return (
    <div className="opt-grid">
      <label className="field">
        Bitrate
        <select value={audio.bitrateKbps ?? ''} onChange={(e) => set('audio', { bitrateKbps: numOrUndef(e.target.value) })}>
          <option value="">Format default</option>
          {[64, 96, 128, 160, 192, 256, 320].map((b) => (
            <option key={b} value={b}>
              {b} kbps
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Sample rate
        <select value={audio.sampleRate ?? ''} onChange={(e) => set('audio', { sampleRate: numOrUndef(e.target.value) })}>
          <option value="">Keep original</option>
          {[22050, 32000, 44100, 48000, 96000].map((r) => (
            <option key={r} value={r}>
              {(r / 1000).toFixed(r % 1000 ? 2 : 0)} kHz
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Channels
        <select value={audio.channels ?? ''} onChange={(e) => set('audio', { channels: numOrUndef(e.target.value) as 1 | 2 | undefined })}>
          <option value="">Keep original</option>
          <option value="1">Mono</option>
          <option value="2">Stereo</option>
        </select>
      </label>
      <div className="field">
        Normalize
        <div className="seg" role="group" aria-label="Normalization">
          {(['none', 'loudness', 'peak'] as const).map((n) => (
            <button key={n} aria-pressed={(audio.normalize ?? 'none') === n} onClick={() => set('audio', { normalize: n })}>
              {n === 'none' ? 'Off' : n === 'loudness' ? 'Loudness' : 'Peak'}
            </button>
          ))}
        </div>
      </div>
      <label className="check wide">
        <input type="checkbox" checked={audio.preserveMetadata !== false} onChange={(e) => set('audio', { preserveMetadata: e.target.checked })} /> Keep tags (title, artist, album…)
      </label>
      <label className="check wide">
        <input type="checkbox" checked={audio.preserveArtwork !== false} onChange={(e) => set('audio', { preserveArtwork: e.target.checked })} /> Keep album art
      </label>
    </div>
  );
}

export function ImageOptions() {
  const [{ image }, set] = useOpts();
  const wm = image.watermark;
  return (
    <div className="opt-grid">
      <label className="field">
        Width (px)
        <input type="number" min={1} placeholder="Original" value={image.width ?? ''} onChange={(e) => set('image', { width: numOrUndef(e.target.value) })} />
      </label>
      <label className="field">
        Height (px)
        <input type="number" min={1} placeholder="Original" value={image.height ?? ''} onChange={(e) => set('image', { height: numOrUndef(e.target.value) })} />
      </label>
      <label className="field wide">
        When both sizes are set
        <select value={image.fit ?? 'contain'} onChange={(e) => set('image', { fit: e.target.value as 'contain' })}>
          <option value="contain">Fit inside, keep aspect ratio</option>
          <option value="cover">Fill and crop, keep aspect ratio</option>
          <option value="fill">Stretch to exact size</option>
        </select>
      </label>
      <label className="field wide">
        Quality {image.quality ?? 82}
        <input type="range" min={1} max={100} value={image.quality ?? 82} onChange={(e) => set('image', { quality: Number(e.target.value) })} />
      </label>
      <label className="field">
        Background for JPEG/BMP
        <input type="color" value={image.background ?? '#ffffff'} onChange={(e) => set('image', { background: e.target.value })} />
      </label>
      <label className="check" style={{ alignSelf: 'end' }}>
        <input type="checkbox" checked={!!image.withoutEnlargement} onChange={(e) => set('image', { withoutEnlargement: e.target.checked })} /> Never upscale
      </label>
      <label className="check wide">
        <input type="checkbox" checked={image.preserveMetadata !== false} onChange={(e) => set('image', { preserveMetadata: e.target.checked })} /> Keep EXIF and colour profile
      </label>
      <details className="wide">
        <summary className="small">Crop</summary>
        <div className="row" style={{ marginTop: 8 }}>
          {(['left', 'top', 'width', 'height'] as const).map((k) => (
            <label key={k} className="field">
              {k[0]!.toUpperCase() + k.slice(1)}
              <input
                type="number"
                min={0}
                style={{ width: 70 }}
                value={image.crop?.[k] ?? ''}
                onChange={(e) => {
                  const crop = { left: 0, top: 0, width: 0, height: 0, ...image.crop, [k]: Number(e.target.value) || 0 };
                  set('image', { crop: crop.width && crop.height ? crop : undefined });
                }}
              />
            </label>
          ))}
        </div>
      </details>
      <details className="wide">
        <summary className="small">Watermark</summary>
        <div className="opt-grid" style={{ marginTop: 8 }}>
          <label className="field wide">
            Text
            <input type="text" placeholder="No watermark" value={wm?.text ?? ''} onChange={(e) => set('image', { watermark: e.target.value ? { position: 'bottom-right', opacity: 0.6, ...wm, text: e.target.value } : undefined })} />
          </label>
          <label className="field">
            Position
            <select value={wm?.position ?? 'bottom-right'} disabled={!wm} onChange={(e) => wm && set('image', { watermark: { ...wm, position: e.target.value as 'center' } })}>
              <option value="top-left">Top left</option>
              <option value="top-right">Top right</option>
              <option value="center">Centre</option>
              <option value="bottom-left">Bottom left</option>
              <option value="bottom-right">Bottom right</option>
            </select>
          </label>
          <label className="field">
            Opacity {Math.round((wm?.opacity ?? 0.6) * 100)}%
            <input type="range" min={5} max={100} disabled={!wm} value={Math.round((wm?.opacity ?? 0.6) * 100)} onChange={(e) => wm && set('image', { watermark: { ...wm, opacity: Number(e.target.value) / 100 } })} />
          </label>
        </div>
      </details>
    </div>
  );
}

/** Accepts "90", "1:30" or "1:02:03" and returns seconds. */
function parseTime(v: string): number | undefined {
  if (!v.trim()) return undefined;
  const parts = v.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function TimeInput({ label, value, onChange }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void }) {
  const fmt = (s: number | undefined) => (s === undefined ? '' : `${Math.floor(s / 60)}:${String(Math.round((s % 60) * 10) / 10).padStart(2, '0')}`);
  return (
    <label className="field">
      {label}
      <input type="text" inputMode="numeric" placeholder="m:ss" defaultValue={fmt(value)} key={value ?? 'none'} onBlur={(e) => onChange(parseTime(e.target.value))} />
    </label>
  );
}

export function VideoOptions() {
  const [{ video }, set] = useOpts();
  return (
    <div className="opt-grid">
      <label className="field">
        Codec
        <select value={video.codec ?? 'auto'} onChange={(e) => set('video', { codec: e.target.value as 'auto' })}>
          <option value="auto">Best for the format</option>
          <option value="h264">H.264 (plays everywhere)</option>
          <option value="h265">H.265 / HEVC (smaller)</option>
          <option value="vp9">VP9 (WebM, MKV)</option>
          <option value="av1">AV1 (smallest, slowest)</option>
        </select>
      </label>
      <label className="field">
        Resolution
        <select value={video.height ?? ''} onChange={(e) => set('video', { height: numOrUndef(e.target.value) })}>
          <option value="">Keep original</option>
          {[2160, 1440, 1080, 720, 480, 360].map((h) => (
            <option key={h} value={h}>
              {h === 2160 ? '4K (2160p)' : `${h}p`}
            </option>
          ))}
        </select>
      </label>
      <div className="field wide">
        Quality
        <div className="seg" role="group" aria-label="Video quality">
          {(['high', 'balanced', 'small'] as const).map((q) => (
            <button key={q} aria-pressed={(video.quality ?? 'balanced') === q} onClick={() => set('video', { quality: q })}>
              {q === 'high' ? 'High' : q === 'balanced' ? 'Balanced' : 'Smaller file'}
            </button>
          ))}
        </div>
      </div>
      <label className="field">
        Frame rate
        <select value={video.fps ?? ''} onChange={(e) => set('video', { fps: numOrUndef(e.target.value) })}>
          <option value="">Keep original</option>
          {[60, 30, 25, 24, 15].map((f) => (
            <option key={f} value={f}>
              {f} fps
            </option>
          ))}
        </select>
      </label>
      <label className="check" style={{ alignSelf: 'end' }}>
        <input type="checkbox" checked={!!video.removeAudio} onChange={(e) => set('video', { removeAudio: e.target.checked })} /> Remove audio
      </label>
      <TimeInput label="Trim start" value={video.trimStart} onChange={(v) => set('video', { trimStart: v })} />
      <TimeInput label="Trim end" value={video.trimEnd} onChange={(v) => set('video', { trimEnd: v })} />
      <label className="check wide">
        <input type="checkbox" checked={video.remux !== false} onChange={(e) => set('video', { remux: e.target.checked })} /> Copy streams when only the format changes (fast, no quality loss)
      </label>
      <label className="check wide">
        <input type="checkbox" checked={video.hardware !== false} onChange={(e) => set('video', { hardware: e.target.checked })} /> Use the GPU encoder when available
      </label>
      <details className="wide">
        <summary className="small">Animated GIF</summary>
        <div className="row" style={{ marginTop: 8 }}>
          <label className="field">
            Width (px)
            <input type="number" min={32} max={1920} placeholder="480" value={video.gifWidth ?? ''} onChange={(e) => set('video', { gifWidth: numOrUndef(e.target.value) })} />
          </label>
          <label className="field">
            Frames per second
            <input type="number" min={1} max={50} placeholder="12" value={video.gifFps ?? ''} onChange={(e) => set('video', { gifFps: numOrUndef(e.target.value) })} />
          </label>
        </div>
      </details>
    </div>
  );
}

export function DocumentOptions() {
  const [{ document: doc }, set] = useOpts();
  return (
    <div className="opt-grid">
      <label className="field">
        PDF page size
        <select value={doc.pageSize ?? 'A4'} onChange={(e) => set('document', { pageSize: e.target.value as 'A4' })}>
          <option>A4</option>
          <option>Letter</option>
          <option>Legal</option>
        </select>
      </label>
      <label className="field">
        Margins (in)
        <input type="number" min={0} max={3} step={0.1} value={doc.marginInches ?? 0.6} onChange={(e) => set('document', { marginInches: Number(e.target.value) })} />
      </label>
      <label className="check wide">
        <input type="checkbox" checked={doc.ocr !== false} onChange={(e) => set('document', { ocr: e.target.checked })} /> Use OCR when a PDF has no text layer
      </label>
    </div>
  );
}

const SPEEDS = [
  { value: 0.85, label: 'Slower' },
  { value: 1, label: 'Normal' },
  { value: 1.15, label: 'Faster' },
  { value: 1.3, label: 'Fastest' },
];

/** Voice, pace and a spoken sample, for documents being read aloud. */
export function SpeechOptions() {
  const [{ speech }, set] = useOpts();
  const voice = speech.voice ?? 'af_heart';
  const speed = speech.speed ?? 1;
  const [status, setStatus] = useState<SpeechStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    void api.speechStatus().then(setStatus, () => undefined);
    return () => audio.current?.pause();
  }, []);

  // While the first sample downloads the model, show how far along it is.
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void api.speechStatus().then(setStatus, () => undefined), 500);
    return () => clearInterval(t);
  }, [busy]);

  const play = async () => {
    audio.current?.pause();
    setBusy(true);
    try {
      const url = await api.speechSample(voice, speed);
      audio.current = new Audio(url);
      await audio.current.play();
    } catch (err) {
      store.toast(errorText(err), 'error');
    } finally {
      setBusy(false);
      void api.speechStatus().then(setStatus, () => undefined);
    }
  };

  if (status && !status.available) return <p className="muted small">Read-aloud isn't available in this build.</p>;
  const downloading = busy && status?.downloadProgress !== undefined;
  return (
    <div className="opt-grid">
      <label className="field wide">
        Voice
        <select value={voice} onChange={(e) => set('speech', { voice: e.target.value })}>
          {(['American', 'British'] as const).map((accent) => (
            <optgroup key={accent} label={`${accent} English`}>
              {VOICES.filter((v) => v.accent === accent).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.gender.toLowerCase()})
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <div className="field wide">
        Pace
        <div className="seg" role="group" aria-label="Reading pace">
          {SPEEDS.map((s) => (
            <button key={s.value} aria-pressed={speed === s.value} onClick={() => set('speech', { speed: s.value })}>
              {s.label}
            </button>
          ))}
        </div>
      </div>
      <div className="wide row" style={{ alignItems: 'center' }}>
        <button className="btn" onClick={play} disabled={busy}>
          <Icon name="play" size={14} />
          {downloading ? `Downloading voices… ${Math.round(status!.downloadProgress! * 100)}%` : busy ? 'Preparing…' : 'Play a sample'}
        </button>
      </div>
      <p className="wide muted small" style={{ margin: 0 }}>
        {status && !status.installed
          ? `The voices download once (about ${Math.round(status.downloadBytes / 1e6)} MB) the first time you use them. After that, reading works offline. `
          : ''}
        English only. Chapters in the document become chapters in M4B and MP3 files.
      </p>
    </div>
  );
}
