import type { UcApi } from '../shared/ipc';

declare global {
  interface Window {
    uc: UcApi;
  }
}

export {};
