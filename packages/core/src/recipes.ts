import { chanceOf, inWilderness, unnoted } from '@harness/protocol';
import type { Recipe, Snapshot, Station, World } from '@harness/protocol';
import { findResource } from './facts.ts';
import type { Player } from './player.ts';
import { traveller } from './whereabouts.ts';
import { callSpot, danger } from './workplaces.ts';

/** How many of each thing there are, by name. */
export type Holdings = Record<string, number>;

export const bagOf = (s: Snapshot): Holdings => {
  const all: Holdings = {};
  for (const i of s.inventory) all[i.name] = (all[i.name] ?? 0) + i.count;
  return all;
};
/** The bag and the bank. Notes count as the item, because a bank changes them back. */
export const together = (a: Holdings, b: Holdings | null): Holdings => {
  const all: Holdings = {};
  for (const [name, n] of [...Object.entries(a), ...Object.entries(b ?? {})]) {
    all[unnoted(name)] = (all[unnoted(name)] ?? 0) + n;
  }
  return all;
};

export const levelFor = (s: Snapshot, r: Recipe) =>
  r.skill === null ? 99 : (s.stats[r.skill]?.level ?? 1);

/** How often something can be made with what there is. Tools are not looked at. */
export const timesWith = (r: Recipe, has: Holdings) =>
  Math.min(...r.materials.map((m) => Math.floor((has[m.item] ?? 0) / m.count + 1e-9)));

/** Materials of materials, and so on: pots take soft clay, which takes a bucket of water. */
const MOST_DEEP = 3;

/** How often something can be made if what is short of its materials is made first. */
export function timesFrom(
  world: World,
  s: Snapshot,
  r: Recipe,
  has: Holdings,
  deep = MOST_DEEP,
): number {
  const some = (item: string) => {
    const own = has[item] ?? 0;
    const q = deep > 0 && own === 0 ? workUp(world, s, r, item, has, deep) : null;
    return q ? q.times * q.recipe.makes : own;
  };
  return Math.min(...r.materials.map((m) => Math.floor(some(m.item) / m.count + 1e-9)));
}

/** The way to make a material that there is none of out of what there is, or null. */
export function workUp(
  world: World,
  s: Snapshot,
  { product }: Recipe,
  item: string,
  has: Holdings,
  deep = MOST_DEEP,
): { recipe: Recipe; times: number } | null {
  const [best] = world.recipes
    .filter((q) => q.product === item && !q.how.own && levelFor(s, q) >= q.level)
    // Nothing is made of itself, nor of what it is to become.
    .filter((q) => !q.materials.some((m) => m.item === product || m.item === item))
    .filter((q) => lackingTools(q, has).length === 0)
    .map((recipe) => ({ recipe, times: timesFrom(world, s, recipe, has, deep - 1) }))
    .filter(({ times }) => times > 0)
    .sort((a, b) => b.times - a.times);
  return best ?? null;
}

/** Whether something is made into what trains one of these skills, or into what that is made of. */
export function feeds(world: World, item: string, skills: string[], deep = MOST_DEEP): boolean {
  const uses = world.recipes.filter((r) => r.materials.some((m) => m.item === item));
  return (
    uses.some((r) => r.skill !== null && skills.includes(r.skill)) ||
    (deep > 1 && uses.some((r) => feeds(world, r.product, skills, deep - 1)))
  );
}

export const lackingTools = (r: Recipe, has: Holdings) => r.tools.filter((t) => !has[t]);

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9()]+/g, ' ')
    .trim();
const singular = (text: string) => plain(text).replace(/s$/, '');

/** All ways to make something, by its name or by what it is made of: "raw shrimps" are cooked. */
function waysTo(world: World, text: string): Recipe[] {
  const wanted = singular(text).replace(/^(cooked|make|a|an|some) /, '');
  const by = (names: (r: Recipe) => string[], name = wanted) =>
    world.recipes.filter((r) => names(r).some((n) => singular(n) === name));
  // "Cooked meat" is the whole name of something.
  const exact = by((r) => [r.product], singular(text));
  if (exact.length > 0) return exact;
  const direct = by((r) => [r.product, r.product.replace(/\(\d\)$/, '')]);
  if (direct.length > 0) return direct;
  if (/^(light )?fires?$/.test(wanted))
    return world.recipes.filter((r) => r.skill === 'firemaking');
  const logs = by((r) => (r.skill === 'firemaking' ? r.materials.map((m) => m.item) : []));
  if (logs.length > 0) return logs;
  const raw = world.recipes.filter(
    (r) => r.skill === 'cooking' && r.materials.some((m) => singular(m.item) === wanted),
  );
  if (raw.length > 0) return raw;
  const cooked = by((r) => [`cooked ${r.product}`]);
  if (cooked.length > 0) return cooked;
  // Whoever wants herbs identified takes them as they come.
  const herb = wanted.replace(/^(unidentified|identify|identified) /, '');
  return world.recipes.filter((r) => r.how.own && singular(r.materials[0]!.item) === herb);
}

