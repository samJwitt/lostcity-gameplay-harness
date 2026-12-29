import type {
  Condition,
  Doing,
  Guide,
  GuideStep,
  ItemSlot,
  NpcSeen,
  QuestFacts,
  Snapshot,
  Spot,
  World,
} from '@harness/protocol';
import { distance, isFood, named } from '../facts.ts';
import { describeAltar, isLow } from '../prayers.ts';
import { carried } from '../player.ts';
import { traveller } from '../whereabouts.ts';

/** What a character remembers of a quest that nothing in the game shows. */
export interface QuestMemory {
  /** The stage that it was last seen at. */
  at: number;
  /** The steps done since the quest came to that stage. */
  after: string[];
  /** How often each step has failed there. */
  failed: Record<string, number>;
  /** What was said, of the texts that the guide asks about. Lasts for the whole quest. */
  heard?: string[] | undefined;
  /** The page of the quest in the journal, as it was last read. */
  journal?: string | undefined;
  /** Messages up to this one are not listened to again. */
  silent?: number | undefined;
  /** What was worn, and is in the bank or in the bag for a while. Lasts as long. */
  laid?: string[] | undefined;
  /** Lanes that have held or given way. The ground stays the same for the whole quest. */
  lanes?: Record<string, boolean> | undefined;
  /** What was fetched because the way takes it, such as a rope. */
  fare?: string[] | undefined;
  /** Whether the bank has some of the food that was chosen, if that is known. */
  hasMeals?: boolean | undefined;
  /** The last message with each of the texts that a click is repeated for. */
  said?: Record<string, number> | undefined;
  /** Food came along to the last step that takes some. */
  fed?: boolean | undefined;
  /** The step with the fight that the character has run away from last. */
  lost?: string | undefined;
  /** The step that was begun and not ended, for going on in the middle of it. */
  open?: OpenStep | undefined;
  /** What the bag held before each step that brings something was first begun. */
  held?: Record<string, string[]> | undefined;
  /** The pictures of the windows that were looked at, by their parts, as they were last seen. */
  pictures?: Record<string, number> | undefined;
  /** Texts that only count when they are heard anew, and after which message. */
  anew?: Record<string, number> | undefined;
}

export interface OpenStep {
  step: string;
  /** Which of the things to do in it comes next. */
  part: number;
  /** The last message before it was clicked, or null if it was not. */
  acted: number | null;
  /** Where the character was. */
  from: Spot;
}

export const freshMemory = (at: number): QuestMemory => ({ at, after: [], failed: {} });

/** Whether the game has said a text of a step since the message with that number. */
export const hasSaid = ({ said }: QuestMemory, text: string, since: number) =>
  (said?.[text] ?? -1) > since;

const spoken = (text: string) => text.toLowerCase().replace(/[^a-z\d]+/g, ' ');

/** Remember what is said now, of the texts that some step asks about. */
export function listen(guide: Guide, s: Snapshot, memory: QuestMemory): void {
  for (const text of new Set(guide.steps.flatMap((step) => step.do.flatMap((d) => d.says ?? [])))) {
    // In a fight a message is soon gone from the list, so it is kept here.
    const has = (all: string) => spoken(all).includes(spoken(text).trim());
    const last = s.messages.findLast((m) => has(m.text))?.seq;
    // Whatever is said in a talk now came after the last message.
    const now = has(s.dialogue?.text.join(' ') ?? '') ? (s.messages.at(-1)?.seq ?? 0) + 0.5 : last;
    if (now !== undefined) (memory.said ??= {})[text] = now;
  }
  if (s.window?.pictures) memory.pictures = { ...memory.pictures, ...s.window.pictures };
  const { anew } = memory;
  const asked = guide.steps.flatMap(({ when, done }) =>
    [when, done].flatMap((c) => [...(c?.heard ?? []), ...(c?.unheard ?? [])]),
  );
  asked.push(...Object.keys(anew ?? {}));
  const open = asked.filter((text) => !memory.heard?.includes(text));
  if (open.length === 0) return;
  const shown = [
    s.dialogue?.text.join(' '),
    ...(s.dialogue?.choices ?? []),
    s.window?.text.join(' '),
  ].map((text) => ({ text: spoken(text ?? ''), seq: Infinity }));
  const said = [...shown, ...s.messages.map((m) => ({ text: spoken(m.text), seq: m.seq }))];
  const news = open.filter((text) => {
    const after = Math.max(anew?.[text] ?? -1, memory.silent ?? -1);
    return said.some((m) => m.seq > after && m.text.includes(spoken(text).trim()));
  });
  if (news.length > 0) memory.heard = [...new Set([...(memory.heard ?? []), ...news])];
}

