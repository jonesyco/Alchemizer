import { store, useStore, api } from '../state/store';
import { Icon } from './Icon';

/** Always-visible strip: what's running right now, with live progress. */
export function QueueDock() {
  const jobs = useStore((s) => s.jobs);
  const queue = useStore((s) => s.queue);
  const running = jobs.filter((j) => j.status === 'running');
  const done = jobs.filter((j) => j.status === 'completed').length;
  const failed = jobs.filter((j) => j.status === 'failed').length;

  return (
    <footer className="dock" aria-label="Conversion queue">
      <button className="icon-btn" title={queue.paused ? 'Resume queue' : 'Pause queue'} onClick={() => api.queueAction(queue.paused ? 'resumeAll' : 'pauseAll')}>
        <Icon name={queue.paused ? 'play' : 'pause'} label={queue.paused ? 'Resume queue' : 'Pause queue'} />
      </button>
      <div className="summary">
        {queue.paused ? 'Queue paused. ' : ''}
        {queue.running} running, {queue.queued} waiting
        {done > 0 && `, ${done} done`}
        {failed > 0 && <span style={{ color: 'var(--err)' }}>, {failed} failed</span>}
      </div>
      <div className="lanes">
        {running.slice(0, 4).map((j) => (
          <div className="lane" key={j.id} title={j.title}>
            <div className="t">
              {j.title} <span className="muted">{Math.round(j.progress * 100)}%</span>
            </div>
            <div className="bar">
              <i style={{ width: `${j.progress * 100}%` }} />
            </div>
          </div>
        ))}
        {running.length === 0 && jobs.length === 0 && <span className="muted small">Nothing in the queue.</span>}
      </div>
      {jobs.length > 0 && (
        <button className="btn ghost" onClick={() => store.set({ view: 'jobs' })}>
          Open job monitor
        </button>
      )}
    </footer>
  );
}
