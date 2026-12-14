/**
 * Chat history bounding and screenshot sliding-window pruning.
 * Mirrors TOTM Backend's `chat-history-limit.ts` limits so the POC conforms
 * to production constraints (MAX_MEDIA_PARTS = 10, MAX_HISTORY_MESSAGES = 50).
 */

export const MAX_CHAT_MESSAGES = 500;
export const MAX_HISTORY_MESSAGES = 50;
export const MAX_MESSAGE_TEXT_LENGTH = 100_000;
export const MAX_COMPLETION_TOKENS = 8192;
export const MAX_TOTAL_TEXT_LENGTH = 200_000;
export const MAX_MEDIA_PARTS = 10;
export const MAX_MEDIA_TOTAL_LENGTH = 20_000_000;

export interface ContentPart {
  type: string;
  text?: string;
  image_url?: { url: string; detail?: string };
  [key: string]: unknown;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ContentPart[] | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

export function jsonLength(value: unknown): number {
  if (value === undefined || value === null) return 0;
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

export function messageTextLength(message: ChatMessage): number {
  const content = message?.content;
  let length = 0;
  if (typeof content === 'string') {
    length = content.length;
  } else if (Array.isArray(content)) {
    length = content.reduce(
      (sum, part) => sum + (typeof part?.text === 'string' ? part.text.length : 0),
      0,
    );
  }
  return length + jsonLength(message?.tool_calls);
}

/**
 * Keeps only the `keepLastN` most recent `image_url` parts across the message
 * array, replacing older image payloads with a compact text placeholder.
 * Never drops `tool` messages or breaks assistant/tool_calls pairing.
 */
export function pruneScreenshotsInHistory(
  messages: ChatMessage[],
  keepLastN = 3,
): ChatMessage[] {
  if (!Array.isArray(messages) || keepLastN < 0) return messages;

  // First pass: collect positions of all image_url parts from oldest to newest.
  const imageCoords: Array<{ msgIdx: number; partIdx: number }> = [];
  for (let m = 0; m < messages.length; m++) {
    const content = messages[m]?.content;
    if (!Array.isArray(content)) continue;
    for (let p = 0; p < content.length; p++) {
      if (content[p]?.type === 'image_url') {
        imageCoords.push({ msgIdx: m, partIdx: p });
      }
    }
  }

  if (imageCoords.length <= keepLastN) {
    return messages;
  }

  const dropCount = imageCoords.length - keepLastN;
  const toDrop = new Set(
    imageCoords.slice(0, dropCount).map((c) => `${c.msgIdx}:${c.partIdx}`),
  );

  return messages.map((msg, msgIdx) => {
    if (!Array.isArray(msg.content)) return msg;
    const nextParts = msg.content.map((part, partIdx) => {
      if (part?.type === 'image_url' && toDrop.has(`${msgIdx}:${partIdx}`)) {
        return {
          type: 'text',
          text: '[Previous step screenshot omitted to preserve context budget]',
        };
      }
      return part;
    });
    return { ...msg, content: nextParts };
  });
}

export function trimChatHistory(
  messages: ChatMessage[],
  maxHistory = MAX_HISTORY_MESSAGES,
): ChatMessage[] {
  if (!Array.isArray(messages)) return messages;

  let systemCount = 0;
  while (systemCount < messages.length && messages[systemCount]?.role === 'system') {
    systemCount++;
  }
  const system = messages.slice(0, systemCount);
  const rest = messages.slice(systemCount);
  if (rest.length <= maxHistory) return messages;

  let tail = rest.slice(rest.length - maxHistory);
  while (tail.length > 0 && tail[0]?.role === 'tool') {
    tail = tail.slice(1);
  }
  return [...system, ...tail];
}

export function limitChatHistory(
  messages: ChatMessage[],
  maxHistory = MAX_HISTORY_MESSAGES,
  maxTotal = MAX_TOTAL_TEXT_LENGTH,
  fixedLength = 0,
): ChatMessage[] {
  if (!Array.isArray(messages)) return messages;
  const trimmed = trimChatHistory(messages, maxHistory);

  let systemCount = 0;
  while (systemCount < trimmed.length && trimmed[systemCount]?.role === 'system') {
    systemCount++;
  }
  const system = trimmed.slice(0, systemCount);
  let tail = trimmed.slice(systemCount);

  let total =
    fixedLength + trimmed.reduce((sum, m) => sum + messageTextLength(m), 0);
  if (total <= maxTotal) return trimmed;

  const dropFirst = () => {
    total -= messageTextLength(tail[0]);
    tail = tail.slice(1);
  };

  while (total > maxTotal && tail.length > 1) {
    dropFirst();
    while (tail.length > 1 && tail[0]?.role === 'tool') {
      dropFirst();
    }
  }

  if (total > maxTotal) {
    throw new Error(
      `Chat request is too large: exceeds ${maxTotal} text characters`,
    );
  }
  if (tail[0]?.role === 'tool') {
    throw new Error(
      'Chat request is too large: latest tool result cannot be orphaned',
    );
  }
  return [...system, ...tail];
}

export function assertMediaWithinLimits(
  messages: ChatMessage[],
  maxParts = MAX_MEDIA_PARTS,
  maxLength = MAX_MEDIA_TOTAL_LENGTH,
): void {
  let parts = 0;
  let length = 0;
  for (const message of messages ?? []) {
    if (!Array.isArray(message?.content)) continue;
    for (const part of message.content) {
      if (part?.type === 'image_url') {
        parts++;
        length += String(part?.image_url?.url ?? '').length;
      }
    }
  }
  if (parts > maxParts) {
    throw new Error(
      `Chat request has too many images: at most ${maxParts} can be sent at once`,
    );
  }
  if (length > maxLength) {
    throw new Error(
      `Chat request media is too large: at most ${maxLength} characters allowed`,
    );
  }
}
