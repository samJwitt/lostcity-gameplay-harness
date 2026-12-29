import { describe, expect, it } from 'vitest';
import type {
  Action,
  Clue,
  GuideStep,
  ItemSlot,
  Snapshot,
  Spot,
  Traveller,
  World,
} from '@harness/protocol';
import { describeClue, guideOfClue, isBarred } from '../src/clues.ts';
import { Player, runSkill } from '../src/index.ts';
import { describe as describeState } from '../src/operator/describe.ts';
import { fakeBridge, item, npc, snapshot, thing } from './fake-bridge.ts';

const HERE = { x: 3100, z: 3095, level: 0 };
const DEEP = { x: 3100, z: 3700, level: 0 };
const crate = { x: 3102, z: 3095, level: 0 };

const clue = (
  n: number,
  kind: Clue['kind'],
  steps: GuideStep[],
  more: Partial<Clue> = {},
): Clue => ({
  ...{ item: `Clue scroll (${n})`, key: `clue_${n}`, tier: 'easy' as const, kind, text: 'Riddle.' },
  ...{ steps, at: HERE, isWild: false, guardian: null, silent: {}, never: null },
  ...more,
});
const search: GuideStep[] = [
  {
    id: 'search',
    when: {},
    do: [
      { interact: 'Chest', option: 'Open', at: crate, exact: true, maybe: true },
      { interact: 'Chest', option: 'Search', at: crate, exact: true, maybe: true },
    ],
  },
];
const digs = { interact: 'Spade', option: 'Dig' };
const dig: GuideStep[] = [
  {
    ...{ id: 'dig', when: {}, needs: { Spade: 1 } },
    do: [{ go: true, at: HERE, within: 1 }, digs],
  },
];
const guide = { talk: 'Guide', at: HERE };
const round: GuideStep[] = [
  { id: 'round_1', when: { lacks: ['Watch', 'Map'], before: ['round_1'] }, do: [guide] },
  {
    ...{ id: 'round_2', when: { lacks: ['Watch'] }, do: [{ talk: 'Sailor', at: crate }] },
    done: { has: { Watch: 1 } },
  },
  { id: 'round_3', when: { lacks: ['Map'] }, do: [guide], done: { has: { Map: 1 } } },
  { ...dig[0]!, needs: { Spade: 1, Watch: 1, Map: 1 } },
];
const locked: GuideStep[] = [
  {
    ...{ id: 'key', when: { lacks: ['Box key'] }, danger: true },
    do: [{ kill: 'Rat', loot: ['Box key'], at: { x: 3100, z: 3700, level: 0 } }],
    done: { has: { 'Box key': 1 } },
  },
  {
    ...{ id: 'open', when: {}, needs: { 'Box key': 1 } },
    do: [{ interact: 'Chest', option: 'Open', at: crate, exact: true }],
  },
];
const challenge: GuideStep[] = [
  {
    ...{ id: 'ask', when: { lacks: ['Challenge scroll'] }, do: [guide] },
    done: { has: { 'Challenge scroll': 1 } },
  },
  {
    ...{ id: 'answer', when: {}, needs: { 'Challenge scroll': 1 } },
    do: [guide, { enter: 42 }],
  },
];
const puzzle: GuideStep[] = [
  {
    ...{ id: 'ask', when: { lacks: ['Puzzle box'] }, do: [guide] },
    done: { has: { 'Puzzle box': 1 } },
  },
  {
    ...{ id: 'solve', when: {}, needs: { 'Puzzle box': 1 } },
    do: [{ interact: 'Puzzle box', option: 'Open' }, { slide: 'Sliding piece' }, guide],
  },
];
const fight: GuideStep = {
  ...{ id: 'guardian', when: { seen: { npc: 'Wizard', option: 'Attack' } }, danger: true },
  do: [{ kill: 'Wizard', level: 50 }],
};
const all = [
  clue(1, 'search', search, { at: crate }),
  clue(2, 'dig', dig),
  clue(3, 'coordinates', [{ ...dig[0]!, do: [{ go: true, at: DEEP, within: 1 }, digs] }], {
    ...{ tier: 'hard', isWild: true, at: DEEP },
  }),
  clue(4, 'dig', [fight, { ...dig[0]!, danger: true, wants: { Cure: 1 } }], {
    tier: 'hard',
    guardian: { name: 'Wizard', level: 50, strikes: ['magic', 'melee'], poisons: true },
  }),
  clue(5, 'coordinates', round, { tier: 'medium', silent: { Guide: 'Lost Stars' } }),
  clue(6, 'locked', locked, { tier: 'medium', at: crate, isWild: true }),
  clue(7, 'challenge', challenge, { tier: 'medium' }),
  clue(8, 'puzzle', puzzle, { tier: 'hard' }),
  clue(10, 'dig', dig, { tier: 'hard', never: 'the place is behind glass' }),
];
const world = {
  ...{ foods: { Trout: 7 }, wearables: {}, bones: {}, recipes: [], quests: [], prayers: {} },
  ...{
    foes: {},
    spells: {},
    guides: [],
    hits: {},
    clues: Object.fromEntries(all.map((c) => [c.item, c])),
    rewards: { hard: { worth: 9000, often: [100, 20_000], mostly: ['Rune', 'Coins'] } },
  },
  ...{
    value: () => 1,
    stacks: (i: string) => i === 'Coins',
    isArms: () => false,
    find: () => null,
  },
  ...{ nearestBank: () => null, reaches: () => true, missing: () => null, near: () => null },
  ...{
    around: () => null,
    marks: () => [],
    nearest: () => [],
    stations: () => [],
    workplaces: () => [],
    shops: () => [],
    shelved: () => null,
    leftBy: () => null,
    lairs: () => [],
  },
  route: (_: Spot, to: Spot) => ({ steps: [to, to], cost: 2, short: 0 }),
} as unknown as World;

