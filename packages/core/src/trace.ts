import type { Guide, QuestFacts, Spot, World } from '@harness/protocol';
import {
  armsFor,
  bySuiting,
  fewOfEach,
  fighting,
  methodsFor,
  NO_RATES,
  rateFight,
  rateOf,
  type Rates,
  type TrainingMethod,
} from './methods.ts';
import { parseGoal } from './operator/goal.ts';
import type { Player } from './player.ts';
import {
  belowAdvice,
  fightsFrom,
  findQuest,
  guideFor,
  itemsToGet,
  questPoints,
  strain,
} from './quests/guide.ts';
import { mayWear } from './skills/gear.ts';
import { xpForLevel } from './skills/until.ts';
import { runesToBring } from './spells.ts';
import { describeSteps, describeWay, span, Tracer, type Way } from './ways.ts';
import { describeFights } from './workplaces.ts';

/**
 * The answer to "what are the ways to this goal?" in words, for the model to choose from: for an
 * item, a level of a skill, or a quest (PLAN.md, section 7.3).
 */

const MOST_WAYS = 6;
const MOST_SHUT = 3;
const MOST_NOTES = 4;
const HIGHEST = 99;
/** Spells in a fight for each hour, with looking for the next one to fight. */
const CASTS = 800;
/** Methods to trace for a level: those open now, and those that come later. */
const MOST_METHODS = { now: 8, later: 3 };
const MOST_ROWS = 5;
/** What takes so many times as long as the quickest is left out. */
const TOO_SLOW = 6;
/** What brings fewer coins than this is not worth a nature rune. */
const LEAST_PAY = 50;
const MOST_TO_ALCH = 3;
/** A quest that gives less than this share of the experience is no way to a level. */
const SOME = 0.03;
const MOST_QUESTS = 3;
const MOST_BRING = 12;

const whole = (n: number) => String(Math.round(n));
const GUESS = 'Times are guesses, with all the walking. Which way is best is your choice.';

/** Everything about one way to get an item: what to do, what it takes and what else may do. */
function tell(tracer: Tracer, way: Way): string[] {
  const notes = way.notes.slice(0, MOST_NOTES).join('; ');
  const lines = [`${describeWay(tracer, way)}${notes ? ` (${notes})` : ''}`];
  const parts = new Map(way.parts.map((p) => [p.item, p.others]));
  for (const [item, others] of parts) {
    const list = others.slice(0, 2).map((o) => describeWay(tracer, o));
    lines.push(`   or for the ${item}: ${list.join(' · ')}`);
  }
  return lines;
}

const listed = (tracer: Tracer, all: Way[]): string[] => {
  const open = all.filter((w) => w.shut.length === 0).slice(0, MOST_WAYS);
  const shut = all.filter((w) => w.shut.length > 0).slice(0, MOST_SHUT);
  return [
    ...open.flatMap((way, i) => {
      const [first, ...rest] = tell(tracer, way);
      return [`${i + 1}. ${first}`, ...rest];
    }),
    ...shut.map((w) => `- NOT YET, needs ${w.shut.join(' and ')}: ${describeWay(tracer, w)}`),
  ];
};

function traceItem(tracer: Tracer, item: string, count: number, place: string): string {
  const has = tracer.has(item);
  const all = tracer.ways(item, count);
  const there = has > 0 ? ` ${whole(has)} are in the bag or the bank already.` : '';
  const heading = `WAYS to get ${whole(count)} ${item}${place}, the quickest first.${there}`;
  if (all.length === 0) {
    return `${heading}\nNo way to get it is known. It may come from a quest, or lookup may say more.`;
  }
  return [`${heading} ${GUESS}`, ...listed(tracer, all)].join('\n');
}

/** What is short of an item, and the best way to get that. */
interface Supply {
  text: string;
  seconds: number;
  coins: number;
  shut: string[];
}

const UNKNOWN = ', which no way is known to get';

