import { describe, expect, it } from 'vitest';
import {
  guideSchema,
  type Lair,
  type Recipe,
  type Spell,
  type Spot,
  type World,
} from '@harness/protocol';
import { Player, runSkill, traceGoal, waysToGet, xpForLevel } from '../src/index.ts';
import { describeEarning } from '../src/earning.ts';
import { Surplus } from '../src/surplus.ts';
import { holdings, trainedWith } from '../src/uses.ts';
import { fakeBridge, snapshot } from './fake-bridge.ts';

const start = snapshot();
const { me } = start;
const east = (steps: number): Spot => ({ x: me.x + steps, z: me.z, level: 0 });
const wayTo = (from: Spot, to: Spot) => Math.abs(from.x - to.x) + Math.abs(from.z - to.z);

const shop = (name: string, steps: number, sells: Record<string, number>, general = false) => ({
  ...{ ...east(steps), name, keepers: [], option: 'Trade', answers: [], general },
  ...{ pays: general ? 0.4 : 0.6, delta: 0.03 },
  sells: Object.entries(sells).map(([item, price]) => ({ item, price, count: 5000, every: 1 })),
});
const recipe = (product: string, skill: string, level: number, materials: string[]): Recipe => ({
  ...{ product, skill, level, xp: 40, makes: 1, tools: [], leaves: [], stations: null },
  ...{ chance: null, how: { use: [] } },
  materials: materials.map((item) => ({ item, count: 1 })),
});
const alchemy = (name: string, level: number, pays: number): Spell => ({
  ...{ name, level, runes: { 'Nature rune': 1 }, xp: 65, use: 'alchemy', turns: {} },
  ...{ pays, ticks: 5 },
});

const values: Record<string, number> = {
  ...{ Herb: 1, 'Guam leaf': 30, 'Oak logs': 5, 'Yew logs': 160, 'Yew longbow': 640 },
  ...{ 'Bronze med helm': 24, 'Old crown': 90, 'Fur hat': 50, 'Nature rune': 20 },
};
const lair: Lair = {
  ...{ ...east(60), name: 'Bandit', fights: 5, hitpoints: 10, hit: 1, count: 5, way: 60 },
  ...{ bank: null, attackers: [] },
  leaves: [
    { item: 'Coins', count: 120, share: 1 },
    { item: 'Herb', count: 1, share: 1 },
  ],
};
const world = {
  ...{ hits: {}, foes: {}, courses: [], spells: {}, thefts: [], finds: [] },
  ...{ foods: { Trout: 7 }, bones: { Bones: 4.5 }, wearables: { 'Bronze med helm': {} } },
  magic: [alchemy('Low level alchemy', 21, 0.4), alchemy('High level alchemy', 55, 0.6)],
  recipes: [
    {
      ...recipe('Guam leaf', 'herblore', 3, ['Herb']),
      ...{ share: 0.5, how: { use: [], own: 'Identify' } },
    },
    recipe('Attack potion', 'herblore', 3, ['Guam leaf']),
    recipe('Yew longbow', 'fletching', 70, ['Yew logs']),
    // With a string it has the same name as without.
    recipe('Yew longbow', 'fletching', 70, ['Yew longbow', 'Bow string']),
    { ...recipe('Soft clay', 'crafting', 1, ['Clay']), xp: 0 },
    recipe('Pot', 'crafting', 1, ['Soft clay']),
  ],
  resources: [
    {
      ...{ item: 'Yew logs', skill: 'woodcutting', level: 60, xp: 175, option: 'Chop down' },
      ...{ needs: [], kinds: [1] },
    },
  ],
  shops: (from: Spot) =>
    [
      shop('General Store', 50, {}, true),
      shop('Runes', 80, { 'Nature rune': 20 }),
      shop('Crowns', 90, { 'Gold crown': 9000 }),
    ]
      .map((s) => ({ ...s, way: wayTo(from, s) }))
      .toSorted((a, b) => a.way - b.way),
  workplaces: (from: Spot) => [
    {
      ...{ ...east(100), item: 'Yew logs', count: 3, bank: null, attackers: [] },
      way: wayTo(from, east(100)),
    },
  ],
  lairs: () => [lair],
  ...{ stations: () => [], marks: () => [], near: () => null, route: () => null },
  missing: () => null,
  leftBy: (item: string) => (item === 'Herb' ? 'Bandit level 5 (always)' : null),
  nearest: (from: Spot, spots: Spot[]) => spots.map((s) => ({ ...s, way: wayTo(from, s) })),
  nearestBank: () => ({ ...east(20), name: 'Some bank' }),
  value: (name: string) => values[name] ?? 0,
  called: (name: string) => (/^coins$/i.test(name) ? 'Coins' : null),
  shelved: (item: string) => (item === 'Nature rune' ? { shelf: 'runes', place: 1 } : null),
  quests: [
    { key: 'crown', name: 'The Crown', complete: 2, items: {}, points: 1, xp: {}, stages: [] },
    {
      ...{ key: 'pay', name: 'Good Pay', complete: 2, items: { Coins: 900 }, points: 1 },
      ...{ xp: {}, stages: [] },
    },
  ],
  guides: [
    guideSchema.parse({
      ...{ id: 'crown', name: 'The Crown', minutes: 20, requires: { quest_points: 50 } },
      steps: [
        {
          ...{ id: 'give', when: { stage: 0 }, needs: { 'Old crown': 1 } },
          do: { talk: 'Pete', at: '3200,3200,0' },
        },
      ],
    }),
    guideSchema.parse({
      ...{ id: 'pay', name: 'Good Pay', minutes: 20, requires: {} },
      steps: [{ id: 'talk', when: { stage: 0 }, do: { talk: 'Pete', at: '3200,3200,0' } }],
    }),
  ],
} as unknown as World;

