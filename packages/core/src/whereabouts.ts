import { aboveGround } from '@harness/protocol';
import type { FoundPlace, Snapshot, Spot, Tile, Traveller, World } from '@harness/protocol';
import { distance, findPlace, nearestPlace, places } from './facts.ts';
import { carried } from './player.ts';

/** What the character can pay for, open and survive. */
export const traveller = (s: Snapshot): Traveller => ({
  combat: s.me.combatLevel,
  levels: Object.fromEntries(Object.entries(s.stats).map(([name, stat]) => [name, stat.now])),
  items: carried(s),
  ...(s.quests && { quests: s.quests.done }),
  // A quest that shows as begun is at least at its first stage.
  ...(s.quests && {
    stages: { ...Object.fromEntries(s.quests.started.map((q) => [q, 1])), ...s.quests.at },
  }),
});

/**
 * The same, but without the doors that open for a quest that is under way. Whoever goes by those
 * has to use them, so what lies behind them is not open yet.
 */
export const byOpenWays = (s: Snapshot): Traveller => ({ ...traveller(s), onlyOpen: true });

const isCoordinates = (text: string) => /^[(\s]*\d/.test(text);
const isHandWritten = (text: string) =>
  places.some((p) => p.name.toLowerCase() === text.trim().toLowerCase());

/** A place, shop, character or thing by name, or `x,z,level`. */
export function locate(world: World | null, s: Snapshot, text: string): FoundPlace | null {
  if (!world || isCoordinates(text) || isHandWritten(text)) return findPlace(text, s.me);
  if (/^(the )?(nearest |closest )?bank$/i.test(text.trim())) return bankNear(world, s);
  return world.find(text, s.me, traveller(s)) ?? findPlace(text, s.me);
}

/**
 * The bank that is reached soonest from a place, or from here, or is on the way `to` another. If
 * there is one, it is not behind a door that has not opened just now.
 */
export function bankNear(
  world: World | null,
  s: Snapshot,
  at: Spot = s.me,
  to?: Spot,
  shut?: ReadonlySet<string>,
): FoundPlace {
  const by = (doors?: ReadonlySet<string>) => world?.nearestBank(at, traveller(s), to, doors);
  const known = (shut?.size ? by(shut) : null) ?? by();
  return known ?? { ...nearestPlace(at, (p) => p.bank === true)!, level: 0 };
}

/** The nearest place with a name, as the crow flies. For a cave, what is above it. */
export function placeAt(world: World | null, spot: Spot): (Tile & { name: string }) | null {
  const at = aboveGround(spot);
  const [ours, theirs] = [nearestPlace(at), world?.near(at)];
  if (!ours || !theirs) return ours ?? theirs ?? null;
  // The hand-written places are smaller, so they say more.
  return distance(ours, at) <= Math.max(15, distance(theirs, at)) ? ours : theirs;
}
