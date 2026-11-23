import type { AlchemizerApi } from '../shared/ipc';

declare global {
  interface Window {
    alchemizer: AlchemizerApi;
  }
}

export {};
