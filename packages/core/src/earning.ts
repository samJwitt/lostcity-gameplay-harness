import { inWilderness } from '@harness/protocol';
import type { Shop, World } from '@harness/protocol';
import { NO_RATES, type Rates } from './methods.ts';
import type { Player } from './player.ts';
import { proceeds, type Proceeds } from './prices.ts';
import { bagOf, together } from './recipes.ts';
import { openGuides } from './strategist/planner.ts';
import { runesFor } from './supplies.ts';
import { everyOf } from './surplus.ts';
import { isStrong } from './threats.ts';
import { holdings, trainedWith, type Owned } from './uses.ts';
import { describeSteps, secondsFor, span, Tracer, type Way } from './ways.ts';
import { traveller } from './whereabouts.ts';

/**
 * The ways to come by coins, side by side (PLAN.md, section 7.5): alchemy, things that are made
 * or gathered for a shop, pockets, fights and quests, by what each brings in an hour with all that
 * it takes. It comes out of the same tables as the ways to an item. The choice is the model's.
 */
export interface Earner {
  kind: 'alchemy' | 'goods' | 'theft' | 'fight';
  what: string;
  /** What it brings in an hour, after what it costs. */
  perHour: number;
  shut: string[];
  notes: string[];
}

const COINS = 'Coins';
/** What the ways are compared by, if nobody says how much is wanted. */
const SOME_COINS = 10_000;
/** More of one thing than this is not made or sold in one go. */
const MOST_AT_ONCE = 500;
/** So many loads for shops are looked at. More of them pay as the last one does. */
const MOST_LOADS = 60;
/** This share of what is wanted is not worth another load. */
const NEARLY = 0.95;
/** Slots in the bag. */
const BAG = 28;
/** What a shop always pays, however many it has. */
const LEAST_SHARE = 0.1;
const TICK_S = 0.6;
const HOUR_S = 3600;
/** Guesses at the ticks to make and to gather one, for choosing what is worth tracing. */
const MAKING = 15;
const GATHERING = 30;
/** The same for a cast of alchemy, most of it to come by the nature rune. */
const CASTING = 100;
const HOPELESS = 1e6;
/** Seconds to earn a coin, as long as nothing better is known. */
const EACH_COIN = 0.5;
/** Between two casts. */
const OVERHEAD = 1.3;
/** So many things of each sort are traced, which takes time. */
const TRACED = { now: 5, later: 2, sold: 2 };
/** A level that is further off than this is no way to earn something soon. */
const SOON = 20;
const MOST_SHUT = 2;
const MOST_ROWS = 5;
/** Of each spell, only the best things to cast it on. */
const MOST_CASTS = 2;
/** What brings fewer coins than this is not worth a nature rune. */
const LEAST_PAY = 20;
/** What is spare is only worth a line if it brings this share of what is wanted. */
const SOME = 0.1;
const MOST_QUESTS = 2;
const LEAST_REWARD = 200;
const MOST_NAMED = 6;
/** What brings less than this share of the best is not worth a line. */
const POOR = 0.1;
/** Finding the next one, and a guess at how fast it dies, as for the ways to an item. */
const HUNT = 12;
const HITS = 60;
const HARD_HIT = 0.25;
const MOST_LAIRS = 2;

const round = (n: number) => (n >= 1000 ? Math.round(n / 100) * 100 : Math.round(n / 10) * 10);
const listed = (all: Owned[]) =>
  all
    .slice(0, MOST_NAMED)
    .map(({ item, n }) => `${item}×${n}`)
    .join(', ');

/** How many more than usual a shop has of something. */
type More = (shop: Shop, item: string) => number;

/** Only general stores buy what they do not sell. */
const buys = (shop: Shop, item: string) => shop.general || shop.sells.some((g) => g.item === item);

/** The shop that pays the most for so many of something, with what it still has of it. */
function outlet(world: World, shops: Shop[], more: More, item: string, n: number) {
  const value = world.value(item) ?? 0;
  const [best] = shops
    .filter((shop) => buys(shop, item))
    .map((shop) => ({ shop, ...proceeds(shop, value, n, more(shop, item)) }))
    .sort((a, b) => b.coins - a.coins || a.shop.way - b.shop.way);
  return best && best.coins > 0 ? best : null;
}

