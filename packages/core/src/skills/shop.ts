import { inWilderness, type ItemSlot, type Shop, type Snapshot } from '@harness/protocol';
import { distance, isFood, isGathered, isTool, named } from '../facts.ts';
import type { Player } from '../player.ts';
import { doorTowards } from '../tutorial.ts';
import { traveller } from '../whereabouts.ts';
import { useBank } from './bank.ts';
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
} from './skill.ts';
import { travelTo } from './travel.ts';

const COINS = 'Coins';
const NO_PACK = 'Shops are not known yet, because the knowledge pack is still being built.';
/** Kept for tolls and ships, unless it is a tool that is bought. */
const RESERVE = 30;
/** Prices go up while a shop has less than usual. */
const DEARER = 1.5;
/** Things to sell at once to pay for a tool. The price falls with each. */
const MOST_SOLD = 20;
/** A shop that pays less than this share of its first price has had enough. */
const TOO_CHEAP = 0.5;
/** How far a keeper strays. */
const STRAYS = 15;
/** How often to open the shop again if something closes it. */
const VISITS = 3;

interface Item {
  item: string;
  /** For selling, null is all. For buying, it is one. */
  amount: number | null;
}
export interface Deal {
  buy: Item[];
  sell: Item[];
}

const trades = (i: ItemSlot) => i.options.some((o) => /^(buy|sell) 1$/i.test(o));
const goods = (s: Snapshot) => (s.window?.items ?? []).filter(trades);
const offered = (s: Snapshot) => (s.side?.items ?? []).filter(trades);
const isOpen = (s: Snapshot) => s.window !== null && (goods(s).length > 0 || offered(s).length > 0);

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

