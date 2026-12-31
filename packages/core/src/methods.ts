import { chanceOf, inWilderness, oddsAt } from '@harness/protocol';
import type {
  Course,
  Lair,
  Recipe,
  Resource,
  Snapshot,
  Spell,
  Spot,
  Theft,
  World,
} from '@harness/protocol';
import { findResource, named, serves } from './facts.ts';
import { bagOf, questsFirst, stationsFor, together, type Holdings } from './recipes.ts';
import type { Player } from './player.ts';
import { describeRunes, gives, holdsStaff, runesToBring } from './spells.ts';
import { describeStaff, stavesFor } from './staves.ts';
import { traveller } from './whereabouts.ts';
import { callSpot, describeFights, marksFor, mayLeave, workplacesFor } from './workplaces.ts';

/**
 * The ways to train each skill (PLAN.md, section 7.3), from what the knowledge pack says. It is a
 * table to choose from: what suits the character now, what comes next, and what is missing. The
 * choice is the model's.
 */
export interface TrainingMethod {
  skill: string;
  /** What to call it: what is gathered or made, who is robbed, the course, spell or bones. */
  name: string;
  level: number;
  /** Experience each time it turns out well. */
  xp: number;
  /** How long one time takes, trips to the bank and all, in ticks. A guess. */
  ticks: number;
  /** The share of the times that turn out well at a level, and what a failure costs. */
  chance(level: number): number;
  /** Ticks that a failure costs besides. */
  penalty: number;
  /** What each time uses up. */
  takes: { item: string; count: number }[];
  /** What has to be there, and is kept. */
  keeps: string[];
  /** What each time gives, on average. */
  gives: Record<string, number>;
  /** The quest or deed without which it is not possible. */
  needs: string | null;
  /** What it may cost to go wrong. */
  risk: string | null;
  isWild: boolean;
  /** The spell, and what it is cast on, if it can be cast on several things. */
  spell?: string;
  on?: string;
  /** The level of another skill that it takes as well. */
  asks?: { skill: string; level: number };
  /** What else there is to know. */
  note?: string;
  /** The tool that carries it out, and what to call it there. */
  tool: 'gather' | 'make' | 'thieve' | 'agility' | 'pray' | 'cast';
}

/** Measured experience for each hour, by skill, and by `methodKey` for each method. */
export interface Rates {
  skills: Record<string, number>;
  methods: Record<string, number>;
}
export const NO_RATES: Rates = { skills: {}, methods: {} };

/** What was measured lately. The model may have called things by other names. */
export function measuredRates(
  store: {
    rates(since: number): Record<string, number>;
    methodRates(since: number): { skill: string; name: string; rate: number }[];
  },
  world: World,
  since: number,
): Rates {
  const methods: Record<string, number> = {};
  for (const { skill, name, rate } of store.methodRates(since)) {
    const [short = name] = name.split(/ on /i);
    const m = findMethod(world, skill, short.replaceAll('_', ' '));
    if (m) methods[keyOf(m)] = Math.max(rate, methods[keyOf(m)] ?? 0);
  }
  return { skills: store.rates(since), methods };
}

const TICKS_AN_HOUR = 6000;
/** Guesses, with the walking and banking that comes with it. */
const GATHER_TICKS = 30;
const MAKE_TICKS = 15;
const POCKET_TICKS = 5;
const STALL_TICKS = 6;
const CHEST_TICKS = 12;
const WATCHED = 2;
const BURY_TICKS = 4;
/** What walking between the casts or laps, and fetching things, adds to each. */
const OVERHEAD = 1.3;
const HIGHEST = 99;
/** A fight gives about this much at level 1, and more with each level. */
const FIGHT_RATE = 1500;
const FIGHT_RATE_LEVEL = 200;

export const fighting = new Set(['attack', 'strength', 'defence', 'ranged', 'magic', 'hitpoints']);

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9()+-]+/g, ' ')
    .trim()
    .replace(/s$/, '');
export const methodKey = (skill: string, name: string) => `${skill}: ${plain(name)}`;
/** A spell is as fast on one thing as on another. */
const keyOf = (m: TrainingMethod) => methodKey(m.skill, m.spell ?? m.name);