/** The way to make something that fits best what there is, or null if nobody can make it. */
export function findRecipe(world: World, s: Snapshot, bank: Holdings | null, text: string) {
  const bag = bagOf(s);
  const all = together(bag, bank);
  const rate = (r: Recipe) =>
    (levelFor(s, r) >= r.level ? 8 : 0) +
    (timesWith(r, bag) > 0 ? 4 : 0) +
    (timesWith(r, all) > 0 ? 2 : 0) +
    (lackingTools(r, all).length === 0 ? 1 : 0);
  const ways = waysTo(world, text);
  return ways.toSorted((a, b) => rate(b) - rate(a) || a.level - b.level)[0] ?? null;
}

const MOST_QUESTS = 3;
/**
 * Some skills cannot be trained from level 1 by any work, but only by a quest that gives the
 * first levels. Null if there is work for the level, or no such quest is left.
 */
export function questsFirst(world: World, s: Snapshot, skill: string): string | null {
  const level = s.stats[skill]?.level ?? 1;
  const work = [...world.recipes, ...(world.resources ?? [])].filter(
    (r) => r.skill === skill && r.xp > 0,
  );
  if (work.length === 0 || work.some((r) => r.level <= level)) return null;
  const all = world.quests
    .filter((q) => q.xp[skill] && !s.quests?.done.includes(q.name))
    .map((q) => ({ q, guide: world.guides.find((g) => g.name === q.name) }))
    .filter(({ guide }) => guide && (guide.requires.skills[skill] ?? 1) <= level)
    .sort((a, b) => a.guide!.minutes - b.guide!.minutes)
    .slice(0, MOST_QUESTS)
    .map(({ q }) => `${q.name} (${q.xp[skill]} xp)`);
  if (all.length === 0) return null;
  return `Nothing that can be made or gathered trains ${skill} at level ${level}. Quests that do: ${all.join(', ')}`;
}

/** The names of things that are called something like it. */
export function similar(world: World, text: string): string[] {
  const words = plain(text).split(' ');
  const has = (r: Recipe) => words.some((w) => w.length > 2 && plain(r.product).includes(w));
  return [...new Set(world.recipes.filter(has).map((r) => r.product))].slice(0, 6);
}

/** Of all trips between the bank and the station, about so many are still to come. */
const TRIPS = 4;
const NO_BANK = 500;

/** The places for something, the best first: by the way there, the bank, and who attacks. */
export function stationsFor(player: Player, r: Recipe, trips = TRIPS): Station[] {
  const { world, now, mayEnterWilderness } = player;
  if (!world || !r.stations) return [];
  const cost = (at: Station) =>
    at.way + trips * (at.bank?.steps ?? NO_BANK) + danger(now!, at.attackers);
  return world
    .stations(now!.me, traveller(now!))
    .filter((at) => r.stations!.includes(at.kind) && (mayEnterWilderness || !inWilderness(at)))
    .map((at) => ({ at, cost: cost(at) }))
    .sort((a, b) => a.cost - b.cost)
    .map(({ at }) => at);
}

/** The best places to make something, in a few words. */
export const describeStations = (player: Player, r: Recipe): string =>
  stationsFor(player, r)
    .slice(0, 3)
    .map((at) => {
      const spot = `${at.x},${at.z}${at.level > 0 ? `,${at.level}` : ''}`;
      const bank = at.bank ? `, ${at.bank.steps} steps from ${at.bank.name}` : '';
      return `${at.kind} ${spot} (${callSpot(player.world!, at)}, ${at.way} steps away${bank})`;
    })
    .join(' · ');

const list = (r: Recipe) =>
  r.materials
    .map((m) => (m.count === 1 ? m.item : m.count < 1 ? `some ${m.item}` : `${m.count} ${m.item}`))
    .join(' + ');

/** The share that will fail at the best kind of station. */
export function failures(s: Snapshot, r: Recipe): number {
  if (!r.chance) return 0;
  return 1 - Math.max(...Object.keys(r.chance).map((k) => chanceOf(r, k, levelFor(s, r))));
}

const oneIn = (share: number) => `1 in ${Math.round(1 / share)}`;

