import type { Guide, Snapshot, World } from '@harness/protocol';
import { recipes, resources } from '../facts.ts';
import { fighting } from '../operator/describe.ts';
import type { PastObjective } from '../store.ts';
import {
  belowAdvice,
  fightsFrom,
  itemsToGet,
  questPoints,
  strain,
  unmet,
} from '../quests/guide.ts';
import { describeGear } from '../skills/gear.ts';
import { xpForLevel } from '../skills/until.ts';

/**
 * Works out which goals are possible now, with what speaks for and against each. The choice is
 * the model's (PLAN.md, section 8.6).
 */

export interface Candidate {
  text: string;
  minutes: number;
  /** What it gives, and what it opens up. */
  gives: string[];
  /** What is needed, and what of it there is. */
  needs: string[];
  risks: string;
  /** Ways to get there, with what they take. */
  ways: string[];
}

const MOST_CANDIDATES = 8;
const MOST_QUESTS = 5;
const MOST_NEEDED = 2;
const MOST_WAYS = 5;
/** What takes more than this is no way to train. */
const MOST_TAKEN = 2;
/** To get something that is neither in the bag nor in the bank, in minutes. */
const FETCH_MINUTES = 5;
const HIGHEST = 99;
const HOUR = 60;

const melee = ['attack', 'strength', 'defence'];
/** What the harness can train so far. The rest comes with milestone M7. */
const gathered = new Set(['mining', 'woodcutting', 'fishing']);
const made = new Set([
  'cooking',
  'smithing',
  'crafting',
  'fletching',
  'herblore',
  'runecraft',
  'firemaking',
]);

const levelOf = (s: Snapshot, skill: string) => s.stats[skill]?.level ?? 1;
const capital = (skill: string) => skill[0]!.toUpperCase() + skill.slice(1);

export const questGoal = (name: string) => `Complete the quest "${name}"`;
export const levelGoal = (levels: Record<string, number>) =>
  `Get ${Object.entries(levels)
    .map(([skill, level]) => `${level} ${capital(skill)}`)
    .join(' and ')}`;

interface Method {
  name: string;
  level: number;
  xp: number;
  takes: string[];
}

/** What can be gathered or made in a skill, by level. */
function methods(skill: string): Method[] {
  const from = gathered.has(skill)
    ? resources
        .filter((r) => r.skill === skill)
        .map((r) => ({ name: r.item, level: r.level, xp: r.xp, takes: r.needs }))
    : recipes
        .filter((r) => r.skill === skill)
        .map((r) => ({
          name: r.product,
          level: r.level,
          xp: r.xp / r.makes,
          takes: r.materials.map(({ item, count }) => (count > 1 ? `${count} ${item}` : item)),
        }));
  // Of those that come at the same level, the one that takes the least comes first.
  return from
    .filter((m) => m.xp > 0)
    .sort((a, b) => a.level - b.level || a.takes.length - b.takes.length || b.xp - a.xp);
}

export const canTrain = (skill: string): boolean =>
  fighting.has(skill) || (gathered.has(skill) && resources.length > 0) || made.has(skill);

/** A guess at the experience for each hour, for as long as it has not been measured. */
export function guessRate(skill: string, level: number): number {
  if (fighting.has(skill)) return 1500 + 200 * level;
  const best = Math.max(5, ...methods(skill).map((m) => (m.level <= level ? m.xp : 0)));
  return best * (gathered.has(skill) ? 200 : 400);
}

/** Hours to get a skill from what it is now to a level. */
export function hoursTo(
  s: Snapshot,
  skill: string,
  level: number,
  rates: Record<string, number>,
): number {
  let xp = s.stats[skill]?.xp ?? 0;
  let hours = 0;
  const now = levelOf(s, skill);
  for (let l = now; l < level; l++) {
    const left = Math.max(0, xpForLevel(l + 1) - xp);
    // Better methods come with the levels, so what was measured now only counts for a while.
    const measured = rates[skill] && rates[skill] * (guessRate(skill, l) / guessRate(skill, now));
    hours += left / (measured || guessRate(skill, l));
    xp += left;
  }
  return hours;
}

export interface Known {
  world: World;
  s: Snapshot;
  bank: Record<string, number> | null;
  /** Experience for each hour, by skill, as it was measured. */
  rates: Record<string, number>;
  /** What has led nowhere lately, or what the owner did not want. */
  avoid: Pick<PastObjective, 'text'>[];
  /** What is going on, or planned by the owner. */
  taken: string[];
  /** Quests that wait for the owner. */
  waiting: string[];
}

