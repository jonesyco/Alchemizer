# Alchemizer: Architecture

This document describes how the app is built and why. It covers the layers, the domain model, the conversion engine, the plugin framework, persistence, security and the UI. Status, roadmaps, testing, deployment and performance are in [roadmap.md](roadmap.md).

Every section reflects code that exists in this repository; file paths point to it.

---

## 1. System overview

```mermaid
flowchart LR
  subgraph Renderer["Renderer process (sandboxed Chromium, no Node)"]
    UI["React UI<br/>Convert · PDF tools · Jobs · History · Formats · Settings"]
    Store["Store<br/>(event-driven state)"]
    UI <--> Store
  end

  subgraph Preload["Preload (contextBridge)"]
    API["window.alchemizer<br/>fixed method list"]
  end

  subgraph Main["Main process (Node)"]
    IPC["IPC handlers<br/>+ input validation"]
    subgraph App["Application layer"]
      Queue["JobQueue<br/>(commands, concurrency,<br/>pause/resume/cancel)"]
      Engine["ConversionEngine<br/>(pipeline)"]
      Registry["PluginRegistry<br/>(route planner)"]
      Formats["FormatRegistry"]
      Bus["EventBus"]
    end
    subgraph Infra["Infrastructure"]
      Plugins["Converter plugins"]
      Detect["Magic-byte detector<br/>+ metadata probe"]
      FS["Safe filesystem<br/>(temp dirs, path checks)"]
      Proc["Process runner<br/>(no shell, tree-kill)"]
      Repo["History repository"]
      PDF["PDF toolkit + OCR"]
    end
  end

  subgraph Tools["External tools (optional, auto-detected)"]
    FF["FFmpeg / FFprobe"]
    LO["LibreOffice"]
    PD["Pandoc"]
    IM["ImageMagick"]
    GS["Ghostscript"]
    FS2["FluidSynth"]
  end

  Store <--> API
  API <-->|"invoke / events"| IPC
  IPC --> Queue
  IPC --> Engine
  Queue --> Engine
  Engine --> Registry --> Plugins
  Engine --> Detect
  Engine --> FS
  Queue --> Bus -->|"job.updated, job.log…"| IPC
  Bus --> Repo
  Plugins --> Proc --> Tools
  PDF --> Proc
```

The renderer is a pure view. It holds no filesystem access and receives every state change as a domain event, so it never polls. All work happens in the main process. CPU-heavy encoding runs outside the JavaScript thread: in FFmpeg and LibreOffice child processes, in libvips' thread pool, or in Tesseract's worker thread.

## 2. Clean-architecture layers

```mermaid
flowchart TB
  P["Presentation<br/>src/renderer, src/preload, src/main/ipc-*"] --> A
  A["Application<br/>src/core/application<br/>engine, queue, commands, registries, ports"] --> D
  D["Domain<br/>src/core/domain<br/>formats, jobs, errors, plugin contract"]
  I["Infrastructure<br/>src/infrastructure<br/>plugins, detection, fs, process, persistence, pdf, ocr"] -->|implements ports| A
  I --> D
  C["Composition root<br/>src/infrastructure/bootstrap.ts"] --> I
  C --> A
```

| Layer | Depends on | Rules |
|---|---|---|
| **Domain** (`src/core/domain`) | nothing | Pure types and invariants: `FormatDescriptor`, `JobSnapshot` + state machine, `ConversionError` codes, the `ConverterPlugin` contract. |
| **Application** (`src/core/application`) | Domain | Use cases and policies: `ConversionEngine`, `JobQueue`, commands, `PluginRegistry` (route planning), `FormatRegistry`. Talks to the outside only through **ports** (`ports.ts`). No I/O of its own; `node:path` is the only Node import. |
| **Infrastructure** (`src/infrastructure`) | Application, Domain | Implements ports: magic-byte detector, filesystem, process runner, tool locator, JSON repository, all converter plugins, PDF toolkit, OCR. |
| **Presentation** (`src/main`, `src/preload`, `src/renderer`) | Application (via IPC) | Electron shell, IPC validation, React UI. |

**SOLID in practice**

- *Single responsibility:* the engine runs the pipeline; the queue schedules; the registry plans routes; plugins convert. None of them does another's job.
- *Open/closed:* new formats and converters are added by registering plugins or dropping a JSON manifest. The engine and UI don't change.
- *Liskov:* every plugin honours the same `validate` / `convert` contract, and the engine treats a LibreOffice plugin the same as a pure-JS one.
- *Interface segregation:* ports are small (`FormatDetector`, `HtmlRenderer`, `PdfRasterizer`, `OcrService`…). A plugin receives only a `PluginEnvironment`, never the container.
- *Dependency inversion:* the application depends on ports, and `bootstrap.ts` wires the concrete classes. Tests swap in fakes (`tests/unit/fakes.ts`).

