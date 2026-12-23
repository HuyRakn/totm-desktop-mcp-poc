import { useState } from 'react';
import type { AgentBackendStatus, DesktopSystemState } from '../App';
import {
  ChevronRightIcon,
  ExternalLinkIcon,
  RefreshIcon,
} from '../components/Icons';
import type { TokenUsageSummary } from './TaskRunnerPage';

interface SystemSetupPageProps {
  backendBaseUrl: string;
  backendStatus: AgentBackendStatus | null;
  systemState: DesktopSystemState | null;
  lastTaskId: string | null;
  lastRunTokens: TokenUsageSummary | null;
  onRefresh: () => Promise<void>;
}

interface TraceEntry {
  step: number;
  toolName: string;
  arguments: Record<string, unknown>;
  resultSummary: string;
  modelUsed: string;
  tokenUsage?: TokenUsageSummary;
  durationMs: number;
  timestamp: string;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1)}K`;
  return String(n);
}

export function SystemSetupPage({
  backendBaseUrl,
  backendStatus,
  systemState,
  lastTaskId,
  lastRunTokens,
  onRefresh,
}: SystemSetupPageProps) {
  const [traceItems, setTraceItems] = useState<TraceEntry[]>([]);
  const [traceTokens, setTraceTokens] = useState<TokenUsageSummary | null>(null);
  const [loadingTrace, setLoadingTrace] = useState(false);

  const permissions = systemState?.permissions;
  const display = systemState?.display || backendStatus?.mcp?.metadata;
  const tools = backendStatus?.mcp?.tools || [];
  const effectiveTokens = traceTokens || lastRunTokens;

  const handleOpenSettings = async (target: string) => {
    await window.totmDesktop?.openPermissionSettings(target);
  };

  const fetchTrace = async () => {
    if (!lastTaskId) return;
    setLoadingTrace(true);
    try {
      const res = await fetch(`${backendBaseUrl}/api/v1/tasks/${lastTaskId}/trace`);
      if (res.ok) {
        const data = await res.json();
        setTraceItems(Array.isArray(data.trace) ? data.trace : []);
        if (data.tokenUsage) {
          setTraceTokens(data.tokenUsage);
        }
      }
    } finally {
      setLoadingTrace(false);
    }
  };

  return (
    <div className="page-stack">
      <section className="surface-card">
        <div className="surface-header">
          <div className="surface-title-group">
            <span className="micro-label">OS Readiness</span>
            <h2 className="section-title">
              {systemState?.platformInfo?.osLabel || 'Host Environment & Permissions'}
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void onRefresh()}
          >
            <RefreshIcon width={14} height={14} />
            Re-check
          </button>
        </div>

        <div className="surface-body">
          <div className="check-list">
            {(permissions?.items || []).map((item) => (
              <div key={item.id} className="check-row">
                <div className="check-left">
                  <span className={`status-dot ${item.granted ? 'ok' : 'err'}`} />
                  <div>
                    <div className="check-label">{item.label}</div>
                    <div className="check-detail">{item.detail}</div>
                  </div>
                </div>
                {item.canOpenSettings && !item.granted ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleOpenSettings(item.id)}
                  >
                    Open System Settings
                    <ExternalLinkIcon width={13} height={13} />
                  </button>
                ) : (
                  <span className={`status-badge ${item.granted ? 'ok' : 'err'}`}>
                    {item.granted ? 'Ready' : 'Required'}
                  </span>
                )}
              </div>
            ))}
            {(permissions?.items || []).length === 0 && (
              <div className="output-empty">
                Running inside browser preview — OS permission checks activate inside Electron.
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="surface-card">
        <div className="surface-header">
          <div className="surface-title-group">
            <span className="micro-label">MCP Gateway</span>
            <h2 className="section-title">Reverse WebSocket Tunnel &amp; Calibration</h2>
          </div>
          <span
            className={`status-badge ${
              backendStatus?.mcp?.connected ? 'ok' : 'err'
            }`}
          >
            {backendStatus?.mcp?.connected ? 'Connected' : 'Disconnected'}
          </span>
        </div>

        <div className="surface-body">
          <div className="telemetry-grid">
            <div className="telemetry-card">
              <div className="micro-label">AI Brain Model</div>
              <div className="telemetry-value">
                {backendStatus?.backend?.defaultModel || '—'}
              </div>
            </div>
            <div className="telemetry-card">
              <div className="micro-label">OpenRouter Key</div>
              <div className="telemetry-value">
                {backendStatus?.backend?.keyMasked || 'unconfigured'}
              </div>
            </div>
            <div className="telemetry-card">
              <div className="micro-label">OS Display Space</div>
              <div className="telemetry-value">
                {display
                  ? `${display.logicalWidth}x${display.logicalHeight} (@${display.scaleFactor}x)`
                  : '—'}
              </div>
            </div>
            <div className="telemetry-card">
              <div className="micro-label">VLM Capture Canvas</div>
              <div className="telemetry-value">
                {display ? `${display.imageWidth}x${display.imageHeight}` : '—'}
              </div>
            </div>
          </div>

          <div className="micro-label">Registered MCP Tools ({tools.length})</div>
          <div className="tools-grid">
            {tools.map((tool) => (
              <div key={tool.name} className="tool-card">
                <span className="tool-name">{tool.name}</span>
                <span className="tool-desc">{tool.description}</span>
              </div>
            ))}
            {tools.length === 0 && (
              <div className="output-empty">
                No MCP tools discovered yet. Verify Backend service is running.
              </div>
            )}
          </div>
        </div>
      </section>

      <details
        className="trace-details"
        onToggle={(e) => {
          if ((e.currentTarget as HTMLDetailsElement).open) {
            void fetchTrace();
          }
        }}
      >
        <summary className="trace-summary-bar">
          <div className="trace-summary-left">
            <ChevronRightIcon width={15} height={15} className="trace-chevron" />
            <div className="surface-title-group">
              <span className="micro-label">Developer Audit</span>
              <span className="section-title">Latest Execution Trace</span>
            </div>
          </div>
          <span className="status-badge neutral">
            {lastTaskId
              ? `Run ${lastTaskId.slice(0, 8)}${
                  effectiveTokens && effectiveTokens.totalTokens > 0
                    ? ` • ${formatTokens(effectiveTokens.totalTokens)} tokens`
                    : ''
                }`
              : 'No run yet'}
          </span>
        </summary>

        <div className="trace-content">
          {loadingTrace ? (
            <div className="output-empty">Loading execution trace...</div>
          ) : traceItems.length === 0 ? (
            <div className="output-empty">
              {lastTaskId
                ? 'No trace entries recorded for this run.'
                : 'Execute a task on Page 1 to inspect step-by-step tool calls here.'}
            </div>
          ) : (
            <div className="trace-table-wrap">
              <table className="trace-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Tool</th>
                    <th>Arguments</th>
                    <th>Outcome</th>
                    <th>Model</th>
                    <th>Tokens</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {traceItems.map((entry) => (
                    <tr key={entry.step}>
                      <td className="mono">{entry.step}</td>
                      <td className="mono">{entry.toolName}</td>
                      <td className="mono">{JSON.stringify(entry.arguments)}</td>
                      <td>{entry.resultSummary}</td>
                      <td className="mono">{entry.modelUsed}</td>
                      <td
                        className="mono nowrap"
                        title={
                          entry.tokenUsage
                            ? `Prompt: ${entry.tokenUsage.promptTokens} + Completion: ${entry.tokenUsage.completionTokens} = ${entry.tokenUsage.totalTokens}`
                            : undefined
                        }
                      >
                        {entry.tokenUsage && entry.tokenUsage.totalTokens > 0
                          ? formatTokens(entry.tokenUsage.totalTokens)
                          : '—'}
                      </td>
                      <td className="mono nowrap">{entry.durationMs}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
