import {
  ModelError,
  type ChatOptions,
  type ChatReply,
  type ChatRequest,
  type ModelProvider,
  type ToolCall,
} from './provider.ts';
import { sseData } from './sse.ts';

/** The parts of a stream chunk that the harness reads, gufo's own ones included. */
interface Chunk {
  error?: { message?: string };
  choices?: {
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      /** What Ollama and newer versions of vLLM call it. */
      reasoning?: string | null;
      tool_calls?: {
        /** Some servers leave it out. */
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
  }[];
  timings?: { prompt_ms?: number; predicted_ms?: number };
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
    gufo?: { queue_ms?: number };
  } | null;
}

export interface OpenAiOptions {
  /** OpenAI-style base address, ending in /v1. */
  baseUrl: string;
  /** Leave out to use the first model the server lists. */
  model?: string;
  /** For a server that asks for one. */
  apiKey?: string;
  fetch?: typeof fetch;
}

/** The model server that .env names, for the command line. */
export function modelFromEnv(url = process.env['MODEL_BASE_URL']): OpenAiProvider {
  if (!url) throw new Error('Set MODEL_BASE_URL in .env.');
  return new OpenAiProvider({
    baseUrl: url,
    model: process.env['MODEL_NAME'] ?? '',
    apiKey: process.env['MODEL_API_KEY'] ?? '',
  });
}

/** What the server and its model are, as far as it says. */
export interface ModelInfo {
  model: string;
  /** The harness was tuned for this server and model. */
  isTuned: boolean;
}

/**
 * Fields that not every server knows. One that refuses a request because of such a field gets it
 * without from then on.
 */
const OPTIONAL = [
  'reasoning_budget_tokens',
  'reasoning_effort',
  'parallel_tool_calls',
  'stream_options',
] as const;

/**
 * An OpenAI-compatible Chat Completions API. It was made for gufo, whose extra fields it uses, and
 * leaves out what another server refuses.
 */
export class OpenAiProvider implements ModelProvider {
  readonly #base: string;
  #model: string | undefined;
  readonly #headers: Record<string, string>;
  readonly #refused = new Set<string>();
  readonly #fetch: typeof fetch;

  constructor(options: OpenAiOptions) {
    this.#base = options.baseUrl.replace(/\/+$/, '');
    this.#model = options.model || undefined;
    this.#headers = options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {};
    this.#fetch = options.fetch ?? fetch;
  }

  async ready(): Promise<string> {
    return (await this.info()).model;
  }

  /** Throws a ModelError if the server cannot answer yet, or does not have the model. */
  async info(): Promise<ModelInfo> {
    const signal = AbortSignal.timeout(10_000);
    try {
      await this.#request(new URL('/ready', this.#base).href, { signal });
    } catch (error) {
      // Only gufo has this address. What others answer there says nothing.
      if (!(error instanceof ModelError) || error.kind !== 'rejected') throw error;
    }
    const response = await this.#request(`${this.#base}/models`, { signal });
    let listed: { id: string; owned_by?: string }[];
    try {
      listed = ((await response.json()) as { data?: typeof listed }).data ?? [];
    } catch (error) {
      throw toModelError(error);
    }
    const found = this.#model ? listed.find((m) => m.id === this.#model) : listed[0];
    if (!found) {
      const names = listed.map((m) => m.id).join(', ');
      throw new ModelError(
        'broken',
        names
          ? `The model server has no model "${this.#model}". It has: ${names}`
          : 'The model server lists no models.',
      );
    }
    this.#model = found.id;
    return {
      model: found.id,
      isTuned: found.owned_by === 'gufo' && /qwen3\.8-flash-next/i.test(found.id),
    };
  }

  async chat(request: ChatRequest, options: ChatOptions = {}): Promise<ChatReply> {
    const signals = [options.signal, options.timeoutMs && AbortSignal.timeout(options.timeoutMs)];
    const model = this.#model ?? (await this.ready()); // gufo 0.33 refuses requests without one
    const started = performance.now();
    const signal = AbortSignal.any(signals.filter((s) => s instanceof AbortSignal));
    const response = await this.#ask(this.#body(model, request), signal);
    if (!response.body) throw new ModelError('broken', 'The model server sent no reply.');
    try {
      return await readReply(response.body, started);
    } catch (error) {
      throw toModelError(error);
    }
  }

