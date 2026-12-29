import { mayWear } from './skills/gear.ts';
import type { Player } from './player.ts';
import { runesToBring } from './spells.ts';
import { describeSteps, describeWay, span, type Tracer, type Way } from './ways.ts';

/** What a method uses up, with the best way to get what is missing of it. */

const HIGHEST = 99;
/** What brings fewer coins than this is not worth a nature rune. */
const LEAST_PAY = 50;
const MOST_TO_ALCH = 3;
export const whole = (n: number) => String(Math.round(n));

/** What is short of an item, and the best way to get that. */
export interface Supply {
  text: string;
  seconds: number;
  coins: number;
  shut: string[];
}

export const UNKNOWN = ', which no way is known to get';

export function supply(tracer: Tracer, item: string, count: number): Supply {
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
export function runesFor(tracer: Tracer, runes: Record<string, number>, casts: number): Supply[] {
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
export function toAlch(tracer: Tracer, player: Player, count: number, pays: number): Supply {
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
