import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  spotKey,
  type Action,
  type FoundPlace,
  type Passage,
  type RouteStep,
  type Snapshot,
  type Spot,
  type World,
} from '@harness/protocol';
import { Journeys, Player, runSkill } from '../src/index.ts';
import { fakeBridge, item, npc, snapshot, thing } from './fake-bridge.ts';

type Game = ReturnType<typeof fakeBridge>;
const at = (x: number, level = 0, z = 3218): Spot => ({ x, z, level });
const me = (s: Snapshot, spot: Spot) => ({ me: { ...s.me, ...spot } });
const passage = (change: Partial<Passage>): Passage => ({
  ...at(3210),
  name: 'Door',
  option: 'Open',
  npc: false,
  answers: [],
  moves: false,
  items: {},
  ...change,
});
/** Steps to the east along a line, with something to use at some of them. */
const line = (from: number, to: number, by: Record<number, Passage> = {}, level = 0): RouteStep[] =>
  Array.from({ length: to - from }, (_, i) => from + i + 1).map((x) => ({
    ...at(x, level),
    ...(by[x] && { by: by[x] }),
  }));

/** Knows one place, "Goal", and what `way` says. */
function atlas(goal: Spot, way: (from: Spot, shut: ReadonlySet<string>) => RouteStep[] | null) {
  const asked: Spot[] = [];
  const place = { name: 'Goal', ...goal };
  const world: World = {
    route(from, _to, _who, closed = new Set()) {
      asked.push(from);
      const steps = way(from, closed);
      return steps && { steps, cost: steps.length, short: 0 };
    },
    drive: () => null,
    snags: () => [],
    missing: () => null,
    reaches: () => true,
    sees: () => true,
    spells: {},
    autocast: null,
    prayers: {},
    rewards: {},
    find: (text) => (text.toLowerCase() === 'goal' ? place : null),
    places: () => [place],
    near: () => null,
    nearestBank: () => null,
    shops: () => [],
    around: () => null,
    value: () => null,
    leftBy: () => null,
    lookup: () => '',
    ...{ finds: [], nearest: () => [], called: () => null },
    hunters: {},
    foes: {},
    wearables: {},
    recipes: [],
    stationKinds: [],
    stations: () => [],
    foods: {},
    stacks: () => false,
    isArms: () => false,
    shelved: () => null,
    lairs: () => [],
    hits: {},
    resources: [],
    ...{ magic: [], thefts: [], marks: () => [], courses: [], bones: {} },
    ...{
      workplaces: () => [],
      sources: () => [],
      quests: [],
      guides: [],
      clues: {},
      script: () => null,
    },
  };
  return { world, asked };
}
const go = (t: Game, world: World) =>
  runSkill(new Player(t.bridge, new AbortController().signal, undefined, () => world), 'travel', {
    place: 'Goal',
  });
/** Walking goes there at once, but not past this. */
const walk = (a: Action & { do: 'walk' }, s: Snapshot, wall = Infinity) =>
  a.x === s.me.x || s.me.x >= Math.min(a.x, wall)
    ? ({ ok: false, reason: 'no_path', detail: 'No open way.' } as const)
    : me(s, { x: Math.min(a.x, wall), z: a.z, level: s.me.level });
const interactions = (t: Game) =>
  t.actions.flatMap((a) => (a.do === 'interact' ? [`${a.option} ${a.target}`] : []));

