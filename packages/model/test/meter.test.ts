import { describe, expect, it } from 'vitest';
import { Meter, ModelError, type ChatReply, type ModelProvider } from '../src/index.ts';

const reply = (totalMs: number, cachedTokens: number): ChatReply => ({
  ...{ content: '', thinking: '', toolCalls: [], finishReason: null, totalMs, firstTokenMs: null },
  usage: {
    ...{ promptTokens: 1000, cachedTokens, completionTokens: 50, thinkingTokens: 0 },
    ...{ queueMs: null, promptMs: null, generateMs: 1000 },
  },
});

describe('Meter', () => {
  it('measures answers and errors, but not what was called off', async () => {
    const replies: (ChatReply | Error)[] = [
      reply(1000, 900),
      reply(2000, 700),
      reply(9000, 0),
      new ModelError('busy', 'The model is busy.'),
      new Error('aborted'),
    ];
    const inner: ModelProvider = {
      ready: async () => 'fake',
      chat: async () => {
        const next = replies.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
    };
    const meter = new Meter(inner, () => 77);
    expect(meter.summary).toMatchObject({ requests: 0, delayMs: null, cacheRate: null });
    const turn = { messages: [], tools: [] };
    await meter.chat(turn);
    await meter.chat(turn);
    // A picture is not part of the conversation, so there is nothing to find in the cache.
    await meter.chat({ messages: [] });
    await expect(meter.chat(turn)).rejects.toThrow('busy');
    await expect(meter.chat(turn, { signal: AbortSignal.abort() })).rejects.toThrow('aborted');
    expect(meter.summary).toEqual({
      requests: 4,
      errors: 1,
      lastError: { at: 77, text: 'The model is busy.' },
      delayMs: 2000,
      slowMs: 9000,
      tokensPerSecond: 50,
      cacheRate: 0.8,
    });
  });
});
