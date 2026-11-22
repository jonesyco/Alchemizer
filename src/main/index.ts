import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, nativeTheme, net, protocol, session } from 'electron';
import { bootstrap, T, type AppServices } from '../infrastructure/bootstrap';
import { ElectronHtmlRenderer } from './electron-html-renderer';
import { ElectronPdfRasterizer } from './electron-pdf-rasterizer';
import { registerIpc } from './ipc-handlers';
import { PreviewService } from './preview';

const isDev = !!process.env['ELECTRON_RENDERER_URL'];
let mainWindow: BrowserWindow | null = null;
let services: AppServices | null = null;

// Audio previews stream through an opaque token, never a raw path from the renderer.
const mediaTokens = new Map<string, string>();
protocol.registerSchemesAsPrivileged([{ scheme: 'ucmedia', privileges: { stream: true, supportFetchAPI: true, secure: true, standard: true } }]);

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
  // UC_E2E enables a test-only hook in the UI (see main.tsx); never set in production.
  const hash = page === 'index' && process.env['UC_E2E'] === '1' ? 'e2e' : undefined;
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
    title: 'Universal Converter',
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

  protocol.handle('ucmedia', (req) => {
    const token = new URL(req.url).hostname;
    const path = mediaTokens.get(token);
    if (!path) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(path).href, { headers: req.headers });
  });

  const resources = app.isPackaged ? process.resourcesPath : app.getAppPath();
  if (process.env['UC_USER_DATA']) app.setPath('userData', process.env['UC_USER_DATA']);
  const userData = app.getPath('userData');
  services = await bootstrap({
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
  const preview = new PreviewService(c.get(T.formats), c.get(T.probe), c.get(T.tools), c.get(T.runner), (path) => {
    const token = randomBytes(16).toString('hex');
    mediaTokens.set(token, path);
    return `ucmedia://${token}/`;
  });
  registerIpc(services, () => mainWindow, preview);

  mainWindow = createWindow();
  mainWindow.on('closed', () => (mainWindow = null));
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
});

app.on('before-quit', () => {
  if (!services) return;
  services.container.get(T.queue).shutdown();
  void services.container.get(T.history).flush();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
