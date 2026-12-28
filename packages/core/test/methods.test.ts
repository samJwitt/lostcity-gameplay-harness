import { describe, expect, it } from 'vitest';
import type { Course, ItemSlot, Snapshot, Spell, Spot, Theft, World } from '@harness/protocol';
import {
  describeMethods,
  findCourse,
  findSpell,
  findTheft,
  guessFor,
  methodKey,
  methodsFor,
  NO_RATES,
  Player,
  rateOf,
  runSkill,
  xpForLevel,
} from '../src/index.ts';
import { resources } from '../src/facts.ts';
import { waysToGet } from '../src/trace.ts';
import { jobFor } from '../src/skills/train.ts';
import { fakeBridge, item, npc, snapshot, thing, unshelved } from './fake-bridge.ts';

const man: Theft = {
  ...{ name: 'Man', kind: 'pocket', level: 1, xp: 8, option: 'Pickpocket', kinds: [1] },
  ...{ gives: { Coins: 3 }, odds: [180, 240], hurts: 1, stun: 8, every: 0 },
  ...{ guards: [], owner: null, needs: [], quest: null, carriesOff: false },
};
const spot = (x: number) => ({ x, z: 3095, level: 0 });
const course: Course = {
  ...{ name: 'Gnome Stronghold course', level: 1, xp: 50, ticks: 60, entry: [], needs: null },
  hurts: 0,
  obstacles: [
    {
      ...{ name: 'Log', option: 'Walk', kinds: [11], odds: null },
      at: spot(3101),
      from: spot(3100),
    },
    {
      ...{ name: 'Net', option: 'Climb', kinds: [12], odds: null },
      at: spot(3103),
      from: spot(3102),
    },
  ],
};
const alchemy: Spell = {
  ...{ name: 'High level alchemy', level: 55, runes: { 'Nature rune': 1, 'Fire rune': 5 } },
  ...{ xp: 65, use: 'alchemy', turns: {}, pays: 0.6, ticks: 5 },
};
const world = {
  ...unshelved,
  ...{ resources, recipes: [], foods: {}, hits: {}, foes: {}, spells: {}, quests: [], guides: [] },
  ...{ thefts: [man], courses: [course], magic: [alchemy], bones: { Bones: 4.5, 'Big bones': 15 } },
  shops: () => [
    {
      ...{ name: "Bob's Axes", keeper: 'Bob', x: 3100, z: 3095, level: 0, way: 5, buys: [] },
      sells: [{ item: 'Bronze pickaxe', count: 5, price: 1 }],
    },
  ],
  ...{
    lairs: () => [{ name: 'Cow', fights: 2, way: 40 }],
    workplaces: () => [],
    stations: () => [],
    near: () => null,
  },
  finds: [],
  nearest: (_: Spot, spots: Spot[]) => spots.map((s) => ({ ...s, way: 5 })),
  marks: () => [
    { ...{ item: 'Man', x: 3102, z: 3095, level: 0, count: 3, way: 2 }, bank: null, attackers: [] },
  ],
  route: () => ({ steps: [], cost: 3, short: 0 }),
  ...{
    nearestBank: () => null,
    value: () => 10,
    called: () => null,
    stacks: () => true,
    sees: () => true,
  },
  leftBy: (name: string) => (name === 'Bones' ? 'Cow level 2 (always)' : null),
} as unknown as World;

const stat = (level: number) => ({ level, now: level, xp: xpForLevel(level) });
const stats = (levels: Record<string, number>) => ({
  stats: {
    ...snapshot().stats,
    ...Object.fromEntries(Object.entries(levels).map(([k, n]) => [k, stat(n)])),
  },
});
const never = { count: null, level: null, minutes: null };

function play(
  start: Partial<Snapshot>,
  on: Parameters<typeof fakeBridge>[1],
  within: World = world,
) {
  const t = fakeBridge(snapshot(start), on);
  const player = new Player(t.bridge, new AbortController().signal, undefined, () => within);
  player.bank = {};
  return { t, player };
}
const gain = (s: Snapshot, skill: string, xp: number) => ({
  stats: { ...s.stats, [skill]: { ...s.stats[skill]!, xp: s.stats[skill]!.xp + xp } },
});

