import { unnoted, withoutNumber } from '@harness/protocol';
import type { NpcSeen, Recipe, Resource, Scenery, Snapshot, Tile } from '@harness/protocol';
import { isTrap } from './random-events.ts';

/**
 * Names for small places that the map in the knowledge pack has no name for, and the banks, for
 * as long as there is no pack. What is to be had there, and who attacks, only the pack says.
 */
export interface Place extends Tile {
  name: string;
  bank?: true;
}

export const places: Place[] = [
  { name: 'Lumbridge', x: 3233, z: 3221 },
  { name: 'Lumbridge church', x: 3243, z: 3208 },
  { name: 'Lumbridge goblins', x: 3252, z: 3233 },
  { name: 'Draynor bank', x: 3093, z: 3244, bank: true },
  { name: 'Draynor fishing', x: 3087, z: 3229 },
  { name: 'Al Kharid mine', x: 3296, z: 3296 },
  { name: 'Varrock east mine', x: 3285, z: 3362 },
  { name: 'Varrock west mine', x: 3182, z: 3371 },
  { name: 'Varrock east bank', x: 3253, z: 3420, bank: true },
  { name: 'Varrock west bank', x: 3185, z: 3440, bank: true },
  { name: 'Varrock square', x: 3212, z: 3424 },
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

/** Everything that can be gathered. Empty until the knowledge pack is there. */
export const resources: Resource[] = [];
const byKind = new Map<number, Resource>();

/** Take over what the knowledge pack knows. */
export function learnResources(known: Resource[]): void {
  resources.splice(0, Infinity, ...known);
  byKind.clear();
  for (const r of known) if (r.skill === 'mining') for (const k of r.kinds) byKind.set(k, r);
}

/** What can be made. Empty until the knowledge pack is there. */
export const recipes: Recipe[] = [];
export function learnRecipes(known: Recipe[]): void {
  recipes.splice(0, Infinity, ...known);
}

/** What a rock holds, or null for empty and unknown ones. */
export const oreIn = (kind: number): Resource | null => byKind.get(kind) ?? null;

/** What the same clicks give: a net brings up shrimps and anchovies, whatever was wanted. */
export const comesWith = (r: Resource): Resource[] =>
  resources.filter(
    (q) => q.skill === r.skill && q.option === r.option && q.kinds.join() === r.kinds.join(),
  );

/** Whether an item is, or does as well as, something that is needed: any axe is an "axe". */
export function serves(name: string, need: string): boolean {
  const [has, wanted] = [name.toLowerCase(), need.toLowerCase()];
  if (wanted !== 'axe' && wanted !== 'pickaxe') return has === wanted;
  return !has.startsWith('broken ') && has.endsWith(` ${wanted}`);
}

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
    ...(r.skill === 'woodcutting' ? [plain(r.item).replace(/logs$/, 'tree')] : []),
  ];
  const common = /^(normal|regular) (log|tree)$|^(wood|tree)$/.test(wanted);
  return (
    resources.find((r) => names(r).some((n) => n.replace(/s$/, '') === wanted)) ??
    resources.find((r) => common && r.item === 'Logs') ??
    null
  );
}

export const gives = (r: Resource, thing: Scenery | NpcSeen): boolean =>
  !isTrap(thing) &&
  r.kinds.includes(thing.kind) &&
  thing.options.some((o) => plain(o) === plain(r.option));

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
  resources.some((r) => r.item === unnoted(item.name)) || /^uncut /i.test(item.name);

/** Items that skills need, and that are therefore not thrown away: tools, and bait. */
export const isTool = (name: string) =>
  /(\baxe|pickaxe|fishing net|fishing rod|harpoon|lobster pot|tinderbox|hammer|knife|chisel|needle|bait|feather)$/i.test(
    name,
  );

/**
 * Tools that stay in the bag when the rest is banked. Bait does not: it is used up, and gathering
 * takes it out of the bank again.
 */
export const staysInBag = (name: string) => isTool(name) && !/(bait|feather)$/i.test(name);

/** The strange fruit helps against poison, but not against wounds. */
/** With less than this share of the prayer points, an altar is worth going to before a fight. */
export const ENOUGH_POINTS = 0.7;

export const isFood = (i: { name: string; options: string[] }) =>
  i.options.includes('Eat') && i.name !== 'Strange fruit';

/** What is left of the name of a potion, or of jewellery with charges, without how many it has. */
const withoutDoses = (name: string) => name.replace(/\s*\(\d\)$/, '');

/**
 * The name in a list that is meant by a name. "Antipoison" also means "Antipoison(3)", as nothing
 * is called just that. Of several such, the one with the most doses.
 */
export function nameIn(names: string[], asked: string): string | null {
  const isIt = named(asked);
  const exact = names.find((name) => isIt({ name }));
  if (exact !== undefined) return exact;
  const doses = names.filter((n) => withoutDoses(n) !== n && isIt({ name: withoutDoses(n) }));
  return doses.sort((a, b) => b.localeCompare(a))[0] ?? null;
}

/** Whether something is called so. "Clue scroll" means every one of them, whatever its number. */
export const named = (name: string) => {
  const wanted = plain(name).replace(/s$/, '');
  const isIt = (called: string) => plain(called).replace(/s$/, '') === wanted;
  return (thing: { name: string }) => isIt(thing.name) || isIt(withoutNumber(thing.name));
};
