import { useEffect, useState } from 'react';
import type { JobSnapshot } from '@shared/ipc';
import { api, errorText, store, useStore } from '../state/store';
import { bytes, elapsed, errorHelp, fileName } from '../lib/format';
import { Icon } from '../components/Icon';

const STATUS_LABEL: Record<string, string> = { queued: 'Waiting', running: 'Running', paused: 'Paused', completed: 'Done', failed: 'Failed', cancelled: 'Cancelled' };

const act = (id: string, action: 'pause' | 'resume' | 'cancel' | 'retry' | 'remove') => api.jobAction(id, action).catch((e) => store.toast(errorText(e), 'error'));

export function JobActions({ job }: { job: JobSnapshot }) {
  return (
    <span className="row" style={{ gap: 2 }} onClick={(e) => e.stopPropagation()}>
      {(job.status === 'running' || job.status === 'queued') && (
        <button className="icon-btn" title="Pause" onClick={() => act(job.id, 'pause')}>
          <Icon name="pause" size={16} label="Pause" />
        </button>
      )}
      {job.status === 'paused' && (
        <button className="icon-btn" title="Resume" onClick={() => act(job.id, 'resume')}>
          <Icon name="play" size={16} label="Resume" />
        </button>
      )}
      {['running', 'queued', 'paused'].includes(job.status) && (
        <button className="icon-btn" title="Cancel" onClick={() => act(job.id, 'cancel')}>
          <Icon name="x" size={16} label="Cancel" />
        </button>
      )}
      {['failed', 'cancelled'].includes(job.status) && (
        <button className="icon-btn" title="Retry" onClick={() => act(job.id, 'retry')}>
          <Icon name="retry" size={16} label="Retry" />
        </button>
      )}
      {['completed', 'failed', 'cancelled'].includes(job.status) && (
        <button className="icon-btn" title="Remove from list" onClick={() => act(job.id, 'remove')}>
          <Icon name="trash" size={16} label="Remove" />
        </button>
      )}
    </span>
  );
}

export function JobsView() {
  const jobs = useStore((s) => s.jobs);
  const queue = useStore((s) => s.queue);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'active' | 'failed'>('all');
  const job = jobs.find((j) => j.id === selected) ?? null;
  const shown = [...jobs].reverse().filter((j) => (filter === 'all' ? true : filter === 'active' ? ['running', 'queued', 'paused'].includes(j.status) : j.status === 'failed'));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="batch-bar">
        <h1 style={{ fontSize: 18 }}>Job monitor</h1>
        <div className="seg" role="group" aria-label="Filter jobs">
          {(['all', 'active', 'failed'] as const).map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All' : f === 'active' ? 'Active' : 'Failed'}
            </button>
          ))}
        </div>
        <span className="grow" />
        <label className="row small" style={{ alignItems: 'center', gap: 6 }}>
          Run at once
          <input type="number" min={1} max={16} value={queue.concurrency} onChange={(e) => api.setConcurrency(Number(e.target.value))} style={{ width: 60 }} />
        </label>
        <button className="btn" onClick={() => api.queueAction(queue.paused ? 'resumeAll' : 'pauseAll')}>
          <Icon name={queue.paused ? 'play' : 'pause'} size={16} /> {queue.paused ? 'Resume queue' : 'Pause queue'}
        </button>
        <button className="btn ghost" onClick={() => api.queueAction('clearFinished')}>
          Clear finished
        </button>
      </div>
      <div className="jobs" style={{ flex: 1 }}>
        <div className="list">
          {shown.length === 0 && <p className="muted" style={{ padding: 20 }}>{jobs.length ? 'No jobs match this filter.' : 'No jobs yet. Converted files will show up here with live progress.'}</p>}
          {shown.map((j) => (
            <div key={j.id} className="job" aria-selected={selected === j.id} onClick={() => setSelected(j.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setSelected(j.id)}>
              <div className="t" title={j.title}>
                {j.title}
              </div>
              <JobActions job={j} />
              <div className={`bar ${j.status === 'completed' ? 'done' : j.status}`}>
                <i style={{ width: `${(j.status === 'completed' ? 1 : j.progress) * 100}%` }} />
              </div>
              <div className="sub">
                <span className={`status ${j.status}`}>{STATUS_LABEL[j.status]}</span>
                {j.status === 'running' && <span>{Math.round(j.progress * 100)}%, {j.stage}</span>}
                {j.error && <span style={{ color: 'var(--err)' }}>{j.error.message}</span>}
                <span>{elapsed(j)}</span>
                {j.bytesWritten ? <span>{bytes(j.bytesWritten)}</span> : null}
              </div>
            </div>
          ))}
        </div>
        <JobDetail job={job} />
      </div>
    </div>
  );
}

function JobDetail({ job }: { job: JobSnapshot | null }) {
  const logs = useStore((s) => (job ? s.logs[job.id] : undefined));

  useEffect(() => {
    if (!job) return;
    // Load existing log lines once; live lines arrive as events afterwards.
    api.jobLogs(job.id).then((l) => store.set((s) => ({ logs: { ...s.logs, [job.id]: l } })), () => undefined);
  }, [job?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!job) return <div className="detail muted">Select a job to see its route, output files and log.</div>;
  const help = errorHelp(job.error?.code);
  return (
    <div className="detail">
      <h2>{job.title}</h2>
      <p className={`status ${job.status}`}>{STATUS_LABEL[job.status]}</p>
      {job.error && (
        <div className="error-box" role="alert">
          <strong>{job.error.message}</strong>
          {help && <div>{help}</div>}
          {job.error.detail && <pre className="mono" style={{ whiteSpace: 'pre-wrap', margin: '6px 0 0' }}>{job.error.detail}</pre>}
        </div>
      )}
      {job.route && job.route.length > 0 && (
        <>
          <h3>Route</h3>
          <ul className="outputs">
            {job.route.map((r) => (
              <li key={r} className="mono">
                {r}
              </li>
            ))}
          </ul>
        </>
      )}
      {job.outputs.length > 0 && (
        <>
          <h3>Output files</h3>
          <ul className="outputs">
            {job.outputs.map((o) => (
              <li key={o}>
                <span title={o}>{fileName(o)}</span>
                <button className="btn ghost" onClick={() => api.openOutput(o).catch((e) => store.toast(errorText(e), 'error'))}>
                  <Icon name="open" size={15} /> Open
                </button>
                <button className="btn ghost" onClick={() => api.showInFolder(o)}>
                  <Icon name="folder" size={15} /> Show
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {job.warnings.length > 0 && (
        <>
          <h3>Notes</h3>
          <ul className="notes">
            {job.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </>
      )}
      <h3 style={{ marginTop: 14 }}>Log</h3>
      <div className="log" aria-live="polite">
        {(logs ?? []).length === 0 && <span className="muted">No log lines yet.</span>}
        {(logs ?? []).map((l, i) => (
          <div key={i} className={l.level}>
            {new Date(l.at).toLocaleTimeString()} {l.message}
          </div>
        ))}
      </div>
    </div>
  );
}
