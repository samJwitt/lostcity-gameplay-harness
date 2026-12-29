import type { Collision } from './collision.ts';
import type { Scenery, SceneryType } from './scenery.ts';
import type { Coord, Outcome, Scripts, Use } from './script.ts';

/** A way from one tile to another that is not a step: a ladder, a boat, a gate with a toll. */
export interface Link {
  from: Coord;
  to: Coord;
  /** What to use there: where it is, its name, and the menu option. */
  use: Coord & { name: string; option: string; npc: boolean };
  /** What to answer when asked, tried in this order. */
  answers: string[];
  /** How long it takes, as steps. */
  cost: number;
  levels: Record<string, number>;
  /** Items used up or needed. */
  items: Record<string, number>;
  /** The items are kept, such as tools, so nobody needs more of them for several such ways. */
  keeps?: true;
  /** One of these has to be at hand, such as any axe. The one that is easiest to get comes first. */
  oneOf?: string[];
  /** Whichever of them is in the bag is used on it, and is kept. What is worn does it by itself. */
  applied?: true;
  /** It only opens the way, which then has to be walked. */
  opens?: true;
  /** Quests that have to be done. */
  quests?: string[];
  /** The stages from which such a quest will do, where that is before its end. */
  stages?: Record<string, number>;
  /** The stages of a quest at which it lets nobody through who has come so far. */
  shut?: Record<string, number[]>;
  /** No weapons or armour may be carried. */
  unarmed?: true;
  /** Magic takes the character there, which does no good to these. Nobody who carries one goes. */
  breaks?: string[];
  /** An item to use on it, which is kept, instead of the option. */
  with?: string;
  /** It hurts, or it may fail and then has to be tried again from wherever that has led to. */
  risky?: true;
  /** The button to press in the window that opens at the end. */
  press?: number;
  /** What to know before going there. */
  note?: string;
  /** It leads to one of many places far away, of which `to` is only one. */
  astray?: true;
}

/** A door that opens for anyone. */
export interface Door extends Coord {
  id: number;
  name: string;
  option: string;
}

const CLIMB = 6;
/** Falling hurts, so this is only for where it saves a long way round. */
const RISK = 150;
/** Whoever walks past these is hurt for sure, and again and again who stands before them. */
const TRAPS = /^upass_speartrap$/;
const MOST_ANSWERS = 3;
/** Walls and doors, straight and diagonal. */
const isDoor = ({ shape, type }: Scenery) => type.blocks && (shape < 4 || shape === 9);
/** Parts of random events and games, which come and go. */
const NOT_THERE = /^(macro_|castlewars_|trawler|agilityarena|duel|tutorial)/;

/** The doors that anyone can open, by asking the game's own scripts. */
export function findDoors(all: Scenery[], scripts: Scripts): Map<Scenery, Door> {
  const doors = new Map<Scenery, Door>();
  for (const it of all) {
    const { type, level, x, z, angle, shape } = it;
    if (!isDoor(it) || NOT_THERE.test(type.key)) continue;
    for (const [i, option] of type.options.entries()) {
      const trigger = option && scripts.trigger(i + 1, type.key, type.category);
      // An open one would only be closed.
      if (!trigger || /^close/i.test(option)) continue;
      const loc = { level, x, z };
      const { opens, to, levels, items, quests, risky } = scripts.outcome(trigger, {
        name: type.key,
        next: type.next,
        at: { ...loc, x: x + 9 },
        loc,
        angle,
        shape,
      });
      // Half of a gate looks for the other half, which is next to it, and opens that.
      const half = /~open_outer_gate|= gate_main_closed/.test(scripts.text(trigger));
      if (
        !(opens || half) ||
        to ||
        risky ||
        Object.keys({ ...levels, ...items, ...quests }).length > 0
      ) {
        continue;
      }
      doors.set(it, { ...loc, id: type.id, name: type.name ?? '', option });
      break;
    }
  }
  return doors;
}

