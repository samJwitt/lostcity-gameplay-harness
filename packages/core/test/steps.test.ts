import { describe, expect, it } from 'vitest';
import { guideSchema, type Button, type Snapshot, type World } from '@harness/protocol';
import { freshMemory, holds } from '../src/quests/guide.ts';
import { perform } from '../src/quests/perform.ts';
import { betterGear } from '../src/skills/gear.ts';
import { reflexes } from '../src/skills/reflexes.ts';
import { strikeBack, type Ctx } from '../src/skills/skill.ts';
import { Player } from '../src/index.ts';
import { fakeBridge, item, npc, snapshot } from './fake-bridge.ts';

/** One step of a guide, with what the character needs to carry it out. */
async function begin(
  bridge: ReturnType<typeof fakeBridge>['bridge'],
  what: object,
  world: World | null = null,
) {
  const { steps } = guideSchema.parse({
    ...{ id: 'cake', name: 'The Cake', requires: {}, minutes: 5, items: [] },
    steps: [{ id: 'step', when: {}, do: what }],
  });
  const player = new Player(bridge, new AbortController().signal, undefined, () => world);
  await player.state();
  const ctx = { player, fighting: false, steadfast: false, progress: () => {} } as unknown as Ctx;
  return { player, ctx, run: () => perform(ctx, steps[0]!, freshMemory(1)) };
}

const at = (s: Snapshot, x: number, z = 3095) => ({ me: { ...s.me, x, z } });

