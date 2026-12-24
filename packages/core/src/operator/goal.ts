import type { Snapshot } from '@harness/protocol';

export interface LevelGoal {
  skill: string;
  level: number;
}

export interface ParsedGoal {
  levels: LevelGoal[];
  /** The levels are all there is to it, so code can tell when it is reached. */
  complete: boolean;
}

/** Other words that owners use for skills. Not verbs: "mine 40 tin ore" is no level. */
const alias: Record<string, string> = {
  defense: 'defence',
  hp: 'hitpoints',
  hitpoint: 'hitpoints',
  range: 'ranged',
  ranging: 'ranged',
  mage: 'magic',
  woodcut: 'woodcutting',
  runecrafting: 'runecraft',
};
const skills = [
  'attack',
  'defence',
  'strength',
  'hitpoints',
  'ranged',
  'prayer',
  'magic',
  'cooking',
  'woodcutting',
  'fletching',
  'fishing',
  'firemaking',
  'crafting',
  'smithing',
  'mining',
  'herblore',
  'agility',
  'thieving',
  'runecraft',
];
const names = [...skills, ...Object.keys(alias)].sort((a, b) => b.length - a.length).join('|');
const LEVEL_FIRST = new RegExp(`\\b(?:level )?(\\d{1,2})(?: in)? (${names})\\b`, 'g');
const SKILL_FIRST = new RegExp(
  `\\b(${names})(?: up)?(?: to)?(?: at)?(?: level)? (\\d{1,2})\\b`,
  'g',
);
const FILLER =
  /\b(and|then|get|to|reach|train|the|a|an|your|my|me|both|please|up|level|levels|in|skill|skills|until|i|want|you|have|at|least)\b/g;

/** Find skill levels in a goal such as "get 15 Mining and 15 Woodcutting". */
export function parseGoal(text: string): ParsedGoal {
  let rest = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const levels: LevelGoal[] = [];
  const add = (name: string, level: string) => {
    levels.push({ skill: alias[name] ?? name, level: Number(level) });
    return ' ';
  };
  rest = rest.replace(LEVEL_FIRST, (_, level: string, name: string) => add(name, level));
  rest = rest.replace(SKILL_FIRST, (_, name: string, level: string) => add(name, level));
  const valid = levels.filter((l) => l.level >= 2 && l.level <= 99);
  const complete = valid.length > 0 && rest.replace(FILLER, ' ').trim() === '';
  return { levels: valid, complete };
}

const levelOf = (s: Snapshot, skill: string) => s.stats[skill]?.level ?? 1;

export const missing = (s: Snapshot, goal: ParsedGoal): LevelGoal[] =>
  goal.levels.filter((l) => levelOf(s, l.skill) < l.level);

export const parts = (s: Snapshot, goal: ParsedGoal) =>
  goal.levels.map((l) => ({ label: l.skill, now: levelOf(s, l.skill), goal: l.level }));
