# TOTM Desktop MCP Agent POC

A cross-platform (**Windows 10/11 & macOS**) Proof-of-Concept demonstrating how **TOTM AI's Backend AI Brain** remotely operates external desktop applications (such as **Calculator**, **WhatsApp Desktop**, or workstation ERP/accounting tools without cloud APIs) through an **Electron Desktop App acting as a pure MCP Tool Provider Layer**.

---

## 1. Overview & Problem Statement

TOTM Digital Employees already integrate cloud SaaS tools (Google Workspace, Microsoft 365) via standard server-side MCP integrations. However, many enterprise workflows depend on **local desktop applications** that expose no official cloud API or MCP server (e.g., **WhatsApp Desktop**, legacy workstation accounting/ERP software, or **Calculator** in this POC).

This POC proves a clean separation of concerns between **Brain** and **Hands**:

- **Localhost / Cloud Backend (`:4000`) — The AI Brain & Decision Maker:** Hosts the TOTM-compatible OpenRouter wrapper (`POST /api/v1/ai/openrouter`), maintains conversation state, runs the **1-action-per-step** Computer Use loop, verifies every result visually on the next screenshot, and returns **only the exact requested output data**.
- **Electron Desktop App — The Pure MCP Tool Provider Layer:** Holds **zero AI reasoning** and **zero API keys**. It wraps a minimalist 2-page TOTM Labs UI, exposes 9 OS automation tools over `@modelcontextprotocol/sdk`, and connects **outbound** via Reverse WebSocket to the Backend.

---

## 2. System Architecture & Protocol Flow

```mermaid
sequenceDiagram
    autonumber
    participant UI as 2-Page Web UI<br/>(React inside Electron)
    participant EMain as Electron Main Process<br/>(MCP Server + Screen Capture)
    participant Driver as Native OS Driver<br/>(Win32 PowerShell / macOS Swift)
    participant OSApp as External Desktop App<br/>(Calculator / WhatsApp)
    participant BE as Backend AI Brain :4000<br/>(MCP Client + OpenRouter Wrapper)
    participant OR as OpenRouter API (:free VLM)

    Note over EMain,BE: Startup: Electron initiates outbound Reverse WebSocket to /mcp/ws
    EMain->>BE: WebSocket connect + MCP Handshake (initialize, tools/list)
    UI->>BE: POST /api/v1/tasks/run { goal, instructions, maxSteps }
    BE-->>UI: Live SSE progress (/api/v1/tasks/:id/events)

    loop Computer Use Loop (Max N steps, 1 Action / Turn)
        BE->>BE: Prune screenshot history (keep last N=3 images)
        BE->>OR: POST /api/v1/ai/openrouter (messages + MCP tools + finish_task)
        OR-->>BE: Return exactly 1 tool_call

        alt Desktop MCP Tool (launch_app / click / type / key_press / scroll / ...)
            BE->>EMain: MCP JSON-RPC tools/call via Reverse WebSocket
            EMain->>EMain: Hide main window + show non-focusing Stop HUD
            EMain->>Driver: Execute 1 OS input action (DPI/Retina mapped)
            Driver->>OSApp: Focus target window + post native input event
            EMain->>EMain: Wait settleDelay -> desktopCapturer JPEG (<=1280px)
            EMain-->>BE: MCP result (text summary + fresh base64 screenshot)
        else finish_task({ final_output }) after visual verification
            BE->>BE: Sanitize final_output (pure data only)
        end
    end

    BE-->>EMain: totm/task_state = idle -> Restore main window
    BE-->>UI: Return clean finalOutput (no screenshots, no step noise)
```

### Why Outbound Reverse WebSocket (`/mcp/ws`)?
Instead of the Backend dialing into a user's workstation (which fails behind corporate NAT, VPNs, and firewalls), the Electron Desktop App initiates an **outbound** WebSocket connection to the Backend (`ws://127.0.0.1:4000/mcp/ws` locally, or `wss://<cloud-host>/mcp/ws` in production). Once connected, `@modelcontextprotocol/sdk` binds `McpServer` (Desktop) to `Client` (Backend) over the tunnel so the cloud AI Brain can discover and invoke desktop tools seamlessly.