describe('travel with a known world', () => {
  it('walks in stretches and opens the doors on the way', async () => {
    const door = passage({});
    const { world } = atlas(at(3260), (from) => line(from.x, 3260, { 3210: door }));
    let open = false;
    const t = fakeBridge(
      snapshot({
        ...me(snapshot(), at(3200)),
        // Another door that is nearer must be left alone.
        scenery: [
          thing('l1', 'Door', ['Open'], { x: 3203, z: 3219, steps: 1 }),
          thing('l2', 'Door', ['Open'], { x: 3210, z: 3218, steps: 9 }),
        ],
      }),
      (a, s) => {
        if (a.do === 'walk') return walk(a, s, open ? Infinity : 3209);
        if (a.do !== 'interact') return {};
        open = true;
        return { ...me(s, at(3209)), scenery: [] };
      },
    );
    expect(await go(t, world)).toMatchObject({ status: 'done', reason: 'Arrived at Goal.' });
    expect(interactions(t)).toEqual(['Open l2']);
    expect(t.game.now.me.x).toBeGreaterThanOrEqual(3256);
    for (const a of t.actions) if (a.do === 'walk') expect(a.x - 3200).toBeLessThanOrEqual(60);
  });

  it('walks through a door that is already open', async () => {
    const { world } = atlas(at(3220), (from) => line(from.x, 3220, { 3210: passage({}) }));
    const t = fakeBridge(snapshot(me(snapshot(), at(3200))), (a, s) =>
      a.do === 'walk' ? walk(a, s) : {},
    );
    expect(await go(t, world)).toMatchObject({ status: 'done' });
    expect(interactions(t)).toEqual([]);
  });

  it('closes a door that stands open in the way', async () => {
    const { world } = atlas(at(3220), (from) => line(from.x, 3220));
    let shut = false;
    const leaf = (option: string) => [thing('l1', 'Door', [option], { ...at(3209), steps: 0 })];
    const t = fakeBridge(
      snapshot({ ...me(snapshot(), at(3209)), scenery: leaf('Close') }),
      (a, s) => {
        if (a.do === 'walk') return walk(a, s, shut ? Infinity : 3209);
        if (a.do !== 'interact') return {};
        shut = true;
        return { scenery: leaf('Open') };
      },
    );
    expect(await go(t, world)).toMatchObject({ status: 'done' });
    expect(interactions(t)).toEqual(['Close l1']);
  });

  it('walks round a crate through which the client knows a way', async () => {
    const { world } = atlas(at(3220), (from) => line(from.x, 3220));
    const crate = npc('n1', 'Crate', ['Search'], { ...at(3201), steps: 0 });
    const t = fakeBridge(snapshot({ ...me(snapshot(), at(3200)), npcs: [crate] }), (a, s) => {
      if (a.do !== 'walk') return {};
      const isAround = a.avoid?.some((o) => o.x === 3201 && o.z === 3218 && o.radius === 0);
      return s.me.x > 3201 || isAround ? walk(a, s) : {};
    });
    expect(await go(t, world)).toMatchObject({ status: 'done' });
    expect(t.actions.filter((a) => a.do === 'walk' && a.avoid)).toHaveLength(1);
  });

  it('opens a trapdoor before climbing down, and goes on below', async () => {
    const down = passage({ ...at(3205), name: 'Trapdoor', option: 'Climb-down', moves: true });
    const below = (x: number): Spot => ({ x, z: 9618, level: 0 });
    const { world } = atlas(below(3215), (from) => [
      ...(from.z > 6400 ? [] : line(from.x, 3204)),
      ...(from.z > 6400 ? [] : [{ ...below(3204), by: down }]),
      ...line(Math.max(from.x, 3204), 3215).map((s) => ({ ...s, z: 9618 })),
    ]);
    const trapdoor = (...options: string[]) => [
      thing('l1', 'Trapdoor', options, { x: 3205, z: 3218, steps: 4 }),
    ];
    const t = fakeBridge(
      snapshot({ ...me(snapshot(), at(3200)), scenery: trapdoor('Open') }),
      (a, s) => {
        if (a.do === 'walk') return walk(a, s);
        if (a.do !== 'interact') return {};
        if (a.option === 'Open') return { ...me(s, at(3204)), scenery: trapdoor('Climb-down') };
        return { ...me(s, below(3204)), scenery: [] };
      },
    );
    expect(await go(t, world)).toMatchObject({ status: 'done' });
    expect(interactions(t)).toEqual(['Open l1', 'Climb-down l1']);
    expect(t.game.now.me).toMatchObject({ z: 9618 });
  });

  it('talks the crew of a ship into taking it along', async () => {
    const ship = passage({
      ...at(3203),
      name: 'Captain',
      option: 'Talk-to',
      npc: true,
      moves: true,
      answers: ['Yes please.'],
      items: { Coins: 30 },
    });
    const { world } = atlas(at(2910, 1), (from) =>
      from.level === 1
        ? line(from.x, 2910, {}, 1)
        : [...line(from.x, 3202), { ...at(2900, 1), by: ship }, ...line(2900, 2910, {}, 1)],
    );
    let sailing = -1;
    const says = (text: string, ...choices: string[]) => ({
      dialogue: { text: [text], choices, canContinue: choices.length === 0 },
    });
    const t = fakeBridge(
      snapshot({
        ...me(snapshot(), at(3200)),
        npcs: [npc('n1', 'Captain', ['Talk-to'], { ...at(3203), level: 0 })],
      }),
      (a, s) => {
        if (a.do === 'walk') return walk(a, s);
        if (a.do === 'interact') return { ...me(s, at(3202)), ...says('Do you want a trip?') };
        if (a.do === 'continue') {
          const first = s.dialogue?.text[0] === 'Do you want a trip?';
          return first ? says('Well?', 'No, thank you.', 'Yes please.') : { dialogue: null };
        }
        if (a.do !== 'choose') return {};
        if (a.option === 2) sailing = 10;
        return { dialogue: null };
      },
      (s) => {
        if (sailing < 0 || --sailing > 0) return {};
        sailing = -1;
        return { ...me(s, at(2900, 1)), npcs: [], ...says('The ship arrives.') };
      },
    );
    expect(await go(t, world)).toMatchObject({ status: 'done' });
    expect(t.game.now).toMatchObject({ dialogue: null, me: { level: 1 } });
  });

  it('plans again from wherever somebody has sent it to', async () => {
    const wizard = passage({
      ...{ ...at(3203), name: 'Wizard', option: 'Teleport', npc: true, moves: true },
      astray: true,
    });
    const { world, asked } = atlas(at(2910), (from) =>
      from.x < 3000
        ? line(from.x, 2910)
        : [...line(from.x, 3202), { ...at(2900), by: wizard }, ...line(2900, 2910)],
    );
    const t = fakeBridge(
      snapshot({
        ...me(snapshot(), at(3200)),
        npcs: [npc('n1', 'Wizard', ['Teleport'], { ...at(3203), level: 0 })],
      }),
      (a, s) => {
        if (a.do === 'walk') return walk(a, s);
        return a.do === 'interact' ? { ...me(s, at(2880)), npcs: [] } : {};
      },
    );
    expect(await go(t, world)).toMatchObject({ status: 'done' });
    expect(interactions(t)).toEqual(['Teleport n1']);
    expect(asked.map((s) => s.x)).toEqual([3200, 2880]);
  });

  it('teleports only when told to, and says what it would have saved', async () => {
    const magic = { magic: { level: 30, now: 30, xp: 14000 } };
    const runes = [
      item('i0', 'Law rune', [], 2),
      item('i1', 'Air rune', [], 9),
      item('i2', 'Fire rune', [], 3),
    ];
    const start = snapshot({
      ...me(snapshot(), at(3000)),
      ...{ inventory: runes, openTabs: ['inventory', 'magic'] },
      stats: { ...snapshot().stats, ...magic },
    });
    const goal = at(3220, 0, 3424);
    const run = async (teleport: boolean) => {
      const { world } = atlas(goal, (from) => line(from.x, 3220).map((s) => ({ ...s, z: 3424 })));
      const t = fakeBridge(start, (a, s) =>
        a.do === 'walk' ? walk(a, s) : a.do === 'cast' ? me(s, { x: 3213, z: 3424, level: 0 }) : {},
      );
      const p = new Player(t.bridge, new AbortController().signal, undefined, () => world);
      const { reason } = await runSkill(p, 'travel', { place: 'Goal', teleport });
      return { reason, casts: t.actions.filter((a) => a.do === 'cast').length };
    };
    expect(await run(true)).toEqual({
      reason: 'Arrived at Goal. Used Varrock teleport.',
      casts: 1,
    });
    const walked = await run(false);
    expect(walked.casts).toBe(0);
    expect(walked.reason).toMatch(/Varrock teleport would have saved about \d min/);
  });

  it('takes another way when a door does not open, and remembers it', async () => {
    const door = passage({});
    const { world } = atlas(at(3220), (from, shut) =>
      // The way round leads over another row of tiles.
      shut.has(spotKey(door))
        ? line(from.x, 3220).map((s) => ({ ...s, z: 3230 }))
        : line(from.x, 3220, { 3210: door }),
    );
    const t = fakeBridge(
      snapshot({
        ...me(snapshot(), at(3200)),
        scenery: [thing('l1', 'Door', ['Open'], { x: 3210, z: 3218, steps: 9 })],
      }),
      (a, s) => {
        if (a.do === 'walk') return walk(a, s, a.z === 3230 ? Infinity : 3209);
        if (a.do !== 'interact') return {};
        const messages = [{ seq: s.tick, text: 'The door is locked.' }];
        return { ...me(s, at(3209)), messages };
      },
    );
    const player = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    // The door is tried a few times, because an attack may get in between.
    expect(await runSkill(player, 'travel', { place: 'Goal' })).toMatchObject({ status: 'done' });
    expect(interactions(t).length).toBe(3);
    expect(player.shut).toEqual(new Set([spotKey(door)]));
  });

  it('tries a jump again from where it fell, as often as it takes', async () => {
    const rock = passage({ name: 'Rock', option: 'Jump', moves: true, risky: true });
    const { world, asked } = atlas(at(3215), (from) => line(from.x, 3215, { 3210: rock }));
    let falls = 0;
    const t = fakeBridge(
      snapshot({
        ...me(snapshot(), at(3200)),
        scenery: [thing('l1', 'Rock', ['Jump'], { x: 3210, z: 3218, steps: 9 })],
      }),
      (a, s) => {
        if (a.do === 'walk') return walk(a, s, s.me.x < 3210 ? 3209 : Infinity);
        if (a.do !== 'interact') return {};
        return me(s, at(falls++ < 8 ? 3203 : 3210));
      },
    );
    const player = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    expect(await runSkill(player, 'travel', { place: 'Goal' })).toMatchObject({ status: 'done' });
    expect(interactions(t).length).toBe(9);
    // One plan was enough.
    expect([asked.length, player.shut.size]).toEqual([1, 0]);
  });

  it('gives up with the reason when the only door stays closed', async () => {
    const { world } = atlas(at(3260), (from, shut) =>
      shut.size > 0 ? null : line(from.x, 3260, { 3210: passage({}) }),
    );
    const t = fakeBridge(
      snapshot({
        ...me(snapshot(), at(3209)),
        scenery: [thing('l1', 'Door', ['Open'], { x: 3210, z: 3218, steps: 0 })],
      }),
      (a, s) =>
        a.do === 'interact' ? { messages: [{ seq: s.tick, text: 'The door is locked.' }] } : {},
    );
    expect(await go(t, world)).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('The door is locked.') as unknown,
    });
    expect(interactions(t)).toHaveLength(3);
  });

  it('says what is missing, and when no way is known', async () => {
    const { world } = atlas(at(3400), () => null);
    const t = fakeBridge(snapshot(me(snapshot(), at(3200))), () => ({}));
    expect(await go(t, world)).toMatchObject({
      status: 'blocked',
      reason: 'No way is known from 3200,3218,0 to Goal.',
    });
    expect(await go(t, { ...world, missing: () => '30 Coins' })).toMatchObject({
      status: 'blocked',
      reason: 'The way to Goal takes 30 Coins.',
    });
  });
});

