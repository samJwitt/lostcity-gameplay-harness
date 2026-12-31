import { describe, expect, it } from 'vitest';
import {
  guideSchema,
  type Find,
  type Recipe,
  type Spell,
  type Spot,
  type Theft,
  type World,
} from '@harness/protocol';
import {
  Player,
  runSkill,
  secondsFor,
  span,
  traceGoal,
  waysToGet,
  xpForLevel,
} from '../src/index.ts';
import { fakeBridge, item, snapshot, thing } from './fake-bridge.ts';
import { resources } from '../src/facts.ts';

const start = snapshot();
const { me } = start;
/** A place so many steps east of where the character is. */
const east = (steps: number): Spot => ({ x: me.x + steps, z: me.z, level: 0 });
const wayTo = (from: Spot, to: Spot) => Math.abs(from.x - to.x) + Math.abs(from.z - to.z);

const shop = (name: string, steps: number, sells: Record<string, number>, count = 10) => ({
  ...{ ...east(steps), name, keepers: [], option: 'Trade', answers: [], general: false },
  ...{ pays: 0.4, delta: 0 },
  sells: Object.entries(sells).map(([name, price]) => ({ item: name, price, count, every: 100 })),
});
const recipe = (product: string, materials: string[], more: Partial<Recipe> = {}): Recipe => ({
  ...{ product, skill: 'cooking', level: 1, xp: 40, makes: 1, tools: [], leaves: [] },
  ...{ stations: null, chance: null, how: { use: [] } },
  materials: materials.map((name) => ({ item: name, count: 1 })),
  ...more,
});
const stall: Theft = {
  ...{ name: 'Baker stall', kind: 'stall', level: 5, xp: 16, option: 'Steal-from', kinds: [1] },
  ...{ gives: { Bread: 0.5 }, odds: null, hurts: 0, stun: 0, every: 4, guards: ['Guard'] },
  ...{ owner: null, needs: [], quest: null, carriesOff: false },
};
const find = (more: Partial<Find> & Pick<Find, 'item' | 'how' | 'spots'>): Find => ({
  ...{ takes: [], keeps: [], after: [], every: 20 },
  each: [{ interact: 'Wheat', option: 'Pick', at: null }],
  ...more,
});
const alchemy: Spell = {
  ...{ name: 'High level alchemy', level: 55, runes: { 'Nature rune': 1, 'Fire rune': 5 } },
  ...{ xp: 65, use: 'alchemy', turns: {}, pays: 0.6, ticks: 5 },
};
const guide = (id: string, name: string, requires: object, items: object[] = []) =>
  guideSchema.parse({
    ...{ id, name, minutes: 20, requires, items },
    steps: [
      {
        ...{ id: 'talk', when: { stage: 0 }, do: { talk: 'Pete', at: '3200,3200,0' } },
        needs: Object.fromEntries(items.map((i) => [(i as { item: string }).item, 1])),
      },
    ],
  });
const quest = (key: string, name: string, xp: Record<string, number> = {}) => ({
  ...{ key, name, complete: 2, items: {}, points: 1, xp, stages: [] },
});

const bank = { ...east(20), name: 'Some bank' };
const all = {
  shops: [
    shop('Food Store', 300, { 'Pot of flour': 10 }),
    shop('Baker', 900, { Bread: 12 }),
    shop('Runes', 200, { 'Fire rune': 4, 'Nature rune': 20 }, 20_000),
    shop('Armour', 250, { 'Steel platebody': 700 }, 2000),
  ],
  stations: [{ ...east(320), kind: 'range' }],
  marks: [{ ...east(910), item: 'Baker stall' }],
};
const placed = { bank: null, attackers: [], count: 1 };
const world = {
  ...{ resources, foods: {}, hits: {}, foes: {}, courses: [], bones: {} },
  recipes: [
    recipe('Bread', ['Bread dough'], { stations: ['range'] }),
    recipe('Bread dough', ['Pot of flour', 'Bucket of water']),
    recipe('Bucket of water', ['Bucket'], { skill: null, xp: 0 }),
    // Nothing is made out of itself, round in a circle.
    recipe('Pot of flour', ['Bread dough']),
    recipe('Cake', ['Pot of flour'], { level: 40 }),
  ],
  ...{ thefts: [stall], magic: [alchemy], spells: { 'Wind strike': { level: 1, runes: {} } } },
  finds: [
    find({ item: 'Grain', how: 'picked', spots: [{ ...east(100), count: 5 }] }),
    find({
      ...{ item: 'Pot of flour', how: 'milled', spots: [{ ...east(150), count: 1 }] },
      ...{ takes: ['Grain', 'Pot'], every: 0 },
      each: [{ use: 'Grain', on: 'Hopper', at: east(150) }],
      after: [{ use: 'Pot', on: 'Flour bin', at: east(150) }],
    }),
  ],
  shops: (from: Spot) =>
    all.shops.map((s) => ({ ...s, way: wayTo(from, s) })).toSorted((a, b) => a.way - b.way),
  stations: (from: Spot) => all.stations.map((s) => ({ ...placed, ...s, way: wayTo(from, s) })),
  marks: (from: Spot) => all.marks.map((s) => ({ ...placed, ...s, way: wayTo(from, s) })),
  ...{ workplaces: () => [], lairs: () => [], leftBy: () => null, near: () => null },
  nearest: (from: Spot, spots: Spot[]) =>
    spots.map((s) => ({ ...s, way: wayTo(from, s) })).toSorted((a, b) => a.way - b.way),
  nearestBank: () => bank,
  value: (name: string) => (({ 'Steel platebody': 2000 }) as Record<string, number>)[name] ?? 1,
  called: (name: string) =>
    ['Bread', 'Cake', 'Coins', 'Grain', 'Pot of flour'].find(
      (n) => n.toLowerCase() === name.toLowerCase(),
    ) ?? null,
  quests: [
    quest('first', 'First Things'),
    quest('second', 'Second Things'),
    quest('third', 'Third Things', { magic: 30_000 }),
  ],
  guides: [
    guide('first', 'First Things', {}, [{ item: 'Bread', count: 1, how: 'a baker' }]),
    guide('second', 'Second Things', { quests: ['first'], skills: { cooking: 10 } }),
    guide('third', 'Third Things', { quests: ['second', 'first'] }),
  ],
} as unknown as World;

