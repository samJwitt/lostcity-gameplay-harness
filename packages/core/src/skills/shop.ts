import {
  type Goods,
  inWilderness,
  noted,
  unnoted,
  type ItemSlot,
  type Shop,
  type Snapshot,
} from '@harness/protocol';
import { distance, findResource, isFood, isTool, named, serves } from '../facts.ts';
import { sources } from '../methods.ts';
import type { Player } from '../player.ts';
import { bagOf, lackingTools, levelFor, originOf, together, type Holdings } from '../recipes.ts';
import { doorTowards } from '../tutorial.ts';
import { traveller } from '../whereabouts.ts';
import { useBank } from './bank.ts';
import { describeFood, foodIn } from '../food.ts';
import { bestTool } from './gear.ts';
import {
  blocked,
  count,
  done,
  isFull,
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
const untilCheap = ({ pays, delta }: Shop) => Math.ceil((pays * TOO_CHEAP) / delta) + 5;

/** How many of something are carried, worn or in the bank. */
const owned = ({ now, bank }: Player, item: string) =>
  [
    ...now!.inventory,
    ...now!.worn,
    ...Object.entries(bank ?? {}).map(([name, n]) => ({ name, count: n })),
  ]
    .filter(isKind(item))
    .reduce((n, i) => n + i.count, 0);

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
          amount: (amount ?? untilCheap(shop)) - held(s, item),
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
  const cost = deal.buy.reduce(
    (n, { item, amount }) => n + (priceAt(shop, item)?.price ?? 1) * (amount ?? 1),
    0,
  );
  const tooPoor = () =>
    deal.sell.length === 0 && player.bank !== null && wealth(player) < cost
      ? blocked(
          `This costs about ${cost} coins, and there are only ${wealth(player)}. Sell something first: a general store buys anything.`,
        )
      : null;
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
      for (const it of deal.sell) if (!problems.has(it.item)) await sellAll(it);
      for (const it of deal.buy) if (!problems.has(it.item)) await buyAll(it);
      // Whoever has to run away closes the shop.
      if (!isOpen(player.now!)) continue;
      await player.do({ do: 'close' }, (s) => (s.window ? null : 'Closed.'));
      const result = [
        sold.size > 0 && `Sold ${list(sold)} for ${earned} coins.`,
        bought.size > 0 && `Bought ${list(bought)} for ${spent} coins.`,
        ...problems.values(),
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

/** What there is to pay with, and whether that will do. */
function purse(player: Player, cost: number): string {
  const coins = wealth(player);
  if (coins >= cost) {
    return `There are ${coins} coins in the bag and the bank. That is ENOUGH, so sell nothing for it.`;
  }
  const general = shopsFor(player).find((p) => p.general);
  const how = general
    ? ` ${general.name} buys anything: sell there with one call of shop, no more than it takes, and buy with the next.`
    : '';
  return `There are only ${coins} coins in the bag and the bank, ${cost - coins} too few. Sell something first.${how}`;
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

/** What there is of the things that one of an item is made of, and what is still to be got. */
interface Parts {
  has: string[];
  lacks: string[];
}
/** A pie takes a shell, which takes dough, which takes water, which takes a bucket. */
const MOST_DEEP = 5;

/** What it takes to make an item now, down to what nobody makes, or null if that cannot be done. */
function partsOf(player: Player, item: string, all: Holdings, above: string[] = []) {
  const { world, now } = player;
  const within = [...above, item];
  const ways = world!.recipes
    .filter((r) => r.product === item && !r.how.own && levelFor(now!, r) >= r.level)
    .filter((r) => !r.materials.some((m) => within.includes(m.item)))
    .map((recipe) => {
      const parts: Parts = { has: [], lacks: lackingTools(recipe, all) };
      for (const { item: name } of recipe.materials) {
        if (name === COINS) continue;
        if ((all[name] ?? 0) > 0) {
          parts.has.push(name);
          continue;
        }
        const isRoot = above.length >= MOST_DEEP || findResource(name)?.item === name;
        const made: Parts | null = isRoot ? null : partsOf(player, name, all, within);
        parts.has.push(...(made?.has ?? []));
        parts.lacks.push(...(made?.lacks ?? [name]));
      }
      return { recipe, ...parts };
    });
  return ways.sort((a, b) => a.lacks.length - b.lacks.length)[0] ?? null;
}

/** That something can be made as well, and where to get what that takes. */
function waysToMake(player: Player, item: string): string | null {
  const parts = partsOf(player, item, together(bagOf(player.now!), player.bank));
  if (!parts) return null;
  const { recipe, has, lacks } = parts;
  const from = sources(player.world!, player.now!);
  const what = [
    ...[...new Set(lacks)].map((name) => `${name} (${from(name).text})`),
    ...[...new Set(has)].map((name) => `${name} (in the bag or the bank)`),
  ];
  const how = [
    recipe.skill && `${recipe.skill} level ${recipe.level}`,
    recipe.stations && `at a ${recipe.stations.join(' or ')}`,
  ].filter(Boolean);
  return `It can be made with make${how.length > 0 ? ` (${how.join(', ')})` : ''}, which takes ${what.join(' and ')}`;
}

/** The nearest shops that sell an item, and what it takes to make it, or null if neither is known. */
export function waysToGet(player: Player, item: string): string | null {
  if (!player.world) return null;
  const sold = shopsFor(player).flatMap((p) => {
    const g = priceAt(p, item);
    return g?.count ? [`${p.name} (${g.price} coins, ${p.way} steps away)`] : [];
  });
  const ways = [
    sold.length > 0 && `Sold at ${sold.slice(0, MOST_NAMED).join(', ')}`,
    waysToMake(player, item),
  ].filter(Boolean);
  return ways.length > 0 ? ways.join('. ') : null;
}

/** Where a material comes from: another call, with what that still takes, or else a shop. */
export function whereFrom(player: Player, item: string, level: number): string {
  const origin = originOf(player.world!, item);
  if (!origin) return whereToBuy(player, item, level);
  const lacks = partsOf(player, item, together(bagOf(player.now!), player.bank))?.lacks ?? [];
  if (lacks.length === 0) return origin;
  const from = sources(player.world!, player.now!);
  const still = [...new Set(lacks)].map((name) => `${name} (${from(name).text})`);
  return `${origin}. Still to get for that: ${still.join(' and ')}`;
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
  async run(ctx, { shop: text, buy, sell }) {
    const { player } = ctx;
    // Without a look into the bank nobody knows whether there are coins enough.
    if (buy.length > 0 && player.bank === null) {
      const seen = await useBank(ctx, () => false);
      if (seen.status !== 'done') return seen;
      ctx.windows = true;
    }
    const shops = shopsFor(player);
    const found = findShop(shops, text);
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
        const made = waysToMake(player, item);
        return `${item} is sold at: ${list.join(', ') || 'no shop that can be got to'}.${made ? ` ${made}.` : ''}`;
      });
      const costs = buy.map(({ item, amount }) => {
        const prices = sellers(item).map((p) => priceAt(p, item)!.price);
        return Math.min(...prices) * (amount ?? 1);
      });
      const cost = costs.reduce((a, b) => a + b, 0);
      return [...places, buy.length > 0 && Number.isFinite(cost) && purse(player, cost)]
        .filter(Boolean)
        .join(' ');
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
    const cost = buy.reduce(
      (n, { item, amount }) =>
        n + (priceAt(found, item)?.price ?? player.world?.value(item) ?? 1) * (amount ?? 1),
      0,
    );
    const left = wealth(player) - cost;
    const tools = buy.every(({ item }) => isTool(item));
    const scant = sell.length === 0 && !tools && left >= 0 && left < FARE;
    const has = buy.flatMap(({ item, amount }) => {
      const n = owned(player, item);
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
      scant && `This would leave ${left} coins, and a ship costs ${FARE}.`,
    ].filter(Boolean);
    const doubt = warnOnce(player, `buy ${JSON.stringify(buy)}`, says.join(' ') || null);
    if (doubt) return doubt;
    // Things are sold to pay for something only if that is needed.
    const enough = buy.length > 0 && left >= 0;
    const end = await trade(ctx, found, { buy, sell: enough ? [] : sell });
    return enough && sell.length > 0
      ? {
          ...end,
          reason: `${end.reason} Nothing was sold, because there were coins enough. To sell all the same, call shop with sell only.`,
        }
      : end;
  },
};