/** The guide without the steps that will not come any more, since what ends them was heard. */
export function leftOf(guide: Guide, { heard = [] }: QuestMemory): Guide {
  const mayComeBack = new Set(guide.steps.flatMap((s) => s.forget ?? []));
  const isOver = ({ when }: GuideStep) =>
    when.unheard?.some((text) => heard.includes(text) && !mayComeBack.has(text));
  return { ...guide, steps: guide.steps.filter((s) => !isOver(s)) };
}

/** Take back what was heard, if a step has made it untrue. */
export function forget({ forget: texts }: GuideStep, s: Snapshot, memory: QuestMemory): void {
  if (!texts) return;
  memory.heard = memory.heard?.filter((text) => !texts.includes(text));
  memory.silent = s.messages.at(-1)?.seq;
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/\bquest\b/g, '')
    .replace(/[^a-z\d]+/g, '');

/** A quest by its name or its key in the scripts. */
export function findQuest(world: World, text: string): QuestFacts | null {
  const wanted = plain(text);
  if (!wanted) return null;
  const all = world.quests.map((quest) => ({ quest, names: [quest.name, quest.key].map(plain) }));
  const [found] = [
    ...all.filter(({ names }) => names.includes(wanted)),
    ...all.filter(
      ({ names }) => names[0] === wanted.replace(/^the/, '') || names[0] === `the${wanted}`,
    ),
    ...all.filter(({ names }) => wanted.length > 4 && wanted.includes(names[0]!)),
  ];
  return found?.quest ?? null;
}

export const guideFor = (world: World, quest: QuestFacts): Guide | null =>
  world.guides.find((g) => g.id === quest.key) ?? null;

/** Quest points so far, as the quests that are done give them. */
export const questPoints = (world: World, s: Snapshot): number =>
  world.quests.filter((q) => s.quests?.done.includes(q.name)).reduce((n, q) => n + q.points, 0);

/** What is still missing before a quest can be begun. */
export function unmet(world: World, guide: Guide, s: Snapshot): string[] {
  const { quests, skills, quest_points } = guide.requires;
  const names = quests.map((key) => world.quests.find((q) => q.key === key)?.name ?? key);
  const missing = names
    .filter((name) => !s.quests?.done.includes(name))
    .map((name) => `the quest "${name}"`);
  for (const [skill, level] of Object.entries(skills)) {
    const has = s.stats[skill]?.level ?? 1;
    if (has < level) missing.push(`${skill} ${level} (now ${has})`);
  }
  const points = questPoints(world, s);
  if (points < quest_points) missing.push(`${quest_points} quest points (now ${points})`);
  return missing;
}

/** The skills in which the character is below what the guide advises, in words, or nothing. */
export const belowAdvice = ({ requires }: Guide, s: Snapshot): string =>
  Object.entries(requires.advised)
    .map(([skill, level]) => ({ skill, level, now: s.stats[skill]?.level ?? 1 }))
    .filter(({ level, now }) => now < level)
    .map(({ skill, level, now }) => `${skill} ${level} (now ${now})`)
    .join(' and ');

/**
 * Whether something is the same with as many doses as asked for, "Serum 207 (1)", or with more.
 * Longer numbers count nothing, but tell one clue scroll from another.
 */
export const hasDoses = (asked: string) => {
  const parts = (name: string) => /^(.+?) ?\((\d)\)$/.exec(name);
  const [, what, least] = parts(asked) ?? [];
  return (name: string) => {
    const [, its, doses] = parts(name) ?? [];
    return what !== undefined && its === what && Number(doses) >= Number(least);
  };
};

/**
 * Whether something will do for what a guide asks for: any axe does for the cheapest one, something
 * that is filled for the same when it is empty, and more doses for fewer.
 */
export const willDo = (asked: string) => {
  const kind = /^Bronze (axe|pickaxe)$/.exec(asked)?.[1];
  const filled = asked.replace(/ \(empty\)$/, ' (filled)');
  const isEnough = hasDoses(asked);
  return (name: string) =>
    name === asked ||
    name === filled ||
    isEnough(name) ||
    (kind !== undefined && name.endsWith(` ${kind}`));
};

