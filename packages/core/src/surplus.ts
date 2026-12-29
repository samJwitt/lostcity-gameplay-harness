import type { Shop } from '@harness/protocol';

const TICK_MS = 600;
/** In so many ticks a shop gets rid of one thing that it does not have as a rule. */
const UNLISTED = 100;

/** How many more than usual a shop had of something, and when. */
interface Seen {
  more: number;
  at: number;
}

type Store = Pick<Shop, 'name' | 'sells'>;

/** The seconds in which a shop gets rid of one that it has too many of. */
export const everyOf = ({ sells }: Pick<Shop, 'sells'>, item: string): number =>
  ((sells.find((g) => g.item === item)?.every || UNLISTED) * TICK_MS) / 1000;

/**
 * What shops still have of what was sold to them (PLAN.md, section 7.5). They pay less for it until
 * it is gone, which takes a general store a minute for each and a fishmonger half an hour. It is
 * read from the shop's own window, and what has gone since then is reckoned.
 */
export class Surplus {
  readonly #seen: Map<string, Record<string, Seen>>;
  readonly #now: () => number;

  constructor(saved: string | null = null, now: () => number = () => Date.now()) {
    this.#seen = new Map(JSON.parse(saved ?? '[]') as [string, Record<string, Seen>][]);
    this.#now = now;
  }

  /** The window of a shop is open, with so many of each. It replaces what was known of it. */
  look(shop: Store, has: { name: string; count: number }[]): void {
    const at = this.#now();
    const all = has.flatMap(({ name, count }) => {
      const more = count - (shop.sells.find((g) => g.item === name)?.count ?? 0);
      return more > 0 ? [[name, { more, at }] as const] : [];
    });
    if (all.length > 0) this.#seen.set(shop.name, Object.fromEntries(all));
    else this.#seen.delete(shop.name);
  }

  /** How many more than usual it should have of something by now, or in so many seconds. */
  of(shop: Store, item: string, later = 0): number {
    const seen = this.#seen.get(shop.name)?.[item];
    if (!seen) return 0;
    const seconds = Math.max(0, this.#now() - seen.at) / 1000 + later;
    return Math.max(0, seen.more - Math.floor(seconds / everyOf(shop, item)));
  }

  /** When that was seen, to tell one sale from the next. */
  seenAt(shop: Store, item: string): number | null {
    return this.#seen.get(shop.name)?.[item]?.at ?? null;
  }

  /** To be kept over a restart. */
  save(): string {
    return JSON.stringify([...this.#seen]);
  }
}
