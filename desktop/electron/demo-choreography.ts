import { BrowserWindow, screen } from 'electron';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Creates a non-focusable dark backdrop covering the primary display bounds
 * during automated demo recording so background personal windows stay hidden.
 */
export function createDemoBackdropWindow(): BrowserWindow {
  const bounds = screen.getPrimaryDisplay().bounds;
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    focusable: false,
    alwaysOnTop: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    fullscreenable: false,
    hasShadow: false,
    backgroundColor: '#07090d',
    show: false,
  });

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    background: radial-gradient(circle at 50% 35%, #111622 0%, #07090d 70%);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    overflow: hidden;
  }
  .caption {
    position: fixed;
    top: 38px;
    left: 24px;
    font-size: 12px;
    letter-spacing: 0.04em;
    color: rgba(148, 163, 184, 0.55);
    user-select: none;
  }
</style>
</head>
<body>
  <div class="caption">TOTM.AI &bull; Desktop MCP Sandbox</div>
</body>
</html>`;

  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return win;
}

async function waitForPageLoad(win: BrowserWindow): Promise<void> {
  if (!win.webContents.isLoading()) return;
  await new Promise<void>((resolve) => {
    win.webContents.once('did-finish-load', () => resolve());
  });
}

async function waitForCondition(
  fn: () => Promise<boolean> | boolean,
  timeoutMs: number,
  pollMs = 200,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await sleep(pollMs);
  }
  return false;
}

async function clickButtonByText(
  win: BrowserWindow,
  selector: string,
  textSubstring: string,
): Promise<boolean> {
  const safeSel = JSON.stringify(selector);
  const safeText = JSON.stringify(textSubstring);
  return win.webContents.executeJavaScript(`(() => {
    const buttons = Array.from(document.querySelectorAll(${safeSel}));
    const target = buttons.find((el) => (el.textContent || '').includes(${safeText}));
    if (!target) return false;
    target.click();
    return true;
  })()`);
}

/**
 * Drives the live 2-page Electron UI through a reproducible end-to-end demo
 * when TOTM_RECORD_DEMO=true. Emits stdout markers for scripts/record-demo.mjs.
 */
export async function runDemoChoreography(
  mainWindow: BrowserWindow,
  getIsTaskRunning: () => boolean,
): Promise<void> {
  await waitForPageLoad(mainWindow);

  const ready = await waitForCondition(async () => {
    if (mainWindow.isDestroyed()) return false;
    return mainWindow.webContents.executeJavaScript(`(() => {
      return document.querySelectorAll('.health-cluster .status-dot.ok').length >= 3;
    })()`);
  }, 15_000);

  if (!ready) {
    console.log('[DEMO_CHOREOGRAPHY_ERROR] Timed out waiting for Brain/MCP/OS readiness indicators');
    return;
  }

  // Signal external recorder once the UI is hydrated and all 3 health dots are green.
  console.log('[DEMO_READY]');

  // Scene 1a: Hold on Page 1 (Task Workspace) showing Calculator Extraction preset.
  await sleep(2500);

  // Scene 1b: Show WhatsApp Stage Draft preset + Target Parameters bar.
  await clickButtonByText(mainWindow, '.preset-pill', 'WhatsApp — Stage Draft');
  await sleep(2800);

  // Scene 1c: Switch to Page 2 (System & MCP) showing OS Readiness, MCP Tunnel, and 9 tools.
  await clickButtonByText(mainWindow, '.nav-item', 'System & MCP');
  await sleep(3400);

  // Scene 1d: Return to Page 1 (Task Workspace) and re-select Calculator Extraction.
  await clickButtonByText(mainWindow, '.nav-item', 'Task Workspace');
  await sleep(250);
  await clickButtonByText(mainWindow, '.preset-pill', 'Calculator Extraction');
  await sleep(2200);

  // Scene 2: Trigger real task execution via the primary Run Task button.
  const clickedRun = await clickButtonByText(mainWindow, 'button.btn-primary', 'Run Task');
  if (!clickedRun) {
    console.log('[DEMO_CHOREOGRAPHY_ERROR] Could not find Run Task button');
    return;
  }

  const started = await waitForCondition(() => getIsTaskRunning(), 5_000, 100);
  if (!started) {
    console.log('[DEMO_CHOREOGRAPHY_ERROR] Task did not enter running state within 5s');
    return;
  }

  const finished = await waitForCondition(async () => {
    if (getIsTaskRunning()) return false;
    if (mainWindow.isDestroyed()) return false;
    return mainWindow.webContents.executeJavaScript(`(() => {
      return Boolean(
        document.querySelector('[data-testid="final-output"]') ||
        document.querySelector('.output-error')
      );
    })()`);
  }, 70_000, 250);

  if (!finished) {
    console.log('[DEMO_CHOREOGRAPHY_ERROR] Task did not finish within 70s');
    return;
  }

  const outcome: { errorText: string | null; finalText: string | null } =
    await mainWindow.webContents.executeJavaScript(`(() => {
      const err = document.querySelector('.output-error');
      const out = document.querySelector('[data-testid="final-output"]');
      return {
        errorText: err ? (err.textContent || '').trim() : null,
        finalText: out ? (out.textContent || '').trim() : null,
      };
    })()`);

  if (outcome.errorText || !outcome.finalText) {
    console.log(
      `[DEMO_CHOREOGRAPHY_ERROR] ${outcome.errorText || 'Empty final output rendered'}`,
    );
    return;
  }

  // Scene 3: Hold on Page 1 displaying the verified Extracted Result & token telemetry.
  await sleep(4500);

  // Scene 4: Switch to Page 2 (System & MCP) and expand Latest Execution Trace.
  await clickButtonByText(mainWindow, '.nav-item', 'System & MCP');
  await sleep(350);
  await mainWindow.webContents.executeJavaScript(`(() => {
    const summary = document.querySelector('summary.trace-summary-bar');
    if (summary) summary.click();
  })()`);

  await waitForCondition(async () => {
    if (mainWindow.isDestroyed()) return false;
    return mainWindow.webContents.executeJavaScript(`(() => {
      return document.querySelectorAll('.trace-table tbody tr').length > 0;
    })()`);
  }, 3_000, 150);

  await mainWindow.webContents.executeJavaScript(`(() => {
    const details = document.querySelector('details.trace-details');
    if (details) details.scrollIntoView({ behavior: 'smooth', block: 'start' });
  })()`);

  await sleep(5000);
  console.log('[DEMO_CHOREOGRAPHY_DONE]');
}
