import { describe, expect, it } from 'vitest';
import { arrange, shift } from '../src/skills/tidy.ts';

/** What is in the slots after the drags. */
function after(slots: (number | null)[]) {
  const now = [...slots];
  const drags = arrange(slots);
  for (const [from, to] of drags) {
    // Onto an empty slot, the game would swap.
    expect([now[from], now[to]]).not.toContain(null);
    shift(now, from, to);
  }
  return { now, drags };
}

describe('the drags that put a bank in order', () => {
  it('are none if it is, also with gaps and with several of a rank', () => {
    expect(arrange([])).toEqual([]);
    expect(arrange([1, 1, null, 2, 5, 5, null, 9])).toEqual([]);
  });

  it('is one for whatever is new, wherever it belongs', () => {
    expect(arrange([10, 20, 30, 40, 5])).toEqual([[4, 0]]);
    expect(arrange([10, 20, 30, 40, 25])).toEqual([[4, 2]]);
    expect(arrange([10, 90, 20, 30, 40])).toEqual([[1, 4]]);
  });

  it('are as few as can be in any mess', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 300; round++) {
      const slots = Array.from({ length: random(40) }, () => (random(6) ? random(30) : null));
      const { now, drags } = after(slots);
      const ranks = now.filter((n) => n !== null);
      expect(ranks).toEqual(slots.filter((n) => n !== null).toSorted((a, b) => a - b));
      expect(drags.length).toBeLessThan(Math.max(1, ranks.length));
    }
  });
});