**Dependency injection.** `src/core/application/container.ts` is a ~50-line typed container: tokens, lazy singletons and circular-dependency detection, with no decorators or reflection. `src/infrastructure/bootstrap.ts` is the only composition root. The Electron main process and the Node integration tests both call it, so the tests exercise the real wiring.

## 3. Project structure

```
alchemizer/
├─ src/
│  ├─ core/                         ← no Electron, no tools; unit-testable
│  │  ├─ domain/
│  │  │  ├─ format.ts               FormatDescriptor, FormatId, MediaCategory
│  │  │  ├─ catalog.ts              the 49 built-in formats
│  │  │  ├─ conversion.ts           InputFile, options, requests/results, ValidationResult
│  │  │  ├─ plugin.ts               ConverterPlugin contract + ConversionContext
│  │  │  ├─ job.ts                  JobSnapshot, JobStatus state machine
│  │  │  ├─ events.ts               DomainEvent union
│  │  │  └─ errors.ts               ConversionError + stable error codes
│  │  └─ application/
│  │     ├─ ports.ts                interfaces to the outside world
│  │     ├─ container.ts            DI container
│  │     ├─ format-registry.ts
│  │     ├─ plugin-registry.ts      route planning over the format graph
│  │     ├─ plugin-loader.ts        PluginModule factories + status reporting
│  │     ├─ conversion-engine.ts    the pipeline
│  │     ├─ size-estimator.ts
│  │     ├─ job-queue.ts            command pattern, concurrency, pause/resume/cancel
│  │     ├─ commands.ts             Convert, Merge/Split/Compress PDF, OCR, Extract images
│  │     └─ event-bus.ts
│  ├─ infrastructure/
│  │  ├─ bootstrap.ts               composition root
│  │  ├─ detection/                 magic-byte detector, metadata probe
│  │  ├─ fs/                        safe filesystem, path sanitisation
│  │  ├─ process/                   shell-free process runner
│  │  ├─ tools/                     external tool discovery
│  │  ├─ persistence/               history/favorites/settings repository
│  │  ├─ pdf/                       pdf-lib toolkit, Ghostscript rasteriser
│  │  ├─ ocr/                       tesseract.js service
│  │  ├─ speech/                    document → script → chunks; Kokoro worker process and its manager
│  │  └─ plugins/
│  │     ├─ ffmpeg/                 audio + image gap-filler
│  │     ├─ image/                  sharp/libvips, ICO encoder
│  │     ├─ documents/              Markdown/HTML/RTF/DOCX/EPUB/PPTX/XLSX/PDF built-ins
│  │     ├─ speech/                 read-aloud converter (voicing, resume cache, chapters, encoding)
│  │     ├─ external/               LibreOffice, Pandoc, ImageMagick, FluidSynth
│  │     └─ manifest/               declarative JSON plugins
│  ├─ main/                         Electron main: window, IPC, HTML→PDF, PDF rasteriser, previews
│  ├─ preload/                      contextBridge API
│  ├─ shared/ipc.ts                 renderer ↔ main contract
│  └─ renderer/                     React UI (+ raster.html helper page for pdf.js)
├─ plugins/                         shipped manifest plugins (cwebp, JPEG XL)
├─ tests/
│  ├─ unit/                         engine, queue, registry, security
│  ├─ integration/                  real conversions through the full stack
│  └─ e2e/                          Playwright drives the built Electron app
└─ docs/
```

## 4. Core domain model

