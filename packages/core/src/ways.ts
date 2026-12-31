import { chanceOf, inWilderness, isUnderground, spotKey } from '@harness/protocol';
import type {
  Find,
  Goods,
  Lair,
  Recipe,
  Shop,
  Snapshot,
  Spot,
  Station,
  Theft,
  Traveller,
  Workplace,
  World,
} from '@harness/protocol';
import { distance, isTool, serves } from './facts.ts';
import { chanceToSteal, NO_RATES, ticksToSteal, type Rates } from './methods.ts';
import type { Player } from './player.ts';
import { costOf, proceeds } from './prices.ts';
import { bagOf, together, type Holdings } from './recipes.ts';
import { bestTool } from './skills/gear.ts';
import { hoursTo } from './strategist/planner.ts';
import type { Surplus } from './surplus.ts';
import { isStrong } from './threats.ts';
import { traveller } from './whereabouts.ts';
import { holdings, type Owned } from './uses.ts';
import { callSpot, danger, mayLeave } from './workplaces.ts';

/**
 * Tracing back from something that is wanted to all the ways to get it, and to what each of them
 * takes in turn (PLAN.md, section 7.3). Everything here is a fact or a guess at a time. Which way
 * to go is the model's choice.
 */
export interface Way {
  by: 'have' | 'bank' | 'buy' | 'make' | 'gather' | 'steal' | 'kill' | 'pick' | 'sell';
  steps: Step[];
  /** Steps on foot, and the ticks of work besides. */
  walk: number;
  ticks: number;
  coins: number;
  /** Where it ends. */
  at: Spot;
  /** What it takes out of the bag and the bank. */
  used: Holdings;
  /** What stands in the way now: a level, a quest, coins. */
  shut: string[];
  notes: string[];
  /** The other ways for each thing that it takes. */
  parts: { item: string; others: Way[] }[];
}

interface Step {
  text: string;
  /** What comes out of the bank, which the next job fetches by itself. */
  bank?: string;
  /** Made on the way to something else, which make does by itself. */
  isMade?: true;
}

const COINS = 'Coins';
const TICK_S = 0.6;
/** Full energy lasts for about this many ticks of running. */
const RUN_TICKS = 140;
/** Measuring the ways from one more place takes a moment, so after so many they are guessed. */
const MOST_PLACES = 6;
/** A way that is guessed is this much longer than it looks on the map. */
const WINDING = 1.3;
/** A pie takes a shell, which takes dough, which takes flour, which takes grain. */
const MOST_DEEP = 5;
/** More than this many looks at things would take too long. */
const MOST_LOOKS = 1500;
/** What one place does not have at once needs trips to the bank. */
const BAG = 28;
const NO_WAY = 5000;
const MAKE = { few: 4, many: 15 };
const GATHER = { few: 15, many: 30 };
/** What takes so many times as long as the quickest way, and more, is not worth telling. */
const TOO_SLOW = 5;
const LITTLE = 300;
const SHUT = 1e9;
/** Coins come in at about this many seconds each, until it is known better. */
const EACH_COIN = 0.5;
const SOME_COINS = 5000;
const TRADE = 10;
const BANKING = 5;
const PICK = 4;
/** Up and down the ladders of a mill. */
const MILL = 40;
/** Finding the next one, and a guess at how fast it dies. */
const HUNT = 12;
const HITS = 60;
/** A shop that does not say how soon it has more. */
const RESTOCK = 100;

const round = (n: number) => (n >= 1000 ? Math.round(n / 10) * 10 : Math.round(n));

/** Seconds for so many steps on foot and ticks of work. */
export const secondsFor = (walk: number, ticks: number) =>
  (Math.max(walk / 2, walk - RUN_TICKS) + ticks) * TICK_S;

export function span(seconds: number): string {
  if (seconds < 90) return `${Math.max(5, Math.round(seconds / 5) * 5)} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 360) / 10} h`;
}

/** What there is around one place, with how far away each is. */
interface Around {
  shops: Shop[];
  stations: Station[];
  work: Workplace[];
  marks: Workplace[];
  lairs: Lair[];
  bank: (Spot & { way: number }) | null;
  way(to: Spot): number | null;
}