---

## 3. Quick Start (Windows 10/11 & macOS)

### Prerequisites
- **Node.js 20+** and **npm 10+**
- **Windows 10/11:** Built-in `powershell.exe` (zero Visual Studio C++ Build Tools or `node-gyp` required)
- **macOS:** Xcode Command Line Tools (`swiftc`) to compile the thin native Swift helper (`macos-driver.swift`)

### Step 1 — Install Dependencies
```bash
npm install
```

### Step 2 — Configure Environment Variables
Create `backend/.env` from `.env.example` and add your `OPENROUTER_API_KEY`:

**Windows (PowerShell):**
```powershell
Copy-Item .env.example backend\.env
notepad backend\.env
```

**macOS / Linux:**
```bash
cp .env.example backend/.env
```

#### Environment Variables (`backend/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | Localhost Backend HTTP + WebSocket port |
| `FRONTEND_DOMAIN` | `http://localhost:5173` | `HTTP-Referer` forwarded to OpenRouter |
| `APP_NAME` | `TOTM Desktop MCP Agent POC` | `X-Title` header forwarded to OpenRouter |
| `OPENROUTER_API_KEY` | *(required)* | OpenRouter API key (read only by Backend, never exposed to Electron/UI) |
| `OPENROUTER_MODEL` | `nvidia/nemotron-3.5-super-vl:free` | Primary free Vision + Tool-Calling model |
| `VISION_FALLBACK_MODELS` | `google/gemma-4-31b-it:free,...` | Ordered `:free` vision fallback chain on `404`/`429`/`5xx`/empty choices |
| `ALLOW_PAID_MODELS` | `false` | Hard guard preventing accidental paid-model spend when `false` |
| `MAX_STEPS` | `15` | Default loop safety ceiling per task |
| `SCREENSHOT_WINDOW_SIZE` | `3` | Number of recent screenshots retained in OpenRouter message history |
| `TOTM_BACKEND_URL` | `http://127.0.0.1:4000` | Optional override for Electron to target a remote/cloud Backend |

### Step 3 — Start Backend + Electron Desktop App
```bash
npm run dev
```

Or run each workspace individually:
```bash
npm run dev:backend
npm run dev:desktop
```

### Verification Commands
```bash
npm run typecheck
npm run build
```

---

## 4. Two-Page Application & Concrete Demo Scenarios

The Electron app wraps a minimalist 2-page React UI (strictly **zero `localStorage` / `sessionStorage`**) styled with TOTM Labs tokens:

### Page 1 — Task Workspace
- **Command Composer:** Auto-sizing prompt input (`⌘↵` / `Ctrl+↵` IME-safe submit), collapsible **Execution Constraints** drawer, `Max steps` control, live SSE status, and emergency **Stop** (`Cmd+Shift+X` on macOS, `Ctrl+Shift+X` on Windows).
- **3 Built-in Enterprise Presets:**
  1. **Calculator Extraction:** Launches Calculator, clears state, computes `(1250 + 375) * 4`, verifies the display visually, and returns strictly `"6500"`.
  2. **WhatsApp — Extract Messages (JSON):** Launches WhatsApp Desktop, targets a configurable `Contact / Group` via IME-safe clipboard paste (`submit=false`), opens the chat, and returns ONLY a JSON array `[{ "sender", "time", "text" }]`.
  3. **WhatsApp — Stage Draft Reply (Safe):** Opens the target WhatsApp conversation and types a configurable `Draft Reply` into the compose box with `submit=false` (never presses Enter or clicks Send), returning `{"status":"draft_staged","contact":"..."}`.
- **Pure Final Output Card:** Displays **only** the sanitized `finalOutput` string. Execution duration, step count, and OpenRouter token totals appear strictly in the card header pill (`Verified • 5 steps • 25.9K tokens`), never inside the output payload.

