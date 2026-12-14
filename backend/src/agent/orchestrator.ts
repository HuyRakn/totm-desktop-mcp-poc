import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { mcpGateway } from '../mcp/mcp-gateway.js';
import { ChatMessage } from '../openrouter/history-pruner.js';
import { openRouterService } from '../openrouter/openrouter.service.js';
import { buildComputerUseSystemPrompt } from './prompts.js';

export type TaskStatus = 'running' | 'completed' | 'failed' | 'stopped';

export interface TokenUsageSummary {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface TraceStep {
  step: number;
  toolName: string;
  arguments: Record<string, unknown>;
  resultSummary: string;
  modelUsed: string;
  tokenUsage: TokenUsageSummary;
  durationMs: number;
  timestamp: string;
}

export interface TaskRunRecord {
  taskId: string;
  goal: string;
  instructions?: string;
  status: TaskStatus;
  step: number;
  maxSteps: number;
  statusMessage: string;
  finalOutput: string | null;
  error: string | null;
  tokenUsage: TokenUsageSummary;
  startedAt: string;
  finishedAt: string | null;
  trace: TraceStep[];
}

export interface TaskEvent {
  type: 'status' | 'step' | 'completed' | 'failed' | 'stopped';
  taskId: string;
  status: TaskStatus;
  step: number;
  maxSteps: number;
  statusMessage: string;
  finalOutput?: string | null;
  error?: string | null;
  tokenUsage?: TokenUsageSummary;
}

const FINISH_TASK_TOOL = {
  type: 'function',
  function: {
    name: 'finish_task',
    description:
      'Call this ONLY after visually confirming on the latest screenshot that the task is complete. Returns ONLY the exact requested final data.',
    parameters: {
      type: 'object',
      properties: {
        final_output: {
          type: 'string',
          description:
            'The exact requested output data ONLY. No explanations, no screenshots, no intermediate steps.',
        },
      },
      required: ['final_output'],
      additionalProperties: false,
    },
  },
};

function sanitizeFinalOutput(raw: string): string {
  let cleaned = String(raw || '').trim();
  // Strip reasoning blocks if a reasoning model leaked <think>...</think>.
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Unwrap single fenced code block if the model wrapped JSON/value in ```...```.
  const fenceMatch = cleaned.match(/^```(?:\w+)?\s*\n?([\s\S]*?)\n?```$/);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  return cleaned;
}

function safeParseArgs(rawArgs: unknown): Record<string, unknown> {
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    return rawArgs as Record<string, unknown>;
  }
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * Fallback parser for free models that occasionally emit tool JSON in `content`
 * instead of structured `tool_calls`.
 */
function extractFallbackTextToolCall(
  content: string | null | undefined,
  allowedToolNames: Set<string>,
): { id: string; name: string; arguments: Record<string, unknown> } | null {
  if (!content || typeof content !== 'string') return null;
  const cleaned = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  const patterns = [
    /<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/i,
    /```json\s*(\{[\s\S]*?\})\s*```/i,
    /(\{[\s\S]*"name"\s*:\s*"[^"]+"[\s\S]*\})/,
  ];

  for (const regex of patterns) {
    const match = cleaned.match(regex);
    if (!match) continue;
    try {
      const obj = JSON.parse(match[1]);
      const name = obj?.name || obj?.tool;
      if (typeof name === 'string' && allowedToolNames.has(name)) {
        const args = safeParseArgs(obj?.arguments ?? obj?.args ?? obj?.parameters);
        return {
          id: `call_fallback_${randomUUID().slice(0, 8)}`,
          name,
          arguments: args,
        };
      }
    } catch {
      // Continue trying next pattern.
    }
  }
  return null;
}

export class AgentOrchestrator {
  private tasks = new Map<string, TaskRunRecord>();
  private activeControllers = new Map<string, AbortController>();
  private listeners = new Map<string, Set<(event: TaskEvent) => void>>();

  getTask(taskId: string): TaskRunRecord | undefined {
    return this.tasks.get(taskId);
  }

  getActiveTaskId(): string | null {
    for (const [id, task] of this.tasks.entries()) {
      if (task.status === 'running') return id;
    }
    return null;
  }

  subscribe(taskId: string, cb: (event: TaskEvent) => void): () => void {
    let set = this.listeners.get(taskId);
    if (!set) {
      set = new Set();
      this.listeners.set(taskId, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
      if (set?.size === 0) this.listeners.delete(taskId);
    };
  }

  private emit(event: TaskEvent): void {
    const set = this.listeners.get(event.taskId);
    if (!set) return;
    for (const cb of set) {
      try {
        cb(event);
      } catch {
        // Ignore subscriber error.
      }
    }
  }

  stopTask(taskId: string): boolean {
    const controller = this.activeControllers.get(taskId);
    const task = this.tasks.get(taskId);
    if (!controller || !task || task.status !== 'running') {
      return false;
    }
    controller.abort();
    return true;
  }

  stopActiveTask(): string | null {
    const activeId = this.getActiveTaskId();
    if (!activeId) return null;
    this.stopTask(activeId);
    return activeId;
  }

  async startTask(params: {
    goal: string;
    instructions?: string;
    maxSteps?: number;
    wait?: boolean;
  }): Promise<TaskRunRecord> {
    if (this.getActiveTaskId()) {
      throw new Error('Another task is already running. Stop it before starting a new one.');
    }
    if (!mcpGateway.isConnected()) {
      throw new Error('Desktop MCP tunnel is not connected.');
    }

    const meta = mcpGateway.getMetadata();
    if (meta && !meta.permissionsOk) {
      throw new Error(
        'Required OS permissions are not granted yet. Open System Setup (Page 2) to enable them.',
      );
    }

    const taskId = randomUUID();
    const maxSteps = Math.min(
      Math.max(1, params.maxSteps ?? config.maxSteps),
      30,
    );

    const record: TaskRunRecord = {
      taskId,
      goal: params.goal.trim(),
      instructions: params.instructions?.trim() || undefined,
      status: 'running',
      step: 0,
      maxSteps,
      statusMessage: 'Initializing AI Brain...',
      finalOutput: null,
      error: null,
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      startedAt: new Date().toISOString(),
      finishedAt: null,
      trace: [],
    };

    this.tasks.set(taskId, record);
    const controller = new AbortController();
    this.activeControllers.set(taskId, controller);

    const runPromise = this.runLoop(record, controller.signal);

    if (params.wait) {
      await runPromise;
      return record;
    }

    void runPromise;
    return record;
  }

  private async runLoop(
    record: TaskRunRecord,
    signal: AbortSignal,
  ): Promise<void> {
    await mcpGateway.notifyTaskState('running', record.taskId, 0, record.maxSteps);

    try {
      const mcpTools = mcpGateway.getTools();
      const openRouterTools = [
        ...mcpTools.map((t) => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description || `Desktop MCP tool ${t.name}`,
            parameters: t.inputSchema,
          },
        })),
        FINISH_TASK_TOOL,
      ];

      const allowedToolNames = new Set<string>([
        ...mcpTools.map((t) => t.name),
        'finish_task',
      ]);

      const meta = mcpGateway.getMetadata();
      const messages: ChatMessage[] = [
        {
          role: 'system',
          content: buildComputerUseSystemPrompt(meta, record.instructions),
        },
        {
          role: 'user',
          content: `Task Goal:\n${record.goal}\n\nBegin by observing the desktop or launching the required application. Execute exactly ONE tool call per turn.`,
        },
      ];

      let hasObservedScreenshot = false;
      let lastActionSig: string | null = null;

      for (let step = 1; step <= record.maxSteps; step++) {
        if (signal.aborted) {
          throw new Error('ABORTED_BY_USER');
        }

        record.step = step;
        record.statusMessage = `Step ${step}/${record.maxSteps}: AI Brain planning next action...`;
        this.emit({
          type: 'status',
          taskId: record.taskId,
          status: 'running',
          step,
          maxSteps: record.maxSteps,
          statusMessage: record.statusMessage,
        });
        await mcpGateway.notifyTaskState(
          'running',
          record.taskId,
          step,
          record.maxSteps,
        );

        const llmStart = Date.now();
        const completion = await openRouterService.executeChat(
          {
            model: config.openRouterModel,
            messages,
            tools: openRouterTools,
            tool_choice: 'auto',
            parallel_tool_calls: false,
            temperature: 0.1,
            max_tokens: 2048,
          },
          signal,
        );

        const modelUsed = String(completion.model_used || config.openRouterModel);
        const promptTok = Number(completion.usage?.prompt_tokens || 0);
        const completionTok = Number(completion.usage?.completion_tokens || 0);
        const stepUsage: TokenUsageSummary = {
          promptTokens: promptTok,
          completionTokens: completionTok,
          totalTokens: Number(completion.usage?.total_tokens || promptTok + completionTok),
        };
        record.tokenUsage.promptTokens += stepUsage.promptTokens;
        record.tokenUsage.completionTokens += stepUsage.completionTokens;
        record.tokenUsage.totalTokens += stepUsage.totalTokens;

        const choiceMsg = completion.choices?.[0]?.message || {};

        let toolCall:
          | { id: string; name: string; arguments: Record<string, unknown> }
          | null = null;

        if (Array.isArray(choiceMsg.tool_calls) && choiceMsg.tool_calls.length > 0) {
          const first = choiceMsg.tool_calls[0];
          toolCall = {
            id: first.id || `call_${step}`,
            name: first.function?.name,
            arguments: safeParseArgs(first.function?.arguments),
          };
        } else {
          toolCall = extractFallbackTextToolCall(choiceMsg.content, allowedToolNames);
        }

        if (!toolCall) {
          // Model replied with plain text without calling a tool -> nudge it once.
          messages.push({
            role: 'assistant',
            content: choiceMsg.content || '',
          });
          messages.push({
            role: 'user',
            content:
              'You must call exactly one tool now. Use a Desktop MCP tool to interact/observe, or call finish_task({ "final_output": "..." }) once verified on a screenshot.',
          });
          record.trace.push({
            step,
            toolName: 'no_tool_nudge',
            arguments: {},
            resultSummary: 'Model returned text without tool_call; nudged.',
            modelUsed,
            tokenUsage: stepUsage,
            durationMs: Date.now() - llmStart,
            timestamp: new Date().toISOString(),
          });
          continue;
        }

        // Record ONLY the single selected tool call in assistant history (strict 1 action/turn).
        messages.push({
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: toolCall.id,
              type: 'function',
              function: {
                name: toolCall.name,
                arguments: JSON.stringify(toolCall.arguments),
              },
            },
          ],
        });

        if (toolCall.name === 'finish_task') {
          if (!hasObservedScreenshot) {
            const rejectText =
              'Rejected finish_task: you have not inspected any desktop screenshot yet. Call launch_app or screenshot first and verify the real screen state.';
            messages.push({
              role: 'tool',
              tool_call_id: toolCall.id,
              name: 'finish_task',
              content: rejectText,
            });
            record.trace.push({
              step,
              toolName: 'finish_task_rejected',
              arguments: toolCall.arguments,
              resultSummary: rejectText,
              modelUsed,
              tokenUsage: stepUsage,
              durationMs: Date.now() - llmStart,
              timestamp: new Date().toISOString(),
            });
            continue;
          }

          const cleanOutput = sanitizeFinalOutput(
            String(toolCall.arguments.final_output ?? ''),
          );
          record.status = 'completed';
          record.finalOutput = cleanOutput;
          record.statusMessage = 'Task completed.';
          record.finishedAt = new Date().toISOString();
          record.trace.push({
            step,
            toolName: 'finish_task',
            arguments: { final_output: cleanOutput },
            resultSummary: `Completed with pure output (${cleanOutput.length} chars).`,
            modelUsed,
            tokenUsage: stepUsage,
            durationMs: Date.now() - llmStart,
            timestamp: new Date().toISOString(),
          });

          this.emit({
            type: 'completed',
            taskId: record.taskId,
            status: 'completed',
            step,
            maxSteps: record.maxSteps,
            statusMessage: record.statusMessage,
            finalOutput: cleanOutput,
            tokenUsage: { ...record.tokenUsage },
          });
          return;
        }

        // Execute the single Desktop MCP tool call.
        record.statusMessage = `Step ${step}/${record.maxSteps}: Executing ${toolCall.name}...`;
        this.emit({
          type: 'step',
          taskId: record.taskId,
          status: 'running',
          step,
          maxSteps: record.maxSteps,
          statusMessage: record.statusMessage,
          tokenUsage: { ...record.tokenUsage },
        });

        const currentActionSig = `${toolCall.name}:${JSON.stringify(toolCall.arguments)}`;
        const repeatedSameAction = currentActionSig === lastActionSig;
        lastActionSig = currentActionSig;

        const toolStart = Date.now();
        const mcpResult = await mcpGateway.callTool(
          toolCall.name,
          toolCall.arguments,
          signal,
        );

        record.trace.push({
          step,
          toolName: toolCall.name,
          arguments: toolCall.arguments,
          resultSummary: mcpResult.text,
          modelUsed,
          tokenUsage: stepUsage,
          durationMs: Date.now() - toolStart,
          timestamp: new Date().toISOString(),
        });

        if (mcpResult.isError && mcpResult.text.includes('APP_NOT_INSTALLED:')) {
          throw new Error(mcpResult.text);
        }

        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          name: toolCall.name,
          content: mcpResult.text,
        });

        // Attach screenshot in a user message immediately after tool text for universal OpenRouter provider compatibility.
        if (mcpResult.imageBase64) {
          hasObservedScreenshot = true;
          const mime = mcpResult.imageMimeType || 'image/jpeg';
          const repeatNotice = repeatedSameAction
            ? ' Notice: You repeated the exact same action twice. Inspect the screenshot carefully and adjust coordinates or use keyboard tools (key_press / type with mode=\'keys\').'
            : '';
          messages.push({
            role: 'user',
            content: [
              {
                type: 'text',
                text: `Latest screenshot after "${toolCall.name}" (step ${step}/${record.maxSteps}). Verify the screen state, then perform the next single action or call finish_task if all required data is confirmed.${repeatNotice}`,
              },
              {
                type: 'image_url',
                image_url: {
                  url: `data:${mime};base64,${mcpResult.imageBase64}`,
                },
              },
            ],
          });
        }
      }

      // Max steps reached without finish_task.
      record.status = 'failed';
      record.error = `Reached maximum step limit (${record.maxSteps}) without completing the task.`;
      record.statusMessage = record.error;
      record.finishedAt = new Date().toISOString();
      this.emit({
        type: 'failed',
        taskId: record.taskId,
        status: 'failed',
        step: record.step,
        maxSteps: record.maxSteps,
        statusMessage: record.statusMessage,
        error: record.error,
        tokenUsage: { ...record.tokenUsage },
      });
    } catch (err: any) {
      const msg = err?.message || 'Task execution failed';
      if (signal.aborted || msg === 'ABORTED_BY_USER' || err?.statusCode === 499) {
        record.status = 'stopped';
        record.error = 'Task stopped by user.';
        record.statusMessage = record.error;
        record.finishedAt = new Date().toISOString();
        this.emit({
          type: 'stopped',
          taskId: record.taskId,
          status: 'stopped',
          step: record.step,
          maxSteps: record.maxSteps,
          statusMessage: record.statusMessage,
          error: record.error,
          tokenUsage: { ...record.tokenUsage },
        });
      } else {
        record.status = 'failed';
        record.error = msg;
        record.statusMessage = msg;
        record.finishedAt = new Date().toISOString();
        this.emit({
          type: 'failed',
          taskId: record.taskId,
          status: 'failed',
          step: record.step,
          maxSteps: record.maxSteps,
          statusMessage: record.statusMessage,
          error: msg,
          tokenUsage: { ...record.tokenUsage },
        });
      }
    } finally {
      this.activeControllers.delete(record.taskId);
      await mcpGateway.notifyTaskState('idle', record.taskId);
    }
  }
}

export const agentOrchestrator = new AgentOrchestrator();
