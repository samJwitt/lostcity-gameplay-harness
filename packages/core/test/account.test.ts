import { describe, expect, it } from 'vitest';
import type { Shop, World } from '@harness/protocol';
import { parseGoal, xpForLevel } from '../src/index.ts';
import { accountOf } from '../src/operator/account.ts';
import { affordable, costOf, proceeds } from '../src/prices.ts';
import { feeds } from '../src/recipes.ts';
import type { PastRun } from '../src/store.ts';
import { item, snapshot } from './fake-bridge.ts';

const MINUTE = 60_000;
const run = (tool: string, args: object, report: Partial<PastRun['report']> = {}): PastRun => ({
  ...{ objectiveId: 1, tool, args: JSON.stringify(args), why: '' },
  report: { status: 'done', reason: 'Done.', ms: 5 * MINUTE, xp: {}, items: {}, ...report },
});
const strike = (report: Partial<PastRun['report']>) =>
  run('fight', { npc: 'Unicorn', style: 'magic', spell: 'Wind strike' }, report);
const shopping = run('shop', { shop: 'Store', buy: [], sell: [] }, { stock: { Coins: 3 } });

describe('what the rest of a goal takes', () => {
  const goal = parseGoal('get 13 magic');
  const xp = xpForLevel(13) - 700;
  const s = snapshot({
    stats: { magic: { level: 9, now: 9, xp } },
    inventory: [item('i0', 'Mind rune', [], 300)],
  });
  const before = [
    strike({ xp: { magic: 440 }, stock: { 'Air rune': -70, 'Mind rune': -70, Horn: 2 } }),
    strike({ xp: { magic: 260 }, stock: { 'Air rune': -30, 'Mind rune': -30 } }),
  ];

  it('is reckoned from what the last jobs have used up', () => {
    const { lines, needs } = accountOf(
      s,
      { 'Air rune': 134, 'Mind rune': 154 },
      goal,
      [],
      before,
      1,
    );
    expect(needs).toEqual({ 'Air rune': 100, 'Mind rune': 100 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^STILL TO GO for magic 13: 700 xp\. .*brought 700 in 10 min.*10 min/);
    expect(lines[0]).toContain('100 Air rune (134 in BAG and BANK, ENOUGH)');
    expect(lines[0]).toContain('100 Mind rune (454 in BAG and BANK, ENOUGH)');
    expect(lines[0]).toContain('nothing has to be got');
  });

  it('says what is too little, and when nothing has come of the last jobs', () => {
    const runs = [...before, shopping, shopping, shopping];
    const { lines } = accountOf(s, { 'Air rune': 40 }, goal, [], runs, 1);
    expect(lines[0]).toContain('100 Air rune (40 in BAG and BANK, 60 TOO FEW)');
    expect(lines[0]).not.toContain('nothing has to be got');
    expect(lines[1]).toMatch(/^The last 3 jobs, 15 min, have brought nothing/);
  });

  it('is the same for things to make, and unknown before the first job', () => {
    const amounts = [{ item: 'Bow', count: 100, made: true as const, now: 20 }];
    const none = { levels: [], amounts, complete: false };
    const made = run('make', { product: 'Bow' }, { stock: { Bow: 20, 'Oak logs': -20 } });
    expect(accountOf(s, {}, none, amounts, [made], 1).needs).toEqual({ 'Oak logs': 80 });
    expect(accountOf(s, {}, none, amounts, [], 1)).toEqual({ lines: [], needs: {} });
  });
});

describe('prices', () => {
  const shop = { pays: 0.4, delta: 0.03 } as Shop;
  it('fall with each one that is sold, down to nothing', () => {
    expect(proceeds(shop, 3, 454, 0)).toEqual({ coins: 3, first: 1, last: 0 });
    expect(proceeds(shop, 3, 0, 0).coins).toBe(0);
  });

  it('rise with each one that is bought', () => {
    const air = { item: 'Air rune', price: 4, count: 1000 };
    const betty = { delta: 0.01 };
    // The owner's server asked 2,334 coins for these.
    expect(costOf(betty, air, 4, 266)).toBeGreaterThan(2250);
    expect(costOf(betty, air, 4, 266)).toBeLessThan(2450);
    const n = affordable(betty, air, 4, 2334);
    expect(costOf(betty, air, 4, n)).toBeLessThanOrEqual(2334);
    expect(costOf(betty, air, 4, n + 1)).toBeGreaterThan(2334);
  });
});

describe('what feeds a skill', () => {
  const recipe = (skill: string | null, product: string, ...from: string[]) => ({
    ...{ skill, product, materials: from.map((name) => ({ item: name, count: 1 })) },
  });
  const world = {
    recipes: [
      recipe('smithing', 'Bronze bar', 'Copper ore', 'Tin ore'),
      recipe('smithing', 'Bronze dagger', 'Bronze bar'),
      recipe(null, 'Bowl of water', 'Bowl'),
      recipe('cooking', 'Stew', 'Bowl of water'),
    ],
  } as unknown as World;

  it('is anything that it is made of, however far back', () => {
    expect(feeds(world, 'Copper ore', ['smithing'])).toBe(true);
    expect(feeds(world, 'Bowl', ['cooking'])).toBe(true);
    expect(feeds(world, 'Copper ore', ['cooking'])).toBe(false);
    expect(feeds(world, 'Stew', ['cooking'])).toBe(false);
  });
});
