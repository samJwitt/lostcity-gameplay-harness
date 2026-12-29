import { distance, staysInBag } from '../facts.ts';
import { describeFood, findFood } from '../food.ts';
import {
  inWilderness,
  spotKey,
  type Guide,
  type GuideStep,
  type ItemSlot,
  type Snapshot,
} from '@harness/protocol';
import {
  countOf,
  describeStep,
  fightsFrom,
  halfDone,
  itemsToGet,
  lacking,
  lowOnPoints,
  strain,
  willDo,
  type QuestMemory,
} from '../quests/guide.ts';
import { clear, perform } from '../quests/perform.ts';
import { carried, type Player } from '../player.ts';
import { health } from '../threats.ts';
import { traveller } from '../whereabouts.ts';
import { useBank } from './bank.ts';
import { waysToGet } from '../trace.ts';
import { freeSlot, isHarmless, makeRoom, recover, retreat } from './fight.ts';
import { describeArmour, unarmed, wearOption } from './gear.ts';
import { casts, foeOf } from '../arms.ts';
import { fillUp, isPrayerPotion } from './prayer.ts';
import {
  blocked,
  couldRun,
  count,
  INVENTORY_SIZE,
  Interrupted,
  turnRunOn,
  warnOnce,
  type Ctx,
  type SkillEnd,
} from './skill.ts';

/** Slots to leave free for what the steps bring. */
export const SPARE = 4;
/** With fewer meals than this, more are fetched before a fight. */
const FEW_MEALS = 5;
/** With less of its hitpoints than this, the character does not go among enemies without food. */
const HURT = 0.6;
/** No farther from a bank than this, food costs no way. */
const AT_BANK = 10;
/** So many things of no use are worth a visit to a bank that is close by. */
const A_LOT = 4;

/** What a step belongs to: the guide of a quest, or a clue. */
export interface Job {
  /** What warnings about it are remembered by. */
  key: string;
  guide: Guide;
  /** The same without the steps that will not come any more. */
  left: Guide;
  /** How far it is, as the steps have it. */
  at: number[];
  memory: QuestMemory;
  /** What to eat, from the bank. */
  food: string | null;
  /** Whom the next step is about attacks already, so nobody goes for food first. */
  atOnce?: boolean;
  /** How a reason begins that speaks of the next step: "Next in the guide". */
  next: string;
}

const list = (items: Record<string, number>) =>
  Object.entries(items)
    .map(([item, n]) => (n > 1 ? `${n} ${item}` : item))
    .join(', ');

/** What is not in the bag, and how to come by it. */
function shoppingList(guide: Guide, lacks: Record<string, number>): string {
  return Object.entries(lacks)
    .map(([item, n]) => {
      const how = guide.items.find((i) => i.item === item)?.how;
      return `${n > 1 ? `${n} ` : ''}${item}${how ? ` (${how})` : ''}`;
    })
    .join('; ');
}

/** What is missing for good, so that nobody tries for it again and again. */
const lostForGood = ({ name, once }: Guide, lacks: Record<string, number>): string =>
  Object.keys(lacks)
    .filter((item) => once[item])
    .map(
      (item) =>
        ` The game gives ${item} only once: ${once[item]}. If it is lost, there is no way to get another, and ${name} cannot be finished.`,
    )
    .join('');

const isIntoWilderness = (step: GuideStep) =>
  step.do.some(({ at }) => at !== undefined && inWilderness(at));

/** Where a step is done, as far as the guide says. */
const placeOf = (step: GuideStep) => step.do.find(({ at }) => at !== undefined)?.at;