```mermaid
classDiagram
  class FormatDescriptor {
    id: FormatId
    name
    category: audio|image|document
    extensions[]
    mimeTypes[]
    lossy? supportsTransparency? supportsMetadata? supportsArtwork?
    textBased?
    magic?[]
  }
  class InputFile {
    path
    name
    size
    format: FormatId
    category
    encoding?
  }
  class ConversionOptions {
    audio: bitrate, sampleRate, channels, normalize, preserveMetadata, preserveArtwork
    image: width, height, fit, crop, quality, background, watermark, icoSizes, preserveMetadata
    document: ocr, ocrLanguage, pageSize, marginInches, rasterDpi
    collision: rename|overwrite|skip
  }
  class ConverterPlugin {
    <<interface>>
    id
    name
    category
    supportedInputs[]
    supportedOutputs[]
    priority?
    canConvert(from,to)?
    validate(InputFile) ValidationResult
    convert(ConversionRequest, ConversionContext) ConversionResult
  }
  class ConversionRequest {
    input: InputFile
    outputFormat
    outputPath
    options
    isFinalStep
  }
  class ConversionContext {
    signal: AbortSignal
    tempDir
    reportProgress(f)
    log(level,msg)
  }
  class JobSnapshot {
    id
    kind
    status
    progress
    stage
    inputs[]
    outputs[]
    warnings[]
    error?: JobError
    route?[]
    spec
  }
  class ConversionError {
    code: ErrorCode
    message
    detail?
    retryable
  }
  ConverterPlugin ..> ConversionRequest
  ConverterPlugin ..> ConversionContext
  ConversionRequest --> InputFile
  ConversionRequest --> ConversionOptions
  InputFile --> FormatDescriptor
  JobSnapshot --> ConversionError : error
```

**Job state machine** (`src/core/domain/job.ts`; invalid transitions throw):

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running
  queued --> paused
  queued --> cancelled
  running --> completed
  running --> failed
  running --> cancelled
  running --> paused : pause = abort, will restart
  paused --> queued : resume
  paused --> cancelled
  failed --> queued : retry
  cancelled --> queued : retry
  completed --> queued : run again
```

**Error codes** are stable strings: `INPUT_NOT_FOUND`, `INPUT_EMPTY`, `INPUT_TOO_LARGE`, `UNSUPPORTED_FORMAT`, `NO_CONVERTER_ROUTE`, `CORRUPT_INPUT`, `MISSING_CODEC`, `MISSING_TOOL`, `PERMISSION_DENIED`, `INSUFFICIENT_DISK_SPACE`, `PATH_TRAVERSAL`, `OUTPUT_EXISTS`, `CANCELLED`, `INTERRUPTED`, `TIMEOUT`, `TOOL_FAILED`, `VERIFICATION_FAILED`, `INVALID_OPTIONS`, `INTERNAL`. `toConversionError()` maps Node errno values (`ENOENT`, `EACCES`, `ENOSPC`…) onto them. The UI maps each code to a fix-it hint (`src/renderer/src/lib/format.ts`).

## 5. Converter engine

`src/core/application/conversion-engine.ts` implements the pipeline from the spec:

```mermaid
flowchart LR
  A[Input file] --> B[Validation]
  B --> C[Format detection]
  C --> D[Converter selection<br/>route planning]
  D --> E[Processing pipeline<br/>one hop per plugin]
  E --> F[Verification]
  F --> G[Output generation]
