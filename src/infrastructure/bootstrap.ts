import { availableParallelism, homedir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_FORMATS } from '../core/domain/catalog';
import { ConversionEngine } from '../core/application/conversion-engine';
import { Container, token } from '../core/application/container';
import { InMemoryEventBus } from '../core/application/event-bus';
import { FormatRegistry } from '../core/application/format-registry';
import { JobQueue } from '../core/application/job-queue';
import { loadPluginModules, type PluginEnvironment, type PluginModule, type PluginStatus } from '../core/application/plugin-loader';
import { PluginRegistry } from '../core/application/plugin-registry';
import type { AppSettings, EventBus, FileSystemPort, FormatDetector, HistoryRepository, HtmlRenderer, Logger, MetadataProbe, OcrService, PdfRasterizer, ProcessRunner, SpeechSynthesizer, ToolLocator } from '../core/application/ports';
import type { DocumentToolkit } from '../core/application/commands';
import { MagicFormatDetector } from './detection/magic-detector';
import { CompositeMetadataProbe } from './detection/metadata-probe';
import { NodeFileSystem } from './fs/node-file-system';
import { TesseractOcr } from './ocr/tesseract-ocr';
import { FallbackRasterizer, GhostscriptRasterizer } from './pdf/ghostscript-rasterizer';
import { PdfToolkit } from './pdf/pdf-toolkit';
import { JsonHistoryRepository } from './persistence/json-history-repository';
import { builtinDocumentsModule } from './plugins/documents/builtin-documents.plugin';
import { fluidSynthModule } from './plugins/external/fluidsynth.plugin';
import { imageMagickModule } from './plugins/external/imagemagick.plugin';
import { libreOfficeModule } from './plugins/external/libreoffice.plugin';
import { pandocModule } from './plugins/external/pandoc.plugin';
import { ffmpegAudioModule } from './plugins/ffmpeg/ffmpeg-audio.plugin';
import { ffmpegImageModule } from './plugins/ffmpeg/ffmpeg-image.plugin';
import { ffmpegVideoModule } from './plugins/ffmpeg/ffmpeg-video.plugin';
import { sharpImageModule } from './plugins/image/sharp-image.plugin';
import { speechModule } from './plugins/speech/speech.plugin';
import { discoverManifestModules } from './plugins/manifest/manifest-plugin';
import { NodeProcessRunner } from './process/node-process-runner';
import { SystemToolLocator } from './tools/tool-locator';

export const T = {
  logger: token<Logger>('Logger'),
  bus: token<EventBus>('EventBus'),
  formats: token<FormatRegistry>('FormatRegistry'),
  plugins: token<PluginRegistry>('PluginRegistry'),
  detector: token<FormatDetector>('FormatDetector'),
  probe: token<MetadataProbe>('MetadataProbe'),
  fs: token<FileSystemPort & { purgeTempRoot(): Promise<void> }>('FileSystem'),
  runner: token<ProcessRunner>('ProcessRunner'),
  tools: token<ToolLocator>('ToolLocator'),
  history: token<HistoryRepository & { flush(): Promise<void> }>('HistoryRepository'),
  engine: token<ConversionEngine>('ConversionEngine'),
  queue: token<JobQueue>('JobQueue'),
  toolkit: token<DocumentToolkit>('DocumentToolkit'),
  ocr: token<OcrService | null>('OcrService'),
  rasterizer: token<PdfRasterizer | null>('PdfRasterizer'),
  speech: token<SpeechSynthesizer | null>('SpeechSynthesizer'),
};

export interface BootstrapOptions {
  userDataDir: string;
  /** Directories scanned for *.json plugin manifests. */
  pluginDirs: string[];
  htmlRenderer?: HtmlRenderer | null;
  /** In-app rasteriser (Electron/pdf.js); used when Ghostscript is absent. */
  appRasterizer?: PdfRasterizer | null;
  bundledBinDir?: string;
  logger?: Logger;
  enableOcr?: boolean;
  /** Text-to-speech engine; null disables read-aloud. */
  speech?: SpeechSynthesizer | null;
}

export interface AppServices {
  container: Container;
  pluginStatus: PluginStatus[];
  settings: AppSettings;
}

