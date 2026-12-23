import {
  BrowserWindow,
  app,
  globalShortcut,
  ipcMain,
  screen,
} from 'electron';
import path from 'node:path';
import {
  createDemoBackdropWindow,
  runDemoChoreography,
} from './demo-choreography';
import { OsDriver, createOsDriver } from './drivers';
import { DesktopMcpTunnel, TaskStateNotification } from './mcp-tunnel';
import { getDisplayGeometry } from './screen-capture';

const BACKEND_HTTP_URL =
  process.env.TOTM_BACKEND_URL || 'http://127.0.0.1:4000';
const BACKEND_WS_URL = BACKEND_HTTP_URL.replace(/^http/i, 'ws') + '/mcp/ws';
const DEV_UI_URL = 'http://127.0.0.1:5173';
const IS_RECORD_DEMO = process.env.TOTM_RECORD_DEMO === 'true';

let mainWindow: BrowserWindow | null = null;
let hudWindow: BrowserWindow | null = null;
let backdropWindow: BrowserWindow | null = null;
let driver: OsDriver | null = null;
let tunnel: DesktopMcpTunnel | null = null;
let tunnelConnected = false;
let isTaskRunning = false;

async function triggerEmergencyStop(): Promise<void> {
  try {
    await fetch(`${BACKEND_HTTP_URL}/api/v1/tasks/stop-active`, {
      method: 'POST',
    });
  } catch {
    // Ignore if backend is unreachable.
  }
}

function createHudWindow(): BrowserWindow {
  const workArea = screen.getPrimaryDisplay().workArea;
  const width = 270;
  const height = 56;
  const x = Math.round(workArea.x + workArea.width - width - 16);
  const y = Math.round(workArea.y + workArea.height - height - 16);

  const win = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    transparent: false,
    backgroundColor: '#0f172a',
    alwaysOnTop: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    focusable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { background: #111317; color: #f3f4f6; height: 56px; display: flex; align-items: center; justify-content: space-between; padding: 0 12px; border: 1px solid #262a33; border-radius: 10px; }
  .left { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #ea580c; box-shadow: 0 0 0 3px rgba(234, 88, 12, 0.22); }
  button { background: #dc2626; color: #fff; border: none; border-radius: 7px; padding: 6px 11px; font-size: 12px; font-weight: 600; cursor: pointer; }
  button:hover { background: #b91c1c; }
</style>
</head>
<body>
  <div class="left"><span class="dot"></span><span id="label">TOTM Agent</span></div>
  <button id="stop">Stop</button>
  <script>
    const label = document.getElementById('label');
    document.getElementById('stop').addEventListener('click', () => {
      window.totmDesktop.emergencyStop();
    });
    window.totmDesktop.onHudUpdate((d) => {
      if (d && typeof d.step === 'number' && typeof d.maxSteps === 'number') {
        label.textContent = d.step > 0 ? ('Step ' + d.step + '/' + d.maxSteps) : 'TOTM Agent';
      }
    });
  </script>
</body>
</html>`;

  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return win;
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1080,
    height: 780,
    minWidth: 780,
    minHeight: 600,
    title: 'TOTM.AI — Desktop MCP Agent',
    backgroundColor: '#0a0c0f',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.center();

  if (app.isPackaged || process.env.TOTM_USE_DIST === 'true') {
    void win.loadFile(path.join(__dirname, '../dist-web/index.html'));
  } else {
    void win.loadURL(DEV_UI_URL);
  }

  win.once('ready-to-show', () => {
    if (backdropWindow && !backdropWindow.isDestroyed()) {
      backdropWindow.showInactive();
    }
    win.show();
    win.focus();
    win.moveTop();
  });

  win.on('closed', () => {
    backdropWindow?.destroy();
    hudWindow?.destroy();
  });

  return win;
}

function handleTaskStateChange(notif: TaskStateNotification): void {
  if (notif.state === 'running') {
    if (!isTaskRunning) {
      isTaskRunning = true;
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
        mainWindow.hide();
      }
      if (hudWindow && !hudWindow.isDestroyed() && !hudWindow.isVisible()) {
        hudWindow.showInactive();
      }
    }
    if (hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.webContents.send('hud:update', notif);
    }
  } else {
    if (isTaskRunning) {
      isTaskRunning = false;
      if (hudWindow && !hudWindow.isDestroyed() && hudWindow.isVisible()) {
        hudWindow.hide();
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (process.platform === 'darwin') {
          app.focus({ steal: true });
        }
        mainWindow.show();
        mainWindow.focus();
        mainWindow.moveTop();
      }
    }
  }
}

app.whenReady().then(async () => {
  driver = createOsDriver();
  await driver.init();

  if (IS_RECORD_DEMO) {
    backdropWindow = createDemoBackdropWindow();
  }
  mainWindow = createMainWindow();
  hudWindow = createHudWindow();

  ipcMain.handle('desktop:get-system-state', async () => {
    if (!driver) throw new Error('Driver unavailable');
    const [platformInfo, permissions] = await Promise.all([
      Promise.resolve(driver.getPlatformInfo()),
      driver.checkPermissions(),
    ]);
    return {
      platformInfo,
      permissions,
      display: getDisplayGeometry(),
      tunnelConnected,
    };
  });

  ipcMain.handle(
    'desktop:open-permission-settings',
    async (_event, target: string) => {
      await driver?.openPermissionSettings(target);
    },
  );

  ipcMain.handle('desktop:emergency-stop', async () => {
    await triggerEmergencyStop();
  });

  // Global cross-platform emergency kill-switch (Cmd+Shift+X on macOS, Ctrl+Shift+X on Windows).
  globalShortcut.register('CommandOrControl+Shift+X', () => {
    void triggerEmergencyStop();
  });

  tunnel = new DesktopMcpTunnel(
    BACKEND_WS_URL,
    driver,
    handleTaskStateChange,
    (connected) => {
      tunnelConnected = connected;
    },
  );
  tunnel.start();

  if (IS_RECORD_DEMO) {
    void runDemoChoreography(mainWindow, () => isTaskRunning);
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  void tunnel?.stop();
  void driver?.dispose();
});

app.on('window-all-closed', () => {
  app.quit();
});
