import {
  inWilderness,
  isClueScroll,
  type Clue,
  type Doing,
  type Guide,
  type GuideStep,
  type Snapshot,
  type Spot,
  type World,
} from '@harness/protocol';
import { carried } from './player.ts';
import { countOf, lacking, willDo } from './quests/guide.ts';
import { traveller } from './whereabouts.ts';
import { callSpot } from './workplaces.ts';

/**
 * The clue scroll that the character has, what it asks, and what is known of that (CLUES.md). What
 * is asked is a fact of the knowledge pack, so nobody has to work it out.
 */

/** What digging for a clue brings. Some that are fished up are called the same. */
export const CASKET = 'Casket';

/** As many things at most does the reward bring, and each may take a slot of the bag. */
export const REWARDS: Readonly<Record<Clue['tier'], number>> = { easy: 4, medium: 5, hard: 6 };

/** The step in which whoever guards a place is fought. It comes up once he is there. */
export const GUARDIAN = 'guardian';

export interface Held {
  /** The name of the scroll, or of the casket. */
  item: string;
  /** What it asks, or null for a casket or a scroll that nobody knows. */
  clue: Clue | null;
  isInBank: boolean;
}

/** The clue scroll or casket in the bag, or else in the bank. A scroll in either counts first. */
export function heldClue(
  world: World,
  s: Snapshot,
  bank: Record<string, number> | null,
): Held | null {
  const banked = Object.keys(bank ?? {}).filter((name) => bank![name]! > 0);
  const all = [
    ...s.inventory.map(({ name }) => ({ item: name, isInBank: false })),
    ...banked.map((item) => ({ item, isInBank: true })),
  ];
  const found =
    all.find(({ item }) => isClueScroll(item)) ?? all.find(({ item }) => item === CASKET);
  return found ? { ...found, clue: world.clues[found.item] ?? null } : null;
}

/** The part of a clue that solves it, or null if there is none. */
const deed = ({ steps }: Clue): Doing | null => steps.at(-1)?.do.findLast((d) => !d.enter) ?? null;

/** Where to go for a clue. Of those who live in several places, the one that is nearest. */
export function placeOfClue(world: World, clue: Clue, s: Snapshot): Spot | null {
  if (clue.at) return clue.at;
  const who = deed(clue)?.talk;
  return who === undefined ? null : world.find(who, s.me, traveller(s));
}

/** Whether the way there is only open to somebody without weapons and armour, as to an island. */
export function isBarred(world: World, s: Snapshot, to: Spot): boolean {
  const who = traveller(s);
  const bare = Object.fromEntries(Object.entries(who.items).filter(([i]) => !world.isArms(i)));
  if (world.route(s.me, to, who)) return false;
  if (world.route(s.me, to, { ...who, items: bare })) return true;
  // The way to the bank may still take a blade, as past the webs in a sewer, and is gone with it.
  const bank = world.nearestBank(s.me, who);
  return !!bank && !!world.route(bank, to, { ...who, items: bare });
}

/** What a clue asks, in words, without where that is. */
function task(clue: Clue): string {
  const { talk = 'somebody', interact = 'what is there' } = deed(clue) ?? {};
  // A chest is called open or closed, as it happens to be.
  const thing = interact.replace(/^(open|closed) /i, '').toLowerCase();
  const foe = clue.steps.flatMap((step) => step.do.flatMap((d) => d.kill ?? []))[0];
  switch (clue.kind) {
    case 'dig':
    case 'coordinates':
      return 'dig';
    case 'search':
      return `search the ${thing}`;
    case 'locked':
      return `open the ${thing} with a key that ${foe} leaves`;
    case 'talk':
      return `talk to ${talk}`;
    case 'challenge':
      return `talk to ${talk} and answer a question`;
    case 'puzzle':
      return `talk to ${talk} and solve a puzzle box`;
  }
}

/** What each step of a clue brings that a later one takes, such as a key. */
const gains = (step: GuideStep): string[] => Object.keys(step.done?.has ?? {});

/**
 * The steps that still have to come before the last one, to get what that takes. What the bank has
 * needs no step, as far as that is known.
 */
export function stepsAhead(
  { steps }: Clue,
  s: Snapshot,
  bank: Record<string, number> | null,
): GuideStep[] {
  const [bag, stored] = [carried(s), bank ?? {}];
  const isHere = (item: string) => countOf(bag, item) + countOf(stored, item) > 0;
  return steps.filter(({ when }) => when.lacks && !when.lacks.some(isHere));
}

/** What those steps bring that is not in the bag, though it may be in the bank. */
export const broughtBy = ({ steps }: Clue, s: Snapshot): string[] =>
  Object.keys(lacking(Object.fromEntries(steps.flatMap(gains).map((item) => [item, 1])), s));

