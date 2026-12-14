export type SupportedPlatform = 'win32' | 'darwin';

export interface PlatformInfo {
  platform: SupportedPlatform;
  primaryModifier: 'ctrl' | 'cmd';
  osLabel: string;
}

export interface PermissionCheckItem {
  id: string;
  label: string;
  granted: boolean;
  detail: string;
  canOpenSettings: boolean;
}

export interface PermissionStatusReport {
  platform: SupportedPlatform;
  permissionsOk: boolean;
  elevated: boolean;
  dpiScale: number;
  installedApps?: {
    calculator: boolean;
    whatsapp: boolean;
  };
  items: PermissionCheckItem[];
}

export interface OsDriver {
  init(): Promise<void>;
  dispose(): Promise<void>;
  getPlatformInfo(): PlatformInfo;
  checkPermissions(): Promise<PermissionStatusReport>;
  openPermissionSettings(target: string): Promise<void>;
  launchApp(appName: string): Promise<void>;
  ensureTargetFocused(): Promise<void>;
  click(
    u: number,
    v: number,
    button?: 'left' | 'right',
    count?: 1 | 2,
  ): Promise<void>;
  typeText(
    text: string,
    mode?: 'auto' | 'paste' | 'keys',
    submit?: boolean,
  ): Promise<void>;
  keyPress(key: string, modifiers?: string[]): Promise<void>;
  scroll(u: number, v: number, direction: 'up' | 'down', amount?: number): Promise<void>;
}