/** What a trapdoor leads to, once it has been opened. */
function inside(type: SceneryType, use: Use, scripts: Scripts): [string, Outcome] {
  for (const [i, option] of type.options.entries()) {
    const trigger = option && scripts.trigger(i + 1, type.key, type.category);
    if (!trigger) continue;
    const outcome = scripts.outcome(trigger, { ...use, name: type.key, next: type.next });
    if (outcome.to) return [option, outcome];
  }
  return [
    '',
    {
      ...{ to: null, complete: true, opens: false, becomes: null },
      ...{ levels: {}, items: {}, quests: [], stages: {}, shut: {}, risky: false, asks: [] },
    },
  ];
}

/** What comes of using something, with every way to answer what is asked. */
function* replies(
  trigger: string,
  use: Use,
  scripts: Scripts,
  answers: string[] = [],
): Generator<[string[], Outcome]> {
  const outcome = scripts.outcome(trigger, use, answers);
  if (outcome.asks.length === 0 || outcome.to || answers.length >= MOST_ANSWERS) {
    yield [answers, outcome];
  } else for (const a of outcome.asks) yield* replies(trigger, use, scripts, [...answers, a]);
}

/**
 * Some ways end on a tile that can only be walked off, such as a broken fence or a mud patch. On
 * another level it is the wrong side of a ladder, over furniture.
 */
const canLand = (walls: Collision, { level }: Scenery, { to, complete }: Outcome) =>
  to !== null &&
  (walls.canStand(to.level, to.x, to.z) ||
    (complete && to.level === level && walls.exits(level, to.x, to.z) !== 0));

const way = ({ from, to }: Link) => JSON.stringify([from, to]);

/** Ladders, stairs, trapdoors, stiles and whatever else moves the character by itself. */
export function* findLinks(
  all: Scenery[],
  scripts: Scripts,
  walls: Collision,
  doors: Map<Scenery, Door>,
  types: Map<string, SceneryType>,
): Generator<Link> {
  const isBlocked = ({ level, x, z }: Coord) => !walls.canStand(level, x, z);
  for (const it of all) {
    const { type, level, x, z, angle, shape } = it;
    if (doors.has(it) || NOT_THERE.test(type.key) || !type.options.some(Boolean)) continue;
    const loc = { level, x, z };
    /** Where it leads without any questions, so that nobody asks for the way in vain. */
    const plain = new Set<string>();
    const asked: Link[] = [];
    for (const [i, option] of type.options.entries()) {
      // Talks with what is no character are reviewed by hand, as those with characters are.
      if (!option || option === 'Talk-to') continue;
      const trigger = scripts.trigger(i + 1, type.key, type.category);
      if (!trigger) continue;
      for (const at of walls.around(it)) {
        const isTrap = TRAPS.test(type.key);
        if (isTrap && at.x === x) continue;
        const from = { level, ...at };
        const use = { name: type.key, next: type.next, at: from, loc, angle, shape, isBlocked };
        for (const [answers, first] of replies(trigger, use, scripts)) {
          const opened = !first.to && first.becomes ? types.get(first.becomes) : undefined;
          const [then, through] = opened ? inside(opened, use, scripts) : [option, first];
          const { to, levels, items, quests, stages, shut, risky, instead } = through;
          if (!to || !canLand(walls, it, through)) continue;
          if (to.level === level && to.x === from.x && to.z === from.z) continue;
          const link: Link = {
            ...{
              from,
              to,
              answers,
              cost: isTrap ? 1 : risky ? RISK : CLIMB,
              levels,
              items,
            },
            use: { ...loc, name: type.name ?? '', option: then, npc: false },
            ...(quests.length > 0 && { quests, stages }),
            ...(Object.keys(shut).length > 0 && { shut }),
            ...(risky && { risky }),
          };
          const ways = instead ? [link, { ...link, items: {}, ...instead }] : [link];
          if (answers.length > 0) asked.push(...ways);
          else {
            plain.add(way(link));
            yield* ways;
          }
        }
      }
    }
    yield* asked.filter((link) => !plain.has(way(link)));
  }
}