const numbers = ({ x, z, level }: Spot) => `${x},${z}${level > 0 ? `,${level}` : ''}`;

/** What a clue asks and where, for the model and the owner. */
export function describeTask(world: World, clue: Clue, s: Snapshot): string {
  const at = placeOfClue(world, clue, s);
  return `${task(clue)}${at ? ` at ${numbers(at)} (${callSpot(world, at)})` : ''}`;
}

/** How deep in the Wilderness a place is, which is how many levels apart others may attack. */
const depth = ({ z }: Spot) => Math.floor((z - (z >= 9920 ? 9920 : 3520)) / 8) + 1;

/**
 * How a clue gets what its last step takes, in words, or null if all that is there: a key from whom
 * it kills, or instruments from those who hand them out.
 */
function describeAhead(world: World, ahead: GuideStep[]): string | null {
  const who = ahead.flatMap(({ do: [doing] }) => {
    const { kill, talk, at } = doing!;
    const name = kill ?? talk;
    if (!name) return [];
    const levels = kill && world.foes[kill] ? Object.keys(world.foes[kill]) : [];
    const level = levels.length === 1 ? `, level ${levels[0]},` : '';
    return [`${name}${level}${at ? ` at ${numbers(at)} (${callSpot(world, at)})` : ''}`];
  });
  const items = ahead.flatMap(gains);
  if (who.length === 0 || items.length === 0) return null;
  const isFight = ahead.some((step) => step.do.some((d) => d.kill));
  return `Before that it gets ${items.join(', ')} ${isFight ? 'by killing' : 'by going to'} ${who.join(', then ')}.`;
}

/** What may kill the character over what is left of a clue, or null. */
export function perilOf(clue: Clue, ahead: GuideStep[] = clue.steps): string | null {
  const { guardian, at, steps } = clue;
  const left = [...ahead, ...steps.slice(-1)];
  const wild = [at, ...left.flatMap((step) => step.do.map((d) => d.at))].find(
    (spot) => spot && inWilderness(spot),
  );
  const perils = [
    wild && `It leads into the Wilderness, level ${depth(wild)}.`,
    guardian &&
      `${guardian.name}, level ${guardian.level}, comes and attacks whoever digs there, with ${guardian.strikes.join(' and ')}${guardian.poisons ? ', and poisons' : ''}.`,
  ].filter(Boolean);
  return perils.length > 0 ? perils.join(' ') : null;
}

/** What the end of a trail brings, so that it can be weighed against what a clue costs. */
export function describeReward({ rewards }: World, tier: Clue['tier']): string | null {
  const reward = rewards[tier];
  if (!reward) return null;
  const { worth, often, mostly } = reward;
  const say = (n: number) => n.toLocaleString('en-US');
  return `The reward at the end of a trail that is ${tier} is worth ${say(worth)} coins on average, 8 of 10 times between ${say(often[0])} and ${say(often[1])}, and the most of that is ${mostly.join(', ')}.`;
}

/** Who will not say what a clue still takes until a quest is done that is under way, or null. */
export function whoIsSilent({ silent }: Clue, s: Snapshot, ahead: GuideStep[]): string | null {
  for (const { talk } of ahead.flatMap((step) => step.do)) {
    const quest = talk && silent[talk];
    if (quest && s.quests?.started.includes(quest)) {
      return `${talk} says nothing about treasure trails while "${quest}" is under way, but does again once it is complete`;
    }
  }
  return null;
}

/** That there is only ever one clue, which is a reason to do it or to be rid of it. */
export const ONLY_ONE = 'No creature leaves another clue scroll while this one is in BAG or BANK.';

/** All that a clue takes, in any of its steps, but for what they bring themselves. */
export function needsOfClue({ steps }: Clue): Record<string, number> {
  const brought = new Set(steps.flatMap(gains));
  const all = steps.flatMap((step) => Object.entries(step.needs ?? {}));
  return Object.fromEntries(all.filter(([item]) => !brought.has(item)));
}