/** Quests with a guide that are not done, and what each still takes before it can be begun. */
export function openGuides({
  world,
  s,
}: Pick<Known, 'world' | 's'>): { guide: Guide; lacks: string[] }[] {
  return world.guides
    .filter((g) => !s.quests?.done.includes(g.name))
    .map((guide) => ({ guide, lacks: unmet(world, guide, s) }));
}

/** Quests whose guides name this one as a condition, however far down the line. */
function opens(world: World, key: string, seen = new Set<string>()): string[] {
  for (const g of world.guides) {
    if (!g.requires.quests.includes(key) || seen.has(g.name)) continue;
    seen.add(g.name);
    opens(world, g.id, seen);
  }
  return [...seen];
}

function questCandidate({ world, s, bank }: Known, guide: Guide): Candidate {
  const quest = world.quests.find((q) => q.key === guide.id)!;
  const items = itemsToGet(guide, [0], s, bank);
  const missing = items.filter((i) => i.inBank < i.count && !i.isOptional);
  const isBegun = s.quests?.started.includes(guide.name) ?? false;
  const later = opens(world, guide.id);
  const unfit = belowAdvice(guide, s);
  return {
    text: questGoal(guide.name),
    minutes: guide.minutes + missing.length * FETCH_MINUTES,
    gives: [
      `${quest.points} quest ${quest.points === 1 ? 'point' : 'points'}`,
      ...Object.entries(quest.xp).map(([skill, xp]) => `${Math.floor(xp)} ${skill} xp`),
      ...Object.entries(quest.items).map(([item, n]) => (n > 1 ? `${n} ${item}` : item)),
      ...(later.length > 0 ? [`opens ${later.join(', ')}`] : []),
    ],
    needs: [
      ...missing.map(({ item, count, inBank, how }) => `${count - inBank} ${item} (${how})`),
      ...(items.length > 0 && missing.length === 0 ? ['nothing, all items are in the bank'] : []),
      ...(items.length === 0 && !isBegun ? ['nothing to bring'] : []),
      ...(isBegun ? ['it is begun already'] : []),
    ],
    risks: [
      ...(guide.risks === 'none' ? [] : [guide.risks]),
      ...(strain(guide, s) > 0
        ? [`its fights go well ${fightsFrom(guide)}, and it is ${s.me.combatLevel}`]
        : []),
      ...(unfit ? [`its traps and climbs go well from ${unfit}`] : []),
    ].join('; '),
    ways: [],
  };
}

function levelCandidate(k: Known, levels: Record<string, number>, gives: string[]): Candidate {
  const { s, rates } = k;
  const skills = Object.keys(levels);
  const hours = skills.reduce((n, skill) => n + hoursTo(s, skill, levels[skill]!, rates), 0);
  const ways = skills.flatMap((skill) => {
    const [now, goal] = [levelOf(s, skill), levels[skill]!];
    const all = methods(skill).filter((m) => m.level < goal);
    // The best that is possible already, and all that comes on the way.
    const ready = all
      .filter((m) => m.level <= now)
      .sort((a, b) => a.takes.length - b.takes.length || b.xp - a.xp)
      .slice(0, 2);
    const later = all
      .filter((m) => m.level > now && m.takes.length <= MOST_TAKEN)
      .slice(0, MOST_WAYS - ready.length);
    return [...ready, ...later].map(
      (m) =>
        `${m.name} from level ${m.level}, ${m.xp} xp${m.takes.length > 0 ? `, takes ${m.takes.join(' and ')}` : ''}`,
    );
  });
  const isFight = skills.some((skill) => fighting.has(skill));
  return {
    text: levelGoal(levels),
    minutes: Math.max(1, Math.round(hours * HOUR)),
    gives,
    needs: [],
    risks: isFight ? 'fights cost food, and a death costs what is carried' : '',
    ways,
  };
}

/** Levels take longer and longer, so the later goals are closer together. */
const LATE = 60;
const milestone = (level: number) => {
  const step = level < LATE ? 10 : 5;
  return Math.min(HIGHEST, Math.floor(level / step) * step + step);
};

/** Levels that a guide asks for and the character has not got, if they can all be trained. */
function levelsFor(s: Snapshot, guide: Guide): Record<string, number> | null {
  const open = Object.entries(guide.requires.skills).filter(([skill, n]) => levelOf(s, skill) < n);
  return open.length > 0 && open.every(([skill]) => canTrain(skill))
    ? Object.fromEntries(open)
    : null;
}