/** A guess at the ticks that one of something takes, from nothing. Only for a first choice. */
function effortOf(player: Player, shops: Shop[]): (item: string) => number {
  const world = player.world!;
  const prices = new Map<string, number>();
  for (const g of shops.flatMap((shop) => shop.sells)) {
    if (g.count > 0) prices.set(g.item, Math.min(g.price, prices.get(g.item) ?? Infinity));
  }
  const known = new Map<string, number>();
  const look = (item: string): number => {
    const before = known.get(item);
    if (before !== undefined) return before;
    // What is made of itself is not made out of nothing.
    known.set(item, HOPELESS);
    const made = world.recipes
      .filter((r) => r.product === item && !r.how.own)
      .map((r) => MAKING + r.materials.reduce((n, m) => n + m.count * look(m.item), 0) / r.makes);
    const ticks = Math.min(
      HOPELESS,
      ...made,
      ...(prices.has(item) ? [(prices.get(item)! * EACH_COIN) / TICK_S] : []),
      ...((world.resources ?? []).some((r) => r.item === item) ? [GATHERING] : []),
    );
    known.set(item, ticks);
    return ticks;
  };
  return look;
}

interface Goods {
  now: string[];
  later: string[];
}

/**
 * What can be made or gathered now, and what soon can be, the most worth for its work first.
 * `besides` are ticks that each one takes in any case, so that it had better be worth much.
 */
function goodsFor(player: Player, shops: Shop[], besides = 0): Goods {
  const world = player.world!;
  const effort = effortOf(player, shops);
  const lacks = ({ skill, level }: { skill: string | null; level: number }) =>
    skill === null ? 0 : level - (player.now!.stats[skill]?.level ?? 1);
  const all = [
    ...world.recipes
      .filter((r) => !r.how.own && !r.materials.some((m) => m.item === r.product))
      .map((r) => ({ item: r.product, lacks: lacks(r) })),
    ...(world.resources ?? []).map((r) => ({ item: r.item, lacks: lacks(r) })),
  ];
  const sorted = all
    .filter(({ item }) => item !== COINS && !/ rune$/.test(item))
    .map((it) => ({ ...it, worth: (world.value(it.item) ?? 0) / (besides + effort(it.item)) }))
    .filter(({ worth }) => worth > 0)
    .sort((a, b) => b.worth - a.worth);
  const names = (some: typeof sorted) => [...new Set(some.map(({ item }) => item))];
  const now = names(sorted.filter((it) => it.lacks <= 0));
  return {
    now,
    later: names(sorted.filter((it) => it.lacks > 0 && it.lacks <= SOON)).filter(
      (item) => !now.includes(item),
    ),
  };
}

/** Get so many of something that is not there, and what that takes. */
function getting(tracer: Tracer, item: string, n: number): Way | null {
  const ways = tracer.ways(item, n);
  return ways.find((w) => w.shut.length === 0) ?? ways[0] ?? null;
}

/** How many more a shop takes until it pays half as much as it does now. */
const untilHalf = ({ pays, delta }: Shop, more: number) =>
  delta > 0 ? Math.ceil(Math.max(LEAST_SHARE, pays - more * delta) / 2 / delta) : MOST_AT_ONCE;

const perHourOf = (coins: number, seconds: number) => (coins / Math.max(1, seconds)) * HOUR_S;

/** Things made, gathered or left over, for a shop. */
function selling(tracer: Tracer, shops: Shop[], items: string[], amount: number): Earner[] {
  return items.flatMap((item) => {
    const { all, perHour } = loadsFor(tracer, shops, item, amount);
    const [first, next] = all;
    const way = first && getting(tracer, item, first.n);
    if (!way) return [];
    const { n, shop, sale } = first;
    const then = next
      ? `. The next load pays ${next.sale.first} to ${next.sale.last} each at ${next.shop.name}`
      : '';
    return [
      {
        kind: 'goods',
        what: `${describeSteps(way)}, then shop ${shop.name}: sell ${n} ${item}, which pays ${sale.first} for the first and ${sale.last} for the last${then}`,
        perHour,
        shut: way.shut,
        notes: skillNotes(way),
      },
    ];
  });
}

