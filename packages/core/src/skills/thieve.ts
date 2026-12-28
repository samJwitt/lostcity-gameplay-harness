import { oddsAt } from '@harness/protocol';
import type { NpcSeen, Scenery, Snapshot, Spot, Theft, Tile, World } from '@harness/protocol';
import { distance, isFood, named } from '../facts.ts';
import { describeFood, findFood, foodIn } from '../food.ts';
import { DISTURBED, type Player } from '../player.ts';
import { findTheft, namesOf } from '../methods.ts';
import { isSafe } from '../threats.ts';
import { locate } from '../whereabouts.ts';
import { AREA, callSpot, marksFor } from '../workplaces.ts';
import { useBank } from './bank.ts';
import { drop } from './tidy.ts';
import { whereToBuy } from './shop.ts';
import {
  blocked,
  count,
  done,
  INVENTORY_SIZE,
  isFull,
  warnOnce,
  words,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { travelTo } from './travel.ts';
import { tally, type UntilArgs } from './until.ts';

export interface ThieveArgs {
  target: string;
  area: string | null;
  food: string | null;
  when_full: 'bank' | 'drop' | 'stop';
  until: UntilArgs;
}

const NO_PACK = 'What can be stolen is not known yet, because the knowledge pack is being built.';
/** Tries in a row of which nothing came, neither a theft nor being caught. */
const FRUITLESS = 10;
/** The game allows no theft for so long after a blow. */
const FIGHT_TICKS = 10;
/** A stall is watched by whoever is this near and has it in sight. */
const WATCH = 5;
/** Guards walk about, so they are given a wider berth. */
const ROAM = 2;
/** How far from a stall somebody may stand to steal from it. Large ones are two tiles wide. */
const REACH = 2;
/** How long to wait for a guard to go, or for somebody to come by. */
const WAIT_TICKS = 100;
/** Guards on their rounds take longer. */
const WATCHED_TICKS = 300;
/** Being caught so often more must leave the character alive. */
const SPARE = 2;
/** Fewer meals than this are filled up before going to work. */
const FEW_MEALS = 5;

/** Whether nobody who minds has this tile in sight. */
function isUnwatched(world: World, s: Snapshot, t: Theft, at: Spot): boolean {
  const far = (n: NpcSeen) =>
    t.guards.includes(n.name) ? WATCH + ROAM : t.owner === n.name ? WATCH : -1;
  return !s.npcs.some(
    (n) => distance(n, at) <= far(n) && world.sees({ ...n, level: at.level }, at),
  );
}

/** Who and what can be stolen from here, the nearest first. */
function targets(s: Snapshot, t: Theft, base: Tile): (NpcSeen | Scenery)[] {
  const has = ({ options }: { options: string[] }) =>
    options.some((o) => o.toLowerCase() === t.option.toLowerCase());
  return [...(t.kind === 'pocket' ? s.npcs : s.scenery)]
    .filter((e) => t.kinds.includes(e.kind) && has(e) && e.steps !== null)
    .filter((e) => distance(e, base) <= AREA && isSafe(s, e))
    .sort((a, b) => a.steps! - b.steps!);
}

/** Where to steal from a stall without being seen, the nearest first. */
function hidingPlaces(world: World, s: Snapshot, t: Theft, stall: Tile, bad: Set<string>): Spot[] {
  const { level } = s.me;
  const all: Spot[] = [];
  for (let x = stall.x - REACH; x <= stall.x + REACH; x++) {
    for (let z = stall.z - REACH; z <= stall.z + REACH; z++) all.push({ x, z, level });
  }
  return all
    .filter((at) => !bad.has(`${at.x},${at.z}`) && isUnwatched(world, s, t, at))
    .sort((a, b) => distance(a, s.me) - distance(b, s.me));
}

/** Food out of the bank, if there is any, and the loot into it. */
function restock(ctx: Ctx, t: Theft, food: string | null): Promise<SkillEnd> {
  return useBank(
    ctx,
    (i) => !isFood(i) && !t.needs.some((n) => named(n)(i)),
    (holds) => {
      const s = ctx.player.now!;
      const lacks = t.needs.filter((n) => !s.inventory.some(named(n)) && holds.includes(n));
      const room = INVENTORY_SIZE - s.inventory.length - lacks.length - 2;
      return [
        ...lacks.map((item) => ({ item, amount: 1 })),
        ...(food && room > 0 && holds.includes(food) ? [{ item: food, amount: room }] : []),
      ];
    },
  );
}

const meals = (player: Player) => player.now!.inventory.filter(player.isMeal).length;
/** Eat at once, even if some of it is wasted: the next blow would be too much. */
async function eat(player: Player): Promise<boolean> {
  const meal = player.now!.inventory.find(player.isMeal);
  if (!meal) return false;
  const before = hp(player.now!);
  await player.do({ do: 'interact', target: meal.id, option: 'Eat' }, (s) =>
    hp(s) > before ? 'Eaten.' : null,
  );
  return hp(player.now!) > before;
}
const hp = (s: Snapshot) => s.stats['hitpoints']?.now ?? 0;

/** Said once: whoever is caught is hurt, and there is nothing against that. */
function hungry({ world, now, bank }: Player, t: Theft, food: string | null): string | null {
  if (!t.odds || food || !world || now!.inventory.some(isFood)) return null;
  if (foodIn(world, bank).length === 0) return null;
  const caught = Math.round(100 * (1 - oddsAt(t.odds, now!.stats['thieving']?.now ?? 1)));
  return `${caught}% of the tries at ${t.name} fail and take ${t.hurts} hitpoints each, there is nothing to eat in the bag, and food was not set. ${describeFood(world, now!, bank)}.`;
}

/** Said once: nothing of the kind is known where the model wants to go, but somewhere else. */
function elsewhere(world: World, s: Snapshot, t: Theft, asked: Spot, best?: Spot): string | null {
  const isNear = (at: Spot) => at.level === asked.level && distance(at, asked) <= AREA + ROAM;
  if (!best || targets(s, t, asked).length > 0 || marksFor(world, s, t).some(isNear)) return null;
  const { x, z, level } = best;
  return `There is no ${t.name} near ${asked.x},${asked.z}. The best place for it is ${x},${z}${level > 0 ? `,${level}` : ''} (${callSpot(world, best)}), which area null takes.`;
}

async function run(ctx: Ctx, args: ThieveArgs): Promise<SkillEnd> {
  const { player } = ctx;
  const { until } = args;
  const world = player.world!;
  const t = findTheft(world, args.target)!;
  const start = { s: await player.state(), at: Date.now() };
  const unfed = warnOnce(player, `steal from ${t.name} without food`, hungry(player, t, args.food));
  if (unfed) return unfed;

  const asked = args.area ? locate(world, start.s, args.area)! : null;
  const [best] = marksFor(world, start.s, t, args.when_full === 'bank');
  const astray = warnOnce(
    player,
    `steal from ${t.name} at ${args.area}`,
    asked && elsewhere(world, start.s, t, asked, best),
  );
  if (astray) return astray;
  const site = asked ?? (best && { ...best, name: callSpot(world, best) });
  if (!site && targets(start.s, t, start.s.me).length === 0) {
    return blocked(`No ${t.name} that can be got to is known.`);
  }
  const base = site ?? { ...start.s.me, name: 'here' };

  if (player.bank === null && args.food) {
    const seen = await useBank(ctx, () => false);
    if (seen.status !== 'done') return seen;
  }
  const food = args.food && findFood(world, player.bank, args.food);
  if (args.food && !food && meals(player) === 0) {
    return blocked(
      `There is no ${args.food} in the bank. ${describeFood(world, start.s, player.bank)}.`,
    );
  }
  const has = (need: string) => player.now!.inventory.some(named(need));
  const lacks = () => t.needs.filter((need) => !has(need));
  if ((food && meals(player) < FEW_MEALS) || lacks().length > 0) {
    const ready = await restock(ctx, t, food);
    if (ready.status !== 'done') return ready;
    const [missing] = lacks();
    if (missing) {
      return blocked(
        `${t.name} takes a ${missing}, which is neither in the bag nor in the bank. ${whereToBuy(player, missing, 1)}`,
      );
    }
  }

  const xp = () => player.now!.stats['thieving']?.xp ?? 0;
  const loot = Object.keys(t.gives);
  const held = () => Object.fromEntries(loot.map((item) => [item, count(player.now!, item)]));
  const got: Record<string, number> = {};
  const kept = held();
  /** Counts what comes into the bag, however much of it is eaten, dropped or banked. */
  const look = () => {
    const now = held();
    for (const item of loot) {
      const more = now[item]! - kept[item]!;
      if (more > 0) got[item] = (got[item] ?? 0) + more;
      kept[item] = now[item]!;
    }
  };
  let [stolen, caught, fruitless, waited, last] = [0, 0, 0, 0, xp()];
  /** From where nothing came of it, for a while, and where nobody can stand at all. */
  const bad = new Set<string>();
  const walled = new Set<string>();
  const result = () => {
    const what = Object.entries(got).map(([item, n]) => `${item}×${n}`);
    return `Stole ${stolen} times from ${t.name}, caught ${caught} times${what.length > 0 ? `: ${what.join(', ')}` : ''}.`;
  };
  const rest = async (ticks: number) => {
    ctx.patient = true;
    for (let i = 0; i < ticks; i++) await player.next();
    ctx.patient = false;
  };

  for (;;) {
    const s = player.now!;
    look();
    const { share, over } = tally(until, 'thieving', start, { s, at: Date.now(), count: stolen });
    ctx.within = share;
    if (over) return done(`${over} ${result()}`);
    ctx.progress(share, `${t.name}: ${stolen} so far`);

    if (t.hurts > 0 && hp(s) <= SPARE * t.hurts + 1) {
      if (await eat(player)) continue;
      if (!food || (player.bank?.[food] ?? 0) === 0) {
        return {
          status: 'interrupted',
          reason: `${hp(s)} hitpoints left and nothing to eat, and each time it is caught costs ${t.hurts}. ${result()} ${describeFood(world, s, player.bank)}.`,
        };
      }
      const fed = await restock(ctx, t, food);
      if (fed.status !== 'done') return fed;
      Object.assign(kept, held());
      if (meals(player) === 0) return blocked(`No ${food} came out of the bank. ${result()}`);
      continue;
    }
    if (isFull(s)) {
      if (args.when_full === 'stop') return done(`The bag is full. ${result()}`);
      if (args.when_full === 'drop') {
        await drop(
          ctx,
          loot.filter((item) => item !== 'Coins'),
        );
      } else {
        const banked = await restock(ctx, t, food);
        if (banked.status !== 'done') return banked;
      }
      Object.assign(kept, held());
      if (isFull(player.now!)) return blocked(`The bag is full of other things. ${result()}`);
      continue;
    }

    const [target] = targets(s, t, base);
    if (!target) {
      if (s.me.level !== base.level || distance(s.me, base) > 5) {
        const there = await travelTo(ctx, base, 3);
        if (there.status !== 'done') return there;
      } else if (waited++ < WAIT_TICKS) {
        ctx.progress(share, `Waiting for ${t.name}`);
        await rest(1);
      } else return blocked(`There is no ${t.name} to steal from near ${base.name}. ${result()}`);
      continue;
    }
    // Whoever minds must not see it, so it is done from a tile that was looked at, not on the way.
    const isWatched = t.guards.length > 0 || t.owner !== null;
    const isClose = distance(s.me, target) <= REACH && !bad.has(`${s.me.x},${s.me.z}`);
    if (t.kind === 'stall' && isWatched && !(isClose && isUnwatched(world, s, t, s.me))) {
      const [spot] = hidingPlaces(world, s, t, target, new Set([...bad, ...walled]));
      if (!spot || distance(spot, s.me) === 0) {
        if (waited++ >= WATCHED_TICKS) {
          return blocked(
            `${[...t.guards, t.owner].filter(Boolean).join(' or ')} always has ${t.name} in sight. ${result()}`,
          );
        }
        ctx.progress(share, `Waiting until nobody looks at ${t.name}`);
        if (waited % WATCH === 0) bad.clear();
        await rest(1);
        continue;
      }
      const isThere = (now: Snapshot) => distance(now.me, spot) === 0;
      const went = await player.do({ do: 'walk', x: spot.x, z: spot.z }, (now) =>
        isThere(now) ? 'Arrived.' : null,
      );
      if (went.reason !== DISTURBED && !isThere(player.now!)) walled.add(`${spot.x},${spot.z}`);
      waited++;
      continue;
    }

    const before = { hp: hp(s), xp: xp() };
    const heard: string[] = [];
    const outcome = await player.do(
      { do: 'interact', target: target.id, option: t.option },
      (_, news) => {
        heard.push(...words(news));
        if (heard.some((h) => /been stunned/i.test(h))) return 'Caught.';
        return xp() > before.xp ? 'Stolen.' : null;
      },
    );
    const level = player.now!.stats['thieving']?.level ?? 1;
    if (xp() > last) {
      last = xp();
      stolen++;
      fruitless = waited = 0;
    } else if (heard.some((h) => /been stunned/i.test(h))) {
      caught++;
      fruitless = waited = 0;
      await rest(t.stun);
    } else if (heard.some((h) => /combat/i.test(h))) {
      await rest(FIGHT_TICKS);
      fruitless++;
    } else if (outcome.reason !== DISTURBED) {
      fruitless++;
      const { me } = player.now!;
      if (t.kind === 'stall') bad.add(`${me.x},${me.z}`);
    }
    if (fruitless >= FRUITLESS) {
      const why = [outcome.reason, ...heard].filter(Boolean).at(-1) ?? 'Nothing happens.';
      return { status: 'stuck', reason: `${FRUITLESS} tries came to nothing: ${why} ${result()}` };
    }
    if (level < t.level) return blocked(`${t.name} needs level ${t.level} thieving.`);
  }
}

export const thieve: Skill<ThieveArgs> = {
  check(s, { target, area }, world) {
    if (!world) return NO_PACK;
    const t = findTheft(world, target);
    if (!t) return `Nothing can be stolen from "${target}". What can: ${namesOf(world.thefts)}.`;
    const level = s.stats['thieving']?.level ?? 1;
    if (level < t.level) return `${t.name} needs level ${t.level} thieving; it is ${level} now.`;
    if (t.quest && s.quests && !s.quests.done.includes(t.quest)) {
      return `${t.name} lets nobody near who has not done ${t.quest}.`;
    }
    if (area && !locate(world, s, area)) return `Unknown place "${area}".`;
    return null;
  },
  run,
};
