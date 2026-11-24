import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { channel, EVENT_CHANNEL, type DomainEvent, type AlchemizerApi } from '../shared/ipc';

/**
 * The only bridge between the UI and the system. Each method is a fixed IPC
 * channel; the renderer can't send arbitrary messages or reach Node.
 */
const invoke =
  (name: string) =>
  async (...args: unknown[]) => {
    try {
      return await ipcRenderer.invoke(channel(name), ...args);
    } catch (err) {
      // Main encodes {code,message,detail} as JSON inside the error message.
      const raw = String((err as Error).message ?? err);
      const json = raw.slice(raw.indexOf('{'));
      try {
        const parsed = JSON.parse(json) as { code: string; message: string; detail?: string };
        throw Object.assign(new Error(parsed.message), parsed);
      } catch (e) {
        if (e instanceof SyntaxError) throw new Error(raw);
        throw e;
      }
    }
  };

const methods = [
  'capabilities', 'inspect', 'preview', 'estimate', 'route', 'commonOutputs',
  'pickFiles', 'pickFolder', 'importFolder', 'pickOutputDir',
  'convert', 'pdfMerge', 'pdfSplit', 'pdfCompress', 'ocr', 'extractImages',
  'jobs', 'jobLogs', 'jobAction', 'queueAction', 'setConcurrency',
  'history', 'clearHistory', 'requeue',
  'favorites', 'saveFavorite', 'removeFavorite',
  'settings', 'saveSettings', 'openOutput', 'showInFolder', 'openProjectPage',
  'speechStatus', 'speechSample',
] as const;

const api = Object.fromEntries(methods.map((m) => [m, invoke(m)])) as unknown as AlchemizerApi;
api.pathForFile = (file: File) => webUtils.getPathForFile(file);
api.onEvent = (cb: (e: DomainEvent) => void) => {
  const listener = (_: IpcRendererEvent, e: DomainEvent) => cb(e);
  ipcRenderer.on(EVENT_CHANNEL, listener);
  return () => ipcRenderer.removeListener(EVENT_CHANNEL, listener);
};

contextBridge.exposeInMainWorld('alchemizer', api);