/** What a step takes. Of what it makes, some may be there already. */
function needsOf(step: GuideStep, s: Snapshot): Record<string, number> {
  const needs = step.needs ?? {};
  const [made] = step.do.flatMap((d) => (d.make ? [d.make] : []));
  const all = made === undefined ? undefined : step.done?.has?.[made];
  if (made === undefined || !all) return needs;
  const share = (lacking({ [made]: all }, s)[made] ?? 0) / all;
  return Object.fromEntries(
    Object.entries(needs).map(([item, n]) => [item, Math.ceil(n * share)] as const),
  );
}
/** Whether something attacks in this stage or a later one. */
const isRisky = (guide: Guide, at: number[]) =>
  guide.steps.some(
    ({ when, danger, meals, do: all }) =>
      Math.max(...[when.stage ?? Infinity].flat()) >= Math.min(...at) &&
      (danger !== undefined || meals !== undefined || all.some((doing) => doing.kill)),
  );

/**
 * What a visit to the bank also brings, to save the way back: what later steps take, and food for
 * the rest of the room.
 */
function takeAlong(
  player: Player,
  later: { item: string; count: number }[],
  holds: string[],
  room: number,
  food: string | null,
): { item: string; amount: number }[] {
  const takes: { item: string; amount: number }[] = [];
  let left = room;
  for (const { item, count } of later) {
    if (!holds.some(willDo(item))) continue;
    const slots = player.world?.stacks(item) ? 1 : count;
    if (slots > left) continue;
    left -= slots;
    takes.push({ item, amount: count });
  }
  const inBank = Object.fromEntries(holds.map((name) => [name, 1]));
  const meal = food === null ? null : findFood(player.world, inBank, food);
  if (meal && left > 0) takes.push({ item: meal, amount: left });
  return takes;
}

/** Get what is missing out of the bank. Returns why that is not possible, or null. */
export async function fetch(
  ctx: Ctx,
  { guide, at, memory, food, next }: Pick<Job, 'guide' | 'at' | 'memory' | 'food' | 'next'>,
  step: GuideStep,
  needs: Record<string, number>,
  wants: Record<string, number> = {},
): Promise<SkillEnd | null> {
  const { player } = ctx;
  // Where nobody gets with other things, none are taken along.
  const later = () =>
    step.light || step.bag
      ? []
      : itemsToGet(guide, at, player.now!, player.bank).filter(
          ({ item }) => !(item in needs) && !(item in wants),
        );
  const isInReach = !!player.world?.nearestBank(player.now!.me, traveller(player.now!));
  /** What only helps is asked for as far as the bank has it, and never where there is none. */
  const held = () => {
    const { bank } = player;
    if (!isInReach) return {};
    if (!bank) return wants;
    const has = (item: string) => countOf(carried(player.now!), item) + countOf(bank, item);
    const all = Object.entries(wants).map(([item, n]) => [item, Math.min(n, has(item))] as const);
    return Object.fromEntries(all.filter(([, n]) => n > 0));
  };
  const missing = () => lacking({ ...held(), ...needs }, player.now!);
  const lacks = missing();
  if (Object.keys(lacks).length === 0) return null;
  const isWorthIt = (item: string) =>
    player.bank === null || Object.entries(player.bank).some(([b, n]) => n > 0 && willDo(item)(b));
  if (Object.keys(lacks).some(isWorthIt)) {
    const isKept = isOneOf([...keepFor(guide, at), ...(memory.fare ?? [])]);
    const slots = Object.entries(lacks).reduce(
      (n, [item, k]) => n + (player.world?.stacks(item) ? 1 : k),
      0,
    );
    // Food is taken anew for a dangerous step, but then with some room left. What a step makes
    // needs a place too.
    const most = INVENTORY_SIZE - (step.danger ? SPARE : (step.room ?? (step.done?.has ? 1 : 0)));
    const isTight = player.now!.inventory.length + slots > most;
    // If that is not enough, what was brought for other steps goes too.
    const left = player.now!.inventory.filter(isKept).length;
    const brought = new Set(guide.items.filter(({ item }) => !needs[item]).map((i) => i.item));
    const isSpare = (i: ItemSlot) => !isKept(i) || (left + slots > most && brought.has(i.name));
    const isFed = isRisky(guide, at) && typeof step.light !== 'number';
    const end = await useBank(
      ctx,
      (i) => isTight && isSpare(i),
      (holds) => {
        const wanted = Object.entries(missing()).map(([item, amount]) => ({ item, amount }));
        const room = INVENTORY_SIZE - player.now!.inventory.length - slots - SPARE;
        const soon = later().filter(({ isLater }) => !isLater);
        wanted.push(...takeAlong(player, soon, holds, room, isFed ? food : null));
        const inside = player.now!.window?.items ?? [];
        return wanted.flatMap(({ item, amount }) => {
          let left = amount;
          // Of a potion, there may be some with four doses and some with three.
          return [item, ...holds.filter((name) => name !== item && willDo(item)(name))]
            .map((name) => ({ item: name, held: inside.find((i) => i.name === name)?.count ?? 0 }))
            .map(({ item: name, held }) => {
              const some = Math.min(left, held);
              left -= some;
              return { item: name, amount: some };
            })
            .filter((some) => some.amount > 0);
        });
      },
      placeOf(step),
    );
    if (end.status !== 'done') return end;
  }
  const still = missing();
  if (Object.keys(still).length === 0) return null;
  const others = later().filter((i) => i.count > i.inBank && !i.isOptional);
  const also = Object.fromEntries(others.map(({ item, count, inBank }) => [item, count - inBank]));
  const facts = Object.entries(waysToGet(player, still, placeOf(step) ?? null))
    .map(([item, ways]) => ` WAYS to get ${item} and bring it there, the quickest first: ${ways}.`)
    .join('');
  return blocked(
    `${next}: ${describeStep(step)}. That takes ${list(needs)}. Still missing, and not in the bank: ${shoppingList(guide, still)}.${facts}` +
      lostForGood(guide, still) +
      (others.length > 0 ? ` Later steps also take: ${shoppingList(guide, also)}.` : ''),
  );
}

