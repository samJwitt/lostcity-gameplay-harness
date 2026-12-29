import type { Guide, Shelf, World } from '@harness/protocol';
import { isTool } from './facts.ts';
import type { Player } from './player.ts';
import { bagOf, together } from './recipes.ts';
import { worthOf } from './workplaces.ts';

/**
 * What things are still good for, so that nobody takes the stock for a skill for something to
 * sell (PLAN.md, section 7.5).
 */

const COINS = 'Coins';
/** Pots take soft clay, which takes clay. */
const MOST_DEEP = 3;
/** Things that are of use as they are, or that a quest or a clue may ask for. */
const OF_USE = new Set<Shelf>([
  ...(['coins', 'runes', 'ammunition', 'potions', 'food'] as const),
  ...(['quest', 'clue'] as const),
]);

/** Potions, waterskins and the like, which are used up bit by bit. */
const IN_DOSES = /\(\d+\)$/;

const known = new WeakMap<World, Map<string, Set<string>>>();

/** The skills that each thing trains, by being used up or by what is made of it. */
function trainers(world: World): Map<string, Set<string>> {
  const before = known.get(world);
  if (before) return before;
  const all = new Map<string, Set<string>>();
  const add = (item: string, skills: Iterable<string>) => {
    if (item === COINS) return;
    const own = all.get(item) ?? new Set();
    for (const skill of skills) own.add(skill);
    all.set(item, own);
  };
  // A bow with a string has the same name as one without, and is good for no more training.
  const recipes = (world.recipes ?? []).map((r) => ({
    ...r,
    materials: r.materials.filter((m) => m.item !== r.product),
  }));
  for (const { skill, xp, how, materials } of recipes) {
    if (skill && (xp > 0 || how.own)) for (const m of materials) add(m.item, [skill]);
  }
  for (const { runes, turns } of world.magic ?? []) {
    for (const item of [...Object.keys(runes), ...Object.keys(turns)]) add(item, ['magic']);
  }
  for (const { runes } of Object.values(world.spells ?? {})) {
    for (const rune of Object.keys(runes)) add(rune, ['magic']);
  }
  for (const item of Object.keys(world.bones ?? {})) add(item, ['prayer']);
  // What is only a step on the way, without any experience, is there for what comes after it.
  for (let deep = 1; deep < MOST_DEEP; deep++) {
    for (const { xp, product, materials } of recipes) {
      if (xp === 0) for (const m of materials) add(m.item, all.get(product) ?? []);
    }
  }
  known.set(world, all);
  return all;
}

/** The skills that something still trains. */
export const trainedWith = (world: World, item: string): string[] => [
  ...(trainers(world).get(item) ?? []),
];

/** Whether a guide names an item, in whatever way. */
export const namesItem = (guide: Guide, item: string) =>
  JSON.stringify(guide).includes(JSON.stringify(item));

export interface Owned {
  item: string;
  n: number;
}
export interface Stock {
  /** What no skill, quest, fight or work has a use for. */
  spare: Owned[];
  /** What a skill trains on. */
  training: (Owned & { skills: string[] })[];
}

/** What is in the bag and the bank, by whether there is still a use for it. Dearest first. */
export function holdings({ world, now, bank, needs }: Player): Stock {
  if (!world || !now) return { spare: [], training: [] };
  const done = new Set(now.quests?.done);
  const open = (world.guides ?? []).filter((g) => !done.has(g.name));
  const isKept = (item: string) =>
    item === COINS ||
    isTool(item) ||
    IN_DOSES.test(item) ||
    world.foods?.[item] !== undefined ||
    OF_USE.has(world.shelved?.(item)?.shelf ?? 'other') ||
    open.some((g) => namesItem(g, item));
  const all = Object.entries(together(bagOf(now), bank))
    .map(([item, n]) => ({ item, n: n - Math.ceil(needs[item] ?? 0) }))
    .filter((it) => it.n > 0 && it.item !== COINS)
    .map((it) => ({
      ...it,
      value: world.value(it.item) ?? 0,
      // What is worth nothing by itself, such as bones, is still a lot of work.
      worth: it.n * Math.max(1, worthOf(world, it.item)),
      skills: trainedWith(world, it.item),
    }))
    .sort((a, b) => b.worth - a.worth);
  return {
    spare: all
      .filter((it) => it.skills.length === 0 && it.value > 0 && !isKept(it.item))
      // One of each weapon and piece of armour may still be worn.
      .map(({ item, n }) => ({ item, n: world.wearables?.[item] ? n - 1 : n }))
      .filter((it) => it.n > 0),
    training: all
      .filter((it) => it.skills.length > 0)
      .map(({ item, n, skills }) => ({ item, n, skills })),
  };
}
