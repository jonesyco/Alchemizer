import { randomUUID } from 'node:crypto';
import { resolve, sep } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { CompressPdfCommand, ConvertFileCommand, ExtractImagesCommand, MergePdfCommand, OcrCommand, SplitPdfCommand } from '../core/application/commands';
import type { AppSettings } from '../core/application/ports';
import type { ConvertSpec } from '../core/domain/conversion';
import { ConversionError, toConversionError } from '../core/domain/errors';
import { T, type AppServices } from '../infrastructure/bootstrap';
import { channel, EVENT_CHANNEL, PROJECT_URL, type Capabilities, type InspectedFile, type QueueState } from '../shared/ipc';
import { conversionOptions, localPath, oneOf, pathList, str } from './ipc-validate';
import type { PreviewService } from './preview';
import { VOICE_IDS } from '../core/domain/speech';
import { voiceSample } from '../infrastructure/speech/voice-sample';

const MAX_FOLDER_FILES = 5000;

export interface IpcExtras {
  /** Registers a local file for in-app playback and returns its alchemizer-media:// URL. */
  mediaUrl: (path: string) => string;
  sampleDir: string;
  /** Lets main react to settings it owns, such as the speech engine layout. */
  onSettingsChanged?: (settings: AppSettings) => void;
}