/**
 * Everything that the steps of a guide handle from this stage on, or only a light step, and what
 * ships and tolls take on the way.
 */
export const keepFor = ({ steps }: Guide, at: number[] = [0], step?: GuideStep): string[] => [
  'Coins',
  ...(step?.light ? [step] : steps)
    .filter(({ when }) => Math.max(...[when.stage ?? Infinity].flat()) >= Math.min(...at))
    .flatMap((s) => [
      ...Object.keys(s.needs ?? {}),
      ...Object.keys(s.wants ?? {}),
      ...Object.keys(s.when.has ?? {}),
      ...Object.keys(s.done?.has ?? {}),
      ...(s.done?.any ?? []),
      ...s.do.flatMap((d) => [d.use, d.wear].filter((name) => name !== undefined)),
      ...s.do.flatMap(({ by }) => (by && 'bow' in by ? [by.bow, by.arrows] : [])),
    ]),
];

/** Whether something will do for one of these: a potion that some doses were taken of, too. */
const isOneOf = (items: string[]) => {
  const all = [...new Set(items)].map(willDo);
  return ({ name }: { name: string }) => all.some((does) => does(name));
};

/** What a way takes, if all of that are things, or null if it also takes a quest or a level. */
export function fareOf(missing: string): { item: string; amount: number }[] | null {
  // Of several things that would do, one is named, and that others would do too.
  const parts = missing
    .split(' and ')
    .map((part) => /^(\d+) (.+?)( \(or another that does it\))?$/.exec(part));
  if (parts.includes(null)) return null;
  return parts.map((part) => ({ item: part![2]!, amount: Number(part![1]) }));
}

/**
 * What the way takes, if the bank has it: coins for a ship or a toll, enough to come back too, a
 * pass, or a rope. Not if the way also takes a quest or a level.
 */
