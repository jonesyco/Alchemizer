import { store, useStore, api } from '../state/store';
import { Icon } from './Icon';

/** Always-visible strip: queue totals and controls. Individual jobs live in the Jobs view. */
export function QueueDock() {
  const jobs = useStore((s) => s.jobs);
  const queue = useStore((s) => s.queue);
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
      {jobs.length > 0 && (
        <button className="btn ghost" onClick={() => store.set({ view: 'jobs' })}>
          Open job monitor
        </button>
      )}
      <span className="credit">
        a{' '}
        <a href="#" onClick={(e) => (e.preventDefault(), void api.openProjectPage())} title="Open Alchemizer on GitHub">
          jonesyco
        </a>{' '}
        project
      </span>
    </footer>
  );
}
