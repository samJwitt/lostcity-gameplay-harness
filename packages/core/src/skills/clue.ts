import {
  CLUE_SCROLL,
  inWilderness,
  isClueScroll,
  type Clue,
  type ItemSlot,
  type Snapshot,
} from '@harness/protocol';
import {
  broughtBy,
  CASKET,
  describeReward,
  describeTask,
  guideOfCasket,
  guideOfClue,
  GUARDIAN,
  heldClue,
  isBarred,
  needsOfClue,
  ONLY_ONE,
  perilOf,
  placeOfClue,
  REWARDS,
  stepsAhead,
  whoIsSilent,
  type Held,
} from '../clues.ts';
import { distance } from '../facts.ts';
import {
  countOf,
  forget,
  freshMemory,
  lacking,
  nextStep,
  willDo,
  type QuestMemory,
} from '../quests/guide.ts';
import { carried, type Player } from '../player.ts';
import { traveller } from '../whereabouts.ts';
import { useBank } from './bank.ts';
import { hungry } from './fight.ts';
import {
  blocked,
  closeWindow,
  count,
  done,
  INVENTORY_SIZE,
  Interrupted,
  warnOnce,
  type Ctx,
  type Skill,
} from './skill.ts';
import type { SkillEnd } from './skill.ts';
import { carryOut, fareOf, fetch, keepFor, type Job } from './step.ts';

/** After this many failures of a step, the model hears of it. */
const GIVE_UP = 2;
/** No trail has more clues, and each takes a few steps. */
const MOST_GOES = 60;
/** So near to where a clue leads, the character has arrived. */
const THERE = 30;
/** The reward comes into the bag so soon after its window is closed. */
const REWARD_TICKS = 5;
/** What the game says when a clue is solved. The next may be the same one again. */
const SOLVED = /\b(another|next) (clue|scroll)\b/i;
/** And at the end of a trail. */
const COMPLETE = /completed the treasure trail/i;

/** What has been said since a step began. */
interface Heard {
  since: number;
  /** A page that was open before says nothing of the step. */
  page: string;
  isSolved: boolean;
  isComplete: boolean;
}

const pageOf = (s: Snapshot) => s.dialogue?.text.join(' ') ?? '';

const listenAnew = (s: Snapshot) => ({
  ...{ since: s.messages.at(-1)?.seq ?? -1, page: pageOf(s) },
  ...{ isSolved: false, isComplete: false },
});

function hear(heard: Heard, s: Snapshot): void {
  const page = pageOf(s);
  if (page !== heard.page) heard.page = '';
  const said = [
    ...s.messages.filter((m) => m.seq > heard.since).map((m) => m.text),
    ...(page === heard.page ? [] : [page]),
    ...(s.window?.text ?? []),
  ];
  heard.isSolved ||= said.some((text) => SOLVED.test(text));
  heard.isComplete ||= said.some((text) => COMPLETE.test(text));
}

const list = (items: Record<string, number>) =>
  Object.entries(items)
    .map(([item, n]) => (n > 1 ? `${n} ${item}` : item))
    .join(', ');

/** What there is more of than before. */
const gained = (before: Record<string, number>, now: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(now)
      .map(([item, n]) => [item, n - (before[item] ?? 0)] as const)
      .filter(([, n]) => n > 0),
  );

/**
 * One visit to the bank for the scroll, what it takes and room for the reward, if any of that is
 * wanting. The food that is carried stays, unless it takes that room.
 */
