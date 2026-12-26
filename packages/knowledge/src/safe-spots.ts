import { canStep, chase, gap, nearestOf, touches, type Body, type Tile } from './chase.ts';
import { STEPS, type Collision } from './collision.ts';
import { maxRange, sizeOf, wander, type Creature } from './creatures.ts';

/** What stops walking and looking around a place. */
export interface Ground {
  walls: Collision;
  screens: Collision;
}

export interface SafeSpot extends Tile {
  /** From which share of the tiles around its home a creature gets stuck in sight and in range. */
  hits: number;
  /** The same for all tiles that it may have been lured to. */
  far: number;
  /** From which share of those it comes to whoever stands there. */
  reached: number;
  /** Whether it ever does from around its home. */
  isOpen: boolean;
}

/** After so many steps, it only goes to and fro. */
const LONGEST = 60;
/** How far around a place the way to it may lead. */
const DETOUR = 20;
/** Where a creature may be, and where it is after somebody: a range around its home. */
interface Range {
  home: Tile;
  most: number;
}

const isWithin = ({ home, most }: Range, { x, z }: Tile) =>
  Math.max(Math.abs(x - home.x), Math.abs(z - home.z)) <= most;

/** All tiles that a creature can get to within this range. */
function tilesOf(walls: Collision, level: number, start: Body, range: Range): Body[] {
  const found = new Map([[`${start.x},${start.z}`, start]]);
  for (const at of found.values()) {
    for (const { dx, dz } of STEPS) {
      if (start.size > 1 && dx !== 0 && dz !== 0) continue;
      const to = { ...at, x: at.x + dx, z: at.z + dz };
      const key = `${to.x},${to.z}`;
      if (!found.has(key) && isWithin(range, to) && canStep(walls, level, at, dx, dz)) {
        found.set(key, to);
      }
    }
  }
  return [...found.values()];
}

/** Where a creature ends up that is after somebody who does not move. */
function endOf(walls: Collision, level: number, from: Body, at: Tile) {
  let body = from;
  for (let i = 0; i < LONGEST; i++) {
    if (touches(walls, level, body, at)) return { body, isBeside: true };
    // Who stands inside it is stepped away from, and then it is next to them.
    if (gap(body, at) === 0) return { body, isBeside: true };
    const next = chase(walls, level, body, at);
    if (!next) break;
    body = next;
  }
  return { body, isBeside: false };
}

/** How a tile does against a creature that only fights side by side. Null if it is too far off. */
export function judge(
  { walls, screens }: Ground,
  level: number,
  at: Tile,
  creature: Creature,
  home: Tile,
  reach: number,
  /** How far from there it may be when it sets out. */
  about = wander(creature),
): SafeSpot | null {
  const start = { x: home.x, z: home.z, size: sizeOf(creature) };
  const most = maxRange(creature);
  const [dx, dz] = [Math.abs(at.x - home.x), Math.abs(at.z - home.z)];
  // Farther off, it flees from whoever shoots at it, or forgets about them.
  if (Math.max(dx, dz) > most + 1 || (dx === most + 1 && dz === most + 1)) return null;
  const share = (range: Range) => {
    const ends = tilesOf(walls, level, start, range).map((t) => endOf(walls, level, t, at));
    const isHit = ({ body, isBeside }: (typeof ends)[number]) =>
      !isBeside && gap(body, at) <= reach && screens.sees(level, at, nearestOf(body, at));
    return {
      hits: ends.filter(isHit).length / ends.length,
      reached: ends.filter((e) => e.isBeside).length / ends.length,
    };
  };
  const near = share({ home, most: about });
  // Most tiles are open, and then the rest does not matter.
  const far = near.reached > 0 ? near : share({ home, most });
  const { reached } = far;
  return { x: at.x, z: at.z, hits: near.hits, far: far.hits, reached, isOpen: near.reached > 0 };
}

/** The tiles around the home of a creature where it cannot get at anybody, the best first. */
export function safeSpots(
  ground: Ground,
  level: number,
  creature: Creature,
  home: Tile,
  reach: number,
): SafeSpot[] {
  const most = Math.min(maxRange(creature) + 1, wander(creature) + reach);
  // Somebody has to get there too, and be able to go around things for that.
  const person = { x: home.x, z: home.z, size: 1 };
  return tilesOf(ground.walls, level, person, { home, most: most + DETOUR })
    .filter((at) => isWithin({ home, most }, at))
    .flatMap((at) => judge(ground, level, at, creature, home, reach) ?? [])
    .filter((spot) => spot.hits > 0 && !spot.isOpen)
    .sort((a, b) => b.hits - a.hits || b.far - a.far || a.reached - b.reached);
}
