import { shopPrice, type Goods, type Shop } from '@harness/protocol';

/**
 * What many of one thing cost or bring. A shop asks more with every one that it has less, and pays
 * less with every one that it has more, so the price of the first says little about hundreds.
 */

/** So many prices are looked at to sum up thousands. */
const MOST_LOOKED = 500;

function sum(count: number, price: (i: number) => number): number {
  const step = Math.max(1, Math.floor(count / MOST_LOOKED));
  let coins = 0;
  for (let i = 0; i < count; i += step) coins += price(i) * Math.min(step, count - i);
  return coins;
}

/** What the next one costs after so many. `value` is what the game says that it is worth. */
const asked = ({ delta }: Pick<Shop, 'delta'>, { price, count }: Goods, value: number | null) =>
  value
    ? (i: number) => Math.max(1, shopPrice(value, price / value, delta, -Math.min(i, count)))
    : () => price;

/** Coins for so many of something, of which the shop has as many as usual. */
export const costOf = (
  shop: Pick<Shop, 'delta'>,
  goods: Goods,
  value: number | null,
  count: number,
): number => sum(Math.ceil(count), asked(shop, goods, value));

/** How many can be had for so many coins, before the shop has none left. */
export function affordable(
  shop: Pick<Shop, 'delta'>,
  goods: Goods,
  value: number | null,
  coins: number,
): number {
  const price = asked(shop, goods, value);
  let [n, left] = [0, coins];
  while (n < goods.count && left >= price(n)) left -= price(n++);
  return n;
}

export interface Proceeds {
  coins: number;
  first: number;
  /** What the last one brings. */
  last: number;
}

/** What a shop pays for so many of something, of which it has so many `more` than usual. */
export function proceeds(
  { pays, delta }: Pick<Shop, 'pays' | 'delta'>,
  value: number,
  count: number,
  more: number,
): Proceeds {
  const price = (i: number) => shopPrice(value, pays, delta, more + i);
  return { coins: sum(count, price), first: price(0), last: price(Math.max(0, count - 1)) };
}