async function prepare(
  ctx: Ctx,
  { item, clue, isInBank }: Held,
  job: Job,
  room: number,
): Promise<SkillEnd | null> {
  const { player } = ctx;
  const { guide } = job;
  const needs = clue ? needsOfClue(clue) : {};
  const isKept = (i: ItemSlot) =>
    i.name === item ||
    [...keepFor(guide), ...(job.memory.fare ?? [])].some((name) => willDo(name)(i.name)) ||
    player.unbankable.has(i.name);
  const lacks = () => Object.entries(lacking(needs, player.now!));
  const { bank } = player;
  // Nobody has to walk anywhere to hear what is missing.
  if (bank && lacks().some(([need, n]) => countOf(bank, need) < n)) {
    return fetch(ctx, job, guide.steps.at(-1)!, needs);
  }
  // What the clue would bring is looked for in the bank, before anyone goes a long way for it.
  const brings = clue ? broughtBy(clue, player.now!) : [];
  const isUnseen = !bank && clue?.kind === 'coordinates' && brings.length > 0;
  const stored = brings.filter((name) => bank && countOf(bank, name) > 0);
  const bag = player.now!.inventory;
  const wanted = room + lacks().length + brings.length + (isInBank ? 1 : 0);
  // Who is there already does not go back only for room. Food makes it, or else it is asked for.
  const { me } = player.now!;
  const isThere = !!clue?.at && me.level === clue.at.level && distance(me, clue.at) <= THERE;
  const isTight = !isThere && INVENTORY_SIZE - bag.length < wanted;
  if (!isInBank && !isTight && !isUnseen && stored.length === 0) return null;
  const { world, now } = player;
  if (!isInBank && !world?.nearestBank(now!.me, traveller(now!))) return null;
  // How many meals still fit once all else is away.
  const kept = bag.filter((i) => isKept(i) && !player.isMeal(i)).length;
  const meals = bag.filter((i) => player.isMeal(i) && !isKept(i));
  const over = Math.max(0, kept + meals.length + wanted - INVENTORY_SIZE);
  const goes = over > 0 ? meals.at(-1)?.name : undefined;
  const back = meals.filter((i) => i.name === goes).length - over;
  return useBank(
    ctx,
    (i) => isTight && !isKept(i) && (!meals.some((m) => m.name === i.name) || i.name === goes),
    (holds) => [
      ...(isInBank ? [{ item, amount: 1 }] : []),
      ...lacks().flatMap(([need, amount]) => {
        const name = holds.find(willDo(need));
        return name === undefined ? [] : [{ item: name, amount }];
      }),
      ...brings.filter((name) => holds.includes(name)).map((name) => ({ item: name, amount: 1 })),
      ...(goes !== undefined && back > 0 ? [{ item: goes, amount: back }] : []),
    ],
    clue?.at ?? undefined,
  );
}

/** Close the window that shows the reward, and see what comes into the bag. */
async function receive(player: Player, before: Snapshot): Promise<string> {
  const dropped = (s: Snapshot) => s.ground.filter((g) => g.x === s.me.x && g.z === s.me.z);
  const lay = new Set(dropped(player.now!).map((g) => g.id));
  await closeWindow(player);
  const all = () => gained(carried(before), carried(player.now!));
  let last = '';
  for (let i = 0; i < REWARD_TICKS || last !== JSON.stringify(all()); i++) {
    last = JSON.stringify(all());
    await player.next();
  }
  const fell = dropped(player.now!).filter((g) => !lay.has(g.id));
  const rest = Object.fromEntries(fell.map((g) => [g.name, g.count]));
  const left =
    fell.length > 0 ? ` The bag was full, so this lies on the ground here: ${list(rest)}.` : '';
  return `The trail is complete. The reward in BAG: ${list(all()) || 'nothing'}.${left}`;
}

/** What a death in the Wilderness or at the hands of a guardian costs. */
const AT_STAKE =
  'Whoever dies leaves all but the three most valuable things there, and the clue scroll too.';
/** What the harness does about that by itself. */
const LEFT_BEHIND =
  'What is in BAG goes to the bank first, but for food and what the clue and the way take. What is WORN goes along.';

/** That there is nothing to eat for a fight, or null. What the bank has may not be known yet. */
const unfed = (player: Player, npc: string, food: string | null): string | null =>
  food || player.now!.inventory.some(player.isMeal)
    ? null
    : (hungry(player, npc) ?? 'There is nothing to eat in the bag, and food was not set.');

/** Said once: what somebody risks for a clue, and what for. Null if nobody is known to die of it. */
function stakes(player: Player, clue: Clue, food: string | null): string | null {
  const { world, bank } = player;
  const s = player.now!;
  const ahead = stepsAhead(clue, s, bank);
  const danger = perilOf(clue, ahead);
  if (!danger) return null;
  const left = [...ahead, ...clue.steps.slice(-1)].flatMap((step) => step.do);
  return [
    `The next clue asks to ${describeTask(world!, clue, s)}.`,
    ...[danger, AT_STAKE],
    left.some(({ at }) => at && inWilderness(at)) && LEFT_BEHIND,
    clue.guardian && unfed(player, clue.guardian.name, food),
    describeReward(world!, clue.tier),
  ]
    .filter(Boolean)
    .join(' ');
}

/** What the model has to know about a clue after a flight, to decide whether to go back. */
function afterFlight({ player, fled }: Ctx, clue: Clue): string {
  if (fled.size === 0) return '';
  const { guardian } = clue;
  const isGuardian = guardian && fled.has(guardian.name);
  return ` The clue is not solved, and the scroll is still in the bag.${
    isGuardian
      ? ` ${guardian.name} is soon gone, and another one comes, unhurt, when somebody digs there again.`
      : ''
  } clue goes back to ${describeTask(player.world!, clue, player.now!)}.`;
}

