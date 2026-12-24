import type { FunctionTool } from '@harness/protocol';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ContentPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export type Message =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export type Effort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ChatRequest {
  messages: Message[];
  /** When given, the reply must be exactly one call of one of these tools. */
  tools?: FunctionTool[];
  /** Leave out to use the model server's default. Keep it constant in a conversation. */
  effort?: Effort;
  /** Most thinking tokens. Not taken out of maxTokens. */
  thinkingBudget?: number;
  maxTokens?: number;
}

export interface ChatUsage {
  promptTokens: number;
  /** Prompt tokens reused from the server's cache. */
  cachedTokens: number;
  /** All generated tokens, thinking included. */
  completionTokens: number;
  thinkingTokens: number;
  /** Server-side times. Null when the server does not report them. */
  queueMs: number | null;
  promptMs: number | null;
  generateMs: number | null;
}

export interface ChatReply {
  content: string;
  thinking: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  usage: ChatUsage;
  /** Wall time measured here, network included. */
  totalMs: number;
  firstTokenMs: number | null;
}

export interface ChatOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ModelProvider {
  /** Name of the served model. Throws a ModelError if it is not ready. */
  ready(): Promise<string>;
  chat(request: ChatRequest, options?: ChatOptions): Promise<ChatReply>;
}

export type ModelErrorKind = 'loading' | 'busy' | 'unreachable' | 'timeout' | 'rejected' | 'broken';

export class ModelError extends Error {
  readonly kind: ModelErrorKind;
  readonly retryAfterMs: number | null;

  constructor(kind: ModelErrorKind, message: string, retryAfterMs: number | null = null) {
    super(message);
    this.name = 'ModelError';
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}
