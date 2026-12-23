import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const BACKEND_STATUS_URL = 'http://127.0.0.1:4000/api/v1/agent/status';
const MAX_RECORD_SEC = Number(process.env.DEMO_MAX_SEC || 78);
const MP4_OUTPUT_PATH = path.join(REPO_ROOT, 'totm-desktop-mcp-demo.mp4');

function resolveRawMovPath() {
  const scratchDir =
    '/Users/thanhhuy_23/.gemini/antigravity/brain/6344e4d4-53cc-404e-aff2-26d1b007d6a9/scratch';
  if (fs.existsSync(scratchDir)) {
    return path.join(scratchDir, 'totm-raw-demo.mov');
  }
  return path.join(os.tmpdir(), 'totm-raw-demo.mov');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function quitCalculator() {
  try {
    spawnSync('osascript', ['-e', 'tell application "Calculator" to quit'], {
      stdio: 'ignore',
      timeout: 3000,
    });
  } catch {
    // Ignore if Calculator is not running.
  }
}

function prepareCleanCalculator() {
  const script = `
    tell application "Calculator" to activate
    delay 0.8
    tell application "System Events"
      tell process "Calculator"
        if exists menu item "Hide History" of menu "View" of menu bar 1 then
          click menu item "Hide History" of menu "View" of menu bar 1
        end if
        if exists menu item "All Clear" of menu "Edit" of menu bar 1 then
          click menu item "All Clear" of menu "Edit" of menu bar 1
        end if
        key code 53
        try
          set position of window 1 to {260, 250}
        end try
      end tell
    end tell
    delay 0.3
    tell application "Calculator" to quit
  `;
  const res = spawnSync('osascript', ['-e', script], {
    encoding: 'utf8',
    timeout: 8000,
  });
  if (res.status !== 0) {
    console.warn(
      '[record-demo] Could not reset Calculator via System Events (falling back to quit):',
      (res.stderr || '').trim() || `exit ${res.status}`,
    );
    quitCalculator();
  }
}

async function waitForBackend(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BACKEND_STATUS_URL);
      if (res.ok) {
        const data = await res.json();
        if (data?.backend?.ok) return;
      }
    } catch {
      // Backend still starting up.
    }
    await sleep(300);
  }
  throw new Error('Timed out waiting for Backend AI Brain health check');
}

function stopChild(child, name) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    child.kill('SIGTERM');
  } catch {
    // Ignore cleanup errors.
  }
  setTimeout(() => {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore cleanup errors.
      }
    }
  }, 2500).unref();
  console.log(`[record-demo] Stopped ${name}`);
}

