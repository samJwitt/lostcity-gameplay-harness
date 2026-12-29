import { parseOperatorCall, operatorToolSchemas, type FunctionTool } from '@harness/protocol';
import {
  ModelError,
  type ChatRequest,
  type Message,
  type ModelProvider,
  type ChatReply,
} from '../provider.ts';

export interface Accept {
  tool: string;
  args?: Record<string, unknown>;
  /** What none of these lists may have in it: names, or parts of what is listed. */
  without?: Record<string, unknown[]>;
}

export interface Decision {
  id: string;
  state: string[];
  /** What would be sensible. */
  accept: Accept[];
}

export interface DecisionSet {
  system: string[];
  decisions: Decision[];
}

export interface Mode {
  name: string;
  request: Pick<ChatRequest, 'effort' | 'thinkingBudget' | 'maxTokens'>;
  /** Put a changing clock in the system prompt, to measure what cache misses cost. */
  clock?: boolean;
}

export interface Turn {
  id: string;
  ms: number;
  firstTokenMs: number | null;
  promptTokens: number;
  cachedTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  queueMs: number | null;
  promptMs: number | null;
  generateMs: number | null;
  /** The call as text, or what was wrong with the reply. */
  outcome: string;
  valid: boolean;
  acceptable: boolean;
}

const TIMEOUT_MS = 10 * 60_000;

/** Check that a reply is exactly one complete call that fits its schema. */
export function checkReply(reply: ChatReply) {
  if (reply.finishReason !== 'tool_calls') {
    return { ok: false as const, reason: `finish reason ${reply.finishReason}` };
  }
  const [call, ...rest] = reply.toolCalls;
  if (!call || rest.length > 0) {
    return { ok: false as const, reason: `${reply.toolCalls.length} tool calls` };
  }
  return parseOperatorCall(call.function.name, call.function.arguments);
}

export function isAcceptable(accept: Accept[], name: string, args: Record<string, unknown>) {
  const isFree = ([key, names]: [string, unknown[]]) => !names.some((n) => fits([n], args[key]));
  return accept.some(
    (a) =>
      a.tool === name && fits(a.args ?? {}, args) && Object.entries(a.without ?? {}).every(isFree),
  );
}

const plain = (text: string) => text.toLowerCase().replace(/_/g, ' ');

/** Whether all that is wanted is there. More may be there, and names are written in several ways. */
function fits(wanted: unknown, got: unknown): boolean {
  if (typeof wanted === 'string') return typeof got === 'string' && plain(got) === plain(wanted);
  if (Array.isArray(wanted)) {
    return Array.isArray(got) && wanted.every((w) => got.some((g) => fits(w, g)));
  }
  if (typeof wanted === 'object' && wanted !== null) {
    const has = (typeof got === 'object' && got !== null ? got : {}) as Record<string, unknown>;
    return Object.entries(wanted).every(([key, value]) => fits(value, has[key]));
  }
  return wanted === got;
}

/** One decision, and how long it took. A model that does not answer has failed at it. */
async function ask(
  provider: ModelProvider,
  request: ChatRequest,
  { id, accept }: Decision,
): Promise<{ turn: Turn; reply: ChatReply | null }> {
  const started = performance.now();
  try {
    const reply = await provider.chat(request, { timeoutMs: TIMEOUT_MS });
    const checked = checkReply(reply);
    const { usage } = reply;
    const turn = {
      id,
      ms: reply.totalMs,
      firstTokenMs: reply.firstTokenMs,
      promptTokens: usage.promptTokens,
      cachedTokens: usage.cachedTokens,
      outputTokens: usage.completionTokens,
      thinkingTokens: usage.thinkingTokens,
      queueMs: usage.queueMs,
      promptMs: usage.promptMs,
      generateMs: usage.generateMs,
      outcome: checked.ok ? `${checked.name} ${JSON.stringify(checked.args)}` : checked.reason,
      valid: checked.ok,
      acceptable: checked.ok && isAcceptable(accept, checked.name, checked.args),
    };
    return { turn, reply };
  } catch (error) {
    // A refused request or an unreachable server says nothing about the model.
    if (!(error instanceof ModelError)) throw error;
    if (error.kind === 'rejected' || error.kind === 'unreachable') throw error;
    const nothing = { promptTokens: 0, cachedTokens: 0, outputTokens: 0, thinkingTokens: 0 };
    const turn = {
      ...{ id, ms: performance.now() - started, firstTokenMs: null, ...nothing },
      ...{ queueMs: null, promptMs: null, generateMs: null },
      ...{ outcome: `${error.kind}: ${error.message}`, valid: false, acceptable: false },
    };
    return { turn, reply: null };
  }
}

