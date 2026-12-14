import { IncomingMessage, Server as HttpServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { WebSocket, WebSocketServer } from 'ws';

export interface DesktopClientMetadata {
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
}

export interface DiscoveredMcpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolCallResult {
  text: string;
  imageBase64?: string;
  imageMimeType?: string;
  isError: boolean;
}

/**
 * Adapts an active inbound WebSocket (opened outbound by the Electron Desktop
 * app behind NAT/firewall) into an MCP Client Transport.
 */
class ReverseWebSocketClientTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  constructor(private readonly ws: WebSocket) {}

  async start(): Promise<void> {
    this.ws.on('message', (raw) => {
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        const parsed = JSON.parse(text) as JSONRPCMessage;
        this.onmessage?.(parsed);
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
      throw new Error('Desktop MCP WebSocket is not open');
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
      this.ws.close(1000, 'MCP session closed');
    }
  }
}

export class McpGateway {
  private wss: WebSocketServer | null = null;
  private activeWs: WebSocket | null = null;
  private client: Client | null = null;
  private transport: ReverseWebSocketClientTransport | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private metadata: DesktopClientMetadata | null = null;
  private tools: DiscoveredMcpTool[] = [];
  private listeners = new Set<() => void>();

  attach(server: HttpServer): void {
    this.wss = new WebSocketServer({ server, path: '/mcp/ws' });

    this.wss.on('connection', async (ws: WebSocket, req: IncomingMessage) => {
      await this.handleIncomingConnection(ws, req);
    });
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore listener errors.
      }
    }
  }

  private parseMetadata(req: IncomingMessage): DesktopClientMetadata {
    const url = new URL(req.url || '/mcp/ws', 'http://localhost');
    const q = url.searchParams;
    const platform = q.get('platform') || 'unknown';
    return {
      platform,
      primaryModifier: platform === 'darwin' ? 'cmd' : 'ctrl',
      scaleFactor: Number(q.get('scaleFactor') || 1),
      logicalWidth: Number(q.get('logicalWidth') || 1280),
      logicalHeight: Number(q.get('logicalHeight') || 800),
      imageWidth: Number(q.get('imageWidth') || 1280),
      imageHeight: Number(q.get('imageHeight') || 800),
      elevated: q.get('elevated') === 'true',
      permissionsOk: q.get('permissionsOk') !== 'false',
      connectedAt: new Date().toISOString(),
    };
  }

  private async handleIncomingConnection(
    ws: WebSocket,
    req: IncomingMessage,
  ): Promise<void> {
    await this.teardownActiveSession();

    const meta = this.parseMetadata(req);
    const transport = new ReverseWebSocketClientTransport(ws);
    const client = new Client(
      { name: 'totm-ai-brain', version: '0.1.0' },
      { capabilities: {} },
    );

    this.activeWs = ws;
    this.transport = transport;
    this.client = client;
    this.metadata = meta;

    let isAlive = true;
    ws.on('pong', () => {
      isAlive = true;
    });

    this.heartbeatTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!isAlive) {
        console.warn('[MCP Gateway] Desktop tunnel missed pong; terminating.');
        ws.terminate();
        return;
      }
      isAlive = false;
      ws.ping();
    }, 15_000);

    ws.on('close', () => {
      if (this.activeWs === ws) {
        void this.teardownActiveSession();
      }
    });

    try {
      await client.connect(transport);
      const listResult = await client.listTools();
      this.tools = (listResult.tools || []).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: (t.inputSchema || { type: 'object', properties: {} }) as Record<
          string,
          unknown
        >,
      }));
      console.log(
        `[MCP Gateway] Desktop connected (${meta.platform}, canvas=${meta.imageWidth}x${meta.imageHeight}). Discovered ${this.tools.length} tools: ${this.tools.map((t) => t.name).join(', ')}`,
      );
      this.emitChange();
    } catch (err: any) {
      console.error('[MCP Gateway] Handshake failed:', err?.message || err);
      await this.teardownActiveSession();
    }
  }

  private async teardownActiveSession(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    const prevTransport = this.transport;
    this.activeWs = null;
    this.client = null;
    this.transport = null;
    this.metadata = null;
    this.tools = [];
    if (prevTransport) {
      await prevTransport.close().catch(() => {});
    }
    this.emitChange();
  }

  isConnected(): boolean {
    return (
      this.client !== null &&
      this.activeWs !== null &&
      this.activeWs.readyState === WebSocket.OPEN &&
      this.tools.length > 0
    );
  }

  getStatus() {
    return {
      connected: this.isConnected(),
      metadata: this.metadata,
      tools: this.tools,
    };
  }

  getTools(): DiscoveredMcpTool[] {
    return this.tools;
  }

  getMetadata(): DesktopClientMetadata | null {
    return this.metadata;
  }

  /**
   * Sends an out-of-band JSON-RPC notification to Electron (e.g. task_state running/idle)
   * so the desktop window can auto-minimize during execution and restore afterwards.
   */
  async notifyTaskState(
    state: 'running' | 'idle',
    taskId: string,
    step?: number,
    maxSteps?: number,
  ): Promise<void> {
    if (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) return;
    const msg = {
      jsonrpc: '2.0',
      method: 'totm/task_state',
      params: { state, taskId, step, maxSteps },
    };
    this.activeWs.send(JSON.stringify(msg), () => {});
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolCallResult> {
    if (!this.client || !this.isConnected()) {
      throw new Error('Desktop MCP tunnel is disconnected');
    }
    if (signal?.aborted) {
      throw new Error('Task aborted');
    }

    const result = await this.client.callTool(
      { name, arguments: args },
      undefined,
      { signal, timeout: 45_000 },
    );

    const content = Array.isArray((result as any).content)
      ? ((result as any).content as Array<Record<string, any>>)
      : [];

    const textParts: string[] = [];
    let imageBase64: string | undefined;
    let imageMimeType: string | undefined;

    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        textParts.push(part.text);
      } else if (part?.type === 'image' && typeof part.data === 'string') {
        imageBase64 = part.data;
        imageMimeType = part.mimeType || 'image/jpeg';
      }
    }

    return {
      text: textParts.join('\n') || 'OK',
      imageBase64,
      imageMimeType,
      isError: Boolean((result as any).isError),
    };
  }
}

export const mcpGateway = new McpGateway();