const stat = (level: number) => ({ level, now: level, xp: xpForLevel(level) });
function setup(levels: Record<string, number> = {}, own: Record<string, number> = {}) {
  const stats = Object.fromEntries(Object.entries(levels).map(([k, n]) => [k, stat(n)]));
  const now = snapshot({
    stats: { ...start.stats, ...stats },
    quests: { started: [], done: [] },
    inventory: [],
  });
  const t = fakeBridge(now, () => ({}));
  const player = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  player.now = now;
  player.bank = own;
  return { t, player };
}
const open = (text: string) => text.split('\n').filter((line) => /^\d\. /.test(line));

describe('the ways to an item', () => {
  it('lead to those who leave it where they live, not to the nearest of their kind', () => {
    const { player } = setup();
    const lair = (steps: number, item: string) => ({
      ...{ ...placed, ...east(steps), way: steps, name: 'Giant', fights: 1, hitpoints: 35, hit: 1 },
      leaves: [{ item, count: 1, share: 0.01 }],
    });
    const lairs = () => [lair(20, 'Grain'), lair(300, 'Coal')];
    const leftBy = () => 'Giant level 1 (1 in 100, above ground only)';
    const there = { ...world, lairs, leftBy, called: () => 'Coal' } as unknown as World;
    const t = fakeBridge(player.now!, () => ({}));
    const other = new Player(t.bridge, new AbortController().signal, undefined, () => there);
    Object.assign(other, { now: player.now, bank: {} });
    const text = traceGoal(other, 'Coal');
    expect(text).toContain(`fight Giant (level 1) at ${me.x + 300},${me.z}`);
    expect(text).toContain('about 100 kills');
    expect(text).not.toContain(`at ${me.x + 20},`);
  });

  it('are traced back to what there is, and put side by side', () => {
    const { player } = setup({ cooking: 1, thieving: 1 }, { Bucket: 3, Pot: 2, Coins: 100 });
    const text = traceGoal(player, 'Bread');
    const [make, buy, ...others] = open(text);
    // Picking, milling and baking are one way, and buying the flour is another part of it.
    expect(make).toMatch(/^1\. MAKE, about \d+ min.*make 1 Bread at the range/);
    expect(make).toContain('Bucket and Pot out of the bank');
    expect(text).toMatch(/gather 1 Grain \(grows there\) at .*make 1 Pot of flour at the mill/);
    expect(text).toMatch(/shop Food Store: buy 1 Pot of flour \(10 coins\)/);
    expect(buy).toMatch(/^2\. BUY, .*12 coins: shop Baker: buy 1 Bread/);
    expect(others).toEqual([]);
    expect(text).toMatch(/NOT YET, needs thieving 5 \(now 1, about .* of training\): STEAL/);
    expect(text).toContain('Which way is best is your choice');
  });

  it('count the way on to where it is needed', () => {
    const { player } = setup({ cooking: 1, thieving: 5 }, { Bucket: 3, Coins: 100 });
    const near = traceGoal(player, 'Bread', { ...east(905), name: 'the beggar' });
    expect(near).toContain('WAYS to get 1 Bread and bring it to the beggar');
    // Whoever has to go there anyway may as well buy it there.
    expect(open(near)[0]).toMatch(/BUY/);
    expect(near).toMatch(/STEAL, .*thieve Baker stall for 1 Bread \(about 2 thefts\)/);
  });

  it('say how many coins are short, and count what it takes to earn them', () => {
    const rich = setup({}, { Coins: 500 }).player;
    const poor = setup({}, {}).player;
    expect(traceGoal(rich, '20 bread')).toMatch(/BUY, [^:]*240 coins: shop Baker: buy 20 Bread/);
    expect(traceGoal(rich, '20 bread')).toMatch(/Baker has 10 Bread at a time/);
    expect(traceGoal(poor, '20 bread')).toMatch(/240 coins, SHORT OF 240 coins/);
  });

  it('come to an end where things are made of each other, or cannot be had', () => {
    const { player } = setup({ cooking: 1 });
    expect(traceGoal(player, 'Cake')).toMatch(/NOT YET, needs .*cooking 40 \(now 1/);
    expect(waysToGet(player, { 'Gold crown': 1 })).toEqual({});
    expect(traceGoal(player, 'dance')).toMatch(/^NOT UNDERSTOOD/);
  });
});

describe('the ways to a level', () => {
  it('trace what each method uses up, and what alchemy could be cast on', () => {
    const { player } = setup({ magic: 55 }, { Coins: 50_000, 'Nature rune': 30 });
    const text = traceGoal(player, 'train magic to 60');
    expect(text).toMatch(/^WAYS from magic 55 to 60, which takes 107106 xp/);
    expect(text).toMatch(/cast High level alchemy, 1648 times at 65 xp/);
    expect(text).toMatch(/1648 Nature rune \(30 there, BUY, .*shop Runes: buy 1620 Nature rune/);
    expect(text).toMatch(
      /things to cast it on \(Steel platebody, brings 1200 coins each: shop Armour/,
    );
    expect(text).toMatch(/fight with style magic, spell Wind strike/);
    // A quest is a way too, and so are those before it.
    expect(text).toMatch(
      /quest_step Third Things gives 30000 of it.*Needs first: the quest Second/,
    );
  });

  it('say so when it is there already', () => {
    expect(traceGoal(setup({ magic: 70 }).player, 'magic 60')).toBe('magic is 70 already.');
  });
});

describe('the way to a quest', () => {
  it('goes back over all that has to come before it, in an order that works', () => {
    const { player } = setup({ cooking: 4 }, { Coins: 100 });
    const text = traceGoal(player, 'complete Third Things');
    expect(open(text).map((line) => /quest_step (\w+)/.exec(line)?.[1])).toEqual([
      ...['First', 'Second', 'Third'],
    ]);
    expect(text).toMatch(/First Things: .*can be begun now\. Still to bring:\n {3}- 1 Bread: BUY/);
    expect(text).toMatch(/Second Things: .*NEEDS FIRST the quest First Things, cooking 10 \(now 4/);
  });
});

describe('what grows or lies about', () => {
  it('is gathered like anything else', async () => {
    const wheat = thing('l1', 'Wheat', ['Pick'], { steps: 1, ...east(1) });
    const near = { ...world, finds: [{ ...world.finds[0]!, spots: [{ ...east(1), count: 1 }] }] };
    let n = 0;
    const t = fakeBridge(snapshot({ scenery: [wheat], inventory: [] }), (a) =>
      a.do === 'interact' && a.option === 'Pick'
        ? { inventory: Array.from({ length: ++n }, (_, i) => item(`i${i}`, 'Grain')) }
        : {},
    );
    const player = new Player(t.bridge, new AbortController().signal, undefined, () => near);
    const until = { count: 3, level: null, minutes: null };
    const args = { resource: 'grain', area: null, when_full: 'stop', until };
    const end = await runSkill(player, 'gather', args);
    expect(end).toMatchObject({ status: 'done', reason: 'Got 3. 3 Grain in all.' });
  });

  it('is not begun without what it takes', async () => {
    const { t, player } = setup({}, { Pot: 1 });
    const args = { product: 'Pot of flour', amount: 1, level: null, area: null };
    const end = await runSkill(player, 'make', args);
    expect(end.status).toBe('blocked');
    expect(end.reason).toMatch(
      /takes Grain, which is not there\. WAYS to get Grain, .*gather 1 Grain/,
    );
    expect(t.actions).toEqual([]);
  });
});

it('gives times in words that fit them', () => {
  expect([40, 600, 9000].map(span)).toEqual(['40 s', '10 min', '2.5 h']);
  // The energy to run lasts only for a while.
  expect(secondsFor(100, 0)).toBe(30);
  expect(secondsFor(1000, 0)).toBe(516);
});
