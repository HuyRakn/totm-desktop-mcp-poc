import path from 'node:path';
import { MacOsDriver } from './macos-driver';
import { OsDriver } from './os-driver.interface';
import { WindowsDriver } from './windows-driver';

export * from './os-driver.interface';

export function createOsDriver(nativeDir?: string): OsDriver {
  const dir = nativeDir || path.resolve(__dirname, '../../native');
  if (process.platform === 'win32') {
    return new WindowsDriver(dir);
  }
  if (process.platform === 'darwin') {
    return new MacOsDriver(dir);
  }
  throw new Error(
    `Unsupported OS platform "${process.platform}". Supported platforms: win32 (Windows 10/11), darwin (macOS).`,
  );
}