async function main() {
  if (process.platform !== 'darwin') {
    throw new Error('scripts/record-demo.mjs currently targets macOS screencapture + ffmpeg');
  }

  const rawMovPath = resolveRawMovPath();
  if (fs.existsSync(rawMovPath)) fs.unlinkSync(rawMovPath);

  console.log('[record-demo] Building backend and desktop workspaces...');
  execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'inherit' });

  console.log('[record-demo] Resetting Calculator state for clean live capture...');
  prepareCleanCalculator();
  await sleep(600);

  let backendProc = null;
  let electronProc = null;
  let captureProc = null;
  let captureExitPromise = null;
  let captureFinished = false;
  let recordStartMs = 0;

  try {
    console.log('[record-demo] Starting Backend AI Brain...');
    backendProc = spawn('node', ['dist/index.js'], {
      cwd: path.join(REPO_ROOT, 'backend'),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    backendProc.stderr?.on('data', (chunk) => {
      process.stderr.write(`[backend] ${chunk}`);
    });

    await waitForBackend();
    console.log('[record-demo] Backend is online.');

    console.log('[record-demo] Launching Electron in TOTM_RECORD_DEMO mode...');
    electronProc = spawn('node', ['scripts/run-electron.cjs'], {
      cwd: path.join(REPO_ROOT, 'desktop'),
      env: {
        ...process.env,
        TOTM_USE_DIST: 'true',
        TOTM_RECORD_DEMO: 'true',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const choreographyResult = await new Promise((resolve, reject) => {
      let stdoutBuf = '';
      let settled = false;

      const finish = (err, durationSec) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(durationSec);
      };

      const timeoutTimer = setTimeout(() => {
        finish(new Error(`Demo choreography timed out after ${MAX_RECORD_SEC + 25}s`));
      }, (MAX_RECORD_SEC + 25) * 1000);

      electronProc.stdout?.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        process.stdout.write(`[electron] ${text}`);
        stdoutBuf += text;
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? '';

        for (const line of lines) {
          if (line.includes('[DEMO_READY]') && !captureProc) {
            recordStartMs = Date.now();
            console.log(
              `[record-demo] Starting screencapture (${MAX_RECORD_SEC}s window) -> ${rawMovPath}`,
            );
            captureProc = spawn(
              '/usr/sbin/screencapture',
              ['-x', '-v', '-V', String(MAX_RECORD_SEC), rawMovPath],
              { stdio: ['ignore', 'ignore', 'pipe'] },
            );
            captureExitPromise = new Promise((resCap, rejCap) => {
              let errText = '';
              captureProc.stderr?.on('data', (c) => {
                errText += c.toString('utf8');
              });
              captureProc.once('exit', (code, signal) => {
                captureFinished = true;
                if (code === 0) resCap();
                else rejCap(new Error(`screencapture exited code=${code} signal=${signal}: ${errText}`));
              });
            });
          } else if (line.includes('[DEMO_CHOREOGRAPHY_DONE]')) {
            clearTimeout(timeoutTimer);
            const elapsedSec = recordStartMs
              ? Math.max(10, (Date.now() - recordStartMs) / 1000)
              : MAX_RECORD_SEC;
            finish(null, Number(elapsedSec.toFixed(2)));
          } else if (line.includes('[DEMO_CHOREOGRAPHY_ERROR]')) {
            clearTimeout(timeoutTimer);
            finish(new Error(line.trim()));
          }
        }
      });

      electronProc.stderr?.on('data', (chunk) => {
        process.stderr.write(`[electron-err] ${chunk}`);
      });

      electronProc.once('exit', (code) => {
        clearTimeout(timeoutTimer);
        finish(new Error(`Electron exited unexpectedly with code ${code}`));
      });
    });

    if (!captureExitPromise) {
      throw new Error('screencapture never started because [DEMO_READY] was not emitted');
    }

    console.log(
      `[record-demo] Choreography complete in ${choreographyResult}s. Waiting for screencapture timer to finalize .mov cleanly...`,
    );
    await captureExitPromise;

    if (!fs.existsSync(rawMovPath)) {
      throw new Error(`Expected raw capture missing at ${rawMovPath}`);
    }

    console.log('[record-demo] Transcoding and trimming to H.264 MP4...');
    const activeDuration = Math.max(10, choreographyResult);
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        rawMovPath,
        '-ss',
        '0.4',
        '-t',
        String(activeDuration),
        '-vf',
        'scale=1920:-2:flags=lanczos,fps=30',
        '-c:v',
        'libx264',
        '-profile:v',
        'high',
        '-level',
        '4.1',
        '-preset',
        'slow',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-an',
        MP4_OUTPUT_PATH,
      ],
      { stdio: 'inherit' },
    );

    fs.unlinkSync(rawMovPath);

    const stats = fs.statSync(MP4_OUTPUT_PATH);
    const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);
    console.log(
      `[record-demo] SUCCESS: ${MP4_OUTPUT_PATH} (${sizeMb} MB, active duration ~${activeDuration}s)`,
    );
  } finally {
    if (captureProc && !captureFinished) {
      stopChild(captureProc, 'screencapture');
      if (fs.existsSync(rawMovPath)) fs.unlinkSync(rawMovPath);
    }
    stopChild(electronProc, 'Electron');
    stopChild(backendProc, 'Backend');
    quitCalculator();
  }
}

main()
  .then(() => {
    setTimeout(() => process.exit(0), 400);
  })
  .catch((err) => {
    console.error('[record-demo] FAILED:', err);
    process.exit(1);
  });
