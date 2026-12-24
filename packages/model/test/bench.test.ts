import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { operatorTools } from '@harness/protocol';
import {
  failedTargets,
  isAcceptable,
  percentile,
  runMode,
  summarise,
  type DecisionSet,
} from '../src/bench/run.ts';
import type { ChatReply, Message, ModelProvider } from '../src/index.ts';

const set = JSON.parse(
  readFileSync(new URL('../../../fixtures/decisions/operator.json', import.meta.url), 'utf8'),
) as DecisionSet;

const fast = { name: 'fast', request: { effort: 'none' as const } };

/** Always answers with the same call, and records what it was sent. */
function fakeModel(name = 'choose', args = '{"why":"x","option":1}') {
  const sent: Message[][] = [];
  const provider: ModelProvider = {
    ready: async () => 'fake',
    chat: async ({ messages }): Promise<ChatReply> => {
      sent.push(structuredClone(messages));
      return {
        content: '',
        thinking: '',
        toolCalls: [
          { id: `c${sent.length}`, type: 'function', function: { name, arguments: args } },
        ],
        finishReason: 'tool_calls',
        usage: {
          promptTokens: 100,
          cachedTokens: sent.length > 1 ? 90 : 0,
          completionTokens: 50,
          thinkingTokens: 0,
          queueMs: 0,
          promptMs: 10,
          generateMs: 1000,
        },
        totalMs: 1000,
        firstTokenMs: 100,
      };
    },
  };
  return { provider, sent };
}

describe('decision set', () => {
  it('has 20 decisions with unique IDs that accept existing tools', () => {
    expect(set.decisions).toHaveLength(20);
    expect(new Set(set.decisions.map((d) => d.id)).size).toBe(20);
    const names = new Set<string>(operatorTools.map((t) => t.name));
    for (const d of set.decisions) {
      expect(d.accept.length, d.id).toBeGreaterThan(0);
      for (const a of d.accept) expect(names, d.id).toContain(a.tool);
    }
  });
});

describe('runMode', () => {
  it('only appends to the conversation', async () => {
    const { provider, sent } = fakeModel();
    await runMode(provider, set, fast, 'r1');
    for (let i = 1; i < sent.length; i++) {
      expect(sent[i]!.slice(0, sent[i - 1]!.length)).toEqual(sent[i - 1]);
      expect(sent[i]!.at(-1)).toMatchObject({ role: 'tool', tool_call_id: `c${i}` });
    }
  });

  it('changes the system prompt every turn in clock mode', async () => {
    const { provider, sent } = fakeModel();
    await runMode(provider, set, { ...fast, clock: true }, 'r1');
    expect(new Set(sent.map((m) => m[0]!.content)).size).toBe(20);
  });

  it('scores validity and choice separately', async () => {
    const good = summarise(await runMode(fakeModel().provider, set, fast, 'r1'));
    expect(good).toMatchObject({
      validShare: 1,
      acceptableShare: 0.05,
      laterTurnsWithCacheHit: 19,
    });
    expect(failedTargets(good)).toEqual([]);
    const bad = summarise(await runMode(fakeModel('trade').provider, set, fast, 'r1'));
    expect(failedTargets(bad)).toEqual(['fewer than 95% of replies are valid tool calls']);
  });
});

describe('scoring', () => {
  it('uses nearest-rank percentiles', () => {
    const values = Array.from({ length: 20 }, (_, i) => 20 - i);
    expect([percentile(values, 50), percentile(values, 95), percentile([7], 95)]).toEqual([
      10, 19, 7,
    ]);
  });

  it('matches only the arguments that are given', () => {
    const accept = [{ tool: 'choose', args: { option: 1 } }];
    expect(isAcceptable(accept, 'choose', { why: 'x', option: 1 })).toBe(true);
    expect(isAcceptable(accept, 'choose', { why: 'x', option: 2 })).toBe(false);
  });
});
