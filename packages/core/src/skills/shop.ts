import {
  type Goods,
  inWilderness,
  noted,
  unnoted,
  type ItemSlot,
  type Shop,
  type Snapshot,
} from '@harness/protocol';
import { distance, isFood, isTool, named, nameIn, serves } from '../facts.ts';
import type { Player } from '../player.ts';
import { affordable, costOf, proceeds } from '../prices.ts';
import { describeSpared } from '../staves.ts';
import { everyOf } from '../surplus.ts';
import { toEarn } from '../earning.ts';
import { waysTo } from '../trace.ts';
import { doorTowards } from '../tutorial.ts';
import { holdings, trainedWith } from '../uses.ts';
import { describeSteps, span, Tracer } from '../ways.ts';
import { traveller } from '../whereabouts.ts';
import { useBank } from './bank.ts';
import { describeFood, foodIn } from '../food.ts';
import { bestTool } from './gear.ts';
import {
  blocked,
  count,
  done,
  isFull,
  owned,
  spoils,
  words,
  type Ctx,
  type Skill,
  type SkillEnd,
  warnOnce,
} from './skill.ts';
import { travelTo } from './travel.ts';

const COINS = 'Coins';
const NO_PACK = 'Shops are not known yet, because the knowledge pack is still being built.';
/** What a ship costs. The model is told once before it is left with less. */
const FARE = 30;
/** Prices go up while a shop has less than usual. */
const DEARER = 1.5;
/** A shop that pays less than this share of its first price has had enough. */
const TOO_CHEAP = 0.5;
/** What it pays less than this share of it for is worth a word. */
const LOWER = 0.8;
/** How far a keeper strays. */
const STRAYS = 15;
/** How often to open the shop again if something closes it. */
const VISITS = 3;
/** Some open it only after a talk, or say why they do not. */
const MOST_PAGES = 20;
/** So many ticks may pass between two things that somebody says. */
const PAUSE = 3;

interface Item {
  item: string;
  /** For selling, null is all. For buying, it is one. */
  amount: number | null;
}
export interface Deal {
  buy: Item[];
  sell: Item[];
}

/** What is not known of a shop that is seen only from its window. */
const NOBODY = { keepers: [], option: '', answers: [], general: false, pays: 0, delta: 0 };

const trades = (i: ItemSlot) => i.options.some((o) => /^(buy|sell) 1$/i.test(o));
const goods = (s: Snapshot) => (s.window?.items ?? []).filter(trades);
const offered = (s: Snapshot) => (s.side?.items ?? []).filter(trades);
const isOpen = (s: Snapshot) => s.window !== null && (goods(s).length > 0 || offered(s).length > 0);

/** The shop whose window is open, as far as can be seen. It may be one that is on no map. */
export function openShop({ now, world }: Player): Shop | null {
  if (!isOpen(now!)) return null;
  const sells = goods(now!).map(({ name, count }) => {
    return { item: name, price: world?.value(name) ?? 1, count, every: 0 };
  });
  const { x, z, level } = now!.me;
  const name = now!.window?.text[0] ?? 'The shop';
  return { x, z, level, way: 0, name, sells, ...NOBODY };
}

/** The shops that can be got to, the nearest first. */
const shopsFor = ({ world, now, mayEnterWilderness }: Player): Shop[] =>
  (world?.shops(now!.me, traveller(now!)) ?? []).filter(
    (p) => mayEnterWilderness || !inWilderness(p),
  );

