import { isClueScroll } from '@harness/protocol';
import type { FoundPlace, Leaving, NpcSeen, Snapshot, Spot, World } from '@harness/protocol';
import {
  blowsWith,
  casts,
  foeOf,
  guardOf,
  isFromAfar,
  weakestTo,
  WEAPON,
  wornAt,
  type Training,
} from '../arms.ts';
import { distance, isFood, named, staysInBag } from '../facts.ts';
import { describeFood, findFood, foodIn, healsOf } from '../food.ts';
import type { Player } from '../player.ts';
import { describeAltar, prayersAsked } from '../prayers.ts';
import { bagOf, together } from '../recipes.ts';
import { health } from '../threats.ts';
import { doorTowards } from '../tutorial.ts';
import { bankNear, locate, traveller } from '../whereabouts.ts';
import { callSpot, describeLeaving, lairsOf, worthOf } from '../workplaces.ts';
import { canCastNow, describeRunes, gives, runesToBring, standsFor } from '../spells.ts';
import { betterForSpells, describeSwap, holdStaff, staffAmong } from '../staves.ts';
import { castByItself, stopCasting } from './autocast.ts';
import { useBank } from './bank.ts';
import { flinch } from './flinch.ts';
import { betterGear, describeGear, wearBest, type Against } from './gear.ts';
import { buryOne } from './pray.ts';
import {
  canPray,
  couldDrink,
  DETOUR,
  dosesIn,
  dosesOf,
  drink,
  fillUp,
  isDrained,
  isPrayerPotion,
  isPraying,
  pray,
  stopPraying,
} from './prayer.ts';
import {
  blocked,
  count,
  done,
  INVENTORY_SIZE,
  isFull,
  strikeBack,
  warnOnce,
  words,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { whereToBuy } from './shop.ts';
import { protections } from './stand.ts';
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
  /** How many meals to have in the bag, which leaves room for loot. Without it, all that fit. */
  meals?: number | null;
  /** What to pick up: names, or kinds such as "runes". Without it, a guide's fight takes USUAL. */
  loot?: string[] | null;
  /** Bury the bones that are left, there and then. */
  bury?: boolean;
  /** With so many of them in the bag, no more is picked up. */
  most?: Record<string, number>;
  /** With magic: the spells, each until it has hit. Without them, whatever is set to be cast. */
  spells?: string[] | null;
  /** With magic: the one spell to cast all the time, with its runes out of the bank. */
  spell?: string | null;
  /** The skill that `until` is about, if that is not the one of the style. */
  trains?: string;
  /** With magic: the first of these for which the level and the runes are there, all the time. */
  cast?: string[] | null;
  /** What takes the place of `cast`, by the text with which the game says so. Maybe nothing. */
  turns?: Record<string, string[]> | null;
  /** With magic or a bow: the tiles to fight from, out of reach of whoever is fought there. */
  from?: Spot[] | null;
  /** Where to wait for whoever is gone for a while. */
  refuge?: Spot | null;
  /**
   * By hand: strike and step back out of reach each time, before the other one strikes. A guide says
   * where to stand between the blows; else such places are looked for.
   */
  flinch?: Spot[] | boolean | null;
  /** The prayers to have on: the next one as soon as somebody hurts it in spite of the first. */
  pray?: string[] | null;
  /** What the model wants on, by name. Those that protect take the place of `pray` if that is not set. */
  prayers?: string[] | null;
  /** How many doses of Prayer potion it may drink. A guide's fight goes by `ctx.potions`. */
  prayer_doses?: number | null;
  /**
   * For a guide, which knows how to go on: with a bow, shoot as fast as it goes. With a bow or with
   * spells, stop when the food is eaten up, with the arrows picked up, or when the runes are used up.
   */
  forGuide?: boolean;
  /** It has something to say before it dies, which ends the fight. */
  talks?: boolean;
  /** Something else that ends the fight: what the game has said. */
  isOver?: () => boolean;
  until: UntilArgs;
}

/** What a fight has cost, and what it has not picked up. */
interface Toll {
  lost: number;
  left: Record<string, number>;
  buried: number;
  /** Meals that were not eaten for health, but gave their place to something worth more. */
  given: number;
}

const AREA = 25;
const WAIT_TICKS = 50;
/** Who has been gone for so long may be just out of sight from the edge of the area. */
const LOST_TICKS = 10;
/** A guide knows where those with its loot live, but some, such as imps, are all over the place. */
const HUNT_TICKS = 300;
const IDLE_TICKS = 5;
/** So long whoever is in view gets to come out before the character goes in. */
const DOOR_TICKS = 10;
const FRUITLESS = 8;
/** Whoever cannot be hit so often is left for another one. */
const MOST_IDLE_BLOWS = 3;
/** Whoever is killed falls, and only leaves something behind once it is gone. That takes so long. */
const FALL_TICKS = 12;
/** Whatever a drink does not help with, it is not tried more often. */
const MOST_VAIN = 3;
/** With less than this share of the points, a guide's fight has only the prayers on that it needs. */
const KEPT_POINTS = 0.5;
/** So many steps to an altar and back, in the middle of a fight, are worth it: about a minute. */
const ROUND_TRIP = 160;
/** So far from where somebody was killed its loot may lie. */
const LOOT_REACH = 2;
/** Turns for one heap of loot, those that make room for it too. */
const MOST_LOOT = 8;
/** What a quest's fight picks up where the guide does not say. */
const USUAL = /^(coins|.* rune|.* arrow|uncut .*)$/i;
/** With fewer meals than this, a fight does not begin if the bank has more. */
const FEW_MEALS = 5;
/** With a bank this near, half a load is few. */
const BANK_NEAR = 20;
const HALF_LOAD = INVENTORY_SIZE / 2;
/** Meals beyond what a load of loot takes on average, and how much more than that to reckon with. */
const SPARE_MEALS = 2;
const BAD_LUCK = 1.25;
/** Before going back to the fight, the character eats until it has this much. */
const RECOVERED = 0.8;
/** With nothing left to eat, more is fetched below this. */
const HURT = 0.6;
/** Going for food this often without a kill in between leads nowhere. */
const VAIN_TRIPS = 2;
/** How a fight ends that somebody stops with words. */
export const TALKS = 'There is something to be said.';
/** How a fight with a bow ends when nothing is left to shoot with. */
export const NO_ARROWS = 'There are no arrows left.';
export const NO_FOOD = 'The food is eaten up.';
/** And with spells, for whoever stands where nobody gets at him and had better not come out. */
export const NO_RUNES = 'There are no runes left.';
/** A spell takes this long to hit, and the next one waits for it. */
const SPELL_TICKS = 4;
/** Hits of this much need no food. */
const HARMLESS = 1;

/** Whether a creature is known to hit so little that it takes no food. */
export function isHarmless(world: World, npc: string): boolean {
  const hits = Object.values(world.hits[knownAs(world, npc)] ?? {});
  return hits.length > 0 && Math.max(...hits) <= HARMLESS;
}

/** How far spells go, and arrows from any bow. */
const SPELL_RANGE = 10;
const BOW_RANGE = 7;
/** The longest reach of a blow. */
const REACH = 2;
/** Whoever is not in sight from where the character stands is shot at from anywhere after this. */
const LURE_TICKS = 25;

/** Whether the level and the runes for a spell are there. */
export function canCast({ world, now }: Player, spell: string): boolean {
  const known = world?.spells[spell];
  return !!known && canCastNow(world, now!, known);
}

/** The tile of a creature that is nearest, as large ones cover several. */
function nearestTile({ x, z, size = 1 }: NpcSeen, to: { x: number; z: number }) {
  const within = (n: number, low: number) => Math.min(Math.max(n, low), low + size - 1);
  return { x: within(to.x, x), z: within(to.z, z) };
}

