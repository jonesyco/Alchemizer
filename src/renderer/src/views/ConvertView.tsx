import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type { Favorite, Preview } from '@shared/ipc';
import { addPaths, api, errorText, store, useStore, type FileEntry } from '../state/store';
import { ago, bytes, duration, formatName, shortName } from '../lib/format';
import { Icon } from '../components/Icon';
import { RouteStrip } from '../components/RouteStrip';
import { AudioOptions, DocumentOptions, ImageOptions, SpeechOptions, VideoOptions } from '../components/OptionPanels';
import { speechSeconds } from '@core/domain/speech';

const effectiveTarget = (f: FileEntry, batch: string | null) => f.target ?? (batch && f.availableOutputs.includes(batch) ? batch : undefined);

export function ConvertView() {
  const files = useStore((s) => s.files);
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    depth.current = 0;
    setDragging(false);
    const paths: string[] = [];
    const folders: string[] = [];
    for (const item of Array.from(e.dataTransfer.items)) {
      const file = item.getAsFile();
      if (!file) continue;
      const p = api.pathForFile(file);
      if (!p) continue;
      if (item.webkitGetAsEntry()?.isDirectory) folders.push(p);
      else paths.push(p);
    }
    for (const dir of folders) paths.push(...(await api.importFolder(dir)));
    await addPaths(paths);
  };

  return (
    <div className={`workspace${files.length === 0 ? ' solo' : ''}`}>
      <div
        className="batch"
        onDragEnter={(e) => {
          e.preventDefault();
          depth.current++;
          setDragging(true);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={() => {
          if (--depth.current <= 0) setDragging(false);
        }}
        onDrop={onDrop}
      >
        {files.length > 0 && <BatchBar />}
        <div className="batch-list">
          {files.length === 0 ? <Dashboard /> : <FileTable />}
          <div className={`drop${dragging ? ' active' : ''}`} aria-hidden>
            {dragging && <span>Drop to add files and folders</span>}
          </div>
        </div>
      </div>
      {files.length > 0 && <Inspector />}
    </div>
  );
}

async function pickFiles() {
  await addPaths(await api.pickFiles());
}
async function pickFolder() {
  const dir = await api.pickFolder();
  if (!dir) return;
  const files = await api.importFolder(dir);
  if (files.length === 0) return store.toast('No convertible files found in that folder.');
  await addPaths(files);
}

function applyFavorite(f: Favorite) {
  store.set((s) => ({ batchTarget: f.to, options: { ...s.options, ...(f.options as object) } }));
  store.toast(`Using "${f.label}". Add files to convert them to ${shortName(f.to)}.`);
}

function Dashboard() {
  const caps = useStore((s) => s.caps);
  const favorites = useStore((s) => s.favorites);
  const history = useStore((s) => s.history);
  const counts = useMemo(() => {
    const c = { audio: 0, image: 0, video: 0, document: 0 };
    caps?.formats.forEach((f) => c[f.category]++);
    return c;
  }, [caps]);

  return (
    <div className="empty">
      <div className="dropzone">
        <h1>Drop files or folders here</h1>
        <p className="muted">Audio, video, images and documents. Each file's type is detected from its contents, then you pick what to turn it into.</p>
        <div className="lines" aria-label="Supported categories">
          <span className="cat cat-audio">{counts.audio} audio formats</span>
          <span className="cat cat-video">{counts.video} video formats</span>
          <span className="cat cat-image">{counts.image} image formats</span>
          <span className="cat cat-document">{counts.document} document formats</span>
        </div>
        <div className="row">
          <button className="btn primary big" onClick={pickFiles}>
            <Icon name="add" /> Add files
          </button>
          <button className="btn big" onClick={pickFolder}>
            <Icon name="folder" /> Add a folder
          </button>
        </div>
      </div>

      <div className="home-cols">
        <div>
          <h2>Favorites</h2>
          {favorites.length === 0 ? (
            <p className="muted small">Save a format and its settings as a favorite from the panel on the right, and it will appear here.</p>
          ) : (
            <div className="row">
              {favorites.map((f) => (
                <button key={f.id} className="fav" onClick={() => applyFavorite(f)} title={`Convert to ${shortName(f.to)} with saved settings`}>
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div>
          <h2>Recent jobs</h2>
          {history.length === 0 ? (
            <p className="muted small">Finished conversions will be listed here.</p>
          ) : (
            <ul className="home-list">
              {history.slice(0, 7).map((j) => (
                <li key={j.id}>
                  <span className={`status ${j.status}`}>{j.status === 'completed' ? 'Done' : j.status === 'failed' ? 'Failed' : j.status === 'cancelled' ? 'Cancelled' : j.status}</span>
                  <span className="t" title={j.title}>
                    {j.title}
                  </span>
                  <span className="muted small">{ago(j.finishedAt ?? j.createdAt)}</span>
                  {j.outputs[0] && (
                    <button className="icon-btn" title="Show in folder" onClick={() => api.showInFolder(j.outputs[0]!)}>
                      <Icon name="folder" size={16} label="Show in folder" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function BatchBar() {
  const files = useStore((s) => s.files);
  const batchTarget = useStore((s) => s.batchTarget);
  const caps = useStore((s) => s.caps);
  const [common, setCommon] = useState<string[]>([]);
  const formatsKey = [...new Set(files.filter((f) => f.format).map((f) => f.format!))].sort().join(',');

  useEffect(() => {
    if (!formatsKey) return setCommon([]);
    api.commonOutputs(formatsKey.split(',')).then(setCommon, () => setCommon([]));
  }, [formatsKey]);

  return (
    <div className="batch-bar">
      <button className="btn" onClick={pickFiles}>
        <Icon name="add" size={16} /> Add files
      </button>
      <button className="btn" onClick={pickFolder}>
        <Icon name="folder" size={16} /> Add folder
      </button>
      <span className="grow" />
      <label className="row" style={{ alignItems: 'center', gap: 8 }}>
        <span className="muted small">Convert all to</span>
        <select value={batchTarget ?? ''} onChange={(e) => store.set((s) => ({ batchTarget: e.target.value || null, files: s.files.map((f) => ({ ...f, target: undefined })) }))}>
          <option value="">{common.length ? 'Choose a format…' : 'No common format; set each row'}</option>
          {common.map((id) => (
            <option key={id} value={id}>
              {formatName(caps?.formats, id)}
            </option>
          ))}
        </select>
      </label>
      <button className="btn ghost" onClick={() => store.set({ files: [], selected: null })}>
        Clear list
      </button>
    </div>
  );
}

function FileTable() {
  const files = useStore((s) => s.files);
  const selected = useStore((s) => s.selected);
  const batchTarget = useStore((s) => s.batchTarget);
  const options = useStore((s) => s.options);
  const caps = useStore((s) => s.caps);

  // Re-estimate output sizes when targets or options change (debounced).
  const key = JSON.stringify([files.map((f) => [f.path, effectiveTarget(f, batchTarget)]), options]);
  useEffect(() => {
    const t = setTimeout(async () => {
      const current = store.get().files.slice(0, 300);
      const est = await Promise.all(current.map((f) => (effectiveTarget(f, batchTarget) ? api.estimate(f.path, effectiveTarget(f, batchTarget)!, options).catch(() => null) : Promise.resolve(null))));
      const byPath = new Map(current.map((f, i) => [f.path, est[i]]));
      store.set((s) => ({ files: s.files.map((f) => (byPath.has(f.path) ? { ...f, estimate: byPath.get(f.path) } : f)) }));
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const setTarget = (path: string, target: string) => store.set((s) => ({ files: s.files.map((f) => (f.path === path ? { ...f, target: target || undefined } : f)) }));
  const remove = (path: string) => store.set((s) => ({ files: s.files.filter((f) => f.path !== path), selected: s.selected === path ? null : s.selected }));

  return (
    <table className="files" aria-label="Files to convert">
      <thead>
        <tr>
          <th>File</th>
          <th>Type</th>
          <th>Details</th>
          <th style={{ textAlign: 'right' }}>Size</th>
          <th>Convert to</th>
          <th style={{ textAlign: 'right' }}>Estimated</th>
          <th aria-label="Remove" />
        </tr>
      </thead>
      <tbody>
        {files.map((f) => {
          const target = effectiveTarget(f, batchTarget);
          const m = f.metadata;
          const details = m?.hasVideo
            ? `${duration(m.durationSec)}, ${m.width}×${m.height}${m.fps ? `, ${Math.round(m.fps)} fps` : ''}`
            : m?.durationSec
              ? `${duration(m.durationSec)}${m.bitrateKbps ? `, ${m.bitrateKbps} kbps` : ''}`
              : m?.width
                ? `${m.width}×${m.height}`
                : m?.pageCount
                  ? `${m.pageCount} pages`
                  : '';
          return (
            <tr key={f.path} aria-selected={selected === f.path} onClick={() => store.set({ selected: f.path })}>
              <td className="name">
                <div title={f.path}>{f.name}</div>
                {f.error && <div className="file-err">{f.error}</div>}
                {f.extensionMismatch && <div className="mismatch">Named .{f.extensionMismatch} but is really {shortName(f.format)}</div>}
              </td>
              <td>{f.category ? <span className={`cat cat-${f.category}`}>{shortName(f.format)}</span> : <span className="muted">Unknown</span>}</td>
              <td className="muted small" style={{ whiteSpace: 'nowrap' }}>{details}</td>
              <td className="num">{bytes(f.size)}</td>
              <td onClick={(e) => e.stopPropagation()}>
                <select value={f.target ?? target ?? ''} disabled={f.availableOutputs.length === 0} onChange={(e) => setTarget(f.path, e.target.value)} aria-label={`Output format for ${f.name}`}>
                  <option value="">{f.availableOutputs.length ? 'Choose…' : 'Not convertible'}</option>
                  {f.availableOutputs.map((id) => (
                    <option key={id} value={id}>
                      {formatName(caps?.formats, id)}
                    </option>
                  ))}
                </select>
              </td>
              <td className="num muted">{target ? bytes(f.estimate) : ''}</td>
              <td>
                <button className="icon-btn" onClick={(e) => (e.stopPropagation(), remove(f.path))} title="Remove from list">
                  <Icon name="x" size={15} label={`Remove ${f.name}`} />
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Inspector() {
  const files = useStore((s) => s.files);
  const selectedPath = useStore((s) => s.selected);
  const batchTarget = useStore((s) => s.batchTarget);
  const options = useStore((s) => s.options);
  const settings = useStore((s) => s.settings);
  const caps = useStore((s) => s.caps);
  const [preview, setPreview] = useState<Preview | null>(null);
  const selected = files.find((f) => f.path === selectedPath);
  const target = selected ? effectiveTarget(selected, batchTarget) : batchTarget ?? undefined;

  useEffect(() => {
    let live = true;
    setPreview(null);
    if (selected && !selected.error) api.preview(selected.path).then((p) => live && setPreview(p), () => undefined);
    return () => {
      live = false;
    };
  }, [selected?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  const categories = new Set(files.map((f) => f.category).filter(Boolean));
  const categoryOf = (id?: string) => caps?.formats.find((f) => f.id === id)?.category;
  // Documents headed for an audio format are read aloud; they need the voice settings.
  const readingAloud = files.some((f) => f.category === 'document' && categoryOf(effectiveTarget(f, batchTarget)) === 'audio');
  const words = preview?.metadata?.wordCount;
  const ready = files.filter((f) => !f.error && effectiveTarget(f, batchTarget));
  const total = ready.reduce((s, f) => s + (f.estimate ?? 0), 0);

  const start = async () => {
    if (!settings) return;
    try {
      const jobs = await api.convert(ready.map((f) => ({ path: f.path, to: effectiveTarget(f, batchTarget)! })), { ...options, collision: settings.collision }, settings.outputDir);
      store.toast(`Queued ${jobs.length} conversion${jobs.length === 1 ? '' : 's'}.`);
      store.set({ files: files.filter((f) => !ready.includes(f)), selected: null });
    } catch (err) {
      store.toast(errorText(err), 'error');
    }
  };

  const saveFavorite = async () => {
    const to = target ?? batchTarget;
    if (!to) return;
    const label = `${selected?.format ? shortName(selected.format) + ' → ' : ''}${shortName(to)}`;
    const fav = await api.saveFavorite({ label, from: selected?.format, to, options });
    store.set((s) => ({ favorites: [fav, ...s.favorites] }));
    store.toast(`Saved favorite "${label}".`);
  };

  const changeOutput = async () => {
    const dir = await api.pickOutputDir();
    if (dir) store.set({ settings: await api.saveSettings({ outputDir: dir }) });
  };

  return (
    <aside className="inspector" aria-label="Conversion settings">
      {selected ? (
        <>
          <section>
            <h2 style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={selected.name}>
              {selected.name}
            </h2>
            <PreviewBox preview={preview} />
            <dl className="meta">
              <dt>Type</dt>
              <dd>
                {shortName(selected.format)} <span className="muted">({selected.confidence === 'magic' ? 'from file contents' : 'from extension'})</span>
              </dd>
              {selected.encoding && (
                <>
                  <dt>Encoding</dt>
                  <dd>{selected.encoding}</dd>
                </>
              )}
              {Object.entries(preview?.metadata?.tags ?? {})
                .filter(([k]) => ['title', 'artist', 'album', 'author', 'date'].includes(k))
                .map(([k, v]) => (
                  <MetaRow key={k} k={k} v={v} />
                ))}
              {preview?.metadata?.sampleRate && <MetaRow k="Audio" v={`${(preview.metadata.sampleRate / 1000).toFixed(1)} kHz, ${preview.metadata.channels === 1 ? 'mono' : `${preview.metadata.channels} ch`}, ${preview.metadata.codec ?? ''}`} />}
              {preview?.metadata?.hasVideo && <MetaRow k="Video" v={`${preview.metadata.videoCodec ?? ''} ${preview.metadata.width}×${preview.metadata.height}${preview.metadata.fps ? `, ${preview.metadata.fps} fps` : ''}`} />}
              {preview?.metadata?.hasAlpha !== undefined && <MetaRow k="Alpha" v={preview.metadata.hasAlpha ? 'Transparent' : 'Opaque'} />}
              {words ? <MetaRow k="Length" v={`${preview?.metadata?.wordCountEstimated ? 'About ' : ''}${words.toLocaleString()} words, ${listenTime(speechSeconds(words, options.speech?.speed))} read aloud`} /> : null}
            </dl>
          </section>
          <section>
            <h3>Route</h3>
            <RouteStrip from={selected.format} to={target} />
          </section>
        </>
      ) : (
        <section>
          <p className="muted small">Select a file to preview it and see how it will be converted.</p>
        </section>
      )}

      {readingAloud && (
        <section>
          <h3>Reading voice</h3>
          <SpeechOptions />
        </section>
      )}
      {categories.has('audio') && (
        <section>
          <h3>Audio settings</h3>
          <AudioOptions />
        </section>
      )}
      {categories.has('video') && (
        <section>
          <h3>Video settings</h3>
          <VideoOptions />
        </section>
      )}
      {categories.has('image') && (
        <section>
          <h3>Image settings</h3>
          <ImageOptions />
        </section>
      )}
      {categories.has('document') && (
        <section>
          <h3>Document settings</h3>
          <DocumentOptions />
        </section>
      )}

      {files.length > 0 && (
        <div className="go">
          <div className="out">
            <Icon name="folder" size={16} />
            <span title={settings?.outputDir}>{settings?.outputDir}</span>
            <button className="btn ghost" onClick={changeOutput}>
              Change
            </button>
          </div>
          <div className="row" style={{ alignItems: 'center' }}>
            <button className="btn primary big" style={{ flex: 1, justifyContent: 'center' }} disabled={ready.length === 0} onClick={start}>
              Convert {ready.length} file{ready.length === 1 ? '' : 's'}
            </button>
            <button className="icon-btn" title="Save format and settings as a favorite" disabled={!target} onClick={saveFavorite}>
              <Icon name="star" label="Save as favorite" />
            </button>
          </div>
          <span className="muted small">
            {ready.length < files.length ? `${files.length - ready.length} file(s) still need an output format. ` : ''}
            {total > 0 ? `About ${bytes(total)} in total.` : ''}
          </span>
        </div>
      )}
    </aside>
  );
}

function MetaRow({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt>{k[0]!.toUpperCase() + k.slice(1)}</dt>
      <dd title={v}>{v}</dd>
    </>
  );
}

function PreviewBox({ preview }: { preview: Preview | null }) {
  if (!preview) return <div className="preview-box muted small">Loading preview…</div>;
  if (preview.kind === 'image' && preview.thumbnail) return <div className="preview-box"><img src={preview.thumbnail} alt="Preview" /></div>;
  if (preview.kind === 'audio')
    return (
      <div className="preview-box" style={{ flexDirection: 'column', gap: 10, padding: 12 }}>
        {preview.thumbnail && <img src={preview.thumbnail} alt="Album art" style={{ maxHeight: 140 }} />}
        {preview.mediaUrl && <audio controls preload="metadata" src={preview.mediaUrl} style={{ width: '100%' }} />}
      </div>
    );
  if (preview.kind === 'video')
    return (
      <div className="preview-box">
        {preview.mediaUrl ? (
          <video controls preload="metadata" poster={preview.thumbnail} src={preview.mediaUrl} />
        ) : preview.thumbnail ? (
          <img src={preview.thumbnail} alt="Video frame" />
        ) : (
          <span className="muted small">No preview</span>
        )}
      </div>
    );
  if (preview.kind === 'text' && preview.text) return <div className="preview-box"><pre className="preview-text">{preview.text}</pre></div>;
  if (preview.kind === 'pdf') return <div className="preview-box muted small">PDF, {preview.metadata?.pageCount ?? '?'} page(s)</div>;
  return <div className="preview-box muted small">No preview for this type</div>;
}

/** "about 1 h 20 min" for read-aloud estimates. */
function listenTime(sec: number): string {
  const m = Math.max(1, Math.round(sec / 60));
  if (m < 60) return `about ${m} min`;
  const h = Math.floor(m / 60);
  return `about ${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
}
