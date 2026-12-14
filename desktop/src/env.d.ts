import type { DesktopBridgeApi } from '../electron/preload';

declare global {
  interface Window {
    totmDesktop?: DesktopBridgeApi;
  }
}

export {};
