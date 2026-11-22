import { api, errorText, store, useStore } from '../state/store';
import { ago, bytes, errorHelp } from '../lib/format';
import { Icon } from '../components/Icon';

export function HistoryView() {
  const history = useStore((s) => s.history);

  const requeue = async (id: string) => {
    try {
      const job = await api.requeue(id);
      store.toast(job ? 'Added back to the queue.' : 'This job cannot be re-run.');
    } catch (err) {
      store.toast(errorText(err), 'error');
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>History</h1>
        <span className="grow" />
        {history.length > 0 && (
          <button
            className="btn ghost danger"
            onClick={async () => {
              await api.clearHistory();
              store.set({ history: [] });
            }}
          >
            Clear history
          </button>
        )}
      </div>
      {history.length === 0 ? (
        <p className="muted">Finished and interrupted jobs are kept here so you can find outputs or run them again.</p>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>When</th>
              <th>Job</th>
              <th>Result</th>
              <th>Output</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {history.map((j) => (
              <tr key={j.id}>
                <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                  {ago(j.finishedAt ?? j.createdAt)}
                </td>
                <td>{j.title}</td>
                <td>
                  <span className={`status ${j.status}`}>{j.status === 'completed' ? 'Done' : j.error?.code === 'INTERRUPTED' ? 'Interrupted' : j.status === 'failed' ? 'Failed' : 'Cancelled'}</span>
                  {j.error && <div className="small muted">{errorHelp(j.error.code) ?? j.error.message}</div>}
                </td>
                <td className="muted">{j.outputs.length ? `${j.outputs.length} file${j.outputs.length > 1 ? 's' : ''}, ${bytes(j.bytesWritten)}` : ''}</td>
                <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                  {j.outputs[0] && (
                    <button className="btn ghost" onClick={() => api.showInFolder(j.outputs[0]!)}>
                      <Icon name="folder" size={15} /> Show
                    </button>
                  )}
                  {j.status !== 'completed' && j.spec ? (
                    <button className="btn ghost" onClick={() => requeue(j.id)}>
                      <Icon name="retry" size={15} /> Run again
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