const scroll = (n: number, id = 'i0') => item(id, `Clue scroll (${n})`, ['Read', 'Drop']);
const spade = item('i1', 'Spade', ['Dig', 'Drop']);
const chest = thing('l1', 'Chest', ['Open', 'Search'], { x: crate.x, z: crate.z, steps: 1 });

/** A game in which each click on something of a trail has the next of these results. */
function play(bag: ItemSlot[], results: Partial<Snapshot>[], more: Partial<Snapshot> = {}) {
  const left = [...results];
  const isDeed = (a: Action) =>
    a.do === 'amount' || (a.do === 'interact' && a.option !== 'Drop' && a.option !== 'Eat');
  const t = fakeBridge(snapshot({ inventory: bag, scenery: [chest], ...more }), (a, s) => {
    if (a.do === 'close')
      return { window: null, dialogue: null, inventory: [...s.inventory, ...won(s)] };
    if (a.do === 'interact' && !isDeed(a)) {
      return { inventory: s.inventory.filter((i) => i.id !== a.target) };
    }
    return isDeed(a) ? (left.shift() ?? {}) : {};
  });
  const player = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  player.bank = {};
  return { t, player };
}
const reward = (...items: ItemSlot[]) => ({
  component: 1,
  text: ["Well done you've completed the Treasure Trail!"],
  ...{ buttons: [], items, design: false },
});
const won = (s: Snapshot) =>
  (s.window?.items ?? []).map((i, n) => ({ ...i, id: `i${s.inventory.length + n}` }));
const says = (seq: number, text: string) => ({ messages: [{ seq, text }] });
const asked = (t: ReturnType<typeof play>['t']) =>
  t.actions.flatMap((a) => (a.do === 'interact' ? [a.option] : []));