async function takeFare(ctx: Ctx, problem: string, memory: QuestMemory): Promise<boolean> {
  const { player } = ctx;
  const all = fareOf(/^The way to .*? takes (\d+ .+)\.$/.exec(problem)?.[1] ?? '');
  if (!all) return false;
  const { bank } = player;
  const has = (item: string) => count(player.now!, item);
  if (bank !== null && all.some((i) => (bank[i.item] ?? 0) + has(i.item) < i.amount)) return false;
  memory.fare = all.map(({ item }) => item);
  const end = await useBank(
    ctx,
    () => false,
    (holds) =>
      all
        .filter(({ item, amount }) => holds.includes(item) && has(item) < amount)
        .map(({ item, amount }) => ({ item, amount: item === 'Coins' ? 2 * amount : amount })),
  );
  return end.status === 'done' && all.every(({ item, amount }) => has(item) >= amount);
}

/** Some places cannot be left for the bank, or it takes more than a way to get there again. */
export function canComeBack({ world, now }: Player): boolean {
  const who = traveller(now!);
  const bank = world?.nearestBank(now!.me, who);
  return !!bank && world!.reaches(bank, now!.me, who);
}

/** Whether the way to the bank and back takes no ship or toll, whose fare a quest may need. */
function isFreeWay({ world, now }: Player): boolean {
  const who = traveller(now!);
  const poor = { ...who, items: { ...who.items, Coins: 0 } };
  const [bank, free] = [who, poor].map((w) => world?.nearestBank(now!.me, w));
  return !!bank && !!free && spotKey(bank) === spotKey(free) && world!.reaches(free, now!.me, poor);
}

function isAtBank({ world, now }: Player): boolean {
  const bank = world?.nearestBank(now!.me, traveller(now!));
  return !!bank && bank.level === now!.me.level && distance(now!.me, bank) <= AT_BANK;
}
/** Fill the bag up with food for a fight, but leave some room. None goes where weight counts. */
async function takeFood(
  ctx: Ctx,
  { food, left: guide, at, memory, next }: Job,
  step: GuideStep,
): Promise<SkillEnd | null> {
  const { laid = [], fare = [] } = memory;
  const { player } = ctx;
  const most = typeof step.light === 'number' ? step.light : null;
  const isBare = most !== null;
  const wanted = isBare ? null : food;
  if (!wanted && !isBare) return null;
  // What was taken off for the sake of the guide is worn again on the way, if it is at hand.
  const isKept = isOneOf([...keepFor(guide, at, step), ...fare, ...(step.light ? [] : laid)]);
  const isUseful = (i: ItemSlot) => isKept(i) || (!isBare && staysInBag(i.name));
  const isFar = step.danger === 'far';
  const spare = step.room ?? SPARE;
  const count = () => player.now!.inventory.filter(player.isMeal).length;
  const room = () => {
    const free = INVENTORY_SIZE - player.now!.inventory.length;
    // As many as the step itself asks for come before the free slots.
    return Math.max(free - spare, Math.min(free, (step.meals ?? 0) - count()));
  };
  const meals = count();
  const isExtra = (i: ItemSlot) =>
    !isUseful(i) && (isBare || !player.isMeal(i)) && !player.unbankable.has(i.name);
  const isOver = most === null ? step.light : player.now!.me.weight > most;
  const isHeavy = isOver && player.now!.inventory.some(isExtra);
  // Even what is soon over is not for someone who is hurt and has nothing left to eat.
  const isWeak = () => health(player.now!) < HURT && canComeBack(player);
  const few = step.meals === 0 ? (isWeak() ? 1 : 0) : (step.meals ?? FEW_MEALS);
  // What is only in the way makes room for more, where nobody comes back from for it.
  const isFull = room() <= 0 && !(isFar && player.now!.inventory.some(isExtra));
  // Nor does anyone turn back halfway into one who still has something.
  const isOnTheWay = isFar && halfDone(guide, player.now!, memory) === step;
  const isEnough = isBare || (meals >= few && !isFar) || (meals > 0 && (isFull || isOnTheWay));
  // Nobody sets out for so far a place with wounds, next to a bank full of food.
  if (!isHeavy && isEnough && !(isFar && isAtBank(player) && (await recover(player, 1)))) {
    return null;
  }
  const none = () =>
    isFar && count() === 0
      ? blocked(
          `${next} is a place that nobody comes back from for more food, with fights. There is no ${wanted} in the bag or in the bank. Name other food, or none to go without.`,
        )
      : null;
  const findIn = (bank: Record<string, number>) =>
    wanted ? findFood(player.world, bank, wanted) : null;
  if (!isHeavy && player.bank !== null && !findIn(player.bank)) return none();
  // Some places cannot be left for it, or only for good.
  if (!player.world?.nearestBank(player.now!.me, traveller(player.now!))) return null;
  const visit = () =>
    useBank(
      ctx,
      (i) => !isUseful(i),
      // On the first visit, nobody knows yet what else is in the bank.
      (holds) => {
        const later = step.light || step.bag ? [] : itemsToGet(guide, at, player.now!, player.bank);
        const soon = later.filter(({ isLater }) => !isLater);
        return takeAlong(player, soon, holds, room(), wanted);
      },
      placeOf(step),
    );
  const { hurry } = ctx;
  // Whoever has eaten all up in a fight has to get out of it first, and not to run in circles.
  ctx.hurry ||= step.danger !== undefined;
  try {
    let end = await visit();
    while (end.status === 'done' && (await recover(player, isFar ? 1 : undefined))) {
      end = await visit();
    }
    return end.status === 'done' ? none() : end;
  } finally {
    ctx.hurry = hurry;
  }
}