const always = () => 1;
const base = {
  ...{ chance: always, penalty: 0, takes: [], keeps: [], gives: {} },
  ...{ needs: null, risk: null, isWild: false },
};

function gathering(r: Resource): TrainingMethod {
  const [tool, ...bait] = r.needs;
  return {
    ...{ ...base, skill: r.skill, name: r.item, level: r.level, xp: r.xp, tool: 'gather' },
    ...{ ticks: GATHER_TICKS, keeps: tool ? [tool] : [], gives: { [r.item]: 1 } },
    takes: bait.map((item) => ({ item, count: 1 })),
  };
}

function making(r: Recipe): TrainingMethod {
  return {
    ...{ ...base, skill: r.skill!, name: r.product, level: r.level, xp: r.xp, tool: 'make' },
    ...{ ticks: MAKE_TICKS, keeps: r.tools, takes: r.materials, gives: { [r.product]: r.makes } },
    chance: (level) =>
      r.chance ? Math.max(...Object.keys(r.chance).map((k) => chanceOf(r, k, level))) : 1,
  };
}

export const chanceToSteal = ({ odds }: Theft, level: number): number =>
  odds ? oddsAt(odds, level) : 1;
/** Ticks for one try, with what being caught costs. */
export const ticksToSteal = (t: Theft, level: number): number => {
  const { ticks, penalty } = stealing(t);
  return ticks + (1 - chanceToSteal(t, level)) * penalty;
};

function stealing(t: Theft): TrainingMethod {
  const { odds, stun, guards } = t;
  // Who minds has to look away first.
  const watched = guards.length > 0 ? WATCHED : 1;
  const ticks = {
    ...{ pocket: POCKET_TICKS, chest: CHEST_TICKS + t.every },
    stall: (STALL_TICKS + t.every) * watched,
  };
  return {
    ...{ ...base, skill: 'thieving', name: t.name, level: t.level, xp: t.xp, tool: 'thieve' },
    ...{ ticks: ticks[t.kind], penalty: stun, keeps: t.needs, gives: t.gives, needs: t.quest },
    chance: odds ? (level) => oddsAt(odds, level) : always,
    risk:
      t.hurts > 0
        ? `each time it is caught costs ${t.hurts} hitpoints`
        : guards.length > 0
          ? `${guards.join(' and ')} would attack a thief in their sight`
          : null,
  };
}

function running(c: Course): TrainingMethod {
  return {
    ...{ ...base, skill: 'agility', name: c.name, level: c.level, xp: c.xp, tool: 'agility' },
    ...{ ticks: c.ticks * OVERHEAD, needs: c.needs },
    isWild: c.obstacles.some((o) => inWilderness(o.from)),
    risk: c.hurts > 0 ? `a fall takes up to ${Math.round(100 * c.hurts)}% of all hitpoints` : null,
  };
}

/** The bars that a spell can melt, too. */
export const barsOf = (world: World): Recipe[] =>
  (world.recipes ?? []).filter(
    ({ skill, stations, product }) =>
      skill === 'smithing' &&
      stations?.includes('furnace') &&
      / bar$/i.test(product) &&
      !/^elemental/i.test(product),
  );

/** A guess: of so many curses one works, and the creature takes no more for a while. */
const CURSES = 2;
const CURSED =
  'cast on a creature, which hits back and takes no other for a while once it has worked, so several nearby are better; heavy armour makes it work less often, which still gives the experience';

