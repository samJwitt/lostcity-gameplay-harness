import type { ModelSummary } from '@harness/protocol';
import {
  ModelError,
  type ChatOptions,
  type ChatReply,
  type ChatRequest,
  type ModelProvider,
} from './provider.ts';

/** Enough to judge the last hours by. */
const KEPT = 300;

interface Request {
  /** One turn of the conversation, rather than a question of its own. */
  isTurn: boolean;
  totalMs: number;
  /** Time that went into writing, or all of it if the server does not say. */
  writeMs: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
}

const sum = (all: Request[], of: (r: Request) => number) => all.reduce((n, r) => n + of(r), 0);

/** The value that this share of them stays below. */
function quantile(all: number[], share: number): number | null {
  const sorted = [...all].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? null;
}

/** Passes everything on to a model, and measures how fast and how reliably it answers. */
export class Meter implements ModelProvider {
  readonly #model: ModelProvider;
  readonly #now: () => number;
  readonly #last: Request[] = [];
  #requests = 0;
  #errors = 0;
  #lastError: ModelSummary['lastError'] = null;

  constructor(model: ModelProvider, now: () => number = Date.now) {
    this.#model = model;
    this.#now = now;
  }

  ready(): Promise<string> {
    return this.#model.ready();
  }

  async chat(request: ChatRequest, options?: ChatOptions): Promise<ChatReply> {
    this.#requests++;
    try {
      const reply = await this.#model.chat(request, options);
      const { promptTokens, cachedTokens, completionTokens, generateMs } = reply.usage;
      this.#last.push({
        isTurn: request.tools !== undefined,
        totalMs: reply.totalMs,
        writeMs: generateMs ?? reply.totalMs,
        ...{ promptTokens, cachedTokens, completionTokens },
      });
      if (this.#last.length > KEPT) this.#last.shift();
      return reply;
    } catch (error) {
      // What was called off is no fault of the model.
      if (options?.signal?.aborted) this.#requests--;
      else {
        this.#errors++;
        const text = error instanceof ModelError ? error.message : String(error);
        this.#lastError = { at: this.#now(), text };
      }
      throw error;
    }
  }

  get summary(): ModelSummary {
    const all = this.#last;
    const turns = all.filter((r) => r.isTurn);
    const delays = all.map((r) => r.totalMs);
    const writeMs = sum(all, (r) => r.writeMs);
    const read = sum(turns, (r) => r.promptTokens);
    return {
      requests: this.#requests,
      errors: this.#errors,
      lastError: this.#lastError,
      delayMs: quantile(delays, 0.5),
      slowMs: quantile(delays, 0.95),
      tokensPerSecond: writeMs > 0 ? (sum(all, (r) => r.completionTokens) * 1000) / writeMs : null,
      cacheRate: read > 0 ? sum(turns, (r) => r.cachedTokens) / read : null,
    };
  }
}
