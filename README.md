<div align="center">

<img src="resources/icon.png" width="96" alt="Alchemizer icon">

# Alchemizer

**Convert audio, video, images and documents in one desktop app, and have documents read aloud.**

[![CI](https://github.com/jonesyco/alchemizer/actions/workflows/ci.yml/badge.svg)](https://github.com/jonesyco/alchemizer/actions/workflows/ci.yml)
[![Release](https://github.com/jonesyco/alchemizer/actions/workflows/release.yml/badge.svg)](https://github.com/jonesyco/alchemizer/releases/latest)
![Version](https://img.shields.io/badge/version-0.3.1-2b59c3)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-5b6575)
![Formats](https://img.shields.io/badge/formats-49-0e8c7f)
![GPU encoding](https://img.shields.io/badge/GPU%20encoding-NVENC%20%7C%20Quick%20Sync%20%7C%20AMF%20%7C%20VideoToolbox-5a3fc0)

![Electron](https://img.shields.io/badge/Electron-33-47848F?logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/Node-%E2%89%A520-339933?logo=nodedotjs&logoColor=white)
![FFmpeg](https://img.shields.io/badge/FFmpeg-audio%20%7C%20video-007808?logo=ffmpeg&logoColor=white)
![Kokoro](https://img.shields.io/badge/voices-Kokoro--82M-b86e00)
![Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)

</div>

Drop in files or whole folders. Alchemizer detects each file's real type from its contents and offers every format it can become. When no converter handles a pair directly, it chains two or three together (for example DOCX → HTML → PDF) and shows that route before you start.

![Batch view](docs/images/batch.png)

## What's new

**0.3.1: faster read-aloud and a new icon.** Turn on **Settings → Performance → Faster read-aloud** to read two or three passages at once (about 25–30% faster on a 14-thread laptop, using about 2 GB more memory).

**0.3.0:**

**New name.** Universal Converter is now Alchemizer. Settings, history and the voice model carry over automatically.

**Read aloud.** Turn a document into an audiobook read by a natural English voice. Pick one of 23 voices, play a sample, and get an M4B or MP3 with a chapter for each heading. Everything runs on your computer. See the [changelog](CHANGELOG.md) for the full release notes.

## Features

- **Batch conversion:** files and folders by drag and drop, a different output format per file, conversions run in parallel, and pause, resume, cancel and retry per job. Each job shows what step it's on.
- **Video:** H.264, H.265, VP9 and AV1; resolution, frame rate, quality and trim; lossless remux when only the container changes; GPU encoding when available; video to animated GIF, still frame or soundtrack.
- **Audio:** bitrate, sample rate, mono/stereo, loudness or peak normalisation. Tags and album art are kept.
- **Images:** resize with or without keeping the aspect ratio, crop, quality, watermark, EXIF and colour-profile preservation, and transparency flattening for formats without alpha.
- **Read aloud:** turn TXT, Markdown, HTML, DOCX, EPUB and PDF into MP3 or M4B audiobooks with natural English voices (23 American and British voices, four reading paces, and a sample to listen to first). Headings become chapter markers; PDF page numbers and running headers are left out. The inspector shows how long a document takes to read. A long book that's paused or interrupted carries on from where it stopped, and an optional faster mode reads several passages at once on multi-core CPUs. It runs on your computer: the voice model downloads once (about 330 MB), then works offline.
- **Documents:** anything to PDF, OCR for scanned PDFs (searchable PDF or text), PDF merge, split and compress, and extraction of images embedded in PDF and Office files.
- **Safe by design:** input files are never executed, each job works in a private temp folder, output paths are checked so nothing is written outside the output folder, external tools run without a shell, and the UI is sandboxed.
- **Extensible:** add a new format and the tool that converts it with a JSON file. No code changes or rebuild needed.

## Supported formats

| | Built in | With optional tools |
|---|---|---|
| **Audio** | MP3, WAV, FLAC, AAC, M4A, M4B, ALAC, OGG, Opus, AIFF, WMA, AMR (needs **FFmpeg**) | MIDI → audio (FluidSynth + SoundFont) |
| **Video** | MP4, MKV, WebM, MOV, AVI, WMV, FLV, MPEG, MPEG-TS, 3GP, OGV (needs **FFmpeg**); to GIF, PNG/JPEG frame, or any audio format | GPU encoders are found and tested automatically |
| **Read aloud** | TXT, Markdown, HTML, DOCX, EPUB, PDF → MP3, M4B, M4A, Opus, OGG, FLAC (needs **FFmpeg**) or WAV | Scanned PDFs via OCR; RTF, ODT, DOC, PPTX through the document converters |
| **Images** | JPEG, PNG, WebP, AVIF, GIF, TIFF, SVG, ICO, BMP | HEIC, camera RAW (ImageMagick) |
| **Documents** | PDF, DOCX, HTML, Markdown, TXT, RTF, EPUB, XLSX, CSV, PPTX (text outline) | DOC, ODT, PPT and high-fidelity Office → PDF (LibreOffice), richer EPUB/ODT (Pandoc), strong PDF compression (Ghostscript) |

The **Formats** page in the app shows what is active on your machine and what each missing tool would add. Restart the app after installing a tool.

## Install

Download `Alchemizer-Setup-<version>.exe` from the [latest release](https://github.com/jonesyco/alchemizer/releases/latest) and run it. The installer is not code-signed yet, so Windows SmartScreen will ask you to confirm (**More info → Run anyway**).

For audio and video conversion, install FFmpeg and make sure it is on your `PATH`:

```powershell
winget install Gyan.FFmpeg
```

## Build from source

Requires Node 20 or later.

```bash
npm install
npm run dev              # run with hot reload
npm run build && npm start
npm run package          # installer → release/
```

## Tests

```bash
npm test                         # unit + integration: real FFmpeg, sharp and document conversions
ALCHEMIZER_TEST_OCR=1 npm test           # also OCR (downloads English language data once)
ALCHEMIZER_TEST_TTS=1 npm test           # also the real voice model (downloads about 330 MB once to tests/.tmp/models)
npm run build && npm run test:e2e  # drives the built app with Playwright and saves screenshots
```

To test the packaged app instead of the dev build, set `ALCHEMIZER_APP_EXE` to the path of the built executable.

## Add a format with a JSON plugin

Put a manifest in the `plugins` folder. [`plugins/jpeg-xl.json`](plugins/jpeg-xl.json) adds JPEG XL, including file detection, using the `cjxl` and `djxl` tools:

```json
{
  "schemaVersion": 1,
  "id": "jpeg-xl",
  "name": "JPEG XL (libjxl)",
  "category": "image",
  "command": "cjxl",
  "formats": [{ "id": "jxl", "name": "JPEG XL", "category": "image", "extensions": ["jxl"], "mimeTypes": ["image/jxl"] }],
  "conversions": [{ "from": ["png", "jpg"], "to": ["jxl"], "args": ["{input}", "{output}", "-q", "{quality}"] }]
}
```

Manifests cannot run code, shells or script interpreters. See [architecture §6.2](docs/architecture.md#62-manifest-plugins-third-party-declarative-sandboxed) for the rules.

## Screenshots

| Read aloud: voice, pace and route | Video preview and route |
|---|---|
| ![Read aloud](docs/images/read-aloud.png) | ![Video inspector](docs/images/video-inspector.png) |
| **Audio preview and tags** | **Job monitor** |
| ![Audio inspector](docs/images/audio-inspector.png) | ![Jobs](docs/images/jobs.png) |
| **Formats and converters** | **Dark mode** |
| ![Formats](docs/images/formats.png) | ![Dark mode](docs/images/dashboard-dark.png) |

## Documentation

- [Architecture](docs/architecture.md): layers and diagrams, domain model, converter engine, plugin framework, database schema, security model, UI wireframes, technology choices.
- [Changelog](CHANGELOG.md): release notes for each version.
- [Roadmap](docs/roadmap.md): MVP status and known limits, production roadmap, testing, deployment and performance strategy.

## Project structure

```
src/core/            domain model and application logic (no Electron, fully unit-tested)
src/infrastructure/  converter plugins, format detection, speech engine, filesystem, processes, persistence
src/main/            Electron main process and IPC
src/renderer/        React UI
plugins/             JSON plugin manifests
tests/               unit, integration and end-to-end tests
docs/                architecture and roadmap
```
