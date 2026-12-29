import {
  inWilderness,
  type Snapshot,
  type Spot,
  type Station,
  type World,
} from '@harness/protocol';
import { distance, named } from './facts.ts';
import { isStrong } from './threats.ts';
import { traveller } from './whereabouts.ts';

/** What the pack calls the altars that give prayer points back. */
export const ALTAR = 'altar';
/** With less than this share of the prayer points, an altar is worth going to before a fight. */
const ENOUGH_POINTS = 0.7;
/** The ways by so many altars are looked at, the likeliest first. */
const MOST_ALTARS = 3;
/** So many ticks a point lasts for a prayer with a drain of 1. */
const POINT_TICKS = 60;
/** What each bonus of the things worn adds to that. */
const BONUS_TICKS = 2;
const TICK_MINUTES = 0.6 / 60;

const isWard = (prayer: string) => prayer.startsWith('Protect from ');

const pointsOf = (s: Snapshot) => s.stats['prayer'] ?? { level: 1, now: 1 };

/** Whether so few prayer points are left that an altar is worth going to before a fight. */
export function isLow(s: Snapshot): boolean {
  const { level, now } = pointsOf(s);
  return now < level * ENOUGH_POINTS;
}

/** The altars that can be reached without danger, the nearest first. */
function altars(world: World, s: Snapshot, mayEnterWilderness: boolean): Station[] {
  return world
    .stations(s.me, traveller(s))
    .filter((it) => it.kind === ALTAR && (mayEnterWilderness || !inWilderness(it)))
    .filter((it) => !it.attackers.some((a) => isStrong(s, a)))
    .sort((a, b) => a.way - b.way);
}

/** The altar that takes the fewest steps more on the way to a place, and no more than `most`. */
export function altarOnWay(
  world: World,
  s: Snapshot,
  to: Spot,
  most: number,
  mayEnterWilderness = false,
): Station | null {
  const who = traveller(s);
  const direct = distance(s.me, to) === 0 ? 0 : world.route(s.me, to, who)?.cost;
  // Nobody goes far away from a place without knowing the way back to it.
  if (direct === undefined) return null;
  const [best] = altars(world, s, mayEnterWilderness)
    .map((it) => ({ it, more: it.way + distance(it, to) - distance(s.me, to) }))
    .filter(({ more }) => more <= most)
    .sort((a, b) => a.more - b.more)
    .slice(0, MOST_ALTARS)
    .flatMap(({ it }) => {
      const there = world.route(s.me, it, who);
      const back = there && world.route(there.steps.at(-1) ?? s.me, to, who);
      return back ? [{ it, more: there.cost + back.cost - direct }] : [];
    })
    .filter(({ more }) => more <= most)
    .sort((a, b) => a.more - b.more);
  return best?.it ?? null;
}

/** Where the prayer points come back, in words. */
export function describeAltar(world: World, s: Snapshot): string {
  const [it] = altars(world, s, false);
  if (!it) return 'no altar can be reached safely from here';
  return `the nearest altar is at ${it.x},${it.z},${it.level}, ${Math.round(it.way)} steps away`;
}

/** The prayers that somebody asks for, by what they are for, or why these cannot be used. */
export function prayersAsked(
  world: World | null,
  s: Snapshot,
  asked: string[],
): { wards: string[]; boosts: string[] } | string {
  const all = world?.prayers ?? {};
  const level = pointsOf(s).level;
  const names: string[] = [];
  for (const text of asked) {
    const name = Object.keys(all).find((n) => named(text)({ name: n }));
    if (!name) {
      const known = Object.entries(all).map(([n, p]) => `${n} (level ${p.level})`);
      return `There is no prayer "${text}". There are: ${known.join(', ')}.`;
    }
    if (level < all[name]!.level) {
      return `${name} needs level ${all[name]!.level} prayer; it is ${level}.`;
    }
    if (!names.includes(name)) names.push(name);
  }
  // Of those that protect, the next one is tried if the first does not help.
  const boosts = names.filter((name) => !isWard(name));
  for (const name of boosts) {
    const other = boosts.find((b) => all[name]!.excludes.includes(b));
    if (other) return `${name} and ${other} cannot be on together. Name one of them.`;
  }
  return { wards: names.filter(isWard), boosts };
}

/** "+5% defence" for "Increases your defence by 5%". */
const inShort = (does: string) =>
  does
    .replace(/^Increases your (\w+) by (\d+)%$/, '+$2% $1')
    .replace(/^[A-Z]/, (c) => c.toLowerCase());

/** The prayers that the level allows, what they do, and how long the points last for each. */
export function describePrayers(world: World, s: Snapshot): string | null {
  const { level } = pointsOf(s);
  const bonus = s.worn.reduce(
    (sum, i) => sum + (world.wearables[i.name]?.bonuses['prayerbonus'] ?? 0),
    0,
  );
  const all = Object.entries(world.prayers);
  const known = all.filter(([, p]) => p.level <= level && p.drain > 0);
  if (known.length === 0) return null;
  const lasts = (drain: number) =>
    Number(((level * (POINT_TICKS + BONUS_TICKS * bonus) * TICK_MINUTES) / drain).toFixed(1));
  const next = all.find(([, p]) => p.level > level);
  return [
    `PRAYERS for these fights, with how many minutes all ${level} points last for each alone: `,
    known.map(([name, p]) => `${name} (${inShort(p.does)}, ${lasts(p.drain)})`).join(', '),
    next ? `. LATER ${next[0]} from prayer ${next[1].level}` : '',
  ].join('');
}
