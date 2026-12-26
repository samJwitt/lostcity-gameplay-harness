import type { FoundPlace, NpcSeen, Snapshot, World } from '@harness/protocol';
import { distance, isFood, isTool, named } from '../facts.ts';
import { describeFood, findFood, foodIn, healsOf } from '../food.ts';
import type { Player } from '../player.ts';
import { health } from '../threats.ts';
import { doorTowards } from '../tutorial.ts';
import { bankNear, locate, traveller } from '../whereabouts.ts';
import { callSpot, lairsOf } from '../workplaces.ts';
import { useBank } from './bank.ts';
import {
  blocked,
  count,
  done,
  INVENTORY_SIZE,
  isFull,
  warnOnce,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { travelTo } from './travel.ts';
import { tally, type UntilArgs } from './until.ts';

export interface FightArgs {
  npc: string;
  /** Only those of this combat level. */
  level?: number;
  area: string | null;
  style: 'attack' | 'strength' | 'defence' | 'ranged' | 'magic';
  /** To get out of the bank. */
  food?: string | null;
  /** What to pick up. */
  loot?: string[] | null;
  /** With so many of them in the bag, no more is picked up. */
  most?: Record<string, number>;
  /** It has something to say before it dies, which ends the fight. */
  talks?: boolean;
  until: UntilArgs;
}

const AREA = 25;
const WAIT_TICKS = 50;
const FRUITLESS = 8;
/** Turns for one heap of loot, those that make room for it too. */
const MOST_LOOT = 8;
const LOOT = /^(coins|.* rune|.* arrow|uncut .*)$/i;
/** With fewer meals than this, a fight does not begin if the bank has more. */
const FEW_MEALS = 5;
/** With a bank this near, half a load is few. */
const BANK_NEAR = 20;
const HALF_LOAD = INVENTORY_SIZE / 2;
/** Before going back to the fight, the character eats until it has this much. */
const RECOVERED = 0.8;
/** With nothing left to eat, more is fetched below this. */
const HURT = 0.6;
/** Going for food this often without a kill in between leads nowhere. */
const VAIN_TRIPS = 2;
/** How a fight ends that somebody stops with words. */
export const TALKS = 'There is something to be said.';
/** Hits of this much need no food. */
const HARMLESS = 1;

/** Whether a creature is known to hit so little that it takes no food. */
export function isHarmless(world: World, npc: string): boolean {
  const hits = Object.values(world.hits[knownAs(world, npc)] ?? {});
  return hits.length > 0 && Math.max(...hits) <= HARMLESS;
}

/** The button for a way of fighting. Numbers are the game's own: 0 accurate, 1 aggressive. */
async function setStyle({ player }: Ctx, style: FightArgs['style']): Promise<void> {
  if (style === 'ranged' || style === 'magic') return;
  if (!player.now!.openTabs.includes('combat')) return;
  await player.send({ do: 'tab', tab: 'combat' });
  await player.next();
  const buttons = (player.now!.side?.buttons ?? []).filter((b) => b.kind === 'select' && b.sets);
  const last = Math.max(...buttons.map((b) => b.sets!.value));
  const value = { attack: 0, strength: 1, defence: last }[style];
  const button = buttons.find((b) => b.sets!.value === value);
  if (button) await player.send({ do: 'press', component: button.component });
  await player.next();
}

/** What the game says when something else is already fighting the character. */
const BESET = /already under attack/i;

const mealsIn = (s: Snapshot) => s.inventory.filter(isFood).length;

/** Eat the least of the food in a full bag, or drop it if nothing is there to heal. */
export async function makeRoom(player: Player): Promise<boolean> {
  const s = player.now!;
  const heals = (i: { name: string }) => healsOf(player.world, i.name);
  const [meal] = s.inventory.filter(player.isMeal).sort((a, b) => heals(a) - heals(b));
  if (!meal) return false;
  const { now = 0, level = 0 } = s.stats['hitpoints'] ?? {};
  const option = now < level ? 'Eat' : 'Drop';
  // Half a pie may be left, which is the next to go.
  const bag = (n: Snapshot) => n.inventory.map((i) => i.name).join();
  const isGone = (n: Snapshot) => bag(n) !== bag(s);
  await player.do({ do: 'interact', target: meal.id, option }, (n) => (isGone(n) ? 'Gone.' : null));
  return isGone(player.now!);
}

/** Turns that one meal may take until its place in the bag is free: a pie takes two. */
const MOST_BITES = 3;

/** Give up a meal for what is worth more, if the bag is full. False if it still is. */
export async function freeSlot(player: Player): Promise<boolean> {
  for (let i = 0; i < MOST_BITES && isFull(player.now!); i++) {
    if (!(await makeRoom(player))) break;
  }
  return !isFull(player.now!);
}

/** Pick up what is wanted. Returns whether the bag is full of loot now, without any food in it. */
async function loot(
  { player }: Ctx,
  at: { x: number; z: number },
  { loot: wanted, most = {} }: FightArgs,
): Promise<boolean> {
  const { world } = player;
  const isEnough = (name: string) => count(player.now!, name) >= (most[name] ?? Infinity);
  const isWanted = (g: { name: string }) =>
    wanted ? wanted.some((name) => named(name)(g) && !isEnough(name)) : LOOT.test(g.name);
  const isMeal = (g: { name: string }) => world?.foods[g.name] !== undefined;
  let isNews = false;
  for (let i = 0; i < MOST_LOOT; i++) {
    const s = player.now!;
    // What is added to a stack needs no room, and food is not worth giving up food for.
    const fits = (g: { name: string }) =>
      !isFull(s) || (count(s, g.name) > 0 && (world?.stacks(g.name) ?? false));
    const item = s.ground
      .filter((g) => isWanted(g) && g.steps !== null && distance(g, at) <= 2)
      .filter((g) => fits(g) || !isMeal(g))
      .sort((a, b) => Number(isMeal(a)) - Number(isMeal(b)))[0];
    if (!item) break;
    isNews = true;
    if (fits(item)) await player.do({ do: 'interact', target: item.id, option: 'Take' });
    else if (!(await makeRoom(player))) break;
  }
  return isNews && isFull(player.now!) && mealsIn(player.now!) === 0;
}

/** Eat until the character is well enough to go on, if that wastes no food. True if it ate. */
export async function recover(player: Player): Promise<boolean> {
  for (let ate = false; ; ate = true) {
    const s = player.now!;
    const { now = 0, level = 0 } = s.stats['hitpoints'] ?? {};
    const meal = s.inventory.find(player.isMeal);
    const isWaste = meal && now + healsOf(player.world, meal.name) > level;
    if (!meal || isWaste || health(s) >= RECOVERED) return ate;
    const left = mealsIn(s);
    await player.do({ do: 'interact', target: meal.id, option: 'Eat' }, (n) =>
      mealsIn(n) < left ? 'Eaten.' : null,
    );
    if (mealsIn(player.now!) === left) return ate;
  }
}

/**
 * Leave the loot in the bank, get food out of it, and eat until the character is well enough to
 * go on.
 */
async function resupply(
  ctx: Ctx,
  food: string | null,
  style: FightArgs['style'],
): Promise<SkillEnd> {
  const { player } = ctx;
  const { fighting } = ctx;
  // Not every rat on the way to the bank is worth turning round for.
  ctx.fighting = false;
  try {
    const needed = (name: string) =>
      isTool(name) ||
      (style === 'magic' && / rune$/i.test(name)) ||
      (style === 'ranged' && /( arrow| bolts| dart| knife| javelin)s?$/i.test(name));
    for (let round = 0; round < 2; round++) {
      ctx.progress(null, food ? `Fetching ${food}` : 'Banking the loot');
      const visit = await useBank(
        ctx,
        (i) => !isFood(i) && !needed(i.name),
        (holds) => {
          const room = INVENTORY_SIZE - player.now!.inventory.length;
          return food && room > 0 && holds.includes(food) ? [{ item: food, amount: room }] : [];
        },
      );
      if (visit.status !== 'done') return visit;
      const ate = await recover(player);
      // The places that this made free are filled again.
      if (!ate) break;
    }
    return done('Ready to go on.');
  } finally {
    ctx.fighting = fighting;
  }
}

/** Where to go if no place was named, or null if there is somebody here already. */
function bestLair(player: Player, npc: string): FoundPlace | null {
  const { world, now, mayEnterWilderness } = player;
  const s = now!;
  const here = s.npcs.some((n) => named(npc)(n) && n.steps !== null);
  const [best] = !here && world ? lairsOf(world, s, npc, mayEnterWilderness) : [];
  if (!world || !best) return null;
  const { x, z, level } = best;
  return { name: callSpot(world, best), x, z, level };
}

/** Said once: there is something to eat in the bank, and none of it is taken along. */
function hungry({ world, now, bank }: Player, npc: string, food?: string | null): string | null {
  const most = Math.max(0, ...Object.values(world?.hits[world && knownAs(world, npc)] ?? {}));
  if (most <= HARMLESS && health(now!) >= HURT) return null;
  if (!world || food || now!.inventory.some(isFood) || foodIn(world, bank).length === 0) {
    return null;
  }
  // From here, nobody could get any.
  if (!world.nearestBank(now!.me, traveller(now!))) return null;
  return `There is nothing to eat in the bag, and food was not set. ${describeFood(world, now!, bank)}.`;
}

/** What the model may not have known when it chose the place. */
function doubts(world: World | null, s: Snapshot, npc: string, place: FoundPlace): string | null {
  // Some only come because of a quest, and are there already.
  if (s.npcs.some(named(npc))) return null;
  const found = world?.around('npc', npc, place, AREA + 8, traveller(s));
  if (!found || found.here > 0) return null;
  const { nearest } = found;
  const where = nearest
    ? ` The nearest is at ${nearest.x},${nearest.z},${nearest.level}, near ${nearest.name}.`
    : '';
  return `No ${npc} lives within ${AREA + 8} tiles of ${place.name}.${where}`;
}

async function run(ctx: Ctx, args: FightArgs): Promise<SkillEnd> {
  const { player } = ctx;
  const { npc, style } = args;
  const start = { s: await player.state(), at: Date.now() };
  const asked = args.area ? locate(player.world, start.s, args.area)! : null;
  const doubt = warnOnce(
    player,
    `fight ${npc} at ${args.area}`,
    asked && doubts(player.world, start.s, npc, asked),
  );
  if (doubt) return doubt;
  const unfed = warnOnce(player, `fight without food`, hungry(player, npc, args.food));
  if (unfed) return unfed;

  /** The name in the bank of the food that was asked for. */
  let food: string | null = null;
  if (args.food) {
    if (player.bank === null) {
      const seen = await useBank(ctx, () => false);
      if (seen.status !== 'done') return seen;
    }
    food = findFood(player.world, player.bank, args.food);
    if (!food && mealsIn(player.now!) === 0) {
      const all = player.world ? ` ${describeFood(player.world, start.s, player.bank)}.` : '';
      return blocked(`There is no ${args.food} in the bank.${all}`);
    }
  }
  const eaten = () => food !== null && mealsIn(player.now!) === 0;
  // A meal left over from cooking is not what was asked for.
  const s = player.now!;
  const isNear = distance(bankNear(player.world, s), s.me) <= BANK_NEAR;
  const isShort = mealsIn(s) < (isNear ? HALF_LOAD : FEW_MEALS);
  if (food && isShort && (player.bank?.[food] ?? 0) > 0) {
    const fed = await resupply(ctx, food, style);
    if (fed.status !== 'done') return fed;
  }

  const goal = asked ?? bestLair(player, npc);
  if (goal) {
    const there = await travelTo(ctx, goal, asked ? 8 : 5);
    if (there.status !== 'done') return there;
  }
  const { x, z, level } = player.now!.me;
  const base = { name: 'the fighting place', x, z, level };
  ctx.fighting = true;
  await setStyle(ctx, style);
  const isCalled = named(npc);
  const isPrey = (n: NpcSeen) => isCalled(n) && n.level === (args.level ?? n.level);
  const learned = (s: Snapshot) => Object.values(s.stats).reduce((n, stat) => n + stat.xp, 0);
  let kills = 0;
  let waited = 0;
  let fruitless = 0;
  let trips = 0;
  const flights = () => [...ctx.fled.values()].reduce((n, who) => n + who.hits, 0);
  let fled = flights();
  let isLaden = false;
  /** Something else has begun a fight, and the game allows no other one until it is over. */
  let isBeset = false;
  /** Whom it fought last, and what had been learned before that. */
  let round: { id: string; before: number } | null = null;
  /** Doors that were opened to get at somebody. */
  const opened = new Set<string>();
  /** Set when a visit to the bank did not empty the bag. */
  let keepsAll = false;
  const visitBank = async (): Promise<SkillEnd | null> => {
    const visit = await resupply(ctx, food, style);
    if (visit.status !== 'done') return visit;
    keepsAll = isFull(player.now!) && mealsIn(player.now!) === 0;
    const back = await travelTo(ctx, base, 5);
    if (back.status !== 'done') return back;
    ctx.fighting = true;
    return null;
  };

  for (;;) {
    const s = player.now!;
    if (args.talks && s.dialogue) return done(TALKS);
    const { share, over } = tally(args.until, style, start, { s, at: Date.now(), count: kills });
    ctx.within = share;
    if (over) return done(`${over} ${kills} kills.`);
    ctx.progress(share, `Fighting ${npc}: ${kills} kills`);
    ctx.comesBack = food !== null && (player.bank?.[food] ?? 0) > 0;
    if (eaten() && (health(s) < HURT || flights() > fled)) {
      fled = flights();
      if (!ctx.comesBack) {
        return {
          status: 'interrupted',
          reason: `All ${food} is eaten up. ${kills} kills. ${s.stats['hitpoints']?.now} hitpoints left.`,
        };
      }
      if (++trips > VAIN_TRIPS) {
        return blocked(`${npc} is too strong: even with ${food} there was no kill for long.`);
      }
      const failed = await visitBank();
      if (failed) return failed;
      continue;
    }
    if (isLaden && !keepsAll) {
      isLaden = false;
      const failed = await visitBank();
      if (failed) return failed;
      continue;
    }
    const free = (n: NpcSeen) =>
      isPrey(n) && n.options.includes('Attack') && n.target !== 'other' && n.health !== 0;
    // Where only one may fight at a time, whoever began has to be dealt with first.
    const isRival = (n: NpcSeen) =>
      isBeset && n.target === 'me' && n.options.includes('Attack') && n.health !== 0;
    const [prey] = s.npcs
      .filter((n) => (free(n) && distance(n, base) <= AREA) || isRival(n))
      .filter((n) => n.steps !== null)
      .sort((a, b) => Number(b.target === 'me') - Number(a.target === 'me') || a.steps! - b.steps!);
    if (!prey) {
      const [shut] = s.npcs
        .filter((n) => free(n) && distance(n, base) <= AREA)
        .sort((a, b) => distance(a, s.me) - distance(b, s.me));
      const door = shut && doorTowards(s, shut);
      if (door?.act.do === 'interact' && !opened.has(door.act.target)) {
        opened.add(door.act.target);
        await player.do(door.act);
        continue;
      }
      if (waited++ >= WAIT_TICKS) return blocked(`No ${npc} can be reached here.`);
      if (distance(s.me, base) > 6) await travelTo(ctx, base, 4);
      ctx.patient = true;
      await player.next();
      ctx.patient = false;
      continue;
    }
    const isSought = isPrey(prey);
    let last: NpcSeen = prey;
    const before = learned(s);
    // The blow that killed it may have come at the end of the round before.
    const since = round?.id === prey.id ? round.before : before;
    round = { id: prey.id, before };
    const isDead = (now: Snapshot) => {
      const seen = now.npcs.find((n) => n.id === prey.id);
      if (seen) last = seen;
      return !seen || seen.health === 0;
    };
    const outcome = await player.do({ do: 'interact', target: prey.id, option: 'Attack' }, (now) =>
      isDead(now) ? 'It is dead.' : null,
    );
    isBeset = outcome.events.some((e) => e.type === 'message' && BESET.test(e.text));
    if (isBeset) continue;
    if (isDead(player.now!) && !isSought) continue;
    // Some have something to say about their death, which ends the action too.
    if (isDead(player.now!) && learned(player.now!) > since) {
      kills++;
      opened.clear();
      fruitless = waited = trips = 0;
      await player.next();
      await player.next();
      isLaden = await loot(ctx, last, args);
    } else if (learned(player.now!) === before && ++fruitless >= FRUITLESS) {
      return { status: 'stuck', reason: `Attacking ${npc} has no effect. ${outcome.reason}` };
    }
  }
}

const knownAs = (world: World, npc: string) =>
  Object.keys(world.hits).find((name) => named(npc)({ name })) ?? '';

export const fight: Skill<FightArgs> = {
  check(s, { npc, area, food }, world) {
    if (area && !locate(world, s, area)) return `Unknown place "${area}".`;
    const seen = s.npcs.find(named(npc));
    if (!seen && !area && !world?.hits[knownAs(world, npc)]) {
      return `There is no ${npc} in view, and it is not known where one lives.`;
    }
    if (seen && !seen.options.includes('Attack')) return `${npc} cannot be attacked.`;
    if (seen && seen.level > s.me.combatLevel * 2 + 5 && !food && !s.inventory.some(isFood)) {
      return `${npc} is level ${seen.level}, far above ${s.me.combatLevel}, and there is no food.`;
    }
    return null;
  },
  run,
};
