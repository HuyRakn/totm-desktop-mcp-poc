import { useEffect, useRef, useState } from 'react';
import {
  AlertIcon,
  CalculatorIcon,
  CheckIcon,
  CopyIcon,
  MessageIcon,
  PlayIcon,
  SlidersIcon,
  StopIcon,
} from '../components/Icons';

export interface TokenUsageSummary {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

interface TaskRunnerPageProps {
  backendBaseUrl: string;
  backendOnline: boolean;
  backendError: string | null;
  mcpOnline: boolean;
  permissionsOk: boolean;
  primaryModifier: 'ctrl' | 'cmd';
  defaultMaxSteps: number;
  whatsappInstalled?: boolean;
  onTaskStarted: (taskId: string) => void;
  onTokenUsage: (usage: TokenUsageSummary) => void;
  onOpenSetup: () => void;
}

type PresetId = 'calculator' | 'whatsapp_read' | 'whatsapp_draft';

const DEFAULT_CONTACT = 'Operations Team';
const DEFAULT_DRAFT = 'Hi team, Q4 reconciliation is ready for review.';

function buildPresetPrompt(
  id: PresetId,
  contact: string,
  draft: string,
): { goal: string; instructions: string } {
  const safeContact = contact.trim() || DEFAULT_CONTACT;
  const safeDraft = draft.trim() || DEFAULT_DRAFT;

  switch (id) {
    case 'calculator':
      return {
        goal: 'Open the Calculator app, clear any existing value, add 1250 and 375, multiply that result by 4, verify the final number shown on the Calculator display, and return ONLY the final numeric value (plain integer digits only, no commas or dots, no units, no explanation).',
        instructions:
          'Perform the steps sequentially on the Calculator app. After clearing, verify the display shows 0 before entering numbers. Verify the final result on the screenshot before calling finish_task.',
      };
    case 'whatsapp_read':
      return {
        goal: `Open the WhatsApp desktop app, search for the contact or group "${safeContact}", open the matching conversation, read the latest 3 visible messages, and return ONLY a clean JSON array of objects with fields sender, time, and text.`,
        instructions:
          'Use the WhatsApp search box (mode="paste", submit=false) to locate the conversation, click it to open, verify the messages on the screenshot, and do not send any message.',
      };
    case 'whatsapp_draft':
      return {
        goal: `Open the WhatsApp desktop app, search for the contact or group "${safeContact}", open the conversation, type the draft message "${safeDraft}" into the message input box WITHOUT pressing Enter or clicking Send, verify the draft text is visible in the compose box, and return ONLY this exact JSON: {"status":"draft_staged","contact":"${safeContact}"}`,
        instructions:
          'CRITICAL SAFETY: Keep submit=false when typing into WhatsApp and NEVER press Return/Enter or click Send. Stop after visually confirming the draft text sits unsent in the message box.',
      };
  }
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1)}K`;
  return String(n);
}

export function TaskRunnerPage({
  backendBaseUrl,
  backendOnline,
  backendError,
  mcpOnline,
  permissionsOk,
  primaryModifier,
  defaultMaxSteps,
  whatsappInstalled,
  onTaskStarted,
  onTokenUsage,
  onOpenSetup,
}: TaskRunnerPageProps) {
  const [activePreset, setActivePreset] = useState<PresetId | null>('calculator');
  const [waContact, setWaContact] = useState(DEFAULT_CONTACT);
  const [waDraft, setWaDraft] = useState(DEFAULT_DRAFT);

  const initialPrompt = buildPresetPrompt('calculator', DEFAULT_CONTACT, DEFAULT_DRAFT);
  const [goal, setGoal] = useState(initialPrompt.goal);
  const [instructions, setInstructions] = useState(initialPrompt.instructions);
  const [showConstraints, setShowConstraints] = useState(false);
  const [maxSteps, setMaxSteps] = useState(defaultMaxSteps);

  const [taskId, setTaskId] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'running' | 'completed' | 'failed' | 'stopped'>('idle');
  const [step, setStep] = useState(0);
  const [activeMaxSteps, setActiveMaxSteps] = useState(defaultMaxSteps);
  const [statusMessage, setStatusMessage] = useState('Ready');
  const [finalOutput, setFinalOutput] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [tokenUsage, setTokenUsage] = useState<TokenUsageSummary | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    setMaxSteps(defaultMaxSteps);
  }, [defaultMaxSteps]);

  useEffect(() => {
    return () => {
      eventSourceRef.current?.close();
    };
  }, []);

  const selectPreset = (id: PresetId) => {
    setActivePreset(id);
    const next = buildPresetPrompt(id, waContact, waDraft);
    setGoal(next.goal);
    setInstructions(next.instructions);
  };

  const handleWaContactChange = (val: string) => {
    setWaContact(val);
    if (activePreset === 'whatsapp_read' || activePreset === 'whatsapp_draft') {
      const next = buildPresetPrompt(activePreset, val, waDraft);
      setGoal(next.goal);
      setInstructions(next.instructions);
    }
  };

  const handleWaDraftChange = (val: string) => {
    setWaDraft(val);
    if (activePreset === 'whatsapp_draft') {
      const next = buildPresetPrompt('whatsapp_draft', waContact, val);
      setGoal(next.goal);
      setInstructions(next.instructions);
    }
  };

  const canRun =
    backendOnline &&
    mcpOnline &&
    permissionsOk &&
    status !== 'running' &&
    goal.trim().length > 0;

  const shortcutHint = primaryModifier === 'cmd' ? 'Cmd+Shift+X' : 'Ctrl+Shift+X';
  const submitHint = primaryModifier === 'cmd' ? '⌘↵' : 'Ctrl+↵';

  const handleRun = async () => {
    eventSourceRef.current?.close();
    startedAtRef.current = Date.now();
    setFinalOutput(null);
    setErrorMsg(null);
    setTokenUsage(null);
    setElapsedMs(null);
    setCopied(false);
    setStatus('running');
    setStep(0);
    setActiveMaxSteps(maxSteps);
    setStatusMessage('Initializing AI Brain...');

    try {
      const res = await fetch(`${backendBaseUrl}/api/v1/tasks/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: goal.trim(),
          instructions: instructions.trim() || undefined,
          maxSteps,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.message || `HTTP ${res.status}`);
      }

      const id = String(data.taskId);
      setTaskId(id);
      onTaskStarted(id);

      const es = new EventSource(`${backendBaseUrl}/api/v1/tasks/${id}/events`);
      eventSourceRef.current = es;

      es.onmessage = (evt) => {
        try {
          const payload = JSON.parse(evt.data);
          setStatus(payload.status);
          setStep(payload.step ?? 0);
          setActiveMaxSteps(payload.maxSteps ?? maxSteps);
          setStatusMessage(payload.statusMessage || '');
          if (payload.tokenUsage) {
            setTokenUsage(payload.tokenUsage);
            onTokenUsage(payload.tokenUsage);
          }
          if (payload.status === 'completed') {
            setFinalOutput(payload.finalOutput ?? '');
            if (startedAtRef.current) {
              setElapsedMs(Date.now() - startedAtRef.current);
            }
            es.close();
          } else if (payload.status === 'failed' || payload.status === 'stopped') {
            setErrorMsg(payload.error || payload.statusMessage || 'Task stopped');
            if (startedAtRef.current) {
              setElapsedMs(Date.now() - startedAtRef.current);
            }
            es.close();
          }
        } catch {
          // Ignore malformed SSE chunk.
        }
      };

      es.onerror = () => {
        es.close();
      };
    } catch (err: any) {
      setStatus('failed');
      setErrorMsg(err?.message || 'Failed to start task');
      setStatusMessage('Failed to start');
    }
  };

  const handleStop = async () => {
    if (taskId) {
      await fetch(`${backendBaseUrl}/api/v1/tasks/${taskId}/stop`, {
        method: 'POST',
      }).catch(() => {});
    } else {
      await fetch(`${backendBaseUrl}/api/v1/tasks/stop-active`, {
        method: 'POST',
      }).catch(() => {});
    }
  };

  const handleCopyOutput = async () => {
    if (finalOutput === null) return;
    await navigator.clipboard.writeText(finalOutput);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const isCompactOutput =
    finalOutput !== null &&
    finalOutput.length <= 48 &&
    !finalOutput.includes('\n');

  const isWhatsAppPreset =
    activePreset === 'whatsapp_read' || activePreset === 'whatsapp_draft';

  return (
    <div className="page-stack">
      {(!backendOnline || !mcpOnline || !permissionsOk) && (
        <div className="readiness-notice" role="status">
          <div className="readiness-notice-left">
            <AlertIcon width={16} height={16} className="readiness-notice-icon" />
            <span>
              {!backendOnline
                ? `Backend AI Brain is offline (${backendError || 'check 127.0.0.1:4000'}).`
                : !mcpOnline
                  ? 'Waiting for Desktop MCP tunnel connection...'
                  : 'Required OS permissions are not granted yet.'}
            </span>
          </div>
          {!permissionsOk && (
            <button type="button" className="btn btn-secondary" onClick={onOpenSetup}>
              Configure System
            </button>
          )}
        </div>
      )}

      <section className="surface-card">
        <div className="surface-header">
          <div className="surface-title-group">
            <span className="micro-label">Task Prompt</span>
            <h2 className="section-title">Desktop Command Composer</h2>
          </div>

          <div className="preset-strip">
            <button
              type="button"
              className={`preset-pill ${activePreset === 'calculator' ? 'active' : ''}`}
              disabled={status === 'running'}
              onClick={() => selectPreset('calculator')}
            >
              <CalculatorIcon width={13} height={13} />
              Calculator Extraction
            </button>
            <button
              type="button"
              className={`preset-pill ${activePreset === 'whatsapp_read' ? 'active' : ''}`}
              disabled={status === 'running'}
              onClick={() => selectPreset('whatsapp_read')}
            >
              <MessageIcon width={13} height={13} />
              WhatsApp — Extract Messages
            </button>
            <button
              type="button"
              className={`preset-pill ${activePreset === 'whatsapp_draft' ? 'active' : ''}`}
              disabled={status === 'running'}
              onClick={() => selectPreset('whatsapp_draft')}
            >
              <MessageIcon width={13} height={13} />
              WhatsApp — Stage Draft
            </button>
            {goal.length > 0 && status !== 'running' && (
              <button
                type="button"
                className="btn btn-subtle"
                onClick={() => {
                  setActivePreset(null);
                  setGoal('');
                  setInstructions('');
                }}
              >
                Clear
              </button>
            )}
          </div>
        </div>

        <div className="surface-body">
          {isWhatsAppPreset && (
            <div className="whatsapp-bar">
              <div className="whatsapp-bar-top">
                <span className="micro-label">WhatsApp Target Parameters</span>
                {whatsappInstalled !== undefined && (
                  <span className="whatsapp-host-badge">
                    <span className={`status-dot ${whatsappInstalled ? 'ok' : 'warn'}`} />
                    {whatsappInstalled
                      ? 'WhatsApp Desktop installed'
                      : 'WhatsApp Desktop not detected on this host'}
                  </span>
                )}
              </div>
              <div className="whatsapp-fields">
                <label className="wa-field">
                  <span className="wa-field-label">Contact / Group</span>
                  <input
                    type="text"
                    className="field-input"
                    value={waContact}
                    disabled={status === 'running'}
                    onChange={(e) => handleWaContactChange(e.target.value)}
                    placeholder="Operations Team"
                  />
                </label>
                {activePreset === 'whatsapp_draft' && (
                  <label className="wa-field wa-field-wide">
                    <span className="wa-field-label">Draft Reply (never auto-sent)</span>
                    <input
                      type="text"
                      className="field-input"
                      value={waDraft}
                      disabled={status === 'running'}
                      onChange={(e) => handleWaDraftChange(e.target.value)}
                      placeholder="Message text to stage in compose box..."
                    />
                  </label>
                )}
              </div>
            </div>
          )}

          <textarea
            id="task-goal"
            aria-label="Task Goal"
            className="goal-textarea"
            rows={3}
            value={goal}
            disabled={status === 'running'}
            onChange={(e) => {
              setActivePreset(null);
              setGoal(e.target.value);
            }}
            onKeyDown={(e) => {
              if (
                (e.metaKey || e.ctrlKey) &&
                e.key === 'Enter' &&
                !e.nativeEvent.isComposing &&
                canRun
              ) {
                e.preventDefault();
                void handleRun();
              }
            }}
            placeholder="Describe the desktop task and exact output format required..."
          />

          {showConstraints && (
            <div className="constraints-drawer">
              <label className="micro-label" htmlFor="task-instructions">
                Execution Constraints (Optional)
              </label>
              <input
                id="task-instructions"
                type="text"
                className="field-input"
                value={instructions}
                disabled={status === 'running'}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Optional step instructions or strict verification guidance..."
              />
            </div>
          )}

          <div className="composer-footer">
            <div className="composer-meta-left">
              <button
                type="button"
                className="btn btn-subtle"
                aria-expanded={showConstraints}
                onClick={() => setShowConstraints((prev) => !prev)}
              >
                <SlidersIcon width={13} height={13} />
                Constraints
                {instructions.trim().length > 0 && (
                  <span className="dot-indicator" aria-label="Active constraints" />
                )}
              </button>

              <label className="inline-steps" htmlFor="max-steps">
                <span>Max steps</span>
                <input
                  id="max-steps"
                  type="number"
                  min={1}
                  max={30}
                  className="steps-input"
                  value={maxSteps}
                  disabled={status === 'running'}
                  onChange={(e) =>
                    setMaxSteps(Math.max(1, Math.min(30, Number(e.target.value) || 15)))
                  }
                />
              </label>

              <span className="status-line">
                <span
                  className={`status-dot ${
                    status === 'running'
                      ? 'warn'
                      : status === 'completed'
                        ? 'ok'
                        : status === 'failed' || status === 'stopped'
                          ? 'err'
                          : 'ok'
                  }`}
                />
                {status === 'running'
                  ? `Step ${step} of ${activeMaxSteps} — ${statusMessage}`
                  : statusMessage}
              </span>
            </div>

            <div className="composer-actions">
              {status === 'running' ? (
                <button type="button" className="btn btn-danger" onClick={handleStop}>
                  <StopIcon width={13} height={13} />
                  Stop
                  <kbd className="kbd-hint">{shortcutHint}</kbd>
                </button>
              ) : (
                <>
                  <kbd className="kbd-hint">{submitHint}</kbd>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!canRun}
                    onClick={handleRun}
                  >
                    <PlayIcon width={13} height={13} />
                    Run Task
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {status === 'running' && (
          <div className="exec-progress-track" aria-hidden="true">
            <div className="exec-progress-sweep" />
          </div>
        )}
      </section>

      <section className="surface-card">
        <div className="surface-header">
          <div className="surface-title-group">
            <span className="micro-label">Final Output</span>
            <h2 className="section-title">Extracted Result</h2>
          </div>

          <div className="composer-actions">
            {status === 'completed' && finalOutput !== null && (
              <span
                className="output-meta-pill"
                title={
                  tokenUsage
                    ? `Prompt: ${tokenUsage.promptTokens} • Completion: ${tokenUsage.completionTokens} • Total: ${tokenUsage.totalTokens} tokens`
                    : undefined
                }
              >
                Verified &bull; {step} {step === 1 ? 'step' : 'steps'}
                {elapsedMs !== null ? ` • ${(elapsedMs / 1000).toFixed(1)}s` : ''}
                {tokenUsage && tokenUsage.totalTokens > 0
                  ? ` • ${formatTokens(tokenUsage.totalTokens)} tokens`
                  : ''}
              </span>
            )}
            {finalOutput !== null && (
              <button type="button" className="btn btn-secondary" onClick={handleCopyOutput}>
                {copied ? <CheckIcon width={14} height={14} /> : <CopyIcon width={14} height={14} />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            )}
          </div>
        </div>

        <div className="surface-body">
          {errorMsg ? (
            <div className="output-error">{errorMsg}</div>
          ) : finalOutput !== null ? (
            <pre
              className={`output-box ${isCompactOutput ? 'compact' : 'multiline'}`}
              data-testid="final-output"
            >
              {finalOutput}
            </pre>
          ) : (
            <div className="output-empty">
              {status === 'running'
                ? 'Observing external application via Desktop MCP...'
                : 'Clean task output will appear here once verified.'}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