function supply(tracer: Tracer, item: string, count: number): Supply {
  const has = tracer.has(item);
  const missing = Math.ceil(count - has);
  const what = `${whole(Math.ceil(count))} ${item}`;
  if (missing <= 0) return { text: `${what} (all there)`, seconds: 0, coins: 0, shut: [] };
  const own = has > 0 ? `${whole(has)} there, ` : '';
  const [best, ...others] = tracer.ways(item, missing);
  if (!best) {
    const shut = [`${item}${UNKNOWN}`];
    return { text: `${what} (${own}no way known)`, seconds: 0, coins: 0, shut };
  }
  const other = others.find((w) => w.by !== best.by && w.shut.length === 0);
  return {
    text: `${what} (${own}${describeWay(tracer, best)}${other ? ` · or ${describeWay(tracer, other)}` : ''})`,
    ...{ seconds: tracer.time(best), coins: best.coins, shut: best.shut },
  };
}

/** The staff that stands for a rune: one that is there, or else the cheapest that may be held. */
function staffFor(tracer: Tracer, rune: string): string | null {
  const { world, s } = tracer;
  const all = Object.entries(world.wearables ?? {})
    .filter(([name, w]) => w.gives?.includes(rune) && mayWear(world, s, name))
    .map(([name]) => name)
    .sort((a, b) => (world.value(a) ?? 0) - (world.value(b) ?? 0));
  return all.find((name) => tracer.has(name) > 0) ?? all[0] ?? null;
}

/**
 * The runes for so many spells. A staff in the hand gives all of its own, so where that is less
 * trouble than the runes, it is told in their place.
 */
function runesFor(tracer: Tracer, runes: Record<string, number>, casts: number): Supply[] {
  const all = Object.entries(runesToBring(tracer.world, tracer.s, runes)).map(([rune, n]) => {
    const own = supply(tracer, rune, n * casts);
    const name = staffFor(tracer, rune);
    const staff = name ? supply(tracer, name, 1) : null;
    const effort = (x: Supply) =>
      x.seconds + tracer.earning(x.coins) + (x.shut.length > 0 ? 1e9 : 0);
    return { rune, own, staff, saves: staff ? effort(own) - effort(staff) : 0 };
  });
  const best = Math.max(0, ...all.map((x) => x.saves));
  return all.map(({ rune, own, staff, saves }) =>
    staff && saves === best && best > 0
      ? { ...staff, text: `${staff.text}, which with equip gives every ${rune}` }
      : own,
  );
}

/**
 * What to cast alchemy on: what there is, what can be made and what can be bought, with what each
 * brings. The time that is counted is that of the quickest.
 */
function toAlch(tracer: Tracer, player: Player, count: number, pays: number): Supply {
  const { world, s } = tracer;
  const worth = (item: string) => Math.floor((world.value(item) ?? 0) * pays);
  const isFit = (item: string) =>
    worth(item) >= LEAST_PAY && item !== 'Coins' && !/ rune$| \(poorly\)$/.test(item);
  const names = new Set([
    ...s.inventory.map((i) => i.name.replace(/ \(noted\)$/, '')),
    ...Object.keys(player.bank ?? {}),
  ]);
  const own = [...names]
    .filter(isFit)
    .map((item) => ({ item, n: tracer.has(item) }))
    .filter(({ n }) => n > 0)
    .sort((a, b) => b.n * worth(b.item) - a.n * worth(a.item));
  const there = own.reduce((n, o) => n + o.n, 0);
  const left = Math.max(0, count - there);
  const level = (skill: string | null) => (skill === null ? HIGHEST : (s.stats[skill]?.level ?? 1));
  const made = world.recipes
    .filter((r) => !r.how.own && level(r.skill) >= r.level && isFit(r.product))
    .sort((a, b) => worth(b.product) - worth(a.product))
    .map((r) => r.product);
  const sold = world
    .shops(s.me, { combat: s.me.combatLevel, levels: {}, items: {} })
    .flatMap((shop) => shop.sells)
    .filter((g) => g.count > 0 && isFit(g.item))
    .sort((a, b) => a.price - worth(a.item) - (b.price - worth(b.item)))
    .map((g) => g.item);
  const some = (all: string[]) => [...new Set(all)].slice(0, MOST_TO_ALCH);
  /** What each cast brings pays for the next ones. */
  const net = (item: string, way: Way) => Math.max(0, way.coins - worth(item) * left);
  const ways = (left === 0 ? [] : [...new Set([...some(made), ...some(sold)])]).flatMap((item) => {
    const [way] = tracer.ways(item, left).filter((w) => w.shut.length === 0);
    if (!way) return [];
    const [coins, seconds] = [net(item, way), tracer.time(way)];
    return [{ item, way, coins, seconds, effort: seconds + tracer.earning(coins) }];
  });
  ways.sort((a, b) => a.effort - b.effort);
  const brings = (item: string) => `brings ${worth(item)} coins each`;
  const list = [
    ...own.slice(0, MOST_TO_ALCH).map(({ item, n }) => `${n} ${item} there, ${brings(item)}`),
    ...ways
      .slice(0, MOST_TO_ALCH)
      .map(
        ({ item, way }) =>
          `${item}, ${brings(item)}: ${describeSteps(way)}, about ${span(tracer.time(way))}`,
      ),
  ];
  const [best] = ways;
  return {
    text: `${whole(count)} things to cast it on (${list.join(' · ') || 'none known that bring much'})`,
    seconds: best?.seconds ?? 0,
    coins: best?.coins ?? 0,
    shut: left > 0 && !best ? ['things that are worth casting it on'] : [],
  };
}