function casting(world: World, spell: Spell): TrainingMethod[] {
  const { name, level, xp, runes, use, ticks, rests = 0 } = spell;
  // What only works on certain things in certain places is no way to train by itself.
  if (use === 'other' || use === 'bones') return [];
  const method: TrainingMethod = {
    ...{ ...base, skill: 'magic', name, level, xp, tool: 'cast', spell: name },
    ticks: (use === 'curse' ? (rests + CURSES * ticks) / CURSES : ticks + 1) * OVERHEAD,
    takes: Object.entries(runes).map(([item, count]) => ({ item, count })),
  };
  if (use === 'curse') return [{ ...method, note: CURSED }];
  if (use === 'enchanting') {
    return Object.entries(spell.turns).map(([from, to]) => ({
      ...{ ...method, name: `${name} on ${from}`, on: from, gives: { [to]: 1 } },
      takes: [...method.takes, { item: from, count: 1 }],
    }));
  }
  if (use === 'smelting') {
    return barsOf(world).map((r) => ({
      ...{ ...method, name: `${name} on ${r.product}`, on: r.product, gives: { [r.product]: 1 } },
      takes: [...method.takes, ...r.materials],
      asks: { skill: 'smithing', level: r.level },
      note: `also gives ${r.xp} smithing xp each`,
    }));
  }
  return [method];
}

/** The ways of a skill that nothing else in the state tells of. */
export const OWN_WAYS = new Set(['thieving', 'agility', 'prayer', 'magic']);

const known = new WeakMap<World, Map<string, TrainingMethod[]>>();

/** All methods for a skill but fights, by the level that they take. */
export function methodsFor(world: World, skill: string): TrainingMethod[] {
  const all = known.get(world) ?? new Map<string, TrainingMethod[]>();
  known.set(world, all);
  // The first of the same name is the usual one.
  const found =
    all.get(skill) ??
    [
      ...(world.resources ?? []).filter((r) => r.skill === skill).map(gathering),
      ...(world.recipes ?? []).filter((r) => r.skill === skill && !r.how.own).map(making),
      ...(skill === 'thieving' ? (world.thefts ?? []).map(stealing) : []),
      ...(skill === 'agility' ? (world.courses ?? []).map(running) : []),
      ...(skill === 'magic' ? (world.magic ?? []).flatMap((spell) => casting(world, spell)) : []),
      ...(skill === 'prayer' ? Object.entries(world.bones ?? {}) : []).map(
        ([name, xp]): TrainingMethod => ({
          ...{ ...base, skill, name, level: 1, xp, ticks: BURY_TICKS * OVERHEAD, tool: 'pray' },
          takes: [{ item: name, count: 1 }],
        }),
      ),
    ]
      .filter((m) => m.xp > 0)
      .sort((a, b) => a.level - b.level || a.takes.length - b.takes.length || b.xp - a.xp);
  all.set(skill, found);
  return found;
}

export const canTrain = (world: World, skill: string): boolean =>
  fighting.has(skill) || methodsFor(world, skill).length > 0;

const fightRate = (level: number) => FIGHT_RATE + FIGHT_RATE_LEVEL * level;

/** A guess at the experience for each hour of one method. */
export function guessFor(m: TrainingMethod, level: number): number {
  const chance = m.chance(level);
  const ticks = m.ticks + (1 - chance) * m.penalty;
  return (TICKS_AN_HOUR * chance * m.xp) / ticks;
}

/** How far measured rates are from the guesses, as a factor: the server may give more. */
function correction(world: World, skill: string, now: number, rates: Rates): number {
  const measured = methodsFor(world, skill).flatMap((m) => {
    const rate = rates.methods[keyOf(m)];
    return rate && m.level <= now ? [rate / guessFor(m, now)] : [];
  });
  if (measured.length > 0) return measured.reduce((n, x) => n + x, 0) / measured.length;
  const rate = rates.skills[skill];
  return rate ? rate / bestGuess(world, skill, now) : 1;
}

const isOpen = (m: TrainingMethod) => !m.isWild && m.needs === null;

function bestGuess(world: World, skill: string, level: number): number {
  const all = methodsFor(world, skill)
    .filter((m) => m.level <= level && isOpen(m))
    .map((m) => guessFor(m, level));
  if (fighting.has(skill)) return Math.max(fightRate(level), ...all);
  // Until something can be done at all, this is how fast the easiest would go.
  return Math.max(...(all.length > 0 ? all : [FIGHT_RATE]));
}