/**
 * Put away what was brought from earlier work and this quest has no use for, tools too, if what
 * the step brings would find no room, or if it is a lot and there is a bank right here.
 */
async function tidyUp(
  ctx: Ctx,
  { guide, memory }: Job,
  step: GuideStep,
  gets: Record<string, number>,
): Promise<SkillEnd | null> {
  const { player } = ctx;
  const isKept = isOneOf([...keepFor(guide), ...(memory.fare ?? [])]);
  const isLeft = (i: ItemSlot) =>
    !isKept(i) && !player.isMeal(i) && !player.unbankable.has(i.name) && !player.kept.has(i.name);
  const left = player.now!.inventory.filter(isLeft).length;
  if (left === 0) return null;
  const slots = Object.entries(lacking(gets, player.now!)).reduce(
    (n, [item, k]) => n + (player.world?.stacks(item) ? 1 : k),
    0,
  );
  const isTight = INVENTORY_SIZE - player.now!.inventory.length < slots;
  const isBankHere = player.now!.scenery.some(
    ({ name, steps }) => /^bank booth$/i.test(name) && steps !== null && steps <= AT_BANK,
  );
  if (!(isBankHere && left >= A_LOT) && !(isTight && isFreeWay(player))) return null;
  const end = await useBank(ctx, isLeft, [], placeOf(step));
  // Without a way to the bank, such as for want of a fare, the step has to do with less room.
  return ['done', 'blocked'].includes(end.status) ? null : end;
}

/**
 * Leave all in the bank but food, what the step and the way take, and what this quest has given.
 * Coins only go along into the Wilderness if the way takes some.
 */
async function emptyBag(
  ctx: Ctx,
  guide: Guide,
  step: GuideStep,
  { fare = [] }: QuestMemory,
): Promise<SkillEnd | null> {
  const { player } = ctx;
  const brought = new Set(guide.items.map(({ item }) => item));
  const isWild = isIntoWilderness(step);
  // Whoever is there already runs a greater risk by going back and coming again.
  if (isWild && inWilderness(player.now!.me)) return null;
  if (isWild) brought.add('Coins');
  const own = keepFor(guide).filter((item) => !brought.has(item));
  const isOwn = isOneOf([...own, ...(isWild ? fare : [])]);
  // At the bank, nothing shows that it can be eaten.
  const meals = new Set(player.now!.inventory.filter(player.isMeal).map((i) => i.name));
  const isOver = (i: ItemSlot) => !meals.has(i.name) && !isOwn(i) && !step.needs?.[i.name];
  if (!player.now!.inventory.some(isOver)) return null;
  const end = await useBank(ctx, isOver);
  return end.status === 'done' ? null : end;
}