describe('the journey test', () => {
  it('goes on to the same place after a loading screen', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'journeys-'));
    const file = path.join(dir, 'journeys.jsonl');
    const { world } = atlas(at(3300), (from) => line(from.x, 3300));
    const north: FoundPlace = { name: 'North', ...at(3300, 0, 3300) };
    world.places = () => [{ name: 'Goal', ...at(3300) }];
    let abort = new AbortController();
    let loading = true;
    const t = fakeBridge(snapshot(me(snapshot(), at(3200))), (a, s) => {
      if (a.do !== 'walk') return {};
      if (s.me.x > 3230 && loading) abort.abort();
      return me(s, at(a.x));
    });
    const journeys = new Journeys(file, 1);
    const play = () =>
      journeys.play(new Player(t.bridge, abort.signal, undefined, () => world), async () => {});
    await expect(play()).rejects.toThrow();
    expect(journeys.finished).toBe(false);
    world.places = () => [north];
    abort = new AbortController();
    loading = false;
    await play();
    const [result] = readFileSync(file, 'utf8').trim().split('\n');
    expect(JSON.parse(result!)).toMatchObject({ from: '3200,3218,0', to: 'Goal', ok: true });
    rmSync(dir, { recursive: true });
  });

  it('travels between places, keeps the results and goes on after a break', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'journeys-'));
    const file = path.join(dir, 'journeys.jsonl');
    const { world } = atlas(at(0), () => null);
    world.route = (from, to) => {
      const steps =
        from.x < to.x
          ? line(from.x, to.x)
          : line(to.x, from.x)
              .map((s) => ({ ...s, x: s.x - 1 }))
              .reverse();
      return { steps, cost: steps.length, short: 0 };
    };
    let east: FoundPlace = { name: 'East', ...at(3260) };
    const never: FoundPlace = { name: 'Vault', ...at(3500), outside: true };
    world.places = () => [{ name: 'West', ...at(3200) }, east, never];
    const t = fakeBridge(snapshot(me(snapshot(), at(3200))), (a, s) =>
      a.do === 'walk' ? me(s, { ...at(a.x) }) : {},
    );
    const player = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    const sleep = async () => {};
    await new Journeys(file, 1).play(player, sleep);
    const again = new Journeys(file, 2);
    expect(again.finished).toBe(false);
    await again.play(player, sleep);
    expect(again.finished).toBe(true);
    expect(again.summary).toBe('2 of 2 journeys arrived, 2 planned');
    expect(t.game.now.me.x).toBe(3200);

    // It turns out that the first one ended beside the place, so another one is made.
    east = { ...east, x: 3280 };
    const third = new Journeys(file, 2);
    await third.play(player, sleep);
    expect(third.summary).toBe('2 of 2 journeys arrived, 2 planned');
    expect(t.game.now.me.x).toBeGreaterThan(3270);
    rmSync(dir, { recursive: true });
  });
});
