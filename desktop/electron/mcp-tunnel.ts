import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type JSONRPCMessage,
} from '@modelcontextprotocol/sdk/types.js';
import WebSocket from 'ws';
import { z } from 'zod';
import { OsDriver } from './drivers';
import { capturePrimaryScreen, getDisplayGeometry } from './screen-capture';

export interface TaskStateNotification {
  state: 'running' | 'idle';
  taskId?: string;
  step?: number;
  maxSteps?: number;
}

class ReverseWebSocketServerTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  constructor(
    private readonly ws: WebSocket,
    private readonly onTaskState: (notif: TaskStateNotification) => void,
  ) {}

  async start(): Promise<void> {
    this.ws.on('message', (raw) => {
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        const msg = JSON.parse(text) as any;
        if (msg?.method === 'totm/task_state') {
          this.onTaskState(msg.params || { state: 'idle' });
          return;
        }
        this.onmessage?.(msg as JSONRPCMessage);
      } catch (err: any) {
        this.onerror?.(err instanceof Error ? err : new Error(String(err)));
      }
    });

    this.ws.on('error', (err) => {
      this.onerror?.(err instanceof Error ? err : new Error(String(err)));
    });

    this.ws.on('close', () => {
      this.onclose?.();
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Reverse WebSocket tunnel is not open');
    }
    await new Promise<void>((resolve, reject) => {
      this.ws.send(JSON.stringify(message), (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  async close(): Promise<void> {
    if (
      this.ws.readyState === WebSocket.OPEN ||
      this.ws.readyState === WebSocket.CONNECTING
    ) {
      this.ws.close(1000, 'Desktop MCP disconnected');
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const MCP_TOOL_DEFINITIONS = [
  {
    name: 'launch_app',
    description:
      'Launch or focus an external desktop application (e.g. "Calculator", "WhatsApp", "Notepad") and return a fresh screenshot.',
    inputSchema: {
      type: 'object',
      properties: {
        app_name: {
          type: 'string',
          description: 'Application name to launch or bring to front',
        },
      },
      required: ['app_name'],
      additionalProperties: false,
    },
  },
  {
    name: 'screenshot',
    description:
      'Capture the current desktop screen (excluding the controller UI) without performing any input.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'click',
    description:
      'Left-click at normalized coordinates (x, y) on the latest screenshot and return a fresh screenshot.',
    inputSchema: {
      type: 'object',
      properties: {
        x: {
          type: 'number',
          description: 'Normalized X coordinate from 0 (left edge) to 1000 (right edge) on the screenshot',
        },
        y: {
          type: 'number',
          description: 'Normalized Y coordinate from 0 (top edge) to 1000 (bottom edge) on the screenshot',
        },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'double_click',
    description:
      'Double-click at normalized coordinates (x, y) on the latest screenshot and return a fresh screenshot.',
    inputSchema: {
      type: 'object',
      properties: {
        x: {
          type: 'number',
          description: 'Normalized X coordinate from 0 (left edge) to 1000 (right edge) on the screenshot',
        },
        y: {
          type: 'number',
          description: 'Normalized Y coordinate from 0 (top edge) to 1000 (bottom edge) on the screenshot',
        },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'right_click',
    description:
      'Right-click at normalized coordinates (x, y) on the latest screenshot and return a fresh screenshot.',
    inputSchema: {
      type: 'object',
      properties: {
        x: {
          type: 'number',
          description: 'Normalized X coordinate from 0 (left edge) to 1000 (right edge) on the screenshot',
        },
        y: {
          type: 'number',
          description: 'Normalized Y coordinate from 0 (top edge) to 1000 (bottom edge) on the screenshot',
        },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'type',
    description:
      'Type text into the currently focused field of the target app. Uses clipboard paste safely for general text and direct keystrokes for numeric/math expressions.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text or expression to enter' },
        mode: {
          type: 'string',
          enum: ['auto', 'paste', 'keys'],
          description:
            'Input method: auto (default), paste (IME-safe), or keys (direct keystrokes)',
        },
        submit: {
          type: 'boolean',
          description: 'If true, presses Return/Enter after typing',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'key_press',
    description:
      'Press a single key or shortcut combination (e.g. "Return", "Escape", "Tab", or "f" with modifiers ["ctrl"] on Windows / ["cmd"] on macOS).',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Key name or single character' },
        modifiers: {
          type: 'array',
          items: { type: 'string', enum: ['cmd', 'ctrl', 'alt', 'shift'] },
          description: 'Optional modifier keys',
        },
      },
      required: ['key'],
      additionalProperties: false,
    },
  },
  {
    name: 'scroll',
    description:
      'Scroll up or down at normalized coordinates (x, y) and return a fresh screenshot.',
    inputSchema: {
      type: 'object',
      properties: {
        x: {
          type: 'number',
          description: 'Normalized X coordinate from 0 (left edge) to 1000 (right edge) on the screenshot',
        },
        y: {
          type: 'number',
          description: 'Normalized Y coordinate from 0 (top edge) to 1000 (bottom edge) on the screenshot',
        },
        direction: {
          type: 'string',
          enum: ['up', 'down'],
          description: 'Scroll direction',
        },
        amount: {
          type: 'number',
          description: 'Scroll lines (1-15, default 3)',
        },
      },
      required: ['x', 'y', 'direction'],
      additionalProperties: false,
    },
  },
  {
    name: 'wait',
    description:
      'Wait briefly for external app UI to finish rendering, then capture a fresh screenshot.',
    inputSchema: {
      type: 'object',
      properties: {
        duration_ms: {
          type: 'number',
          description: 'Wait duration in milliseconds (200-3000, default 800)',
        },
      },
      additionalProperties: false,
    },
  },
];

const LaunchAppArgs = z.object({ app_name: z.string().min(1) });
const CoordArgs = z.object({ x: z.number(), y: z.number() });
const TypeArgs = z.object({
  text: z.string().min(1),
  mode: z.enum(['auto', 'paste', 'keys']).optional(),
  submit: z.boolean().optional(),
});
const KeyPressArgs = z.object({
  key: z.string().min(1),
  modifiers: z.array(z.enum(['cmd', 'ctrl', 'alt', 'shift'])).optional(),
});
const ScrollArgs = z.object({
  x: z.number(),
  y: z.number(),
  direction: z.enum(['up', 'down']),
  amount: z.number().int().min(1).max(15).optional(),
});
const WaitArgs = z.object({
  duration_ms: z.number().int().min(200).max(3000).optional(),
});

export class DesktopMcpTunnel {
  private ws: WebSocket | null = null;
  private mcpServer: Server | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly backendWsBaseUrl: string,
    private readonly driver: OsDriver,
    private readonly onTaskState: (notif: TaskStateNotification) => void,
    private readonly onConnectionChange: (connected: boolean) => void,
  ) {}

  start(): void {
    this.stopped = false;
    void this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    await this.cleanupSocket();
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, 2500);
  }

  private async cleanupSocket(): Promise<void> {
    if (this.mcpServer) {
      await this.mcpServer.close().catch(() => {});
      this.mcpServer = null;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
      if (
        this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING
      ) {
        this.ws.close();
      }
      this.ws = null;
    }
    this.onConnectionChange(false);
  }

  private createConfiguredMcpServer(): Server {
    const server = new Server(
      { name: 'totm-desktop-mcp-provider', version: '0.1.0' },
      { capabilities: { tools: {} } },
    );

    const settleAndCapture = async (summary: string, settleMs: number) => {
      if (settleMs > 0) {
        await sleep(settleMs);
      }
      const shot = await capturePrimaryScreen();
      return {
        content: [
          {
            type: 'text' as const,
            text: `${summary} | Screen=${shot.geometry.imageWidth}x${shot.geometry.imageHeight}`,
          },
          {
            type: 'image' as const,
            data: shot.base64,
            mimeType: shot.mimeType,
          },
        ],
      };
    };

    const toNormalized = (x: number, y: number) => {
      const geo = getDisplayGeometry();
      // Support both [0..1] normalized floats (e.g. Nemotron/Qwen) and [0..1000] grid coordinates.
      const isUnitSpace = x >= 0 && x <= 1 && y >= 0 && y <= 1 && (x > 0 || y > 0);
      const u = Math.min(1, Math.max(0, isUnitSpace ? x : x / 1000));
      const v = Math.min(1, Math.max(0, isUnitSpace ? y : y / 1000));
      const px = Math.round(u * geo.imageWidth);
      const py = Math.round(v * geo.imageHeight);
      return { u, v, px, py };
    };

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: MCP_TOOL_DEFINITIONS,
    }));

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const name = request.params.name;
      const args = request.params.arguments || {};

      try {
        switch (name) {
          case 'launch_app': {
            const { app_name } = LaunchAppArgs.parse(args);
            await this.driver.launchApp(app_name);
            return settleAndCapture(`Launched and focused "${app_name}"`, 750);
          }
          case 'screenshot': {
            return settleAndCapture('Captured current desktop screenshot', 0);
          }
          case 'click': {
            const { x, y } = CoordArgs.parse(args);
            const { u, v, px, py } = toNormalized(x, y);
            await this.driver.click(u, v, 'left', 1);
            return settleAndCapture(`Clicked at (${px}, ${py})`, 350);
          }
          case 'double_click': {
            const { x, y } = CoordArgs.parse(args);
            const { u, v, px, py } = toNormalized(x, y);
            await this.driver.click(u, v, 'left', 2);
            return settleAndCapture(`Double-clicked at (${px}, ${py})`, 400);
          }
          case 'right_click': {
            const { x, y } = CoordArgs.parse(args);
            const { u, v, px, py } = toNormalized(x, y);
            await this.driver.click(u, v, 'right', 1);
            return settleAndCapture(`Right-clicked at (${px}, ${py})`, 350);
          }
          case 'type': {
            const { text, mode, submit } = TypeArgs.parse(args);
            await this.driver.typeText(text, mode ?? 'auto', Boolean(submit));
            return settleAndCapture(
              `Typed "${text}"${submit ? ' + Return' : ''}`,
              350,
            );
          }
          case 'key_press': {
            const { key, modifiers } = KeyPressArgs.parse(args);
            await this.driver.keyPress(key, modifiers ?? []);
            return settleAndCapture(
              `Pressed key "${key}"${modifiers?.length ? ` with [${modifiers.join('+')}]` : ''}`,
              350,
            );
          }
          case 'scroll': {
            const { x, y, direction, amount } = ScrollArgs.parse(args);
            const { u, v, px, py } = toNormalized(x, y);
            await this.driver.scroll(u, v, direction, amount ?? 3);
            return settleAndCapture(
              `Scrolled ${direction} (${amount ?? 3} lines) at (${px}, ${py})`,
              400,
            );
          }
          case 'wait': {
            const { duration_ms } = WaitArgs.parse(args);
            const ms = duration_ms ?? 800;
            return settleAndCapture(`Waited ${ms}ms`, ms);
          }
          default:
            return {
              isError: true,
              content: [{ type: 'text', text: `Unknown MCP tool: ${name}` }],
            };
        }
      } catch (err: any) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || `Tool "${name}" execution failed`,
            },
          ],
        };
      }
    });

    return server;
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    await this.cleanupSocket();

    try {
      const info = this.driver.getPlatformInfo();
      const geo = getDisplayGeometry();
      const perms = await this.driver.checkPermissions();

      const params = new URLSearchParams({
        platform: info.platform,
        primaryModifier: info.primaryModifier,
        scaleFactor: String(geo.scaleFactor),
        logicalWidth: String(geo.logicalWidth),
        logicalHeight: String(geo.logicalHeight),
        imageWidth: String(geo.imageWidth),
        imageHeight: String(geo.imageHeight),
        elevated: String(perms.elevated),
        permissionsOk: String(perms.permissionsOk),
      });

      const wsUrl = `${this.backendWsBaseUrl}?${params.toString()}`;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.once('open', async () => {
        try {
          const mcpServer = this.createConfiguredMcpServer();
          const transport = new ReverseWebSocketServerTransport(ws, this.onTaskState);
          this.mcpServer = mcpServer;
          await mcpServer.connect(transport);
          this.onConnectionChange(true);
          console.log(
            `[Desktop MCP] Connected outbound tunnel -> ${this.backendWsBaseUrl}`,
          );
        } catch (err: any) {
          console.error('[Desktop MCP] Failed to bind MCP server:', err?.message || err);
          ws.close();
        }
      });

      ws.on('close', () => {
        if (this.ws === ws) {
          void this.cleanupSocket();
          this.scheduleReconnect();
        }
      });

      ws.on('error', () => {
        // 'close' event handles cleanup & reconnect.
      });
    } catch (err: any) {
      console.warn('[Desktop MCP] Connect attempt failed:', err?.message || err);
      this.scheduleReconnect();
    }
  }
}