### Page 2 — System & MCP
- **One-Time OS Readiness:**
  - **macOS:** Verifies `Accessibility` and `Screen Recording` TCC permissions with one-click deep links to `System Settings > Privacy & Security`.
  - **Windows 10/11:** Verifies Per-Monitor DPI V2 worker, DXGI/WGC capture, and Windows UIPI elevation (`Standard User` vs `Administrator` for elevated ERP apps).
- **MCP Gateway & Calibration:** Shows connected OS metadata, logical/physical vs VLM capture canvas dimensions, masked OpenRouter key (`sk-or-v1****xxxx`), and all discovered MCP tools.
- **Developer Execution Audit (Collapsible `<details>`):** Displays per-step tool calls, arguments, latencies, models served, and token breakdown (`prompt + completion = total`) without cluttering Page 1.

---

## 5. MCP Tool Reference & Cross-Platform Engineering

### Registered Tools

| Tool | Layer | Parameters | Behavior |
|---|---|---|---|
| `launch_app` | Electron MCP -> OS Driver | `{ app_name }` | Launches/focuses target app (`calc.exe`, MSIX Store apps like `WhatsApp`, `.exe` ERPs, or macOS `.app`), settles `750ms`, returns screenshot. |
| `screenshot` | Electron `desktopCapturer` | `{}` | Captures primary screen (controller UI hidden via `setContentProtection(true)`), preserves aspect ratio (`maxWidth=1280`), returns JPEG base64. |
| `click` | Electron MCP -> OS Driver | `{ x, y }` | Maps normalized coordinates (`[0..1]` or `[0..1000]`) to OS display space, clicks left button, settles `350ms`, returns screenshot. |
| `double_click` | Electron MCP -> OS Driver | `{ x, y }` | Performs double-click at normalized `(x, y)`, settles `400ms`, returns screenshot. |
| `right_click` | Electron MCP -> OS Driver | `{ x, y }` | Performs context/right-click at normalized `(x, y)`, settles `350ms`, returns screenshot. |
| `type` | Electron MCP -> OS Driver | `{ text, mode?, submit? }` | `auto` uses direct keystrokes for short numeric expressions (`keys`) and clipboard-restoring paste (`paste`) for general text to bypass Vietnamese IME (`UniKey`/`EVKey`/`Telex`) corruption. |
| `key_press` | Electron MCP -> OS Driver | `{ key, modifiers? }` | Sends single keys (`Return`, `Escape`, `Tab`, `F1..F12`, etc.) or shortcuts (`ctrl` on Windows / `cmd` on macOS). |
| `scroll` | Electron MCP -> OS Driver | `{ x, y, direction, amount? }` | Scrolls `up`/`down` at `(x, y)` by `amount` lines, settles `400ms`, returns screenshot. |
| `wait` | Electron MCP | `{ duration_ms? }` | Waits `200–3000ms` for slow UI loads, then returns a fresh screenshot. |
| `finish_task` | Backend AI Brain | `{ final_output }` | Only allowed after at least one real desktop screenshot has been observed; terminates the loop with pure `final_output`. |

### Cross-Platform Hardening Highlights
- **Windows 10/11 (`desktop/native/win32-worker.ps1`):**
  - Enforces `CultureInfo.InvariantCulture` so decimal coordinates never break on comma-decimal Windows locales.
  - Initializes `SetProcessDpiAwarenessContext(-4)` (`PER_MONITOR_AWARE_V2`) for exact `SendInput` placement across 100%–200% scaling.
  - Filters DWM cloaked UWP background windows (`DwmGetWindowAttribute`) and uses `EnumChildWindows` + `ProcessName` inside `ApplicationFrameHost` so `CalculatorApp` and MSIX `WhatsApp` match regardless of OS display language.
  - Bypasses Windows Foreground Lock via `AttachThreadInput` + `BringWindowToTop` + synthetic `VK_MENU` tap.
- **macOS (`desktop/native/macos-driver.swift`):**
  - Thin persistent Swift 6 CLI worker (auto-compiled with `swiftc -O` on `darwin` only) using `AXUIElement` (`kAXFrontmostAttribute` + `kAXRaiseAction`), CoreGraphics logical points for Retina 2x accuracy, and MacBook ANSI keycodes.