describe('the methods', () => {
  it('come from what the game knows, by the level that they take', () => {
    expect(methodsFor(world, 'mining').map((m) => m.name)).toEqual([
      ...['Copper ore', 'Tin ore', 'Iron ore', 'Coal'],
    ]);
    expect(methodsFor(world, 'prayer').map((m) => m.xp)).toEqual([15, 4.5]);
    expect(methodsFor(world, 'cooking')).toEqual([]);
  });

  it('are found by the names that a model uses', () => {
    expect(findTheft(world, 'men')?.name ?? findTheft(world, 'a man')?.name).toBe('Man');
    expect(findCourse(world, 'gnome stronghold')?.name).toBe('Gnome Stronghold course');
    for (const name of ['high alchemy', 'High alch', 'cast High Level Alchemy']) {
      expect(findSpell(world, name)?.name).toBe('High level alchemy');
    }
  });

  it('of magic are cast on whatever each spell works on', () => {
    const spell = (name: string, use: Spell['use'], more: Partial<Spell> = {}): Spell => ({
      ...{ name, level: 7, runes: { 'Cosmic rune': 1 }, xp: 17.5, use, turns: {}, pays: 0 },
      ...{ ticks: 3, ...more },
    });
    const bar = (product: string, level: number, stations = ['furnace']) => ({
      ...{ product, skill: 'smithing', level, xp: 17.5, makes: 1, tools: [], leaves: [], stations },
      ...{ materials: [{ item: 'Iron ore', count: 1 }], chance: null, how: { use: [] } },
    });
    const turns = { 'Sapphire ring': 'Ring of recoil', 'Sapphire necklace': 'Games necklace' };
    const magic = [
      spell('Enchant', 'enchanting', { turns }),
      spell('Superheat Item', 'smelting'),
      spell('Bind', 'curse', { rests: 14 }),
      spell('Curse', 'curse', { rests: 50 }),
      spell('Telekinetic grab', 'other'),
    ];
    const recipes = [bar('Steel bar', 30), bar('Elemental bar', 20), bar('Iron dagger', 1)];
    const wide = { ...world, magic, recipes, lairs: () => [] } as unknown as World;
    const all = methodsFor(wide, 'magic');
    expect(all.map((m) => m.name).toSorted()).toEqual([
      ...['Bind', 'Curse', 'Enchant on Sapphire necklace', 'Enchant on Sapphire ring'],
      'Superheat Item on Steel bar',
    ]);
    const called = (name: string) => all.find((m) => m.name === name)!;
    expect(guessFor(called('Bind'), 20)).toBeGreaterThan(guessFor(called('Curse'), 20));
    const job = (method: string) =>
      jobFor(wide, { skill: 'magic', level: 20, method, area: null, food: null });
    expect(job('Superheat Item on Steel bar')).toMatchObject({
      args: { spell: 'Superheat Item', target: 'Steel bar' },
    });
    expect(job('Enchant on Sapphire ring')).toMatchObject({ args: { target: 'Sapphire ring' } });
    expect(job('Curse on Goblin')).toMatchObject({ args: { spell: 'Curse', target: 'Goblin' } });
    // Whom or what to cast it on is for the model to say, and never one of the runes.
    expect(job('Curse')).toMatchObject({ args: { target: null } });
    const { player } = play({}, () => ({}), wide);
    player.now = snapshot(stats({ magic: 7, smithing: 1 }));
    const text = describeMethods(player, 'magic', 20, NO_RATES).join('\n');
    expect(text).toMatch(/Superheat Item on Steel bar.*ONLY AFTER smithing 30.*17.5 smithing xp/);
  });

  it('go faster for whoever fails less', () => {
    const [m] = methodsFor(world, 'thieving');
    expect(guessFor(m!, 50)).toBeGreaterThan(guessFor(m!, 1));
  });

  it('go as fast as was measured, and the others of the skill in proportion', () => {
    const [copper, , iron] = methodsFor(world, 'mining');
    const measured = 2 * guessFor(copper!, 1);
    const rates = { skills: {}, methods: { [methodKey('mining', 'Copper ore')]: measured } };
    expect(rateOf(world, copper!, 1, 1, rates)).toEqual({ rate: measured, isMeasured: true });
    const other = rateOf(world, iron!, 15, 1, rates);
    expect(other.isMeasured).toBe(false);
    expect(other.rate).toBeCloseTo(2 * guessFor(iron!, 15));
  });

  it('say what suits now, what comes later, and what is missing', () => {
    const { player } = play({}, () => ({}));
    player.now = snapshot(stats({ mining: 1, prayer: 1 }));
    const mining = describeMethods(player, 'mining', 20, NO_RATES).join('\n');
    expect(mining).toMatch(/^METHODS for mining, level 1 now, up to 20:\n- Copper ore: level 1/);
    expect(mining).toContain("NOT THERE YET: pickaxe (1 coins at Bob's Axes, 5 steps away)");
    expect(mining).toContain('- LATER Iron ore: level 15');
    expect(mining).not.toContain('Coal');
    player.bank = { 'Big bones': 7 };
    const prayer = describeMethods(player, 'prayer', 20, NO_RATES);
    expect(prayer[1]).toMatch(/Big bones: .*enough for 7/);
    expect(prayer[2]).toContain(
      'NOT THERE YET: Bones (dropped by Cow level 2 (always), 40 steps away)',
    );
  });
});