  /** Send it, without the optional fields that the server turns out not to know. */
  async #ask(body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
    for (;;) {
      const sent = Object.entries(body).filter(([name]) => !this.#refused.has(name));
      try {
        return await this.#request(`${this.#base}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(Object.fromEntries(sent)),
          signal,
        });
      } catch (error) {
        if (!(error instanceof ModelError) || error.kind !== 'rejected') throw error;
        const unknown = OPTIONAL.find(
          (name) => sent.some(([key]) => key === name) && error.message.includes(name),
        );
        if (!unknown) throw error;
        this.#refused.add(unknown);
      }
    }
  }

  #body(model: string, request: ChatRequest): Record<string, unknown> {
    return {
      model,
      messages: request.messages,
      ...(request.tools && {
        tools: request.tools,
        tool_choice: 'required',
        parallel_tool_calls: false,
      }),
      ...(request.effort && { reasoning_effort: request.effort }),
      ...(request.thinkingBudget !== undefined && {
        reasoning_budget_tokens: request.thinkingBudget,
      }),
      // The server counts the thinking too, and would cut the reply off in the middle.
      ...(request.maxTokens !== undefined && {
        max_tokens: request.maxTokens + (request.thinkingBudget ?? 0),
      }),
      stream: true,
      stream_options: { include_usage: true },
    };
  }

  async #request(url: string, options: RequestInit): Promise<Response> {
    const init = { ...options, headers: { ...this.#headers, ...options.headers } };
    let response: Response;
    try {
      response = await this.#fetch(url, init);
    } catch (first) {
      // gufo closes idle connections after 5 seconds, so a reused one can be reset.
      if (!isReset(first)) throw toModelError(first);
      try {
        response = await this.#fetch(url, init);
      } catch (second) {
        throw toModelError(second);
      }
    }
    if (response.ok) return response;

    const text = (await response.text()).slice(0, 500);
    const retryAfter = Number(response.headers.get('retry-after'));
    const kind =
      response.status === 503 ? 'loading' : response.status === 429 ? 'busy' : 'rejected';
    throw new ModelError(
      kind,
      `Model server answered ${response.status}: ${text}`,
      retryAfter > 0 ? retryAfter * 1000 : null,
    );
  }
}

async function readReply(body: AsyncIterable<Uint8Array>, started: number): Promise<ChatReply> {
  const reply: ChatReply = {
    content: '',
    thinking: '',
    toolCalls: [],
    finishReason: null,
    usage: {
      promptTokens: 0,
      cachedTokens: 0,
      completionTokens: 0,
      thinkingTokens: 0,
      queueMs: null,
      promptMs: null,
      generateMs: null,
    },
    totalMs: 0,
    firstTokenMs: null,
  };
  const calls: ToolCall[] = [];
  let done = false;

  for await (const data of sseData(body)) {
    if (data === '[DONE]') {
      done = true;
      break;
    }
    const chunk = JSON.parse(data) as Chunk;
    if (chunk.error) {
      throw new ModelError('broken', `Model server error: ${chunk.error.message ?? 'unknown'}`);
    }
    const choice = chunk.choices?.[0];
    const delta = choice?.delta;
    const thinking = delta?.reasoning_content ?? delta?.reasoning;
    if (delta?.content || thinking || delta?.tool_calls) {
      reply.firstTokenMs ??= performance.now() - started;
    }
    reply.content += delta?.content ?? '';
    reply.thinking += thinking ?? '';
    for (const [i, part] of (delta?.tool_calls ?? []).entries()) {
      const call = (calls[part.index ?? i] ??= {
        id: '',
        type: 'function',
        function: { name: '', arguments: '' },
      });
      call.id += part.id ?? '';
      call.function.name += part.function?.name ?? '';
      call.function.arguments += part.function?.arguments ?? '';
    }
    reply.finishReason = choice?.finish_reason ?? reply.finishReason;
    if (chunk.timings) {
      reply.usage.promptMs = chunk.timings.prompt_ms ?? null;
      reply.usage.generateMs = chunk.timings.predicted_ms ?? null;
    }
    if (chunk.usage) {
      reply.usage.promptTokens = chunk.usage.prompt_tokens ?? 0;
      reply.usage.cachedTokens = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
      reply.usage.completionTokens = chunk.usage.completion_tokens ?? 0;
      reply.usage.thinkingTokens = chunk.usage.completion_tokens_details?.reasoning_tokens ?? 0;
      reply.usage.queueMs = chunk.usage.gufo?.queue_ms ?? null;
    }
  }
  // Some servers close the connection after the last piece without saying so.
  if (!done && !reply.finishReason)
    throw new ModelError('broken', 'The reply stopped before it was complete.');
  reply.toolCalls = calls.filter(Boolean);
  reply.totalMs = performance.now() - started;
  return reply;
}

function errorCode(error: unknown): string {
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  return cause instanceof Error && 'code' in cause ? String(cause.code) : '';
}

function isReset(error: unknown): boolean {
  return ['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE'].includes(errorCode(error));
}

function toModelError(error: unknown): unknown {
  if (error instanceof ModelError) return error;
  if (error instanceof Error && error.name === 'AbortError') return error; // cancelled by us
  if (error instanceof Error && error.name === 'TimeoutError') {
    return new ModelError('timeout', 'The model server did not answer in time.');
  }
  if (error instanceof SyntaxError) {
    return new ModelError('broken', `The model server sent invalid JSON: ${error.message}`);
  }
  const code = errorCode(error);
  return new ModelError(
    'unreachable',
    `Cannot reach the model server: ${code || (error instanceof Error ? error.message : String(error))}`,
  );
}
