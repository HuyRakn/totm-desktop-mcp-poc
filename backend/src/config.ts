import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load backend/.env first, falling back to repo root .env.
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function parseList(raw: string | undefined, fallback: string[]): string[] {
  if (raw === undefined) return [...fallback];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const DEFAULT_VISION_FALLBACKS = [
  'google/gemma-4-31b-it:free',
  'google/gemma-4-26b-a4b-it:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  'meta/muse-ember-1.1:free',
];

export const config = {
  port: Number(process.env.PORT || 4000),
  frontendDomain: process.env.FRONTEND_DOMAIN || 'http://localhost:5173',
  appName: process.env.APP_NAME || 'TOTM Desktop MCP Agent POC',
  openRouterApiKey: (process.env.OPENROUTER_API_KEY || '').trim(),
  openRouterModel: (process.env.OPENROUTER_MODEL || 'nvidia/nemotron-3.5-super-vl:free').trim(),
  visionFallbackModels: parseList(process.env.VISION_FALLBACK_MODELS, DEFAULT_VISION_FALLBACKS),
  allowPaidModels: (process.env.ALLOW_PAID_MODELS || 'false').toLowerCase() === 'true',
  maxSteps: Math.max(1, Number(process.env.MAX_STEPS || 15)),
  screenshotWindowSize: Math.max(1, Number(process.env.SCREENSHOT_WINDOW_SIZE || 3)),
};

/**
 * Masks an API key for safe logging/responses, matching TOTM BE formatting.
 */
export function maskApiKey(key: string): string {
  if (!key) return 'unconfigured';
  if (key.length <= 12) return `${key.slice(0, 4)}****`;
  return `${key.slice(0, 8)}****${key.slice(-4)}`;
}