interface Load {
  n: number;
  shop: Shop;
  sale: Proceeds;
}

/** What so many take, from what one and what a bag of them take, as looking at each is slow. */
function costsOf(tracer: Tracer, item: string) {
  const [one, bag] = [1, BAG].map((n) => {
    const way = getting(tracer, item, n);
    return way && { seconds: tracer.time(way), coins: way.coins };
  });
  if (!one || !bag) return null;
  const line = (first: number, last: number) => (n: number) =>
    first + (Math.max(0, last - first) / (BAG - 1)) * (n - 1);
  return { seconds: line(one.seconds, bag.seconds), coins: line(one.coins, bag.coins) };
}

/**
 * One load after the other until there are so many coins, each for the shop where it brings the
 * most for its time by then. A shop is left when its price has fallen to half, as the shop skill
 * does it, and has only got rid of some of it when the next load is there. So the first load says
 * little about the rest.
 */
function loadsFor(tracer: Tracer, shops: Shop[], item: string, amount: number) {
  const value = tracer.world.value(item) ?? 0;
  const costs = value > 0 ? costsOf(tracer, item) : null;
  const buyers = shops.filter((shop) => buys(shop, item));
  const all: Load[] = [];
  if (!costs) return { all, perHour: 0 };
  /** What each shop has got from these loads, and after how many seconds. */
  const got = new Map<string, { more: number; at: number }>();
  let [coins, seconds, rate] = [0, 0, 0];
  const more = (shop: Shop) => {
    const last = got.get(shop.name);
    return last
      ? Math.max(0, last.more - Math.floor((seconds - last.at) / everyOf(shop, item)))
      : tracer.surplus.of(shop, item, seconds);
  };
  while (coins < amount * NEARLY && all.length < MOST_LOADS) {
    const short = amount - coins;
    const loads = buyers.flatMap((shop) => {
      const has = more(shop);
      // Where the price is low already, a whole bag of it may be more worth the way.
      const sizes = has > 0 ? [untilHalf(shop, has), BAG] : [untilHalf(shop, 0)];
      return sizes.map((most) => {
        let n = Math.max(1, Math.min(Math.ceil(short / value), most));
        let sale = proceeds(shop, value, n, has);
        while (n < most && sale.coins < short) sale = proceeds(shop, value, ++n, has);
        const took = Math.max(1, costs.seconds(n) + secondsFor(shop.way, 0));
        return { n, shop, sale, took, has, brings: sale.coins - costs.coins(n) };
      });
    });
    const [best] = loads.sort((a, b) => b.brings / b.took - a.brings / a.took);
    if (!best || best.brings <= 0) break;
    const { n, shop, sale, took, has, brings } = best;
    seconds += took;
    got.set(shop.name, { more: has + n, at: seconds });
    all.push({ n, shop, sale });
    coins += brings;
    rate = brings / took;
  }
  // What is still short comes no faster than with the last load.
  if (coins < amount * NEARLY && rate > 0) {
    seconds += (amount - coins) / rate;
    coins = amount;
  }
  return { all, perHour: perHourOf(coins, seconds) };
}

/** The experience that comes with it. */
const skillNotes = (way: Way) => way.notes.filter((note) => /^gives .* xp$/.test(note)).slice(0, 2);

interface Casts {
  /** What it is cast on, and how that comes about. */
  what: string;
  n: number;
  coins: number;
  way: Way | null;
}

