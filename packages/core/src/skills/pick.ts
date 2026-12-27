import type { Find, GuideStep, ItemSlot, Spot, World } from '@harness/protocol';
import { distance, isFood, named } from '../facts.ts';
import type { Player } from '../player.ts';
import { freshMemory } from '../quests/guide.ts';
import { perform } from '../quests/perform.ts';
import { bagOf, together } from '../recipes.ts';
import { waysTo } from '../trace.ts';
import { locate, traveller } from '../whereabouts.ts';
import { useBank } from './bank.ts';
import type { GatherArgs } from './gather.ts';
import { blocked, count, done, INVENTORY_SIZE, isFull, type Ctx, type SkillEnd } from './skill.ts';
import { tally } from './until.ts';

/** So many at a time, so that the end is not missed by far. */
const BATCH = 5;
/** An area that is this near to where something lies means that. */
const MEANT = 3;

export const findsFor = (world: World | null, text: string): Find[] =>
  (world?.finds ?? []).filter((f) => named(text.replaceAll('_', ' '))({ name: f.item }));

/** Whether what lies there is meant, and not the rocks or trees that give the same. */
export const isMeant = (world: World | null, text: string, area: string | null): boolean => {
  const [x, z] = area?.split(',').map(Number) ?? [];
  if (x === undefined || z === undefined || Number.isNaN(x + z)) return false;
  return findsFor(world, text).some((f) => f.spots.some((s) => distance(s, { x, z }) <= MEANT));
};

/** Of all places that can be got to, the nearest where there is all that it takes. */
function choose(player: Player, finds: Find[], area: Spot | null) {
  const { world, now } = player;
  const has = together(bagOf(now!), player.bank);
  const all = finds.flatMap((find) => {
    const lacks = [...find.takes, ...find.keeps].filter((item) => !has[item]);
    return world!
      .nearest(now!.me, find.spots, traveller(now!))
      .map((at) => ({ find, at, lacks, far: area ? distance(at, area) : at.way }));
  });
  return all.sort((a, b) => a.lacks.length - b.lacks.length || a.far - b.far)[0] ?? null;
}

const stepOf = (find: Find, parts: Find['each'], at: Spot, has?: Record<string, number>) =>
  ({
    ...{ id: `get ${find.item}`, when: {} },
    do: parts.map((part) => ({ ...part, at: part.at ?? at })),
    ...(has && { done: { has } }),
  }) as unknown as GuideStep;

/**
 * Get what takes no skill: it lies about or grows, an animal gives it, or a mill makes it. It is
 * done with the same means as a step of a quest.
 */
export async function pick(ctx: Ctx, text: string, args: Omit<GatherArgs, 'resource'>) {
  const { player } = ctx;
  await player.state();
  const world = player.world!;
  const finds = findsFor(world, text);
  const { item } = finds[0]!;
  if (finds.some((f) => f.takes.length + f.keeps.length > 0) && player.bank === null) {
    const seen = await useBank(ctx, () => false);
    if (seen.status !== 'done') return seen;
  }
  const area = args.area ? locate(world, player.now!, args.area) : null;
  const best = choose(player, finds, area);
  if (!best) return blocked(`No way to a place where there is ${item} is known.`);
  const { find, at, lacks } = best;
  if (lacks.length > 0) {
    const where = lacks.map((name) => waysTo(player, name, 1, at)).join(' ');
    return blocked(`${item} takes ${lacks.join(' and ')}, which is not there. ${where}`);
  }
  const start = { s: player.now!, at: Date.now() };
  let [total, held] = [0, count(player.now!, item)];
  const got = () => {
    const now = count(player.now!, item);
    total += Math.max(0, now - held);
    held = now;
    return total;
  };
  const result = () => `Got ${got()} ${item}.`;
  for (;;) {
    const s = player.now!;
    const { share, over } = tally(args.until, '', start, { s, at: Date.now(), count: got() });
    ctx.within = share;
    ctx.progress(share, `${item}: ${total} so far`);
    if (over) return done(`${over} ${got()} ${item} in all.`);
    const wanted = Math.min(BATCH, (args.until.count ?? Infinity) - total);
    const bag = bagOf(s);
    const isShort = find.takes.some((name) => !bag[name]) || find.keeps.some((name) => !bag[name]);
    // What it takes gives its place in the bag to what comes of it.
    const isTight = isFull(s) && find.takes.length === 0;
    if (isTight && args.when_full !== 'bank') return done(`The bag is full. ${result()}`);
    if (isShort || isTight) {
      const end = await fetch(ctx, find, (args.until.count ?? Infinity) - total);
      if (end.status !== 'done') return end;
      held = count(player.now!, item);
      const has = bagOf(player.now!);
      const none = [...find.takes, ...find.keeps].filter((name) => !has[name]);
      if (none.length > 0) {
        const text = `${result()} No ${none.join(' or ')} is left.`;
        return total > 0 && args.until.count === null ? done(text) : blocked(text);
      }
      if (isFull(player.now!) && find.takes.length === 0) {
        return blocked(`The bag is full of things other than ${item}. ${result()}`);
      }
      continue;
    }
    const before = total;
    const end = await batch(ctx, find, at, wanted);
    if (typeof end !== 'string' && end !== null) return end;
    if (got() === before) return blocked(`${end ?? `No ${item} came of it.`} ${result()}`);
  }
}

/** Do it a few times, and return what went wrong, if anything did. */
async function batch(
  ctx: Ctx,
  find: Find,
  at: Spot,
  wanted: number,
): Promise<SkillEnd | string | null> {
  const { player } = ctx;
  const bag = bagOf(player.now!);
  const free = INVENTORY_SIZE - player.now!.inventory.length;
  const some = find.takes.map((name) => bag[name] ?? 0);
  const times = Math.max(1, Math.min(wanted, find.takes.length > 0 ? Infinity : free, ...some));
  const has = { [find.item]: (bag[find.item] ?? 0) + times };
  const go = (step: GuideStep) => perform(ctx, step, freshMemory(0));
  if (find.after.length === 0) return go(stepOf(find, find.each, at, has));
  for (let i = 0; i < times; i++) {
    const problem = await go(stepOf(find, find.each, at));
    if (problem) return problem;
  }
  return go(stepOf(find, find.after, at, has));
}

/** Take out of the bank what it takes, and put away what it does not. */
function fetch(ctx: Ctx, find: Find, left: number): Promise<SkillEnd> {
  const isNeeded = (i: ItemSlot) =>
    isFood(i) || i.name === 'Coins' || [...find.takes, ...find.keeps].includes(i.name);
  return useBank(
    ctx,
    (i) => !isNeeded(i) || i.name === find.item,
    () => {
      const s = ctx.player.now!;
      const bag = bagOf(s);
      const keeps = find.keeps.filter((name) => !bag[name]);
      const room = INVENTORY_SIZE - s.inventory.length - keeps.length;
      const each = Math.floor(room / Math.max(1, find.takes.length));
      return [
        ...keeps.map((name) => ({ item: name, amount: 1 })),
        ...find.takes.map((name) => ({
          ...{ item: name, amount: Math.min(each, left) - (bag[name] ?? 0) },
        })),
      ].filter(({ amount }) => amount > 0);
    },
  );
}
