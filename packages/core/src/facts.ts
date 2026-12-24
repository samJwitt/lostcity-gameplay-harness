import type { NpcSeen, Scenery, Snapshot, Tile } from '@harness/protocol';
import { isTrap } from './random-events.ts';

/**
 * The few places and resources that the first skills need, for the pinned revision. Taken
 * from the content's maps and tables. The knowledge pack of M4 will replace this file.
 */
export interface Place extends Tile {
  name: string;
  /** Resources found here. */
  has: string[];
  bank?: true;
  /**
   * Steps to the nearest bank without a toll, if that is not next to it. A weak character may
   * have to go a longer way round dangers. `pnpm knowledge` checks them.
   */
  toBank?: number;
  note?: string;
}

export const places: Place[] = [
  {
    name: 'Lumbridge',
    x: 3233,
    z: 3221,
    toBank: 158,
    has: ['Logs'],
    note: 'castle; trees around it',
  },
  { name: 'Lumbridge church', x: 3243, z: 3208, toBank: 174, has: [], note: 'Father Aereck' },
  {
    name: 'Lumbridge goblins',
    x: 3252,
    z: 3233,
    toBank: 177,
    has: ['Logs'],
    note: 'goblins, low level',
  },
  {
    name: 'Draynor bank',
    x: 3093,
    z: 3244,
    has: ['Logs', 'Oak logs', 'Willow logs'],
    bank: true,
    note: 'the nearest bank to Lumbridge; jail guards to its east hit weakly, bears on the road from Lumbridge hit hard, and travel goes round both',
  },
  { name: 'Draynor fishing', x: 3087, z: 3229, toBank: 33, has: ['Raw shrimps', 'Willow logs'] },
  {
    name: 'Al Kharid mine',
    x: 3296,
    z: 3296,
    toBank: 133,
    has: ['Iron ore'],
    note: 'scorpions attack',
  },
  {
    name: 'Varrock east mine',
    x: 3285,
    z: 3362,
    toBank: 98,
    has: ['Copper ore', 'Tin ore', 'Iron ore', 'Logs'],
  },
  { name: 'Varrock west mine', x: 3182, z: 3371, toBank: 72, has: ['Clay', 'Tin ore', 'Iron ore'] },
  { name: 'Varrock east bank', x: 3253, z: 3420, has: ['Logs', 'Oak logs'], bank: true },
  { name: 'Varrock west bank', x: 3185, z: 3440, has: ['Logs', 'Oak logs'], bank: true },
  { name: 'Varrock square', x: 3212, z: 3424, toBank: 36, has: [] },
];

/**
 * Points on open roads, each in easy reach of those it is linked to. They keep long walks out
 * of dead ends. The road over the toll gate to Al Kharid is left out, because it costs money.
 */
const roads: Record<string, { x: number; z: number; to: string[] }> = {
  lumbridge: { x: 3232, z: 3234, to: ['mill', 'lumbridgeWest', 'castle'] },
  castle: { x: 3239, z: 3220, to: [] },
  mill: { x: 3240, z: 3280, to: ['fork', 'goblins'] },
  goblins: { x: 3252, z: 3255, to: ['lumbridge'] },
  fork: { x: 3240, z: 3302, to: ['southField', 'eastRoad'] },
  southField: { x: 3229, z: 3312, to: ['varrockSouth'] },
  varrockSouth: { x: 3223, z: 3324, to: ['varrockGate'] },
  varrockGate: { x: 3212, z: 3373, to: ['varrockSquare', 'westMine', 'eastMine'] },
  westMine: { x: 3185, z: 3369, to: ['mineNorth'] },
  // Outside the city wall, straight up to the west gate.
  mineNorth: { x: 3179, z: 3386, to: ['westWall'] },
  westWall: { x: 3171, z: 3406, to: ['westGate'] },
  westGate: { x: 3172, z: 3426, to: ['varrockWest', 'barbarianEast'] },
  varrockSquare: { x: 3212, z: 3411, to: ['varrockWest', 'varrockEast'] },
  varrockEast: { x: 3248, z: 3428, to: ['eastGate'] },
  eastGate: { x: 3287, z: 3411, to: ['eastMine'] },
  eastMine: { x: 3283, z: 3372, to: ['eastRoad'] },
  eastRoad: { x: 3264, z: 3328, to: ['desertRoad'] },
  desertRoad: { x: 3288, z: 3321, to: ['alKharidMine'] },
  alKharidMine: { x: 3293, z: 3285, to: [] },
  lumbridgeWest: { x: 3203, z: 3237, to: ['draynorEast'] },
  draynorEast: { x: 3137, z: 3228, to: ['draynorSouth'] },
  // Round the jail, out of sight of its guards.
  draynorSouth: { x: 3107, z: 3223, to: ['draynorBank'] },
  draynorBank: { x: 3097, z: 3231, to: ['draynor'] },
  draynor: { x: 3104, z: 3249, to: ['draynorNorth'] },
  draynorNorth: { x: 3074, z: 3278, to: ['westRoad'] },
  westRoad: { x: 3073, z: 3341, to: ['barbarians'] },
  barbarians: { x: 3081, z: 3391, to: ['barbarianEast'] },
  barbarianEast: { x: 3117, z: 3420, to: [] },
  varrockWest: { x: 3180, z: 3429, to: [] },
};
/** A place this near is walked to directly. */
const DIRECT = 45;
/** Straight walking away from the roads is trusted less than the roads, and little if it is long. */
const offRoad = (a: Tile, b: Tile) => distance(a, b) * (distance(a, b) <= DIRECT ? 1.5 : 5);

