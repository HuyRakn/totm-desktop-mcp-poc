import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { config, maskApiKey } from './config.js';
import { mcpGateway } from './mcp/mcp-gateway.js';
import { openRouterRouter } from './openrouter/openrouter.routes.js';
import { tasksRouter } from './agent/tasks.routes.js';

const app = express();

app.use(cors());
app.use(express.json({ limit: '25mb' }));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'totm-desktop-mcp-backend',
    mcpConnected: mcpGateway.isConnected(),
  });
});

app.use('/api/v1/ai', openRouterRouter);
app.use('/api/v1', tasksRouter);

const server = http.createServer(app);
mcpGateway.attach(server);

server.listen(config.port, '127.0.0.1', () => {
  console.log(
    `[Backend] AI Brain listening on http://127.0.0.1:${config.port} (WS MCP: ws://127.0.0.1:${config.port}/mcp/ws)`,
  );
  console.log(
    `[Backend] Default model=${config.openRouterModel} | allowPaid=${config.allowPaidModels} | key=${maskApiKey(config.openRouterApiKey)}`,
  );
});
