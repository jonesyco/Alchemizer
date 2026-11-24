# Alchemizer: Roadmaps, testing, deployment, performance

Companion to [architecture.md](architecture.md).

## 1. MVP roadmap and current status

The MVP is implemented in this repository. "Verified" means an automated test exercises it against real tools, or the end-to-end run drove it through the built Electron app.

| Area | Feature | Status |
|---|---|---|
| **Engine** | Validation → detection → route planning → processing → verification → output | Done, unit + integration tests |
| | Multi-hop routes (e.g. DOCX → HTML → PDF) | Done, verified in the app |
| | Magic-byte detection, extension-mismatch warning, text-encoding detection | Done, tested (incl. disguised files) |
| | Size estimate + pre-flight disk-space check | Done (audio and images; documents show "—") |
| | Collision policy (rename / overwrite / skip), atomic no-clobber placement | Done, tested |
| **Queue** | Command pattern, parallelism, pause/resume/cancel/retry, pause-all | Done, tested |
| | Event-driven progress (throttled), per-job logs, structured errors with fix-it hints | Done |
| | Recovery of jobs interrupted by a crash, re-run from History | Done |
| **Audio** | MP3, WAV, FLAC, AAC, M4A, ALAC, OGG, Opus, AIFF, WMA, AMR in ↔ out | Done, all 10 encoders tested |
| | Bitrate, sample rate (snapped for Opus/AMR), channels, loudness/peak normalisation | Done, tested |
| | Tag + album-art preservation, warning when the target can't hold art | Done, tested |
| | MIDI → audio | Done when FluidSynth + a SoundFont are installed (**not tested here**) |
| **Video** | MP4, MKV, WebM, MOV, AVI, WMV, FLV, MPEG, TS, 3GP, OGV in ↔ out; → GIF, still frame, any audio format | Done, every container round-trip tested |
| | Lossless remux, H.264/H.265/VP9/AV1, resolution, fps, quality, trim, remove audio, subtitles (MKV) | Done, tested |
| | GPU encoding (NVENC, Quick Sync, AMF, VideoToolbox) with per-machine probing and software fallback | Done, verified on Intel Quick Sync |
| | In-app preview: poster frame + seekable player (HTTP Range streaming) | Done, verified in the app |
| **Read aloud** | TXT, MD, HTML, DOCX, EPUB, PDF (incl. OCR) → MP3, M4B, M4A, Opus, OGG, FLAC, WAV with 23 English voices and four paces | Done, tested with a stand-in worker; real model verified in an opt-in test and in the app |
| | Chapters from headings (M4B, MP3, Opus, OGG, FLAC), PDF page-furniture removal, URL/e-mail/citation clean-up | Done, tested |
| | Resume after pause, cancel or crash; out-of-process model; voice samples; word count and listening-time estimate | Done, tested |
| **Images** | JPEG, PNG, WebP, AVIF, GIF, TIFF, SVG in; + ICO, SVG (embedded raster) out | Done, tested |
| | BMP/ICO in, BMP out (FFmpeg) | Done, tested |
| | HEIC, camera RAW | Via ImageMagick when installed (**not tested here**) |
| | Resize/fit, crop, quality, EXIF/ICC, transparency flattening, watermark, animated GIF/WebP | Done, tested |
| **Documents** | MD, HTML, TXT, RTF, DOCX, EPUB, CSV, XLSX/XLS, PDF (text), PPTX (text outline) built in | Done, tested |
| | PDF output from any of the above (Chromium) | Done, verified in the app |
| | DOC, ODT, PPT, full-fidelity PPTX/XLSX/DOCX → PDF | Via LibreOffice/Pandoc when installed (**not tested here**) |
| | OCR for scanned PDFs (automatic fallback in PDF → TXT) and images; searchable-PDF output | Done, opt-in test passes |
| | Merge, split (ranges), compress (Ghostscript or lossless fallback), extract embedded images (PDF, DOCX, PPTX, XLSX, ODT, EPUB) | Done, tested |
| **Plugins** | Code plugin modules with capability probing (missing tools/codecs hidden, explained on Formats page) | Done |
| | Declarative JSON manifest plugins (new formats + tools, sandboxed) | Done, validator tested (cwebp, JPEG XL examples shipped) |
| **UI** | Dashboard, drag-and-drop files and folders, batch manager, per-file targets, input preview (image thumbnail, album art + playback, text), format-specific options, estimated size, route strip, job monitor with logs, history, favorites, formats page, settings, light/dark | Done, e2e screenshots in `docs/images` |
| **Security** | Sandboxed renderer, CSP, IPC validation, shell-free spawning, path-traversal checks, private temp dirs, JS-disabled rendering | Done, unit tests for sanitisation and manifests |

