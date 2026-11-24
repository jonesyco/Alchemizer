import type { AppSettings } from '@shared/ipc';
import { api, errorText, store, useStore } from '../state/store';
import { bytes } from '../lib/format';

export function SettingsView() {
  const settings = useStore((s) => s.settings);
  const caps = useStore((s) => s.caps);
  if (!settings) return null;

  const save = async (patch: Partial<AppSettings>) => {
    try {
      store.set({ settings: await api.saveSettings(patch) });
    } catch (err) {
      store.toast(errorText(err), 'error');
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <div className="settings">
        <div className="panel">
          <h2>Output</h2>
          <div className="file-pick">
            <button
              className="btn"
              onClick={async () => {
                const dir = await api.pickOutputDir();
                if (dir) await save({ outputDir: dir });
              }}
            >
              Choose folder
            </button>
            <span title={settings.outputDir}>{settings.outputDir}</span>
          </div>
          <label className="field">
            When a file with the same name exists
            <select value={settings.collision} onChange={(e) => save({ collision: e.target.value as AppSettings['collision'] })}>
              <option value="rename">Keep both (add a number)</option>
              <option value="overwrite">Replace it</option>
              <option value="skip">Skip the conversion</option>
            </select>
          </label>
        </div>

        <div className="panel">
          <h2>Performance</h2>
          <label className="field">
            Conversions to run at once
            <input type="number" min={1} max={16} value={settings.concurrency} onChange={(e) => save({ concurrency: Number(e.target.value) })} />
          </label>
          <p>Encoders already use several cores each, so values above half your core count rarely help. Largest file accepted: {bytes(settings.maxInputBytes)}.</p>
          <label className="check">
            <input type="checkbox" checked={settings.fasterReading === true} onChange={(e) => save({ fasterReading: e.target.checked })} />
            Faster read-aloud
          </label>
          <p>Reads two or three passages at once. On a 14-thread laptop processor this read about 25% faster, but used about 2 GB more memory and kept the processor fully busy. Needs at least 8 CPU threads. Takes effect from the next passage.</p>
        </div>

        <div className="panel">
          <h2>Appearance</h2>
          <div className="seg" role="group" aria-label="Theme">
            {(['system', 'light', 'dark'] as const).map((t) => (
              <button key={t} aria-pressed={settings.theme === t} onClick={() => save({ theme: t })}>
                {t === 'system' ? 'Match system' : t === 'light' ? 'Light' : 'Dark'}
              </button>
            ))}
          </div>
        </div>

        <div className="panel">
          <h2>OCR and MIDI</h2>
          <label className="field">
            OCR language (Tesseract code, e.g. eng, deu, fra, eng+spa)
            <input type="text" defaultValue={settings.ocrLanguage} onBlur={(e) => save({ ocrLanguage: e.target.value.trim() || 'eng' })} />
          </label>
          <p>Language data downloads once on first use and is then kept offline.</p>
          <div className="file-pick">
            <button
              className="btn"
              onClick={async () => {
                const f = (await api.pickFiles())[0];
                if (f) await save({ soundFontPath: f });
              }}
            >
              Choose SoundFont
            </button>
            <span>{settings.soundFontPath ?? 'None. MIDI rendering needs FluidSynth and a .sf2 SoundFont.'}</span>
          </div>
        </div>

        <p className="muted small">
          Alchemizer {caps?.version} on {caps?.platform}.
        </p>
      </div>
    </div>
  );
}