/** How many there are of what will do. */
export const countOf = (all: Record<string, number>, asked: string) => {
  const does = willDo(asked);
  return Object.entries(all).reduce((sum, [name, n]) => sum + (does(name) ? n : 0), 0);
};

/** Items that are asked for, less what is carried. */
export function lacking(needs: Record<string, number>, s: Snapshot): Record<string, number> {
  const has = carried(s);
  return Object.fromEntries(
    Object.entries(needs)
      .map(([item, n]) => [item, n - countOf(has, item)] as const)
      .filter(([, n]) => n > 0),
  );
}

const isHungry = (s: Snapshot, { fed }: QuestMemory) => !!fed && !s.inventory.some(isFood);

export function holds(
  c: Condition,
  at: number[],
  s: Snapshot,
  memory: QuestMemory,
  /** Without it, nothing is known about ways. */
  world?: World,
  /** What the quest takes, so it is no meal even if it could be eaten. */
  brought: readonly { item: string }[] = [],
): boolean {
  if (c.stage !== undefined && ![c.stage].flat().some((n) => at.includes(n))) return false;
  if (c.has && Object.keys(lacking(c.has, s)).length > 0) return false;
  const has = carried(s);
  if (c.lacks?.some((item) => countOf(has, item) > 0)) return false;
  if (c.any && !c.any.some((item) => countOf(has, item) > 0)) return false;
  if (c.wears && !c.wears.every((item) => s.worn.some((w) => willDo(item)(w.name)))) return false;
  const isMeal = (i: ItemSlot) => isFood(i) && !brought.some(({ item }) => item === i.name);
  if (c.meals_below && s.inventory.filter(isMeal).length >= c.meals_below) return false;
  const { seen } = c;
  const isSeen = (n: NpcSeen) => named(seen!.npc)(n) && n.options.includes(seen!.option);
  if (seen && !s.npcs.some(isSeen)) return false;
  const isIn = (areas: NonNullable<Condition['near']>) =>
    [areas].flat().some((a) => s.me.level === a.at.level && distance(s.me, a.at) <= a.within);
  if (c.near && !isIn(c.near)) return false;
  if (c.away && isIn(c.away)) return false;
  if (c.before?.some((id) => memory.after.includes(id))) return false;
  if (c.heard?.some((text) => !memory.heard?.includes(text))) return false;
  if (c.unheard?.some((text) => memory.heard?.includes(text))) return false;
  const page = spoken(memory.journal ?? '');
  const isWritten = (text: string) => page.includes(spoken(text).trim());
  if (c.written && !c.written.every(isWritten)) return false;
  if (c.unwritten?.some(isWritten)) return false;
  if (c.after?.some((id) => !memory.after.includes(id))) return false;
  if (c.meals !== undefined && !(memory.hasMeals && s.inventory.filter(isFood).length < c.meals)) {
    return false;
  }
  if (c.hungry !== undefined && c.hungry !== isHungry(s, memory)) return false;
  // Last, because it takes the longest to find out.
  if (!c.reach && !c.cut_off) return true;
  if (!world) return false;
  const who = traveller(s);
  const reaches = (spot: Spot) => world.reaches(s.me, spot, who);
  return !(c.reach?.some((spot) => !reaches(spot)) || c.cut_off?.some(reaches));
}

/** Whether nothing is left to do for a step. */
const isDone = (
  { items }: Guide,
  step: GuideStep,
  ...now: [number[], Snapshot, QuestMemory, World | undefined]
) => !holds(step.when, ...now, items) || (step.done !== undefined && holds(step.done, ...now));

/** Farther from where a step was broken off than this, it is begun afresh. */
const STILL_THERE = 25;

export const isStillThere = ({ me }: Snapshot, { from }: OpenStep): boolean =>
  me.level === from.level && distance(me, from) <= STILL_THERE;

/** The step that was broken off in the middle, if the character is still about there. */
export function halfDone(guide: Guide, s: Snapshot, memory: QuestMemory): GuideStep | null {
  const { open } = memory;
  if (!open || open.part === 0 || !isStillThere(s, open)) return null;
  const step = guide.steps.find(({ id, do: { length } }) => id === open.step && open.part < length);
  // Nobody goes on with a fight that was too hard, once there is nothing left to eat.
  const isTooMuch = step?.when.hungry === false || memory.lost === step?.id;
  return step && !(isTooMuch && isHungry(s, memory)) ? step : null;
}