export function registerIpc(services: AppServices, getWindow: () => BrowserWindow | null, preview: PreviewService, extras: IpcExtras): void {
  const c = services.container;
  const engine = c.get(T.engine);
  const queue = c.get(T.queue);
  const formats = c.get(T.formats);
  const plugins = c.get(T.plugins);
  const history = c.get(T.history);
  const fs = c.get(T.fs);
  const toolkit = c.get(T.toolkit);
  const inspected = new Map<string, InspectedFile>();
  let queueState: QueueState = { paused: false, concurrency: services.settings.concurrency, running: 0, queued: 0 };

  // Push domain events to the UI. Progress is already throttled by the queue.
  c.get(T.bus).subscribe((e) => {
    if (e.type === 'queue.state') queueState = { paused: e.paused, concurrency: e.concurrency, running: e.running, queued: e.queued };
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(EVENT_CHANNEL, e);
  });

  /** Wrap a handler: only our own window may call; errors cross IPC as plain {code,message}. */
  const handle = (name: string, fn: (...args: unknown[]) => unknown) => {
    ipcMain.handle(channel(name), async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const win = getWindow();
      if (!win || event.sender.id !== win.webContents.id) throw new Error('Unauthorised IPC sender');
      try {
        return await fn(...args);
      } catch (err) {
        const e = toConversionError(err);
        // Electron serialises only the message; encode the code into it for the renderer.
        throw new Error(JSON.stringify({ code: e.code, message: e.message, detail: e.detail }));
      }
    });
  };

  const outputDirArg = (v: unknown) => localPath(v, 'outputDir');
  const isKnownOutput = (p: string) => {
    const target = resolve(p);
    return queue.list().some((j) => j.outputs.some((o) => resolve(o) === target));
  };
  const isUnderOutputDir = async (p: string) => {
    const dir = resolve((await history.getSettings()).outputDir);
    return resolve(p).startsWith(dir + sep);
  };

  handle('capabilities', (): Capabilities => ({ formats: formats.list(), plugins: services.pluginStatus, platform: process.platform, version: app.getVersion() }));

  handle('inspect', async (paths) => {
    const list = pathList(paths, MAX_FOLDER_FILES);
    const results: InspectedFile[] = [];
    // Bounded parallelism: probing spawns ffprobe for audio.
    for (let i = 0; i < list.length; i += 8) {
      const chunk = await Promise.all(list.slice(i, i + 8).map((p) => engine.inspect(p)));
      for (const r of chunk) {
        inspected.set(r.path, r);
        results.push(r);
      }
    }
    return results;
  });

  handle('preview', async (p) => {
    const path = localPath(p);
    const info = inspected.get(path) ?? (await engine.inspect(path));
    return preview.preview(path, info.format);
  });

  handle('estimate', async (p, to, options) => {
    const path = localPath(p);
    const info = inspected.get(path) ?? (await engine.inspect(path));
    return engine.estimate(info, str(to, 'to', 32), conversionOptions(options));
  });

  handle('route', (from, to) => {
    const r = plugins.planRoute(str(from, 'from', 32), str(to, 'to', 32));
    return r ? r.map((s) => ({ from: s.from, to: s.to, pluginId: s.plugin.id, pluginName: s.plugin.name })) : null;
  });

  handle('commonOutputs', (fmts) => {
    if (!Array.isArray(fmts) || fmts.length === 0) return [];
    const sets = [...new Set(fmts.map((f) => str(f, 'format', 32)))].map((f) => new Set(plugins.reachableFrom(f)));
    return [...sets[0]!].filter((f) => sets.every((s) => s.has(f)));
  });

  handle('pickFiles', async () => {
    const win = getWindow();
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'], title: 'Add files to convert' });
    return r.canceled ? [] : r.filePaths;
  });
  handle('pickFolder', async () => {
    const r = await dialog.showOpenDialog(getWindow()!, { properties: ['openDirectory'], title: 'Import a folder' });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  handle('pickOutputDir', async () => {
    const r = await dialog.showOpenDialog(getWindow()!, { properties: ['openDirectory', 'createDirectory'], title: 'Choose output folder' });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  handle('importFolder', async (dir) => {
    const files = await fs.listFilesRecursive(localPath(dir, 'dir'), MAX_FOLDER_FILES);
    // Keep only files whose extension maps to a known format; content is checked on inspect.
    return files.filter((f) => formats.byExtension(f.slice(f.lastIndexOf('.') + 1)).length > 0);
  });

  handle('convert', (items, options, outputDir) => {
    if (!Array.isArray(items) || items.length === 0 || items.length > MAX_FOLDER_FILES) throw new ConversionError('INVALID_OPTIONS', 'Nothing to convert.');
    const opts = conversionOptions(options);
    const dir = outputDirArg(outputDir);
    return items.map((raw) => {
      const item = raw as { path?: unknown; to?: unknown };
      const to = str(item.to, 'to', 32);
      if (!formats.has(to)) throw new ConversionError('UNSUPPORTED_FORMAT', `Unknown output format ${to}`);
      const spec: ConvertSpec = { inputPath: localPath(item.path), outputFormat: to, outputDir: dir, options: opts };
      return queue.enqueue(new ConvertFileCommand(engine, spec, formats));
    });
  });

  handle('pdfMerge', (inputs, outputDir) => queue.enqueue(new MergePdfCommand(toolkit, fs, { inputs: pathList(inputs, 500), outputDir: outputDirArg(outputDir) })));
  handle('pdfSplit', (input, ranges, outputDir) => queue.enqueue(new SplitPdfCommand(toolkit, fs, { input: localPath(input), ranges: str(ranges, 'ranges', 500), outputDir: outputDirArg(outputDir) })));
  handle('pdfCompress', (input, level, outputDir) =>
    queue.enqueue(new CompressPdfCommand(toolkit, fs, { input: localPath(input), level: oneOf(level, ['low', 'medium', 'high'] as const, 'level'), outputDir: outputDirArg(outputDir) })),
  );
  handle('ocr', (input, output, language, outputDir) =>
    queue.enqueue(
      new OcrCommand(toolkit, fs, {
        input: localPath(input),
        output: oneOf(output, ['pdf', 'txt'] as const, 'output'),
        language: /^[a-z_+]{3,40}$/.test(String(language)) ? String(language) : 'eng',
        outputDir: outputDirArg(outputDir),
      }),
    ),
  );
  handle('extractImages', (input, outputDir) => queue.enqueue(new ExtractImagesCommand(toolkit, fs, { input: localPath(input), outputDir: outputDirArg(outputDir) })));

  handle('jobs', () => ({ jobs: queue.list(), queue: queueState }));
  handle('jobLogs', (id) => queue.logs(str(id, 'id', 64)));
  handle('jobAction', (id, action) => {
    const jobId = str(id, 'id', 64);
    const a = oneOf(action, ['pause', 'resume', 'cancel', 'retry', 'remove'] as const, 'action');
    queue[a](jobId);
  });
  handle('queueAction', (action) => {
    queue[oneOf(action, ['pauseAll', 'resumeAll', 'clearFinished'] as const, 'action')]();
  });
  handle('setConcurrency', async (n) => {
    const v = Math.max(1, Math.min(16, Math.round(Number(n)) || 1));
    queue.setConcurrency(v);
    await history.saveSettings({ concurrency: v });
  });

  handle('history', (limit) => history.listRecent(Math.max(1, Math.min(1000, Number(limit) || 100))));
  handle('clearHistory', () => history.clearHistory());
  handle('requeue', async (id) => {
    const job = (await history.listRecent(1000)).find((j) => j.id === str(id, 'id', 64));
    if (!job?.spec) return null;
    // Rebuild the command from its stored plain-data spec, re-validating every field.
    if (job.kind === 'convert') {
      const s = job.spec as ConvertSpec;
      const spec: ConvertSpec = { inputPath: localPath(s.inputPath), outputFormat: str(s.outputFormat, 'to', 32), outputDir: outputDirArg(s.outputDir), options: conversionOptions(s.options) };
      return queue.enqueue(new ConvertFileCommand(engine, spec, formats));
    }
    const s = job.spec as Record<string, unknown>;
    switch (job.kind) {
      case 'pdf-merge':
        return queue.enqueue(new MergePdfCommand(toolkit, fs, { inputs: pathList(s.inputs, 500), outputDir: outputDirArg(s.outputDir) }));
      case 'pdf-split':
        return queue.enqueue(new SplitPdfCommand(toolkit, fs, { input: localPath(s.input), ranges: str(s.ranges, 'ranges', 500), outputDir: outputDirArg(s.outputDir) }));
      case 'pdf-compress':
        return queue.enqueue(new CompressPdfCommand(toolkit, fs, { input: localPath(s.input), level: oneOf(s.level, ['low', 'medium', 'high'] as const, 'level'), outputDir: outputDirArg(s.outputDir) }));
      case 'extract-images':
        return queue.enqueue(new ExtractImagesCommand(toolkit, fs, { input: localPath(s.input), outputDir: outputDirArg(s.outputDir) }));
      case 'ocr':
        return queue.enqueue(new OcrCommand(toolkit, fs, { input: localPath(s.input), output: oneOf(s.output, ['pdf', 'txt'] as const, 'output'), language: String(s.language ?? 'eng'), outputDir: outputDirArg(s.outputDir) }));
    }
    return null;
  });

  handle('favorites', () => history.listFavorites());
  handle('saveFavorite', async (raw) => {
    const f = raw as { label?: unknown; from?: unknown; to?: unknown; options?: unknown };
    const fav = {
      id: randomUUID(),
      label: str(f.label, 'label', 80),
      from: typeof f.from === 'string' && formats.has(f.from) ? f.from : undefined,
      to: str(f.to, 'to', 32),
      options: conversionOptions(f.options),
      createdAt: Date.now(),
    };
    await history.saveFavorite(fav);
    return fav;
  });
  handle('removeFavorite', (id) => history.removeFavorite(str(id, 'id', 64)));

  const speech = c.get(T.speech);
  const speechActive = () => services.pluginStatus.some((m) => m.moduleId === 'speech' && m.state === 'active');
  handle('speechStatus', async () => {
    if (!speech || !speechActive()) return { available: false, installed: false, downloadBytes: 0 };
    return { available: true, ...(await speech.status()) };
  });
  handle('speechSample', async (voice, speed) => {
    if (!speech || !speechActive()) throw new ConversionError('MISSING_TOOL', 'Read-aloud is not available.');
    const v = oneOf(voice, VOICE_IDS, 'voice');
    const file = await voiceSample(speech, v, Number(speed) || 1, extras.sampleDir);
    return extras.mediaUrl(file);
  });

  handle('settings', () => history.getSettings());
  handle('saveSettings', async (raw) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (p.outputDir !== undefined) patch.outputDir = outputDirArg(p.outputDir);
    if (p.collision !== undefined) patch.collision = oneOf(p.collision, ['rename', 'overwrite', 'skip'] as const, 'collision');
    if (p.theme !== undefined) patch.theme = oneOf(p.theme, ['system', 'light', 'dark'] as const, 'theme');
    if (p.ocrLanguage !== undefined && /^[a-z_+]{3,40}$/.test(String(p.ocrLanguage))) patch.ocrLanguage = String(p.ocrLanguage);
    if (p.soundFontPath !== undefined) patch.soundFontPath = p.soundFontPath ? localPath(p.soundFontPath) : undefined;
    if (p.fasterReading !== undefined) patch.fasterReading = p.fasterReading === true;
    if (p.concurrency !== undefined) {
      patch.concurrency = Math.max(1, Math.min(16, Math.round(Number(p.concurrency)) || 1));
      queue.setConcurrency(patch.concurrency as number);
    }
    const saved = await history.saveSettings(patch);
    if (patch.fasterReading !== undefined) extras.onSettingsChanged?.(saved);
    return saved;
  });

  // Opening a file hands it to the OS default app. Only allow files this app
  // produced, so a compromised renderer can never "open" (execute) an input.
  handle('openOutput', async (p) => {
    const path = localPath(p);
    if (!isKnownOutput(path) && !(await isUnderOutputDir(path))) throw new ConversionError('PERMISSION_DENIED', 'Only converted outputs can be opened.');
    if (/\.(exe|bat|cmd|com|scr|ps1|vbs|js|jse|msi|lnk|app|sh|command)$/i.test(path)) throw new ConversionError('PERMISSION_DENIED', 'Refusing to open an executable file.');
    const err = await shell.openPath(path);
    if (err) throw new ConversionError('INPUT_NOT_FOUND', err);
  });
  handle('showInFolder', (p) => shell.showItemInFolder(localPath(p)));
  handle('openProjectPage', () => shell.openExternal(PROJECT_URL));
}