```

| Stage | What happens | Failure codes |
|---|---|---|
| **Validation** | Output format exists. The input exists, is a regular file, isn't empty and is under the size limit. The output folder can be created and is writable (checked by actually writing a probe file). | `UNSUPPORTED_FORMAT`, `INPUT_*`, `PERMISSION_DENIED` |
| **Format detection** | The first 64 KB is matched against magic bytes (including signatures contributed by plugins), plus text-encoding detection. Content wins over the extension; mismatches are logged and shown in the UI. | `UNSUPPORTED_FORMAT` |
| **Converter selection** | `PluginRegistry.planRoute()`: BFS over the format graph (≤ 3 hops), fewest hops first, then highest total priority. A metadata probe feeds the size estimate, and the pre-flight disk check requires the estimate plus a 50 MB margin. `skip` collisions short-circuit here. | `NO_CONVERTER_ROUTE`, `INSUFFICIENT_DISK_SPACE` |
| **Processing** | For each hop: `plugin.validate()`, then `plugin.convert()` into the job's private temp dir. Progress is mapped from each hop into overall job progress, and cancellation is checked between hops. | `CORRUPT_INPUT`, `MISSING_CODEC`, `TOOL_FAILED`, `TIMEOUT`, `CANCELLED` |
| **Verification** | Output is non-empty, and its detected format matches the target (skipped for text formats, which have no signature). | `VERIFICATION_FAILED` |
| **Output generation** | The verified file is moved into the output folder with a no-clobber `link()` (atomic `EEXIST`), retrying the rename policy if a parallel job took the name. Extra outputs (PDF pages, extra CSV sheets) are placed alongside. The temp dir is always removed. | `OUTPUT_EXISTS` |

**Why a route planner?** Pairwise converters don't scale: N formats need N² converters. Treating formats as nodes and plugins as edges means one new plugin unlocks many pairs. For example, the 40-line `HtmlToPdfPlugin` gives PDF output to Markdown, DOCX, EPUB, RTF, TXT, XLSX and CSV. When a better direct converter is installed (LibreOffice, priority 85), the planner prefers it automatically.

**Command pattern.** Each job is a `JobCommand` (`execute(ctx)` plus a plain-data `spec`). Because commands can be re-run, retry, resume-after-pause and "run again after a crash" all execute the same command. The spec is persisted, so interrupted jobs can be rebuilt after a restart (`ipc-handlers.ts` → `requeue`, which re-validates every field).

**Event-driven progress.** The queue publishes `job.added`, `job.updated` (progress throttled to 10 Hz), `job.log`, `job.removed` and `queue.state` on the `EventBus`. The main process forwards them over one IPC channel, and the history repository subscribes to persist state changes.

## 6. Plugin framework

There are two kinds of plugin, with different trust levels.

### 6.1 Code plugins (first-party, in-process)

```ts
// src/core/application/plugin-loader.ts
interface PluginModule {
  id: string; name: string; description: string;
  load(env: PluginEnvironment): Promise<{ plugins: ConverterPlugin[]; notes?: string[] }>;
}
```

A module is a **factory that probes the machine**. For example, `ffmpegAudioModule` locates FFmpeg, parses `ffmpeg -encoders`, and only advertises output formats whose encoder exists. This is how *missing codecs* are handled: the format never appears as a target instead of failing halfway. Modules that find nothing return no plugins plus a human-readable note. The Formats page shows these notes ("LibreOffice not found. Install it for…").

| Module | Provides | Priority |
|---|---|---|
| `ffmpeg-audio` | MP3, WAV, FLAC, AAC, M4A, ALAC, OGG, Opus, AIFF, WMA, AMR (in ↔ out), plus the soundtrack of any video container; resample, channels, bitrate, loudness/peak normalisation, tags, cover art | 80 |
| `ffmpeg-video` | MP4, MKV, WebM, MOV, AVI, WMV, FLV, MPEG, TS, 3GP, OGV in ↔ out; → GIF (two-pass palette), PNG/JPEG still frame. Per-stream copy-or-encode (lossless remux), H.264/H.265/VP9/AV1, resolution, fps, trim, remove audio, subtitles kept in MKV, GPU encoders with software fallback | 80 |
| `ffmpeg-image` | BMP/ICO → PNG, any → BMP (gap filler) | 20 |
| `speech` | TXT, MD, HTML, DOCX, EPUB → MP3, M4B, M4A, Opus, OGG, FLAC, WAV, read aloud by the Kokoro voice model; PDF and other documents reach it through their TXT/HTML converters | 60 |
| `sharp-image` | JPEG, PNG, WebP, AVIF, GIF, TIFF, SVG → same + ICO, SVG; resize, crop, quality, watermark, EXIF/ICC, transparency, animation | 70 |
| `builtin-documents` | MD↔HTML, HTML→TXT/RTF/DOCX/EPUB, RTF→HTML/TXT, DOCX→HTML/TXT, EPUB→HTML, PPTX→HTML (text), XLSX/XLS/CSV↔XLSX/CSV/HTML, PDF→TXT (OCR fallback)/PNG/JPG, JPG/PNG→PDF, HTML→PDF (Chromium) | 30–50 |
| `libreoffice` | DOC/DOCX/ODT/RTF/TXT/HTML ↔ PDF/DOCX/DOC/ODT/RTF/TXT/HTML; XLS(X)/CSV; PPT(X)→PDF | 85 |
| `pandoc` | MD/HTML/DOCX/ODT/EPUB/RTF/CSV → MD/HTML/DOCX/ODT/EPUB/RTF/TXT | 60 |
| `imagemagick` | HEIC, camera RAW and everything its delegates can read or write | 40 |
| `fluidsynth` | MIDI → WAV (then any audio format via the route planner) | 50 |

### 6.1.1 Video specifics

- **Copy or encode, per stream.** When only the container changes and the target can hold the source codecs (H.264 MP4 → MKV, say), streams are copied: seconds instead of minutes, with no quality loss. Any filter (resize, fps), trim, explicit codec, or a same-format job (MP4 → MP4, meaning "make it smaller") forces a re-encode. Audio is decided separately, so a VP9 → MP4 job can copy audio while encoding video.
- **GPU encoders are tested, not assumed.** FFmpeg builds often list NVENC, Quick Sync and AMF regardless of the hardware present. Each candidate encodes a 0.2 s test clip once at startup, and the Formats page reports the ones that work. If a GPU encode still fails on a real file (driver limits, odd sizes), the job retries in software and says so.
- **Cover art isn't video.** `primaryVideo()` skips one-frame `attached_pic` streams, so an MP3 with album art is never offered video targets, and an MP4 with a cover keeps its real video track.
- **Detection:** MP4 is told apart from M4A by ftyp brand (`M4A ` vs `isom`/`mp42`). MKV and WebM are told apart by EBML DocType, and WMV and WMA by the ASF video stream GUID. MPEG-TS is recognised by a 0x47 sync byte every 188 (or 192) bytes.

### 6.1.2 Read-aloud specifics

```
document ──► script ──────────────► passages ──► speech worker ──► audio.f32 ──► FFmpeg ──► M4B / MP3 …
            (chapters, headings,     (≤260 chars,   (Kokoro-82M,     (resume       (chapters
             paragraphs, cleaned)     with pauses)   own process)     cache)        from headings)