### Known MVP limitations (deliberate, and on the roadmap)

- **Pause restarts the job.** External encoders can't be frozen portably (Windows has no SIGSTOP). Pausing a running job aborts it, and resume starts that file again. Already-finished files in a batch are unaffected, because each file is its own job. Read-aloud jobs are the exception: they resume from the last finished passage.
- **Read-aloud is English only and CPU-bound.** Kokoro's JavaScript runtime ships American and British English voices. On a 15 W laptop CPU it reads at about 2× real time, so a 10-hour book takes about 5 hours; desktop CPUs are faster. Text in other languages is read with English pronunciation (the job warns when most of the text isn't in Latin script).
- **Code plugins run in the main process.** They are first-party. Third-party extension is manifest-only, so it is sandboxed by construction.
- **PDF operations load the whole file into memory** (pdf-lib, pdf.js). Audio and image paths stream (FFmpeg and libvips process incrementally).
- **Hardware acceleration is used for video encoding only.** Audio and image codecs have no mainstream GPU encoders, and libvips already uses SIMD (Highway). Decoding stays on the CPU (`-hwaccel` interacts badly with software filters); GPU decode is a Phase 2 item. VAAPI on Linux isn't used yet because it needs an explicit upload filter graph.
- **History is a JSON file**, not SQLite. The schema is designed (architecture §7) and sits behind the existing port.
- **OCR language data downloads on first use** (≈10 MB per language, cached afterwards).
- **Only tested on Windows 11.** The code is cross-platform (tool locator paths for macOS and Linux included), but CI on all three platforms is part of the production work.

## 2. Production roadmap

### 2.1 Phase 1: Harden (≈4–6 weeks)
- Cross-platform CI matrix (Windows, macOS arm64/x64, Ubuntu) running unit, integration and e2e tests.
- **Bundle tools**: ship a licence-compatible FFmpeg build (LGPL configuration, or GPL with source offer) under `resources/bin`. The locator already checks there first. Bundle `eng.traineddata` for offline OCR.
- Code signing (Authenticode, Apple notarisation) and auto-update (electron-updater with signed differential updates).
- Crash reporting (Sentry/Crashpad) with **no file names or paths** in payloads. Opt-in usage metrics.
- SQLite repository (§7 schema) with migrations; history search and filters.
- Corpus testing: a few hundred real-world files per format (malformed, huge, exotic) in nightly runs. Fuzz the magic detector and the RTF parser.

### 2.2 Phase 2: Isolation and scale
- Run each code plugin's work in an Electron **`utilityProcess`** with a resource budget. A crash or memory leak in a native module (sharp, tesseract) fails one job, not the app.
- Optional OS-level sandboxing of external tools: AppContainer/Job Objects on Windows, `sandbox-exec` profiles on macOS, bubblewrap/seccomp on Linux. This would restrict tools to reading the input and writing the temp dir.
- True suspend/resume for long encodes (Job Object suspend on Windows, SIGSTOP/SIGCONT on POSIX), keeping restart as the fallback.
- Streaming PDF operations (qpdf or PDFium bindings) for multi-GB PDFs. PDFium-based rasteriser behind the `PdfRasterizer` port.
- Watch folders (auto-convert anything dropped into a folder) and CLI mode reusing the same engine (`alchemizer in.docx --to pdf`).

