import { Router, Request, Response } from 'express';
import { config, maskApiKey } from '../config.js';
import { mcpGateway } from '../mcp/mcp-gateway.js';
import { agentOrchestrator } from './orchestrator.js';

export const tasksRouter = Router();

tasksRouter.get('/agent/status', (_req: Request, res: Response) => {
  const mcpStatus = mcpGateway.getStatus();
  res.json({
    backend: {
      ok: true,
      port: config.port,
      openRouterConfigured:
        Boolean(config.openRouterApiKey) &&
        !config.openRouterApiKey.includes('replace-with-your-key'),
      keyMasked: maskApiKey(config.openRouterApiKey),
      defaultModel: config.openRouterModel,
      allowPaidModels: config.allowPaidModels,
      maxSteps: config.maxSteps,
    },
    mcp: mcpStatus,
    activeTaskId: agentOrchestrator.getActiveTaskId(),
  });
});

tasksRouter.post('/tasks/run', async (req: Request, res: Response) => {
  const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : '';
  const instructions =
    typeof req.body?.instructions === 'string'
      ? req.body.instructions.trim()
      : undefined;
  const maxSteps =
    typeof req.body?.maxSteps === 'number' ? req.body.maxSteps : undefined;
  const wait = req.query.wait === 'true' || req.body?.wait === true;

  if (!goal) {
    res.status(400).json({ message: 'goal is required' });
    return;
  }

  try {
    const task = await agentOrchestrator.startTask({
      goal,
      instructions,
      maxSteps,
      wait,
    });
    res.json({
      taskId: task.taskId,
      status: task.status,
      step: task.step,
      maxSteps: task.maxSteps,
      statusMessage: task.statusMessage,
      finalOutput: task.finalOutput,
      error: task.error,
      tokenUsage: task.tokenUsage,
    });
  } catch (err: any) {
    res.status(409).json({
      message: err?.message || 'Unable to start task',
    });
  }
});

tasksRouter.post('/tasks/stop-active', (_req: Request, res: Response) => {
  const stoppedId = agentOrchestrator.stopActiveTask();
  res.json({ stopped: Boolean(stoppedId), taskId: stoppedId });
});

tasksRouter.post('/tasks/:id/stop', (req: Request, res: Response) => {
  const stopped = agentOrchestrator.stopTask(String(req.params.id));
  res.json({ stopped, taskId: req.params.id });
});

tasksRouter.get('/tasks/:id', (req: Request, res: Response) => {
  const task = agentOrchestrator.getTask(String(req.params.id));
  if (!task) {
    res.status(404).json({ message: 'Task not found' });
    return;
  }
  // Strictly return clean final output & state (no screenshots, no trace blobs).
  res.json({
    taskId: task.taskId,
    status: task.status,
    step: task.step,
    maxSteps: task.maxSteps,
    statusMessage: task.statusMessage,
    finalOutput: task.finalOutput,
    error: task.error,
    tokenUsage: task.tokenUsage,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
  });
});

/**
 * Developer-only audit trace endpoint (metadata only, no base64 screenshots),
 * rendered strictly on Page 2's collapsible Inspector.
 */
tasksRouter.get('/tasks/:id/trace', (req: Request, res: Response) => {
  const task = agentOrchestrator.getTask(String(req.params.id));
  if (!task) {
    res.status(404).json({ message: 'Task not found' });
    return;
  }
  res.json({
    taskId: task.taskId,
    status: task.status,
    tokenUsage: task.tokenUsage,
    trace: task.trace,
  });
});

tasksRouter.get('/tasks/:id/events', (req: Request, res: Response) => {
  const taskId = String(req.params.id);
  const task = agentOrchestrator.getTask(taskId);
  if (!task) {
    res.status(404).json({ message: 'Task not found' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const sendEvent = (payload: unknown) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  sendEvent({
    type:
      task.status === 'running'
        ? 'status'
        : task.status === 'completed'
          ? 'completed'
          : task.status === 'stopped'
            ? 'stopped'
            : 'failed',
    taskId: task.taskId,
    status: task.status,
    step: task.step,
    maxSteps: task.maxSteps,
    statusMessage: task.statusMessage,
    finalOutput: task.finalOutput,
    error: task.error,
    tokenUsage: task.tokenUsage,
  });

  if (task.status !== 'running') {
    res.end();
    return;
  }

  const unsubscribe = agentOrchestrator.subscribe(taskId, (event) => {
    sendEvent(event);
    if (event.status !== 'running') {
      unsubscribe();
      res.end();
    }
  });

  req.on('close', () => {
    unsubscribe();
  });
});