/** Alchemy on what is spare, what can be made and what shops sell for less than it brings. */
function alchemy(
  tracer: Tracer,
  shops: Shop[],
  made: Goods,
  spare: Owned[],
  amount: number,
): Earner[] {
  const { world, s } = tracer;
  const spells = (world.magic ?? [])
    .filter((spell) => spell.use === 'alchemy')
    .sort((a, b) => a.level - b.level);
  const level = s.stats['magic']?.level ?? 1;
  // The best one there is now, and those after it.
  const open = spells.filter((spell) => spell.level <= level).slice(-1);
  const next = spells.filter((spell) => spell.level > level);
  return [...open, ...next].flatMap((spell) => {
    const pays = (item: string) => Math.floor((world.value(item) ?? 0) * spell.pays);
    const told = (item: string) => `${item}, ${pays(item)} coins each`;
    const sold = shops
      .flatMap((shop) => shop.sells)
      .filter((g) => g.count > 0 && pays(g.item) > g.price)
      .sort((a, b) => pays(b.item) - b.price - (pays(a.item) - a.price))
      .map((g) => g.item);
    const items = new Set([
      ...made.now.slice(0, TRACED.now),
      ...sold.slice(0, TRACED.sold),
      ...made.later.slice(0, TRACED.later),
    ]);
    const casts = [...items].flatMap((item): Casts[] => {
      if (pays(item) <= 0) return [];
      const n = Math.min(MOST_AT_ONCE, Math.ceil(amount / pays(item)));
      const way = getting(tracer, item, n);
      const what = way && `${told(item)} (${describeSteps(way)})`;
      return what ? [{ what, n, coins: n * pays(item), way }] : [];
    });
    const left = ownCasts(spare, pays, amount);
    if (left.coins >= amount * SOME) {
      const what = `what is spare: ${left.items.map(told).join(', ')}`;
      casts.push({ what, n: left.n, coins: left.coins, way: null });
    }
    return casts
      .map(({ what, n, coins, way }): Earner => {
        const runes = runesFor(tracer, spell.runes, n);
        const cost = runes.reduce((sum, r) => sum + r.coins, way?.coins ?? 0);
        const seconds =
          n * (spell.ticks + 1) * OVERHEAD * TICK_S +
          runes.reduce((sum, r) => sum + r.seconds, way ? tracer.time(way) : 0);
        const shut = [
          ...tracer.lacksLevel('magic', spell.level),
          ...(way?.shut ?? []),
          ...runes.flatMap((r) => r.shut),
        ];
        const takes =
          shut.length === 0 ? `. ${n} casts take ${runes.map((r) => r.text).join(', ')}` : '';
        return {
          kind: 'alchemy',
          what: `cast ${spell.name} on ${what}${takes}`,
          perHour: perHourOf(coins - cost, seconds),
          shut: [...new Set(shut)],
          notes: [`gives ${round(spell.xp * n)} magic xp`],
        };
      })
      .sort((a, b) => a.shut.length - b.shut.length || b.perHour - a.perHour)
      .slice(0, MOST_CASTS);
  });
}

/** The dearest of the spare things, as many as it takes for so many coins. */
function ownCasts(spare: Owned[], pays: (item: string) => number, amount: number) {
  const items: string[] = [];
  let [n, coins] = [0, 0];
  for (const it of spare.toSorted((a, b) => pays(b.item) - pays(a.item))) {
    const some = Math.min(it.n, MOST_AT_ONCE - n, Math.ceil((amount - coins) / pays(it.item)));
    if (pays(it.item) < LEAST_PAY || some <= 0) break;
    items.push(it.item);
    n += some;
    coins += some * pays(it.item);
  }
  return { items: items.slice(0, MOST_NAMED), n, coins };
}

/** Coins out of pockets, stalls and chests. */
const stealing = (tracer: Tracer, amount: number): Earner[] =>
  tracer
    .ways(COINS, amount)
    .filter((way) => way.by === 'steal')
    .slice(0, 1)
    .map((way) => ({
      kind: 'theft',
      what: describeSteps(way),
      perHour: perHourOf(amount, tracer.time(way)),
      shut: way.shut,
      notes: way.notes,
    }));