/** Spells to look at for a fight, the strongest first. */
const MOST_SPELLS = 12;

interface Row {
  text: string;
  /** What else there is to know, which is told once for all that it goes for. */
  about?: { name: string; note: string };
  seconds: number;
  shut: string[];
}

function rowFor(tracer: Tracer, what: string, work: number, all: Supply[], needs: string[]): Row {
  const getting = all.reduce((n, x) => n + x.seconds, 0);
  const coins = all.reduce((n, x) => n + x.coins, 0);
  const short = coins - tracer.wealth;
  const earning = tracer.earning(coins);
  const parts = getting > 60 ? ` (${span(work)} of it, ${span(getting)} to get what it takes)` : '';
  const lacking = `, SHORT OF ${whole(short)} coins, about ${span(earning)} to earn`;
  const price = coins > 0 ? `, ${whole(coins)} coins${short > 0 ? lacking : ''}` : '';
  const takes = all.length > 0 ? `. Takes ${all.map((x) => x.text).join(', ')}` : '';
  return {
    text: `${what}, about ${span(work + getting + earning)}${parts}${price}${takes}`,
    seconds: work + getting + earning,
    shut: [...needs, ...all.flatMap((x) => x.shut)],
  };
}

/** Of several levels of one skill, the highest is all that has to be told. */
function strictest(shut: string[]): string[] {
  const level = (text: string) => /^([a-z]+) (\d+)/.exec(text);
  return [...new Set(shut)].filter((text) => {
    const [, skill, n] = level(text) ?? [];
    return !skill || !shut.some((o) => level(o)?.[1] === skill && Number(level(o)![2]) > Number(n));
  });
}

const rank = (r: Row) => r.seconds + (r.shut.length > 0 ? 1e9 : 0);

const CALLS: Record<TrainingMethod['tool'], string> = {
  ...{ gather: 'gather', make: 'make', thieve: 'thieve', agility: 'agility', pray: 'pray' },
  cast: 'cast',
};

/** All that it takes to train by one method up to a level. */
function methodRow(tracer: Tracer, player: Player, m: TrainingMethod, goal: number, rates: Rates) {
  const { world, s } = tracer;
  const { level = 1, xp = 0 } = s.stats[m.skill] ?? {};
  const from = Math.max(level, m.level);
  const left = xpForLevel(goal) - Math.max(xp, xpForLevel(m.level));
  const middle = Math.floor((from + goal) / 2);
  const { rate, isMeasured } = rateOf(world, m, middle, level, rates);
  const times = left / m.xp;
  const tries = times / m.chance(middle);
  const spell = m.tool === 'cast' ? world.magic.find((q) => q.name === m.spell) : undefined;
  const all = [
    ...m.keeps.filter((k) => tracer.has(k) === 0).map((k) => supply(tracer, k, 1)),
    ...m.takes
      .filter(({ item }) => !spell?.runes[item])
      .map(({ item, count }) => supply(tracer, item, count * tries)),
    ...(spell ? runesFor(tracer, spell.runes, tries) : []),
    ...(spell?.pays ? [toAlch(tracer, player, Math.ceil(tries), spell.pays)] : []),
  ];
  const later = tracer.lacksLevel(m.skill, m.level);
  const quest = m.needs && !s.quests?.done.includes(m.needs) ? [m.needs] : [];
  const what = `${CALLS[m.tool]} ${m.name}, ${whole(tries)} times at ${m.xp} xp${isMeasured ? ' (speed measured)' : ''}`;
  const asks = m.asks ? tracer.lacksLevel(m.asks.skill, m.asks.level) : [];
  const row = rowFor(tracer, what, (left / rate) * 3600, all, [...later, ...asks, ...quest]);
  return { ...row, ...(m.note && { about: { name: m.name, note: m.note } }) };
}