/** Experience for each hour of one method at a level: as measured, or else a guess. */
export function rateOf(
  world: World,
  m: TrainingMethod,
  level: number,
  now: number,
  rates: Rates,
): { rate: number; isMeasured: boolean } {
  const measured = rates.methods[keyOf(m)];
  const at = Math.max(m.level, level);
  if (measured) {
    const then = guessFor(m, Math.max(m.level, now));
    return { rate: measured * (guessFor(m, at) / then), isMeasured: true };
  }
  return { rate: guessFor(m, at) * correction(world, m.skill, now, rates), isMeasured: false };
}

/** Experience for each hour of a skill at a level, by the best method that is open to everybody. */
export function rateAt(
  world: World,
  skill: string,
  level: number,
  now: number,
  rates: Rates,
): number {
  const factor = correction(world, skill, now, rates);
  const guess = bestGuess(world, skill, level) * factor;
  const measured = methodsFor(world, skill)
    .filter((m) => m.level <= level && rates.methods[keyOf(m)])
    .map((m) => rateOf(world, m, level, now, rates).rate);
  return Math.max(1, guess, ...measured);
}

const isCalled = (text: string) => {
  const wanted = plain(text);
  return ({ name }: { name: string }) => plain(name) === wanted;
};
const find = <T extends { name: string }>(
  all: readonly T[] | undefined,
  text: string,
): T | null => {
  const wanted = plain(text);
  return (
    all?.find(isCalled(text)) ??
    all?.find(({ name }) => plain(name).startsWith(wanted) || wanted.startsWith(plain(name))) ??
    all?.find(({ name }) => plain(name).includes(wanted)) ??
    null
  );
};
export const findTheft = (world: World, text: string): Theft | null =>
  find(world.thefts, text.replace(/^(a|the) /i, '').replace(/('s)? pockets?$/i, ''));
export const findCourse = (world: World, text: string): Course | null => find(world.courses, text);
/** "High alchemy" is what everybody calls it. */
export const findSpell = (world: World, text: string): Spell | null =>
  find(
    world.magic,
    text
      .replace(/^cast /i, '')
      .replace(/^(high|low) (level )?alch(emy)?$/i, '$1 level alchemy')
      .replace(/^superheat$/i, 'Superheat item'),
  );
export const findMethod = (world: World, skill: string, text: string): TrainingMethod | null => {
  const all = methodsFor(world, skill);
  const spell = skill === 'magic' && findSpell(world, text);
  return (
    all.find(isCalled(text)) ??
    (spell ? all.find((m) => m.spell === spell.name) : null) ??
    find(all, text)
  );
};
export const namesOf = (all: readonly { name: string }[]): string =>
  [...new Set(all.map((a) => a.name))].join(', ');

/** What can be given as an area. */
const numbers = ({ x, z, level }: Spot) => `${x},${z}${level > 0 ? `,${level}` : ''}`;
const amount = ({ item, count }: { item: string; count: number }) =>
  count === 1 ? item : `${count < 1 ? 'some' : count} ${item}`;
const round = (n: number) => (n >= 100 ? Math.round(n / 10) * 10 : Math.round(n * 10) / 10);

/** How to come by something that is not there, and how easy that is, from 0 to 1. */
interface Source {
  text: string;
  ease: number;
}
const EASE = { sold: 0.5, taken: 0.3, killed: 0.3, hard: 0.002 };
const MOST_KILLERS = 2;
/** So many steps make something half as easy to get. */
const NEAR = 200;

/** Where to get what is missing: from the nearest and the cheapest shop, by work, or from a kill. */
export function sources(world: World, s: Snapshot): (item: string) => Source {
  const shops = world.shops(s.me, traveller(s));
  const lairs = world.lairs(s.me, traveller(s)).sort((a, b) => a.way - b.way);
  const known = new Map<string, Source>();
  const look = (item: string): Source => {
    const offers = shops.flatMap((shop) =>
      shop.sells
        .filter((g) => g.count > 0 && serves(g.item, item))
        .map((g) => ({ price: g.price, at: shop.name, way: shop.way })),
    );
    if (offers.length > 0) {
      const [nearest] = offers;
      const cheapest = offers.reduce((a, b) => (b.price < a.price ? b : a));
      const texts = [...new Set([nearest!, cheapest])].map(
        ({ price, at, way }) => `${price} coins at ${at}, ${way} steps away`,
      );
      return { text: texts.join(', or '), ease: EASE.sold };
    }
    const r = findResource(item);
    if (r?.item === item) {
      const can = (s.stats[r.skill]?.level ?? 1) >= r.level;
      return { text: `gather, level ${r.level} ${r.skill}`, ease: can ? EASE.taken : EASE.hard };
    }
    const made = world.recipes.find((q) => q.product === item);
    if (made) {
      const can = !made.skill || (s.stats[made.skill]?.level ?? 1) >= made.level;
      const from = made.materials.map((m) => source(m.item));
      const ease = can ? Math.min(EASE.taken, ...from.map((f) => f.ease)) : EASE.hard;
      if (made.how.own && made.share) {
        const [herb] = made.materials;
        return { text: `out of ${herb!.item}, ${from[0]!.text}`, ease: ease * made.share };
      }
      const needs = made.skill ? `, level ${made.level} ${made.skill}` : '';
      return { text: `make${needs}`, ease };
    }
    const by = (world.leftBy(item) ?? '').split(/, (?=[A-Z])/).flatMap((text) => {
      const [, name, level] = /^(.+?) level (\d+)/.exec(text) ?? [];
      if (!name) return [];
      const isIt = (l: Lair) => l.name === name && l.fights === Number(level) && mayLeave(l, item);
      const way = lairs.find(isIt)?.way ?? null;
      const isFit = way !== null && Number(level) <= s.me.combatLevel;
      return [{ text, way, ease: isFit ? (EASE.killed * NEAR) / (NEAR + way) : EASE.hard }];
    });
    if (by.length === 0) return { text: 'in no shop', ease: EASE.hard };
    const best = by.sort((a, b) => b.ease - a.ease || (a.way ?? Infinity) - (b.way ?? Infinity));
    const told = best
      .slice(0, MOST_KILLERS)
      .map(
        ({ text, way }) =>
          `${text}, ${way === null ? 'no way there is known' : `${way} steps away`}`,
      );
    return { text: `dropped by ${told.join('; ')}`, ease: best[0]!.ease };
  };
  const source = (item: string): Source => {
    const before = known.get(item);
    if (before) return before;
    // What takes itself, such as a bow without a string, is not made out of nothing.
    known.set(item, { text: 'make', ease: EASE.hard });
    const found = look(item);
    known.set(item, found);
    return found;
  };
  return source;
}

/** Where it is done, in a few words, or null if there is no way there now. */
function placeOf(player: Player, m: TrainingMethod): string | null {
  const { world, now } = player;
  const s = now!;
  const at = (w: { x: number; z: number; level: number; way: number } | undefined) =>
    w ? `${numbers(w)} (${callSpot(world!, w)}, ${w.way} steps away)` : null;
  if (m.tool === 'gather') {
    const r = world!.resources.find((q) => q.item === m.name);
    return r ? at(workplacesFor(world!, s, r)[0]) : null;
  }
  if (m.tool === 'thieve') return at(marksFor(world!, s, findTheft(world!, m.name)!, false)[0]);
  if (m.tool === 'make') {
    const r = world!.recipes.find((q) => q.product === m.name && q.skill === m.skill);
    if (!r?.stations) return 'anywhere';
    const [best] = stationsFor(player, r);
    return best ? `${best.kind} ${at(best)}` : null;
  }
  if (m.tool === 'agility') {
    const { obstacles, entry } = findCourse(world!, m.name)!;
    const from = (entry[0] ?? obstacles[0]!).from;
    const way = world!.route(s.me, from, traveller(s));
    return way ? `${numbers(from)} (${callSpot(world!, from)}, ${way.cost} steps away)` : null;
  }
  return 'anywhere';
}

/** The methods that go by a name, or those of a skill, for whoever looks it up. */
export function lookUpMethods(player: Player, query: string, rates: Rates): string {
  const { world, now } = player;
  const words = plain(query.replace(/^(how to )?train(ing)? /i, ''));
  const skill = Object.keys(now!.stats).find((name) => plain(name) === words);
  if (skill) return describeMethods(player, skill, HIGHEST, rates).join('\n');
  const spell = findSpell(world!, query);
  return [...OWN_WAYS]
    .flatMap((name) => methodsFor(world!, name))
    .filter((m) => plain(m.name) === words || (m.skill === 'magic' && m.spell === spell?.name))
    .map((m) => `To train ${m.skill}: ${describeMethod(player, m, rates).text}`)
    .join('\n');
}

export interface MethodFacts {
  method: TrainingMethod;
  /** Experience for each hour. */
  rate: number;
  isMeasured: boolean;
  /** How often it can be done with what there is, or null if it uses nothing up. */
  times: number | null;
  /** What is missing to begin, with where to get it. */
  lacks: string[];
  text: string;
}

/** Whether a quest stands before it. What is no quest, such as a bar crawl, code cannot tell. */
const isShut = ({ quests, stats }: Snapshot, { needs, asks }: TrainingMethod) =>
  (needs !== null && !(quests?.done.includes(needs) ?? false)) ||
  (asks !== undefined && (stats[asks.skill]?.level ?? 1) < asks.level);

/** How often something can be done with what there is, and what is missing for once. */
function stock({ world, now, bank }: Player, m: TrainingMethod) {
  const s = now!;
  const has: Holdings = together(bagOf(s), bank);
  const names = [...Object.keys(has), ...s.worn.map((w) => w.name)];
  const takes = m.takes.filter(({ item }) => !(m.skill === 'magic' && gives(world, s, item)));
  const times =
    takes.length === 0
      ? null
      : Math.min(...takes.map((t) => Math.floor((has[t.item] ?? 0) / t.count + 1e-9)));
  const lacks = [
    ...m.keeps.filter((need) => !names.some((name) => serves(name, need))),
    ...takes.filter((t) => (has[t.item] ?? 0) < t.count).map((t) => t.item),
  ];
  return { takes, times, lacks };
}

/** Everything that speaks for and against a method now. */
export function describeMethod(
  player: Player,
  m: TrainingMethod,
  rates: Rates,
  from = sources(player.world!, player.now!),
): MethodFacts {
  const { world, now } = player;
  const s = now!;
  const level = s.stats[m.skill]?.level ?? 1;
  const { rate, isMeasured } = rateOf(world!, m, level, level, rates);
  const { takes, times, lacks: missing } = stock(player, m);
  const staves =
    m.skill === 'magic' ? stavesFor(world!, s, player.bank, missing).filter((x) => x.isOwned) : [];
  const lacks = missing.map((item) => {
    const staff = staves.find((x) => x.runes.includes(item));
    return `${item} (${staff ? `${describeStaff(staff)}, or ` : ''}${from(item).text})`;
  });
  const place = level >= m.level || m.tool !== 'make' ? placeOf(player, m) : 'anywhere';
  const at = Math.max(level, m.level);
  const fails = Math.round(100 * (1 - m.chance(at)));
  const worth = Object.entries(m.gives).reduce((n, [item, k]) => {
    return n + k * (item === 'Coins' ? 1 : (world!.value(item) ?? 0));
  }, 0);
  const products = Object.keys(m.gives).filter((item) => item !== m.name && item !== m.on);
  const text = [
    `${m.name}: level ${m.level}, ${round(m.xp)} xp each${fails > 0 ? `, ${fails}% fail` : ''}, about ${round(rate)} xp an hour${isMeasured ? ' (measured)' : ''}${missing.length > 0 ? ' once all for it is there' : ''}`,
    takes.length > 0 && `each takes ${takes.map(amount).join(' + ')}`,
    times !== null && times > 0 && `enough for ${times}`,
    m.keeps.length > 0 && `with ${m.keeps.join(' and ')}`,
    lacks.length > 0 && `NOT THERE YET: ${lacks.join(', ')}`,
    products.length > 0 && `gives ${products.slice(0, 3).join(' or ')}`,
    worth >= 1 && `worth about ${round(worth)} coins each`,
    isShut(s, m) && `ONLY AFTER ${m.needs ?? `${m.asks!.skill} ${m.asks!.level}`}`,
    m.isWild && 'IN THE WILDERNESS',
    m.risk,
    m.note,
    place === null ? 'no way there is known' : place !== 'anywhere' && place,
  ]
    .filter(Boolean)
    .join('; ');
  return { method: m, rate, isMeasured, times, lacks, text };
}

/** Whoever wants many skills at once gets less about each. */
const MANY = 3;
const FEW = { now: 2, later: 1 };

/** The methods for all the skills that something asks for. */
export function describeGoals(
  player: Player,
  goals: { skill: string; level: number }[],
  rates: Rates,
  /** Whether whom to fight is told too, once. */
  withFights = true,
): Map<string, string[]> {
  if (!player.world || goals.length === 0) return new Map();
  const from = sources(player.world, player.now!);
  const most = goals.length > MANY ? FEW : undefined;
  const first = goals.find((g) => fighting.has(g.skill))?.skill;
  return new Map(
    goals.map(({ skill, level }) => [
      skill,
      describeMethods(player, skill, level, rates, most, from, withFights && skill === first),
    ]),
  );
}

/** What a skill can be trained by now, to see when something new comes. */
export const openMethods = (world: World, s: Snapshot, skill: string): string[] => [
  ...new Set(
    methodsFor(world, skill)
      .filter((m) => m.level <= (s.stats[skill]?.level ?? 1) && !m.isWild)
      .map((m) => m.spell ?? m.name),
  ),
];

const MOST_NOW = 5;
const MOST_LATER = 3;

/** What can be begun at once, or soon, comes before what is hard to get the things for. */
export function bySuiting(
  player: Player,
  all: TrainingMethod[],
  rates: Rates,
  from = sources(player.world!, player.now!),
): TrainingMethod[] {
  const s = player.now!;
  const suits = (m: TrainingMethod) => {
    const level = s.stats[m.skill]?.level ?? 1;
    return (
      (isShut(s, m) ? EASE.hard : 1) *
      rateOf(player.world!, m, level, level, rates).rate *
      Math.min(1, ...stock(player, m).lacks.map((item) => from(item).ease))
    );
  };
  const sorted = all
    .map((m) => ({ m, worth: suits(m) }))
    .sort((a, b) => b.worth - a.worth)
    .map(({ m }) => m);
  return fewOfEach(sorted);
}

const MOST_KINDS = 2;
const familyOf = (m: TrainingMethod) => (m.note === CURSED ? CURSED : m.spell);
/** One spell on many things, or all the curses, would leave no room for the others. */
export const fewOfEach = (all: TrainingMethod[]): TrainingMethod[] =>
  all.filter((m, i) => {
    const family = familyOf(m);
    const before = all.slice(0, i).filter((o) => familyOf(o) === family);
    return family === undefined || before.length < MOST_KINDS;
  });

/** The methods for a skill up to a level: those that are open now, and those that come next. */
export function describeMethods(
  player: Player,
  skill: string,
  goal: number,
  rates: Rates,
  most = { now: MOST_NOW, later: MOST_LATER },
  from = sources(player.world!, player.now!),
  withFights = true,
): string[] {
  const { world, now } = player;
  const level = now!.stats[skill]?.level ?? 1;
  if (!world || level >= HIGHEST) return [];
  const all = methodsFor(world, skill).filter((m) => m.level < goal && !m.isWild);
  const facts = (m: TrainingMethod) => describeMethod(player, m, rates, from);
  const ready = bySuiting(
    player,
    all.filter((m) => m.level <= level),
    rates,
    from,
  )
    .slice(0, most.now)
    .map(facts);
  const best = Math.max(0, ...ready.map((f) => f.method.xp));
  const later = all
    .filter((m) => m.level > level && m.xp > best)
    .sort((a, b) => a.level - b.level || b.xp - a.xp)
    .filter((m, i, them) => them.findIndex((o) => o.level === m.level) === i)
    .slice(0, most.later)
    .map(facts);
  const fights =
    withFights && fighting.has(skill) ? describeFights(world, now!, { trained: 3, looted: 2 }) : [];
  const first = questsFirst(world, now!, skill);
  return [
    `METHODS for ${skill}, level ${level} now, up to ${goal}:`,
    ...ready.map((f) => `- ${f.text}`),
    ...later.map((f) => `- LATER ${f.text}`),
    ...(fighting.has(skill)
      ? [
          `- fight with style ${skill === 'hitpoints' ? 'attack, strength or defence' : skill}: about ${round(rateFight(skill, level, rates))} xp an hour${rates.skills[skill] ? ' (measured)' : ''}, and hitpoints. ${armsFor(player, skill)}`,
          ...fights.map((f) => f.replace(/^- /, '- on ')),
        ]
      : []),
    ...(ready.length + later.length === 0 && !fighting.has(skill)
      ? [`- ${first ?? 'none is known'}`]
      : []),
  ];
}

export const rateFight = (skill: string, level: number, rates: Rates) =>
  rates.skills[skill] ?? fightRate(level);

const BOWS: [RegExp, number][] = [
  [/^shortbow$|^longbow$/i, 1],
  [/^oak (short|long)bow$/i, 5],
  [/^willow (short|long)bow$/i, 20],
  [/^maple (short|long)bow$/i, 30],
  [/^yew (short|long)bow$/i, 40],
  [/^magic (short|long)bow$/i, 50],
];

/** What to fight with from afar: what there is of it, and what it costs. */
export function armsFor(player: Player, skill: string): string {
  const { world, now, bank } = player;
  const s = now!;
  const level = s.stats[skill]?.level ?? 1;
  const has = together(bagOf(s), bank);
  const held = [...Object.keys(has), ...s.worn.map((w) => w.name)];
  if (skill === 'ranged') {
    const fits = (name: string) => BOWS.some(([bow, least]) => bow.test(name) && least <= level);
    const own = held.filter((name) => fits(name) || / arrows?$/i.test(name));
    const goods = world!
      .shops(s.me, traveller(s))
      .flatMap((shop) => shop.sells.map((g) => ({ ...g, at: shop.name, way: shop.way })))
      .filter((g) => g.count > 0 && (fits(g.item) || /^(bronze|iron|steel) arrow$/i.test(g.item)))
      .sort((a, b) => a.price - b.price);
    const sold = [...new Map(goods.reverse().map((g) => [g.item, g])).values()].reverse();
    return `It takes a bow in the hand and arrows. There are ${own.join(', ') || 'none'}. Shops have ${
      sold
        .slice(0, 5)
        .map((g) => `${g.item} for ${g.price} coins at ${g.at}, ${g.way} steps away`)
        .join(', ') || 'none'
    }.`;
  }
  if (skill === 'magic') {
    const open = Object.entries(world!.spells)
      .filter(([, spell]) => spell.level <= level)
      .sort(([, a], [, b]) => b.level - a.level)
      .slice(0, 3);
    const spells = open.map(([name, { runes, most, held: wants }]) => {
      const toBring = runesToBring(world, s, runes);
      const all = Object.entries(toBring);
      const times = Math.min(...all.map(([rune, n]) => Math.floor((has[rune] ?? 0) / n)));
      const enough = Number.isFinite(times) && times > 0 ? `, enough for ${times}` : '';
      const only = wants ? `, only with ${wants} in the hand` : '';
      return `${name} (up to ${most} damage, ${describeRunes(toBring) || 'no more runes'}${enough}${only})`;
    });
    const [strongest] = open;
    const wanted = strongest ? Object.keys(runesToBring(world, s, strongest[1].runes)) : [];
    const staves = stavesFor(world!, s, bank, wanted).map(describeStaff);
    const hand = holdsStaff(world, s)
      ? ''
      : ' With any staff in the hand the game casts by itself, one spell after the other.';
    return `It takes runes for a spell: ${spells.join(', ') || 'none yet'}.${hand}${staves.length > 0 ? ` To save runes: ${staves.join('; ')}.` : ''}`;
  }
  return '';
}

/** Whether something is one of the names of who can be fought. */
export const findFoe = (world: World, text: string): string | null =>
  Object.keys(world.foes ?? {}).find((name) => named(text)({ name })) ?? null;