/** Whether somebody can be shot at from where the character stands. */
function isInSight({ world, now }: Player, n: NpcSeen, range: number): boolean {
  const { me } = now!;
  const near = nearestTile(n, me);
  const away = distance(near, me);
  return away > 0 && away <= range && world!.sees(me, { ...near, level: me.level });
}

/** The runes for a spell that have to be in the bag, by all that a staff does not give. */
const runesFor = ({ world, now }: Player, spell: string): string[] =>
  Object.keys(runesToBring(world, now!, world?.spells[spell]?.runes ?? {}));

/** A staff in the bank that saves runes for a spell, unless the spell wants something else held. */
function staffInBank(player: Player, spell: string, names: string[]): string | null {
  const known = player.world?.spells[spell];
  return known && known.held === undefined ? staffAmong(player, names, known.runes) : null;
}

/** Hold the staff out of the bag that saves runes for a spell, if there is one. */
async function takeStaff(player: Player, spell: string): Promise<void> {
  const known = player.world?.spells[spell];
  if (known && known.held === undefined) await holdStaff(player, known.runes);
}

/** The name of a spell for fighting, as the game writes it. */
const spellCalled = (world: World | null, text: string | null | undefined) =>
  Object.keys(world?.spells ?? {}).find((name) => name.toLowerCase() === text?.toLowerCase());

/** Go to exactly this tile, whoever is behind the character. */
async function takePost(ctx: Ctx, at: Spot): Promise<SkillEnd> {
  const { hurry } = ctx;
  ctx.hurry = true;
  try {
    return await travelTo(ctx, { ...at, name: 'the place to fight from' }, 0);
  } finally {
    ctx.hurry = hurry;
  }
}

/**
 * The number of the button for a way of fighting, or else the usual one: 0 is accurate, 1 is
 * aggressive, and the last is defensive. Some weapons have two for one skill, such as an axe that
 * can slash or crush, and then it is the one that this creature is guarded against less.
 */
function buttonFor({ player }: Ctx, { npc, level, style }: FightArgs, last: number): number {
  const { world, now } = player;
  const guard = isByHand(style) && guardOf(world, npc, level);
  const held = wornAt(now!, WEAPON)?.name ?? null;
  const best = guard && world && blowsWith(world, now!, held, guard, style as Training);
  if (best && best.button <= last) return best.button;
  return { attack: 0, strength: 1, defence: last, ranged: 1, magic: 0 }[style];
}

