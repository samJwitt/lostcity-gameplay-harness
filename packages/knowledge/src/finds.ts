import type { Find, FindPart, Spot } from '@harness/protocol';
import { get, param, type Config, type Content } from './content.ts';
import type { Creature } from './creatures.ts';
import type { Router } from './router.ts';
import type { Scenery, SceneryType } from './scenery.ts';

/** Things so near to each other are one place. */
const BLOCK = 12;
/** Ticks until something is back, if the scripts do not say. */
const BACK = 100;
const SHORN = 100;

/** The parts of a file of scripts, by what sets each off. */
function* blocks(text: string): Generator<{ on: string; key: string; body: string }> {
  for (const [, on, key, body] of text.matchAll(/^\[(\w+),(\w+)\]([^[]*)/gm)) {
    yield { on: on!, key: key!, body: body! };
  }
}

/** A coordinate as the scripts write it: level, square and tile. */
function spotOf(coord: string | undefined): Spot | null {
  const parts = coord?.split('_').map(Number) ?? [];
  if (parts.length !== 5 || parts.some(Number.isNaN)) return null;
  const [level, mx, mz, x, z] = parts as [number, number, number, number, number];
  return { x: mx * 64 + x, z: mz * 64 + z, level };
}

/**
 * All that can be had without a skill. The router has measured the ways from a bank for somebody
 * who can go everywhere, so what nobody can get to is left out.
 */
export function readFinds(
  content: Content,
  world: {
    scenery: Scenery[];
    spawns: (Spot & { creature: Creature })[];
    ground: (Spot & { id: number })[];
    types: ReadonlyMap<string, SceneryType>;
  },
  router: Router,
): Find[] {
  const objs = content.configs('obj');
  const itemName = (key: string) => {
    const obj = objs.get(key);
    return obj && get(obj, 'name');
  };
  const together = (all: Spot[]): Find['spots'] => {
    const reached = all.filter((s) => router.nearReached(s, 1) !== null);
    const near = Map.groupBy(reached, ({ x, z, level }) =>
      [Math.floor(x / BLOCK), Math.floor(z / BLOCK), level].join(),
    );
    return [...near.values()].map((same) => {
      const { x, z, level } = same[0]!;
      return { x, z, level, count: same.length };
    });
  };
  const none = { takes: [], keeps: [], after: [], every: BACK };
  const here = (part: Omit<FindPart, 'at'>): FindPart[] => [{ ...part, at: null }];
  const finds: Find[] = [];

  const ids = content.pack('obj');
  const lying = Map.groupBy(world.ground, ({ id }) => itemName(ids.get(id) ?? '') ?? '');
  for (const [item, all] of lying) {
    if (!item) continue;
    const obj: Config | undefined = objs.get(ids.get(all[0]!.id) ?? '');
    const every = Number((obj && get(obj, 'respawnrate')) ?? BACK);
    const spots = together(all);
    finds.push({ ...none, item, how: 'lies there', each: here({ take: item }), spots, every });
  }

  const scripts = content.files('rs2');
  const read = (name: string) => scripts.find(({ file }) => file.endsWith(`/${name}`))?.text ?? '';
  for (const { key, body } of blocks(read('pickables.rs2'))) {
    const [, onFloor, every] = /pickup_loc_floor\(loc_coord, (\w+), (\d+)/.exec(body) ?? [];
    const item = itemName(onFloor ?? /inv_add\(inv, (\w+)/.exec(body)?.[1] ?? '');
    const type = world.types.get(key);
    const option = type?.options[1];
    if (!item || !type?.name || !option) continue;
    const spots = together(world.scenery.filter((s) => s.type.key === key));
    const each = here({ interact: type.name, option });
    finds.push({ ...none, item, how: 'picked', each, spots, every: every ? Number(every) : 0 });
  }

  /** What an animal gives to whoever uses something on it. */
  const animal = (keys: string[], tool: string, item: string, uses: boolean, every: number) => {
    const all = world.spawns.filter(({ creature }) => keys.includes(creature.key));
    if (all.length === 0) return;
    finds.push({
      ...{ ...none, item, how: 'from an animal', every, spots: together(all) },
      each: here({ use: tool, on: all[0]!.creature.name }),
      ...(uses ? { takes: [tool] } : { keeps: [tool] }),
    });
  };
  const milked = [...blocks(read('cow_milking.rs2'))].filter(({ on }) => on === 'opnpcu');
  animal(
    milked.map(({ key }) => key),
    'Bucket',
    'Bucket of milk',
    true,
    0,
  );
  const shorn = [...blocks(read('shear_sheep.rs2'))].filter(({ body }) => /inv_add/.test(body));
  animal(
    shorn.map(({ key }) => key),
    'Shears',
    'Wool',
    false,
    SHORN,
  );

  // A mill: grain goes into the hopper at the top, and the flour comes out at the bottom.
  for (const [key, type] of world.types) {
    const config = content.configs('loc').get(key);
    const [top, base] = ['hopper_coord', 'millbase_coord'].map((name) =>
      spotOf(config && param(config, name)),
    );
    const lever = world.scenery.find((s) => s.type.key === key);
    if (!top || !base || !lever || !router.nearReached(base, 2)) continue;
    const { x, z, level } = lever;
    finds.push({
      ...{ item: 'Pot of flour', how: 'milled', takes: ['Grain', 'Pot'], keeps: [], every: 0 },
      each: [
        { use: 'Grain', on: 'Hopper', at: top },
        { interact: type.name!, option: type.options[0]!, at: { x, z, level } },
      ],
      after: [{ use: 'Pot', on: 'Flour bin', at: base }],
      spots: [{ ...top, count: 1 }],
    });
  }
  return finds.filter(({ spots }) => spots.length > 0);
}
