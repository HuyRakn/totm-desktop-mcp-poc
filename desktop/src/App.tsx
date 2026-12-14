import { useCallback, useEffect, useState } from 'react';
import {
  MoonIcon,
  ShieldIcon,
  SunIcon,
  TerminalIcon,
  TotmLogo,
} from './components/Icons';
import { SystemSetupPage } from './pages/SystemSetupPage';
import { TaskRunnerPage } from './pages/TaskRunnerPage';

export type PageId = 'runner' | 'setup';
export type ThemeMode = 'dark' | 'light';

export interface AgentBackendStatus {
  backend: {
    ok: boolean;
    port: number;
    openRouterConfigured: boolean;
    keyMasked: string;
    defaultModel: string;
    allowPaidModels: boolean;
    maxSteps: number;
  };
  mcp: {
    connected: boolean;
    metadata: {
      platform: string;
      primaryModifier: 'ctrl' | 'cmd';
      scaleFactor: number;
      logicalWidth: number;
      logicalHeight: number;
      imageWidth: number;
      imageHeight: number;
      elevated: boolean;
      permissionsOk: boolean;
      connectedAt: string;
    } | null;
    tools: Array<{
      name: string;
      description?: string;
      inputSchema: Record<string, unknown>;
    }>;
  };
  activeTaskId: string | null;
}

export interface DesktopSystemState {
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
}

export function App() {
  const [page, setPage] = useState<PageId>('runner');
  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [backendStatus, setBackendStatus] = useState<AgentBackendStatus | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [systemState, setSystemState] = useState<DesktopSystemState | null>(null);
  const [lastTaskId, setLastTaskId] = useState<string | null>(null);
  const [lastRunTokens, setLastRunTokens] = useState<{
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  } | null>(null);

  const backendBaseUrl =
    window.totmDesktop?.getBackendBaseUrl() || 'http://127.0.0.1:4000';

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const refreshStatus = useCallback(async () => {
    try {
      const [beRes, sysState] = await Promise.all([
        fetch(`${backendBaseUrl}/api/v1/agent/status`).then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return (await r.json()) as AgentBackendStatus;
        }),
        window.totmDesktop?.getSystemState() ?? Promise.resolve(null),
      ]);
      setBackendStatus(beRes);
      setBackendError(null);
      if (sysState) setSystemState(sysState);
    } catch (err: any) {
      setBackendStatus(null);
      setBackendError(err?.message || 'Backend unreachable');
      const sysState = await window.totmDesktop?.getSystemState().catch(() => null);
      if (sysState) setSystemState(sysState);
    }
  }, [backendBaseUrl]);

  useEffect(() => {
    void refreshStatus();
    const timer = setInterval(() => {
      void refreshStatus();
    }, 3000);
    return () => clearInterval(timer);
  }, [refreshStatus]);

  const backendOnline = Boolean(backendStatus?.backend?.ok);
  const mcpOnline = Boolean(backendStatus?.mcp?.connected);
  const permissionsOk =
    systemState?.permissions?.permissionsOk ??
    backendStatus?.mcp?.metadata?.permissionsOk ??
    false;

  const platformLabel =
    systemState?.platformInfo?.platform === 'darwin'
      ? 'macOS'
      : systemState?.platformInfo?.platform === 'win32'
        ? 'Windows'
        : backendStatus?.mcp?.metadata?.platform === 'darwin'
          ? 'macOS'
          : 'Desktop';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <TotmLogo className="brand-logo" />
          <span className="topbar-divider" aria-hidden="true" />
          <span className="workspace-tag">Desktop Agent</span>
          <span className="os-badge">{platformLabel}</span>
        </div>

        <nav className="topbar-nav" aria-label="Workspace navigation">
          <button
            type="button"
            className="nav-item"
            aria-current={page === 'runner' ? 'page' : undefined}
            onClick={() => setPage('runner')}
          >
            <TerminalIcon width={15} height={15} />
            Task Workspace
          </button>
          <button
            type="button"
            className="nav-item"
            aria-current={page === 'setup' ? 'page' : undefined}
            onClick={() => setPage('setup')}
          >
            <ShieldIcon width={15} height={15} />
            System &amp; MCP
          </button>
        </nav>

        <div className="topbar-right">
          <button
            type="button"
            className="health-cluster"
            onClick={() => setPage('setup')}
            title="Inspect system readiness and MCP tunnel"
          >
            <span className="health-item">
              <span className={`status-dot ${backendOnline ? 'ok' : 'err'}`} />
              Brain
            </span>
            <span className="health-item">
              <span className={`status-dot ${mcpOnline ? 'ok' : 'warn'}`} />
              MCP
            </span>
            <span className="health-item">
              <span className={`status-dot ${permissionsOk ? 'ok' : 'warn'}`} />
              OS
            </span>
          </button>

          <button
            type="button"
            className="icon-btn"
            aria-label="Toggle color theme"
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? (
              <SunIcon width={15} height={15} />
            ) : (
              <MoonIcon width={15} height={15} />
            )}
          </button>
        </div>
      </header>

      <main className="main-content">
        {page === 'runner' ? (
          <TaskRunnerPage
            backendBaseUrl={backendBaseUrl}
            backendOnline={backendOnline}
            backendError={backendError}
            mcpOnline={mcpOnline}
            permissionsOk={permissionsOk}
            primaryModifier={
              systemState?.platformInfo?.primaryModifier ||
              backendStatus?.mcp?.metadata?.primaryModifier ||
              'ctrl'
            }
            defaultMaxSteps={backendStatus?.backend?.maxSteps || 15}
            whatsappInstalled={systemState?.permissions?.installedApps?.whatsapp}
            onTaskStarted={(id) => {
              setLastTaskId(id);
              setLastRunTokens(null);
            }}
            onTokenUsage={(usage) => setLastRunTokens(usage)}
            onOpenSetup={() => setPage('setup')}
          />
        ) : (
          <SystemSetupPage
            backendBaseUrl={backendBaseUrl}
            backendStatus={backendStatus}
            systemState={systemState}
            lastTaskId={lastTaskId}
            lastRunTokens={lastRunTokens}
            onRefresh={refreshStatus}
          />
        )}
      </main>
    </div>
  );
}