```

- **Reading the document.** HTML-like inputs (HTML, Markdown, DOCX via mammoth, EPUB spine items) are walked as a tree: code blocks, images, scripts and footnote markers are skipped, tables are read row by row. The chapter level is the highest heading level that occurs more than once, so a single `<h1>` title doesn't make the whole book one chapter. A heading with no text of its own ("Part One" straight before "Chapter 1") is read at the start of the next chapter rather than becoming a two-second chapter. Plain text and PDF text get page-furniture removal (lines repeated at the top or bottom of at least 40 % of pages, and page numbers), de-hyphenation, line joining, and chapter detection from lines like "Chapter 3" or "Epilogue".
- **Cleaning for the ear.** URLs are read as their domain, e-mail addresses as "name at host dot com", citation markers like `[12]` are dropped, ligatures are unfolded. Kokoro's own normaliser handles numbers, money, times and titles (Dr., Mr.).
- **Passages.** Sentences (abbreviation-aware) are packed into passages of at most 260 characters, under the model's 510-token limit even after "$12.50" expands to words. Each passage is trimmed of the model's own leading and trailing silence and followed by a deliberate pause: 150 ms between passages, 500 ms after a paragraph, 750 ms after a heading, 1.4 s at a chapter end, all scaled by the pace.
- **Out of process.** Inference in Electron's main process stalled its event loop for up to 2.2 s per passage, and onnxruntime-node crashes when loaded in worker threads. So the model runs in an Electron `utilityProcess` (a plain Node child process in tests), started on first use and stopped after 90 s idle to return its ~600 MB. If it crashes, the passage fails and the next call starts a fresh worker.
- **Resumable.** Passages are written to a raw sample file in `userData/cache/speech-resume/<hash>`, keyed by the passages, voice, pace and model. Pausing, cancelling, a crash or a reboot therefore costs at most one passage: the next run continues from the state file. Caches are removed on success, and abandoned ones after 14 days.
- **One-time download.** The fp32 model (326 MB) comes from Hugging Face into `userData/models` on first use, with progress shown in the job and on the sample button. No document text is sent anywhere. fp32 was chosen over the 92 MB int8 build because it ran faster on the CPU we measured (about 2× vs 1.3× real time on an Intel Core Ultra 5 125U). DirectML failed on the model's ConvTranspose layers, so inference is CPU-only.
- **Faster read-aloud (opt-in, Settings → Performance).** `SpeechPool` runs 2–3 engine processes with 4 threads each instead of one with half the cores, and the plugin keeps twice that many passages in flight while still writing them, and the resume state, in order. Until the model is on disk only one engine runs, so it downloads once. Measured on the 125U (× real time): 1×7 2.19 (default), 1×12 1.96, 2×4 2.59, 3×4 2.75, 4×3 2.88; a real 3-chapter job took 56.8 s instead of 72.5 s with identical audio length and chapter times. Each process holds about 1.1 GB, which is why it's off by default.
- **Encoding.** FFmpeg reads the float samples and an `FFMETADATA` file with one `[CHAPTER]` per chapter plus title, album, genre `Audiobook` and the voice name. M4B, M4A, MP3 (ID3 CHAP), Opus, OGG and FLAC keep the chapters. WAV works without FFmpeg.

### 6.2 Manifest plugins (third-party, declarative, sandboxed)

New formats and tools can be added **without modifying or recompiling the app**. Drop a JSON file into `<resources>/plugins` or `<userData>/plugins`:

```json
{
  "schemaVersion": 1,
  "id": "jpeg-xl",
  "name": "JPEG XL (libjxl)",
  "category": "image",
  "command": "cjxl",
  "defaults": { "quality": 90 },
  "formats": [{ "id": "jxl", "name": "JPEG XL", "category": "image", "extensions": ["jxl"],
                "mimeTypes": ["image/jxl"], "magic": [{ "offset": 0, "hex": "ff0a" }] }],
  "conversions": [
    { "from": ["png", "jpg"], "to": ["jxl"], "args": ["{input}", "{output}", "-q", "{quality}"] },
    { "from": ["jxl"], "to": ["png"], "command": "djxl", "args": ["{input}", "{output}"] }
  ]
}
```

This manifest adds a format the core has never heard of (with detection, via `magic`) and its converters. Because the route planner chains plugins, JPEG XL then also becomes reachable from WebP, AVIF, TIFF and so on through PNG.

**Sandbox guarantees** (`src/infrastructure/plugins/manifest/manifest-plugin.ts`):

1. **No plugin code runs in the app.** A manifest is data, validated against a schema.
2. **Commands are spawned without a shell**, so arguments are never parsed as shell syntax.
3. **Placeholders are whitelisted.** `{input}`, `{output}` and `{tempDir}` expand to paths the engine generated. `{quality}`, `{width}`, `{height}`, `{bitrate}` and `{sampleRate}` expand to integers clamped by the IPC validator. Nothing else is allowed.
4. **Shells and interpreters are refused as commands:** `cmd`, `powershell`, `bash`, `sh`, `python`, `node`, `perl`, `mshta`, `rundll32`, `env`, `sudo`…
5. **Each tool runs with `cwd` set to the job's private temp dir**, a minimal environment and a timeout. Abort kills the whole process tree.

The production roadmap moves first-party code plugins into an Electron `utilityProcess` as well (see roadmap §2.2), so a crash in a native module can't take down the main process.

## 7. Persistence

**MVP:** `JsonHistoryRepository` (`src/infrastructure/persistence`) stores jobs (capped at 1,000), favorites and settings in `<userData>/history.json`. Writes are debounced and atomic (temp file + rename). At startup, `recoverInterrupted()` turns jobs left running or queued by a crash into `INTERRUPTED` failures that the History view can re-run.

**Production:** a database is warranted once history grows or search is needed. It goes behind the same `HistoryRepository` port, so no caller changes. Proposed SQLite schema (`better-sqlite3`, WAL mode):

```sql
CREATE TABLE jobs (
  id            TEXT PRIMARY KEY,               -- UUID
  kind          TEXT NOT NULL CHECK (kind IN ('convert','pdf-merge','pdf-split','pdf-compress','ocr','extract-images')),
  title         TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('queued','running','paused','completed','failed','cancelled')),
  progress      REAL NOT NULL DEFAULT 0,
  spec_json     TEXT NOT NULL,                  -- serialised command spec, for re-run
  route_json    TEXT,                           -- ["docx→html (builtin-markup)", ...]
  error_code    TEXT,
  error_message TEXT,
  error_detail  TEXT,
  bytes_written INTEGER,
  created_at    INTEGER NOT NULL,               -- epoch ms
  started_at    INTEGER,
  finished_at   INTEGER
);
CREATE INDEX jobs_created ON jobs(created_at DESC);
CREATE INDEX jobs_status  ON jobs(status) WHERE status IN ('queued','running','paused');