function fightRows(tracer: Tracer, player: Player, skill: string, goal: number, rates: Rates) {
  const { world, s } = tracer;
  const { level = 1, xp = 0 } = s.stats[skill] ?? {};
  const hours = (xpForLevel(goal) - xp) / rateFight(skill, Math.floor((level + goal) / 2), rates);
  const style = skill === 'hitpoints' ? 'attack, strength or defence' : skill;
  const seconds = hours * 3600;
  if (skill !== 'magic') {
    const row = rowFor(tracer, `fight with style ${style}`, seconds, [], []);
    return [{ ...row, text: `${row.text}. ${armsFor(player, skill)}`.trim() }];
  }
  return Object.entries(world.spells)
    .filter(([, spell]) => spell.level <= level)
    .sort(([, a], [, b]) => b.level - a.level)
    .slice(0, MOST_SPELLS)
    .map(([name, { runes }]) => {
      const all = runesFor(tracer, runes, Math.ceil(hours * CASTS));
      return rowFor(tracer, `fight with style magic, spell ${name}`, seconds, all, []);
    })
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 2);
}

/** The quests that give experience in a skill. */
function questRows(tracer: Tracer, skill: string, least: number): string[] {
  const { world, s } = tracer;
  return (
    world.quests
      .filter((q) => (q.xp[skill] ?? 0) > least && !s.quests?.done.includes(q.name))
      .flatMap((q) => {
        const guide = guideFor(world, q);
        return guide ? [{ q, guide, rate: q.xp[skill]! / guide.minutes }] : [];
      })
      .map((x) => ({ ...x, first: before(tracer, x.guide) }))
      // Those that can be begun now, then those with the most for their time.
      .sort((a, b) => Math.sign(a.first.length) - Math.sign(b.first.length) || b.rate - a.rate)
      .slice(0, MOST_QUESTS)
      .map(({ q, guide, first }) => {
        const needs = first.length > 0 ? `. Needs first: ${first.join(', ')}` : '';
        return `- quest_step ${q.name} gives ${whole(q.xp[skill]!)} of it at once, about ${span(guide.minutes * 60)}${needs}`;
      })
  );
}

function traceLevel(player: Player, tracer: Tracer, skill: string, goal: number, rates: Rates) {
  const { world, s } = tracer;
  const { level = 1, xp = 0 } = s.stats[skill] ?? {};
  if (level >= goal) return `${skill} is ${level} already.`;
  const left = xpForLevel(goal) - xp;
  const all = methodsFor(world, skill).filter((m) => m.level < goal && !m.isWild);
  const chosen = [
    ...bySuiting(
      player,
      all.filter((m) => m.level <= level),
      rates,
    ).slice(0, MOST_METHODS.now),
    ...fewOfEach(all.filter((m) => m.level > level)).slice(0, MOST_METHODS.later),
  ];
  const rows = [
    ...chosen.map((m) => methodRow(tracer, player, m, goal, rates)),
    ...(fighting.has(skill) ? fightRows(tracer, player, skill, goal, rates) : []),
  ]
    .filter((r) => !r.shut.some((text) => text.endsWith(UNKNOWN)))
    .sort((a, b) => a.seconds - b.seconds);
  const nameOf = ({ text }: Row) => text.split(',', 1)[0];
  /** Without what is hopelessly slow, and what is made in two ways only once. */
  const some = (isShut: boolean, most: number) =>
    rows
      .filter((r) => r.shut.length > 0 === isShut && r.seconds < TOO_SLOW * quickest)
      .filter((r, i, them) => them.findIndex((x) => nameOf(x) === nameOf(r)) === i)
      .slice(0, most);
  const quickest = (rows.find((r) => r.shut.length === 0) ?? rows[0])?.seconds ?? 0;
  const open = some(false, MOST_ROWS);
  const shut = some(true, MOST_SHUT);
  const notes = Map.groupBy(
    [...open, ...shut].flatMap((r) => (r.about ? [r.about] : [])),
    ({ note }) => note,
  );
  const foes = open.some(
    (r) => /^fight/.test(r.text) || r.about?.note.startsWith('cast on a creature'),
  )
    ? describeFights(world, s, { trained: 1, looted: 1 })
    : [];
  return [
    `WAYS from ${skill} ${level} to ${goal}, which takes ${whole(left)} xp, the quickest first. ${GUESS} One may follow another.`,
    ...open.map((r, i) => `${i + 1}. ${r.text}`),
    ...shut.map((r) => `- NOT YET, needs ${strictest(r.shut).join(' and ')}: ${r.text}`),
    ...[...notes].map(([note, all]) => `- ${all.map((a) => a.name).join(', ')}: ${note}`),
    ...foes.map((foe) => `- Whom to fight or curse: ${foe.replace(/^- /, '')}`),
    // Where nothing can be done yet, even a little may open the first of the methods.
    ...questRows(tracer, skill, open.length > 0 ? SOME * left : 0),
    ...(rows.length === 0 ? ['No work that trains it is known at this level.'] : []),
  ].join('\n');
}