describe('train', () => {
  const args = { level: 20, area: null, food: null };
  it('does what the named method takes, and never picks one', () => {
    const job = (skill: string, method: string) => jobFor(world, { ...args, skill, method });
    const until = { ...never, level: 20 };
    expect(job('mining', 'iron ore')).toMatchObject({
      ...{ tool: 'gather', args: { resource: 'Iron ore', until } },
    });
    expect(job('agility', 'gnome')).toMatchObject({ tool: 'agility', args: { until } });
    expect(job('magic', 'High alchemy on Yew longbow')).toMatchObject({
      ...{ tool: 'cast', args: { target: 'Yew longbow', level: 20 } },
    });
    expect(job('mining', 'the best')).toMatch(/no known method for mining. There are: Copper ore/);
  });
});

describe('thieve', () => {
  const target = npc('n1', 'Man', ['Pickpocket'], { kind: 1, steps: 1 });
  const args = { target: 'Man', area: null, food: null, when_full: 'stop' };

  it('picks pockets until it has enough, and waits out being caught', async () => {
    let tries = 0;
    const { t, player } = play({ ...stats({ thieving: 1 }), npcs: [target] }, (a, s) => {
      if (a.do !== 'interact') return {};
      if (++tries === 2) return { messages: [{ seq: 9, text: "You've been stunned!" }] };
      return { ...gain(s, 'thieving', 8), inventory: [item('i1', 'Coins', [], 3 * tries)] };
    });
    const end = await runSkill(player, 'thieve', { ...args, until: { ...never, count: 3 } });
    expect(end).toMatchObject({ status: 'done', xp: { thieving: 24 } });
    expect(end.reason).toContain('Stole 3 times from Man, caught 1 times');
    expect(t.game.now.tick).toBeGreaterThan(man.stun);
  });

  it('stops before the next blow could kill', async () => {
    const hitpoints = { level: 10, now: 2, xp: 1154 };
    const start = { stats: { ...stats({ thieving: 1 }).stats, hitpoints }, npcs: [target] };
    const { t, player } = play(start, () => ({}));
    const end = await runSkill(player, 'thieve', { ...args, until: never });
    expect(end).toMatchObject({ status: 'interrupted' });
    expect(t.actions.filter((a) => a.do === 'interact')).toEqual([]);
  });

  it('says where they are, if that is not where it is sent', async () => {
    const { t, player } = play(stats({ thieving: 1 }), () => ({}));
    const far = { ...args, area: '3300,3300', until: never };
    const end = await runSkill(player, 'thieve', far);
    expect(end.reason).toMatch(
      /^NOT STARTED YET: There is no Man near 3300,3300\. The best place for it is \d+,\d+ \(/,
    );
    expect(t.actions).toEqual([]);
  });

  it('says which level it takes, and what else there is', async () => {
    const { player } = play({}, () => ({}));
    const end = await runSkill(player, 'thieve', { ...args, target: 'King', until: never });
    expect(end).toMatchObject({ status: 'blocked' });
    expect(end.reason).toContain('What can: Man');
  });
});

describe('agility', () => {
  it('passes the obstacles in their order, lap after lap', async () => {
    const scenery = [
      thing('l1', 'Log', ['Walk'], { kind: 11, x: 3101 }),
      thing('l2', 'Net', ['Climb'], { kind: 12, x: 3103 }),
    ];
    const { t, player } = play({ ...stats({ agility: 1 }), scenery }, (a, s) => {
      return a.do === 'interact' ? gain(s, 'agility', 25) : {};
    });
    const until = { ...never, count: 2 };
    const end = await runSkill(player, 'agility', { course: 'Gnome Stronghold course', until });
    expect(end).toMatchObject({ status: 'done', xp: { agility: 100 } });
    const used = t.actions.flatMap((a) => (a.do === 'interact' ? [a.target] : []));
    expect(used).toEqual(['l1', 'l2', 'l1', 'l2']);
  });
});

describe('pray', () => {
  it('buries the bones in the bag, and says where there are more', async () => {
    const inventory: ItemSlot[] = ['i1', 'i2'].map((id) => item(id, 'Bones', ['Bury']));
    const { player } = play({ ...stats({ prayer: 1 }), inventory }, (a, s) =>
      a.do === 'interact'
        ? { ...gain(s, 'prayer', 4.5), inventory: s.inventory.filter((i) => i.id !== a.target) }
        : {},
    );
    const args = { bones: 'Bones', amount: null, level: null };
    expect(await runSkill(player, 'pray', args)).toMatchObject({
      ...{ status: 'done', xp: { prayer: 9 } },
    });
    const none = await runSkill(player, 'pray', args);
    expect(none.status).toBe('blocked');
    expect(none.reason).toContain('dropped by Cow');
  });
});

describe('cast', () => {
  const inventory = [
    item('i1', 'Nature rune', [], 2),
    item('i2', 'Fire rune', [], 10),
    item('i3', 'Yew longbow (noted)', [], 9),
  ];
  const open = { openTabs: ['inventory', 'magic'], inventory } as Partial<Snapshot>;
  const args = { spell: 'High alchemy', target: 'Yew longbow', amount: null, level: null };

  it('turns notes into coins for as long as there are runes', async () => {
    const { t, player } = play({ ...stats({ magic: 55 }), ...open }, (a, s) => {
      if (a.do !== 'cast') return {};
      const used = { 'Nature rune': 1, 'Fire rune': 5, 'Yew longbow (noted)': 1 };
      const left = s.inventory
        .map((i) => ({ ...i, count: i.count - (used[i.name as keyof typeof used] ?? 0) }))
        .filter((i) => i.count > 0);
      return { ...gain(s, 'magic', 65), inventory: left };
    });
    const end = await runSkill(player, 'cast', args);
    expect(end).toMatchObject({ status: 'done', xp: { magic: 130 } });
    expect(t.actions.filter((a) => a.do === 'cast')).toEqual(
      Array(2).fill({ do: 'cast', spell: 'High level alchemy', target: 'i3' }),
    );
  });

  it('curses one creature after another, and not again those that take none', async () => {
    const curse: Spell = {
      ...{ name: 'Curse', level: 19, runes: { 'Body rune': 1 }, xp: 29, use: 'curse' },
      ...{ turns: {}, pays: 0, ticks: 2, rests: 50 },
    };
    const goblins = ['n1', 'n2'].map((id) =>
      npc(id, 'Goblin', ['Attack'], { kind: 1, steps: 2, level: 2 }),
    );
    const cursing = { ...world, magic: [curse], foes: { Goblin: {} } } as unknown as World;
    const runes = { inventory: [item('i1', 'Body rune', [], 50)], npcs: goblins };
    const low = new Set<string>();
    let seq = 100;
    const start = { ...stats({ magic: 19 }), ...open, ...runes };
    const { t, player } = play(
      start,
      (a, s) => {
        if (a.do !== 'cast' || !a.target) return {};
        if (low.has(a.target)) {
          const text = "Your foe's defence has already been weakened.";
          return { messages: [...s.messages, { seq: ++seq, text }] };
        }
        low.add(a.target);
        return gain(s, 'magic', 29);
      },
      cursing,
    );
    const job = { spell: 'Curse', target: 'Goblin', amount: 2, level: null };
    const end = await runSkill(player, 'cast', job);
    expect(end).toMatchObject({ status: 'done', xp: { magic: 58 } });
    const casts = t.actions.flatMap((a) => (a.do === 'cast' ? [a.target] : []));
    expect(new Set(casts)).toEqual(new Set(['n1', 'n2']));
    expect(casts.length).toBeLessThanOrEqual(3);
    const none = await runSkill(player, 'cast', { ...job, target: null });
    expect(none.reason).toContain('has to be cast on a creature');
  });

  it('says what level and which item it takes', async () => {
    const { player } = play({ ...stats({ magic: 20 }), ...open }, () => ({}));
    expect((await runSkill(player, 'cast', args)).reason).toContain('needs level 55 magic');
    const able = play({ ...stats({ magic: 55 }), ...open }, () => ({})).player;
    const end = await runSkill(able, 'cast', { ...args, target: null });
    expect(end.reason).toContain('has to be cast on something');
  });
});

describe('what is missing', () => {
  const sells = (name: string, way: number, what: string, price: number) => ({
    ...{ name, way, x: 3100, z: 3095, level: 0, keepers: [], general: false, delta: 0 },
    sells: [{ item: what, count: 5, price, every: 0 }],
  });
  const recipe = (product: string, materials: string[], stations: string[] | null) => ({
    ...{ product, skill: 'cooking', level: 1, xp: 40, makes: 1, tools: [], leaves: [], stations },
    ...{ materials: materials.map((name) => ({ item: name, count: 1 })), chance: null },
    how: { use: [[materials[0]!, null]] },
  });
  const baker = {
    ...world,
    recipes: [
      recipe('Bread', ['Bread dough'], ['range']),
      recipe('Bread dough', ['Pot of flour', 'Jug of water'], null),
      recipe('Bread dough', ['Pot of flour', 'Bucket of water'], null),
      recipe('Bucket of water', ['Bucket'], ['water']),
      recipe('Jug of water', ['Jug'], ['water']),
    ],
    shops: () => [sells('Food Store', 510, 'Pot of flour', 10), sells('Baker', 1021, 'Bread', 12)],
  } as unknown as World;

  it('is told as whole ways side by side, with what each takes', async () => {
    const t = fakeBridge(snapshot(), () => ({}));
    const player = new Player(t.bridge, new AbortController().signal, undefined, () => baker);
    await player.state();
    player.bank = { Bucket: 9 };
    expect(waysToGet(player, { Bread: 1, 'Gold crown': 1 })).toEqual({
      Bread: expect.stringMatching(/^\(1\) BUY, about 9 min, 12 coins, SHORT OF 12 coins/),
    });
    const deal = { buy: [{ item: 'Bread', amount: 1 }], sell: [] };
    const other = await runSkill(player, 'shop', { shop: 'Food Store', ...deal });
    expect(other.reason).toContain('Bread is sold at: Baker (12 coins, 1021 steps away).');
    expect(other.reason).toContain('WAYS to get Bread, the quickest first: (1) BUY');
  });
});