/** Ask each decision by itself, as the first of a conversation, with thinking off. */
export async function askEach(
  provider: ModelProvider,
  { system, tools }: { system: string; tools: FunctionTool[] },
  decisions: Decision[],
  onTurn: (turn: Turn, index: number) => void = () => {},
): Promise<Turn[]> {
  const turns: Turn[] = [];
  for (const [index, decision] of decisions.entries()) {
    const messages: Message[] = [
      { role: 'system', content: system },
      { role: 'user', content: decision.state.join('\n') },
    ];
    const request = { messages, tools, effort: 'none' as const, maxTokens: 1000 };
    const { turn } = await ask(provider, request, decision);
    turns.push(turn);
    onTurn(turn, index);
  }
  return turns;
}

/**
 * Play the decisions as one append-only conversation, as the operator will.
 * The run ID keeps turns from reusing an earlier run's conversation. The tool list comes
 * before it in the prompt, so the first turn may still find the tools in the cache.
 */
export async function runMode(
  provider: ModelProvider,
  set: DecisionSet,
  mode: Mode,
  runId: string,
  onTurn: (turn: Turn, index: number) => void = () => {},
): Promise<Turn[]> {
  const tools = operatorToolSchemas();
  const system = (turn: number) =>
    [
      `Run ${runId}.${mode.clock ? ` The time is ${new Date().toISOString()}, turn ${turn}.` : ''}`,
      ...set.system,
    ].join('\n');
  const messages: Message[] = [{ role: 'system', content: system(0) }];
  const turns: Turn[] = [];
  let pendingCallId: string | null = null;

  for (const [index, decision] of set.decisions.entries()) {
    const state = decision.state.join('\n');
    messages.push(
      pendingCallId
        ? { role: 'tool', tool_call_id: pendingCallId, content: state }
        : { role: 'user', content: state },
    );
    pendingCallId = null;
    if (mode.clock) messages[0] = { role: 'system', content: system(index) };

    const request = { messages, tools, ...mode.request };
    const { turn, reply } = await ask(provider, request, decision);
    const call = reply?.toolCalls[0];
    if (turn.valid && call) {
      messages.push({ role: 'assistant', content: null, tool_calls: [call] });
      pendingCallId = call.id;
    } else {
      const said = reply ? reply.content || '(no valid call)' : '(no reply)';
      messages.push({ role: 'assistant', content: said });
    }
    turns.push(turn);
    onTurn(turn, index);
  }
  return turns;
}

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? NaN;
}

export function summarise(turns: Turn[]) {
  const times = turns.map((t) => t.ms);
  const later = turns.slice(1);
  const sum = (pick: (t: Turn) => number) => turns.reduce((total, t) => total + pick(t), 0);
  return {
    turns: turns.length,
    medianMs: percentile(times, 50),
    p95Ms: percentile(times, 95),
    maxMs: Math.max(...times),
    validShare: turns.filter((t) => t.valid).length / turns.length,
    acceptableShare: turns.filter((t) => t.acceptable).length / turns.length,
    laterTurnsWithCacheHit: later.filter((t) => t.cachedTokens > 0).length,
    laterTurns: later.length,
    laterCachedShare:
      later.reduce((n, t) => n + t.cachedTokens, 0) /
      Math.max(
        1,
        later.reduce((n, t) => n + t.promptTokens, 0),
      ),
    meanOutputTokens: sum((t) => t.outputTokens) / turns.length,
    meanThinkingTokens: sum((t) => t.thinkingTokens) / turns.length,
    generatedPerSecond: sum((t) => t.outputTokens) / (sum((t) => t.generateMs ?? 0) / 1000),
  };
}

export type Summary = ReturnType<typeof summarise>;

/** Milestone M0's conditions for the operator setting. Returns the ones that fail. */
export function failedTargets(s: Summary): string[] {
  return [
    s.medianMs >= 5000 && 'median delay is 5 seconds or more',
    s.validShare < 0.95 && 'fewer than 95% of replies are valid tool calls',
    s.laterTurnsWithCacheHit < s.laterTurns && 'a later turn had no cache hit',
  ].filter((f) => typeof f === 'string');
}