const isDone = (tracer: Tracer, name: string) => !!tracer.s.quests?.done.includes(name);

/** What has to come before a quest: other quests, levels, points. */
function before(tracer: Tracer, guide: Guide): string[] {
  const { world, s } = tracer;
  const { quests, skills, quest_points } = guide.requires;
  const names = quests.map((key) => world.quests.find((q) => q.key === key)?.name ?? key);
  const points = questPoints(world, s);
  return [
    ...names.filter((name) => !isDone(tracer, name)).map((name) => `the quest ${name}`),
    ...Object.entries(skills).flatMap(([skill, level]) => tracer.lacksLevel(skill, level)),
    ...(points < quest_points ? [`${quest_points} quest points (now ${points})`] : []),
  ];
}

/** A quest and all that come before it, in an order in which they can be done. */
function chain(world: World, tracer: Tracer, quest: QuestFacts, seen: Set<string>): QuestFacts[] {
  if (seen.has(quest.key) || isDone(tracer, quest.name)) return [];
  seen.add(quest.key);
  const needs = guideFor(world, quest)?.requires.quests ?? [];
  const first = needs.flatMap((key) => {
    const q = world.quests.find((it) => it.key === key);
    return q ? chain(world, tracer, q, seen) : [];
  });
  return [...first, quest];
}

function questLine(tracer: Tracer, player: Player, quest: QuestFacts): string {
  const { world, s } = tracer;
  const guide = guideFor(world, quest);
  if (!guide) return `${quest.name}: there is no guide for it, so lookup has what is known`;
  const at = s.quests?.at?.[quest.name] ?? 0;
  const bring = itemsToGet(guide, [at], s, player.bank)
    .filter(({ count, inBank }) => count > inBank)
    .slice(0, MOST_BRING)
    .map(({ item, count, inBank, how, isOptional }) => {
      const [way] = tracer.ways(item, count - inBank);
      const text = way
        ? `${describeWay(tracer, way)}${way.shut.length > 0 ? `, but that needs ${way.shut.join(' and ')}` : ''}`
        : how;
      return `   - ${isOptional ? 'if wanted, ' : ''}${count - inBank} ${item}: ${text}`;
    });
  const first = before(tracer, guide);
  const advice = belowAdvice(guide, s);
  const facts = [
    `about ${span(guide.minutes * 60)} once all is there`,
    first.length > 0 ? `NEEDS FIRST ${first.join(', ')}` : 'can be begun now',
    strain(guide, s) > 0 && `its fights go well ${fightsFrom(guide)} (now ${s.me.combatLevel})`,
    advice && `goes better with ${advice}`,
  ].filter(Boolean);
  return [
    `quest_step ${quest.name}: ${facts.join('; ')}${bring.length > 0 ? '. Still to bring:' : ''}`,
    ...bring,
  ].join('\n');
}