/** Fights for what is left behind: coins, and what no skill has a use for. */
function fighting(player: Player, tracer: Tracer, shops: Shop[]): Earner[] {
  const { world, s } = tracer;
  const health = s.stats['hitpoints']?.level ?? 10;
  const more: More = (shop, item) => player.surplus.of(shop, item);
  const best = new Map<string, Earner>();
  for (const lair of world.lairs(s.me, traveller(s))) {
    const isFit = !isStrong(s, { level: lair.fights }) && lair.hit <= health * HARD_HIT;
    if (!isFit || (inWilderness(lair) && !player.mayEnterWilderness)) continue;
    const ticks = HUNT + ((lair.hitpoints || lair.fights) * HITS) / (20 + s.me.combatLevel);
    const kills = HOUR_S / TICK_S / ticks;
    const sold = (lair.leaves ?? []).flatMap(({ item, count, share }) => {
      const n = Math.floor(kills * share * count);
      if (item === COINS) return [{ item, coins: n }];
      if (trainedWith(world, item).length > 0 || n < 1) return [];
      const coins = outlet(world, shops, more, item, n)?.coins ?? 0;
      return coins > 0 ? [{ item, coins }] : [];
    });
    const coins = sold.reduce((sum, it) => sum + it.coins, 0);
    // The way there is only walked once, and that to the bank now and then.
    const perHour = perHourOf(coins, HOUR_S + secondsFor(lair.way, 0));
    if (perHour <= (best.get(lair.name)?.perHour ?? 0)) continue;
    const named = sold.sort((a, b) => b.coins - a.coins).slice(0, 3);
    best.set(lair.name, {
      kind: 'fight',
      what: `fight ${lair.name} (level ${lair.fights}) at ${lair.x},${lair.z} for ${named.map((it) => it.item).join(', ')}, sold to a shop`,
      ...{ perHour, shut: [], notes: [] },
    });
  }
  return [...best.values()].sort((a, b) => b.perHour - a.perHour).slice(0, MOST_LAIRS);
}

/** Quests that can be begun now and pay coins at their ends. */
function rewards({ world, now }: Player): string[] {
  return openGuides({ world: world!, s: now! })
    .filter(({ lacks }) => lacks.length === 0)
    .flatMap(({ guide }) => {
      const coins = world!.quests.find((q) => q.key === guide.id)?.items[COINS] ?? 0;
      return coins >= LEAST_REWARD ? [{ name: guide.name, coins, minutes: guide.minutes }] : [];
    })
    .sort((a, b) => b.coins / b.minutes - a.coins / a.minutes)
    .slice(0, MOST_QUESTS)
    .map((q) => `${q.name} pays ${q.coins} once, about ${span(q.minutes * 60)}`);
}

/** All of them, those that are open first, by what they bring in an hour. */
export function earners(player: Player, tracer: Tracer, amount = SOME_COINS): Earner[] {
  const { world, now } = player;
  const shops = world!
    .shops(now!.me, traveller(now!))
    .filter((shop) => player.mayEnterWilderness || !inWilderness(shop));
  const made = goodsFor(player, shops);
  const { spare } = holdings(player);
  const items = [...made.now.slice(0, TRACED.now), ...made.later.slice(0, TRACED.later)];
  return [
    ...alchemy(tracer, shops, goodsFor(player, shops, CASTING), spare, amount),
    ...selling(tracer, shops, items, amount),
    ...stealing(tracer, amount),
    ...fighting(player, tracer, shops),
  ]
    .filter((e) => e.perHour > 0)
    .sort((a, b) => a.shut.length - b.shut.length || b.perHour - a.perHour);
}

/** What the spare things would bring in all, in the shop that buys anything. */
function spareLine(player: Player, spare: Owned[]): string {
  if (spare.length === 0) {
    return 'SPARE nothing: whatever there is, a skill, a quest or a fight still has a use for it.';
  }
  const store = player
    .world!.shops(player.now!.me, traveller(player.now!))
    .find((shop) => shop.general);
  const brought = (shop: Shop, { item, n }: Owned) =>
    proceeds(shop, player.world!.value(item) ?? 0, n, player.surplus.of(shop, item)).coins;
  const coins = store ? spare.reduce((n, it) => n + brought(store, it), 0) : 0;
  const brings = [
    ...(coins > 0 ? [`about ${round(coins)} coins in a general store`] : []),
    ...turned(player, spare),
  ];
  return `SPARE, of no more use to any skill, quest or fight: ${listed(spare)}${spare.length > MOST_NAMED ? ' and more' : ''}${brings.length > 0 ? `. All of it brings ${brings.join(', or ')}` : ''}.`;
}