describe('a place where nobody gets with weapons and armour', () => {
  const [cellar, bank, island] = [
    { x: 1, z: 9000, level: 0 },
    { x: 1, z: 1, level: 0 },
    { x: 900, z: 1, level: 0 },
  ];
  /** Webs lie between the cellar and all else, and a boat takes nobody with a sword. */
  const barred = (isWebbed: boolean, hasBoat = true) => {
    const route = (from: Spot, to: Spot, { items }: Traveller) => {
      const isCut = !isWebbed || from.z !== cellar.z || 'Sword' in items;
      const isTaken = to.x !== island.x || (hasBoat && !('Sword' in items));
      return isCut && isTaken ? { steps: [], cost: 1, short: 0 } : null;
    };
    const its = {
      ...{ route, isArms: (name: string) => name === 'Sword' },
      nearestBank: (from: Spot, who: Traveller) => (route(from, bank, who) ? bank : null),
    } as unknown as World;
    const s = snapshot({ worn: [item('w3', 'Sword')] });
    return isBarred(its, { ...s, me: { ...s.me, ...cellar } }, island);
  };

  it('is known from where one can go there without them', () => {
    expect(barred(false)).toBe(true);
    expect(barred(false, false)).toBe(false);
  });

  it('is known too where the way to the bank takes a blade', () => {
    expect(barred(true)).toBe(true);
    expect(barred(true, false)).toBe(false);
  });
});