function traceQuest(player: Player, tracer: Tracer, quest: QuestFacts): string {
  const { world, s } = tracer;
  if (isDone(tracer, quest.name)) return `${quest.name} is done already.`;
  const all = chain(world, tracer, quest, new Set());
  const points = Math.max(...all.map((q) => guideFor(world, q)?.requires.quest_points ?? 0));
  const short = points - questPoints(world, s);
  const names = new Set(all.map((q) => q.name));
  const others = world.quests
    .filter((q) => !names.has(q.name) && !isDone(tracer, q.name) && q.points > 0)
    .flatMap((q) => {
      const guide = guideFor(world, q);
      const isOpen = guide && before(tracer, guide).length === 0 && strain(guide, s) === 0;
      return isOpen ? [{ q, minutes: guide.minutes }] : [];
    })
    .sort((a, b) => a.minutes / a.q.points - b.minutes / b.q.points)
    .slice(0, MOST_BRING / 2)
    .map(({ q, minutes }) => `${q.name} (${q.points}, about ${span(minutes * 60)})`);
  const many =
    all.length > 1
      ? `${all.length === 2 ? 'Another quest comes' : `${all.length - 1} other quests come`} first, listed in an order that works; what does not need another may come in any order.`
      : 'No other quest has to come before it.';
  return [
    `WAY to complete ${quest.name}. ${many} ${GUESS}`,
    ...all.map((q, i) => `${i + 1}. ${questLine(tracer, player, q)}`),
    ...(short > 0 && others.length > 0
      ? [`Quest points can come from any quest that is open now: ${others.join(', ')}.`]
      : []),
  ].join('\n');
}

const VERBS =
  /^(?:(?:get|have|buy|make|bake|cook|find|obtain|own|gather|collect|craft|smith|some|an?|the|to|earn|\d+ ?x) )+/i;

/** The ways to whatever a goal asks for, or why it is not understood. */
export function traceGoal(
  player: Player,
  goal: string,
  to: (Spot & { name: string }) | null = null,
  rates: Rates = NO_RATES,
): string {
  const { world } = player;
  if (!world) return 'NOT KNOWN. The knowledge pack is not ready yet.';
  const tracer = new Tracer(player, rates, to);
  const place = to ? ` and bring it to ${to.name}` : '';
  const text = goal.trim().replace(/[.!]$/, '');
  const quest = findQuest(world, text.replace(/^(complete|finish|do|start|the quest) /i, ''));
  const [, amount, rest = ''] =
    /^(?:x ?)?(\d[\d,]*)?(?: ?x)? ?(.*)$/i.exec(text.replace(VERBS, '')) ?? [];
  const item = world.called(rest) ?? world.called(text);
  if (quest && !(item && VERBS.test(text))) return traceQuest(player, tracer, quest);
  const { levels } = parseGoal(text);
  if (levels.length > 0) {
    return levels
      .slice(0, 2)
      .map(({ skill, level }) => traceLevel(player, tracer, skill, level, rates))
      .join('\n');
  }
  if (item) {
    return traceItem(tracer, item, Number(amount?.replaceAll(',', '') ?? 1) || 1, place);
  }
  return `NOT UNDERSTOOD. "${goal}" is no item, quest or level that is known. Name one: "Bread", "50 Law rune", "magic 60", "Holy Grail", "5000 Coins".`;
}

/** The same for one thing, as a sentence. */
export function waysTo(player: Player, item: string, count = 1, to: Spot | null = null): string {
  const ways = waysToGet(player, { [item]: count }, to)[item];
  return ways
    ? `WAYS to get ${item}, the quickest first: ${ways}.`
    : `No way to get ${item} is known.`;
}

/** The best few ways to get things that are missing, one line for each, for a job that failed. */
export function waysToGet(
  player: Player,
  items: Record<string, number>,
  to: Spot | null = null,
  most = 3,
): Record<string, string> {
  if (!player.world) return {};
  const tracer = new Tracer(player, NO_RATES, to);
  return Object.fromEntries(
    Object.entries(items).flatMap(([item, count]) => {
      const all = tracer.ways(item, count);
      const open = all.filter((w) => w.shut.length === 0);
      const told = (open.length > 0 ? open : all).slice(0, most);
      const line = (way: Way, i: number) =>
        `(${i + 1}) ${describeWay(tracer, way)}${way.shut.length > 0 ? `, but that needs ${way.shut.join(' and ')}` : ''}`;
      return told.length > 0 ? [[item, told.map(line).join(' ')]] : [];
    }),
  );
}