/** Up to eight goals that are possible now. */
export function candidates(k: Known): Candidate[] {
  const { s } = k;
  const isOpen = (c: Candidate) =>
    !k.taken.includes(c.text) && !k.avoid.some((a) => a.text === c.text);
  const guides = openGuides(k).filter(({ guide }) => !k.waiting.includes(guide.name));
  const ready = guides.filter(({ lacks }) => lacks.length === 0).map(({ guide }) => guide);
  const quests = ready
    .sort((a, b) => Number(strain(a, s) > 0) - Number(strain(b, s) > 0) || a.minutes - b.minutes)
    .map((guide) => questCandidate(k, guide))
    .filter(isOpen);

  /** What stands between the character and a quest, by how many quests it is for. */
  const needed = new Map<string, { levels: Record<string, number>; for: string[] }>();
  for (const { guide } of guides) {
    const levels = levelsFor(s, guide);
    if (!levels) continue;
    const text = levelGoal(levels);
    const entry = needed.get(text) ?? { levels, for: [] };
    entry.for.push(guide.name);
    needed.set(text, entry);
  }
  const forQuests = [...needed.values()]
    .sort((a, b) => b.for.length - a.for.length)
    .map((n) => levelCandidate(k, n.levels, [`is needed for ${n.for.join(', ')}`]))
    .filter(isOpen);

  const fightTo = milestone(Math.min(...melee.map((skill) => levelOf(s, skill))));
  const fights = Object.fromEntries(
    melee.filter((skill) => levelOf(s, skill) < fightTo).map((skill) => [skill, fightTo]),
  );
  const weak = ready.filter((g) => strain(g, s) > 0).map((g) => g.name);
  const others = [...gathered, ...made, 'ranged', 'magic'].filter(
    (skill) => canTrain(skill) && levelOf(s, skill) < HIGHEST,
  );
  const levels = [
    ...(Object.keys(fights).length > 0
      ? [
          levelCandidate(k, fights, [
            'fights go better',
            ...(weak.length > 0 ? [`helps with ${weak.join(', ')}`] : []),
          ]),
        ]
      : []),
    ...others
      .map((skill) => {
        const goal = milestone(levelOf(s, skill));
        const more = methods(skill).filter((m) => m.level > levelOf(s, skill) && m.level <= goal);
        const gives = gathered.has(skill) ? ['brings things to sell and to make things of'] : [];
        const opened =
          more.length > 0
            ? [
                `opens ${more
                  .slice(0, 4)
                  .map((m) => m.name)
                  .join(', ')}`,
              ]
            : [];
        return levelCandidate(k, { [skill]: goal }, [...opened, ...gives]);
      })
      .sort((a, b) => a.minutes - b.minutes),
  ].filter(isOpen);

  const first = [...quests.slice(0, MOST_QUESTS), ...forQuests.slice(0, MOST_NEEDED)];
  const rest = [...levels, ...quests.slice(MOST_QUESTS), ...forQuests.slice(MOST_NEEDED)];
  return [...first, ...rest].slice(0, MOST_CANDIDATES);
}

/** What the character has got to, in a few lines. */
export function standing({ world, s, bank }: Known): string[] {
  const levels = Object.entries(s.stats).filter(([, stat]) => stat.level > 1);
  const coins = (bank?.['Coins'] ?? 0) + (s.inventory.find((i) => i.name === 'Coins')?.count ?? 0);
  const done = s.quests?.done ?? [];
  const gear = describeGear(world, s, bank);
  return [
    `LEVELS combat ${s.me.combatLevel}; ${levels.map(([n, stat]) => `${n} ${stat.level}`).join(', ')}; others 1`,
    `QUESTS ${done.length} done${done.length > 0 ? ` (${done.join(', ')})` : ''}, ${questPoints(world, s)} quest points${s.quests && s.quests.started.length > 0 ? `; begun ${s.quests.started.join(', ')}` : ''}`,
    `COINS ${coins}${bank === null ? ', and what is in the bank is not known yet' : ''}`,
    ...(gear ? [gear] : []),
  ];
}

export function describeCandidate(id: string, c: Candidate): string {
  const time = c.minutes < 90 ? `${c.minutes} min` : `${Math.round(c.minutes / HOUR)} h`;
  return [
    `${id} ${c.text}. About ${time}.`,
    c.gives.length > 0 && `Gives: ${c.gives.join(', ')}.`,
    c.needs.length > 0 && `Needs: ${c.needs.join('; ')}.`,
    c.ways.length > 0 && `Ways: ${c.ways.join('; ')}.`,
    c.risks && `Risks: ${c.risks}.`,
  ]
    .filter(Boolean)
    .join(' ');
}