/** Points to pass on the way to a place that is further off. Empty if it is near. */
export function roadTo(from: Tile, to: Tile): Tile[] {
  if (distance(from, to) <= DIRECT) return [];
  const names = Object.keys(roads);
  const linked = (a: string, b: string) => roads[a]!.to.includes(b) || roads[b]!.to.includes(a);
  const cost = new Map(names.map((n) => [n, offRoad(from, roads[n]!)]));
  const before = new Map<string, string>();
  const open = new Set(names);
  while (open.size > 0) {
    const here = [...open].reduce((a, b) => (cost.get(a)! <= cost.get(b)! ? a : b));
    open.delete(here);
    for (const next of open) {
      const via = cost.get(here)! + distance(roads[here]!, roads[next]!);
      if (linked(here, next) && via < cost.get(next)!) {
        cost.set(next, via);
        before.set(next, here);
      }
    }
  }
  const total = (n: string) => cost.get(n)! + offRoad(roads[n]!, to);
  const way: Tile[] = [];
  let at: string | undefined = names.reduce((a, b) => (total(a) <= total(b) ? a : b));
  for (; at; at = before.get(at)) way.unshift({ x: roads[at]!.x, z: roads[at]!.z });
  return way;
}

export interface Resource {
  /** The item it gives. */
  item: string;
  skill: 'mining' | 'woodcutting' | 'fishing';
  level: number;
  /** Experience for one. */
  xp: number;
  option: string;
  /** An item needed, worn or carried. */
  tool: RegExp;
  source: { kinds: number[] } | { names: string[] };
}

const ore = (item: string, level: number, xp: number, kinds: number[]): Resource => ({
  item,
  skill: 'mining',
  level,
  xp,
  option: 'Mine',
  tool: /^(?!broken ).* pickaxe$/i,
  source: { kinds },
});
const logs = (item: string, level: number, xp: number, ...names: string[]): Resource => ({
  item,
  skill: 'woodcutting',
  level,
  xp,
  option: 'Chop down',
  tool: /^(?!broken ).* axe$/i,
  source: { names },
});

export const resources: Resource[] = [
  ore('Copper ore', 1, 17.5, [2090, 2091, 4976, 4977, 4978]),
  ore('Tin ore', 1, 17.5, [2094, 2095, 4979, 4980, 4981]),
  ore('Clay', 1, 5, [2108, 2109, 4994, 4995, 4996]),
  ore('Iron ore', 15, 35, [2092, 2093, 4982, 4983, 4984]),
  ore('Silver ore', 20, 40, [2100, 2101]),
  ore('Coal', 30, 50, [2096, 2097, 4985, 4986, 4987]),
  ore('Gold ore', 40, 65, [2098, 2099]),
  ore('Mithril ore', 55, 80, [2102, 2103, 4988, 4989, 4990]),
  logs('Logs', 1, 25, 'Tree', 'Dead tree', 'Evergreen'),
  logs('Oak logs', 15, 37.5, 'Oak'),
  logs('Willow logs', 30, 67.5, 'Willow'),
  logs('Maple logs', 45, 100, 'Maple tree'),
  logs('Yew logs', 60, 175, 'Yew'),
  {
    item: 'Raw shrimps',
    skill: 'fishing',
    level: 1,
    xp: 10,
    option: 'Net',
    tool: /^small fishing net$/i,
    source: { names: ['Fishing spot'] },
  },
];