/**
 * Leave all weapons and armour in the bank but what the step itself takes, such as clothes to hide
 * in, and remember what was worn.
 */
async function layDown(
  ctx: Ctx,
  memory: QuestMemory,
  { needs, when }: GuideStep,
): Promise<SkillEnd | null> {
  const { player } = ctx;
  const own = { ...needs, ...when.has };
  const isArms = (i: { name: string }) => player.world!.isArms(i.name) && !(i.name in own);
  for (let visit = 0; visit < 2; visit++) {
    const { worn, inventory } = player.now!;
    const arms = worn.filter(isArms).map((i) => i.name);
    if (arms.length === 0 && !inventory.some(isArms)) return null;
    // Where no way leads to a bank, such as in a cell, it has to do that nothing is worn.
    if (player.world!.nearestBank(player.now!.me, traveller(player.now!))) {
      // Things are taken off at the bank, once there is room for them.
      const crowded = inventory.length + arms.length > INVENTORY_SIZE;
      const end = await useBank(ctx, (i) => isArms(i) || (crowded && !player.kept.has(i.name)));
      if (end.status !== 'done') return end;
    } else if (arms.length === 0) return null;
    memory.laid = [...(memory.laid ?? []), ...arms];
    for (const name of arms) {
      const slot = player.now!.worn.find((i) => i.name === name);
      if (!slot || !(await freeSlot(player))) continue;
      await player.do({ do: 'interact', target: slot.id, option: 'Remove' }, (s) =>
        s.worn.some((i) => i.name === name) ? null : 'Off.',
      );
    }
  }
  return player.now!.worn.some(isArms)
    ? blocked('Not all weapons and armour could be taken off.')
    : null;
}

/** Wear again what was left in the bank, or is in the bag since then. */
async function takeUp(ctx: Ctx, memory: QuestMemory): Promise<SkillEnd | null> {
  const { player } = ctx;
  const laid = memory.laid ?? [];
  const isHere = (n: string) =>
    count(player.now!, n) > 0 || player.now!.worn.some((i) => i.name === n);
  const isKept = (n: string) => player.bank === null || (player.bank[n] ?? 0) > 0;
  const away = laid.filter((n) => !isHere(n) && isKept(n));
  // Some places cannot be left for it.
  const hasBank = () => player.world?.nearestBank(player.now!.me, traveller(player.now!));
  if (away.length > 0 && hasBank()) {
    const end = await useBank(
      ctx,
      (i) =>
        player.now!.inventory.length + away.length > INVENTORY_SIZE && !player.kept.has(i.name),
      (holds) => away.filter((n) => holds.includes(n)).map((item) => ({ item, amount: 1 })),
    );
    if (end.status !== 'done') return end;
  }
  memory.laid = undefined;
  for (const name of laid) {
    const slot = player.now!.inventory.find((i) => i.name === name);
    const option = slot && wearOption(slot);
    if (!option) continue;
    await player.do({ do: 'interact', target: slot.id, option }, (s) =>
      s.worn.some((i) => i.name === name) ? 'Worn.' : null,
    );
  }
  return null;
}
const hasMeal = (player: Player) => player.now!.inventory.some(player.isMeal);

/** Why a fight that was lost would only be lost again. */
function again({ player }: Ctx, guide: Guide): string {
  const { food, gear } = guide.requires;
  const s = player.now!;
  const advice = [
    strain(guide, s) > 0 && `${fightsFrom(guide)} (now ${s.me.combatLevel})`,
    food !== undefined && `with meals that heal ${food} or more`,
    gear !== undefined && `with weapon, shield and full armour of ${gear}`,
  ].filter(Boolean);
  const well = advice.length > 0 ? ` The fights of this quest go well ${advice.join(', ')}.` : '';
  return `The character ran away from this fight before, and still has nothing to eat with it. ${describeFood(player.world!, s, player.bank)}.${well}`;
}

