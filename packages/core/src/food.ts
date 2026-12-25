import type { Snapshot, World } from '@harness/protocol';
import { isFood, named } from './facts.ts';
import { bagOf, lackingTools, levelFor, timesWith, together, type Holdings } from './recipes.ts';

/** What little is known to heal, for as long as there is no knowledge pack. */
const HEALS = 3;
const MOST_KINDS = 5;

export const healsOf = (world: World | null, name: string) => world?.foods[name] ?? HEALS;

/** What there is to eat in the bank, the best first. */
export const foodIn = (world: World | null, bank: Holdings | null): [name: string, n: number][] =>
  Object.entries(bank ?? {})
    .filter(([name]) => world?.foods[name] !== undefined)
    .sort(([a], [b]) => healsOf(world, b) - healsOf(world, a));

/** Food in the bank that a name stands for, or null. */
export const findFood = (world: World | null, bank: Holdings | null, text: string) =>
  foodIn(world, bank).find(([name]) => named(text)({ name }))?.[0] ?? null;

/** What there is to eat, and what could be cooked, for whoever fights or is hurt. */
export function describeFood(world: World, s: Snapshot, bank: Holdings | null): string {
  const each = (all: [string, number][]) =>
    all.map(([name, n]) => `${name}×${n} (heals ${healsOf(world, name)})`).join(', ');
  const bag = bagOf(s);
  const carried = each(
    Object.entries(bag).filter(([name]) => s.inventory.some((i) => i.name === name && isFood(i))),
  );
  const has = together(bag, bank);
  const cookable = world.recipes
    .filter((r) => r.skill === 'cooking' && world.foods[r.product] !== undefined)
    .filter((r) => levelFor(s, r) >= r.level && lackingTools(r, has).length === 0)
    .map((r): [string, number] => [r.product, timesWith(r, has) * r.makes])
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => healsOf(world, b) - healsOf(world, a));
  return [
    `FOOD in the bag: ${carried || 'none'}`,
    `in the bank: ${bank === null ? 'not looked yet' : each(foodIn(world, bank).slice(0, MOST_KINDS)) || 'none'}`,
    ...(cookable.length > 0
      ? [`make can cook, if none burns: ${each(cookable.slice(0, MOST_KINDS))}`]
      : []),
  ].join(' · ');
}
