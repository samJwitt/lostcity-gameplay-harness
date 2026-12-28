import { distance, isTool } from '../facts.ts';
import { describeFood, findFood } from '../food.ts';
import {
  inWilderness,
  spotKey,
  type Guide,
  type GuideStep,
  type ItemSlot,
  type QuestFacts,
  type Snapshot,
  type World,
} from '@harness/protocol';
import {
  countOf,
  describeStep,
  fightsFrom,
  findQuest,
  forget,
  freshMemory,
  guideFor,
  halfDone,
  holds,
  itemsToGet,
  lacking,
  leftOf,
  listen,
  lowOnPoints,
  nextStep,
  strain,
  subjects,
  unmet,
  willDo,
  type QuestMemory,
} from '../quests/guide.ts';
import { clear, finishTalk, perform, shakeOff } from '../quests/perform.ts';
import { stageOf, type Stage } from '../quests/stage.ts';
import { carried, type Player } from '../player.ts';
import { health, isAttacker } from '../threats.ts';
import { traveller } from '../whereabouts.ts';
import { useBank } from './bank.ts';
import { waysToGet } from '../trace.ts';
import { freeSlot, isHarmless, makeRoom, recover, retreat } from './fight.ts';
import { unarmed, wearOption } from './gear.ts';
import {
  blocked,
  closeWindow,
  couldRun,
  count,
  done,
  INVENTORY_SIZE,
  Interrupted,
  turnRunOn,
  warnOnce,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';

/** After this many failures the model gets all that is known, and works it out by itself. */
const GIVE_UP = 2;
/** No quest has more steps than this without anything that has to be brought. */
const MOST_STEPS = 200;
const READINGS = 3;
const PAUSE_TICKS = 4;
const MOST_SCRIPT = 2500;
/** Slots to leave free for what the steps bring. */
const SPARE = 4;
/** With fewer meals than this, more are fetched before a fight. */
const FEW_MEALS = 5;
/** With less of its hitpoints than this, the character does not go among enemies without food. */
const HURT = 0.6;
/** No farther from a bank than this, food costs no way. */
const AT_BANK = 10;
/** So many things of no use are worth a visit to a bank that is close by. */
const A_LOT = 4;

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

/** Everything that helps to work out a step without the guide. */
function handOver(world: World, quest: QuestFacts, step: GuideStep, why: string): string {
  const about = subjects(step).find((name) => world.script(quest.key, name) !== null);
  const script = about ? world.script(quest.key, about) : null;
  return [
    `Step "${step.id}" of the guide for ${quest.name} has failed ${step.tries ?? GIVE_UP} times: ${why}`,
    `The guide says: ${describeStep(step)}. Work it out with the other tools, then ask for quest_step again.`,
    ...(script ? [`From the game's script for ${about}: ${script.slice(0, MOST_SCRIPT)}`] : []),
  ].join('\n');
}

/** Whoever strikes the character right now. */
const attackerOf = ({ now }: Player) =>
  now!.npcs.find((n) => isAttacker(n) && distance(n, now!.me) <= 2);

/** The same as `lookUp`, but whoever keeps the character from reading is beaten first. */
async function readOn(ctx: Ctx, quest: QuestFacts): ReturnType<typeof lookUp> {
  const { player } = ctx;
  let found = await lookUp(player, quest);
  for (let i = 0; !found && attackerOf(player) && i < READINGS; i++) {
    await shakeOff(ctx);
    found = await lookUp(player, quest);
  }
  return found;
}

/** How far a quest is, with what is remembered of it. */
async function lookUp(
  player: Player,
  quest: QuestFacts,
): Promise<{ stage: Stage; memory: QuestMemory } | null> {
  let stage = await stageOf(player, quest);
  // At the end of a quest the game is busy with its own window for a moment.
  for (let i = 0; !stage && i < READINGS; i++) {
    // A blow closes the page, so whoever strikes has to be dealt with first.
    if (attackerOf(player)) return null;
    for (let tick = 0; tick < PAUSE_TICKS; tick++) await player.next();
    stage = await stageOf(player, quest);
  }
  if (!stage) return null;
  const before = player.quests.get(quest.key);
  // Where the journal says the same of several stages, the quest has not gone back.
  const later = before ? stage.at.filter((n) => n >= before.at) : [];
  const at = later.length > 0 ? later : stage.at;
  const isSame = before !== undefined && at.includes(before.at);
  const heard = stage.at.includes(0) ? undefined : before?.heard;
  const { laid, lanes, silent, pictures } = before ?? {};
  // Some steps lead on through several stages, and may be broken off between them.
  const step = guideFor(player.world!, quest)?.steps.find((g) => g.id === before?.open?.step);
  const goesOn = [step?.when.stage ?? []].flat().some((n) => at.includes(n));
  const memory = isSame
    ? before
    : {
        ...freshMemory(at[0]!),
        heard,
        laid,
        lanes,
        silent,
        pictures,
        ...(goesOn && { open: before?.open }),
      };
  memory.journal = stage.text;
  player.quests.set(quest.key, memory);
  player.stages[quest.name] = memory.at;
  return { stage: { ...stage, at }, memory };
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
async function fetch(
  ctx: Ctx,
  guide: Guide,
  step: GuideStep,
  needs: Record<string, number>,
  wants: Record<string, number>,
  at: number[],
  food: string | null,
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
    const isKept = isOneOf(keepFor(guide, at));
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
    `Next in the guide: ${describeStep(step)}. That takes ${list(needs)}. Still missing, and not in the bank: ${shoppingList(guide, still)}.${facts}` +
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

/** Coins for the way there and back, when a ship or a toll asks for some and the bank has them. */
async function takeFare(ctx: Ctx, problem: string): Promise<boolean> {
  const { player } = ctx;
  const fare = Number(/^The way to .* takes (\d+) Coins\.$/.exec(problem)?.[1] ?? 0);
  const { bank } = player;
  if (fare === 0 || (bank !== null && (bank['Coins'] ?? 0) + count(player.now!, 'Coins') < fare)) {
    return false;
  }
  const end = await useBank(
    ctx,
    () => false,
    (holds) => (holds.includes('Coins') ? [{ item: 'Coins', amount: 2 * fare }] : []),
  );
  return end.status === 'done' && count(player.now!, 'Coins') >= fare;
}

/** Some places cannot be left for the bank, or it takes more than a way to get there again. */
function canComeBack({ world, now }: Player): boolean {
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

export interface QuestArgs {
  quest: string;
  /** What to eat in its fights, from the bank. */
  food?: string | null;
}

/** Fill the bag up with food for a fight, but leave some room. None goes where weight counts. */
async function takeFood(
  ctx: Ctx,
  food: string | null,
  guide: Guide,
  at: number[],
  step: GuideStep,
  memory: QuestMemory,
): Promise<SkillEnd | null> {
  const { laid = [] } = memory;
  const { player } = ctx;
  const most = typeof step.light === 'number' ? step.light : null;
  const isBare = most !== null;
  const wanted = isBare ? null : food;
  if (!wanted && !isBare) return null;
  // What was taken off for the sake of the guide is worn again on the way, if it is at hand.
  const isKept = isOneOf([...keepFor(guide, at, step), ...(step.light ? [] : laid)]);
  const isUseful = (i: ItemSlot) => isKept(i) || (!isBare && isTool(i.name));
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
          `Next in the guide is a place that nobody comes back from for more food, with fights. There is no ${wanted} in the bag or in the bank. Name other food, or none to go without.`,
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
  guide: Guide,
  step: GuideStep,
  gets: Record<string, number>,
): Promise<SkillEnd | null> {
  const { player } = ctx;
  const isKept = isOneOf(keepFor(guide));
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

/** Leave all in the bank but food, what the step takes, and what this quest has given. */
async function emptyBag(ctx: Ctx, guide: Guide, step: GuideStep): Promise<SkillEnd | null> {
  const { player } = ctx;
  const brought = new Set(guide.items.map(({ item }) => item));
  const isOwn = isOneOf(keepFor(guide).filter((item) => !brought.has(item)));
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

async function run(ctx: Ctx, args: QuestArgs): Promise<SkillEnd> {
  let at: string | null = null;
  const { player } = ctx;
  const quest = findQuest(player.world!, args.quest);
  const guide = quest && guideFor(player.world!, quest);
  if (guide) {
    player.kept = new Set(keepFor(guide));
    player.listen = (s) => {
      const memory = player.quests.get(quest.key);
      if (memory) listen(guide, s, memory);
    };
  }
  try {
    const memory = quest && player.quests.get(quest.key);
    // What it was in the middle of may still go on around it.
    const begun = guide?.steps.find((step) => step.id === memory?.open?.step);
    ctx.fighting = begun?.danger === 'endure';
    const asked = guide && memory ? await finishTalk(ctx, guide, memory) : null;
    if (asked) at = memory!.open!.step;
    const end = asked ?? (await follow(ctx, args, (step) => void (at = step)));
    return { ...end, step: at };
  } finally {
    // It goes on to listen: a page that comes after a break may be clicked away by whatever is next.
    player.kept = new Set();
  }
}

/** Whether a step that only the owner can do has been done. */
export async function isOwnerStepDone(player: Player, name: string, id: string): Promise<boolean> {
  const quest = player.world && findQuest(player.world, name);
  const guide = quest && guideFor(player.world!, quest);
  if (!quest || !guide) return false;
  const found = await lookUp(player, quest);
  if (!found) return false;
  const { stage, memory } = found;
  return stage.isDone || nextStep(guide, stage.at, player.now!, memory, player.world!)?.id !== id;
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

async function follow(
  ctx: Ctx,
  { quest: text, food = null }: QuestArgs,
  next: (step: string | null) => void,
): Promise<SkillEnd> {
  const { player } = ctx;
  const world = player.world!;
  const quest = findQuest(world, text)!;
  const guide = guideFor(world, quest)!;
  const taken: string[] = [];
  const told = () => (taken.length > 0 ? ` Done now: ${taken.join('; ')}.` : '');
  let found = await readOn(ctx, quest);
  let isPacked = false;
  for (let i = 0; i < MOST_STEPS; i++) {
    // Whoever is carried off while reading reads it again.
    found ??= await readOn(ctx, quest);
    const attacker = attackerOf(player);
    if (!found && attacker) {
      return blocked(
        `The journal could not be read for ${quest.name}, because ${attacker.name}, level ${attacker.level}, attacks and every blow closes it.${told()}`,
      );
    }
    if (!found) return blocked(`The journal does not say how far ${quest.name} is.${told()}`);
    const { stage, memory } = found;
    // Food that an earlier step asked for is only food now.
    const left = leftOf(guide, memory);
    player.kept = new Set(keepFor(left, stage.at));
    if (stage.isDone) {
      next(null);
      // What it had the character wear is worn for no reason from now on.
      const worn = guide.steps.flatMap((step) => step.do.flatMap(({ wear }) => wear ?? []));
      for (const name of player.meant) {
        if (worn.some((wear) => willDo(wear)(name))) player.meant.delete(name);
      }
      // The game shows what was won.
      await closeWindow(player);
      const { laid } = memory;
      const inBank = laid?.length ? ` These are in the bank since then: ${laid.join(', ')}.` : '';
      return done(`${quest.name} is complete.${told()}${inBank}`);
    }
    if (stage.at.includes(0)) {
      const missing = unmet(world, guide, player.now!);
      if (missing.length > 0) {
        return blocked(`${quest.name} cannot be begun yet. It takes ${missing.join(' and ')}.`);
      }
    }
    memory.hasMeals = food !== null && findFood(world, player.bank, food) !== null;
    const step = nextStep(guide, stage.at, player.now!, memory, world);
    next(step?.id ?? null);
    if (!step) {
      return blocked(
        `The guide for ${quest.name} has no step for stage ${stage.at.join(' or ')} as things are.${told()}`,
      );
    }
    ctx.fighting = step.danger === 'endure';
    const share = Math.min(0.99, guide.steps.indexOf(step) / guide.steps.length);
    ctx.progress(share, `${quest.name}: ${describeStep(step)}`);
    const owner = step.do.find((d) => d.owner)?.owner;
    if (owner) {
      // What the owner gets for it, as in a trade, has to go somewhere.
      if (step.done?.has) await freeSlot(player);
      const waits = { quest: quest.name, step: step.id, text: owner };
      return { ...blocked(`${quest.name} waits for the owner: ${owner}${told()}`), waits };
    }
    const isInReach = () => player.world?.nearestBank(player.now!.me, traveller(player.now!));
    // One visit to the bank for all of it, once the quest has begun.
    const isHalfDone = halfDone(guide, player.now!, memory) === step;
    const isBegun = !stage.at.includes(0);
    if (!isPacked && !isHalfDone && !step.light && isBegun && isInReach()) {
      const all = itemsToGet(guide, stage.at, player.now!, player.bank)
        .filter(({ inBank, isLater }) => !isLater && (player.bank === null || inBank > 0))
        // The steps themselves fetch what takes several goes.
        .filter(({ item, count }) => world.stacks(item) || count <= INVENTORY_SIZE - SPARE)
        .map(({ item, count }) => [item, count + countOf(carried(player.now!), item)] as const);
      isPacked = all.length === 0 || canComeBack(player);
      if (all.length > 0 && isPacked) {
        await fetch(ctx, guide, step, Object.fromEntries(all), {}, stage.at, food);
        continue;
      }
    }
    // What a step is meant to get may be in the bank already.
    const has = step.done?.any?.find((item) => (player.bank?.[item] ?? 0) > 0);
    const gets = { ...step.done?.has, ...(has !== undefined && { [has]: 1 }) };
    const stored = Object.fromEntries(
      Object.entries(lacking(gets, player.now!)).filter(
        ([item, n]) => (player.bank?.[item] ?? 0) >= n,
      ),
    );
    if (!isHalfDone && Object.keys(stored).length > 0 && isInReach()) {
      const end = await fetch(ctx, guide, step, stored, {}, stage.at, food);
      if (end) return { ...end, reason: `${end.reason}${told()}` };
      continue;
    }
    const refused = isHalfDone
      ? null
      : await fetch(ctx, left, step, needsOf(step, player.now!), step.wants ?? {}, stage.at, food);
    if (refused) return { ...refused, reason: `${refused.reason}${told()}` };
    if (step.arms && !isHalfDone) {
      const failed = await (step.arms === 'none' ? layDown : takeUp)(ctx, memory, step);
      if (failed) return { ...failed, reason: `${failed.reason}${told()}` };
    }
    if (step.bag === 'none' && !isHalfDone) {
      const failed = await emptyBag(ctx, guide, step);
      if (failed) return { ...failed, reason: `${failed.reason}${told()}` };
    }
    if (!isHalfDone && !step.light && isInReach()) {
      const failed = await tidyUp(ctx, guide, step, gets);
      if (failed) return { ...failed, reason: `${failed.reason}${told()}` };
    }
    const isFight = step.do.some(({ kill }) => kill && !isHarmless(world, kill));
    if (step.light || step.danger || step.meals || isFight) {
      const failed = await takeFood(ctx, food, left, stage.at, step, memory);
      if (failed) return { ...failed, reason: `${failed.reason}${told()}` };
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
    const warned = isHopeless
      ? warnOnce(player, `${quest.key} ${step.id}`, again(ctx, guide))
      : null;
    if (warned) return { ...warned, reason: `${describeStep(step)}: ${warned.reason}${told()}` };
    // Some places are entered without any on purpose.
    const isBare = step.light || step.arms === 'none' || !!memory.laid?.length;
    const lack = (isFight || step.danger) && !isBare ? unready(ctx, guide) : null;
    const doubt = warnOnce(player, `${quest.key} gear: ${lack}`, lack);
    if (doubt) return { ...doubt, reason: `${describeStep(step)}: ${doubt.reason}${told()}` };
    const free = () => INVENTORY_SIZE - player.now!.inventory.length;
    const getsSomething = Object.keys(gets).length > 0;
    const held = memory.held?.[step.id];
    if (held && getsSomething && free() === 0) await clear(player, held, gets);
    while (step.room && free() < step.room && (await makeRoom(player)));
    // What was brought can be fetched again, once it is its turn.
    if (step.room && free() < step.room && !isHalfDone) await emptyBag(ctx, guide, step);
    if (step.room && free() < step.room) {
      return blocked(
        `Next in the guide: ${describeStep(step)}. That takes ${step.room} free slots in the bag, and there are ${free()}. ${isInReach() ? 'Put away' : 'No bank is in reach, so drop'} what is not needed.${told()}`,
      );
    }
    // What is made takes the place of what it is made of.
    const makes = step.do.some((d) => d.make);
    if (!makes && getsSomething && !(await freeSlot(player))) {
      return blocked(
        `Next in the guide: ${describeStep(step)}. The bag is full, so there is no room for ${list(gets)}. Put away what is not needed.${told()}`,
      );
    }

    // Something else was done since, so what was broken off is begun afresh.
    if (memory.open && memory.open.step !== step.id) memory.open = undefined;
    const before = player.now!;
    // Where the guide itself leads, the character may go, and nowhere else.
    const { mayEnterWilderness } = player;
    player.mayEnterWilderness ||= step.do.some(({ at }) => at !== undefined && inWilderness(at));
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
    if (typeof problem === 'string' && (await takeFare(ctx, problem))) continue;
    if (problem !== null && typeof problem !== 'string') {
      return { ...problem, reason: `${describeStep(step)}: ${problem.reason}${told()}` };
    }
    if (!memory.after.includes(step.id) && problem === null) memory.after.push(step.id);
    if (problem === null) forget(step, player.now!, memory);
    const now = await readOn(ctx, quest);
    found = now;
    const isOver =
      now &&
      (now.stage.isDone ||
        now.memory !== memory ||
        nextStep(guide, now.stage.at, player.now!, memory, world) !== step ||
        // A step that is done again and again, such as putting ten bananas in a crate.
        (step.done && holds(step.done, now.stage.at, player.now!, memory, world)));
    if (isOver) {
      taken.push(describeStep(step));
      continue;
    }
    const isCloser =
      problem === null &&
      JSON.stringify([before.inventory, before.worn]) !==
        JSON.stringify([player.now!.inventory, player.now!.worn]);
    if (isCloser) continue;
    memory.after = memory.after.filter((id) => id !== step.id);
    const failed = (memory.failed[step.id] = (memory.failed[step.id] ?? 0) + 1);
    const why = problem ?? 'nothing came of it.';
    if (failed >= (step.tries ?? GIVE_UP)) {
      const gaveUp = { quest: quest.name, step: step.id, guide: describeStep(step) };
      return { ...blocked(`${handOver(world, quest, step, why)}${told()}`), gaveUp };
    }
  }
  return blocked(`${quest.name} does not come to an end.${told()}`);
}

export const questStep: Skill<QuestArgs> = {
  windows: true,
  check(_, { quest: text }, world) {
    if (!world) return 'The knowledge pack is not ready yet, so no quest can be done.';
    const quest = findQuest(world, text);
    if (!quest) return `There is no quest "${text}".`;
    if (!guideFor(world, quest)) {
      const others = world.guides.map((g) => g.name).join(', ');
      return `There is no guide for ${quest.name} yet. There are guides for: ${others}.`;
    }
    return null;
  },
  run,
};
