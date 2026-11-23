import { useMemo } from 'react';
import { useStore } from '../state/store';

export function FormatsView() {
  const caps = useStore((s) => s.caps);
  const { readable, writable } = useMemo(() => {
    const r = new Set<string>();
    const w = new Set<string>();
    caps?.plugins.forEach((m) => m.plugins.forEach((p) => (p.inputs.forEach((i) => r.add(i)), p.outputs.forEach((o) => w.add(o)))));
    return { readable: r, writable: w };
  }, [caps]);
  if (!caps) return null;

  return (
    <div className="page">
      <div className="page-head">
        <h1>Formats and converters</h1>
      </div>
      <p className="muted" style={{ maxWidth: 720 }}>
        Converters are plugins. Some are built in; others switch on automatically when the tool they use is installed. Restart the app after installing a tool. You can also add your own by dropping a JSON manifest into the plugins folder.
      </p>

      <h2 style={{ marginTop: 20 }}>Converters</h2>
      <table className="grid">
        <thead>
          <tr>
            <th>Converter</th>
            <th>Status</th>
            <th>What it adds</th>
          </tr>
        </thead>
        <tbody>
          {caps.plugins.map((m) => (
            <tr key={m.moduleId}>
              <td>
                <strong>{m.name}</strong>
                <div className="muted small">{m.description}</div>
              </td>
              <td>
                <span className={`plugin-state ${m.state}`}>{m.state === 'active' ? 'Active' : m.state === 'unavailable' ? 'Not installed' : 'Error'}</span>
              </td>
              <td>
                {m.plugins.map((p) => (
                  <div key={p.id} className="small">
                    {p.inputs.map((x) => x.toUpperCase()).join(', ')} → {p.outputs.map((x) => x.toUpperCase()).join(', ')}
                  </div>
                ))}
                {m.notes.length > 0 && (
                  <ul className="notes">
                    {m.notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {(['audio', 'video', 'image', 'document'] as const).map((cat) => (
        <div key={cat} style={{ marginTop: 24 }}>
          <h2>
            <span className={`cat cat-${cat}`} style={{ fontSize: 15 }}>
              {cat === 'audio' ? 'Audio' : cat === 'video' ? 'Video' : cat === 'image' ? 'Images' : 'Documents'}
            </span>
          </h2>
          <table className="grid">
            <thead>
              <tr>
                <th>Format</th>
                <th>Extensions</th>
                <th>Read</th>
                <th>Write</th>
              </tr>
            </thead>
            <tbody>
              {caps.formats
                .filter((f) => f.category === cat)
                .map((f) => (
                  <tr key={f.id}>
                    <td>{f.name}</td>
                    <td className="muted">{f.extensions.map((e) => `.${e}`).join(' ')}</td>
                    <td>{readable.has(f.id) ? 'Yes' : <span className="muted">Needs a tool</span>}</td>
                    <td>{writable.has(f.id) ? 'Yes' : <span className="muted">{f.id === 'midi' ? 'Not possible' : 'Needs a tool'}</span>}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
