import { describe, expect, it } from 'vitest';
import type { Action, Clue, GuideStep, ItemSlot, Snapshot, Spot, World } from '@harness/protocol';
import { describeClue, guideOfClue } from '../src/clues.ts';
import { Player, runSkill } from '../src/index.ts';
import { describe as describeState } from '../src/operator/describe.ts';
import { fakeBridge, item, snapshot, thing } from './fake-bridge.ts';

const HERE = { x: 3100, z: 3095, level: 0 };
const crate = { x: 3102, z: 3095, level: 0 };

const clue = (n: number, kind: Clue['kind'], steps: GuideStep[], more: Partial<Clue> = {}) => ({
  ...{ item: `Clue scroll (${n})`, key: `clue_${n}`, tier: 'easy' as const, kind, text: 'Riddle.' },
  ...{ steps, at: HERE, isWild: false, guardian: null },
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
const dig: GuideStep[] = [
  {
    ...{ id: 'dig', when: {}, needs: { Spade: 1 } },
    do: [
      { go: true, at: HERE, within: 1 },
      { interact: 'Spade', option: 'Dig' },
    ],
  },
];
const all = [
  clue(1, 'search', search, { at: crate }),
  clue(2, 'dig', dig),
  clue(3, 'coordinates', dig, { tier: 'hard', isWild: true, at: { x: 3100, z: 3700, level: 0 } }),
  clue(4, 'dig', dig, { tier: 'hard', guardian: { name: 'Wizard', level: 50 } }),
];
const world = {
  ...{ foods: { Trout: 7 }, wearables: {}, bones: {}, recipes: [], quests: [], prayers: {} },
  ...{
    foes: {},
    spells: {},
    guides: [],
    hits: {},
    clues: Object.fromEntries(all.map((c) => [c.item, c])),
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
  const isDeed = (a: Action) => a.do === 'interact' && a.option !== 'Drop' && a.option !== 'Eat';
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

  it('says that a clue cannot be done yet, and that no other comes meanwhile', async () => {
    const wild = await runSkill(play([scroll(3), spade], []).player, 'clue', { food: null });
    expect(wild).toMatchObject({ status: 'blocked' });
    expect(wild.reason).toMatch(
      /CANNOT DO that yet: .*coordinates.*Wilderness, level 23\. No creature leaves another/,
    );
    const guarded = await runSkill(play([scroll(4), spade], []).player, 'clue', { food: null });
    expect(guarded.reason).toMatch(/Wizard, level 50, comes and attacks/);
    const unknown = await runSkill(play([scroll(9)], []).player, 'clue', { food: null });
    expect(unknown.reason).toMatch(/Nobody knows what "Clue scroll \(9\)" asks/);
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
    expect(line(3, [scroll(3)])).toMatch(/It leads into the Wilderness, level 23\. .*CANNOT DO/);
    expect(line(0, [item('i0', 'Casket')])).toMatch(/^CLUE casket in BAG\. If it was dug up/);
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
});