/** Take out of the bank what is sold and what is needed to pay. */
async function fetch(ctx: Ctx, { buy, sell }: Deal, cost: number): Promise<SkillEnd | null> {
  const { player } = ctx;
  const s = player.now!;
  const mayHold = (item: string) =>
    player.bank === null || Object.keys(player.bank).some((name) => named(item)({ name }));
  const held = (item: string) => s.inventory.filter(named(item)).reduce((n, i) => n + i.count, 0);
  const lacking = sell.filter(({ item, amount }) => held(item) < (amount ?? 1) && mayHold(item));
  const short = Math.ceil(cost * DEARER) - count(s, COINS);
  const needsCoins = buy.length > 0 && short > 0 && mayHold(COINS);
  if (lacking.length === 0 && !needsCoins) return null;
  const keep = (i: ItemSlot) =>
    i.name === COINS || isFood(i) || sell.some(({ item }) => named(item)(i));
  const got = await useBank(
    ctx,
    (i) => !keep(i),
    (holds) => [
      ...(needsCoins && holds.includes(COINS) ? [{ item: COINS, amount: short }] : []),
      ...lacking
        .filter(({ item }) => holds.some((name) => named(item)({ name })))
        .map(({ item, amount }) => ({ item, amount: amount && amount - held(item) })),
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
          n.options.includes('Trade') &&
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
    else await player.do({ do: 'interact', target: who.id, option: 'Trade' });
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
  const before = tooPoor() ?? (await fetch(ctx, deal, cost)) ?? tooPoor();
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
      const slot = offered(player.now!).find(named(item));
      const name = slot?.name ?? item;
      const left = Math.min((amount ?? Infinity) - (sold.get(name) ?? 0), count(player.now!, name));
      if (!slot || left <= 0) return;
      const n = click(left, amount === null ? 5 : 10);
      const { many, coins, why } = await deals(slot, `sell ${n}`, name);
      if (!isOpen(player.now!)) return;
      if (many === 0) return void problems.set(item, `${name} was not sold: ${why}`);
      sold.set(name, (sold.get(name) ?? 0) + many);
      earned += coins;
      if (
        amount === null &&
        coins / many < (player.world?.value(name) ?? 0) * shop.pays * TOO_CHEAP
      ) {
        return void problems.set(item, `The price of ${name} has fallen too low to sell more.`);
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
      const spare = wealth(player) - (isTool(name) ? 0 : RESERVE);
      if (spare < price) {
        const why = `${name} costs about ${price} coins, and ${RESERVE} coins are kept for tolls and ships`;
        return void problems.set(item, `${why}. There are ${wealth(player)}.`);
      }
      if (isFull(player.now!) && count(player.now!, name) === 0) {
        return void problems.set(item, `The bag is full, so ${name} was not bought.`);
      }
      const n = click(Math.min(left, Math.floor(spare / price)));
      const { many, coins, why } = await deals(slot, `buy ${n}`, name);
      if (!isOpen(player.now!)) return;
      if (many === 0) return void problems.set(item, `${name} was not bought: ${why}`);
      bought.set(name, (bought.get(name) ?? 0) + many);
      spent += coins;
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

/**
 * Buy a plain tool at the nearest shop that has one. If there are too few coins, some of what
 * was gathered is sold first.
 */
export async function buyTool(ctx: Ctx, tool: RegExp, level: number): Promise<SkillEnd> {
  const { player } = ctx;
  if (!player.world) return blocked(NO_PACK);
  const shops = shopsFor(player);
  const fits = (shop: Shop) =>
    shop.sells
      .filter((g) => g.count > 0 && tool.test(g.item) && bestTool([g.item], level) !== null)
      .sort((a, b) => a.price - b.price);
  const shop = shops.find((p) => fits(p).length > 0);
  if (!shop) return blocked('No shop that can be got to sells one.');
  const { item, price } = fits(shop)[0]!;
  const short = Math.ceil(price * DEARER) - wealth(player);
  if (short > 0) {
    const market = shops.find((p) => p.general);
    const bag = player.now!.inventory.filter(isGathered).map((i) => i.name);
    const banked = Object.keys(player.bank ?? {}).filter((name) => isGathered({ name }));
    const [best] = [...new Set([...bag, ...banked])]
      .map((name) => {
        const many = Math.min(MOST_SOLD, count(player.now!, name) + (player.bank?.[name] ?? 0));
        const each = Math.floor((player.world?.value(name) ?? 0) * (market?.pays ?? 0));
        return { name, many, each };
      })
      .filter(({ each }) => each > 0)
      .sort((a, b) => b.many * b.each - a.many * a.each);
    if (!market || !best) {
      return blocked(`${item} costs ${price} coins at ${shop.name}, and there is nothing to sell.`);
    }
    // Each one brings less than the one before.
    const amount = Math.min(best.many, Math.ceil(short / (best.each * TOO_CHEAP)));
    const sold = await trade(ctx, market, { buy: [], sell: [{ item: best.name, amount }] });
    if (sold.status !== 'done') return sold;
  }
  return trade(ctx, shop, { buy: [{ item, amount: 1 }], sell: [] });
}

export const shop: Skill<Deal & { shop: string }> = {
  windows: true,
  check: (_, { buy, sell }, world) =>
    !world
      ? NO_PACK
      : buy.length + sell.length === 0
        ? 'Say what to buy or sell.'
        : sell.some(({ item }) => named(item)({ name: COINS }))
          ? 'Coins cannot be sold.'
          : null,
  async run(ctx, { shop: text, buy, sell }) {
    const shops = shopsFor(ctx.player);
    const found = findShop(shops, text);
    const sellers = (item: string) =>
      shops
        .flatMap((p) =>
          priceAt(p, item)?.count ? [`${p.name} (${priceAt(p, item)!.price} coins)`] : [],
        )
        .slice(0, 3)
        .join(', ') || 'no shop that can be got to';
    const where = buy.map(({ item }) => `${item} is sold at: ${sellers(item)}.`).join(' ');
    if (!found) return blocked(`No way to a shop "${text}" is known. ${where}`.trim());
    const absent = buy.filter(({ item }) => !priceAt(found, item) && !found.general);
    if (absent.length > 0) return blocked(`${found.name} does not sell that. ${where}`);
    const unwanted = sell.filter(({ item }) => !priceAt(found, item) && !found.general);
    if (unwanted.length > 0) {
      const general = shops.find((p) => p.general);
      return blocked(
        `${found.name} does not buy ${unwanted.map((i) => i.item).join(', ')}. ${general ? `${general.name} buys anything.` : ''}`.trim(),
      );
    }
    return trade(ctx, found, { buy, sell });
  },
};