function findShop(shops: Shop[], text: string): Shop | undefined {
  const plain = (t: string): string[] =>
    t
      .toLowerCase()
      .replace(/['’]/g, '')
      .match(/[a-z0-9]+/g) ?? [];
  const wanted = plain(text).filter((w) => !/^(the|a|nearest)$/.test(w));
  const has = (name: string) => wanted.every((w) => plain(name).includes(w));
  if (wanted.length === 0) return undefined;
  if (/^(general|store|shop| )+$/.test(wanted.join(' '))) return shops.find((p) => p.general);
  return shops.find((p) => has(p.name)) ?? shops.find((p) => p.keepers.some(has));
}

/** Coins in the bag and, as far as is known, in the bank. */
const wealth = ({ now, bank }: Player) => count(now!, COINS) + (bank?.[COINS] ?? 0);
const priceAt = (shop: Shop, item: string) => shop.sells.find((g) => named(item)({ name: g.item }));
/** How many a shop has at most, and how soon it has more. */
const stockOf = ({ count, every }: Goods) =>
  `${count} at most${every ? `, one more every ${Math.round(every * 0.6)} s` : ''}`;

/** Whether it is an item of this name, or a note for one. */
const isKind = (item: string) => {
  const is = named(unnoted(item));
  return ({ name }: { name: string }) => is({ name: unnoted(name) });
};
/** How many of something are in the bag, notes too. */
const held = (s: Snapshot, item: string) =>
  s.inventory.filter(isKind(item)).reduce((n, i) => n + i.count, 0);

/** With no amount given, a few more than it takes for the price to fall to half. */
const untilCheap = ({ surplus }: Player, shop: Shop, item: string) =>
  Math.max(0, Math.ceil((shop.pays * TOO_CHEAP) / shop.delta) - surplus.of(shop, item)) + 5;

/** What a shop pays for so many of something, with what it still has of it. */
const bringing = ({ world, surplus }: Player, shop: Shop, item: string, n: number) =>
  proceeds(shop, world?.value(item) ?? 0, n, surplus.of(shop, item));

/** Remember what a shop has while its window is open. */
function look({ now, surplus }: Player, shop: Shop): void {
  // What is only known from the window has no usual stock to compare it with.
  if (isOpen(now!) && shop.pays > 0) surplus.look(shop, goods(now!));
}

/** That a shop pays less than usual for what it has too many of, and for how long. Or null. */
function describeSurplus(player: Player, shop: Shop, item: string): string | null {
  const more = player.surplus.of(shop, item);
  const { first } = bringing(player, shop, item, 1);
  const usual = proceeds(shop, player.world?.value(item) ?? 0, 1, 0).first;
  if (more === 0 || usual === 0 || first > usual * LOWER) return null;
  const every = everyOf(shop, item);
  return `${shop.name} has ${more} ${item} too many now, and pays ${first} for the next instead of ${usual}. It gets rid of one every ${span(every)}, so it pays the full price again in about ${span(more * every)}.`;
}

/** The name of something that there is, or that the world knows, as the model has called it. */
const nameOf = ({ now, bank, world }: Player, item: string): string =>
  [...now!.inventory, ...now!.worn, ...Object.keys(bank ?? {}).map((name) => ({ name }))]
    .map(({ name }) => unnoted(name))
    .find((name) => isKind(item)({ name })) ??
  world?.called(unnoted(item)) ??
  unnoted(item);

/** How much of what a shop has can be paid for, and what so much of it costs. */
function costIn(player: Player, shop: Shop, { item, amount }: Item): number {
  const count = amount ?? 1;
  const value = player.world?.value(nameOf(player, item)) ?? null;
  const goods = priceAt(shop, item);
  return goods ? costOf(shop, goods, value, count) : (value ?? 1) * count;
}

/** Take out of the bank what is sold, as notes, and what is needed to pay. */
async function fetch(
  ctx: Ctx,
  shop: Shop,
  { buy, sell }: Deal,
  cost: number,
): Promise<SkillEnd | null> {
  const { player } = ctx;
  const s = player.now!;
  const mayHold = (item: string) =>
    player.bank === null || Object.keys(player.bank).some((name) => isKind(item)({ name }));
  const lacking = sell.filter(({ item, amount }) => held(s, item) < (amount ?? 1) && mayHold(item));
  const short = Math.ceil(cost * DEARER) - count(s, COINS);
  const needsCoins = buy.length > 0 && short > 0 && mayHold(COINS);
  if (lacking.length === 0 && !needsCoins) return null;
  const keep = (i: ItemSlot) =>
    i.name === COINS || isFood(i) || sell.some(({ item }) => isKind(item)(i));
  const got = await useBank(
    ctx,
    (i) => !keep(i),
    (holds) => [
      ...(needsCoins && holds.includes(COINS) ? [{ item: COINS, amount: short }] : []),
      ...lacking
        .filter(({ item }) => holds.some((name) => isKind(item)({ name })))
        .map(({ item, amount }) => ({
          item: noted(unnoted(item)),
          amount: (amount ?? untilCheap(player, shop, nameOf(player, item))) - held(s, item),
        })),
    ],
  );
  return got.status === 'done' ? null : got;
}

async function open(ctx: Ctx, shop: Shop): Promise<SkillEnd | null> {
  const { player } = ctx;
  if (isOpen(player.now!)) return null;
  const keeper = () =>
    player
      .now!.npcs.filter(
        (n) =>
          shop.keepers.includes(n.name) &&
          n.options.includes(shop.option) &&
          distance(n, shop) <= STRAYS,
      )
      .sort((a, b) => (a.steps ?? 999) - (b.steps ?? 999))[0];
  if ((keeper()?.steps ?? 999) > STRAYS) {
    const there = await travelTo(ctx, shop, 3);
    if (there.status !== 'done') return there;
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    const who = keeper();
    if (!who) {
      await player.next();
      continue;
    }
    const door = who.steps === null ? doorTowards(player.now!, who) : null;
    if (door) await player.do(door.act);
    else await player.do({ do: 'interact', target: who.id, option: shop.option });
    let quiet = shop.answers.length > 0 ? 0 : PAUSE;
    for (let page = 0; page < MOST_PAGES && !isOpen(player.now!); page++) {
      const { dialogue } = player.now!;
      if (!dialogue) {
        if (quiet++ >= PAUSE) break;
        await player.next();
        continue;
      }
      const choices = dialogue.choices.map((c) => c.toLowerCase().trim());
      const answer = choices.findIndex((c) => shop.answers.some((a) => a.toLowerCase() === c));
      if (choices.length === 0) await player.do({ do: 'continue' });
      else if (answer >= 0) await player.do({ do: 'choose', option: answer + 1 });
      else return blocked(`${who.name} asks: ${dialogue.choices.join(' / ')}`);
    }
    // What it has arrives just after the window.
    if (player.now!.window) await player.next();
    if (isOpen(player.now!)) return null;
  }
  return blocked(`Nobody opens ${shop.name}.`);
}

/** The most that one click does without going over. */
const click = (left: number, most = 10) => [10, 5, 1].find((n) => n <= left && n <= most) ?? 1;

/** Go to a shop, sell, then buy. */
export async function trade(ctx: Ctx, shop: Shop, deal: Deal): Promise<SkillEnd> {
  const { player } = ctx;
  const { windows, ownDialogue } = ctx;
  const cost = deal.buy.reduce((n, it) => n + costIn(player, shop, it), 0);
  const tooPoor = () => {
    if (deal.sell.length > 0 || player.bank === null || wealth(player) >= cost) return null;
    const [first] = deal.buy;
    const goods = first && priceAt(shop, first.item);
    const value = first ? (player.world?.value(nameOf(player, first.item)) ?? null) : null;
    const most = goods ? affordable(shop, goods, value, wealth(player)) : 0;
    const some =
      deal.buy.length === 1 && most > 0 ? ` What there is does for ${most} ${goods!.item}.` : '';
    const why = (first?.amount ?? 1) > 1 ? ', because the price rises with each one' : '';
    return blocked(`This costs about ${cost} coins${why}.${some} ${purse(player, cost)}`);
  };
  const before = tooPoor() ?? (await fetch(ctx, shop, deal, cost)) ?? tooPoor();
  if (before) return before;

  ctx.ownDialogue = ctx.windows = true;
  const sold = new Map<string, number>();
  const bought = new Map<string, number>();
  let [earned, spent] = [0, 0];
  const problems = new Map<string, string>();
  /** One click in the shop. Returns how many changed hands, and for how many coins. */
  const deals = async (slot: ItemSlot, option: string, name: string) => {
    const at = { had: count(player.now!, name), coins: count(player.now!, COINS) };
    let heard = '';
    const outcome = await player.do(
      {
        do: 'interact',
        target: slot.id,
        option: slot.options.find((o) => o.toLowerCase() === option) ?? option,
      },
      (now, news) => {
        heard = words(news).at(-1) ?? heard;
        return count(now, name) !== at.had ? 'Traded.' : null;
      },
    );
    look(player, shop);
    return {
      many: Math.abs(count(player.now!, name) - at.had),
      coins: Math.abs(count(player.now!, COINS) - at.coins),
      why: heard || outcome.reason,
    };
  };

  const sellAll = async ({ item, amount }: Item) => {
    while (isOpen(player.now!)) {
      const slot = offered(player.now!).find(isKind(item));
      if (!slot) return;
      const name = unnoted(slot.name);
      const has = count(player.now!, slot.name);
      const left = Math.min((amount ?? Infinity) - (sold.get(name) ?? 0), has);
      if (left <= 0) return;
      const n = click(left, amount === null ? 5 : 10);
      const { many, coins, why } = await deals(slot, `sell ${n}`, slot.name);
      if (!isOpen(player.now!)) return;
      if (many === 0) return void problems.set(item, `${name} was not sold: ${why}`);
      sold.set(name, (sold.get(name) ?? 0) + many);
      earned += coins;
      if (coins === 0) {
        return void problems.set(
          item,
          `${shop.name} pays nothing more for ${name}, so the rest is kept.`,
        );
      }
      if (
        amount === null &&
        coins / many < (player.world?.value(name) ?? 0) * shop.pays * TOO_CHEAP
      ) {
        return void problems.set(
          item,
          `The price of ${name} has fallen to half, so the rest is kept. Name an amount to sell more.`,
        );
      }
    }
  };
  const buyAll = async ({ item, amount }: Item) => {
    while (isOpen(player.now!)) {
      const slot = goods(player.now!).find(named(item));
      if (!slot) return void problems.set(item, `${shop.name} has no ${item} now.`);
      const { name } = slot;
      const left = (amount ?? 1) - (bought.get(name) ?? 0);
      if (left <= 0) return;
      const price = priceAt(shop, item)?.price ?? player.world?.value(name) ?? 1;
      const coins = count(player.now!, COINS);
      if (coins < price) {
        const why = `${name} costs about ${price} coins, and there are ${coins} in the bag`;
        return void problems.set(item, `${why}.`);
      }
      if (isFull(player.now!) && count(player.now!, name) === 0) {
        return void problems.set(item, `The bag is full, so ${name} was not bought.`);
      }
      const n = click(Math.min(left, Math.floor(coins / price)));
      const { many, coins: paid, why } = await deals(slot, `buy ${n}`, name);
      if (!isOpen(player.now!)) return;
      if (many === 0) {
        const usual = /run out/i.test(why) ? priceAt(shop, item) : undefined;
        const stock = usual && usual.count > 0 ? ` It has ${stockOf(usual)}.` : '';
        return void problems.set(item, `${name} was not bought: ${why}${stock}`);
      }
      bought.set(name, (bought.get(name) ?? 0) + many);
      spent += paid;
    }
  };

  const list = (all: Map<string, number>) => [...all].map(([name, n]) => `${name}×${n}`).join(', ');
  try {
    for (let visit = 0; visit < VISITS; visit++) {
      ctx.progress(0.5, `Going to ${shop.name}`);
      const failed = await open(ctx, shop);
      if (failed) return failed;
      ctx.progress(0.8, `Trading at ${shop.name}`);
      look(player, shop);
      for (const it of deal.sell) if (!problems.has(it.item)) await sellAll(it);
      for (const it of deal.buy) if (!problems.has(it.item)) await buyAll(it);
      // Whoever has to run away closes the shop.
      if (!isOpen(player.now!)) continue;
      await player.do({ do: 'close' }, (s) => (s.window ? null : 'Closed.'));
      const result = [
        sold.size > 0 && `Sold ${list(sold)} for ${earned} coins.`,
        bought.size > 0 && `Bought ${list(bought)} for ${spent} coins.`,
        ...problems.values(),
        ...[...sold.keys()]
          .map((name) => describeSurplus(player, shop, name))
          .filter((text) => text !== null)
          .slice(0, MOST_SOLD),
        (sold.size > 0 || bought.size > 0) && `There are ${wealth(player)} coins now.`,
      ].filter(Boolean);
      const all = deal.buy.every(({ item }) =>
        [...bought.keys()].some((n) => named(item)({ name: n })),
      );
      const any = sold.size > 0 || bought.size > 0;
      const text = result.join(' ') || 'There was nothing to sell.';
      return any && all ? done(text) : blocked(text);
    }
    return blocked(`${shop.name} closed each time before all was done.`);
  } finally {
    ctx.ownDialogue = ownDialogue;
    ctx.windows = windows;
  }
}

/** Shops and tools to name: enough for a choice. */
const MOST_NAMED = 2;
const MOST_SOLD = 3;
const MOST_EARNERS = 2;

/** What there is that nothing has a use for, by what it would bring. */
function sellable(player: Player, store: Shop): string {
  return holdings(player)
    .spare.map((it) => ({
      ...it,
      coins: bringing(player, store, it.item, it.n).coins,
    }))
    .filter(({ coins }) => coins > 0)
    .sort((a, b) => b.coins - a.coins)
    .slice(0, MOST_SOLD)
    .map(({ item, n, coins }) => `${item}×${n} for about ${coins}`)
    .join(', ');
}

/** Of the stock for a skill, no more than this share is little enough to be sold for a small sum. */
const A_FEW = 0.2;

/** A few of something that a skill trains on, if that is all it takes for so many coins. */
function fewOf(player: Player, store: Shop, short: number): string {
  const all = holdings(player).training.flatMap(({ item, n }) => {
    const some = Math.ceil(short / Math.max(1, bringing(player, store, item, 1).last));
    const isEnough = bringing(player, store, item, some).coins >= short;
    return isEnough && some <= n * A_FEW ? [{ item, n, some, share: some / n }] : [];
  });
  const [best] = all.sort((a, b) => a.share - b.share);
  return best ? ` ${best.some} of the ${best.n} ${best.item} would do as well.` : '';
}

/** What there is to pay with, and whether that will do. */
function purse(player: Player, cost: number): string {
  const coins = wealth(player);
  if (coins >= cost) {
    return `There are ${coins} coins in the bag and the bank. That is ENOUGH, so sell nothing for it.`;
  }
  const general = shopsFor(player).find((p) => p.general);
  const list = general ? sellable(player, general) : '';
  const how = general
    ? ` ${general.name}, ${general.way} steps away, buys anything. Spare are ${list || 'none of the things that are there: a skill, a quest or a fight still has a use for each'}.${fewOf(player, general, cost - coins)}`
    : '';
  const ways = toEarn(player, cost - coins, MOST_EARNERS);
  const earned = ways.length > 0 ? ` Ways to earn them: ${ways.join(' ')}` : '';
  return `There are only ${coins} coins in the bag and the bank, ${cost - coins} too few.${how}${earned}`;
}

/** So long to get as many again is no reason to keep something, in seconds. */
const SOON_BACK = 600;

/**
 * That a skill trains on what is to be sold, with the work to get as many again. It is said once
 * for each thing, as whoever fishes for coins sells fish again and again.
 */
function costsTraining(player: Player, all: { name: string; n: number }[]): string[] {
  const { world } = player;
  if (!world) return [];
  const some = all.filter(
    ({ name, n }) =>
      n > 0 && !player.told.has(`sells ${name}`) && trainedWith(world, name).length > 0,
  );
  if (some.length === 0) return [];
  const tracer = new Tracer(player);
  return some.flatMap(({ name, n }) => {
    player.told.add(`sells ${name}`);
    const way = tracer.ways(name, n).find((w) => w.shut.length === 0);
    if (way && tracer.time(way) < SOON_BACK) return [];
    const again = way
      ? `to get ${n} again takes about ${span(tracer.time(way))} (${describeSteps(way)})`
      : 'no way is known now to get as many again';
    return [`${trainedWith(world, name).join(' and ')} can be trained on ${name}, and ${again}.`];
  });
}

/** What to say before things are sold: that there are fewer, that they are needed, what they bring. */
function doubtsAbout(player: Player, shop: Shop, sell: Item[]): string[] {
  const all = sell.map(({ item, amount }) => {
    const name = nameOf(player, item);
    const has = owned(player, name);
    return { name, has, amount, n: Math.min(amount ?? untilCheap(player, shop, name), has) };
  });
  const few = all.flatMap(({ name, has, amount }) =>
    amount !== null && has < amount && player.bank !== null
      ? [`There are only ${has} ${name} in the bag and the bank, not ${amount}.`]
      : [],
  );
  const falls = all.flatMap(({ name, n, amount }) => {
    const value = player.world?.value(name) ?? null;
    if (value === null || n === 0) return [];
    const { coins, first, last } = bringing(player, shop, name, n);
    const low = describeSurplus(player, shop, name);
    if (!low && first > 0 && (amount === null || last >= first * TOO_CHEAP)) return [];
    return [
      ...(low ? [low] : []),
      `${shop.name} pays ${first} for the first ${name} and ${last} for the last, so ${n} bring about ${coins} coins in all. They are worth ${value} each.`,
    ];
  });
  const spoilt = spoils(player, Object.fromEntries(all.map(({ name, n }) => [name, n])));
  return [...few, ...(spoilt ? [spoilt] : []), ...falls, ...costsTraining(player, all)];
}

/**
 * Where a tool or bait can be bought, for how much, and whether there are coins for it. What to buy, and
 * what to sell for it, is for the model to decide.
 */
export function whereToBuy(player: Player, need: string, level: number): string {
  if (!player.world) return NO_PACK;
  const offers = shopsFor(player).flatMap((p) => {
    const fit = p.sells
      .filter((g) => g.count > 0 && serves(g.item, need) && bestTool([g.item], level))
      .sort((a, b) => a.price - b.price);
    const list = fit.map((g) => `${g.item} for ${g.price} coins`).join(', ');
    return list ? [{ price: fit[0]!.price, text: `${p.name} (${list}, ${p.way} steps away)` }] : [];
  });
  if (offers.length === 0) return 'No shop that can be got to sells one.';
  const named = offers.slice(0, MOST_NAMED);
  const cheapest = Math.min(...named.map((o) => o.price));
  return `One can be bought with shop, nearest first: ${named.map((o) => o.text).join('; ')}. ${purse(player, cheapest)}`;
}

export const shop: Skill<Deal & { shop: string }> = {
  windows: true,
  check: (_, { buy, sell }, world) =>
    !world
      ? NO_PACK
      : buy.length + sell.length === 0
        ? 'Say what to buy or sell.'
        : sell.some(({ item }) => isKind(item)({ name: COINS }))
          ? 'Coins cannot be sold.'
          : null,
  async run(ctx, { shop: text, buy: asked, sell }) {
    const { player } = ctx;
    let buy = asked;
    // Without a look into the bank nobody knows whether there are coins enough.
    if (buy.length > 0 && player.bank === null) {
      const seen = await useBank(ctx, () => false);
      if (seen.status !== 'done') return seen;
      ctx.windows = true;
    }
    const shops = shopsFor(player);
    const found = findShop(shops, text);
    // As the shop itself calls it, or else the nearest one that has it.
    buy = buy.map(({ item, amount }) => {
      const all = [...(found ? [found] : []), ...shops].map((p) => p.sells.map((g) => g.item));
      const names = all.map((sold) => nameIn(sold, unnoted(item)));
      const name = names.find((n) => n !== null);
      return { item: name ?? item, amount };
    });
    const sellers = (item: string) => shops.filter((p) => priceAt(p, item)?.count);
    /** Where to get what is wanted, and whether there are coins for it. */
    const where = () => {
      const places = buy.map(({ item, amount }) => {
        const list = sellers(item)
          .slice(0, 3)
          .map((p) => {
            const g = priceAt(p, item)!;
            const few = (amount ?? 1) > g.count ? `, ${stockOf(g)}` : '';
            return `${p.name} (${g.price} coins, ${p.way} steps away${few})`;
          });
        return `${item} is sold at: ${list.join(', ') || 'no shop that can be got to'}.`;
      });
      const costs = buy.map((it) =>
        Math.min(...sellers(it.item).map((p) => costIn(player, p, it))),
      );
      const cost = costs.reduce((a, b) => a + b, 0);
      const ways = buy.map(({ item, amount }) => waysTo(player, item, amount ?? 1));
      const coins = buy.length > 0 && Number.isFinite(cost) && purse(player, cost);
      return [...places, coins, ...ways].filter(Boolean).join(' ');
    };
    if (!found) return blocked(`No way to a shop "${text}" is known. ${where()}`.trim());
    // A general store may have what others have sold to it, but that is only luck.
    const absent = buy.filter(
      ({ item }) => !priceAt(found, item) && !(found.general && sellers(item).length === 0),
    );
    if (absent.length > 0) {
      const names = absent.map((i) => i.item).join(', ');
      return blocked(`${found.name} does not sell ${names}, so nothing was done. ${where()}`);
    }
    const unwanted = sell.filter(({ item }) => !priceAt(found, unnoted(item)) && !found.general);
    if (unwanted.length > 0) {
      const general = shops.find((p) => p.general);
      return blocked(
        `${found.name} does not buy ${unwanted.map((i) => i.item).join(', ')}. ${general ? `${general.name} buys anything.` : ''}`.trim(),
      );
    }
    const cost = buy.reduce((n, it) => n + costIn(player, found, it), 0);
    const left = wealth(player) - cost;
    const enough = buy.length > 0 && left >= 0;
    const tools = buy.every(({ item }) => isTool(item));
    const scant = sell.length === 0 && !tools && left >= 0 && left < FARE;
    const has = buy.flatMap(({ item, amount }) => {
      const name = nameOf(player, item);
      const n = owned(player, name);
      const needed = player.needs[name] ?? 0;
      if (needed > 0 && n >= needed) {
        return [`${item}×${n}, and the rest of OBJECTIVE takes only about ${needed}`];
      }
      return n >= (amount ?? 1) ? [`${item}×${n}`] : [];
    });
    const { world, now, bank } = player;
    const nowhere = buy.filter(({ item }) => sellers(item).length === 0).map(({ item }) => item);
    const isFed = buy.some(({ item }) =>
      Object.keys(world!.foods).some((f) => named(item)({ name: f })),
    );
    const says = [
      nowhere.length > 0 &&
        `No shop that can be got to sells ${nowhere.join(' or ')}. ${found.name} only has what others happened to sell to it.`,
      isFed &&
        (foodIn(world, bank).length > 0 ||
          /make can cook/.test(describeFood(world!, now!, bank))) &&
        `There is food already or something to cook. ${describeFood(world!, now!, bank)}.`,
      has.length > 0 && `There is ${has.join(', ')} already, in the bag or the bank.`,
      ...buy.map(({ item }) => describeSpared(player, nameOf(player, item))),
      scant && `This would leave ${left} coins, and a ship costs ${FARE}.`,
      // Things are sold to pay for something only if that is needed.
      ...(enough ? [] : doubtsAbout(player, found, sell)),
    ].filter(Boolean);
    // After each sale to a shop that has too many, it is a new question whether to sell more.
    const full = sell.flatMap(({ item }) => {
      const name = nameOf(player, item);
      const isLow = describeSurplus(player, found, name) !== null;
      return isLow ? [player.surplus.seenAt(found, name)] : [];
    });
    const about = `trade ${JSON.stringify([buy, enough ? [] : sell, ...full])}`;
    const doubt = warnOnce(player, about, says.join(' ') || null);
    if (doubt) return doubt;
    const end = await trade(ctx, found, { buy, sell: enough ? [] : sell });
    return enough && sell.length > 0
      ? {
          ...end,
          reason: `${end.reason} Nothing was sold, because there were coins enough. To sell all the same, call shop with sell only.`,
        }
      : end;
  },
};