async function setStyle(ctx: Ctx, args: FightArgs): Promise<void> {
  const { player } = ctx;
  const { style, forGuide } = args;
  if ((style === 'ranged' || style === 'magic') && (style === 'magic') === !!forGuide) return;
  if (!player.now!.openTabs.includes('combat')) return;
  if (isByHand(style)) await stopCasting(player);
  await player.send({ do: 'tab', tab: 'combat' });
  await player.next();
  const buttons = (player.now!.side?.buttons ?? []).filter((b) => b.kind === 'select' && b.sets);
  const last = Math.max(...buttons.map((b) => b.sets!.value));
  // Spells teach defence in place of magic with the button for that, whatever is in the hand.
  if (style === 'magic' && !buttons.some((b) => b.on && b.sets!.value === last)) return;
  const value = buttonFor(ctx, args, last);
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

/** Something to shoot with, or to throw. */
const isAmmo = (i: { name: string }) =>
  / (arrow|bolt|dart|knife|javelin)s?( ?\(p\))?$|^bolts/i.test(i.name) && !/headless/i.test(i.name);

/** A bow, or what is thrown out of the hand. */
const isShooter = (i: { name: string }) => isFromAfar(i.name) && !/staff/i.test(i.name);

/** See that there is something in the quiver: from the bag, or from the ground. */
async function refill({ player }: Ctx, last: string | null): Promise<boolean> {
  const before = () => player.now!.worn.some(isAmmo);
  if (before()) return true;
  const isLast = await gather(player, last);
  const slot = player.now!.inventory.find((i) => isLast(i) && i.options.includes('Wield'));
  if (slot) {
    await player.do({ do: 'interact', target: slot.id, option: 'Wield' }, () =>
      before() ? 'Wielded.' : null,
    );
  }
  return before();
}

/** Pick up the arrows that were shot. Returns which these are. */
async function gather(player: Player, last: string | null) {
  const isLast = (i: { name: string }) => (last === null ? isAmmo(i) : i.name === last);
  for (let i = 0; i < MOST_LOOT; i++) {
    const s = player.now!;
    const [shot] = s.ground
      .filter((g) => isLast(g) && g.steps !== null)
      .sort((a, b) => a.steps! - b.steps!);
    if (!shot || (isFull(s) && count(s, shot.name) === 0)) break;
    await player.do({ do: 'interact', target: shot.id, option: 'Take' });
  }
  return isLast;
}

/** All that creatures of a name are known to leave. */
const leftBy = ({ world, now }: Player, npc: string): Leaving[] => {
  const all = (world?.lairs(now!.me, traveller(now!)) ?? []).filter(named(npc));
  const leaves = all.flatMap((lair) => lair.leaves ?? []);
  return leaves.filter((l, i) => leaves.findIndex(({ item }) => item === l.item) === i);
};

const lastWord = (name: string) => name.slice(name.lastIndexOf(' ') + 1);

/**
 * What is meant by an entry of the list: what is called so, or else all of a kind by its last word.
 * "Bones" are only these where there are any, and big ones from whoever leaves no others.
 */
function meantBy(entry: string, known: string[]): (thing: { name: string }) => boolean {
  const isIt = named(entry);
  if (known.some((name) => isIt({ name }))) return isIt;
  return (thing) => isIt(thing) || isIt({ name: lastWord(thing.name) });
}

/**
 * Said once: what is on the list and not left there, if it may only have another name. That is so
 * if nobody at all leaves it, or if it is "Unidentified herb" where a "Herb" is left. What only
 * somebody else leaves does no harm on the list.
 */
function misnamed(player: Player, { npc, loot }: FightArgs, leaves: Leaving[]): string | null {
  const { world } = player;
  if (!world || leaves.length === 0) return null;
  const names = leaves.map((l) => l.item);
  const isLeft = (is: (thing: { name: string }) => boolean) => names.some((name) => is({ name }));
  const wrong = (loot ?? []).filter((entry) => {
    if (isLeft(meantBy(entry, names))) return false;
    return world.leftBy(entry) === null || isLeft(named(lastWord(entry)));
  });
  if (wrong.length === 0) return null;
  return `${npc} is not known to leave ${wrong.join(', ')}. What it does: ${describeLeaving(world, { leaves })}.`;
}

const isLooting = ({ forGuide, loot, bury }: FightArgs) =>
  !forGuide && ((loot?.length ?? 0) > 0 || !!bury);

/** What it eats in a fight: the food that was asked for, or what is in the bag anyway. */
const fareOf = (player: Player, args: FightArgs, food: string | null): string | null =>
  food ?? (isLooting(args) ? (player.now!.inventory.find(player.isMeal)?.name ?? null) : null);

/** How many slots food and loot have once the loot is in the bank. */
const slotsFor = (player: Player, args: FightArgs): number =>
  INVENTORY_SIZE - player.now!.inventory.filter((i) => !isFood(i)).length + spoils(player, args);

/** Whether food fills the bag, so that there would be no room for anything else. */
const isStuffed = (player: Player, args: FightArgs): boolean =>
  isLooting(args) &&
  isFull(player.now!) &&
  mealsIn(player.now!) > mealsFor(player, args, fareOf(player, args, null), slotsFor(player, args));

/** Whether a fight still needs something, so that it is not left in the bank with the loot. */
function isKept(player: Player, args: Pick<FightArgs, 'npc' | 'level' | 'style' | 'prayer_doses'>) {
  const { style, prayer_doses } = args;
  const better = betterInBag(player, args);
  return ({ name }: { name: string }) =>
    staysInBag(name) ||
    better.includes(name) ||
    (!!prayer_doses && isPrayerPotion({ name })) ||
    (style === 'magic' && / rune$/i.test(name) && !gives(player.world, player.now!, name)) ||
    (style === 'ranged' && /( arrow| bolts| dart| knife| javelin)s?$/i.test(name));
}

/** How many slots of the bag hold what a visit to the bank would empty them of. */
function spoils(player: Player, args: Parameters<typeof isKept>[1]): number {
  const isNeeded = isKept(player, args);
  return player.now!.inventory.filter(
    (i) => !isFood(i) && !isNeeded(i) && !player.unbankable.has(i.name),
  ).length;
}

/**
 * How many meals to take along: as many as the bag is likely to take until it is full of loot, by
 * what the loads before it have taken, and never more than was asked for.
 */
function mealsFor(player: Player, args: FightArgs, food: string | null, slots: number): number {
  const asked = args.meals ?? INVENTORY_SIZE;
  if (!food || !isLooting(args)) return asked;
  const known = player.loads.get(args.npc.toLowerCase());
  // A slot is left for the first thing that is picked up.
  if (!known || known.slots === 0) return Math.min(asked, Math.max(1, slots - 1));
  const each = (BAD_LUCK * known.hitpoints) / known.slots / healsOf(player.world, food);
  const enough = Math.ceil((each * slots + SPARE_MEALS) / (1 + each));
  const most = Math.min(asked, Math.max(1, slots - 1));
  // A few slots may have been a stroke of luck, so what was asked for is not given up at once.
  return Math.min(most, known.slots < HALF_LOAD ? Math.max(enough, Math.ceil(most / 2)) : enough);
}

/** Pick up what is wanted. Returns whether the bag is full now and the bank can empty it. */
async function loot(
  ctx: Ctx,
  at: { x: number; z: number },
  args: FightArgs,
  /** The names of all that is known to be left there. */
  known: string[],
  toll: Toll,
): Promise<boolean> {
  const { player } = ctx;
  const { world } = player;
  const { loot: wanted, most = {}, bury, forGuide } = args;
  const isEnough = (name: string) => count(player.now!, name) >= (most[name] ?? Infinity);
  const list = (wanted ?? []).map((name) => ({
    name,
    // A guide writes names as they are.
    isMeant: forGuide ? named(name) : meantBy(name, known),
  }));
  const isListed = (g: { name: string }) =>
    wanted || !forGuide
      ? list.some(({ name, isMeant }) => isMeant(g) && !isEnough(name))
      : USUAL.test(g.name);
  const isToBury = (g: { name: string }) => !!bury && world?.bones[g.name] !== undefined;
  const isWanted = (g: { name: string }) => isToBury(g) || isListed(g);
  const isMeal = (g: { name: string }) => world?.foods[g.name] !== undefined;
  const worth = (g: { name: string; count: number }) =>
    world && !forGuide ? worthOf(world, g.name) * g.count : 0;
  /**
   * A guide needs what it names. Else a meal only gives way to what is worth more than it. What a
   * clue scroll is worth, its price does not say.
   */
  const isWorthMeal = (g: { name: string; count: number }) => {
    const prices = player
      .now!.inventory.filter(player.isMeal)
      .map((i) => world?.value(i.name) ?? 0);
    return forGuide || isClueScroll(g.name) || worth(g) > Math.min(...prices);
  };
  const passed = new Set<string>();
  let isNews = false;
  for (let i = 0; i < MOST_LOOT; i++) {
    const s = player.now!;
    // What is added to a stack needs no room, and food is not worth giving up food for.
    const fits = (g: { name: string }) =>
      !isFull(s) || (count(s, g.name) > 0 && (world?.stacks(g.name) ?? false));
    const item = s.ground
      .filter((g) => isWanted(g) && g.steps !== null && distance(g, at) <= LOOT_REACH)
      .filter((g) => fits(g) || (!isMeal(g) && !passed.has(g.id)))
      // What is buried gives its place in the bag back to the rest.
      .sort(
        (a, b) =>
          Number(isToBury(b)) - Number(isToBury(a)) ||
          Number(isMeal(a)) - Number(isMeal(b)) ||
          worth(b) - worth(a),
      )[0];
    if (!item) break;
    isNews = true;
    if (!fits(item)) {
      // What heals in full is not wasted.
      if (!forGuide && (await recover(player, 1))) continue;
      if (!isWorthMeal(item)) {
        passed.add(item.id);
        continue;
      }
      if (!(await makeRoom(player))) break;
      toll.given++;
      continue;
    }
    const before = count(s, item.name);
    await player.do({ do: 'interact', target: item.id, option: 'Take' });
    const bones = player.now!.inventory.find((i) => i.name === item.name);
    if (isToBury(item) && bones && count(player.now!, item.name) > before) {
      if ((await buryOne(ctx, bones)) === true) toll.buried++;
    }
  }
  if (!isNews || !isFull(player.now!)) return false;
  if (forGuide) return mealsIn(player.now!) === 0;
  const canEmpty = spoils(player, args) > 0 || isStuffed(player, args);
  return canEmpty && !(await recover(player, 1));
}

/** Without food, it takes so much health to leave a place where nothing hurts. */
const FIT = 0.7;

/**
 * Go back to where nothing hurts, and eat there. Without food, health comes back at one hitpoint a
 * minute, which is slow, but quicker than to do everything again after a death.
 */
export async function retreat(ctx: Ctx, to: Spot): Promise<void> {
  const { player } = ctx;
  const isThere = ({ me }: Snapshot) => me.level === to.level && distance(to, me) === 0;
  for (let i = 0; i < 3 && !isThere(player.now!); i++) {
    await player.do({ do: 'walk', x: to.x, z: to.z }, (s) => (isThere(s) ? 'Arrived.' : null));
  }
  await recover(player, 1);
  const hp = () => player.now!.stats['hitpoints']?.now ?? 0;
  const isUnfit = (s: Snapshot) => health(s) < FIT && !s.inventory.some(player.isMeal);
  for (let least = hp(); isUnfit(player.now!) && hp() >= least;) {
    least = hp();
    ctx.progress(null, 'Waiting for health to come back, as there is no food left');
    ctx.patient = true;
    await player.next();
  }
  ctx.patient = false;
}

/** Eat until so much of the health is back, if that wastes no food. True if it ate. */
export async function recover(player: Player, enough = RECOVERED): Promise<boolean> {
  for (let ate = false; ; ate = true) {
    const s = player.now!;
    const { now = 0, level = 0 } = s.stats['hitpoints'] ?? {};
    const meal = s.inventory.find(player.isMeal);
    const isWaste = meal && now + healsOf(player.world, meal.name) > level;
    if (!meal || isWaste || health(s) >= enough) return ate;
    const left = mealsIn(s);
    await player.do({ do: 'interact', target: meal.id, option: 'Eat' }, (n) =>
      mealsIn(n) < left ? 'Eaten.' : null,
    );
    if (mealsIn(player.now!) === left) return ate;
  }
}

/** Whom to be armed against in a fight. */
function againstIn({ world }: Player, { npc, level, style }: Parameters<typeof isKept>[1]) {
  const foe = foeOf(world, npc, level);
  if (!foe) return undefined;
  const { guard, attacks } = foe;
  return { guard, attacks, ...(isByHand(style) && { trains: style as Training }) } as Against;
}

/** What is in the bag and better than what is worn, which may be on for the sake of a quest. */
const betterInBag = (player: Player, args: Parameters<typeof isKept>[1]): string[] =>
  betterGear(player.world, player.now!, undefined, player.passed, againstIn(player, args)).map(
    (i) => i.name,
  );

/** The Prayer potions to get out of the bank for as many doses as are allowed, the fullest first. */
function flasksFor(player: Player, { prayer_doses }: FightArgs, holds: string[]) {
  let short = (prayer_doses ?? 0) - dosesIn(player.now!);
  return holds
    .filter((name) => isPrayerPotion({ name }))
    .sort((a, b) => dosesOf({ name: b }) - dosesOf({ name: a }))
    .flatMap((item) => {
      const doses = dosesOf({ name: item });
      const amount = Math.min(player.bank?.[item] ?? 0, Math.ceil(short / doses));
      if (amount <= 0) return [];
      short -= amount * doses;
      return [{ item, amount }];
    });
}

/**
 * Leave the loot in the bank, get food out of it, and what the spell takes: a staff that is there,
 * and the runes that it does not give, and the Prayer potions that it may drink. Eat until the character is well enough to go on.
 */
async function resupply(
  ctx: Ctx,
  food: string | null,
  args: FightArgs,
  spell: string | null = null,
): Promise<SkillEnd> {
  const { player } = ctx;
  const { fighting } = ctx;
  // Not every rat on the way to the bank is worth turning round for.
  ctx.fighting = false;
  try {
    const isNeeded = isKept(player, args);
    const fare = fareOf(player, args, food);
    const emptied = slotsFor(player, args);
    for (let round = 0; round < 2; round++) {
      ctx.progress(null, food ? `Fetching ${food}` : 'Banking the loot');
      const isTooMuch =
        fare !== null && mealsIn(player.now!) > mealsFor(player, args, fare, emptied);
      const visit = await useBank(
        ctx,
        (i) => (isFood(i) ? isTooMuch && player.isMeal(i) : !isNeeded(i)),
        (holds) => {
          const staff = spell && staffInBank(player, spell, holds);
          const runes = spell ? runesFor(player, spell) : [];
          const more = runes.filter(
            (rune) => holds.includes(rune) && !(staff && standsFor(player.world, staff, rune)),
          );
          if (staff) more.unshift(staff);
          const flasks = flasksFor(player, args, holds);
          const taken = more.length + flasks.reduce((n, { amount }) => n + amount, 0);
          // Without a food that was asked for, only what was just put in comes out again.
          const back = food ?? (isTooMuch ? fare : null);
          const room = Math.min(
            INVENTORY_SIZE - player.now!.inventory.length - taken,
            mealsFor(player, args, fare, slotsFor(player, args) - taken) - mealsIn(player.now!),
          );
          return [
            ...more.map((item) => ({ item, amount: item === staff ? 1 : null })),
            ...flasks,
            ...(back && room > 0 && holds.includes(back) ? [{ item: back, amount: room }] : []),
          ];
        },
      );
      if (visit.status !== 'done') return visit;
      if (spell) await takeStaff(player, spell);
      // The places that this made free are filled again.
      if (!(await recover(player))) break;
    }
    return done('Ready to go on.');
  } finally {
    ctx.fighting = fighting;
  }
}

/** Where to go if no place was named, or null if there is somebody here already. */
export function bestLair(player: Player, npc: string): FoundPlace | null {
  const { world, now, mayEnterWilderness } = player;
  const s = now!;
  const here = s.npcs.some((n) => named(npc)(n) && n.steps !== null);
  const [best] = !here && world ? lairsOf(world, s, npc, mayEnterWilderness) : [];
  if (!world || !best) return null;
  const { x, z, level } = best;
  return { name: callSpot(world, best), x, z, level };
}

/** Said once: there is something to eat in the bank, and none of it is taken along. */
export function hungry(
  { world, now, bank }: Player,
  npc: string,
  food?: string | null,
): string | null {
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
  // Whoever was called up lives nowhere, and is there.
  if (!found || found.here > 0 || s.npcs.some(named(npc))) return null;
  const { nearest } = found;
  const where = nearest
    ? ` The nearest is at ${nearest.x},${nearest.z},${nearest.level}, near ${nearest.name}.`
    : '';
  return `No ${npc} lives within ${AREA + 8} tiles of ${place.name}.${where}`;
}

/** Why somebody cannot be flinched where they are, and who of the same name could be. */
function noSnag({ world, now, mayEnterWilderness }: Player, foe: NpcSeen): string {
  const { name, x, z, size } = foe;
  const other = lairsOf(world!, now!, name, mayEnterWilderness).find(
    (lair) => world!.snags({ x: lair.x, z: lair.z, level: lair.level, size }).length > 0,
  );
  const where = other
    ? ` There is such a place where others live, at ${other.x},${other.z},${other.level}.`
    : ` No other ${name} is known to live near such a place.`;
  return `${name} cannot be flinched at ${x},${z}: nothing there would hold it back one step short of the character.${where}`;
}

/** The prayers for a fight: those that protect, one at a time, and those that go beside them. */
function prayersOf({ player, prayers }: Ctx, args: FightArgs) {
  const asked = prayersAsked(
    player.world,
    player.now!,
    (args.forGuide ? prayers : args.prayers) ?? [],
  );
  const { wards, boosts } = typeof asked === 'string' ? { wards: [], boosts: [] } : asked;
  return { wards: args.pray ?? wards, boosts };
}

/** However a fight ends, the prayers that were for it end too. */
async function run(ctx: Ctx, args: FightArgs): Promise<SkillEnd> {
  const { player } = ctx;
  const before = await player.state();
  const toll: Toll = { lost: 0, left: {}, buried: 0, given: 0 };
  try {
    const end = await fightOn(ctx, args, toll);
    // A guide goes by the words with which a fight ends.
    if (args.forGuide) return end;
    end.reason += describeToll(player, args, toll);
    if (args.spell) end.reason += describeSwap(before, player.now!);
    const { wards, boosts } = prayersOf(ctx, args);
    if (!isDrained(player, [...wards, ...boosts])) return end;
    const altar = player.world ? `, and ${describeAltar(player.world, player.now!)}` : '';
    return { ...end, reason: `${end.reason} The prayer points have run out${altar}.` };
  } finally {
    const { guard } = player;
    player.guard = null;
    try {
      await stopPraying(player);
      if (args.flinch) await strikeBack(player, true);
    } catch {
      // Whoever may not play any more cannot do that either, and is told so by what ended it.
    }
    player.guard = guard;
  }
}

const MOST_LEFT = 4;

/** What the model may want to know for the next time: how much food it takes, and what for. */
function describeToll(player: Player, args: FightArgs, toll: Toll): string {
  const { world } = player;
  const { food, npc } = args;
  const { lost, left, buried } = toll;
  const meal = food && Object.keys(world?.foods ?? {}).find((name) => named(food)({ name }));
  const as = meal ? `, as much as ${Math.ceil(lost / healsOf(world, meal))} ${meal} heal` : '';
  const isKnown = (player.loads.get(npc.toLowerCase())?.slots ?? 0) > 0;
  const enough =
    meal && isKnown ? mealsFor(player, { ...args, meals: null }, meal, INVENTORY_SIZE) : null;
  const value = (item: string) => world?.value(item) ?? 0;
  const all = Object.entries(left)
    .sort(([a, n], [b, m]) => value(b) * m - value(a) * n || m - n)
    .slice(0, MOST_LEFT)
    .map(([item, n]) => `${item}×${n}${value(item) > 1 ? ` (worth ${value(item)} each)` : ''}`);
  return [
    buried > 0 ? ` Buried ${buried} bones.` : '',
    lost > 0 ? ` Hits took ${lost} hitpoints in all${as}.` : '',
    enough !== null ? ` ${enough} ${meal} are enough until the bag is full of loot.` : '',
    all.length > 0 ? ` Left lying there: ${all.join(', ')}.` : '',
  ].join('');
}

/** How many of each thing lie where somebody was killed. */
function lying(s: Snapshot, at: { x: number; z: number }): Record<string, number> {
  const all: Record<string, number> = {};
  for (const g of s.ground) {
    if (distance(g, at) <= LOOT_REACH) all[g.name] = (all[g.name] ?? 0) + g.count;
  }
  return all;
}

const isByHand = (style: string) => ['attack', 'strength', 'defence'].includes(style);

async function fightOn(ctx: Ctx, args: FightArgs, toll: Toll): Promise<SkillEnd> {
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
  // To look this up takes a while, so it is done once.
  const leaves = args.forGuide ? [] : leftBy(player, npc);
  const known = leaves.map(({ item }) => item);
  const unknown = warnOnce(
    player,
    `fight ${npc} for ${args.loot?.join()}`,
    misnamed(player, args, leaves),
  );
  if (unknown) return unknown;
  const unfed = args.flinch
    ? null
    : warnOnce(player, `fight without food`, hungry(player, npc, args.food));
  if (unfed) return unfed;
  const against = againstIn(player, args);
  const isCast = casts(against?.attacks);
  const guard = against?.guard ?? null;
  // What is best in general is on already, but against spells it may be something else.
  if (isCast) await wearBest(player, against);
  const gear =
    player.world && !args.forGuide && isByHand(style) && !isHarmless(player.world, npc)
      ? describeGear(player.world, player.now!, player.bank, against)
      : null;
  const inBag = betterInBag(player, args).join(', ');
  const unarmed = warnOnce(
    player,
    // Another weapon may be the best one against who is weak to another way of fighting. And what
    // was told before is no news, but that it is in the bag now and not worn is.
    `fight in poor gear, ${(guard && weakestTo(guard)) ?? 'any'}${isCast ? ', against spells' : ''}${inBag && `, with ${inBag}`}`,
    gear &&
      `Fights go better, and with fewer hits taken, in better gear that can be had now. ${gear}.`,
  );
  if (unarmed) return unarmed;
  /** The one spell to cast all the time. */
  const bolt = args.spell ? spellCalled(player.world, args.spell)! : null;
  if (bolt && !args.forGuide) await takeStaff(player, bolt);
  const isNearBank = () =>
    distance(bankNear(player.world, player.now!), player.now!.me) <= BANK_NEAR;
  const inBank = () => bolt && staffInBank(player, bolt, Object.keys(player.bank ?? {}));
  /** A staff that is fetched, because the way to the bank is short or has to be gone anyway. */
  const coming =
    bolt && !args.forGuide && (isNearBank() || !canCast(player, bolt)) ? inBank() : null;
  const better =
    bolt && player.world && !args.forGuide
      ? betterForSpells(player.world, player.now!, player.bank, bolt, guard, coming)
      : null;
  const unready = warnOnce(player, `fight with ${bolt} as it is`, better);
  if (unready) return unready;
  const runes = () => (bolt ? runesFor(player, bolt) : []);
  const noRunes = () => {
    const has = together(bagOf(player.now!), player.bank);
    const short = runes().filter((r) => (has[r] ?? 0) < player.world!.spells[bolt!]!.runes[r]!);
    const where = short.map((r) => whereToBuy(player, r, 1)).join(' ');
    return `There are not enough runes for ${bolt}: each cast takes ${describeRunes(player.world!.spells[bolt!]!.runes)}. ${where}`;
  };
  const bankHelps = () =>
    player.bank === null || inBank() || runes().some((r) => (player.bank![r] ?? 0) > 0);
  if (bolt && (coming || !canCast(player, bolt))) {
    const fetched = bankHelps() ? await resupply(ctx, null, args, bolt) : null;
    if (fetched && fetched.status !== 'done') return fetched;
    if (!canCast(player, bolt)) return blocked(noRunes());
  }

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
  /** So many more doses of Prayer potion may be drunk. A guide lists them if its fights are worth it. */
  let doses = args.forGuide ? (ctx.potions ? Infinity : 0) : (args.prayer_doses ?? 0);
  if (args.prayer_doses && dosesIn(player.now!) === 0) {
    if (player.bank === null) {
      const seen = await useBank(ctx, () => false);
      if (seen.status !== 'done') return seen;
    }
    if (flasksFor(player, args, Object.keys(player.bank ?? {})).length === 0) {
      return blocked(
        'There is no Prayer potion in the bag or in the bank. With prayer_doses null, the fight goes without.',
      );
    }
  }
  const eaten = () => food !== null && mealsIn(player.now!) === 0;
  // A meal left over from cooking is not what was asked for.
  const s = player.now!;
  const most = args.meals ?? INVENTORY_SIZE;
  const enough = mealsFor(player, args, food, INVENTORY_SIZE);
  const isShort = mealsIn(s) < Math.min(enough, isNearBank() ? HALF_LOAD : FEW_MEALS);
  // More than was asked for takes the room of the loot.
  const isOver = mealsIn(s) > most && (isNearBank() || isFull(s));
  if (
    isStuffed(player, args) ||
    flasksFor(player, args, Object.keys(player.bank ?? {})).length > 0 ||
    (food && (isOver || (isShort && (player.bank?.[food] ?? 0) > 0)))
  ) {
    const fed = await resupply(ctx, food, args, bolt);
    // Whoever has enough to eat can do without the bank.
    if (fed.status !== 'done' && !((isOver || isStuffed(player, args)) && fed.status === 'blocked'))
      return fed;
  }

  const goal = asked ?? bestLair(player, npc);
  const { wards: warding, boosts } = prayersOf(ctx, args);
  // A guide's fight has been by an altar before it got here.
  if (!args.forGuide) await fillUp(ctx, [...warding, ...boosts], goal ?? undefined);
  if (goal) {
    const there = await travelTo(ctx, goal, asked ? 8 : 5);
    if (there.status !== 'done') return there;
  }
  const { x, z, level } = player.now!.me;
  const base = { name: 'the fighting place', x, z, level };
  let livesHere: boolean | null = null;
  ctx.fighting = true;
  ctx.prey = npc;
  await setStyle(ctx, args);
  /** Whether the game casts by itself, which it does with a staff in the hand until runes run out. */
  let isAuto = bolt !== null && (await castByItself(player, bolt));
  let failures = 0;
  const isCalled = named(npc);
  const isPrey = (n: NpcSeen) => isCalled(n) && n.level === (args.level ?? n.level);
  const isFed = mealsIn(player.now!) > 0;
  const isFromAfar = style === 'ranged' || style === 'magic';
  // Whoever strikes from afar and is gone in between is not soon killed either.
  const canLeave = isFromAfar || !!args.refuge;
  const isSpent = (s: Snapshot) =>
    !ctx.cornered && canLeave && !!args.forGuide && isFed && mealsIn(s) === 0 && health(s) < HURT;
  const learned = (s: Snapshot) => Object.values(s.stats).reduce((n, stat) => n + stat.xp, 0);
  let kills = 0;
  let waited = 0;
  let fruitless = 0;
  let trips = 0;
  const flights = () => [...ctx.fled.values()].reduce((n, who) => n + who.hits, 0);
  let fled = flights();
  let ran = fled;
  let isLaden = false;
  /** Something else has begun a fight, and the game allows no other one until it is over. */
  let isBeset = false;
  /** Whom it fought last, and what had been learned before that. */
  let round: { id: string; before: number } | null = null;
  /** Set when a visit to the bank did not empty the bag. */
  let keepsAll = false;
  /** Doors that were opened to get at somebody. */
  const opened = new Set<string>();
  let ammo: string | null = null;
  /** The spells for which there are runes, the one whose turn it is first. */
  let spells = style === 'magic' ? [...(args.spells ?? (bolt ? [bolt] : []))] : [];
  const isPost = (at: Spot | undefined, { me }: Snapshot) =>
    at !== undefined && me.x === at.x && me.z === at.z && me.level === at.level;
  let turn = { cast: args.cast ?? [], seq: -1 };
  /** Take note of what hurts them from now on. The text is soon gone from the list. */
  const takeTurn = ({ messages }: Snapshot) => {
    for (const [text, cast] of Object.entries(args.turns ?? {})) {
      const said = messages.findLast((m) => m.text.includes(text));
      if (said && said.seq > turn.seq) turn = { cast, seq: said.seq };
    }
  };
  let prayers = warding;
  let prayer = 0;
  /** No altar is near enough to go there and come back. */
  let isAltarFar = false;
  /** There was no way out, so the prayers that may help are tried, each of them once. */
  let isWalled = false;
  /** Doses that gave no points. */
  let vain = 0;
  const posts = args.from ?? [];
  let post = 0;
  let isHurt = false;
  // Against blows, the prayer is only for when somebody has got there all the same.
  const isShotAt = prayers.some((name) => !name.endsWith('Melee'));
  const isWithin = ({ me, npcs }: Snapshot, tiles: number) =>
    npcs.some((n) => isPrey(n) && distance(nearestTile(n, me), me) <= tiles);
  let wasThere = false;
  /**
   * Whoever shoots or casts spells comes no nearer than it takes for that. If hitting back has led
   * the character away from the place, there is nothing to go back for until they do.
   */
  const isHeld = (s: Snapshot) =>
    isShotAt &&
    wasThere &&
    !isWithin(s, REACH) &&
    s.npcs.some((n) => isPrey(n) && n.target === 'me');
  const postsFor = ({ x, z, size }: NpcSeen): Spot[] =>
    Array.isArray(args.flinch)
      ? args.flinch
      : (player.world?.snags({ x, z, level: player.now!.me.level, size }) ?? []);
  /** Since when the character stands there, and with how many hitpoints. */
  let stood: { at: number; hp: number } | null = null;
  /** The bag as it was when this load was begun. */
  const load = () => {
    const now = player.now!;
    const hp = now.stats['hitpoints']?.now ?? 0;
    return { hp, meals: mealsIn(now), slots: spoils(player, args), given: toll.given };
  };
  let begun = load();
  /** Remember what this load has taken, for how many meals the next ones need. */
  const learnLoad = () => {
    const fare = fareOf(player, args, food);
    if (!fare || args.forGuide) return;
    const now = load();
    const eaten = begun.meals - now.meals - (now.given - begun.given);
    const cost = eaten * healsOf(player.world, fare) + begun.hp - now.hp;
    const who = npc.toLowerCase();
    const known = player.loads.get(who) ?? { hitpoints: 0, slots: 0 };
    player.loads.set(who, {
      hitpoints: known.hitpoints + Math.max(0, cost),
      slots: known.slots + Math.max(0, now.slots - begun.slots),
    });
  };
  const visitBank = async (): Promise<SkillEnd | null> => {
    learnLoad();
    const visit = await resupply(ctx, food, { ...args, prayer_doses: doses }, bolt);
    if (visit.status !== 'done') return visit;
    await fillUp(ctx, [...prayers, ...boosts], base, DETOUR);
    // A guide's food may well fill the bag again.
    keepsAll = isFull(player.now!) && (!args.forGuide || mealsIn(player.now!) === 0);
    begun = load();
    const back = await travelTo(ctx, base, 5);
    if (back.status !== 'done') return back;
    ctx.fighting = true;
    // Another staff in the hand has to be told anew.
    isAuto = bolt !== null && (await castByItself(player, bolt));
    return null;
  };

  for (;;) {
    const s = player.now!;
    if (args.talks && s.dialogue) return done(TALKS);
    if (args.isOver?.()) return done(`It is over. ${kills} kills.`);
    const { share, over } = tally(args.until, args.trains ?? style, start, {
      s,
      at: Date.now(),
      count: kills,
    });
    ctx.within = share;
    if (over) return done(`${over} ${kills} kills.`);
    ctx.progress(share, `Fighting ${npc}: ${kills} kills`);
    const isFought = s.npcs.some((n) => n.target === 'me');
    if (!args.forGuide && !isAltarFar && !isFought && isDrained(player, [...prayers, ...boosts])) {
      isAltarFar = !(await fillUp(ctx, [...prayers, ...boosts], undefined, ROUND_TRIP));
      if (!isAltarFar) {
        const back = await travelTo(ctx, base, 5);
        if (back.status !== 'done') return back;
        ctx.fighting = true;
      }
      continue;
    }
    ctx.comesBack = food !== null && (player.bank?.[food] ?? 0) > 0;
    // After running away, whoever is best to fight then may be another one.
    if (flights() > ran) [ran, round] = [flights(), null];
    if (!ctx.cornered && eaten() && (health(s) < HURT || flights() > fled)) {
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
    if (bolt && !canCast(player, bolt)) {
      if (!bankHelps()) return done(`${kills} kills. ${noRunes()}`);
      const failed = await visitBank();
      if (failed) return failed;
      if (!canCast(player, bolt)) return done(`${kills} kills. ${noRunes()}`);
      continue;
    }
    const free = (n: NpcSeen) =>
      isPrey(n) && n.options.includes('Attack') && n.target !== 'other' && n.health !== 0;
    // Where only one may fight at a time, whoever began has to be dealt with first.
    const isRival = (n: NpcSeen) =>
      isBeset && n.target === 'me' && n.options.includes('Attack') && n.health !== 0;
    takeTurn(s);
    const casts = turn.cast.find((spell) => canCast(player, spell));
    // Nothing that it has hurts them now, but that changes again.
    const isIdle = !casts && !!args.turns;
    const range = style === 'ranged' ? BOW_RANGE : SPELL_RANGE;
    const isAfar = style === 'ranged' || casts || isIdle || spells.length > 0;
    const at = isAfar ? posts[post] : undefined;
    const hp = s.stats['hitpoints']?.now ?? 0;
    if (at) {
      // Whoever has got here all the same may not find the way to the next place.
      if (stood && isPost(at, s) && isWithin(s, 1) && hp < stood.hp) {
        post = (post + 1) % posts.length;
        stood = null;
        if (posts.length > 1) continue;
      }
      if (!isPost(at, s) && !isHeld(s)) {
        stood = null;
        // They hit it on the way there as well.
        const ward = prayers.find((name) => canPray(player, name));
        if (ward && isShotAt && s.npcs.some((n) => isPrey(n) && n.target === 'me')) {
          await pray(player, [ward]);
        }
        const there = await takePost(ctx, at);
        if (there.status !== 'done') return there;
        ctx.fighting = true;
        continue;
      }
      wasThere ||= isPost(at, s);
      stood ??= { at: s.tick, hp };
      stood.hp = hp;
    }
    // Whoever stands there waits for somebody to shoot at, but not for ever.
    const isPatient = at !== undefined && !isHeld(s) && s.tick < stood!.at + LURE_TICKS;
    const isAimable = (n: NpcSeen) => !isPatient || isInSight(player, n, range);
    // Whoever was begun with is fought to the end, unless somebody else has to be dealt with first.
    const isBegun = (n: NpcSeen) =>
      n.id === round?.id && fruitless < MOST_IDLE_BLOWS && (!isBeset || n.target === 'me');
    // For that one it is enough to see it, if it can be hit from here.
    const isShootable = (n: NpcSeen) =>
      (at ?? (isAfar && isBegun(n))) && isInSight(player, n, range);
    const first = (a: NpcSeen, b: NpcSeen, is: (n: NpcSeen) => boolean) =>
      Number(is(b)) - Number(is(a));
    const away = ({ steps }: NpcSeen) => steps ?? Infinity;
    const inReach = s.npcs
      .filter((n) => (free(n) && distance(n, base) <= AREA) || isRival(n))
      .filter((n) => isShootable(n) || (n.steps !== null && isAimable(n)))
      .sort(
        (a, b) =>
          first(a, b, isBegun) || first(a, b, (n) => n.target === 'me') || away(a) - away(b) || 0,
      );
    const prey = args.flinch
      ? inReach.find((n) => !isPrey(n) || postsFor(n).length > 0)
      : inReach[0];
    // The one that could be may come back, as it did before.
    if (!prey && inReach[0] && kills === 0) return blocked(noSnag(player, inReach[0]));
    // Points are too few to wait with.
    if (!prey && waited === IDLE_TICKS) await stopPraying(player);
    if (!prey && at) {
      if (waited++ >= WAIT_TICKS) return blocked(`No ${npc} can be shot at from here.`);
      ctx.patient = true;
      await player.next();
      ctx.patient = false;
      continue;
    }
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
      // Those that live here come back after they were killed, though some take two minutes.
      livesHere ??=
        kills > 0 ||
        (player.world?.lairs(s.me, traveller(s)) ?? []).some(
          (l) => named(npc)(l) && distance(l, base) <= AREA,
        );
      const comesBack = livesHere && !s.npcs.some(isPrey);
      const most =
        args.flinch || (args.forGuide && args.loot) || comesBack ? HUNT_TICKS : WAIT_TICKS;
      if (waited++ >= most) return blocked(`No ${npc} can be reached here.`);
      // It may have gone into a house, and a door has closed behind it.
      if (shut && waited % DOOR_TICKS === 0) {
        await travelTo(ctx, { name: npc, x: shut.x, z: shut.z, level: s.me.level }, 0);
      } else if (args.refuge) {
        if (!isPost(args.refuge, s)) await takePost(ctx, args.refuge);
        ctx.fighting = true;
      } else if (distance(s.me, base) > (waited > LOST_TICKS ? 1 : 6)) {
        await travelTo(ctx, base, waited > LOST_TICKS ? 1 : 4);
      }
      ctx.patient = true;
      await player.next();
      ctx.patient = false;
      continue;
    }
    const isSought = isPrey(prey);
    waited = 0;
    if (isSpent(s)) {
      if (style === 'ranged') await gather(player, ammo);
      return done(NO_FOOD);
    }
    if (style === 'ranged') {
      ammo = s.worn.find(isAmmo)?.name ?? ammo;
      if (!(await refill(ctx, ammo))) return done(NO_ARROWS);
    }
    if (args.spells?.length && spells.length === 0 && posts.length > 0) return done(NO_RUNES);
    if (ctx.cornered && !args.pray && !isWalled) {
      isWalled = true;
      prayers = protections(s);
    }
    const isWarded = !at || isHurt || isShotAt || isWalled;
    // Potions are hard to come by. With no way out, they may save its life.
    const mayDrink = () => doses > 0 || (isWalled && ctx.cornered !== null);
    const drained = args.forGuide || isWalled ? prayers : [...prayers, ...boosts];
    const isDry = () => isWarded && vain < MOST_VAIN && mayDrink() && couldDrink(player, drained);
    if (isDry()) {
      if (await drink(player)) doses--;
      else vain++;
      continue;
    }
    const wards = prayers.filter((name) => canPray(player, name));
    const ward = isWarded ? wards[prayer % wards.length] : undefined;
    // What a guide has the character pray for comes first, once the points get fewer.
    const { now: points = 0, level: full = 1 } = player.now!.stats['prayer'] ?? {};
    const isSaved = !!args.forGuide && prayers.length > 0 && points < full * KEPT_POINTS;
    const lit = isWarded && !isSaved ? boosts : [];
    await pray(
      player,
      ward ? [ward, ...lit] : lit,
      boosts.filter((name) => !lit.includes(name)),
    );
    let hitpoints = player.now!.stats['hitpoints']?.now ?? 0;
    if (isIdle && isSought) {
      const all = Object.values(args.turns!).flat();
      if (!all.some((spell) => canCast(player, spell))) {
        return blocked(`There are no runes left for ${all.join(', ')}.`);
      }
      ctx.patient = true;
      await player.next();
      ctx.patient = false;
      if ((player.now!.stats['hitpoints']?.now ?? 0) < hitpoints) isHurt = true;
      continue;
    }
    let last: NpcSeen = prey;
    const isFlinched = isSought && !!args.flinch;
    const before = learned(s);
    // The blow that killed it may have come at the end of the round before.
    const since = round?.id === prey.id ? round.before : before;
    round = { id: prey.id, before };
    const isDead = (now: Snapshot) => {
      const seen = now.npcs.find((n) => n.id === prey.id);
      if (seen) last = seen;
      return !seen || seen.health === 0;
    };
    // Some fade for a while, and then the game forgets that they were attacked.
    const isFaded = (now: Snapshot) =>
      now.npcs.some((n) => n.id === prey.id && !n.options.includes('Attack'));
    // The runes are for whom it was sent to fight, not for whoever comes between.
    const spell = isSought && !isAuto ? (casts ?? spells[0]) : undefined;
    const magic = (now: Snapshot) => now.stats['magic']?.xp ?? 0;
    let castAt = Infinity;
    // To draw it near, the character may have to go after it first.
    const isLured = at !== undefined && !isInSight(player, prey, range);
    if (isLured) stood = null;
    ctx.flinches = isFlinched;
    const flinched = isFlinched
      ? await flinch(ctx, prey, {
          posts: postsFor,
          isOver: (now) =>
            Boolean(args.isOver?.() || (args.talks && now.dialogue)) ||
            (ctx.comesBack && eaten() && health(now) < HURT) ||
            tally(args.until, args.trains ?? style, start, { s: now, at: Date.now(), count: kills })
              .over !== null,
          tell: ({ health: left }) =>
            ctx.progress(
              share,
              `Flinching ${npc}: ${kills} kills, ${Math.round((left ?? 1) * 100)}% of its health left`,
            ),
        })
      : null;
    if (flinched?.failed) return flinched.failed;
    const outcome = flinched
      ? { reason: '', events: flinched.events }
      : await player.do(
          spell
            ? { do: 'cast', spell, target: prey.id }
            : { do: 'interact', target: prey.id, option: 'Attack' },
          (now) => {
            if (isDead(now)) return 'It is dead.';
            if (args.isOver?.()) return 'It is over.';
            if (isFaded(now)) return 'It cannot be attacked for now.';
            if (isSpent(now)) return 'No food is left.';
            if (isDry()) return 'The prayer points run out.';
            const left = now.stats['hitpoints']?.now ?? 0;
            const isHurtNow = left < hitpoints;
            hitpoints = left;
            if (isHurtNow) isHurt = true;
            if (isHurtNow && ward && (wards.length > 1 || isWalled) && isPraying(player, ward)) {
              if (isWalled) prayers = prayers.filter((name) => name !== ward);
              else prayer++;
              return 'That prayer does not help.';
            }
            const isTooNear = isShotAt && isWithin(now, REACH);
            if (at && isSought && !isPost(at, now) && !isHeld(now) && (!isLured || isTooNear)) {
              return 'That led away from the place.';
            }
            // Without runes, the character would go on with the staff itself.
            if (isAuto && !canCast(player, bolt!)) castAt = Math.min(castAt, now.tick);
            if (isAuto) return now.tick >= castAt + SPELL_TICKS ? 'The runes are used up.' : null;
            if (!spell) return null;
            takeTurn(now);
            if (casts && !turn.cast.includes(casts)) return 'Another spell is needed now.';
            if (learned(now) > before) castAt = Math.min(castAt, now.tick);
            return now.tick >= castAt + SPELL_TICKS ? 'Cast.' : null;
          },
        );
    for (const e of outcome.events) {
      if (e.type === 'hp' && e.to < e.from) toll.lost += e.from - e.to;
    }
    if (casts && !turn.cast.includes(casts) && !isDead(player.now!)) continue;
    isBeset = outcome.events.some((e) => e.type === 'message' && BESET.test(e.text));
    if (isBeset || isFaded(player.now!)) continue;
    if (isDead(player.now!) && !isSought) continue;
    // Something has made the game forget the spell, such as another weapon in between.
    if (isAuto && learned(player.now!) > before && magic(player.now!) === magic(s)) {
      isAuto = ++failures <= MOST_VAIN && (await castByItself(player, bolt!));
    }
    if (spell) {
      const hurt = (at: Snapshot) => at.stats['hitpoints']?.xp ?? 0;
      const rest = casts ? spells : spells.slice(1);
      const said = [outcome.reason, ...words(outcome.events)].join(' ');
      if (/not have enough .*runes/i.test(said)) {
        spells = rest;
        continue;
      }
      if (!casts && hurt(player.now!) > hurt(s)) spells = [...rest, spell];
    }
    // Some have something to say about their death, which ends the action too.
    ctx.flinches = false;
    if (isDead(player.now!) && learned(player.now!) > since) {
      kills++;
      // Whoever comes back in its place may have the same number.
      round = null;
      opened.clear();
      fruitless = waited = trips = 0;
      last = await whenGone(player, last);
      // To pick something up would close what it says at its end.
      if (args.talks && player.now!.dialogue) return done(TALKS);
      isLaden = await loot(ctx, last, args, known, toll);
      const before = lying(s, last);
      for (const [item, n] of Object.entries(lying(player.now!, last))) {
        const more = n - (before[item] ?? 0);
        // Food may have been put down there, and arrows are gathered later.
        const isOwn = player.world?.foods[item] !== undefined || item === ammo;
        if (more > 0 && !isOwn) toll.left[item] = (toll.left[item] ?? 0) + more;
      }
    } else if (learned(player.now!) === before && ++fruitless >= FRUITLESS) {
      return { status: 'stuck', reason: `Attacking ${npc} has no effect. ${outcome.reason}` };
    } else if (isAway(player.now!, last) && !at && !args.refuge && distance(last, base) <= AREA) {
      // The way to it leads round something, and out of sight of it.
      await travelTo(ctx, { name: npc, x: last.x, z: last.z, level: s.me.level }, 3);
      ctx.fighting = true;
    }
  }
}

/** Wait until somebody who was killed is gone. Returns where that was. */
async function whenGone(player: Player, dead: NpcSeen): Promise<NpcSeen> {
  const lying = () => player.now!.npcs.find((n) => n.id === dead.id && n.health === 0);
  let last = lying() ?? dead;
  await player.next();
  for (let tick = 0; tick < FALL_TICKS && lying(); tick++) {
    last = lying()!;
    if (player.now!.dialogue) break;
    await player.next();
  }
  await player.next();
  return last;
}

/** Whether somebody who is alive is out of sight. */
const isAway = ({ npcs }: Snapshot, { id, health }: NpcSeen) =>
  health !== 0 && !npcs.some((n) => n.id === id);

const knownAs = (world: World, npc: string) =>
  Object.keys(world.hits).find((name) => named(npc)({ name })) ?? '';

/** Those whose names have a part of this one, with their levels: "Hill giant" is "Giant" here. */
const calledLike = (world: World, npc: string): string[] => {
  const asked = npc.toLowerCase().replace(/s$/, '').split(/\s+/);
  return Object.entries(world.hits)
    .filter(([name]) => {
      const words = name.toLowerCase().split(/\s+/);
      return words.every((w) => asked.includes(w)) || asked.every((w) => words.includes(w));
    })
    .slice(0, MOST_ALIKE)
    .map(([name, levels]) => `${name} (level ${Object.keys(levels).join(' or ')})`);
};
const MOST_ALIKE = 4;

export const fight: Skill<FightArgs> = {
  check(s, args, world) {
    const { npc, area, food, style, spell } = args;
    const prayers = world && prayersAsked(world, s, args.prayers ?? []);
    if (typeof prayers === 'string') return prayers;
    if (area && !locate(world, s, area)) return `Unknown place "${area}".`;
    const spells = [args.spells, args.cast, args.turns, args.forGuide].some(Boolean);
    if (world && style === 'magic' && !spells) {
      const name = spellCalled(world, spell);
      if (!name) {
        const known = Object.entries(world.spells).map(([n, { level }]) => `${n} (level ${level})`);
        return `${spell ? `"${spell}" is no spell for a fight` : 'To fight with magic, name the spell'}. There are: ${known.join(', ')}.`;
      }
      const level = s.stats['magic']?.now ?? 1;
      const least = world.spells[name]!.level;
      if (level < least) return `${name} needs level ${least} magic; it is ${level} now.`;
    }
    const known = world && spellCalled(world, spell);
    const wants = known && world.spells[known]!.held;
    if (style === 'magic' && wants && !s.worn.some((w) => w.name === wants)) {
      return `${known} only goes with ${wants} in the hand. Put it on with equip first.`;
    }
    if (style === 'ranged' && !args.forGuide && !s.worn.some(isShooter)) {
      return 'There is no bow in the hand, nor anything to throw. Put one on with equip first, and arrows.';
    }
    const held = s.worn.find(isShooter);
    if (held && !['ranged', 'magic'].includes(style) && !args.forGuide) {
      return `${held.name} is in the hand, which trains ranged and not ${style}. Put another weapon on with equip first.`;
    }
    const all = s.npcs.filter(named(npc));
    // One that lies dead may have the same name.
    const seen = all.find((n) => n.options.includes('Attack')) ?? all[0];
    if (!seen && !area && !world?.hits[knownAs(world, npc)]) {
      const others = world ? calledLike(world, npc) : [];
      const hint = others.length > 0 ? ` Known by a name like it: ${others.join(', ')}.` : '';
      return `There is no ${npc} in view, and it is not known where one lives.${hint}`;
    }
    if (seen && !seen.options.includes('Attack')) return `${npc} cannot be attacked.`;
    if (args.flinch && !isByHand(style)) {
      return `Only blows flinch: that goes with style attack, strength or defence, not with ${style}.`;
    }
    const isFar = seen && seen.level > s.me.combatLevel * 2 + 5;
    if (isFar && !args.flinch && !food && !s.inventory.some(isFood)) {
      return `${npc} is level ${seen.level}, far above ${s.me.combatLevel}, and there is no food.`;
    }
    return null;
  },
  run,
};