describe('a step of a guide', () => {
  it('slips past a guard once he has walked from one place straight to the other', async () => {
    // He goes back and forth between 3110 and 3120, and only on the way back has he passed.
    const places = [...Array(11).keys()].map((n) => 3110 + n);
    const round = [...places, ...places.toReversed()];
    let tick = 3;
    const guard = () => npc('n1', 'Guard', [], { x: round[++tick % round.length]! });
    const set: number[] = [];
    const { bridge, game } = fakeBridge(
      snapshot({ npcs: [guard()] }),
      (action, s) => {
        if (action.do !== 'walk') return {};
        set.push(s.npcs[0]!.x);
        return at(s, action.x, action.z);
      },
      () => ({ npcs: [guard()] }),
    );
    const steps = [1, 2, 3].map((n) => ({ x: 3100 + n, z: 3095, level: 0 }));
    const world = { route: () => ({ steps, short: 0 }) } as unknown as World;
    const past = '3118,3095,0 - 3112,3095,0';
    const go = { go: true, at: '3103,3095,0', unseen: { by: 'Guard', past } };
    const { run } = await begin(bridge, go, world);
    expect(await run()).toBeNull();
    expect(game.now.me.x).toBe(3103);
    expect(set).toEqual([3113]);
    expect(tick).toBeGreaterThan(15);
  });

  it('stays where it is told to, whatever attacks, until something carries it off', async () => {
    const seen: boolean[] = [];
    const isSet = () => [ctx.fighting, ctx.steadfast];
    const { bridge, game } = fakeBridge(
      snapshot(),
      () => ({}),
      (s) => (s.tick === 20 ? at(s, 3300) : {}),
    );
    const { player, ctx, run } = await begin(bridge, { go: true, wait: 50, times: 4 });
    player.watch = () => void seen.push(...isSet());
    expect(await run()).toBeNull();
    // To fight is not to run away.
    expect(new Set(seen)).toEqual(new Set([true]));
    expect(isSet()).toEqual([false, false]);
    expect(game.now.tick).toBeLessThan(25);
  });

  it('has nobody run away who is to stay whatever attacks', async () => {
    const guard = npc('n1', 'Guard', ['Attack'], { level: 90, target: 'me' });
    const start = snapshot({ npcs: [guard], stats: { hitpoints: { level: 60, now: 20, xp: 0 } } });
    const reflex = async (steadfast: boolean) => {
      const { bridge, actions } = fakeBridge(start, (a, s) => (a.do === 'walk' ? at(s, a.x) : {}));
      const { player, ctx } = await begin(bridge, { go: true, wait: 5 });
      Object.assign(ctx, { fighting: true, steadfast, met: new Map(), fled: new Map(), heard: [] });
      const end = reflexes(ctx)(player.now!, []).then(
        () => 'stays',
        (e: Error) => e.message,
      );
      return [await end, actions.some((a) => a.do === 'walk')];
    };
    expect(await reflex(true)).toEqual(['stays', false]);
    expect(await reflex(false)).toEqual([expect.stringContaining('Ran away from Guard'), true]);
  });

  it('is done with the things in the bag though it never comes to rest under attack', async () => {
    const bag = ['Ball of wool', 'Amulet'].map((name, i) => item(`i${i}`, name));
    let hp = 60;
    const { bridge, game } = fakeBridge(
      snapshot({ inventory: bag, npcs: [npc('n1', 'Guard', ['Attack'], { target: 'me' })] }),
      (action) => (action.do === 'use' ? { inventory: [item('i1', 'Strung amulet')] } : {}),
      () => ({ stats: { hitpoints: { level: 99, now: --hp, xp: 0 } } }),
    );
    const { run } = await begin(bridge, { use: 'Ball of wool', on: 'Amulet' });
    expect(await run()).toBeNull();
    expect(game.now.tick).toBeLessThan(15);
  });

  it('takes things into the hand, where they stay though nobody knows their worth', async () => {
    const start = snapshot({ inventory: [item('i1', 'Monkey charm', ['Hold'])] });
    const { bridge, actions } = fakeBridge(start, (action, s) =>
      action.do === 'interact' ? { inventory: [], worn: s.inventory.map(inHand) } : {},
    );
    const { player, run } = await begin(bridge, { wear: 'Monkey charm' });
    expect(await run()).toBeNull();
    expect(actions).toContainEqual({ do: 'interact', target: 'i1', option: 'Hold' });
    const now = { ...player.now!, inventory: [item('i1', 'Bronze sword', ['Wield'])] };
    expect(betterGear(now, player.meant)).toEqual([]);
    expect(betterGear(now).map((i) => i.name)).toEqual(['Bronze sword']);
  });

  it('counts no meals that the guide itself brings', () => {
    const bag = snapshot({ inventory: ['Banana', 'Pie'].map((n, i) => item(`i${i}`, n, ['Eat'])) });
    const isShort = (brought: string[]) =>
      holds(
        { meals_below: 2 },
        [],
        bag,
        freshMemory(1),
        undefined,
        brought.map((name) => ({ item: name })),
      );
    expect([isShort([]), isShort(['Banana'])]).toEqual([false, true]);
  });
});

const inHand = <T extends object>(it: T) => ({ ...it, id: 'w3' });

describe('the settings of the character', () => {
  /** A tab whose buttons set variables of the game, as it does itself. */
  function tab(buttons: Button[], change: Partial<Snapshot> = {}) {
    const openTabs = ['inventory', 'controls', 'prayer'] as const;
    const side = { component: 1, text: [], buttons, items: [], design: false };
    const start = snapshot({ side, openTabs: [...openTabs], ...change });
    const { bridge, actions } = fakeBridge(start, () => ({}));
    const pressed = () => actions.flatMap((a) => (a.do === 'press' ? a.component : []));
    return { player: new Player(bridge, new AbortController().signal), pressed };
  }

  it('let it strike back or not, and are only changed when they have to be', async () => {
    const button = (component: number, value: number): Button => ({
      ...{ component, kind: 'select', text: '', sets: { variable: 172, value } },
    });
    const { player, pressed } = tab([button(150, 0), button(151, 1)]);
    await player.state();
    for (const does of [true, false, false, true]) await strikeBack(player, does);
    expect(pressed()).toEqual([151, 150]);
  });
});