/** What alchemy would make of the spare things, also before the level for it is there. */
function turned({ world, now, bank }: Player, spare: Owned[]): string[] {
  const has = together(bagOf(now!), bank);
  const level = now!.stats['magic']?.level ?? 1;
  return (world!.magic ?? [])
    .filter((spell) => spell.use === 'alchemy')
    .flatMap((spell) => {
      const each = (item: string) => Math.floor((world!.value(item) ?? 0) * spell.pays);
      const worth = spare.filter(({ item }) => each(item) >= LEAST_PAY);
      const casts = worth.reduce((n, it) => n + it.n, 0);
      if (casts === 0) return [];
      const coins = worth.reduce((n, it) => n + it.n * each(it.item), 0);
      const from = spell.level > level ? `, from magic ${spell.level}` : '';
      const runes = Object.entries(spell.runes)
        .map(([rune, n]) => `${n * casts} ${rune}, now ${has[rune] ?? 0}`)
        .join('; ');
      return [`about ${round(coins)} by ${casts} casts of ${spell.name}${from} (takes ${runes})`];
    });
}

/** What is there to be sold, and what a skill still trains on. */
export function describeStock(player: Player): string[] {
  if (player.bank === null) return ['What is spare is not known before a look into the bank.'];
  const { spare, training } = holdings(player);
  const kept = training
    .slice(0, MOST_NAMED)
    .map(({ item, n, skills }) => `${item}×${n} (${skills.join(', ')})`);
  return [
    spareLine(player, spare),
    ...(kept.length > 0
      ? [
          `NOT SPARE, because a skill trains on it and it takes work to get again: ${kept.join(', ')}${training.length > MOST_NAMED ? ' and more' : ''}.`,
        ]
      : []),
  ];
}

/** The best few that are open, one line for each, for a job that failed for want of coins. */
export function toEarn(player: Player, amount: number, most: number): string[] {
  if (!player.world || !player.now) return [];
  return earners(player, new Tracer(player), amount)
    .filter((e) => e.shut.length === 0)
    .slice(0, most)
    .map(
      ({ what, perHour }, i) =>
        `(${i + 1}) ${what}, about ${span((amount / perHour) * HOUR_S)} for ${amount}.`,
    );
}

/** The ways to come by coins, for whoever has to choose one. */
export function describeEarning(
  player: Player,
  amount: number | null = null,
  most = MOST_ROWS,
  rates: Rates = NO_RATES,
): string[] {
  if (!player.world || !player.now) return [];
  const tracer = new Tracer(player, rates);
  const all = earners(player, tracer, amount ?? SOME_COINS);
  const [best] = all.map((e) => e.perHour).sort((a, b) => b - a);
  const worth = all.filter((e) => e.perHour >= (best ?? 0) * POOR);
  const open = worth.filter((e) => e.shut.length === 0).slice(0, most);
  const shut = worth
    // The best of each kind, those first that lack the least.
    .filter((e, i, them) => {
      return (
        e.shut.length > 0 && them.findIndex((o) => o.shut.length > 0 && o.kind === e.kind) === i
      );
    })
    .slice(0, MOST_SHUT);
  const line = ({ what, perHour, notes }: Earner) => {
    const time = amount === null ? '' : `, ${span((amount / perHour) * HOUR_S)} for ${amount}`;
    return `about ${round(perHour)} coins an hour${time}: ${what}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`;
  };
  const quests = rewards(player);
  return [
    'EARN, the ways to get coins, by what each brings in an hour after its costs, with all the walking and work that it takes. All guesses. Which one, if any, is your choice.',
    ...open.map((e, i) => `${i + 1}. ${line(e)}`),
    ...shut.map((e) => `- NOT YET, needs ${e.shut.join(' and ')}: ${line(e)}`),
    ...(quests.length > 0 ? [`- Quests: ${quests.join('; ')}`] : []),
    ...describeStock(player).map((text) => `- ${text}`),
  ];
}
