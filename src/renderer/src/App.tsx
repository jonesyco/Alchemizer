import { useEffect } from 'react';
import { api, errorText, store, useStore, type View } from './state/store';
import { Icon, Mark, type IconName } from './components/Icon';
import { QueueDock } from './components/QueueDock';
import { ConvertView } from './views/ConvertView';
import { JobsView } from './views/JobsView';
import { HistoryView } from './views/HistoryView';
import { PdfToolsView } from './views/PdfToolsView';
import { FormatsView } from './views/FormatsView';
import { SettingsView } from './views/SettingsView';

const NAV: { view: View; label: string; icon: IconName }[] = [
  { view: 'convert', label: 'Convert', icon: 'convert' },
  { view: 'pdf', label: 'PDF tools', icon: 'pdf' },
  { view: 'jobs', label: 'Jobs', icon: 'jobs' },
  { view: 'history', label: 'History', icon: 'history' },
  { view: 'formats', label: 'Formats', icon: 'formats' },
];

export function App() {
  const view = useStore((s) => s.view);
  const theme = useStore((s) => s.settings?.theme ?? 'system');
  const toasts = useStore((s) => s.toasts);
  const active = useStore((s) => s.queue.running + s.queue.queued);
  const caps = useStore((s) => s.caps);

  useEffect(() => {
    const off = api.onEvent((e) => store.apply(e));
    (async () => {
      try {
        const [caps, settings, jobs, favorites, history] = await Promise.all([api.capabilities(), api.settings(), api.jobs(), api.favorites(), api.history(200)]);
        store.set({ caps, settings, jobs: jobs.jobs, queue: jobs.queue, favorites, history });
      } catch (err) {
        store.toast(`Could not start: ${errorText(err)}`, 'error');
      }
    })();
    return off;
  }, []);

  useEffect(() => {
    if (theme === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  return (
    <div className="shell">
      <nav className="rail" aria-label="Main">
        <Mark />
        {NAV.map((n) => (
          <button key={n.view} aria-current={view === n.view ? 'page' : undefined} onClick={() => store.set({ view: n.view })}>
            <span className="icon-wrap">
              <Icon name={n.icon} size={20} />
              {n.view === 'jobs' && active > 0 && <span className="badge">{active}</span>}
            </span>
            {n.label}
          </button>
        ))}
        <span className="spacer" />
        <button aria-current={view === 'settings' ? 'page' : undefined} onClick={() => store.set({ view: 'settings' })}>
          <Icon name="settings" size={20} />
          Settings
        </button>
      </nav>
      <main>
        {!caps ? (
          <div className="page muted">Detecting installed converters…</div>
        ) : view === 'convert' ? (
          <ConvertView />
        ) : view === 'pdf' ? (
          <PdfToolsView />
        ) : view === 'jobs' ? (
          <JobsView />
        ) : view === 'history' ? (
          <HistoryView />
        ) : view === 'formats' ? (
          <FormatsView />
        ) : (
          <SettingsView />
        )}
      </main>
      <QueueDock />
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