- **Token & Context Control:**
  - `pruneScreenshotsInHistory` retains only the latest `N = 3` images in OpenRouter history (well within TOTM Backend's `MAX_MEDIA_PARTS = 10` limit), stabilizing per-step prompt tokens across long runs.
  - `APP_NOT_INSTALLED` fast-fail guard aborts immediately at Step 1 if a requested application is missing on the host.

---

## 6. Repository Structure

```text
totm-desktop-mcp-poc/
├── .env.example                      # Clean environment template (no real secrets)
├── .gitignore                        # Excludes .env*, build outputs, native bin/, logs, images
├── package.json                      # npm workspaces: backend + desktop
├── README.md
├── backend/                          # Localhost AI Brain (:4000)
│   └── src/
│       ├── index.ts                  # Express + Reverse WebSocket bootstrap
│       ├── config.ts                 # Env loader + masked key helper
│       ├── openrouter/
│       │   ├── openrouter.routes.ts  # POST /api/v1/ai/openrouter
│       │   ├── openrouter.service.ts # Free-guard, vision fallback rotation, AbortSignal
│       │   └── history-pruner.ts     # N=3 screenshot window + TOTM bounds
│       ├── mcp/
│       │   └── mcp-gateway.ts        # /mcp/ws Reverse WS transport + MCP Client
│       └── agent/
│           ├── orchestrator.ts       # Single-action loop, token tracking, fast-fail guard
│           ├── prompts.ts            # OS-aware Computer Use prompt + output contract
│           └── tasks.routes.ts       # /tasks/run, /stop, /events (SSE), /trace
└── desktop/                          # Electron MCP Tool Provider + 2-Page UI
    ├── scripts/run-electron.cjs      # Unsets ELECTRON_RUN_AS_NODE for IDE terminals
    ├── native/
    │   ├── win32-worker.ps1          # Persistent Windows 10/11 DPI-V2 worker
    │   └── macos-driver.swift        # Persistent macOS CGEvent + AX worker
    ├── electron/
    │   ├── main.ts                   # BrowserWindow, non-focusing Stop HUD, Ctrl/Cmd+Shift+X
    │   ├── preload.ts                # Secure contextBridge API
    │   ├── screen-capture.ts         # Cross-platform desktopCapturer -> JPEG base64
    │   ├── mcp-tunnel.ts             # Outbound Reverse WS + MCP Server (9 tools)
    │   └── drivers/                  # OsDriver factory (WindowsDriver / MacOsDriver)
    └── src/                          # Minimalist 2-Page TOTM Labs React UI (zero localStorage)
        ├── App.tsx
        ├── components/Icons.tsx
        ├── pages/TaskRunnerPage.tsx
        ├── pages/SystemSetupPage.tsx
        └── styles.css
```

---

## 7. Production Integration Path into TOTM Platform

When promoting this POC into TOTM's production stack (`abcde-agentic-ai-be` + `totm-mcp-service` on Railway):
1. Mount `mcp-gateway.ts` inside `totm-mcp-service` (or `abcde-agentic-ai-be`) behind `wss://.../mcp/ws`, authenticating each Electron client session with the user's JWT / workspace token.
2. Replace `backend/src/openrouter/` with direct calls to `abcde-agentic-ai-be`'s existing `AiService.executeChat` (already aligned on DTO shape, `VISION_FALLBACK_MODELS`, and `MAX_MEDIA_PARTS = 10`).
3. Register connected desktop sessions as dynamic workflow tool nodes in the Digital Employee orchestrator so workflows can seamlessly mix Cloud MCP nodes (Google Sheets/Mail) with Desktop MCP nodes (WhatsApp Desktop, local ERP).
4. Distribute the Electron Desktop App with `TOTM_BACKEND_URL` pointed at the Railway staging/production endpoint and package signed binaries (`electron-builder`) for Windows and macOS.