export function defaultSettings(): AppSettings {
  return {
    outputDir: join(homedir(), 'Documents', 'Universal Converter'),
    concurrency: Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))),
    collision: 'rename',
    maxInputBytes: 20 * 1024 ** 3,
    ocrLanguage: 'eng',
    theme: 'system',
  };
}

export async function bootstrap(opts: BootstrapOptions): Promise<AppServices> {
  const c = new Container();
  const logger: Logger = opts.logger ?? { log: (level, msg) => (level === 'error' || level === 'warn' ? console.warn : console.log)(`[${level}] ${msg}`) };
  c.value(T.logger, logger);
  c.register(T.bus, () => new InMemoryEventBus());
  c.register(T.formats, () => new FormatRegistry(BUILTIN_FORMATS));
  c.register(T.plugins, (k) => new PluginRegistry(k.get(T.formats)));
  c.register(T.detector, (k) => new MagicFormatDetector(k.get(T.formats)));
  c.register(T.runner, () => new NodeProcessRunner());
  c.register(T.tools, () => new SystemToolLocator(opts.bundledBinDir));
  c.register(T.probe, (k) => new CompositeMetadataProbe(k.get(T.formats), k.get(T.tools), k.get(T.runner)));
  c.register(T.fs, () => new NodeFileSystem(join(opts.userDataDir, 'tmp')));
  c.register(T.history, () => new JsonHistoryRepository(join(opts.userDataDir, 'history.json'), defaultSettings()));

  const history = c.get(T.history);
  const settings = await history.getSettings();
  await c.get(T.fs).purgeTempRoot(); // remove scratch left behind by a crash

  // Optional capabilities depend on what's installed.
  const gs = await c.get(T.tools).find('gs');
  const rasterizers: PdfRasterizer[] = [];
  if (gs) rasterizers.push(new GhostscriptRasterizer(c.get(T.runner), gs));
  if (opts.appRasterizer) rasterizers.push(opts.appRasterizer);
  c.value(T.rasterizer, rasterizers.length ? new FallbackRasterizer(rasterizers) : null);
  c.value(T.ocr, opts.enableOcr === false ? null : new TesseractOcr(join(opts.userDataDir, 'tessdata')));
  c.value(T.speech, opts.speech ?? null);

  c.register(T.engine, (k) => new ConversionEngine(k.get(T.formats), k.get(T.plugins), k.get(T.detector), k.get(T.probe), k.get(T.fs), logger, { maxInputBytes: settings.maxInputBytes, diskSafetyMarginBytes: 50 * 1024 * 1024 }));
  c.register(T.queue, (k) => new JobQueue(k.get(T.bus), settings.concurrency));
  c.register(T.toolkit, (k) => new PdfToolkit(k.get(T.detector), k.get(T.runner), gs, k.get(T.rasterizer), k.get(T.ocr)));

  const env: PluginEnvironment = {
    tools: c.get(T.tools),
    runner: c.get(T.runner),
    formats: c.get(T.formats),
    logger,
    htmlRenderer: opts.htmlRenderer ?? null,
    rasterizer: c.get(T.rasterizer),
    ocr: c.get(T.ocr),
    speech: c.get(T.speech),
    cacheDir: join(opts.userDataDir, 'cache'),
    settings: () => history.getSettings(),
  };
  const builtins: PluginModule[] = [ffmpegAudioModule, ffmpegVideoModule, ffmpegImageModule, sharpImageModule, builtinDocumentsModule, speechModule, libreOfficeModule, pandocModule, imageMagickModule, fluidSynthModule];
  const manifests = await discoverManifestModules(opts.pluginDirs, (m) => logger.log('warn', m));
  // Manifests may register new formats; load them before anything plans routes.
  const pluginStatus = await loadPluginModules([...builtins, ...manifests], env, c.get(T.plugins));
  if (gs) pluginStatus.push({ moduleId: 'ghostscript', name: 'Ghostscript', description: 'PDF compression and page rendering.', state: 'active', plugins: [], notes: [] });

  // Persist every job state change so history survives restarts.
  c.get(T.bus).subscribe((e) => {
    if (e.type === 'job.added' || (e.type === 'job.updated' && e.job.status !== 'running')) void history.upsertJob(e.job);
  });

  return { container: c, pluginStatus, settings };
}
