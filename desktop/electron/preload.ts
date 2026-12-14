import { contextBridge, ipcRenderer } from 'electron';

export interface DesktopBridgeApi {
  getBackendBaseUrl: () => string;
  getSystemState: () => Promise<{
    platformInfo: {
      platform: 'win32' | 'darwin';
      primaryModifier: 'ctrl' | 'cmd';
      osLabel: string;
    };
    permissions: {
      platform: 'win32' | 'darwin';
      permissionsOk: boolean;
      elevated: boolean;
      dpiScale: number;
      installedApps?: {
        calculator: boolean;
        whatsapp: boolean;
      };
      items: Array<{
        id: string;
        label: string;
        granted: boolean;
        detail: string;
        canOpenSettings: boolean;
      }>;
    };
    display: {
      logicalWidth: number;
      logicalHeight: number;
      scaleFactor: number;
      imageWidth: number;
      imageHeight: number;
    };
    tunnelConnected: boolean;
  }>;
  openPermissionSettings: (target: string) => Promise<void>;
  emergencyStop: () => Promise<void>;
  onHudUpdate: (
    cb: (data: { state: string; step?: number; maxSteps?: number }) => void,
  ) => () => void;
}

const api: DesktopBridgeApi = {
  getBackendBaseUrl: () =>
    process.env.TOTM_BACKEND_URL || 'http://127.0.0.1:4000',
  getSystemState: () => ipcRenderer.invoke('desktop:get-system-state'),
  openPermissionSettings: (target: string) =>
    ipcRenderer.invoke('desktop:open-permission-settings', target),
  emergencyStop: () => ipcRenderer.invoke('desktop:emergency-stop'),
  onHudUpdate: (cb) => {
    const handler = (_event: unknown, payload: any) => cb(payload);
    ipcRenderer.on('hud:update', handler);
    return () => ipcRenderer.removeListener('hud:update', handler);
  },
};

contextBridge.exposeInMainWorld('totmDesktop', api);