CREATE TABLE job_files (
  job_id   TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  role     TEXT NOT NULL CHECK (role IN ('input','output')),
  ordinal  INTEGER NOT NULL,
  path     TEXT NOT NULL,
  format   TEXT,
  bytes    INTEGER,
  PRIMARY KEY (job_id, role, ordinal)
);
CREATE INDEX job_files_path ON job_files(path);

CREATE TABLE job_logs (
  job_id  TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  seq     INTEGER NOT NULL,
  at      INTEGER NOT NULL,
  level   TEXT NOT NULL CHECK (level IN ('debug','info','warn','error')),
  message TEXT NOT NULL,
  PRIMARY KEY (job_id, seq)
);

CREATE TABLE favorites (
  id           TEXT PRIMARY KEY,
  label        TEXT NOT NULL,
  from_format  TEXT,
  to_format    TEXT NOT NULL,
  options_json TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  use_count    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);

CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
```

## 8. Security model

| Threat | Mitigation | Where |
|---|---|---|
| **Executing uploaded files** | Inputs are only ever read as bytes. `openOutput` refuses anything that isn't a job output or under the output folder, and refuses executable extensions. Rendered HTML runs with **JavaScript disabled**. pdf.js runs with `isEvalSupported: false`. Previews show text as text. | `ipc-handlers.ts`, `electron-html-renderer.ts`, `builtin-documents.plugin.ts` |
| **Malicious documents fetching resources** | The HTML→PDF window's session cancels every request except `data:` and `file:` inside the document's own folder. The rasteriser window blocks the network. EPUB/DOCX writers drop scripts, event handlers and `javascript:` URLs, and embed only inline images. | `electron-html-renderer.ts`, `html-utils.ts` |
| **Path traversal** | Output names are sanitised (separators, `..`, reserved Windows names, control chars, length). Every output path is checked with `assertInside(outputDir)`. Extracted archive images are named by counter, never by archive path (zip-slip). Temp dirs can only be deleted inside the app's temp root. | `path-safety.ts`, `node-file-system.ts`, `pdf-toolkit.ts` |
| **Command injection** | Every tool is spawned with `shell: false` and an argument array. `.cmd`/`.bat` shims are never resolved from PATH. Manifests can't name interpreters. | `node-process-runner.ts`, `tool-locator.ts`, `manifest-plugin.ts` |
| **Decompression bombs** | libvips pixel limit (≈268 MP). ZIP-based documents are refused if they inflate beyond 1 GB. The input size limit is configurable (default 20 GB). | `sharp-image.plugin.ts`, `office.ts` |
| **Untrusted renderer** | `sandbox: true`, `contextIsolation`, no `nodeIntegration`, strict CSP (`script-src 'self'`, which is strict enough that it blocks Playwright's own `eval`), permission requests denied, navigation and popups blocked. The IPC sender is checked against the main window, and every argument is type-checked and clamped. Audio playback uses opaque tokens, not paths. | `main/index.ts`, `ipc-validate.ts`, `index.html` |
| **Secure temp files** | One private temp dir per job (`mkdtemp`, mode 0700), always removed in `finally`, and purged at startup in case of a crash. Partial outputs never appear in the user's folder, because only verified files are moved there. | `node-file-system.ts`, `conversion-engine.ts` |
| **Speech model** | The voice model runs in a separate utility process with no window and only a message channel to the app. It is downloaded over HTTPS from Hugging Face once; document text never leaves the machine. Voice ids and pace are validated against a fixed list and range at the IPC boundary. | `kokoro-worker.ts`, `kokoro-synthesizer.ts`, `ipc-validate.ts` |
| **Plugin isolation** | Third-party extension is declarative only (§6.2). LibreOffice runs with a throw-away profile per job (no user macros). Ghostscript runs with `-dSAFER`, Pandoc with `--sandbox`. | plugins |

## 9. UI

The UI has six views behind a left rail, plus a queue dock that is always visible. The recurring visual idea is the **route strip**: formats are stations and each converter is the line between two stations, coloured by category (audio teal, images plum, documents amber). It shows the user exactly how a file will be converted, including any intermediate steps.

### Wireframes

```
┌──┬──────────────────────────────────────────────────────┬────────────────────────┐
│◆ │ [+ Add files] [Add folder]        Convert all to [▾]  │ Quarterly report.docx  │
│⇄ │──────────────────────────────────────────────────────│ ┌────────────────────┐ │
│▤ │ File            Type   Details   Size  Convert to Est │ │  preview / art /   │ │
│≡ │ banner.png      ●PNG   1600×1000 25KB  [WebP ▾] 487KB │ │  audio player      │ │
│◷ │ Evening.mp3     ●MP3   0:08      196KB [FLAC ▾] 413KB │ └────────────────────┘ │
│▦ │ report.docx     ●DOCX            9KB   [PDF  ▾]  —    │ Type DOCX (contents)   │
│  │ …                                                     │ Route                  │
│  │            (drop zone overlay while dragging)         │ ○━━━━━━○━━━━━━━●       │
│  │                                                       │ DOCX  HTML   PDF       │
│  │                                                       │ Audio / Image / Doc    │
│  │                                                       │ settings (per category)│
│⚙ │                                                       │ [ Convert 7 files ] ☆  │
├──┴──────────────────────────────────────────────────────┴────────────────────────┤
│ ❚❚ 2 running, 5 waiting   [song.mp3 ▓▓▓▓░░ 62%] [doc.pdf ▓▓░░░░ 30%]  Job monitor │
└──────────────────────────────────────────────────────────────────────────────────┘

