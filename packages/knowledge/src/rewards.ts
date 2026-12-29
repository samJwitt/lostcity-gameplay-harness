import type { ClueTier, TrailReward } from '@harness/protocol';
import { get, type Content } from './content.ts';
import type { Host, Library, Running, Value } from './runescript.ts';

/** What a treasure trail brings, found out by running the script of its reward again and again. */

const TIERS: readonly ClueTier[] = ['easy', 'medium', 'hard'];
/** With so many, the average is right to a few percent, and what is rare counts as it should. */
const RUNS = 4000;
/** Notes stand for the item itself. */
const NOTE = /^cert_/;
/** How many kinds of things to name. */
const NAMED = 4;

/** Always the same numbers, so that the same content always gives the same pack. */
function* numbers(seed: number): Generator<number, never> {
  let n = seed;
  for (;;) {
    n = (n + 0x6d2b79f5) | 0;
    let t = Math.imul(n ^ (n >>> 15), n | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    yield ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  }
}

// eslint-disable-next-line require-yield
function* nothing(): Generator<never, Value[], number> {
  return [];
}

const round = (n: number) => Number(n.toPrecision(2));

/** By tier, or nothing where the content has no such script. */
export function readRewards(
  content: Content,
  library: Library,
): Partial<Record<ClueTier, TrailReward>> {
  const objs = content.configs('obj');
  const itemOf = (key: string) => objs.get(key.replace(NOTE, ''));
  const read = (tier: ClueTier): TrailReward | null => {
    const script = `proc,trail_clue_${tier}_reward`;
    if (!library.has(script)) return null;
    const luck = numbers(1);
    const sums: number[] = [];
    const worthOf = new Map<string, number>();
    let sum = 0;
    const commands: Record<string, (...args: Value[]) => Value> = {
      random: (most) => Math.floor(luck.next().value * Number(most)),
      inv_add: (_, item, count) => {
        const obj = itemOf(String(item));
        const worth = Number((obj && get(obj, 'cost')) ?? 1) * Number(count);
        const name = (obj && get(obj, 'name')) ?? String(item);
        worthOf.set(name, (worthOf.get(name) ?? 0) + worth);
        sum += worth;
        return null;
      },
    };
    const host: Host = {
      get: () => 0,
      set: () => {},
      command: (name, args) => commands[name]?.(...args),
      // Showing it and handing it out comes after all is drawn.
      own: (name): Running | undefined => (name === 'proc,trail_complete' ? nothing() : undefined),
    };
    for (let i = 0; i < RUNS; i++) {
      sum = 0;
      const run = library.run(script, [], host);
      for (let step = run.next(); !step.done; step = run.next(0));
      sums.push(sum);
    }
    sums.sort((a, b) => a - b);
    const all = [...worthOf].sort(([, a], [, b]) => b - a);
    return {
      worth: round(sums.reduce((a, b) => a + b) / RUNS),
      often: [0.1, 0.9].map((share) => round(sums[Math.floor(share * RUNS)]!)) as [number, number],
      mostly: all.slice(0, NAMED).map(([name]) => name),
    };
  };
  return Object.fromEntries(TIERS.map((tier) => [tier, read(tier)]).filter(([, r]) => r));
}