### 2.3 Phase 3: Breadth
- Read aloud: more languages (Kokoro's Python voices for Spanish, French, Japanese and others, or Piper voices), a pronunciation dictionary for names and jargon, one file per chapter, cover art from EPUB/DOCX in M4B files, GPU inference once DirectML or WebGPU handle the model's ConvTranspose layers.
- Video: GPU decoding, VAAPI on Linux, HDR → SDR tone mapping, burned-in subtitles, two-pass target-size encoding ("fit in 25 MB"), audio track selection for multi-language files.
- Plugin marketplace: signed manifest bundles, and WASM-based code plugins (WASI, no filesystem beyond granted dirs) for logic that can't be expressed declaratively.
- More formats: JPEG XL natively (once libvips ships it), WebVTT/SRT subtitles, DjVu, XPS, Apple Pages/Numbers/Keynote (via LibreOffice import filters).
- Presets per destination ("Email-friendly PDF", "Podcast MP3 −16 LUFS", "Web images 1600 px").

## 3. Testing strategy

| Level | What | Tooling | Where |
|---|---|---|---|
| **Unit** | Route planning, queue state machine and concurrency, engine pipeline with fakes (cancellation, cleanup, collisions, traversal), path sanitisation, manifest validation, magic sniffing, page ranges, ICO and RTF encoders | Vitest | `tests/unit` |
| **Integration** | Real conversions through `bootstrap()`, so the wiring is the same as the app: 10 audio encoders, tags/art/resample/normalise, image transforms and formats, multi-hop document routes, round trips (MD→DOCX→MD, MD→EPUB→TXT, HTML→RTF→TXT, CSV→XLSX→CSV), PDF merge/split/compress/extract, corrupt-input handling | Vitest + FFmpeg + sharp | `tests/integration` |
| **OCR** | tesseract.js recognises text and writes a searchable PDF | Vitest, opt-in (`ALCHEMIZER_TEST_OCR=1`) | `tests/integration/ocr.test.ts` |
| **Read aloud** | Script building and clean-up (unit); the worker protocol, crashes, cancellation, idle shutdown, every input format, chapters, pace, resume, skipped passages, and several engines giving byte-identical output through a stand-in worker that "speaks" tones (integration, runs in CI); the real Kokoro model end to end (opt-in, `ALCHEMIZER_TEST_TTS=1`) | Vitest + FFmpeg | `tests/unit/speech-script.test.ts`, `tests/integration/speech.test.ts` |
| **End-to-end** | Launch the built Electron app, add a mixed batch, convert, inspect jobs, screenshot every view in light and dark | Playwright `_electron` | `tests/e2e` |

Principles:
- **Fixtures are generated**, not committed: FFmpeg `lavfi` tones, sharp-rendered images, docx/pdf-lib documents. This keeps the repo small and the inputs known.
- **Test the contract, not the tool.** Assertions probe outputs (ffprobe streams and tags, sharp dimensions, pdf.js text, magic bytes) rather than comparing bytes, which change between encoder versions.
- **Tests for optional tools skip themselves** when the tool is absent, so the suite stays green on a bare machine and grows richer in CI images that have LibreOffice, Pandoc and friends.
- Coverage targets: domain/application ≥ 90 % lines; every plugin has at least one real conversion per output format; every `ErrorCode` has a test that produces it.
- Production additions: corpus regression (golden metadata per file), fuzzing (detector, RTF, manifest loader), performance benchmarks (§5) with thresholds in CI, and accessibility checks (axe-core via Playwright) on every view.

Run them:

```bash
npm test                      # unit + integration (≈10 s)
ALCHEMIZER_TEST_OCR=1 npm test        # + OCR (downloads language data once)
ALCHEMIZER_TEST_TTS=1 npm test        # + the real voice model (downloads about 330 MB once)
npm run build && npm run test:e2e   # drives the real app, writes screenshots to tests/.tmp/shots
```

## 4. Deployment strategy

- **Packaging:** `npm run package` → electron-builder (`electron-builder.yml`) produces an NSIS installer (Windows), DMG (macOS, hardened runtime) and AppImage + deb (Linux). sharp's native binaries, tesseract.js and onnxruntime-node are `asarUnpack`ed; only the current platform's onnxruntime binaries are packaged, and the browser builds of transformers.js and onnxruntime are left out. The voice model is not bundled (326 MB); it downloads on first use, and offline machines can copy a `models` folder into the app's data folder. Manifest plugins ship in `resources/plugins`. Optional bundled tools go in `resources/bin`.
- **External tools:** the installer can offer to install FFmpeg, LibreOffice and Ghostscript with the platform package manager (`winget`, Homebrew, apt). The app works without them and explains on the Formats page what each one adds.
- **Signing and notarisation:** Authenticode (EV certificate, to avoid SmartScreen warnings) and Apple Developer ID + notarytool. Signing keys live in CI secrets or an HSM, never on dev machines.
- **Updates:** electron-updater against a static release feed (GitHub Releases or S3 + CloudFront). Releases are staged 10 % → 50 % → 100 %, with crash-rate gating between stages.
- **Release pipeline:** a git tag triggers build and test on 3 OSes → sign → upload draft → smoke-test installers on clean VMs (e2e against the installed app) → publish.
- **Enterprise:** MSI via electron-builder, settings pre-seeded from `%ProgramData%`, and update checks that can be turned off by policy.

## 5. Performance optimisation strategy

What is already in place:
- **Parallelism where it pays.** The queue runs N jobs at once (default: half the cores, capped at 4). Each FFmpeg or LibreOffice job is its own process, so the cores are genuinely used. libvips concurrency is set to half the cores so parallel image jobs don't oversubscribe the CPU.
- **Nothing heavy on the UI thread.** Encoding happens in child processes, the libvips thread pool and Tesseract's worker. Progress events are throttled to 10 Hz per job, and estimates are debounced.
- **Streaming and bounded memory.** FFmpeg streams. libvips processes images in tiles, with a small operation cache (64 MB). Format detection reads only 64 KB. Process stdout/stderr retention is capped at 4 MB. Job logs are capped at 500 lines.
- **Cheap failure.** Validation and the disk-space check happen before any encoding. Unsupported pairs are hidden from the picker, so they never fail mid-run. `skip` collisions short-circuit before work starts.
- **Speech sized to the CPU.** The voice model gets half the logical cores (2–8 threads): on the 14-thread test machine, 7 threads ran 50 % faster than 14. One model instance serves all read-aloud jobs; running several in parallel only added contention.
- **No redundant work.** The FFprobe result from `validate()` is reused by `convert()`. The tool locator caches lookups. The route planner prefers direct converters over multi-hop ones.

Next steps, in priority order:
1. **Benchmarks in CI**: a fixed corpus (1 GB of FLAC, 500 JPEGs, 100 DOCX) with throughput and peak-RSS thresholds, so regressions fail the build.
2. **Adaptive concurrency**: scale N down when free RAM drops or the disk is saturated. Give heavy jobs (LibreOffice, OCR) a separate, smaller lane so they don't starve quick image jobs.
3. **Reuse warm workers**: keep one LibreOffice instance per lane via UNO instead of a cold start per job (saves 1–3 s per document), and keep a pool of Tesseract workers.
4. **Avoid intermediate files** for in-memory hops (Markdown → HTML → PDF can pass a buffer).
5. **Streaming PDF** (qpdf or PDFium) for very large PDFs.
6. **A separate lane for video encodes.** A software x264/x265 encode already uses every core, so running several at once only adds contention. Video jobs should get their own concurrency limit (default 1), apart from quick image and document jobs.
