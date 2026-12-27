import type { Snapshot } from '@harness/protocol';
import { findResource, recipes } from '../facts.ts';

export interface LevelGoal {
  skill: string;
  level: number;
}

/** So many of something that can be gathered or made, counted from when the goal was given. */
export interface AmountGoal {
  item: string;
  count: number;
  /** Made, not gathered. */
  made?: true;
  /** It only has to be there in the end, however it is come by. Such as coins. */
  held?: true;
}

export interface ParsedGoal {
  levels: LevelGoal[];
  amounts: AmountGoal[];
  /** Quests to complete, by their names in the game. */
  quests?: string[];
  /** One of all these is enough. */
  either?: true;
  /** The levels and quests are all there is to it, so code can tell when it is reached. */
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
export const skillNames = [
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
/** The game's name for a skill, whatever the owner calls it. */
export function skillOf(text: string): string | null {
  const name = text.toLowerCase().trim();
  return skillNames.includes(name) ? name : (alias[name] ?? null);
}
const names = [...skillNames, ...Object.keys(alias)].sort((a, b) => b.length - a.length).join('|');
const LEVEL_FIRST = new RegExp(`\\b(?:level )?(\\d{1,2})(?: in)? (${names})\\b`, 'g');
const SKILL_FIRST = new RegExp(
  `\\b(${names})(?: skill)?(?: up)?(?: to)?(?: at)?(?: skill)?(?: level)? (\\d{1,2})\\b`,
  'g',
);
/** One level for several skills: "20 attack, strength and defence", or the other way round. */
const LIST = `(?:${names})(?:(?: ,)?(?: and)? (?:${names}))+`;
const LIST_AFTER = new RegExp(
  `\\b(\\d{1,2})(?: in)? (${LIST})(?= (?:,|then|and then|by|before|for|each|please)\\b| ,|$)`,
  'g',
);
const LIST_BEFORE = new RegExp(
  `(?<!\\d )(?<!\\d in )\\b(${LIST})(?: up)?(?: to)?(?: at)?(?: level)? (\\d{1,2})\\b`,
  'g',
);
/** "All skills to 99" names every one of them. */
const ALL = /\b(?:all|every)(?: of)?(?: the| my| your| other)?(?: \d+)? skills?\b/g;
const FILLER =
  /\b(and|then|get|to|reach|train|the|a|an|your|my|me|both|please|up|level|levels|in|skill|skills|until|i|want|you|have|at|least)\b/g;

const GATHER =
  /^(catch|catching|fish|fishing|mine|mining|cut|cutting|chop|chopping|gather|gathering|collect|collecting|get|bank)$/;
const MAKE =
  /^(make|making|cook|cooking|smith|smithing|smelt|smelting|craft|crafting|fletch|fletching|brew|brewing|mix|mixing|bake|baking|spin|spinning|cut|cutting|runecraft|runecrafting)$/;
/** May stand between "catch" and the number, or between two numbers. */
const BETWEEN = /^(and|then|up|down|to|at|least|about|another|more|exactly|a|total|of|,)$/;
/** What may follow the name of an item. "5 lobster pots" are no lobsters. */
const AFTER =
  /^(and|then|at|in|from|near|around|by|with|for|to|on|before|after|while|until|using|total|more|,)$/;

const singular = (name: string) => name.toLowerCase().replace(/s$/, '');
/** The proper name of something that can be made. */
const findProduct = (name: string): string | null =>
  recipes.find((r) => r.skill !== null && singular(r.product) === singular(name))?.product ?? null;

/**
 * Find amounts in a goal such as "catch 5000 lobsters". Only what is to be gathered or made, and only if
 * the words leave no doubt: the goal does not count as reached before.
 */
function parseAmounts(text: string): { amounts: AmountGoal[]; rest: string } {
  const words = text
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\b(\d+)k\b/g, '$1000')
    .replace(/[^a-z0-9]+/g, (gap) => (/[.,;:!?\n]/.test(gap) ? ' , ' : ' '))
    .trim()
    .split(' ');
  const amounts: AmountGoal[] = [];
  const rest: string[] = [];
  const doing = { gathering: false, making: false };
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if ((doing.gathering || doing.making) && /^\d+$/.test(word) && Number(word) > 0) {
      // The longest name that fits: "oak logs" before "oak".
      const [name, found] =
        [3, 2, 1]
          .filter((n) => {
            const next = words[i + 1 + n];
            return next === undefined || AFTER.test(next);
          })
          .map((n): [number, AmountGoal[]] => {
            const text = words.slice(i + 1, i + 1 + n).join(' ');
            // "Magic" is the skill, though it could be short for "Magic logs".
            if (skillOf(text)) return [n, []];
            const item = doing.gathering ? findResource(text)?.item : undefined;
            const product = doing.making ? findProduct(text) : null;
            const count = Number(word);
            return [
              n,
              [
                ...(item ? [{ item, count }] : []),
                ...(product ? [{ item: product, count, made: true as const }] : []),
              ],
            ];
          })
          .find(([, all]) => all.length > 0) ?? [];
      if (name !== undefined && found) {
        for (const amount of found) {
          const same = amounts.find((a) => a.item === amount.item);
          if (same) same.count = Math.max(same.count, amount.count);
          else amounts.push(amount);
        }
        rest.push('#');
        i += name;
        continue;
      }
    }
    const goesOn = BETWEEN.test(word);
    const [gathers, makes] = [GATHER.test(word), MAKE.test(word)];
    // "Catch and cook 100 trout" is both.
    doing.gathering = gathers || (doing.gathering && (goesOn || makes));
    doing.making = makes || (doing.making && (goesOn || gathers));
    rest.push(word);
  }
  return { amounts, rest: rest.join(' ') };
}