/**
 * The next step of a guide, or null if it has none for how things are. One that has brought what
 * it was for may still have to lead out again, so what was broken off comes first.
 */
export const nextStep = (
  guide: Guide,
  at: number[],
  s: Snapshot,
  memory: QuestMemory,
  world?: World,
): GuideStep | null =>
  halfDone(guide, s, memory) ??
  guide.steps.find((step) => !isDone(guide, step, at, s, memory, world)) ??
  null;

function describeDoing(doing: Doing): string {
  const { talk, interact, option, use, on, take, kill, wear, make, buy, at, owner, choose, loot } =
    doing;
  const { shown, press, enter, cast, remove, drive, seek, to, level } = doing;
  const where = at ? ` at ${at.x},${at.z},${at.level}` : '';
  const says = choose?.length ? `, and say: ${choose.map((c) => `"${c}"`).join(', then ')}` : '';
  if (owner) return `Only the owner can do this: ${owner}`;
  if (talk) return `Talk to ${talk}${where}${says}`;
  if (interact) {
    return `${option} ${interact}${where}${says}${shown ? ', if the plan shows it the wrong way' : ''}`;
  }
  if (use) return `Use ${use} on ${on}${where}${says}`;
  if (take) return `Take ${take}${where}`;
  if (kill) {
    const which = level ? ` of level ${level}` : '';
    return `Kill ${kill}${which}${where}${loot ? ` for ${loot.join(', ')}` : ''}`;
  }
  if (drive) return `Drive ${drive}${where} to ${to!.x},${to!.z}, with ${option}`;
  if (seek) return `Go where ${seek} says, with ${option}`;
  if (wear) return `Wear ${wear}`;
  if (buy) return `Buy ${buy}${where}`;
  if (make) return `Make ${make}`;
  if (press !== undefined) return `Press ${press}`;
  if (enter !== undefined) return `Enter ${enter}`;
  if (cast) return `Cast ${cast}${on ? ` on ${on}` : ''}${where}`;
  if (remove) return `Take off ${remove === true ? 'everything' : remove}`;
  return `Go${where}`;
}

/** A step in words, for the owner and the model. */
export const describeStep = (step: GuideStep): string =>
  step.note ?? step.do.map(describeDoing).join('. ');

/** What a step is about, for looking it up in the scripts. */
export const subjects = (step: GuideStep): string[] =>
  step.do.flatMap(({ talk, interact, on, kill, use, take, drive, seek }) => [
    ...new Set(
      [talk, interact, on, kill, use, take, drive, seek].filter((name) => name !== undefined),
    ),
  ]);

/** What is still to be brought for a quest that is this far, with how to come by it. */
export function itemsToGet(
  guide: Guide,
  at: number[],
  s: Snapshot,
  bank: Record<string, number> | null,
): {
  item: string;
  count: number;
  how: string;
  inBank: number;
  isLater: boolean;
  isOptional: boolean;
}[] {
  const has = carried(s);
  const from = Math.min(...at);
  const isThere = ([item, n]: [string, number]) =>
    countOf(has, item) + countOf(bank ?? {}, item) >= n;
  // Steps that make something are over once it is there, or in the bank.
  const ahead = guide.steps.filter(
    ({ when, done }) =>
      (when.stage === undefined || Math.max(...[when.stage].flat()) >= from) &&
      !when.lacks?.some((item) => has[item]) &&
      !(done?.has && Object.entries(done.has).every(isThere)),
  );
  const needed = (item: string) =>
    ahead.reduce((n, step) => n + (step.needs?.[item] ?? 0) + (step.wants?.[item] ?? 0), 0);
  const isAsked = (step: GuideStep, item: string) =>
    step.needs?.[item] !== undefined || step.wants?.[item] !== undefined;
  // What only comes after a place that nobody gets into with it stays in the bank until then, and
  // so does what would take the room of food.
  const bare = ahead.findIndex((step) => step.bag);
  const before = ahead.slice(0, bare + (ahead[bare]?.bag === 'none' ? 1 : 0));
  const isLater = (item: string) => bare > 0 && !before.some((step) => isAsked(step, item));
  // Without what is only wanted, it can be done too.
  const isOptional = (item: string) => !guide.steps.some((step) => step.needs?.[item]);
  return guide.items
    .map(({ item, count, how, later = false }) => ({
      ...{ item, how, count: Math.min(count, needed(item)) - countOf(has, item) },
      inBank: countOf(bank ?? {}, item),
      isLater: later || isLater(item),
      isOptional: isOptional(item),
    }))
    .filter(({ count }) => count > 0);
}

