import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { pasteTextWithClipboardRestore, resolveTypingMode } from './clipboard-paste';
import { JsonLineWorker } from './json-worker';
import {
  OsDriver,
  PermissionStatusReport,
  PlatformInfo,
} from './os-driver.interface';

const execFileAsync = promisify(execFile);

export class MacOsDriver implements OsDriver {
  private readonly swiftSource: string;
  private readonly binaryPath: string;
  private worker: JsonLineWorker | null = null;

  constructor(nativeDir: string) {
    this.swiftSource = path.join(nativeDir, 'macos-driver.swift');
    this.binaryPath = path.join(nativeDir, 'bin', 'macos-driver');
  }

  private async ensureCompiled(): Promise<void> {
    const binDir = path.dirname(this.binaryPath);
    fs.mkdirSync(binDir, { recursive: true });

    let needsBuild = !fs.existsSync(this.binaryPath);
    if (!needsBuild) {
      const srcStat = fs.statSync(this.swiftSource);
      const binStat = fs.statSync(this.binaryPath);
      if (srcStat.mtimeMs > binStat.mtimeMs) {
        needsBuild = true;
      }
    }

    if (needsBuild) {
      console.log('[MacOsDriver] Compiling native macos-driver.swift...');
      await execFileAsync('swiftc', ['-O', this.swiftSource, '-o', this.binaryPath], {
        timeout: 60_000,
      });
      console.log('[MacOsDriver] Native binary ready.');
    }
  }

  async init(): Promise<void> {
    await this.ensureCompiled();
    this.worker = new JsonLineWorker(this.binaryPath, [], 'MacOsWorker');
    await this.worker.start();
  }

  async dispose(): Promise<void> {
    if (this.worker) {
      await this.worker.stop();
      this.worker = null;
    }
  }

  private getWorker(): JsonLineWorker {
    if (!this.worker) {
      throw new Error('MacOsDriver is not initialized');
    }
    return this.worker;
  }

  getPlatformInfo(): PlatformInfo {
    return {
      platform: 'darwin',
      primaryModifier: 'cmd',
      osLabel: 'macOS (CGEvent + CoreGraphics Logical Points)',
    };
  }

  async checkPermissions(): Promise<PermissionStatusReport> {
    const info = await this.getWorker().request<{
      accessibility: boolean;
      screenRecording: boolean;
      allGranted: boolean;
      logicalWidth: number;
      logicalHeight: number;
      installedApps?: {
        calculator: boolean;
        whatsapp: boolean;
      };
    }>('check_permissions');

    return {
      platform: 'darwin',
      permissionsOk: Boolean(info.allGranted),
      elevated: false,
      dpiScale: 1,
      installedApps: info.installedApps ?? { calculator: true, whatsapp: false },
      items: [
        {
          id: 'accessibility',
          label: 'Accessibility (Control mouse & keyboard)',
          granted: Boolean(info.accessibility),
          detail: info.accessibility
            ? 'Granted — CGEvent input injection enabled'
            : 'Required — Enable in System Settings > Privacy & Security > Accessibility',
          canOpenSettings: true,
        },
        {
          id: 'screenRecording',
          label: 'Screen Recording (Capture external app windows)',
          granted: Boolean(info.screenRecording),
          detail: info.screenRecording
            ? `Granted (${info.logicalWidth}x${info.logicalHeight} logical canvas)`
            : 'Required — Enable in System Settings > Privacy & Security > Screen Recording',
          canOpenSettings: true,
        },
      ],
    };
  }

  async openPermissionSettings(target: string): Promise<void> {
    await this.getWorker().request('open_settings', { target });
  }

  async launchApp(appName: string): Promise<void> {
    await this.getWorker().request('launch_app', { appName }, 20_000);
  }

  async ensureTargetFocused(): Promise<void> {
    await this.getWorker().request('focus_target');
  }

  async click(
    u: number,
    v: number,
    button: 'left' | 'right' = 'left',
    count: 1 | 2 = 1,
  ): Promise<void> {
    await this.getWorker().request('click', { u, v, button, count });
  }

  async typeText(
    text: string,
    mode: 'auto' | 'paste' | 'keys' = 'auto',
    submit = false,
  ): Promise<void> {
    const resolved = resolveTypingMode(text, mode);
    if (resolved === 'keys') {
      await this.getWorker().request('type_keys', { text });
    } else {
      await this.ensureTargetFocused();
      await pasteTextWithClipboardRestore(text, () =>
        this.getWorker().request('key_press', { key: 'v', modifiers: ['cmd'] }),
      );
    }
    if (submit) {
      await this.getWorker().request('key_press', { key: 'Return', modifiers: [] });
    }
  }

  async keyPress(key: string, modifiers: string[] = []): Promise<void> {
    await this.getWorker().request('key_press', { key, modifiers });
  }

  async scroll(
    u: number,
    v: number,
    direction: 'up' | 'down',
    amount = 3,
  ): Promise<void> {
    await this.getWorker().request('scroll', { u, v, direction, lines: amount });
  }
}