const stat = (level: number) => ({ level, now: level, xp: xpForLevel(level) });
function setup(levels: Record<string, number>, bank: Record<string, number>): Player {
  const stats = Object.fromEntries(Object.entries(levels).map(([k, n]) => [k, stat(n)]));
  const now = snapshot({
    stats: { ...start.stats, ...stats },
    quests: { started: [], done: [] },
    inventory: [],
  });
  const { bridge } = fakeBridge(now, () => ({}));
  const player = new Player(bridge, new AbortController().signal, undefined, () => world);
  player.now = now;
  player.bank = bank;
  return player;
}
const stock = {
  ...{ Herb: 500, Clay: 40, Bones: 90, 'Nature rune': 60, Trout: 30, Coins: 100 },
  ...{ 'Old crown': 1, 'Bronze med helm': 4, 'Fur hat': 3 },
};
const bowyer = { fletching: 70, woodcutting: 60 };

describe('what is in the bank', () => {
  it('is spare only if no skill, quest or fight has a use for it', () => {
    const { spare, training } = holdings(setup({}, stock));
    // One helmet may still be worn.
    expect(spare).toEqual([
      { item: 'Fur hat', n: 3 },
      { item: 'Bronze med helm', n: 3 },
    ]);
    expect(training.map(({ item }) => item)).toEqual(['Herb', 'Nature rune', 'Bones', 'Clay']);
  });

  it('trains skills by what is made of it, over steps without experience too', () => {
    expect(trainedWith(world, 'Herb')).toEqual(['herblore']);
    expect(trainedWith(world, 'Clay')).toEqual(['crafting']);
    expect(trainedWith(world, 'Yew longbow')).toEqual([]);
  });

  it('is not spare as far as the objective still takes it', () => {
    const player = setup({}, stock);
    player.needs = { 'Fur hat': 2 };
    expect(holdings(player).spare).toContainEqual({ item: 'Fur hat', n: 1 });
  });
});

describe('the ways to earn coins', () => {
  it('put alchemy on what can be made beside the shops, and never sell what a skill needs', () => {
    const lines = describeEarning(setup({ ...bowyer, magic: 55 }, stock));
    const text = lines.join('\n');
    expect(text).toMatch(
      /\d\. about \d+ coins an hour: cast High level alchemy on Yew longbow, 384 coins each/,
    );
    expect(text).toMatch(/make \d+ Yew longbow, then shop General Store: sell \d+ Yew longbow/);
    expect(text).toMatch(/fight Bandit \(level 5\) .* for Coins, sold to a shop/);
    expect(text).toContain('Quests: Good Pay pays 900 once');
    expect(text).toMatch(/- SPARE, .*: Fur hat×3, Bronze med helm×3\. /);
    expect(text).toMatch(/- NOT SPARE, .*Herb×500 \(herblore\)/);
    expect(text).not.toMatch(/sell \d+ Herb/);
  });

  it('say what a better one still takes, and have others until then', () => {
    const lines = describeEarning(setup({ ...bowyer, magic: 1 }, stock));
    expect(lines.find((l) => l.includes('High level alchemy'))).toMatch(
      /^- NOT YET, needs magic 55 \(now 1, about .* of training\)/,
    );
    expect(lines[1]).toMatch(/^1\. about \d+ coins an hour: /);
  });

  it('say what alchemy would make of the spare things, before they are sold for less', () => {
    const lines = describeEarning(setup({ ...bowyer, magic: 21 }, stock));
    const spare = lines.find((l) => l.startsWith('- SPARE'));
    // A helmet is not worth a nature rune.
    expect(spare).toContain(
      'about 60 by 3 casts of Low level alchemy (takes 3 Nature rune, now 60)',
    );
    expect(spare).toContain('about 90 by 3 casts of High level alchemy, from magic 55 (takes');
  });

  it('answer a goal of so many coins, with the time for them', () => {
    const player = setup({ ...bowyer, magic: 55 }, stock);
    expect(traceGoal(player, '20000 coins')).toMatch(/^EARN, .*\n1\. .* for 20000: /);
    expect(waysToGet(player, { Coins: 20_000 })['Coins']).not.toContain('Herb');
  });

  it('do not take the bank for empty before it was seen', () => {
    const player = setup(bowyer, {});
    player.bank = null;
    expect(describeEarning(player).join('\n')).toContain('not known before a look into the bank');
  });
});