/** One recipe in a few words, for whoever asks about it. */
export function describeRecipe(world: World, s: Snapshot, r: Recipe): string {
  const burnt = Math.round(100 * failures(s, r));
  const heals = world.foods[r.product];
  return [
    `${r.product}${r.makes > 1 ? `×${r.makes}` : ''}: ${list(r)}`,
    r.tools.length > 0 && `with ${r.tools.join(' and ')}`,
    r.stations && `at a ${r.stations.join(' or ')}`,
    r.skill && `${r.skill} level ${r.level}`,
    r.skill && `${r.xp} xp each`,
    heals !== undefined && `heals ${heals}`,
    burnt > 0 && `${burnt}% fail at your level`,
    r.share && `about ${oneIn(r.share)} turns out to be one`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** What can be told about how to make something, or null if nobody can. */
export function howToMake(world: World, s: Snapshot, text: string): string | null {
  const wanted = singular(text);
  const all = world.recipes.filter((r) => singular(r.product) === wanted).slice(0, 2);
  if (all.length === 0) return null;
  return `MADE with make: ${all.map((r) => describeRecipe(world, s, r)).join('; or ')}.`;
}

/** Where a material comes from, as far as that is another call away. */
export function originOf(world: World, item: string): string | null {
  const r = findResource(item);
  if (r?.item === item) return `gather gives ${item}`;
  const made = world.recipes.find(
    (q) => q.product === item && !q.materials.some((m) => m.item === item),
  );
  if (!made) {
    const by = world.leftBy(item);
    return by && `dropped by ${by}`;
  }
  // What that takes may have to be made as well, which make does by itself.
  const roots = made.materials.flatMap((m) => {
    const q = world.recipes.find((p) => p.product === m.item && !p.how.own);
    const isRound = q?.materials.some((p) => p.item === item || p.item === m.item);
    return q && !isRound ? [`${m.item} from ${list(q)}`] : [];
  });
  const more = roots.length > 0 ? ` (make also gives ${roots.join(', and ')})` : '';
  const text = `make gives ${item}, from ${list(made)}${more}`;
  if (!made.share) return text;
  // Another call for a herb would only lead to the same.
  const from = made.materials[0]!.item;
  const by = world.leftBy(from);
  return `${text}, of which about ${oneIn(made.share)} is one${by ? `. ${from}: dropped by ${by}` : ''}`;
}

const MOST_LISTED = 8;
/** Fewer than this are not worth a line. */
const FEW = 1;

/**
 * What can be made right now out of the bag and the bank, the most experience first for each
 * skill, so that the model sees what it already has the means for.
 */
export function describeMake(world: World, s: Snapshot, bank: Holdings | null): string | null {
  const has = together(bagOf(s), bank);
  const possible = world.recipes
    .filter((r) => r.skill !== null && r.xp > 0 && !r.how.own && levelFor(s, r) >= r.level)
    .map((r) => ({ r, times: timesFrom(world, s, r, has) }))
    .filter(({ r, times }) => times >= FEW && lackingTools(r, has).length === 0);
  const best = new Map<string, { r: Recipe; times: number }>();
  for (const p of possible) {
    const before = best.get(p.r.product);
    if (!before || before.times < p.times) best.set(p.r.product, p);
  }
  const herbs = world.recipes.find((r) => r.how.own && timesWith(r, has) > 0);
  const closer =
    herbs &&
    `${herbs.materials[0]!.item}×${timesWith(herbs, has)}: make finds out which they are, if ${herbs.skill} is high enough`;
  if (best.size === 0) return closer ? `CAN MAKE nothing yet. ${closer}` : null;
  // Every skill gets its turn before one gets a second.
  const turns = [...Map.groupBy(best.values(), ({ r }) => r.skill).values()].flatMap((all) =>
    all.toSorted((a, b) => b.times * b.r.xp - a.times * a.r.xp).map((p, turn) => ({ ...p, turn })),
  );
  const shown = turns.toSorted((a, b) => a.turn - b.turn).slice(0, MOST_LISTED);
  const text = shown.map(({ r, times }) => {
    const burnt = Math.round(100 * failures(s, r));
    const heals = world.foods[r.product];
    const facts = [
      `${r.skill} ${r.xp} xp each`,
      heals !== undefined && `heals ${heals}`,
      burnt > 0 && `${burnt}% fail`,
    ].filter(Boolean);
    return `${r.product}×${times * r.makes} (${facts.join(', ')})`;
  });
  return `CAN MAKE from what is in BAG and BANK: ${text.join(' · ')}${closer ? ` · ${closer}` : ''}`;
}