/** What is missing of the weapon and armour with which a guide's fights go well, or null. */
function unready({ player }: Ctx, { requires: { gear } }: Guide): string | null {
  if (gear === undefined) return null;
  const isArms = (item: string) => player.world!.isArms(item);
  const missing = unarmed(player.now!, gear, isArms);
  if (missing.length === 0) return null;
  const say = (names: string[]) => names.join(', ') || 'nothing';
  const { worn, inventory } = player.now!;
  const carried = inventory.map((i) => i.name).filter(isArms);
  const banked = Object.keys(player.bank ?? {}).filter((n) => player.bank![n]! > 0 && isArms(n));
  return (
    `The fights of this quest go well with weapon and body armour of ${gear}, or better. The character lacks ${missing.join(' and ')} of that kind.` +
    ` Worn: ${say(worn.map((i) => i.name))}. In the bag: ${say(carried)}. In the bank: ${player.bank ? say(banked) : 'not known'}.`
  );
}

/** What there is already to wear against somebody in a step who casts spells. */
function lighter({ world, now, bank }: Player, step: GuideStep): string | null {
  const foes = step.do.flatMap(({ kill }) => (kill && foeOf(world, kill)) || []);
  const foe = foes.find(({ attacks }) => casts(attacks));
  const gear = foe && describeArmour(world!, now!, bank, foe);
  return gear
    ? `Whoever is to be fought casts spells, and other armour keeps them off better, once it is put on with equip. ${gear}.`
    : null;
}

/** What came of a step that was carried out. */
export interface Carried {
  /** Why it did not work, or null if all went as written. */
  problem: string | null;
  /** How things were right before it, with all that it takes in the bag. */
  before: Snapshot;
}

/**
 * Do one step with all that it takes: things from the bank, food, room in the bag, arms, coins for
 * the way, and leave to go where it leads. Returns what came of it, or why it was not begun or was
 * ended early. If something else had to be done first, the next step has to be worked out again.
 */