describe('what a shop still has of what was sold to it', () => {
  const goods = { item: 'Raw swordfish', price: 200, count: 0, every: 2900 };
  const fishmonger = { name: 'Fishmonger', sells: [goods] };
  const HOUR = 3_600_000;

  it('is gone as fast as the shop gets rid of it', () => {
    let now = 0;
    const surplus = new Surplus(null, () => now);
    const things = ['Raw swordfish', 'Pot'].map((name) => ({ name, count: 35 }));
    surplus.look(fishmonger, things);
    now = HOUR;
    // One in 29 minutes of what it trades in, and one in a minute of anything else.
    expect(surplus.of(fishmonger, 'Raw swordfish')).toBe(33);
    expect(surplus.of(fishmonger, 'Pot')).toBe(0);
    expect(new Surplus(surplus.save(), () => 17 * HOUR).of(fishmonger, 'Raw swordfish')).toBe(0);
    // Another look counts for more than what was reckoned.
    surplus.look(fishmonger, []);
    expect(surplus.of(fishmonger, 'Raw swordfish')).toBe(0);
  });

  const line = (player: Player, amount: number | null = null) => {
    const found = describeEarning(player, amount).find((l) => l.includes('sell'))!;
    const [, rate, first] = /about (\d+) coins an hour.* pays (\d+) for the first/.exec(found)!;
    return { text: found, rate: Number(rate), first: Number(first) };
  };

  it('lowers what selling more to it brings', () => {
    const player = setup(bowyer, stock);
    const before = line(player);
    const store = world.shops(me, {} as never).find((s) => s.general)!;
    player.surplus.look(store, [{ name: 'Yew longbow', count: 9 }]);
    const after = line(player);
    expect(after.first).toBeLessThan(before.first);
    expect(after.rate).toBeLessThan(before.rate);
  });

  it('counts for many coins, for which one load is not enough', () => {
    const player = setup(bowyer, stock);
    const few = line(player, 500);
    const many = line(player, 50_000);
    expect(few.text).not.toContain('The next load');
    expect(many.text).toMatch(/for the last\. The next load pays \d+ to \d+ each at General Store/);
    expect(many.rate).toBeLessThan(few.rate);
  });
});

describe('a shop', () => {
  it('names what is spare and what pays when coins are short, not the stock for a skill', async () => {
    const buy = [{ item: 'Gold crown', amount: 1 }];
    const player = setup(bowyer, stock);
    const { status, reason } = await runSkill(player, 'shop', { shop: 'Crowns', buy, sell: [] });
    expect(status).toBe('blocked');
    expect(reason).toMatch(/Spare are Fur hat×3 for about \d+, Bronze med helm×3/);
    expect(reason).toMatch(/Ways to earn them: \(1\) /);
    expect(reason).not.toContain('Herb');
  });

  it('is told once that a skill can be trained on what is to be sold', async () => {
    const player = setup(bowyer, { Herb: 500 });
    const args = { shop: 'General Store', buy: [], sell: [{ item: 'Herb', amount: 500 }] };
    const { status, reason } = await runSkill(player, 'shop', args);
    expect(status).toBe('blocked');
    expect(reason).toMatch(
      /^NOT STARTED YET: .*herblore can be trained on Herb, and to get 500 again takes about .* h \(fight Bandit/,
    );
    const again = await runSkill(player, 'shop', args);
    expect(again.reason).not.toContain('can be trained on');
  });
});
