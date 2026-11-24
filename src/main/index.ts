import { randomBytes } from 'node:crypto';
import { cpSync, createReadStream, existsSync, renameSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { extname, join } from 'node:path';
import { app, BrowserWindow, nativeTheme, protocol, session, utilityProcess } from 'electron';
import { bootstrap, T, type AppServices } from '../infrastructure/bootstrap';
import { KokoroSynthesizer, type SpawnWorker } from '../infrastructure/speech/kokoro-synthesizer';
import { SpeechPool, speechLayout } from '../infrastructure/speech/speech-pool';
import type { FromWorker } from '../infrastructure/speech/protocol';
import { ElectronHtmlRenderer } from './electron-html-renderer';
import { ElectronPdfRasterizer } from './electron-pdf-rasterizer';
import { registerIpc } from './ipc-handlers';
import { PreviewService } from './preview';

const isDev = !!process.env['ELECTRON_RENDERER_URL'];
let mainWindow: BrowserWindow | null = null;
let services: AppServices | null = null;
let speech: SpeechPool | null = null;

/**
 * Runs the speech model in an Electron utility process: a Node process with
 * no window and no access to the UI, killed when the app quits.
 */
function utilitySpawner(script: string): SpawnWorker {
  return () => {
    const child = utilityProcess.fork(script, [], { serviceName: 'Alchemizer speech', stdio: 'ignore' });
    return {
      send: (m) => child.postMessage(m),
      onMessage: (cb) => void child.on('message', (m: FromWorker) => cb(m)),
      onExit: (cb) => void child.on('exit', (code) => cb(code)),
      kill: () => void child.kill(),
    };
  };
}

// Audio previews stream through an opaque token, never a raw path from the renderer.
const mediaTokens = new Map<string, string>();
protocol.registerSchemesAsPrivileged([{ scheme: 'alchemizer-media', privileges: { stream: true, supportFetchAPI: true, secure: true, standard: true } }]);

// Must run before requestSingleInstanceLock: the lock is keyed on the userData path, so a
// test instance with its own data folder doesn't collide with an installed copy that's running.
if (process.env['ALCHEMIZER_USER_DATA']) app.setPath('userData', process.env['ALCHEMIZER_USER_DATA']);
else migrateLegacyUserData();

/**
 * The app was called Universal Converter before 0.3.0. Its data folder (settings,
 * history, OCR data and the voice model) moves over the first time Alchemizer runs.
 */
function migrateLegacyUserData(): void {
  const current = app.getPath('userData');
  const legacy = join(app.getPath('appData'), 'Universal Converter');
  if (existsSync(current) || !existsSync(legacy)) return;
  try {
    renameSync(legacy, current);
  } catch {
    // The old app may still be running and holding files open: copy instead.
    try {
      cpSync(legacy, current, { recursive: true });
    } catch {
      /* start fresh rather than fail to launch */
    }
  }
}
app.enableSandbox();
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

/** Loads one of our renderer pages in dev (Vite server) or production (file). */
function loadRendererPage(win: BrowserWindow, page: 'index' | 'raster'): Promise<void> {
  // ALCHEMIZER_E2E enables a test-only hook in the UI (see main.tsx); never set in production.
  const hash = page === 'index' && process.env['ALCHEMIZER_E2E'] === '1' ? 'e2e' : undefined;
  if (isDev) return win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/${page}.html${hash ? `#${hash}` : ''}`);
  return win.loadFile(join(__dirname, `../renderer/${page}.html`), hash ? { hash } : undefined);
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: 'Alchemizer',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121317' : '#f6f6f8',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  // The UI is a single page: no popups, no navigation away from it.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!isDev || !url.startsWith(process.env['ELECTRON_RENDERER_URL']!)) e.preventDefault();
  });
  void loadRendererPage(win, 'index');
  return win;
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));

  protocol.handle('alchemizer-media', async (req) => {
    const token = new URL(req.url).hostname;
    const path = mediaTokens.get(token);
    if (!path) return new Response('Not found', { status: 404 });
    return serveRange(path, req.headers.get('range'));
  });

  const resources = app.isPackaged ? process.resourcesPath : app.getAppPath();
  const userData = app.getPath('userData');
  // Test runs can point at an already-downloaded model instead of fetching 330 MB per run.
  const models = process.env['ALCHEMIZER_E2E'] === '1' && process.env['ALCHEMIZER_SPEECH_MODELS'] ? process.env['ALCHEMIZER_SPEECH_MODELS'] : join(userData, 'models');
  const spawnSpeech = utilitySpawner(join(__dirname, 'speech-worker.js'));
  speech = new SpeechPool((threads) => new KokoroSynthesizer(spawnSpeech, models, { threads }), speechLayout(false));
  services = await bootstrap({
    speech,
    userDataDir: userData,
    pluginDirs: [join(resources, 'plugins'), join(userData, 'plugins')],
    htmlRenderer: new ElectronHtmlRenderer(),
    appRasterizer: new ElectronPdfRasterizer((win) => loadRendererPage(win, 'raster')),
    bundledBinDir: existsSync(join(resources, 'bin')) ? join(resources, 'bin') : undefined,
    logger: { log: (level, message) => (level === 'debug' && !isDev ? undefined : console.log(`[${level}] ${message}`)) },
  });

  // Jobs that were in flight when the app last closed are marked interrupted;
  // the History view offers one-click re-queue.
  const interrupted = await services.container.get(T.history).recoverInterrupted();
  if (interrupted.length) console.log(`[info] ${interrupted.length} interrupted job(s) recovered into history`);

  const c = services.container;
  const mediaUrl = (path: string) => {
    const token = randomBytes(16).toString('hex');
    mediaTokens.set(token, path);
    return `alchemizer-media://${token}/`;
  };
  const preview = new PreviewService(c.get(T.formats), c.get(T.probe), c.get(T.tools), c.get(T.runner), mediaUrl);
  const pool = speech;
  pool.setLayout(speechLayout(services.settings.fasterReading === true));
  registerIpc(services, () => mainWindow, preview, {
    mediaUrl,
    sampleDir: join(userData, 'cache', 'voice-samples'),
    onSettingsChanged: (s) => pool.setLayout(speechLayout(s.fasterReading === true)),
  });

  mainWindow = createWindow();
  mainWindow.on('closed', () => (mainWindow = null));
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
});

/** Stream a file with HTTP Range support; <video> needs it to seek and to read MP4 indexes at the end. */
async function serveRange(path: string, range: string | null): Promise<Response> {
  const { size } = await stat(path);
  const type = MIME[extname(path).slice(1).toLowerCase()] ?? 'application/octet-stream';
  const m = range ? /bytes=(\d*)-(\d*)/.exec(range) : null;
  if (!m || (!m[1] && !m[2])) {
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
  }
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] && m[2] ? Number(m[2]) : size - 1;
  end = Math.min(end, size - 1);
  start = Math.min(start, end);
  return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, {
    status: 206,
    headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
  });
}

const MIME: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', ogv: 'video/ogg',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', aiff: 'audio/aiff',
};

app.on('before-quit', () => {
  void speech?.dispose();
  if (!services) return;
  services.container.get(T.queue).shutdown();
  void services.container.get(T.history).flush();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