const least = <T>(all: readonly T[], cost: (it: T) => number): T | undefined =>
  all.reduce<{ it?: T; cost: number }>(
    (best, it) => {
      const c = cost(it);
      return c < best.cost ? { it, cost: c } : best;
    },
    { cost: Infinity },
  ).it;

/** Whoever leaves an item, from the words of the knowledge pack: "Cow level 2 (1 in 4)". */
function leavers(text: string | null): { name: string; level: number; share: number }[] {
  return (text ?? '').split(/, (?=[A-Z])/).flatMap((one) => {
    const [, name, level, share] = /^(.+?) level (\d+) \((?:1 in (\d+)|always)\b/.exec(one) ?? [];
    return name ? [{ name, level: Number(level), share: 1 / Number(share ?? 1) }] : [];
  });
}

/** Looks for the ways to things from where the character is. One is made for each question. */
export class Tracer {
  readonly world: World;
  readonly s: Snapshot;
  readonly surplus: Surplus;
  readonly wealth: number;
  readonly #who: Traveller;
  readonly #bag: Holdings;
  readonly #bank: Holdings;
  readonly #rates: Rates;
  readonly #to: Spot | null;
  readonly #mayWild: boolean;
  readonly #around = new Map<string, Around>();
  readonly #known = new Map<string, Way[]>();
  readonly #start: Around;
  /** What nothing has a use for any more, once that is asked. */
  readonly #spare: () => Owned[];
  #looks = 0;
  /** Seconds to earn one coin, once that is asked. */
  #each: number | null = null;

  constructor(player: Player, rates: Rates = NO_RATES, to: Spot | null = null) {
    this.world = player.world!;
    this.s = player.now!;
    this.surplus = player.surplus;
    this.#who = traveller(this.s);
    this.#bag = together(bagOf(this.s), null);
    this.#bank = together({}, player.bank);
    this.#rates = rates;
    this.#to = to;
    this.#mayWild = player.mayEnterWilderness;
    let spare: Owned[] | null = null;
    this.#spare = () => (spare ??= holdings(player).spare);
    this.wealth = (this.#bag[COINS] ?? 0) + (this.#bank[COINS] ?? 0);
    this.#start = this.#from(this.s.me);
  }

  /** How many there are in the bag and the bank. */
  has(item: string): number {
    return this.#held(this.#bag, item) + this.#held(this.#bank, item);
  }

  #held(all: Holdings, item: string): number {
    if (all[item] !== undefined || !/^(pick)?axe$/i.test(item)) return all[item] ?? 0;
    return Object.entries(all).reduce((n, [name, k]) => n + (serves(name, item) ? k : 0), 0);
  }

  /** Everything around a place. It is measured for the first few, and guessed for the others. */
  #from({ x, z, level }: Spot): Around {
    const at = { x, z, level };
    const key = spotKey(at);
    const before = this.#around.get(key);
    if (before) return before;
    const found = this.#around.size < MOST_PLACES ? this.#measure(at) : this.#guess(at);
    this.#around.set(key, found);
    return found;
  }

  #measure(at: Spot): Around {
    const { world } = this;
    const who = this.#who;
    const isFit = (spot: Spot) => this.#mayWild || !inWilderness(spot);
    const bank = world.nearestBank(at, who);
    const spots = [
      ...(world.finds ?? []).flatMap((f) => f.spots).filter(isFit),
      ...(this.#to ? [this.#to] : []),
      ...(bank ? [bank] : []),
    ];
    // All of these come out of one look at the map, as long as they are asked for together.
    const ways = new Map(world.nearest(at, spots, who).map((s) => [spotKey(s), s.way]));
    return {
      shops: world.shops(at, who).filter(isFit),
      stations: world.stations(at, who).filter(isFit),
      work: world.workplaces(at, who).filter(isFit),
      marks: world.marks(at, who).filter(isFit),
      lairs: world.lairs(at, who).filter(isFit),
      bank: bank && { ...bank, way: ways.get(spotKey(bank)) ?? 0 },
      way: (to) => ways.get(spotKey(to)) ?? null,
    };
  }

  #guess(at: Spot): Around {
    const first = this.#start;
    const here = this.#crow(this.s.me, at);
    const from = <T extends Spot & { way: number }>(all: T[]): T[] =>
      all.map((it) => ({ ...it, way: Math.max(this.#crow(at, it), Math.abs(it.way - here)) }));
    return {
      shops: from(first.shops),
      stations: from(first.stations),
      work: from(first.work),
      marks: from(first.marks),
      lairs: from(first.lairs),
      bank: first.bank && from([first.bank])[0]!,
      way: (to) => (first.way(to) === null ? null : this.#crow(at, to)),
    };
  }

  /** The way as the crow flies, made longer. Into a cave, it is that to what is above it. */
  #crow(a: Spot, b: Spot): number {
    const above = ({ x, z }: Spot) => ({ x, z: z >= 6400 ? z - 6400 : z });
    const under = isUnderground(a) === isUnderground(b) ? 0 : MILL;
    return distance(above(a), above(b)) * WINDING + under;
  }

  /** How long a way takes, with the way on to where it is needed, once there are the coins for it. */
  time(way: Way): number {
    const on = this.#to ? (this.#from(way.at).way(this.#to) ?? this.#crow(way.at, this.#to)) : 0;
    return secondsFor(way.walk + on, way.ticks);
  }

  /** The same, with what it takes to earn the coins that are short. */
  seconds(way: Way): number {
    return this.time(way) + this.earning(way.coins);
  }

  /** How long it takes to earn what is short of so many coins, by the best work for that. */
  earning(coins: number): number {
    const short = coins - this.wealth;
    if (short <= 0) return 0;
    if (this.#each === null) {
      // Earning may take a tool, which costs coins too.
      this.#each = EACH_COIN;
      const [best] = this.#earn(SOME_COINS, this.#begin(this.s.me, {}), false)
        .concat(this.#steal(COINS, SOME_COINS, this.#begin(this.s.me, {}), [COINS], 1))
        .filter((w) => w.shut.length === 0)
        .map((w) => this.time(w))
        .sort((a, b) => a - b);
      this.#each = (best ?? SOME_COINS * EACH_COIN) / SOME_COINS;
    }
    return short * this.#each;
  }

  /** What a level still takes, or nothing if it is there. */
  lacksLevel(skill: string | null, level: number): string[] {
    const now = skill === null ? 99 : (this.s.stats[skill]?.level ?? 1);
    if (skill === null || now >= level) return [];
    const hours = hoursTo(this.world, this.s, skill, level, this.#rates);
    return [`${skill} ${level} (now ${now}, about ${span(hours * 3600)} of training)`];
  }

  #lacksQuest(quest: string | null): string[] {
    return quest === null || this.s.quests?.done.includes(quest) ? [] : [`the quest "${quest}"`];
  }

  /** For putting ways in order: seconds, and what is not open is last. */
  #cost(way: Way): number {
    const shut = way.shut.length > 0 ? SHUT : 0;
    return secondsFor(way.walk, way.ticks) + this.earning(way.coins) + shut;
  }

  /** Those that are open come first, and of those the quickest. */
  #sorted(ways: Way[]): Way[] {
    return ways
      .map((way) => ({ way, cost: this.#cost(way) }))
      .sort((a, b) => a.cost - b.cost)
      .map(({ way }) => way);
  }

  /** All the ways to get so many of something: those that are open first, then the quickest. */
  ways(item: string, count: number): Way[] {
    const has = this.has(item);
    const empty = this.#begin(this.s.me, {});
    const all = this.#ways(item, Math.max(1, count), empty, [], true);
    const open = all.filter((w) => w.shut.length === 0).map((w) => this.seconds(w));
    const quickest = Math.min(...open);
    return all
      .filter((way) => this.seconds(way) < TOO_SLOW * quickest + LITTLE)
      .filter((way) => has === 0 || (way.by !== 'have' && way.by !== 'bank'))
      .map((way) => ({ way, cost: this.seconds(way) + (way.shut.length > 0 ? SHUT : 0) }))
      .sort((a, b) => a.cost - b.cost)
      .map(({ way }) => way);
  }

  #begin(at: Spot, used: Holdings): Way {
    const { x, z, level } = at;
    return {
      ...{ by: 'have', steps: [], walk: 0, ticks: 0, coins: 0, at: { x, z, level }, used },
      ...{ shut: [], notes: [], parts: [] },
    };
  }

  /** What is left of something in the bag or the bank by then. */
  #left(all: Holdings, item: string, used: Holdings, where: 'bag' | 'bank'): number {
    return Math.max(0, this.#held(all, item) - (used[`${where} ${item}`] ?? 0));
  }

  /** The ways to go on from what is done so far to having an item as well. */
  #ways(item: string, count: number, so: Way, above: string[], isTop = false): Way[] {
    const { x, z, level } = so.at;
    const key = JSON.stringify([item, count, x, z, level, above.length, so.used]);
    const before = this.#known.get(key);
    const found = before ?? this.#look(item, count, this.#begin(so.at, so.used), above, isTop);
    if (!before) this.#known.set(key, found);
    return found;
  }

  #look(item: string, count: number, so: Way, above: string[], isTop: boolean): Way[] {
    if (above.includes(item)) return [];
    const inBag = this.#left(this.#bag, item, so.used, 'bag');
    const inBank = this.#left(this.#bank, item, so.used, 'bank');
    let from = so;
    if (!isTop && item !== COINS) {
      const bag = Math.min(count, inBag);
      const bank = Math.min(count - bag, inBank);
      if (bag > 0) from = { ...from, used: this.#use(from.used, 'bag', item, bag) };
      if (bank > 0) from = this.#toBank(from, item, bank);
      if (bag + bank >= count) return [{ ...from, by: bank > 0 ? 'bank' : 'have' }];
      count -= bag + bank;
    }
    const isDeep = above.length >= MOST_DEEP || ++this.#looks > MOST_LOOKS;
    const within = [...above, item];
    const some = isTop ? 3 : 1;
    const ways = [
      ...this.#buy(item, count, from, some),
      ...this.#steal(item, count, from, within, isTop ? 2 : 1),
      ...(isDeep ? [] : this.#gather(item, count, from, within)),
      ...(isDeep ? [] : this.#make(item, count, from, within, some)),
      ...(isDeep ? [] : this.#find(item, count, from, within, some)),
      ...this.#kill(item, count, from, isTop ? 2 : 1),
      ...(item === COINS ? this.#earn(count, from) : []),
    ];
    return this.#sorted(ways);
  }

  #use(used: Holdings, where: 'bag' | 'bank', item: string, n: number): Holdings {
    const key = `${where} ${item}`;
    return { ...used, [key]: (used[key] ?? 0) + n };
  }

  #toBank(so: Way, item: string, n: number): Way {
    const { bank } = this.#from(so.at);
    const isThere = bank && spotKey(bank) === spotKey(so.at);
    return {
      ...so,
      steps: [...so.steps, { text: '', bank: n === 1 ? item : `${round(n)} ${item}` }],
      walk: so.walk + (bank?.way ?? NO_WAY),
      ticks: so.ticks + (isThere ? 0 : BANKING),
      at: bank ? { x: bank.x, z: bank.z, level: bank.level } : so.at,
      used: this.#use(so.used, 'bank', item, n),
    };
  }

  /** Go on with something at a place. */
  #go(so: Way, by: Way['by'], to: Spot & { way: number }, ticks: number, text: string): Way {
    const { x, z, level } = to;
    return {
      ...so,
      ...{ by, at: { x, z, level }, steps: [...so.steps, { text }] },
      ...{ walk: so.walk + to.way, ticks: so.ticks + ticks },
    };
  }

  /**
   * Get several things, one after the other, each by the way that is quickest from there. The
   * other ways are kept, so that whoever chooses sees them. If there is no way to one of them, its
   * name comes back.
   */
  #all(needs: { item: string; count: number }[], so: Way, above: string[]): Way | string {
    let done = so;
    const left = needs.filter((n) => n.count > 0);
    while (left.length > 0) {
      const next = left.map((need) => ({
        need,
        ways: this.#ways(need.item, need.count, done, above),
      }));
      const none = next.find(({ ways }) => ways.length === 0);
      if (none) return none.need.item;
      const { need, ways } = least(
        next,
        ({ ways: [w] }) => w!.walk + (w!.shut.length > 0 ? SHUT : 0),
      )!;
      const [best, ...others] = ways as [Way, ...Way[]];
      left.splice(left.indexOf(need), 1);
      const most = TOO_SLOW * secondsFor(best.walk, best.ticks) + LITTLE;
      const isOther = (w: Way) =>
        w.by !== best.by && w.shut.length === 0 && secondsFor(w.walk, w.ticks) < most;
      const kept = [...new Map(others.filter(isOther).map((w) => [w.by, w])).values()];
      done = {
        ...best,
        by: so.by,
        steps: [...done.steps, ...best.steps],
        walk: done.walk + best.walk,
        ticks: done.ticks + best.ticks,
        coins: done.coins + best.coins,
        shut: [...new Set([...done.shut, ...best.shut])],
        notes: [...done.notes, ...best.notes],
        parts: [
          ...done.parts,
          ...(kept.length > 0 ? [{ item: need.item, others: kept.slice(0, 3) }] : []),
          ...best.parts,
        ],
      };
    }
    return done;
  }

  #buy(item: string, count: number, so: Way, most: number): Way[] {
    const priced = (shops: Shop[]) =>
      shops.flatMap((shop) => {
        const goods = shop.sells.filter(
          (g) =>
            g.count > 0 &&
            serves(g.item, item) &&
            (!isTool(item) || g.item !== item || bestTool([g.item], this.#best(item)) !== null),
        );
        const g = least(goods, (it) => it.price);
        return g ? [{ shop, g }] : [];
      });
    if (priced(this.#start.shops).length === 0) return [];
    // Coins come out of the bank first, and only once.
    const least1 = Math.min(...priced(this.#start.shops).map(({ g }) => g.price)) * count;
    const isPaid = so.used['paid'] !== undefined;
    const isShort = !isPaid && (this.#bag[COINS] ?? 0) < so.coins + least1;
    const from =
      isShort && (this.#bank[COINS] ?? 0) > 0
        ? { ...this.#toBank(so, COINS, 0), steps: so.steps }
        : so;
    const paid = { ...from, used: { ...from.used, paid: 1 } };
    const offers = priced(this.#from(from.at).shops);
    const on = (it: Shop) => (this.#to ? it.way + this.#crow(it, this.#to) : it.way);
    const cost = (shop: Shop, g: Goods) => costOf(shop, g, this.world.value(g.item), count);
    const chosen = [
      least(offers, ({ shop }) => shop.way),
      least(offers, ({ shop }) => on(shop)),
      least(offers, ({ g, shop }) => cost(shop, g) * 1e4 + shop.way),
    ].filter((it) => it !== undefined);
    return [...new Set(chosen)].slice(0, most).map(({ shop, g }) => {
      const coins = cost(shop, g);
      const wait = Math.max(0, count - g.count) * (g.every || RESTOCK);
      const text = `shop ${shop.name}: buy ${round(count)} ${g.item} (${round(coins)} coins)`;
      const way = this.#go(paid, 'buy', shop, TRADE + wait, text);
      const few = `${shop.name} has ${g.count} ${g.item} at a time, one more every ${span((g.every || RESTOCK) * TICK_S)}`;
      return { ...way, coins: so.coins + coins, notes: wait > 0 ? [...way.notes, few] : way.notes };
    });
  }

  /** The level that matters for a tool of a kind. */
  #best(tool: string): number {
    const skill = /pickaxe/i.test(tool) ? 'mining' : /axe/i.test(tool) ? 'woodcutting' : null;
    return skill ? (this.s.stats[skill]?.level ?? 1) : 99;
  }

  #make(item: string, count: number, so: Way, above: string[], most: number): Way[] {
    const fits = (r: Recipe) =>
      r.product === item && !r.materials.some((m) => above.includes(m.item));
    const ways = this.world.recipes.filter(fits).flatMap((r) => {
      const level = r.skill === null ? 99 : (this.s.stats[r.skill]?.level ?? 1);
      const chance = r.chance
        ? Math.max(...Object.keys(r.chance).map((k) => chanceOf(r, k, Math.max(level, r.level))))
        : 1;
      const times = Math.max(1, Math.round(count / (r.makes * chance * (r.share ?? 1))));
      const pay = r.materials.find((m) => m.item === COINS);
      const needs = [
        ...r.materials
          .filter((m) => m.item !== COINS)
          .map((m) => ({ item: m.item, count: Math.max(1, Math.ceil(m.count * times)) })),
        ...r.tools.map((tool) => ({ item: tool, count: 1 })),
      ];
      const text0 = `make ${round(count)} ${item}`;
      const got = this.#all(needs, so, above);
      if (typeof got === 'string') return this.#none(so, 'make', text0, got, above);
      const kinds = r.stations;
      const place = kinds
        ? least(
            this.#from(got.at).stations.filter((t) => kinds.includes(t.kind)),
            (t) => t.way + danger(this.s, t.attackers),
          )
        : { ...got.at, way: 0, kind: null };
      if (!place) return this.#none(so, 'make', text0, `to a ${kinds?.join(' or ')}`, above);
      const where = place.kind ? ` at the ${place.kind} ${callSpot(this.world, place)}` : '';
      const text = `${text0}${where}`;
      const ticks = times * (times > BAG ? MAKE.many : MAKE.few);
      const way = this.#go(got, 'make', place, ticks, text);
      const last: Step = { text, ...(!r.how.own && { isMade: true }) };
      const spoilt = Math.round(100 * (1 - chance * (r.share ?? 1)));
      return [
        {
          ...way,
          // Whatever has to be made on the way, make does by itself.
          steps: [...got.steps.filter((step) => !step.isMade), last],
          coins: got.coins + Math.ceil((pay?.count ?? 0) * times),
          shut: [...new Set([...got.shut, ...this.lacksLevel(r.skill, r.level)])],
          notes: [
            ...got.notes,
            ...(spoilt > 0 ? [`${spoilt}% of ${item} fail`] : []),
            ...(r.skill && r.xp > 0 ? [`gives ${round(r.xp * times)} ${r.skill} xp`] : []),
          ],
        },
      ];
    });
    return this.#sorted(ways).slice(0, most);
  }

  #gather(item: string, count: number, so: Way, above: string[]): Way[] {
    return (this.world.resources ?? [])
      .filter((r) => r.item === item)
      .flatMap((r) => {
        const [tool, ...bait] = r.needs;
        const needs = [
          ...(tool ? [{ item: tool, count: 1 }] : []),
          ...bait.map((b) => ({ item: b, count })),
        ].filter((n) => !this.#wears(n.item));
        const got = this.#all(needs, so, above);
        if (typeof got === 'string')
          return this.#none(so, 'gather', `gather ${round(count)} ${item}`, got, above);
        const place = least(
          this.#from(got.at).work.filter((w) => w.item === item),
          (w) => w.way + danger(this.s, w.attackers),
        );
        if (!place) return [];
        const ticks = count * (count > BAG ? GATHER.many : GATHER.few);
        const text = `gather ${round(count)} ${item} at ${place.x},${place.z}`;
        const way = this.#go(got, 'gather', place, ticks, text);
        return [
          {
            ...way,
            shut: [...got.shut, ...this.lacksLevel(r.skill, r.level)],
            notes: [...got.notes, `gives ${round(r.xp * count)} ${r.skill} xp`],
          },
        ];
      });
  }

  /** That something cannot be done because one thing is out of reach. Only the question itself says so. */
  #none(so: Way, by: Way['by'], text: string, what: string, above: string[]): Way[] {
    if (above.length > 1) return [];
    const shut = what.startsWith('to a ')
      ? `no way ${what} is known now`
      : `no way to get ${what} is known`;
    return [{ ...so, by, steps: [{ text }], walk: NO_WAY, shut: [shut] }];
  }

  #wears(item: string): boolean {
    return this.s.worn.some((w) => serves(w.name, item));
  }

  #steal(item: string, count: number, so: Way, above: string[], most: number): Way[] {
    const from = this.#from(so.at);
    const ways = (this.world.thefts ?? [])
      .filter((t) => (t.gives[item] ?? 0) > 0 && t.needs.every((n) => !above.includes(n)))
      .flatMap((t) => {
        const place = least(
          from.marks.filter((w) => w.item === t.name),
          (w) => w.way + danger(this.s, w.attackers),
        );
        return place ? [this.#rob(t, item, count, so, place)] : [];
      });
    return this.#sorted(ways).slice(0, most);
  }

  #rob(t: Theft, item: string, count: number, so: Way, place: Workplace): Way {
    const level = Math.max(t.level, this.s.stats['thieving']?.level ?? 1);
    const chance = chanceToSteal(t, level);
    const share = t.gives[item]!;
    const times = Math.max(1, count / (share * chance));
    const ticks = times * ticksToSteal(t, level);
    const many = share < 0.95 ? ` (about ${Math.ceil(times)} thefts)` : '';
    const text = `thieve ${t.name} for ${round(count)} ${item}${many} at ${place.x},${place.z}`;
    const missing = t.needs.filter((n) => this.has(n) === 0).map((n) => `a ${n}`);
    const risk =
      t.hurts > 0
        ? [`${Math.round(100 * (1 - chance))}% are caught, for ${t.hurts} hitpoints`]
        : t.guards.length > 0
          ? [`${t.guards.join(' and ')} attack a thief in their sight`]
          : [];
    const way = this.#go(so, 'steal', place, ticks, text);
    return {
      ...way,
      shut: [
        ...so.shut,
        ...this.lacksLevel('thieving', t.level),
        ...this.#lacksQuest(t.quest),
        ...missing,
      ],
      notes: [...so.notes, `gives ${round(t.xp * times * chance)} thieving xp`, ...risk],
    };
  }

  #kill(item: string, count: number, so: Way, most: number): Way[] {
    // Of coins, it is not known how many are left behind.
    if (item === COINS) return [];
    const { lairs } = this.#from(so.at);
    const ways = leavers(this.world.leftBy(item)).flatMap(({ name, level, share }) => {
      const lair = least(
        lairs.filter((l) => l.name === name && l.fights === level && mayLeave(l, item)),
        (l) => l.way,
      );
      if (!lair) return [];
      const kills = Math.max(1, count / share);
      const ticks =
        kills * (HUNT + ((lair.hitpoints || level) * HITS) / (20 + this.s.me.combatLevel));
      const text = `fight ${name} (level ${level}) at ${lair.x},${lair.z} for ${round(count)} ${item}${share < 1 ? `, about ${Math.ceil(kills)} kills` : ''}`;
      const way = this.#go(so, 'kill', lair, ticks, text);
      const isHard = isStrong(this.s, { level });
      return [{ ...way, shut: [...so.shut, ...(isHard ? [`${name} is too strong now`] : [])] }];
    });
    return this.#sorted(ways).slice(0, most);
  }

  #find(item: string, count: number, so: Way, above: string[], most: number): Way[] {
    const ways = (this.world.finds ?? [])
      .filter((f) => f.item === item && !f.takes.some((t) => above.includes(t)))
      .flatMap((f) => {
        const needs = [
          ...f.takes.map((t) => ({ item: t, count })),
          ...f.keeps.map((k) => ({ item: k, count: 1 })),
        ];
        const got = this.#all(needs, so, above);
        if (typeof got === 'string')
          return this.#none(so, 'pick', `gather ${round(count)} ${item}`, got, above);
        const { way } = this.#from(got.at);
        const place = least(
          f.spots.map((spot) => ({ ...spot, way: way(spot) ?? Infinity })),
          (spot) => spot.way,
        );
        if (!place) return [];
        const parts = f.each.length + f.after.length;
        const waits = Math.max(0, count - place.count) / place.count;
        const ticks = count * PICK * parts + waits * f.every + (f.after.length > 0 ? MILL : 0);
        const text =
          f.how === 'milled'
            ? `make ${round(count)} ${item} at the mill ${callSpot(this.world, place)}`
            : `gather ${round(count)} ${item} (${describeFind(f)}) at ${place.x},${place.z}`;
        return [this.#go(got, 'pick', place, ticks, text)];
      });
    return this.#sorted(ways).slice(0, most);
  }

  /** Coins for what is there and spare, and for what can be gathered. */
  #earn(count: number, so: Way, isOwnSold = true): Way[] {
    const { shops } = this.#from(so.at);
    const store = shops.find((shop) => shop.general);
    if (!store) return [];
    const worth = (item: string, n: number) =>
      proceeds(store, this.world.value(item) ?? 0, n, this.surplus.of(store, item)).coins;
    // What a skill trains on is not for sale, however many coins are short.
    const own = (isOwnSold ? this.#spare() : [])
      .map(({ item, n }) => ({ item, n, coins: worth(item, n) }))
      .filter(({ coins }) => coins >= 1)
      .sort((a, b) => b.coins - a.coins)
      .slice(0, 6);
    const all = own.reduce((n, { coins }) => n + coins, 0);
    const list = own.map(({ item, n, coins }) => `${n} ${item} for about ${round(coins)}`);
    const sale = this.#go(so, 'sell', store, TRADE * 3, `shop ${store.name}: sell what is spare`);
    const sold: Way = {
      ...sale,
      shut: all < count ? [`it would bring only about ${round(all)} coins`] : [],
      notes: [`there is ${list.join(', ')}`],
    };
    const levels = (skill: string) => this.s.stats[skill]?.level ?? 1;
    const work = (this.world.resources ?? [])
      .filter((r) => levels(r.skill) >= r.level && worth(r.item, 1) > 0)
      .sort((a, b) => worth(b.item, 1) - worth(a.item, 1))
      .slice(0, 2)
      .flatMap((r) => {
        const many = Math.ceil(count / worth(r.item, 10)) * 10;
        return this.#gather(r.item, many, so, [COINS]).map((way): Way => {
          const text = `shop ${store.name}: sell ${round(many)} ${r.item}`;
          return this.#go(way, 'sell', store, TRADE, text);
        });
      });
    return [...(own.length > 0 ? [sold] : []), ...work];
  }
}

const HOW: Record<Find['how'], string> = {
  ...{ 'lies there': 'lies on the ground', picked: 'grows there' },
  ...{ 'from an animal': 'from an animal', milled: 'milled' },
};
export const describeFind = ({ how, each: [first] }: Find): string =>
  how === 'from an animal' ? `from a ${first?.on}` : HOW[how];

const CALLED: Record<Way['by'], string> = {
  ...{ have: 'IN THE BAG', bank: 'IN THE BANK', buy: 'BUY', make: 'MAKE', gather: 'GATHER' },
  ...{ steal: 'STEAL', kill: 'KILL', pick: 'TAKE', sell: 'SELL' },
};

/** What to do, in order. What the bank has is fetched by the job that comes next. */
export function describeSteps({ steps, by }: Way): string {
  const texts: string[] = [];
  let bank: string[] = [];
  const flush = () => {
    if (bank.length > 0) texts.push(`${bank.join(' and ')} out of the bank`);
    bank = [];
  };
  for (const step of steps) {
    if (step.bank !== undefined) bank.push(step.bank);
    else {
      flush();
      texts.push(step.text);
    }
  }
  flush();
  return texts.join(', then ') || (by === 'have' ? 'in the bag' : 'nothing');
}

const costs = (tracer: Tracer, { coins, ...way }: Way): string => {
  const short = coins - tracer.wealth;
  const price = coins > 0 ? `, ${round(coins)} coins` : '';
  const lacking = short > 0 ? `, SHORT OF ${round(short)} coins, which is counted in` : '';
  return `about ${span(tracer.seconds({ ...way, coins }))}${price}${lacking}`;
};

/** One way on one line. */
export const describeWay = (tracer: Tracer, way: Way): string =>
  `${CALLED[way.by]}, ${costs(tracer, way)}: ${describeSteps(way)}`;
