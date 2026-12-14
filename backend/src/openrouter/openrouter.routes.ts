import { Router, Request, Response } from 'express';
import { OpenRouterHttpError, openRouterService } from './openrouter.service.js';

export const openRouterRouter = Router();

/**
 * TOTM Backend-compatible OpenRouter wrapper endpoint:
 * POST /api/v1/ai/openrouter
 */
openRouterRouter.post('/openrouter', async (req: Request, res: Response) => {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) {
      controller.abort();
    }
  });

  try {
    const result = await openRouterService.executeChat(req.body, controller.signal);
    res.json(result);
  } catch (err: any) {
    if (err instanceof OpenRouterHttpError) {
      res.status(err.statusCode).json({
        statusCode: err.statusCode,
        message: err.message,
      });
      return;
    }
    res.status(500).json({
      statusCode: 500,
      message: err?.message || 'Internal OpenRouter wrapper error',
    });
  }
});