describe('the clue skill', () => {
  it('goes from clue to clue up to the reward, and says what that is', async () => {
    const { t, player } = play(
      [scroll(1), spade],
      [
        // The next is the same again, and only what the game says tells that.
        says(1, "You've found another clue scroll!"),
        { ...says(2, "You've found another clue scroll!"), inventory: [scroll(2), spade] },
        {
          ...says(3, "You've found a casket!"),
          inventory: [item('i0', 'Casket', ['Open']), spade],
        },
        { inventory: [spade], window: reward(item('c1_0', 'Coins', [], 80), item('c1_1', 'Rune')) },
      ],
    );
    const end = await runSkill(player, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'done' });
    expect(end.reason).toMatch(/^The trail is complete\. The reward in BAG: 80 Coins, Rune\./);
    expect(end.reason.match(/search the chest/g)).toHaveLength(2);
    expect(end.reason.match(/dig at/g)).toHaveLength(1);
    // What the opened chest gives is not looked for in it a second time.
    expect(asked(t)).toEqual(['Open', 'Open', 'Dig', 'Open']);
    expect(t.game.now.window).toBeNull();
  });

  it('searches what gave nothing when it was opened, and gives up when that is in vain', async () => {
    const empty = Array.from({ length: 4 }, (_, i) => says(i + 1, 'Nothing is in it.'));
    const { t, player } = play([scroll(1)], empty);
    const end = await runSkill(player, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'blocked' });
    expect(end.reason).toMatch(/could not be solved: search the chest at 3102,3095/);
    expect(asked(t)).toEqual(['Open', 'Search', 'Open', 'Search']);
  });

  it('says what is missing before it goes anywhere', async () => {
    const { t, player } = play([scroll(2)], []);
    const end = await runSkill(player, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'blocked' });
    expect(end.reason).toMatch(/dig at 3100,3095.*Still missing, and not in the bank: Spade/);
    expect(asked(t)).toEqual([]);
  });

  it('makes room for the reward, and asks for it where that cannot be made', async () => {
    const full = (name: string, options: string[]) => [
      ...[scroll(2), spade],
      ...Array.from({ length: 26 }, (_, i) => item(`i${i + 2}`, name, options)),
    ];
    const fed = play(full('Trout', ['Eat', 'Drop']), [{ inventory: [], window: reward() }]);
    await runSkill(fed.player, 'clue', { food: null });
    expect(asked(fed.t)).toEqual(['Drop', 'Drop', 'Drop', 'Drop', 'Dig']);
    const { t, player } = play(full('Rock', ['Drop']), []);
    const end = await runSkill(player, 'clue', { food: null });
    expect(end.reason).toMatch(/takes 4 free slots in the bag, and there are 0/);
    expect(asked(t)).toEqual([]);
  });

  it('says that nobody can do a clue, and that no other comes meanwhile', async () => {
    const { t, player } = play([scroll(10), spade], []);
    const never = await runSkill(player, 'clue', { food: null });
    expect(never).toMatchObject({ status: 'blocked' });
    expect(never.reason).toMatch(
      /CANNOT DO that: the place is behind glass\. No creature leaves another/,
    );
    expect(asked(t)).toEqual([]);
    const unknown = await runSkill(play([scroll(9)], []).player, 'clue', { food: null });
    expect(unknown.reason).toMatch(/Nobody knows what "Clue scroll \(9\)" asks/);
  });

  it('says once what a clue in the Wilderness risks and what for, and then goes', async () => {
    const { t, player } = play([scroll(3), spade], [{ inventory: [], window: reward() }], {
      me: { ...snapshot().me, ...DEEP },
    });
    const first = await runSkill(player, 'clue', { food: null });
    expect(first).toMatchObject({ status: 'blocked' });
    expect(first.reason).toMatch(/It leads into the Wilderness, level 23\. Whoever dies leaves/);
    expect(first.reason).toMatch(/What is in BAG goes to the bank first/);
    expect(first.reason).toMatch(/worth 9,000 coins on average, 8 of 10 times between 100 and/);
    expect(asked(t)).toEqual([]);
    expect(await runSkill(player, 'clue', { food: null })).toMatchObject({ status: 'done' });
    expect(asked(t)).toEqual(['Dig']);
  });

  it('fights whoever comes when it digs, and digs again', async () => {
    const wizard = npc('n1', 'Wizard', ['Attack'], { steps: 1, level: 50, target: 'me' });
    const { t, player } = play(
      [scroll(4), spade],
      [
        { npcs: [wizard] },
        // It takes one blow.
        { npcs: [], stats: { attack: { level: 10, now: 10, xp: 2000 } } },
        { inventory: [], window: reward(item('c1_0', 'Coins', [], 80)) },
      ],
    );
    const first = await runSkill(player, 'clue', { food: null });
    expect(first.reason).toMatch(/Wizard, level 50, comes .* with magic and melee, and poisons\./);
    expect(first.reason).toMatch(/nothing to eat in the bag, and food was not set/);
    const end = await runSkill(player, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'done' });
    expect(asked(t)).toEqual(['Dig', 'Attack', 'Dig']);
  });

  it('puts a puzzle box in order, closes it and talks again', async () => {
    // The gap is in the middle of the first row, and a picture shows how it should look.
    const start = [1, null, 3, 4, 2, 5, 7, 8, 6];
    const grid = (tiles: (number | null)[]) => [
      ...tiles.flatMap((n, i) => (n ? [item(`c5_${i}`, `Sliding piece (${n})`, ['Move'])] : [])),
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n, i) => item(`c6_${i}`, `Sliding piece (${n})`)),
    ];
    const show = (tiles: (number | null)[]) => ({
      window: { ...reward(...grid(tiles)), text: ['Puzzle'] },
    });
    let tiles = [...start];
    const box = item('i1', 'Puzzle box', ['Open']);
    const sage = npc('n1', 'Guide', ['Talk-to'], { steps: 1 });
    const done = [1, 2, 3, 4, 5, 6, 7, 8, null];
    const t = fakeBridge(snapshot({ inventory: [scroll(8), box], npcs: [sage] }), (a, s) => {
      if (a.do === 'close') return { window: null };
      if (a.do !== 'interact') return {};
      if (a.option === 'Open') return show(tiles);
      if (a.option === 'Move') {
        const slot = Number(a.target.split('_')[1]);
        const gap = tiles.indexOf(null);
        tiles = tiles.map((n, i) => (i === gap ? tiles[slot]! : i === slot ? null : n));
        return show(tiles);
      }
      // Whoever has the window open still cannot talk.
      const isSolved = !s.window && JSON.stringify(tiles) === JSON.stringify(done);
      return isSolved ? { inventory: [], ...says(1, "You've completed the treasure trail!") } : {};
    });
    const player = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    player.bank = {};
    const end = await runSkill(player, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'done' });
    const did = t.actions.map((a) => (a.do === 'interact' ? a.option : a.do));
    expect(did.at(0)).toBe('Open');
    expect(did.filter((d) => d === 'Move').length).toBeGreaterThan(0);
    expect(did.slice(-2)).toEqual(['close', 'Talk-to']);
  });

  it('gives the answer to a challenge where it is asked for a number', async () => {
    const sum = item('i2', 'Challenge scroll');
    const { t, player } = play(
      [scroll(7)],
      [
        { inventory: [scroll(7), sum] },
        { asksAmount: true },
        { asksAmount: false, inventory: [], window: reward(item('c1_0', 'Coins', [], 80)) },
      ],
      { npcs: [npc('n1', 'Guide', ['Talk-to'], { steps: 1 })] },
    );
    const end = await runSkill(player, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'done' });
    expect(asked(t)).toEqual(['Talk-to', 'Talk-to']);
    expect(t.actions).toContainEqual({ do: 'amount', value: 42 });
  });

  it('ends if a quest keeps those silent who hand out what is missing', async () => {
    const quests = { started: ['Lost Stars'], done: [] };
    const { t, player } = play([scroll(5), spade], [], { quests });
    const end = await runSkill(player, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'blocked' });
    expect(end.reason).toMatch(
      /That takes Watch, Map, and Guide says nothing about treasure trails while "Lost Stars" is under way/,
    );
    expect(asked(t)).toEqual([]);
    // Nobody has to be asked for what is there.
    const bag = [scroll(5), spade, item('i2', 'Watch'), item('i3', 'Map')];
    const has = play(bag, [{ inventory: [], window: reward() }], { quests });
    expect(await runSkill(has.player, 'clue', { food: null })).toMatchObject({ status: 'done' });
    expect(asked(has.t)).toEqual(['Dig']);
  });

  it('does not go for the instruments if there is no way to where they are for', async () => {
    const { t, player } = play([scroll(5), spade], []);
    const shut = { ...world, route: () => null, missing: () => 'the quest "Lost Stars" done' };
    const closed = new Player(t.bridge, new AbortController().signal, undefined, () => shut);
    closed.bank = player.bank;
    const end = await runSkill(closed, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'blocked' });
    expect(end.reason).toMatch(
      /asks to dig at .*The way there takes the quest "Lost Stars" done\./,
    );
    expect(asked(t)).toEqual([]);
  });

  it('warns once of a key that is only to be had in the Wilderness', async () => {
    const { t, player } = play([scroll(6)], []);
    const end = await runSkill(player, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'blocked' });
    expect(end.reason).toMatch(/It leads into the Wilderness, level 23\. Whoever dies leaves/);
    expect(asked(t)).toEqual([]);
    // With the key in the bag there is nothing to fear.
    const key = item('i1', 'Box key');
    const safe = play([scroll(6), key], [{ inventory: [], window: reward() }]);
    expect(await runSkill(safe.player, 'clue', { food: null })).toMatchObject({ status: 'done' });
  });

  it('fetches what the way takes, and does not put it away again to make room', async () => {
    const far = { x: 3140, z: 3095, level: 0 };
    const booth = thing('l9', 'Bank booth', ['Use', 'Use-quickly'], { steps: 1 });
    const there = clue(2, 'dig', [{ ...dig[0]!, do: [{ go: true, at: far, within: 1 }, digs] }]);
    const land = {
      ...world,
      clues: { [there.item]: { ...there, at: far } },
      nearestBank: () => ({ ...HERE, name: 'Some bank' }),
      route: (_: Spot, to: Spot, { items }: { items: Record<string, number> }) =>
        to.x !== far.x || items.Rope ? { steps: [to], cost: 2, short: 0 } : null,
      missing: () => '1 Rope',
    } as unknown as World;
    let bank: Record<string, number> = { Rope: 1, Coins: 5 };
    let asked = '';
    const meals = Array.from({ length: 22 }, () => 'Trout');
    const bag = (names: string[]) =>
      names.map((name, i) => item(`i${i}`, name, name === 'Trout' ? ['Eat'] : ['Dig']));
    const show = (names: string[]): Partial<Snapshot> => ({
      inventory: bag(names),
      window: {
        ...{ component: 1, design: false, text: ['The Bank of RuneScape'], buttons: [] },
        items: Object.entries(bank).map(([name, n]) =>
          item(`b_${name}`, name, ['Withdraw 1', 'Withdraw X', 'Withdraw All'], n),
        ),
      },
      side: {
        ...{ component: 2, design: false, text: [], buttons: [] },
        items: names.map((name, i) => item(`s_${name}_${i}`, name, ['Deposit All'])),
      },
    });
    const t = fakeBridge(
      snapshot({ inventory: bag([there.item, 'Spade', ...meals]), scenery: [booth] }),
      (a, s) => {
        const names = s.inventory.map((i) => i.name);
        const take = (name: string, n: number) => {
          bank = { ...bank, [name]: bank[name]! - n };
          if (bank[name] === 0) delete bank[name];
          return {
            ...show([...names, ...Array.from({ length: n }, () => name)]),
            asksAmount: false,
          };
        };
        if (a.do === 'close') return { window: null, side: null };
        if (a.do === 'walk') return { me: { ...s.me, x: a.x, z: a.z } };
        if (a.do === 'amount') return take(asked, a.value);
        if (a.do !== 'interact') return {};
        if (a.target === 'l9') return show(names);
        const [, name = ''] = a.target.split('_');
        if (a.option === 'Deposit All') {
          bank = { ...bank, [name]: names.filter((n) => n === name).length };
          return show(names.filter((n) => n !== name));
        }
        if (a.option === 'Withdraw X') {
          asked = name;
          return { asksAmount: true };
        }
        if (a.option.startsWith('Withdraw'))
          return take(name, a.option.endsWith('1') ? 1 : bank[name]!);
        return a.option === 'Dig' ? { inventory: [], window: reward() } : {};
      },
    );
    const player = new Player(t.bridge, new AbortController().signal, undefined, () => land);
    player.bank = { ...bank };
    const end = await runSkill(player, 'clue', { food: 'Trout' });
    expect(end).toMatchObject({ status: 'done' });
    expect(t.actions.filter((a) => 'target' in a && a.target?.includes('_Rope'))).toHaveLength(1);
    // One meal made way for it.
    expect(bank).toEqual({ Coins: 5, Trout: 1 });
  });

  it('says where there is no clue, and that one was lost in a death', async () => {
    const { player } = play([], []);
    expect((await runSkill(player, 'clue', { food: null })).reason).toMatch(
      /^There is no clue scroll in the bag or in the bank\. Some creatures/,
    );
    player.death = { ...HERE, at: 0, by: null, had: { 'Clue scroll (1)': 1 } };
    expect((await runSkill(player, 'clue', { food: null })).reason).toMatch(
      /had one when it died at 3100,3095\. If LOST still names it, reclaim/,
    );
  });

  it('tells a casket of no trail from the others', async () => {
    const { player } = play(
      [item('i0', 'Casket', ['Open'])],
      [{ inventory: [item('i0', 'Opal')] }],
    );
    const end = await runSkill(player, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'blocked' });
    expect(end.reason).toMatch(/There was an ordinary casket, with Opal in it/);
    expect(end.reason).not.toMatch(/Solved/);
  });

  it('takes a reward that was still shown when something came in between', async () => {
    const { t, player } = play([], [], { window: reward(item('c1_0', 'Coins', [], 80)) });
    const end = await runSkill(player, 'clue', { food: null });
    expect(end).toMatchObject({ status: 'done' });
    expect(end.reason).toMatch(/The reward in BAG: 80 Coins\./);
    expect(t.game.now.inventory).toHaveLength(1);
  });
});

