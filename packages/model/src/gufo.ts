import {
  ModelError,
  type ChatOptions,
  type ChatReply,
  type ChatRequest,
  type ModelProvider,
  type ToolCall,
} from './provider.ts';
import { sseData } from './sse.ts';

/** The parts of a gufo stream chunk that the harness reads. */
interface Chunk {
  error?: { message?: string };
  choices?: {
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: {
        index: number;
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

export interface GufoOptions {
  /** OpenAI-style base address, ending in /v1. */
  baseUrl: string;
  /** Leave out to use the first model the server lists. */
  model?: string;
  fetch?: typeof fetch;
}

/** gufo's OpenAI-compatible Chat Completions API, including its own extra fields. */
export class GufoProvider implements ModelProvider {
  readonly #base: string;
  #model: string | undefined;
  readonly #fetch: typeof fetch;

  constructor(options: GufoOptions) {
    this.#base = options.baseUrl.replace(/\/+$/, '');
    this.#model = options.model;
    this.#fetch = options.fetch ?? fetch;
  }

  async ready(): Promise<string> {
    const signal = AbortSignal.timeout(10_000);
    await this.#request(new URL('/ready', this.#base).href, { signal });
    const response = await this.#request(`${this.#base}/models`, { signal });
    const models = (await response.json()) as { data?: { id: string }[] };
    this.#model ??= models.data?.[0]?.id;
    if (!this.#model) throw new ModelError('broken', 'The model server lists no models.');
    return this.#model;
  }

  async chat(request: ChatRequest, options: ChatOptions = {}): Promise<ChatReply> {
    const signals = [options.signal, options.timeoutMs && AbortSignal.timeout(options.timeoutMs)];
    const model = this.#model ?? (await this.ready()); // gufo 0.33 refuses requests without one
    const started = performance.now();
    const response = await this.#request(`${this.#base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(this.#body(model, request)),
      signal: AbortSignal.any(signals.filter((s) => s instanceof AbortSignal)),
    });
    if (!response.body) throw new ModelError('broken', 'The model server sent no reply.');
    try {
      return await readReply(response.body, started);
    } catch (error) {
      throw toModelError(error);
    }
  }

  #body(model: string, request: ChatRequest): object {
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

  async #request(url: string, init: RequestInit): Promise<Response> {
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
    if (delta?.content || delta?.reasoning_content || delta?.tool_calls) {
      reply.firstTokenMs ??= performance.now() - started;
    }
    reply.content += delta?.content ?? '';
    reply.thinking += delta?.reasoning_content ?? '';
    for (const part of delta?.tool_calls ?? []) {
      const call = (calls[part.index] ??= {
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
  if (!done) throw new ModelError('broken', 'The reply stopped before it was complete.');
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