Dashboard (empty Convert view):   Jobs:                                 PDF tools:
┌───────────────────────────┐     ┌──────────────────┬───────────────┐  ┌────────┬────────┐
│   Drop files or folders   │     │ All|Active|Failed│ title, status │  │ Merge  │ Split  │
│ ●12 audio ●12 img ●14 doc │     │ job ▓▓▓▓▓░ 70% ❚❚✕│ error + hint  │  ├────────┼────────┤
│  [Add files] [Add folder] │     │ job ▓▓▓▓▓▓ Done 🗑│ route, outputs│  │Compress│  OCR   │
├─────────────┬─────────────┤     │ job ░░░░░░ Failed↻│ [Open][Show]  │  ├────────┼────────┤
│ Favorites   │ Recent jobs │     │                  │ live log      │  │Extract │        │
└─────────────┴─────────────┘     └──────────────────┴───────────────┘  └────────┴────────┘
```

### Screenshots (taken by the end-to-end test from the real app)

| | |
|---|---|
| ![Batch](images/batch.png) | ![Read aloud](images/read-aloud.png) |
| ![Video inspector](images/video-inspector.png) | ![Audio inspector](images/audio-inspector.png) |
| ![Jobs](images/jobs.png) | ![Formats](images/formats.png) |
| ![Dashboard](images/dashboard.png) | ![Dark mode](images/dashboard-dark.png) |

## 10. Technology stack rationale

| Choice | Why | Alternatives considered |
|---|---|---|
| **Electron + React + TypeScript** | The spec's preferred stack. A mature cross-platform desktop shell. Chromium gives a free, high-quality **HTML→PDF engine** (`printToPDF`) and a canvas for pdf.js rasterisation. A single language across all layers. | **Tauri:** smaller binaries, but no bundled Chromium for PDF printing, and native-module plugins (sharp) would need sidecars. **.NET MAUI/WPF:** strong on Windows, weaker on macOS/Linux parity, and the media libraries are thinner. |
| **FFmpeg / FFprobe** (external) | The de facto audio toolkit, covering every codec in the spec. Running it out of process gives multi-core encoding without blocking the UI, and lets it be killed on cancel. | Native bindings (fluent-ffmpeg is just a CLI wrapper; libav bindings are fragile across platforms). |
| **sharp / libvips** | Fast, streaming, low-memory image processing (libvips processes in tiles). Prebuilt binaries for Windows, macOS and Linux include AVIF, WebP, TIFF and SVG. | ImageMagick (slower and heavier; kept as an optional plugin for HEIC/RAW), Jimp (pure JS, slow). |
| **ImageMagick** (optional) | HEIC and RAW need patent-encumbered HEVC and libraw, which can't be bundled in libvips' prebuilt binaries. | libheif-js (WASM, slow), dcraw. |
| **LibreOffice headless** (optional) | The only free engine with good DOC/DOCX/PPTX/XLSX → PDF fidelity. | Commercial SDKs (Aspose, Apryse): better fidelity, licence cost. |
| **Pandoc** (optional) | The best structural converter for Markdown, EPUB, ODT and DOCX. | — |
| **pdf-lib** | Pure-JS merge, split, image extraction and image→PDF. No native dependencies. | qpdf (external), PDFium bindings. |
| **pdf.js** | Text extraction and page rendering, maintained by Mozilla, run with eval disabled. | PDFium: the spec suggests it. It's the better renderer, but needs native bindings; it's in the production roadmap behind the same `PdfRasterizer` port. |
| **Ghostscript** (optional) | Real PDF compression (image downsampling) and fast rasterisation. | — |
| **tesseract.js** | Tesseract OCR in a worker thread, no install needed, and it can write searchable PDFs. | Native Tesseract CLI (faster; can be added as a plugin later). |
| **mammoth, marked, turndown, SheetJS, docx, JSZip** | Small, pure-JS libraries that make the app useful with **no external tools installed**: DOCX, Markdown, HTML, XLSX, CSV, EPUB and RTF all work out of the box. | — |
| **Vitest + Playwright** | Fast TypeScript-native unit and integration tests. Playwright can drive the packaged Electron app. | Jest, Spectron (deprecated). |
| **electron-vite + electron-builder** | One config builds the main, preload and renderer bundles. The builder produces NSIS, DMG, AppImage and deb packages, with code-signing and auto-update hooks. | Electron Forge. |