describe('what is known of a clue', () => {
  const line = (n: number, bag: ItemSlot[], bank: Record<string, number> | null = null) =>
    describeClue(world, snapshot({ inventory: bag }), bank) ?? `none for ${n}`;

  it('is a line of the state, if there is one', () => {
    expect(line(1, [spade])).toBe('none for 1');
    expect(line(1, [scroll(1)])).toMatch(
      /^CLUE easy, in BAG: search the chest at 3102,3095 \(.+\), 2 steps from here\. No creature/,
    );
    expect(line(2, [scroll(2), spade])).not.toMatch(/Spade/);
    expect(line(2, [scroll(2)], {})).toMatch(/Takes Spade \(NOT THERE YET\)\./);
    expect(line(2, [scroll(2)])).toMatch(/Takes Spade \(not in BAG\)\./);
    expect(line(2, [], { 'Clue scroll (2)': 1, Spade: 1 })).toMatch(
      /^CLUE easy, in BANK: dig at .*Takes Spade from BANK\./,
    );
    expect(line(3, [scroll(3)])).toMatch(
      /into the Wilderness, level 23\. The reward at the end of a trail that is hard is worth 9,000 coins/,
    );
    expect(line(10, [scroll(10)])).toMatch(/clue tool CANNOT DO this one: the place is behind/);
    expect(line(0, [item('i0', 'Casket')])).toMatch(/^CLUE casket in BAG\. If it was dug up/);
    expect(line(5, [scroll(5), spade])).toMatch(
      /Before that it gets Watch, Map by going to Guide at 3100,3095 \(.+\), then Sailor at/,
    );
    expect(line(5, [scroll(5), spade], { Watch: 1, Map: 1 })).not.toMatch(/Before that/);
    expect(line(6, [scroll(6)])).toMatch(
      /open the chest with a key that Rat leaves at .*gets Box key by killing Rat at 3100,3700/,
    );
    expect(line(7, [scroll(7)])).toMatch(/talk to Guide and answer a question at/);
    // One that was fished up looks the same.
    expect(line(0, [], { Casket: 1 })).toBe('none for 0');
  });

  it('stands in the state only while there is one', () => {
    const state = (bag: ItemSlot[]) =>
      describeState(snapshot({ inventory: bag }), null, [], {
        ...{ marks: () => [], enemies: () => [] },
        ...world,
      } as unknown as World);
    expect(state([scroll(1)])).toMatch(/\nCLUE easy, in BAG/);
    expect(state([spade])).not.toMatch(/CLUE/);
  });

  it('is carried out like the steps of a quest, with room for the reward', () => {
    const s = snapshot({ inventory: [scroll(1)] });
    const { steps } = guideOfClue(world, all[0]!, s, null);
    expect(steps.map((step) => [step.id, step.do.length, step.room])).toEqual([
      ['search 1', 1, 4],
      ['search 2', 1, 4],
    ]);
    expect(steps.every((step) => step.when.has?.['Clue scroll (1)'] === 1)).toBe(true);
    // Food is only fetched if some is named.
    expect(steps[0]!.meals).toBeUndefined();
    expect(guideOfClue(world, all[0]!, s, 'Trout').steps[0]!.meals).toBeGreaterThan(0);
  });

  it('takes only what is needed into the Wilderness', () => {
    const s = snapshot({ inventory: [scroll(3), spade] });
    const bags = (c: Clue) => guideOfClue(world, c, s, null).steps.map((step) => step.bag);
    expect(bags(all[0]!)).toEqual([undefined, undefined]);
    expect(bags(all[2]!)).toEqual(['none']);
  });

  it('has the fight only while the guardian is there, and no more of it once he is dead', () => {
    const s = snapshot({ inventory: [scroll(4), spade] });
    const steps = (isFree: boolean, isCalled: boolean) =>
      guideOfClue(world, all[3]!, s, 'Trout', undefined, isFree, isCalled).steps;
    expect(steps(false, false).map((step) => step.id)).toEqual(['dig']);
    expect(steps(false, false)[0]).toMatchObject({ danger: true, wants: { Cure: 1 } });
    expect(steps(false, true).map((step) => [step.id, step.room])).toEqual([
      ['guardian', undefined],
      ['dig', 6],
    ]);
    const [free] = steps(true, false);
    expect([free!.danger, free!.wants, free!.meals]).toEqual([undefined, undefined, undefined]);
  });
});
