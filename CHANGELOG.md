# Changelog

## 0.3.1 (2026-11-23)

- **New icon:** a gold flask turning lead into gold, with a sound wave for a surface. Used for the app, the installer and uninstaller, and the sidebar logo.
- **Faster read-aloud** (Settings → Performance, off by default): reads two or three passages at once using separate voice engines. On a 14-thread laptop processor a real job finished 28% faster (56.8 s instead of 72.5 s) with identical audio, at the cost of about 2 GB more memory. Needs at least 8 CPU threads.
- The bottom bar shows queue totals only, with "a jonesyco project" linking to the GitHub page; individual jobs are in the Jobs view.

## 0.3.0 (2026-11-22)

### Renamed to Alchemizer

Universal Converter is now **Alchemizer**, and the repository moved to [jonesyco/alchemizer](https://github.com/jonesyco/alchemizer) (old links redirect).

- Your settings, history and downloaded voice model move to the new data folder automatically the first time Alchemizer starts.
- Alchemizer installs as a new app. Uninstall Universal Converter from **Settings → Apps** afterwards; your converted files are not touched.
- New conversions still go to the output folder chosen in Settings. On a fresh install the default is `Documents\Alchemizer`.
- Test and tool environment variables now start with `ALCHEMIZER_` instead of `UC_` (for example `ALCHEMIZER_TEST_TTS`, `ALCHEMIZER_TOOL_FFMPEG`).

### Read aloud

Turn documents into audiobooks read by a natural English voice.

- **Inputs:** TXT, Markdown, HTML, DOCX, EPUB and PDF. Scanned PDFs are read after OCR; RTF, ODT, DOC and PPTX go through the document converters first.
- **Outputs:** MP3 or M4B audiobooks, plus M4A, Opus, OGG, FLAC and WAV. M4B and MP3 files get chapter markers, title and album tags.
- **Voices:** 23 American and British voices, four reading paces, and a **Play a sample** button to hear a voice before converting.
- **Chapters:** headings become chapters. PDF page numbers, running headers and footers are removed, and words hyphenated across lines are joined back up.
- **Resumable:** pausing, cancelling, a crash or a reboot loses at most one passage; the job carries on from where it stopped.
- **Progress:** the Jobs view shows the chapter being read and the time left.
- **Length estimate:** the inspector shows how many words a document has and how long it takes to read aloud. The size estimate uses it.
- **Private and offline:** the Kokoro-82M voice model downloads once (about 330 MB, with progress shown) on first use, then everything runs on your computer. No document text leaves it.

Reading runs at about twice real time on a laptop CPU, so a 10-hour book takes about 5 hours. Voices are English only; the job warns when most of a document isn't in Latin script.

### Other changes

- **M4B** is now its own audio format, detected from the file's contents. The app supports 49 formats.
- The Jobs view shows each converter's own progress text, such as "encoding", instead of a generic "process".
- Intermediate steps in a multi-step conversion keep your file's name, so a PDF read aloud is titled "report", not "step1".
- The installer is 158 MB (from 124 MB); the voice model is downloaded separately.

### Known issues

- `npm audit` reports advisories in libraries bundled with sharp (libvips, libheif, librsvg). They predate this release and are fixed by upgrading sharp to 0.35.5, planned for a later release.

## 0.2.2 (2026-11-22)

- Version bump to publish the first installer built by the release workflow.

## 0.2.1 (2026-11-22)

- New release workflow: changing the version on `main` builds the Windows installer and publishes it as a GitHub release.

## 0.2.0 (2026-11-22)

- Video conversion: H.264, H.265, VP9 and AV1; resolution, frame rate, quality and trim; lossless remux; GPU encoding (NVENC, Quick Sync, AMF, VideoToolbox); video to animated GIF, still frame or soundtrack.

## 0.1.0 (2026-11-22)

- First version, as Universal Converter: batch conversion of audio, images and documents, multi-step routes, OCR, PDF tools and JSON plugins.