const byKind = new Map(
  resources.flatMap((r) => ('kinds' in r.source ? r.source.kinds.map((k) => [k, r]) : [])) as [
    number,
    Resource,
  ][],
);

/** What a rock holds, or null for empty and unknown ones. */
export const oreIn = (kind: number): Resource | null => byKind.get(kind) ?? null;

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[_\s]+/g, ' ')
    .trim();

/** Find a resource by the name of its item, in the singular or plural. */
export function findResource(name: string): Resource | null {
  const wanted = plain(name).replace(/s$/, '');
  const names = (r: Resource) => [
    plain(r.item),
    plain(r.item).replace(/ (ore|logs)$|^raw /, ''),
    ...('names' in r.source ? r.source.names.map(plain) : []),
  ];
  return (
    resources.find((r) => names(r).some((n) => n.replace(/s$/, '') === wanted)) ??
    (wanted === 'normal log' || wanted === 'wood'
      ? resources.find((r) => r.item === 'Logs')!
      : null)
  );
}

export function gives(r: Resource, thing: Scenery | NpcSeen): boolean {
  if (isTrap(thing) || !thing.options.some((o) => plain(o) === plain(r.option))) return false;
  if ('kinds' in r.source) return 'kind' in thing && r.source.kinds.includes(thing.kind);
  return r.source.names.includes(thing.name);
}

/** Everything in view that gives the resource, nearest first. */
export const sources = (s: Snapshot, r: Resource): (Scenery | NpcSeen)[] =>
  // Fishing spots are characters.
  [...(r.skill === 'fishing' ? s.npcs : s.scenery)]
    .filter((t) => t.steps !== null && gives(r, t))
    .sort((a, b) => a.steps! - b.steps!);

export const distance = (a: Tile, b: Tile) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));

export const nearestPlace = (at: Tile, fits: (p: Place) => boolean = () => true): Place | null =>
  places.filter(fits).sort((a, b) => distance(a, at) - distance(b, at))[0] ?? null;

/** A place by name, or `x,z` or `x,z,level`. */
export function findPlace(text: string, at: Tile): (Tile & { name: string; level: number }) | null {
  const numbers = /^\(?\s*(\d{3,5})\s*,\s*(\d{3,5})\s*(?:,\s*([0-3])\s*)?\)?$/.exec(text.trim());
  if (numbers) {
    const [, x, z, level] = numbers;
    return { name: `${x},${z}`, x: Number(x), z: Number(z), level: Number(level ?? 0) };
  }
  const wanted = plain(text);
  if (/^(the )?(nearest |closest )?bank$/.test(wanted)) {
    const bank = nearestPlace(at, (p) => p.bank === true);
    return bank && { ...bank, level: 0 };
  }
  const words = (t: string) => new Set(plain(t).split(/[^a-z]+/));
  const exact = places.find((p) => plain(p.name) === wanted);
  // Otherwise the place whose name has all the words given, or whose words are all given.
  const loose = places
    .filter((p) => {
      const [name, given] = [words(p.name), words(text)];
      return [...given].every((w) => name.has(w)) || [...name].every((w) => given.has(w));
    })
    .sort((a, b) => distance(a, at) - distance(b, at))[0];
  const found = exact ?? loose;
  return found ? { ...found, level: 0 } : null;
}

/** Something that gathering gives. */
export const isGathered = (item: { name: string }) =>
  resources.some((r) => r.item === item.name) || /^uncut /i.test(item.name);

/** Items that skills need, and that are therefore not dropped or banked with the rest. */
export const isTool = (name: string) =>
  /(\baxe|pickaxe|fishing net|fishing rod|harpoon|lobster pot|tinderbox|hammer|knife|chisel|needle|bait|feather)$/i.test(
    name,
  );

/** The strange fruit helps against poison, but not against wounds. */
export const isFood = (i: { name: string; options: string[] }) =>
  i.options.includes('Eat') && i.name !== 'Strange fruit';

export const named = (name: string) => {
  const wanted = plain(name).replace(/s$/, '');
  return (thing: { name: string }) => plain(thing.name).replace(/s$/, '') === wanted;
};
