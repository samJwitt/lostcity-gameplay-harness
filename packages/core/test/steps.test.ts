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

  it('turns on whoever keeps breaking off its talks, and not on somebody further away', async () => {
    const shade = (id: string, steps: number) =>
      npc(id, 'Shade', ['Attack'], { level: 40, target: 'me', steps });
    const npcs = [shade('n1', 15), shade('n2', 1)];
    const start = snapshot({
      ...{ npcs, stats: { hitpoints: { level: 70, now: 60, xp: 0 } } },
      me: { ...snapshot().me, combatLevel: 70 },
    });
    const { bridge, actions } = fakeBridge(start, () => ({ npcs: [npcs[0]!] }));
    const { player, ctx } = await begin(bridge, { go: true, wait: 5 });
    const rest = { met: new Map(), fled: new Map(), heard: [] };
    Object.assign(ctx, { ...rest, hurry: true, ownDialogue: true, windows: true });
    const reflex = reflexes(ctx);
    const dialogue = { text: ['What are these?'], choices: [], canContinue: true };
    const talk = async () => {
      await reflex({ ...player.now!, dialogue }, []);
      await reflex(player.now!, []);
    };
    await talk();
    expect(actions).toEqual([]);
    await talk();
    expect(actions).toEqual([{ do: 'interact', target: 'n2', option: 'Attack' }]);
  });

  it('goes back to where nothing hurts for its meals, or to wait if there are none', async () => {
    const world = { foods: { Trout: 7 } } as unknown as World;
    const hurt = (now: number) => ({ hitpoints: { level: 60, now, xp: 0 } });
    const act = async (meals: number) => {
      const bag = Array.from({ length: meals }, (_, i) => item(`i${i}`, 'Trout', ['Eat']));
      const { bridge, actions, game } = fakeBridge(
        snapshot({ inventory: bag, stats: hurt(20) }),
        (a, s) =>
          a.do === 'walk'
            ? at(s, a.x, a.z)
            : { inventory: s.inventory.slice(1), stats: hurt(s.stats['hitpoints']!.now + 7) },
        // Somewhat faster than one a minute.
        (s) => (meals === 0 ? { stats: hurt(s.stats['hitpoints']!.now + 1) } : {}),
      );
      const { player, ctx } = await begin(bridge, { go: true, wait: 5 }, world);
      const refuge = { x: 3104, z: 3095, level: 0 };
      Object.assign(ctx, { refuge, met: new Map(), fled: new Map(), heard: [] });
      await reflexes(ctx)(player.now!, []);
      return [actions.map((a) => a.do), game.now.me.x, player.now!.stats['hitpoints']!.now];
    };
    // It eats until it is well again, and not only as much as it takes to go on.
    const eats = Array(5).fill('interact');
    expect(await act(6)).toEqual([['walk', ...eats], 3104, 55]);
    expect(await act(0)).toEqual([['walk'], 3104, 42]);
  });

  it('tries again at once when a blow has stopped it where nobody lasts for long', async () => {
    const stats = (now: number) => ({ hitpoints: { level: 90, now, xp: 0 } });
    const used: number[] = [];
    const { bridge } = fakeBridge(
      snapshot({ inventory: [item('i1', 'Doll')], stats: stats(90) }),
      (action, s) => {
        if (action.do === 'use') used.push(s.tick);
        return used.length === 3 ? { inventory: [] } : {};
      },
      (s) => ({ stats: stats(s.stats['hitpoints']!.now - 5) }),
    );
    const { ctx, run } = await begin(bridge, { use: 'Doll', on: 'Doll', wait: 1, times: 9 });
    ctx.refuge = { x: 3104, z: 3095, level: 0 };
    await run();
    expect(used).toHaveLength(3);
    expect(used[2]! - used[0]!).toBeLessThan(12);
  });

  it('begins so many ticks after somebody has started to move', async () => {
    const lord = (tick: number, period: number) => ({
      npcs: [npc('n1', 'Lord', [], { animating: tick % period < 3 })],
    });
    const usedAt = async (period: number) => {
      let used = -1;
      const { bridge } = fakeBridge(
        // He is in the middle of a move, which is too late.
        snapshot({ tick: 1, inventory: [item('i1', 'Doll')], ...lord(1, period) }),
        (action, s) => {
          if (action.do === 'use') used = s.tick;
          return { inventory: [] };
        },
        (s) => lord(s.tick, period),
      );
      const beat = { of: 'Lord', after: 6 };
      const { run } = await begin(bridge, { use: 'Doll', on: 'Doll', beat });
      await run();
      return used;
    };
    // He starts at 10, and what is asked for at 16 happens a tick later.
    expect(await usedAt(10)).toBe(17);
    // Nobody waits for ever for somebody who does not move again.
    expect(await usedAt(1000)).toBe(32);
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
    const world = {
      wearables: {
        'Bronze sword': { slot: 3, levels: {}, bonuses: { stabattack: 4, strengthbonus: 5 } },
      },
    } as unknown as World;
    expect(betterGear(world, now, player.meant)).toEqual([]);
    expect(betterGear(world, now).map((i) => i.name)).toEqual(['Bronze sword']);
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
