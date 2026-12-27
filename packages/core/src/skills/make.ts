import type { Action, Entity, ItemSlot, Recipe, Snapshot, Spot, World } from '@harness/protocol';
import { distance, isFood } from '../facts.ts';
import {
  bagOf,
  describeRecipe,
  describeStations,
  findRecipe,
  lackingTools,
  levelFor,
  questsFirst,
  similar,
  stationsFor,
  timesWith,
  together,
  workUp,
} from '../recipes.ts';
import { doorTowards } from '../tutorial.ts';
import { locate } from '../whereabouts.ts';
import { useBank } from './bank.ts';
import { findsFor, pick } from './pick.ts';
import { waysTo } from '../trace.ts';
import {
  blocked,
  count,
  done,
  INVENTORY_SIZE,
  words,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { travelTo } from './travel.ts';
import { xpForLevel } from './until.ts';

export interface MakeArgs {
  product: string;
  amount: number | null;
  level: number | null;
  area: string | null;
}

const NO_PACK = 'How to make things is not known yet, because the knowledge pack is being built.';
/** Something in view that is this near is used, wherever the best place would be. */
const IN_REACH = 15;
/** How far around a place that was named to look for a station. */
const AROUND = 40;
/** After so many ticks without anything made, a job has come to its end. */
const PATIENCE = 8;
const FRUITLESS = 4;
/** Lighting a fire often takes many tries, but the character is busy with it all the time. */
const LONGEST = 200;
const MOST_ASIDE = 12;
/** Food for the way that is left in the bag. */
const MOST_FOOD = 3;
const MOST_PAGES = 6;
/** Where runes are made, the character is taken to another place. */
const FAR = 100;

const plain = (text: string) => text.toLowerCase().trim();
const slotOf = (s: Snapshot, name: string): ItemSlot | undefined =>
  s.inventory.find((i) => i.name === name);

/** The kinds of numbers that the stations of a recipe have in the game. */
function stationsInView({ player }: Ctx, r: Recipe): Entity[] {
  const kinds = (player.world?.stationKinds ?? []).filter((k) => r.stations?.includes(k.kind));
  const s = player.now!;
  const all = kinds.flatMap((k) =>
    (k.npc ? s.npcs : s.scenery).filter((t) => k.ids.includes(t.kind)),
  );
  const { option } = r.how;
  // Some furnaces offer to make several at once, others only take one thing after the other.
  const offers = (t: Entity) => (option !== undefined && t.options.includes(option) ? 0 : 1);
  return all.sort((a, b) => offers(a) - offers(b) || (a.steps ?? 999) - (b.steps ?? 999));
}

const near = (ctx: Ctx, r: Recipe) =>
  stationsInView(ctx, r).find(
    (t) => t.steps !== null && t.steps <= IN_REACH && distance(t, ctx.player.now!.me) <= IN_REACH,
  );

/** Go to a station if none is near. Returns why there is none, or null. */
async function toStation(ctx: Ctx, r: Recipe, area: Spot | null): Promise<SkillEnd | null> {
  const { player } = ctx;
  if (!r.stations || near(ctx, r)) return null;
  const all = stationsFor(player, r).filter(
    (at) => !area || (at.level === area.level && distance(at, area) <= AROUND),
  );
  const what = r.stations.join(' or ');
  if (all.length === 0) {
    if (!area) return blocked(`No ${what} that can be got to is known.`);
    const others = describeStations(player, r);
    return blocked(
      `No ${what} that can be got to is known near there.${others ? ` The best places are ${others}. area null takes the first.` : ''}`,
    );
  }
  let trouble = '';
  for (const at of all.slice(0, 3)) {
    const { x, z, level } = at;
    const there = await travelTo(ctx, { name: `the ${at.kind}`, x, z, level }, 1);
    if (near(ctx, r)) return null;
    // It may be behind a door that was shut in the meantime.
    const seen = stationsInView(ctx, r).find((t) => distance(t, at) <= 3);
    const door = seen && doorTowards(player.now!, seen);
    if (door) await player.do(door.act);
    if (near(ctx, r)) return null;
    trouble = there.status === 'done' ? `There is no ${at.kind} at ${x},${z}.` : there.reason;
  }
  return blocked(trouble);
}

/** The button for so many: not more than are wanted, unless the materials end before that. */
function button(
  r: Recipe,
  wanted: number,
  possible: number,
): { com: number; asks: boolean } | null {
  const { buttons } = r.how;
  if (!buttons) return null;
  const exact = buttons[wanted as 1 | 5 | 10];
  if (exact !== undefined) return { com: exact, asks: false };
  if (buttons.x !== undefined) return { com: buttons.x, asks: true };
  const com = buttons[step(wanted, possible)] ?? buttons[1];
  return com === undefined ? null : { com, asks: false };
}
const step = (wanted: number, possible: number): 1 | 5 | 10 =>
  wanted >= possible
    ? possible > 5
      ? 10
      : possible > 1
        ? 5
        : 1
    : wanted >= 10
      ? 10
      : wanted >= 5
        ? 5
        : 1;

/** What the job has come to: how often it was done, and what was said about it. */
interface Work {
  /** Goes up by one each time that something is made or spoilt. */
  times(): number;
  heard: string[];
  /** Herbs in the bag that the level is too low for. */
  refused: Set<string>;
}

/** Read what the game says, and click it away. Messages about a new level are no trouble. */
async function readBox({ player }: Ctx, work: Work): Promise<void> {
  for (let page = 0; page < MOST_PAGES; page++) {
    const { dialogue } = player.now!;
    if (!dialogue?.canContinue) return;
    const text = dialogue.text.join(' ');
    if (!/congratulations|advanced|level is now/i.test(text)) work.heard.push(text);
    const before = JSON.stringify(dialogue);
    await player.do({ do: 'continue' }, (now) =>
      JSON.stringify(now.dialogue) === before ? null : 'Read.',
    );
  }
}

/** Identify the first herb that the level is high enough for. They all look the same before. */
async function closerLook({ player }: Ctx, r: Recipe, work: Work): Promise<boolean> {
  const before = work.times();
  const herbs = player.now!.inventory.filter((i) => i.name === r.materials[0]!.item);
  for (const herb of herbs) {
    if (work.refused.has(herb.id)) continue;
    const outcome = await player.do(
      { do: 'interact', target: herb.id, option: r.how.own! },
      (_, news) => {
        const said = words(news.filter((e) => e.type === 'message'));
        if (said.some((t) => /higher herblore level/i.test(t))) work.refused.add(herb.id);
        return work.times() > before || work.refused.has(herb.id) ? 'Looked at.' : null;
      },
    );
    if (work.times() > before) return false;
    if (!work.refused.has(herb.id)) {
      work.heard.push(outcome.status === 'ok' ? 'Nothing happened.' : outcome.reason);
      return false;
    }
  }
  work.heard.push(
    `you need a higher level of ${r.skill} to identify the ${herbs.length} ${r.materials[0]!.item} in the bag.`,
  );
  return false;
}

/**
 * Do it once, or start to do it several times where the game offers that. Returns when it has
 * begun, and whether it goes on by itself; whoever calls this waits for what comes of it.
 */
async function begin(ctx: Ctx, r: Recipe, work: Work, wanted: number): Promise<boolean> {
  const { player } = ctx;
  const { how } = r;
  if (how.own) return closerLook(ctx, r, work);
  const possible = timesWith(r, bagOf(player.now!));
  const before = work.times();
  const act = async (action: Action, until: (s: Snapshot) => boolean = () => false) => {
    const outcome = await player.do(action, (now, news) => {
      work.heard.push(...words(news.filter((e) => e.type === 'message')));
      return work.times() > before || until(now) ? 'Begun.' : null;
    });
    if (outcome.status !== 'ok') work.heard.push(outcome.reason);
  };
  const isAsked = (s: Snapshot) =>
    s.window !== null || s.asksAmount || (s.dialogue !== null && !s.dialogue.canContinue);

  const at = r.stations ? near(ctx, r) : undefined;
  if (r.stations && !at) return false;
  if (at && how.option && at.options.includes(how.option)) {
    await act({ do: 'interact', target: at.id, option: how.option }, isAsked);
  } else {
    for (const [i, [item, on]] of how.use.entries()) {
      const s = player.now!;
      const from = slotOf(s, item);
      const to = on === null ? at : s.inventory.find((o) => o.name === on && o.id !== from?.id);
      if (!from || !to) {
        work.heard.push(`There is no ${from ? on : item} here.`);
        return false;
      }
      const had = count(s, item);
      const isLast = i === how.use.length - 1;
      await act({ do: 'use', item: from.id, target: to.id }, (now) =>
        isLast ? isAsked(now) : count(now, item) < had,
      );
    }
  }

  if (how.choice && player.now!.dialogue) {
    const choices = player.now!.dialogue.choices.map(plain);
    const option = choices.indexOf(plain(how.choice)) + 1;
    if (option > 0) await act({ do: 'choose', option });
    return false;
  }
  const { window, dialogue } = player.now!;
  // What is shown in the window can be clicked itself.
  const shown = window?.items.find(
    (i) => i.name === (how.shown ?? r.product) && i.options.some(isMake),
  );
  if (shown) {
    const n = step(wanted, possible);
    const option =
      shown.options.find((o) => plain(o) === (n === 1 ? 'make' : `make ${n}`)) ??
      shown.options.find(isMake)!;
    await act({ do: 'interact', target: shown.id, option });
    return true;
  }
  const press = (window ?? dialogue) ? button(r, wanted, possible) : null;
  if (!press) return false;
  await act({ do: 'press', component: press.com }, (s) => s.asksAmount);
  if (player.now!.asksAmount) await act({ do: 'amount', value: wanted });
  return true;
}
const isMake = (option: string) => /^make( \d+)?$/i.test(option);

/**
 * Wait until so many are done or nothing comes any more. What does not go on by itself is over
 * after one, which can be there already: `before` is how many there were before it began.
 */
async function finish(
  ctx: Ctx,
  work: Work,
  before: number,
  goal: number,
  goesOn: boolean,
): Promise<void> {
  const { player } = ctx;
  let [last, still] = [work.times(), 0];
  for (let tick = 0; tick < LONGEST && still < PATIENCE; tick++) {
    const { dialogue, me } = player.now!;
    if (dialogue?.canContinue) await readBox(ctx, work);
    else if (work.times() >= goal || (!goesOn && work.times() > before)) return;
    else {
      const news = await player.next();
      work.heard.push(...words(news.filter((e) => e.type === 'message')));
      // The refusals of the game come at once.
      if (work.times() === last && /can't light a fire/i.test(work.heard.at(-1) ?? '')) return;
    }
    const now = work.times();
    // Lighting a fire goes on for as long as the character keeps trying.
    still = now > last || me.animating ? 0 : still + 1;
    last = now;
  }
}

/** A fire needs a free place, and not in a bank. Walk on a little, further each time. */
async function stepAside({ player }: Ctx, turn: number): Promise<void> {
  const { x, z } = player.now!.me;
  const far = 2 + 2 * turn;
  const [dx, dz] = [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ][turn % 4]!;
  await player.do({ do: 'walk', x: x + dx! * far, z: z + dz! * far });
}

/** Take the runes' way in, make them all at once, and leave the way out to the next journey. */
async function atAltar(ctx: Ctx, r: Recipe, work: Work): Promise<void> {
  const { player } = ctx;
  const from = player.now!.me;
  const altar = () => player.now!.scenery.find((l) => l.options.includes(r.how.option!));
  if (!altar()) {
    const ruins = near(ctx, r);
    const talisman = slotOf(player.now!, r.tools[0]!);
    if (!ruins || !talisman) return;
    await player.do({ do: 'use', item: talisman.id, target: ruins.id }, (now) =>
      distance(now.me, from) > FAR ? 'Inside.' : null,
    );
    for (let i = 0; i < PATIENCE && !altar(); i++) await player.next();
  }
  const it = altar();
  if (!it) return void work.heard.push('The ruins did not open.');
  const before = work.times();
  await player.do({ do: 'interact', target: it.id, option: r.how.option! }, () =>
    work.times() > before ? 'Made.' : null,
  );
}

/** What is needed and neither in the bag nor in the bank, and where it can be had. */
function shortOf(ctx: Ctx, r: Recipe): string {
  const { player } = ctx;
  const { bank } = player;
  const s = player.now!;
  const has = together(bagOf(s), bank);
  const items = r.materials.filter((m) => (has[m.item] ?? 0) < Math.max(1, m.count));
  const missing = [...lackingTools(r, has), ...items.map((m) => m.item)];
  const each = r.materials.map((m) => `${m.count < 1 ? 'some' : m.count} ${m.item}`).join(' and ');
  const where = missing.map((item) => waysTo(player, item));
  return `For each ${r.product} it takes ${each}${r.tools.length > 0 ? `, and ${r.tools.join(' and ')} to work with` : ''}. Not in the bag or the bank: ${missing.join(', ') || 'enough of it'}. ${where.join(' ')}`.trim();
}

/** Put away all but what the job needs, and take out as much as fits in the bag. */
function fetch(ctx: Ctx, r: Recipe, wanted: number): Promise<SkillEnd> {
  const { player } = ctx;
  const { world } = player;
  const stacks = (item: string) => world!.stacks(item);
  const needs = new Set([...r.tools, ...r.materials.map((m) => m.item)]);
  // What is made may be food too, and is brought in. A little other food is kept for the way.
  const food = player
    .now!.inventory.filter((i) => isFood(i) && i.name !== r.product)
    .reduce((n, i) => n + i.count, 0);
  const single = r.materials.filter((m) => !stacks(m.item) && m.count >= 1);
  const most = Math.floor(
    (INVENTORY_SIZE - r.tools.length) /
      Math.max(
        1,
        single.reduce((n, m) => n + m.count, 0),
      ),
  );
  /** More of one material than fits beside the others would leave no room for them. */
  const isTooMany = (i: ItemSlot) =>
    single.some((m) => m.item === i.name && count(player.now!, i.name) > most * m.count);
  const keeps = (i: ItemSlot) =>
    (needs.has(i.name) && !isTooMany(i)) ||
    (isFood(i) && i.name !== r.product && food <= MOST_FOOD);
  return useBank(
    ctx,
    (i) => !keeps(i),
    () => {
      const s = player.now!;
      const [bag, holds] = [bagOf(s), bagOf({ ...s, inventory: s.window?.items ?? [] })];
      const all = together(bag, holds);
      const tools = r.tools.filter((t) => !bag[t] && holds[t]);
      const inside = single.reduce((n, m) => n + m.count, 0);
      const outside = (stacks(r.product) ? 0 : r.makes) + r.leaves.length;
      const room =
        INVENTORY_SIZE -
        s.inventory.filter((i) => !r.materials.some((m) => m.item === i.name)).length -
        tools.length -
        (r.materials.length - single.length) -
        (stacks(r.product) ? 1 : 0);
      const each = Math.max(inside, outside);
      const fit = each === 0 ? Infinity : Math.floor(room / each);
      const times = Math.max(0, Math.min(wanted, fit, timesWith(r, all)));
      const load = r.materials
        .map((m) => ({ item: m.item, amount: Math.ceil(times * m.count) - (bag[m.item] ?? 0) }))
        .filter((m) => m.amount > 0);
      return [...tools.map((item) => ({ item, amount: 1 })), ...load];
    },
  );
}

/**
 * Make what is short of the materials, if there is what that takes. Returns null if there is not,
 * so that nothing was done.
 */
async function workOnMaterials(ctx: Ctx, r: Recipe, wanted: number): Promise<SkillEnd | null> {
  const { player } = ctx;
  const has = together(bagOf(player.now!), player.bank);
  if (lackingTools(r, has).length > 0) return null;
  const short = r.materials.filter((m) => (has[m.item] ?? 0) < m.count);
  const ways = short.map((m) => ({ m, way: workUp(player.world!, player.now!, r, m.item, has) }));
  if (ways.some(({ way }) => !way)) return null;
  const { m } = ways[0]!;
  const amount = Number.isFinite(wanted)
    ? Math.max(1, Math.ceil(wanted * m.count) - (has[m.item] ?? 0))
    : null;
  const end = await run(ctx, { product: m.item, amount, level: null, area: null });
  const made = together(bagOf(player.now!), player.bank)[m.item] ?? 0;
  // Fewer than were wanted will do to go on with.
  return made > (has[m.item] ?? 0) ? done(end.reason) : end;
}

async function run(ctx: Ctx, args: MakeArgs): Promise<SkillEnd> {
  const { player } = ctx;
  const world = player.world!;
  if (isMilled(world, args.product)) {
    const until = { count: args.amount, level: null, minutes: null };
    return pick(ctx, args.product, { area: args.area, when_full: 'bank', until });
  }
  let r = findRecipe(world, player.now!, player.bank, args.product)!;
  const isFire = r.skill === 'firemaking';
  const area = args.area ? locate(world, player.now!, args.area) : null;
  const inBag = () => timesWith(r, bagOf(player.now!));
  const isReady = () => inBag() > 0 && lackingTools(r, bagOf(player.now!)).length === 0;
  const xp = () => (r.skill === null ? 0 : (player.now!.stats[r.skill]?.xp ?? 0));

  // Without a look into the bank nobody knows what there is.
  if (!isReady() && player.bank === null) {
    const seen = await useBank(ctx, () => false);
    if (seen.status !== 'done') return seen;
    r = findRecipe(world, player.now!, player.bank, args.product)!;
  }

  let [made, spent, held] = [0, 0, count(player.now!, r.product)];
  let [left, points] = [inBag(), xp()];
  /** What herbs turn out to be, with how many are in the bag. */
  const kinds = new Map(
    (r.how.own ? world.recipes : [])
      .filter((q) => q.how.own && q.materials[0]!.item === r.materials[0]!.item)
      .map((q) => [q.product, { held: count(player.now!, q.product), found: 0 }]),
  );
  /** Looks at the bag again, to see what has come and gone since the last time. */
  const look = () => {
    const now = count(player.now!, r.product);
    for (const [name, k] of kinds) {
      const n = count(player.now!, name);
      kinds.set(name, { held: n, found: k.found + Math.max(0, n - k.held) });
    }
    if (isFire) {
      if (xp() > points) made++;
      spent = made;
    } else {
      made += Math.max(0, now - held);
      spent += Math.max(0, left - inBag());
    }
    [held, left, points] = [now, inBag(), xp()];
    return spent;
  };
  /** After the bank, what is in the bag has changed without anything being made. */
  const forget = () => {
    [held, left, points] = [count(player.now!, r.product), inBag(), xp()];
    for (const [name, k] of kinds) k.held = count(player.now!, name);
    work.refused.clear();
  };
  const work: Work = { times: look, heard: [], refused: new Set() };
  const wanted = () =>
    args.amount === null ? Infinity : Math.max(0, Math.ceil((args.amount - made) / r.makes));
  const first = timesWith(r, together(bagOf(player.now!), player.bank));
  const total = Math.max(1, Math.min(first, wanted()));
  const start = xp();
  const enough = args.level === null ? Infinity : xpForLevel(args.level);
  const share = () => {
    const trained = enough > start ? (xp() - start) / (enough - start) : 0;
    return Math.min(0.99, Math.max(spent / total, trained));
  };
  const result = () => {
    if (r.how.own) {
      const found = [...kinds].filter(([, k]) => k.found > 0).map(([n, k]) => `${n}×${k.found}`);
      return `Identified ${spent} ${r.materials[0]!.item}: ${found.join(', ') || 'nothing'}.`;
    }
    const failed = isFire ? 0 : Math.max(0, spent - Math.round(made / r.makes));
    const inTheBag = isFire ? 0 : count(player.now!, r.product);
    return [
      `Made ${made} ${r.product}${failed > 0 ? `, ${failed} failed` : ''}.`,
      inTheBag > 0 && `${inTheBag} are in the bag.`,
    ]
      .filter(Boolean)
      .join(' ');
  };

  let vain = 0;
  let aside = 0;
  for (;;) {
    look();
    ctx.within = share();
    if (wanted() <= 0) return done(result());
    if (args.level !== null && levelFor(player.now!, r) >= args.level) {
      return done(`Reached level ${args.level} ${r.skill}. ${result()}`);
    }
    if (!isReady()) {
      const has = together(bagOf(player.now!), player.bank);
      const more = timesWith(r, has) > 0 && lackingTools(r, has).length === 0;
      if (!more) {
        const { within } = ctx;
        const prepared = await workOnMaterials(ctx, r, wanted());
        ctx.within = within;
        forget();
        if (prepared?.status === 'done') continue;
        if (prepared) return prepared;
        const text = `${made > 0 ? `${result()} ` : ''}${shortOf(ctx, r)}`;
        return made > 0 && args.amount === null ? done(text) : blocked(text);
      }
      ctx.progress(share(), `Fetching what it takes for ${r.product}`);
      const fetched = await fetch(ctx, r, wanted());
      forget();
      if (fetched.status !== 'done') return fetched;
      if (!isReady()) return blocked(`The bag has no room for the work. ${shortOf(ctx, r)}`);
      continue;
    }

    const { ownDialogue, windows } = ctx;
    const isRunes = r.skill === 'runecraft';
    if (!(isRunes && player.now!.scenery.some((l) => l.options.includes(r.how.option!)))) {
      const failed = await toStation(ctx, r, area);
      if (failed) return failed;
    }
    ctx.progress(share(), `Making ${r.product}: ${made} so far`);
    const before = look();
    work.heard = [];
    ctx.ownDialogue = ctx.windows = true;
    try {
      // Not many more than it takes to the level that is wanted.
      const due = r.xp > 0 ? Math.max(1, Math.ceil((enough - xp()) / r.xp)) : Infinity;
      const goal = before + Math.min(wanted(), inBag(), due);
      const goesOn = isRunes
        ? (await atAltar(ctx, r, work), false)
        : await begin(ctx, r, work, goal - before);
      ctx.patient = true;
      await finish(ctx, work, before, goal, goesOn);
    } finally {
      ctx.patient = false;
      ctx.ownDialogue = ownDialogue;
      ctx.windows = windows;
    }
    if (look() > before) {
      vain = aside = 0;
      continue;
    }
    if (isFire && work.heard.some((t) => /can't light a fire/i.test(t)) && aside < MOST_ASIDE) {
      await stepAside(ctx, aside++);
      continue;
    }
    const why = work.heard.filter(Boolean).at(-1) ?? 'Nothing happened.';
    // What the game will not do now, it will not do a moment later.
    const never = /you need (a|an|level|at least)\b.*level|have to be a member/i.test(why);
    if (never || ++vain >= FRUITLESS) {
      return blocked(`${made > 0 ? `${result()} ` : ''}${r.product} cannot be made: ${why}`);
    }
  }
}

/** Flour comes out of a mill, which is no work of a skill. */
const isMilled = (world: World, product: string) =>
  findsFor(world, product).some((f) => f.how === 'milled');

export const make: Skill<MakeArgs> = {
  check(s, { product, area }, world) {
    if (!world) return NO_PACK;
    if (isMilled(world, product)) return null;
    const r = findRecipe(world, s, null, product);
    if (!r) {
      const others = similar(world, product);
      return `Nobody can make "${product}".${others.length > 0 ? ` Something like it: ${others.join(', ')}.` : ''}`;
    }
    const level = levelFor(s, r);
    if (level < r.level) {
      const first = r.skill && questsFirst(world, s, r.skill);
      return `${r.product} needs level ${r.level} ${r.skill}; it is ${level} now. ${describeRecipe(world, s, r)}.${first ? ` ${first}.` : ''}`;
    }
    if (area && !locate(world, s, area)) return `Unknown place "${area}".`;
    return null;
  },
  run,
};