const TAKES: Record<string, string> = { magic: ' and the runes', ranged: ' and the arrows' };

/** From which level its fights go well, in words. */
export function fightsFrom({ requires: { combat, skilled } }: Guide): string {
  if (!skilled) return `from combat level ${combat}`;
  const skills = Object.entries(skilled.skills).map(
    ([skill, level]) => `${skill} ${level}${TAKES[skill] ?? ''}`,
  );
  return `from combat level ${combat}, or from ${skilled.combat} with ${skills.join(' and ')}`;
}

/** How many combat levels the character is short of what its fights take. */
export function strain({ requires: { combat, skilled } }: Guide, s: Snapshot): number {
  const isAble =
    skilled &&
    Object.entries(skilled.skills).every(([skill, level]) => (s.stats[skill]?.level ?? 1) >= level);
  const least = isAble ? Math.min(skilled.combat, combat) : combat;
  return Math.max(0, least - s.me.combatLevel);
}

/** That the prayer points are low for these steps, or null if they are not or no prayer is known. */
export function lowOnPoints(world: World, steps: GuideStep[], s: Snapshot): string | null {
  const { level = 1, now = level } = s.stats['prayer'] ?? {};
  const names = new Set(steps.flatMap((step) => step.do.flatMap((d) => d.pray ?? [])));
  const known = [...names].filter((name) => level >= (world.prayers[name]?.level ?? Infinity));
  if (known.length === 0 || !isLow(s)) return null;
  return `PRAYER: only ${now} of ${level} points are left for ${known.join(' and ')}. An altar fills them up, and quest_step goes there by itself before such a fight if that is not too far round: ${describeAltar(world, s)}. A dose of a Prayer potion gives back 7 and a quarter of the level, and is only for in the fight. Without points the fights go on without it.`;
}

/** What is known of a quest that the goal asks for, for the model. */
export function describeQuest(
  world: World,
  name: string,
  s: Snapshot,
  bank: Record<string, number> | null,
  memory: ReadonlyMap<string, QuestMemory>,
): string {
  const quest = findQuest(world, name)!;
  const guide = guideFor(world, quest);
  if (!guide) return `QUEST ${name}: there is no guide for it, so quest_step cannot do it.`;
  const at = memory.get(quest.key)?.at ?? 0;
  const unfit = belowAdvice(guide, s);
  const lacks = s.quests?.started.includes(name) ? [] : unmet(world, guide, s);
  const isOf = (optional: boolean) =>
    itemsToGet(guide, [at], s, bank)
      .filter(({ isOptional }) => isOptional === optional)
      .map(({ item, count, how, inBank }) => {
        const missing = count - inBank;
        return missing > 0 ? `${missing} ${item} (${how})` : `${count} ${item} (in the bank)`;
      });
  const [items, extras] = [isOf(false), isOf(true)];
  return [
    `QUEST ${name}: quest_step does it by a guide, in about ${guide.minutes} minutes.`,
    lacks.length > 0 && `Before it can begin it takes ${lacks.join(' and ')}.`,
    items.length > 0 && `Still to bring: ${items.join('; ')}.`,
    extras.length > 0 &&
      `It can be done without these, which help in its fights: ${extras.join('; ')}.`,
    guide.risks !== 'none' && `Risks: ${guide.risks}.`,
    strain(guide, s) > 0 && `Its fights go well ${fightsFrom(guide)}.`,
    lowOnPoints(world, guide.steps, s),
    guide.requires.gear !== undefined &&
      `They go well with weapon, shield and full armour of ${guide.requires.gear}, or better.`,
    guide.requires.food !== undefined &&
      `Banks are out of reach for long, so a bag of food only lasts if each meal heals ${guide.requires.food} or more.`,
    unfit.length > 0 && `Its traps and climbs go well from ${unfit}.`,
  ]
    .filter(Boolean)
    .join(' ');
}
