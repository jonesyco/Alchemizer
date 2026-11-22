import { useState } from 'react';
import { api, errorText, store, useStore } from '../state/store';
import { fileName } from '../lib/format';
import { Icon } from '../components/Icon';

async function pickOne(): Promise<string | null> {
  const files = await api.pickFiles();
  return files[0] ?? null;
}

function useRun() {
  const outputDir = useStore((s) => s.settings?.outputDir);
  return async (label: string, fn: (dir: string) => Promise<unknown>) => {
    if (!outputDir) return;
    try {
      await fn(outputDir);
      store.toast(`${label} queued. Results go to ${outputDir}.`);
    } catch (err) {
      store.toast(errorText(err), 'error');
    }
  };
}

function FilePick({ value, onChange, accept }: { value: string | null; onChange: (v: string | null) => void; accept: string }) {
  return (
    <div className="file-pick">
      <button className="btn" onClick={async () => onChange(await pickOne())}>
        Choose file
      </button>
      <span title={value ?? ''}>{value ? fileName(value) : `No ${accept} chosen`}</span>
    </div>
  );
}

export function PdfToolsView() {
  const run = useRun();
  const [merge, setMerge] = useState<string[]>([]);
  const [split, setSplit] = useState<string | null>(null);
  const [ranges, setRanges] = useState('each');
  const [compress, setCompress] = useState<string | null>(null);
  const [level, setLevel] = useState<'low' | 'medium' | 'high'>('medium');
  const [ocr, setOcr] = useState<string | null>(null);
  const [ocrOut, setOcrOut] = useState<'pdf' | 'txt'>('pdf');
  const lang = useStore((s) => s.settings?.ocrLanguage ?? 'eng');
  const [extract, setExtract] = useState<string | null>(null);

  const move = (i: number, d: number) =>
    setMerge((m) => {
      const n = [...m];
      const j = i + d;
      if (j < 0 || j >= n.length) return m;
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });

  return (
    <div className="page">
      <div className="page-head">
        <h1>PDF tools</h1>
      </div>
      <div className="panels">
        <div className="panel">
          <h2>Merge PDFs</h2>
          <p>Combine several PDFs into one, in the order listed.</p>
          <ul className="pick-list">
            {merge.map((p, i) => (
              <li key={`${p}-${i}`}>
                <span title={p}>{fileName(p)}</span>
                <button className="icon-btn" onClick={() => move(i, -1)} title="Move up">
                  <Icon name="up" size={14} label="Move up" />
                </button>
                <button className="icon-btn" onClick={() => move(i, 1)} title="Move down">
                  <Icon name="down" size={14} label="Move down" />
                </button>
                <button className="icon-btn" onClick={() => setMerge((m) => m.filter((_, k) => k !== i))} title="Remove">
                  <Icon name="x" size={14} label="Remove" />
                </button>
              </li>
            ))}
          </ul>
          <div className="row">
            <button className="btn" onClick={async () => { const f = await api.pickFiles(); setMerge((m) => [...m, ...f]); }}>
              <Icon name="add" size={15} /> Add PDFs
            </button>
            <button className="btn primary" disabled={merge.length < 2} onClick={() => run('Merge', (d) => api.pdfMerge(merge, d)).then(() => setMerge([]))}>
              Merge {merge.length || ''} files
            </button>
          </div>
        </div>

        <div className="panel">
          <h2>Split a PDF</h2>
          <p>Write each page as its own file, or give ranges like 1-3, 5, 8- for one file per range.</p>
          <FilePick value={split} onChange={setSplit} accept="PDF" />
          <label className="field">
            Pages
            <input type="text" value={ranges} onChange={(e) => setRanges(e.target.value)} placeholder="each" />
          </label>
          <button className="btn primary" disabled={!split} onClick={() => run('Split', (d) => api.pdfSplit(split!, ranges || 'each', d))}>
            Split PDF
          </button>
        </div>

        <div className="panel">
          <h2>Compress a PDF</h2>
          <p>Stronger compression lowers image resolution. Uses Ghostscript when it is installed.</p>
          <FilePick value={compress} onChange={setCompress} accept="PDF" />
          <div className="seg" role="group" aria-label="Compression level">
            {(['low', 'medium', 'high'] as const).map((l) => (
              <button key={l} aria-pressed={level === l} onClick={() => setLevel(l)}>
                {l === 'low' ? 'Light (print quality)' : l === 'medium' ? 'Balanced' : 'Strong (screen)'}
              </button>
            ))}
          </div>
          <button className="btn primary" disabled={!compress} onClick={() => run('Compression', (d) => api.pdfCompress(compress!, level, d))}>
            Compress PDF
          </button>
        </div>

        <div className="panel">
          <h2>Recognise text (OCR)</h2>
          <p>Turn a scanned PDF or a photo of a page into a searchable PDF or plain text. Language: {lang}.</p>
          <FilePick value={ocr} onChange={setOcr} accept="PDF or image" />
          <div className="seg" role="group" aria-label="OCR output">
            <button aria-pressed={ocrOut === 'pdf'} onClick={() => setOcrOut('pdf')}>
              Searchable PDF
            </button>
            <button aria-pressed={ocrOut === 'txt'} onClick={() => setOcrOut('txt')}>
              Plain text
            </button>
          </div>
          <button className="btn primary" disabled={!ocr} onClick={() => run('OCR', (d) => api.ocr(ocr!, ocrOut, lang, d))}>
            Run OCR
          </button>
        </div>

        <div className="panel">
          <h2>Extract images</h2>
          <p>Save the pictures embedded in a PDF, Word, PowerPoint, Excel, ODT or EPUB file.</p>
          <FilePick value={extract} onChange={setExtract} accept="document" />
          <button className="btn primary" disabled={!extract} onClick={() => run('Image extraction', (d) => api.extractImages(extract!, d))}>
            Extract images
          </button>
        </div>
      </div>
    </div>
  );
}