/** The line of the state about the clue scroll that the character has, or null without one. */
export function describeClue(
  world: World,
  s: Snapshot,
  bank: Record<string, number> | null,
): string | null {
  const held = heldClue(world, s, bank);
  if (!held) return null;
  const where = held.isInBank ? 'in BANK' : 'in BAG';
  if (!held.clue) {
    // One that was fished up looks the same, so nothing is said of one that was put away.
    if (held.item !== CASKET) return `CLUE scroll ${where}: nobody knows what it asks. ${ONLY_ONE}`;
    return held.isInBank
      ? null
      : `CLUE casket ${where}. If it was dug up for a clue, the next clue or the reward is in it, and clue goes on with that.`;
  }
  const { clue } = held;
  const at = placeOfClue(world, clue, s);
  const way = at && world.route(s.me, at, traveller(s))?.steps.length;
  const takes = at && !way && world.missing(s.me, at, traveller(s), bank ?? {});
  const shut = takes ? `, and the way there takes ${takes}` : ', and no way there is open now';
  const far = way ? `, ${way} steps from here` : shut;
  const needs = Object.entries(lacking(needsOfClue(clue), s)).map(([item, n]) => {
    const isBanked = Object.entries(bank ?? {}).some(
      ([name, has]) => has >= n && willDo(item)(name),
    );
    return `${item} ${isBanked ? 'from BANK' : bank ? '(NOT THERE YET)' : '(not in BAG)'}`;
  });
  const ahead = stepsAhead(clue, s, bank);
  const silent = whoIsSilent(clue, s, ahead);
  return [
    `CLUE ${clue.tier}, ${where}: ${describeTask(world, clue, s)}${far}.`,
    needs.length > 0 && `Takes ${needs.join(', ')}.`,
    describeAhead(world, ahead),
    silent && `That CANNOT be done now: ${silent}.`,
    perilOf(clue, ahead),
    clue.never && `The clue tool CANNOT DO this one: ${clue.never}.`,
    describeReward(world, clue.tier),
    ONLY_ONE,
  ]
    .filter(Boolean)
    .join(' ');
}

/** Whether a step leads into the Wilderness, and not only from one place there to the next. */
const isWild = ({ id, do: all }: GuideStep) =>
  id !== GUARDIAN && all.some(({ at }) => at !== undefined && inWilderness(at));

/** So many meals are wanted for the way, and for a fight, if the model has named some food. */
const MEALS = 5;
const MEALS_FOR_FIGHT = 10;

/**
 * A clue in the form of a quest guide, so that its steps are carried out as those are. Each ends as
 * soon as the scroll is gone, and leaves room for the reward, as any clue may be the last one.
 */
export function guideOfClue(
  world: World,
  clue: Clue,
  s: Snapshot,
  food: string | null,
  /** What to do about weapons and armour, if anything. */
  arms?: GuideStep['arms'],
  /** Whoever guards the place is dead, so that nothing has to be fetched for the fight any more. */
  isFree = false,
  /** He has been called up just now. */
  isCalled = false,
): Guide {
  // Whoever comes back to him goes for all that the fight takes first, and he may be gone by then.
  const open = clue.steps.filter((step) => step.id !== GUARDIAN || isCalled);
  const all = open.flatMap((step): GuideStep[] => {
    // A closed chest gives the clue as it is opened, and an open one as it is searched. So each is
    // a step of its own, or the second would be done for the next clue.
    if (!step.do.some((d) => d.maybe)) return [step];
    return step.do.map((d, i) => {
      const id = `${step.id} ${i + 1}`;
      return { ...step, id, when: { ...step.when, before: [id] }, do: [d] };
    });
  });
  const meals = food === null || isFree ? null : clue.guardian ? MEALS_FOR_FIGHT : MEALS;
  const steps = all.map((step): GuideStep => ({
    ...(isFree ? without(step) : step),
    when: { ...step.when, has: { ...step.when.has, [clue.item]: 1 } },
    // The food is still needed for the fight.
    ...(step.id !== GUARDIAN && { room: REWARDS[clue.tier] }),
    note: describeTask(world, clue, s),
    ...(meals !== null && { meals }),
    ...(arms && { arms }),
    // Whoever dies there, or is attacked by another player, loses what is in the bag.
    ...(isWild(step) && { bag: 'none' as const }),
  }));
  return guideOf(clue.item, steps);
}

/** A step for somebody who has nothing to fear any more. */
const without = (step: GuideStep): GuideStep => {
  const safe = { ...step };
  delete safe.danger;
  delete safe.wants;
  return safe;
};

/** The same for the casket that was dug up. */
export const guideOfCasket = (room: number): Guide =>
  guideOf(CASKET, [
    {
      ...{ id: 'casket', when: { has: { [CASKET]: 1 } }, room, note: 'open the casket' },
      do: [{ interact: CASKET, option: 'Open' }],
    },
  ]);

const guideOf = (name: string, steps: GuideStep[]): Guide => ({
  ...{ id: name, name, steps, free: false, minutes: 5, risks: 'none' },
  requires: { quests: [], skills: {}, quest_points: 0, combat: 3, advised: {} },
  ...{ items: [], once: {}, spent: [], skips: {} },
});
