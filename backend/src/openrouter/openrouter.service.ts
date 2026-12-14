import { config, maskApiKey } from '../config.js';
import {
  ChatMessage,
  MAX_COMPLETION_TOKENS,
  assertMediaWithinLimits,
  jsonLength,
  limitChatHistory,
  pruneScreenshotsInHistory,
} from './history-pruner.js';

export interface OpenRouterChatPayload {
  model?: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  tools?: Record<string, unknown>[];
  tool_choice?: string | Record<string, unknown>;
  parallel_tool_calls?: boolean;
  provider?: Record<string, unknown>;
}

export enum FallbackAction {
  SWITCH_MODEL = 'switch_model',
  FATAL = 'fatal',
}

const MODEL_ROTATION_STATUS_CODES = [404, 429, 500, 502, 503, 504];

export function isFreeModel(model?: string | null): boolean {
  if (!model) return false;
  const normalized = model.trim().toLowerCase();
  return normalized.endsWith(':free') || normalized === 'openrouter/free';
}

export function requiredInputModality(messages: ChatMessage[]): 'image' | 'text' {
  for (const msg of messages ?? []) {
    if (!Array.isArray(msg?.content)) continue;
    for (const part of msg.content) {
      if (part?.type === 'image_url') return 'image';
    }
  }
  return 'text';
}

export function classifyOpenRouterError(
  statusCode: number,
  payload?: any,
  message?: string,
): FallbackAction {
  if (MODEL_ROTATION_STATUS_CODES.includes(statusCode)) {
    return FallbackAction.SWITCH_MODEL;
  }
  const blob = `${JSON.stringify(payload || '')} ${message || ''}`.toLowerCase();
  if (
    statusCode === 400 &&
    (blob.includes('image') || blob.includes('tool') || blob.includes('endpoint'))
  ) {
    // Upstream provider does not support image/tools on a specific slug -> try next model.
    return FallbackAction.SWITCH_MODEL;
  }
  return FallbackAction.FATAL;
}

export function invalidCompletionReason(data: any): string | null {
  if (!data || typeof data !== 'object') {
    return 'response body was not a JSON object';
  }
  const choices = data.choices;
  if (!choices || (Array.isArray(choices) && choices.length === 0)) {
    if (data.error && typeof data.error === 'object' && data.error.message) {
      return `no choices returned (${data.error.message})`;
    }
    return 'no choices returned';
  }
  if (!Array.isArray(choices)) {
    return 'choices was not a list';
  }
  return null;
}

export function buildModelOrder(
  requestedModel: string | undefined,
  modality: 'image' | 'text',
): string[] {
  const allowPaid = config.allowPaidModels;
  const candidates = [
    requestedModel || config.openRouterModel,
    ...(modality === 'image' ? config.visionFallbackModels : config.visionFallbackModels),
  ];
  const order: string[] = [];
  for (const raw of candidates) {
    const slug = (raw || '').trim();
    if (!slug) continue;
    if (!allowPaid && !isFreeModel(slug)) continue;
    if (!order.includes(slug)) order.push(slug);
  }
  return order;
}

export class OpenRouterHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export class OpenRouterService {
  async executeChat(
    payload: OpenRouterChatPayload,
    signal?: AbortSignal,
  ): Promise<Record<string, any>> {
    const apiKey = config.openRouterApiKey;
    if (!apiKey || apiKey.includes('replace-with-your-key')) {
      throw new OpenRouterHttpError(
        400,
        'OPENROUTER_API_KEY is not configured in backend/.env',
      );
    }

    if (!payload || !Array.isArray(payload.messages) || payload.messages.length === 0) {
      throw new OpenRouterHttpError(400, 'messages must be a non-empty array');
    }

    const pruned = pruneScreenshotsInHistory(
      payload.messages,
      config.screenshotWindowSize,
    );
    const bounded = limitChatHistory(
      pruned,
      undefined,
      undefined,
      jsonLength(payload.tools),
    );
    assertMediaWithinLimits(bounded);

    const modality = requiredInputModality(bounded);
    const requestedModel = payload.model?.trim();
    if (requestedModel && !config.allowPaidModels && !isFreeModel(requestedModel)) {
      throw new OpenRouterHttpError(
        400,
        `Model "${requestedModel}" is not a free (:free) model and ALLOW_PAID_MODELS=false.`,
      );
    }

    const modelOrder = buildModelOrder(requestedModel, modality);
    if (modelOrder.length === 0) {
      throw new OpenRouterHttpError(
        400,
        `No eligible ${modality}-capable free models available.`,
      );
    }

    const maxTokens = payload.max_tokens
      ? Math.min(Math.max(1, Math.floor(payload.max_tokens)), MAX_COMPLETION_TOKENS)
      : 2048;

    let lastStatus = 502;
    let lastReason = 'Unknown OpenRouter error';

    for (const model of modelOrder) {
      if (signal?.aborted) {
        throw new OpenRouterHttpError(499, 'Request aborted by user');
      }

      const body: Record<string, unknown> = {
        model,
        messages: bounded,
        temperature: payload.temperature ?? 0.1,
        max_tokens: maxTokens,
        provider: {
          allow_fallbacks: true,
          ...(payload.provider || {}),
        },
      };
      if (payload.tools && payload.tools.length > 0) {
        body.tools = payload.tools;
        body.tool_choice = payload.tool_choice ?? 'auto';
        if (payload.parallel_tool_calls !== undefined) {
          body.parallel_tool_calls = payload.parallel_tool_calls;
        }
      }

      try {
        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'HTTP-Referer': config.frontendDomain,
            'X-Title': config.appName,
          },
          body: JSON.stringify(body),
          signal,
        });

        const data = (await response.json().catch(() => null)) as any;

        if (!response.ok) {
          lastStatus = response.status;
          lastReason =
            data?.error?.message || `OpenRouter returned HTTP ${response.status}`;
          const action = classifyOpenRouterError(response.status, data, lastReason);
          console.warn(
            `[OpenRouter] Model ${model} failed HTTP ${response.status} -> ${action}: ${lastReason}`,
          );
          if (action === FallbackAction.SWITCH_MODEL) {
            continue;
          }
          throw new OpenRouterHttpError(response.status, lastReason, data);
        }

        const invalidReason = invalidCompletionReason(data);
        if (invalidReason) {
          lastStatus = 502;
          lastReason = invalidReason;
          console.warn(`[OpenRouter] Model ${model} returned invalid body: ${invalidReason}`);
          continue;
        }

        const maskedKey = maskApiKey(apiKey);
        return {
          ...data,
          key_used: maskedKey,
          key_type: 'env',
          model_used: data.model || model,
        };
      } catch (err: any) {
        if (err instanceof OpenRouterHttpError) {
          throw err;
        }
        if (err?.name === 'AbortError' || signal?.aborted) {
          throw new OpenRouterHttpError(499, 'Request aborted by user');
        }
        lastStatus = 502;
        lastReason = err?.message || 'Network failure contacting OpenRouter';
        console.warn(`[OpenRouter] Model ${model} network/fetch error: ${lastReason}`);
      }
    }

    throw new OpenRouterHttpError(
      lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502,
      `All OpenRouter free vision models failed (${modelOrder.join(', ')}): ${lastReason}`,
    );
  }
}

export const openRouterService = new OpenRouterService();