/** Where a clue scroll that is neither in the bag nor in the bank would come from. */
function noClue({ bank, death }: Player): string {
  const isLost = Object.keys(death?.had ?? {}).some(isClueScroll);
  return [
    `There is no clue scroll in the bag${bank ? ' or in the bank' : ''}.`,
    isLost &&
      `The character had one when it died at ${death!.x},${death!.z}. If LOST still names it, reclaim gets it back.`,
    `Some creatures leave them, but seldom: lookup "${CLUE_SCROLL}" says which.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Why nobody should go for what a clue takes, as they could not get to its place with that, or
 * null. What the way takes is fetched if it is only things.
 */
function noWay({ world, now }: Player, { at }: Clue): string | null {
  const who = traveller(now!);
  if (!at || world!.route(now!.me, at, who) || isBarred(world!, now!, at)) return null;
  const missing = world!.missing(now!.me, at, who);
  if (missing && fareOf(missing)) return null;
  return missing ? `The way there takes ${missing}.` : 'No way there is known.';
}

/** Why a clue cannot be done at all, for now. */
function refuse(player: Player, clue: Clue): string | null {
  const { bank } = player;
  const s = player.now!;
  const ahead = stepsAhead(clue, s, bank);
  const why = clue.never;
  // What the bank holds may spare the talk.
  const silent = bank && whoIsSilent(clue, s, ahead);
  // Without anything to get first, the step itself says so at once.
  const shut = !why && !silent && ahead.length > 0 ? noWay(player, clue) : null;
  if (!why && !silent && !shut) return null;
  return [
    `This ${clue.tier} clue asks to ${describeTask(player.world!, clue, s)}.`,
    why
      ? `The harness CANNOT DO that: ${why}.`
      : (shut ??
        `That takes ${ahead.flatMap((step) => Object.keys(step.done?.has ?? {})).join(', ')}, and ${silent}.`),
    !why && perilOf(clue, ahead),
    `${ONLY_ONE} It can wait in the bank, or be dropped with interact to make room for another, which ends its trail.`,
  ]
    .filter(Boolean)
    .join(' ');
}

export interface ClueArgs {
  /** What to eat on the way, from the bank. */
  food?: string | null;
}

async function run(ctx: Ctx, { food = null }: ClueArgs): Promise<SkillEnd> {
  const { player } = ctx;
  const world = player.world!;
  const { listen } = player;
  const heard: Heard = listenAnew(player.now!);
  const solved: string[] = [];
  /** What was dug for, whose casket is still shut. */
  let dug: string | null = null;
  let room = REWARDS.hard;
  /** The clue that takes the character where nobody gets with weapons and armour. */
  let bareFor: string | null = null;
  /** What was in caskets that had nothing to do with a trail. */
  const others: string[] = [];
  /** What was done for a clue before something came in between, so that nobody has to go twice. */
  const { trail } = player;
  // Whoever has put on something else since then wants to wear that.
  if (player.now!.worn.some((i) => world.isArms(i.name))) trail.laid = undefined;
  let memory: QuestMemory = { ...freshMemory(0), laid: trail.laid };
  /** Whoever guards the place of this clue has been called up by digging there. */
  let isCalled = false;
  const told = () =>
    (solved.length > 0 ? ` Solved now: ${solved.join('; ')}.` : '') +
    (others.length > 0 ? ` There was an ordinary casket, with ${others.join('; ')} in it.` : '') +
    (memory.laid?.length
      ? ` These were worn before, and are in the bank since then: ${memory.laid.join(', ')}. clue puts them on again before the next clue that does not forbid them.`
      : '');
  player.listen = (s) => {
    listen?.(s);
    hear(heard, s);
  };
  // The reward of a trail may still be shown, if something came in between.
  const { window } = player.now!;
  if (window?.text.some((text) => COMPLETE.test(text))) heard.isComplete = true;
  let before = player.now!;
  try {
    for (let i = 0; i < MOST_GOES; i++) {
      if (heard.isComplete) return done(`${await receive(player, before)}${told()}`);
      const held = heldClue(world, player.now!, player.bank);
      if (!held) {
        // What the bank holds is only known once it was opened.
        if (player.bank !== null) return blocked(`${noClue(player)}${told()}`);
        const end = await useBank(ctx, () => false);
        if (end.status !== 'done') return end;
        continue;
      }
      const { item, clue } = held;
      if (!clue && item !== CASKET) {
        return blocked(`Nobody knows what "${item}" asks. ${ONLY_ONE}${told()}`);
      }
      const refused = clue && refuse(player, clue);
      if (refused) return blocked(`${refused}${told()}`);
      const doubt = clue && warnOnce(player, `clue ${item}`, stakes(player, clue, food));
      if (doubt) {
        // What there is to eat has been said with it.
        player.told.add('fight without food');
        return { ...doubt, reason: `${doubt.reason}${told()}` };
      }
      if (clue) room = REWARDS[clue.tier];
      if (trail.item !== item) Object.assign(trail, { item, after: [] });
      for (const id of trail.after) if (!memory.after.includes(id)) memory.after.push(id);
      const at = clue && placeOfClue(world, clue, player.now!);
      // Once there, the way does not ask any more, but it is the same place.
      if (at && isBarred(world, player.now!, at)) bareFor = item;
      const arms = bareFor === item ? 'none' : memory.laid?.length ? 'back' : undefined;
      const isFree = memory.after.includes(GUARDIAN);
      const guide = clue
        ? guideOfClue(world, clue, player.now!, food, arms, isFree, isCalled)
        : guideOfCasket(room);
      const job: Job = {
        ...{ key: item, guide, left: guide, at: [0], memory, food },
        next: 'Next on the treasure trail',
      };
      player.kept = new Set(keepFor(guide));
      const what = clue ? describeTask(world, clue, player.now!) : 'open the casket';
      ctx.progress(null, `Treasure trail: ${what}`);
      const failed = await prepare(ctx, held, job, room);
      if (failed && failed.status !== 'done') {
        return { ...failed, reason: `${failed.reason}${told()}` };
      }
      // Only now it may be known what the bank holds.
      const late = clue && refuse(player, clue);
      if (late) return blocked(`${late}${told()}`);
      const step = nextStep(guide, [0], player.now!, memory, world);
      job.atOnce = step?.id === GUARDIAN;
      if (!step) return blocked(`There is nothing to do for "${item}" as things are.${told()}`);
      Object.assign(heard, listenAnew(player.now!));
      const came = await carryOut(ctx, job, step).catch((error: unknown) => {
        if (!(error instanceof Interrupted)) throw error;
        throw new Interrupted(`${error.message}${clue ? afterFlight(ctx, clue) : ''}${told()}`);
      });
      if (came === 'again') continue;
      if ('status' in came) return { ...came, reason: `${came.reason}${told()}` };
      before = came.before;
      const { isSolved, isComplete } = heard;
      if (count(player.now!, item) < count(before, item) || isSolved || isComplete) {
        memory = { ...freshMemory(0), laid: memory.laid };
        isCalled = false;
        trail.after = [];
        const has = (name: string) => count(player.now!, name) > count(before, name);
        const isNext =
          isSolved || isComplete || player.now!.inventory.some((slot) => isClueScroll(slot.name));
        if (clue && !isNext && has(CASKET)) dug = what;
        else if (clue || isNext) {
          solved.push(dug ?? what);
          dug = null;
        } else others.push(list(gained(carried(before), carried(player.now!))) || 'nothing');
        continue;
      }
      const { problem } = came;
      if (problem === null && !memory.after.includes(step.id)) memory.after.push(step.id);
      if (problem === null) forget(step, player.now!, memory);
      // A chest may have been shut again until the next go, but a talk has been had.
      const isTalk = step.do.every((d) => d.talk !== undefined);
      if (problem === null && isTalk) trail.after.push(step.id);
      const isLast = step === guide.steps.at(-1);
      if (problem === null && isLast && !isCalled && clue?.guardian) {
        const { guardian } = clue;
        isCalled = player.now!.npcs.some(({ name }) => name === guardian.name);
        // Now he has to be fought.
        if (isCalled) continue;
      }
      const isAnother = nextStep(guide, [0], player.now!, memory, world)?.id !== step.id;
      // Another part of the same clue comes next, such as searching what was only opened.
      if (problem === null && isAnother && !isLast) continue;
      memory.after = [];
      trail.after = [];
      const times = (memory.failed[item] = (memory.failed[item] ?? 0) + 1);
      if (times >= GIVE_UP) {
        return blocked(
          `The clue could not be solved: ${what}. ${problem ?? 'Nothing came of it.'} ${ONLY_ONE}${told()}`,
        );
      }
    }
    return blocked(`The treasure trail does not come to an end.${told()}`);
  } finally {
    trail.laid = memory.laid;
    player.listen = listen;
    player.kept = new Set();
  }
}

export const clue: Skill<ClueArgs> = {
  windows: true,
  check(_, __, world) {
    return world ? null : 'The knowledge pack is not ready yet, so no clue can be read.';
  },
  run,
};