export async function carryOut(
  ctx: Ctx,
  job: Job,
  step: GuideStep,
): Promise<Carried | SkillEnd | 'again'> {
  const { player } = ctx;
  const { key, guide, left, memory, food, next } = job;
  const world = player.world!;
  const isInReach = () => world.nearestBank(player.now!.me, traveller(player.now!));
  const isHalfDone = halfDone(guide, player.now!, memory) === step;
  // What a step is meant to get may be in the bank already.
  const has = step.done?.any?.find((item) => (player.bank?.[item] ?? 0) > 0);
  const gets = { ...step.done?.has, ...(has !== undefined && { [has]: 1 }) };
  const stored = Object.fromEntries(
    Object.entries(lacking(gets, player.now!)).filter(
      ([item, n]) => (player.bank?.[item] ?? 0) >= n,
    ),
  );
  if (!isHalfDone && Object.keys(stored).length > 0 && isInReach()) {
    const end = await fetch(ctx, job, step, stored);
    return end ?? 'again';
  }
  const refused = isHalfDone
    ? null
    : await fetch(ctx, { ...job, guide: left }, step, needsOf(step, player.now!), step.wants);
  if (refused) return refused;
  if (step.arms && !isHalfDone) {
    const failed = await (step.arms === 'none' ? layDown : takeUp)(ctx, memory, step);
    if (failed) return failed;
  }
  if (step.bag === 'none' && !isHalfDone) {
    const failed = await emptyBag(ctx, guide, step, memory);
    if (failed) return failed;
  }
  if (!isHalfDone && !step.light && isInReach()) {
    const failed = await tidyUp(ctx, job, step, gets);
    if (failed) return failed;
  }
  const isFight = step.do.some(({ kill }) => kill && !isHarmless(world, kill));
  ctx.potions = guide.items.some(({ item }) => isPrayerPotion({ name: item }));
  const prayers = [...step.do.flatMap((d) => d.pray ?? []), ...(isFight ? ctx.prayers : [])];
  // Later on, only what is near the way is worth it: whoever is in the middle of a step stays there.
  if (!job.atOnce && !isHalfDone && !step.light && step.danger !== 'endure') {
    await fillUp(ctx, prayers, placeOf(step));
  }
  if (!job.atOnce && (step.light || step.danger || step.meals || isFight)) {
    const failed = await takeFood(ctx, job, step);
    if (failed) return failed;
    memory.fed = !!food && player.now!.inventory.some(player.isMeal);
  }
  if (step.rested) {
    if (step.rested === true) await recover(player, 1);
    else await retreat(ctx, (ctx.refuge = step.rested));
    if (couldRun(player.now!, 1)) await turnRunOn(player);
  }
  // Whoever is flinched does no harm, with or without food.
  const isHeld = step.do.some((d) => d.flinch);
  const isHopeless = isFight && !isHeld && memory.lost === step.id && !hasMeal(player);
  const warned = isHopeless ? warnOnce(player, `${key} ${step.id}`, again(ctx, guide)) : null;
  if (warned) return { ...warned, reason: `${describeStep(step)}: ${warned.reason}` };
  // Some places are entered without any on purpose.
  const isBare = step.light || step.arms === 'none' || !!memory.laid?.length;
  const lack = (isFight || step.danger) && !isBare ? unready(ctx, guide) : null;
  const doubt = warnOnce(player, `${key} gear: ${lack}`, lack);
  if (doubt) return { ...doubt, reason: `${describeStep(step)}: ${doubt.reason}` };
  const light = isFight && !isBare ? lighter(player, step) : null;
  const advice = warnOnce(player, `${key} against spells`, light);
  if (advice) return { ...advice, reason: `${describeStep(step)}: ${advice.reason}` };
  const free = () => INVENTORY_SIZE - player.now!.inventory.length;
  const getsSomething = Object.keys(gets).length > 0;
  const held = memory.held?.[step.id];
  if (held && getsSomething && free() === 0) await clear(player, held, gets);
  while (step.room && free() < step.room && (await makeRoom(player)));
  // What was brought can be fetched again, once it is its turn.
  if (step.room && free() < step.room && !isHalfDone) await emptyBag(ctx, guide, step, memory);
  if (step.room && free() < step.room) {
    return blocked(
      `${next}: ${describeStep(step)}. That takes ${step.room} free slots in the bag, and there are ${free()}. ${isInReach() ? 'Put away' : 'No bank is in reach, so drop'} what is not needed.`,
    );
  }
  // What is made takes the place of what it is made of.
  const makes = step.do.some((d) => d.make);
  if (!makes && getsSomething && !(await freeSlot(player))) {
    return blocked(
      `${next}: ${describeStep(step)}. The bag is full, so there is no room for ${list(gets)}. Put away what is not needed.`,
    );
  }

  // Something else was done since, so what was broken off is begun afresh.
  if (memory.open && memory.open.step !== step.id) memory.open = undefined;
  const before = player.now!;
  // Where the guide itself leads, the character may go, and nowhere else.
  const { mayEnterWilderness } = player;
  player.mayEnterWilderness ||= isIntoWilderness(step);
  const problem = await perform(ctx, step, memory)
    .catch((error: unknown) => {
      if (!isFight || !(error instanceof Interrupted) || ctx.fled.size === 0) throw error;
      memory.lost = step.id;
      const low = lowOnPoints(player.world!, [step], player.now!);
      throw low ? new Interrupted(`${error.message} ${low}`) : error;
    })
    .finally(() => {
      player.mayEnterWilderness = mayEnterWilderness;
      ctx.steadfast = false;
      ctx.refuge = null;
      ctx.prey = null;
    });
  if (problem === null && memory.lost === step.id) memory.lost = undefined;
  if (typeof problem === 'string' && (await takeFare(ctx, problem, memory))) return 'again';
  if (problem !== null && typeof problem !== 'string') {
    return { ...problem, reason: `${describeStep(step)}: ${problem.reason}` };
  }
  return { problem, before };
}