const simple = (text: string) =>
  text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z\d]+/g, ' ')
    .trim();
const QUEST_WORDS = /\b(quests?|complete|finish|do|start|begin)\b/g;

/** Find quests, but only where it is plain that a quest is meant and no place of that name. */
function parseQuests(text: string, names: string[]): { quests: string[]; rest: string } {
  let rest = simple(text);
  const isPlain = rest.search(QUEST_WORDS) >= 0;
  const quests: string[] = [];
  const all = names
    .map((name) => ({ name, short: simple(name).replace(/^the | quest$/g, '') }))
    .sort((a, b) => b.short.length - a.short.length);
  for (const { name, short } of all) {
    if (!isPlain && rest !== short && rest !== simple(name)) continue;
    const without = ` ${rest} `.replace(` ${short} `, ' , ');
    if (without === ` ${rest} `) continue;
    quests.push(name);
    rest = without.trim();
  }
  return { quests, rest: quests.length > 0 ? rest.replace(QUEST_WORDS, ' ') : text.toLowerCase() };
}

/**
 * Find levels, amounts and quests in a goal such as "get 15 Mining and mine 100 iron ore".
 * `questNames` are those of the game, once they are known.
 */
export function parseGoal(text: string, questNames: string[] = []): ParsedGoal {
  const { quests, rest: other } = parseQuests(text, questNames);
  const found = parseAmounts(other);
  const { amounts } = found;
  // The mark for an amount stays in between, so that no words meet that did not before.
  const each = (list: string, level: string) =>
    list
      .split(/ (?:, )?(?:and )?/)
      .map((name) => `${level} ${name}`)
      .join(' ');
  let rest = found.rest
    .replace(ALL, skillNames.join(' '))
    .replace(LIST_AFTER, (_, level: string, list: string) => each(list, level))
    .replace(LIST_BEFORE, (_, list: string, level: string) => each(list, level))
    .replace(/[ ,]+/g, ' ');
  const levels: LevelGoal[] = [];
  const add = (name: string, level: string) => {
    levels.push({ skill: alias[name] ?? name, level: Number(level) });
    return ' ';
  };
  rest = rest.replace(LEVEL_FIRST, (_, level: string, name: string) => add(name, level));
  rest = rest.replace(SKILL_FIRST, (_, name: string, level: string) => add(name, level));
  const valid = levels.filter((l) => l.level >= 2 && l.level <= 99);
  const complete =
    valid.length + quests.length > 0 && rest.replace(FILLER, ' ').replace(/[ ,]+/g, '') === '';
  return { levels: valid, amounts, ...(quests.length > 0 && { quests }), complete };
}

const levelOf = (s: Snapshot, skill: string) => s.stats[skill]?.level ?? 1;

export const missing = (s: Snapshot, goal: ParsedGoal): LevelGoal[] =>
  goal.levels.filter((l) => levelOf(s, l.skill) < l.level);

/** The quests of the goal that are not done. */
export const openQuests = (s: Snapshot, goal: ParsedGoal): string[] =>
  (goal.quests ?? []).filter((name) => !s.quests?.done.includes(name));

/** Where one part is enough: whether there is such a one. `few` are the amounts that are not there. */
export function hasOne(s: Snapshot, goal: ParsedGoal, few: AmountGoal[]): boolean {
  const all = goal.levels.length + goal.amounts.length + (goal.quests ?? []).length;
  const left = missing(s, goal).length + few.length + openQuests(s, goal).length;
  return goal.either === true && left < all;
}

/** Nothing of what code can check is left. */
export const isReached = (s: Snapshot, goal: ParsedGoal): boolean =>
  goal.complete &&
  (goal.either
    ? hasOne(s, goal, goal.amounts)
    : missing(s, goal).length === 0 && openQuests(s, goal).length === 0);

export const parts = (s: Snapshot, goal: ParsedGoal) =>
  goal.levels.map((l) => ({ label: l.skill, now: levelOf(s, l.skill), goal: l.level }));
