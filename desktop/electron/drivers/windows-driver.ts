import fs from 'node:fs';
import path from 'node:path';
import { pasteTextWithClipboardRestore, resolveTypingMode } from './clipboard-paste';
import { JsonLineWorker } from './json-worker';
import {
  OsDriver,
  PermissionStatusReport,
  PlatformInfo,
} from './os-driver.interface';

export class WindowsDriver implements OsDriver {
  private worker: JsonLineWorker;

  constructor(nativeDir: string) {
    const scriptPath = path.join(nativeDir, 'win32-worker.ps1');
    const sysRoot = process.env.SystemRoot;
    const candidate = sysRoot
      ? path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : 'powershell.exe';
    const psExe = fs.existsSync(candidate) ? candidate : 'powershell.exe';

    this.worker = new JsonLineWorker(
      psExe,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      'Win32Worker',
    );
  }

  async init(): Promise<void> {
    await this.worker.start();
  }

  async dispose(): Promise<void> {
    await this.worker.stop();
  }

  getPlatformInfo(): PlatformInfo {
    return {
      platform: 'win32',
      primaryModifier: 'ctrl',
      osLabel: 'Windows 10/11 (Win32 DPI-V2)',
    };
  }

  async checkPermissions(): Promise<PermissionStatusReport> {
    const info = await this.worker.request<{
      ok: boolean;
      elevated: boolean;
      dpiScale: number;
      physWidth: number;
      physHeight: number;
      installedApps?: {
        calculator: boolean;
        whatsapp: boolean;
      };
    }>('check_permissions');

    return {
      platform: 'win32',
      permissionsOk: true,
      elevated: Boolean(info.elevated),
      dpiScale: Number(info.dpiScale || 1),
      installedApps: info.installedApps ?? { calculator: true, whatsapp: false },
      items: [
        {
          id: 'win32_dpi',
          label: 'Per-Monitor DPI V2 SendInput Worker',
          granted: true,
          detail: `Active (${info.physWidth}x${info.physHeight} physical, ${Math.round((info.dpiScale || 1) * 100)}% scaling)`,
          canOpenSettings: false,
        },
        {
          id: 'win32_capture',
          label: 'DXGI / WGC Screen Capture',
          granted: true,
          detail: 'Ready via Electron desktopCapturer (WDA_EXCLUDEFROMCAPTURE enabled)',
          canOpenSettings: false,
        },
        {
          id: 'win32_uipi',
          label: 'Windows UIPI Privilege Level',
          granted: true,
          detail: info.elevated
            ? 'Running as Administrator (can control elevated ERP/Admin apps)'
            : 'Running as Standard User (for elevated Admin ERP apps, relaunch as Administrator)',
          canOpenSettings: false,
        },
      ],
    };
  }

  async openPermissionSettings(_target: string): Promise<void> {
    // Windows requires no one-time TCC modal for standard desktop automation.
  }

  async launchApp(appName: string): Promise<void> {
    await this.worker.request('launch_app', { appName }, 20_000);
  }

  async ensureTargetFocused(): Promise<void> {
    await this.worker.request('focus_target');
  }

  async click(
    u: number,
    v: number,
    button: 'left' | 'right' = 'left',
    count: 1 | 2 = 1,
  ): Promise<void> {
    await this.worker.request('click', { u, v, button, count });
  }

  async typeText(
    text: string,
    mode: 'auto' | 'paste' | 'keys' = 'auto',
    submit = false,
  ): Promise<void> {
    const resolved = resolveTypingMode(text, mode);
    if (resolved === 'keys') {
      await this.worker.request('type_keys', { text });
    } else {
      await this.ensureTargetFocused();
      await pasteTextWithClipboardRestore(text, () =>
        this.worker.request('key_press', { key: 'v', modifiers: ['ctrl'] }),
      );
    }
    if (submit) {
      await this.worker.request('key_press', { key: 'Return', modifiers: [] });
    }
  }

  async keyPress(key: string, modifiers: string[] = []): Promise<void> {
    await this.worker.request('key_press', { key, modifiers });
  }

  async scroll(
    u: number,
    v: number,
    direction: 'up' | 'down',
    amount = 3,
  ): Promise<void> {
    await this.worker.request('scroll', { u, v, direction, lines: amount });
  }
}
