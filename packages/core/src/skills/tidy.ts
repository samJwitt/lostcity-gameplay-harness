import { unnoted, type Guide, type ItemSlot, type Snapshot } from '@harness/protocol';
import type { Player } from '../player.ts';
import { count, type Ctx } from './skill.ts';

/** The game variable that says whether a drag in the bank swaps items, or puts one in between. */
const ARRANGES = 304;
/** How often to look again at what is still out of place, if something came in between. */
const GOES = 3;
/** As many drags as actions fit in a tick. */
const PER_TICK = 2;
/** For so many ticks the game may take to show what was done. */
const PATIENCE = 3;

/** The places of the longest run that is in order already. Those of the same rank may be mixed. */
function inOrder(ranks: number[]): Set<number> {
  /** For each length, the end of the run of that length that ends lowest. */
  const ends: number[] = [];
  const before: (number | undefined)[] = [];
  for (const [i, rank] of ranks.entries()) {
    let at = ends.findIndex((end) => ranks[end]! > rank);
    if (at < 0) at = ends.length;
    before[i] = ends[at - 1];
    ends[at] = i;
  }
  const run = new Set<number>();
  for (let i = ends.at(-1); i !== undefined; i = before[i]) run.add(i);
  return run;
}

/** Take something out of one slot and put it into another. All in between move up by one. */
export function shift<T>(slots: T[], from: number, to: number): void {
  slots.splice(to, 0, ...slots.splice(from, 1));
}

/**
 * The fewest drags that put slots in order, given the rank of what is in each. An empty slot is
 * null, and nothing is dragged there, because the game would then swap instead.
 */
export function arrange(ranks: readonly (number | null)[]): [from: number, to: number][] {
  const slots = ranks.flatMap((rank, slot) => (rank === null ? [] : [{ rank, slot }]));
  const right = inOrder(slots.map(({ rank }) => rank));
  const placed = new Set(slots.filter((_, i) => right.has(i)));
  const now: ({ rank: number; slot: number } | null)[] = ranks.map(() => null);
  for (const one of slots) now[one.slot] = one;
  const drags: [number, number][] = [];
  for (const one of slots) {
    if (placed.has(one)) continue;
    const from = now.indexOf(one);
    const last = now.findLastIndex((q) => q !== null && placed.has(q) && q.rank <= one.rank);
    // From behind it takes the place of the one after the last that comes before it.
    const to = last > from ? last : now.findIndex((q, i) => i > last && q !== null);
    placed.add(one);
    if (from === to) continue;
    shift(now, from, to);
    drags.push([from, to]);
  }
  return drags;
}

const slotOf = (i: ItemSlot) => Number(/\d+$/.exec(i.id)?.[0]);

/** Put the items of the open bank in order, or keep them so. Ends early if the bank is closed. */
export async function sortBank({ player }: Ctx, isOpen: (s: Snapshot) => boolean): Promise<void> {
  const { world } = player;
  if (!world) return;
  const items = () => player.now!.window?.items ?? [];
  /** What is in each slot. */
  const shown = () => {
    const slots: (string | null)[] = [];
    for (const i of items()) slots[slotOf(i)] = i.name;
    return Array.from(slots, (name) => name ?? null);
  };
  const ranks = new Map<string, number>();
  const rankOf = (name: string) => {
    const known = ranks.get(name) ?? world.shelved(name)?.place ?? Infinity;
    ranks.set(name, known);
    return known;
  };
  for (let go = 0; go < GOES && isOpen(player.now!); go++) {
    const between = player.now!.window!.buttons.find(
      (b) => b.sets?.variable === ARRANGES && b.sets.value === 1,
    );
    if (!between) return;
    const slots = shown();
    const drags = arrange(slots.map((name) => (name === null ? null : rankOf(name))));
    if (drags.length === 0) return;
    if (!between.on) {
      await player.send({ do: 'press', component: between.component });
      await player.next();
    }
    const [{ id }] = items() as [ItemSlot];
    const nameOf = (slot: number) => id.replace(/\d+$/, String(slot));
    for (let i = 0; i < drags.length; i += PER_TICK) {
      for (const [from, to] of drags.slice(i, i + PER_TICK)) {
        if (await player.send({ do: 'move', item: nameOf(from), onto: nameOf(to) })) break;
        shift(slots, from, to);
      }
      const isDone = () => JSON.stringify(shown()) === JSON.stringify(slots);
      await player.next();
      for (let n = 1; n < PATIENCE && isOpen(player.now!) && !isDone(); n++) await player.next();
      if (!isOpen(player.now!) || !isDone()) break;
    }
  }
}

/** Whether a guide names an item, in whatever way. */
const names = (guide: Guide, item: string) => JSON.stringify(guide).includes(JSON.stringify(item));

/**
 * Whether something can be thrown away without a loss: it is good for nothing at all, or it was
 * for a quest that is done. Whatever may still be of use is kept.
 */
export function isUnneeded(player: Player, name: string): boolean {
  const { world, now } = player;
  const item = unnoted(name);
  if (!world || !now || player.undroppable.has(item) || player.kept.has(item)) return false;
  if ((player.needs[item] ?? 0) > 0) return false;
  const done = new Set(now.quests?.done);
  const isSpent = world.guides.some((g) => done.has(g.name) && g.spent.includes(item));
  if (!isSpent && world.shelved(item)?.shelf !== 'useless') return false;
  return !world.guides.some((g) => !done.has(g.name) && names(g, item));
}

/** Drop every item of these names, two a tick. */
export async function drop({ player }: Ctx, all: string[]): Promise<void> {
  const left = () => all.reduce((n, name) => n + count(player.now!, name), 0);
  for (let round = 0; round < 3 && left() > 0; round++) {
    const slots = player.now!.inventory.filter((i) => all.includes(i.name));
    for (const [index, slot] of slots.entries()) {
      await player.send({ do: 'interact', target: slot.id, option: 'Drop' });
      if (index % 2 === 1) await player.next();
    }
    await player.next();
    await player.next();
  }
}

/** Throw away what is in the bag and nobody needs. No window may be open. */
export async function discard(ctx: Ctx): Promise<void> {
  const { player } = ctx;
  const { inventory, tutorial } = await player.state();
  if (tutorial) return;
  const all = [...new Set(inventory.map((i) => i.name))].filter((n) => isUnneeded(player, n));
  if (all.length === 0) return;
  const before = new Map(all.map((name) => [name, count(player.now!, name)]));
  ctx.progress(null, 'Dropping what nobody needs');
  await drop(ctx, all);
  for (const [name, had] of before) {
    const gone = had - count(player.now!, name);
    const item = unnoted(name);
    if (gone > 0) ctx.discarded.set(item, (ctx.discarded.get(item) ?? 0) + gone);
    // Wherever that is, it is not tried again and again.
    else player.undroppable.add(item);
  }
}
