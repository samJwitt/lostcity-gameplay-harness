import { STEPS, type Collision } from './collision.ts';

/**
 * How creatures move and what they reach, by the rules of the game's server (PathingEntity.ts,
 * Npc.ts and its route finder). They walk straight at somebody and do not find a way around
 * anything, so whoever stands behind something may be out of their reach.
 */
export interface Tile {
  x: number;
  z: number;
}

/** What has to be known of the ground for that. */
export type Walls = Pick<Collision, 'exits' | 'hasWall' | 'isShut'>;

/** A creature covers a square of tiles, and stands on the one in the south west of it. */
export interface Body extends Tile {
  size: number;
}

const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);

/** The tile of a creature that is nearest to another tile. */
export const nearestOf = ({ x, z, size }: Body, to: Tile): Tile => ({
  x: clamp(to.x, x, x + size - 1),
  z: clamp(to.z, z, z + size - 1),
});

/** How many tiles away a creature is. */
export function gap(body: Body, from: Tile): number {
  const near = nearestOf(body, from);
  return Math.max(Math.abs(near.x - from.x), Math.abs(near.z - from.z));
}

/** Whether a creature can take this step. */
export function canStep(walls: Walls, level: number, b: Body, dx: number, dz: number): boolean {
  const { x, z, size } = b;
  if (size === 1) {
    const way = STEPS.findIndex((s) => s.dx === dx && s.dz === dz);
    return ((walls.exits(level, x, z) >> way) & 1) === 1;
  }
  const [toX, toZ] = [dx > 0 ? x + size : x - 1, dz > 0 ? z + size : z - 1];
  const along = Array.from({ length: size }, (_, i) => i);
  if (dx !== 0 && dz !== 0) {
    const corner = [[-dx, -dz], [-dx, 0], [0, -dz]] as const; // prettier-ignore
    if (walls.isShut(level, toX, toZ, corner)) return false;
    const [west, south] = [dx > 0 ? x : x - 1, dz > 0 ? z : z - 1];
    const besides = [[-dx, -1], [-dx, 0], [-dx, 1], [0, -1], [0, 1]] as const; // prettier-ignore
    const above = [[-1, -dz], [0, -dz], [1, -dz], [-1, 0], [1, 0]] as const; // prettier-ignore
    return along
      .slice(1)
      .every(
        (i) =>
          !walls.isShut(level, toX, south + i, besides) &&
          !walls.isShut(level, west + i, toZ, above),
      );
  }
  // Nothing may stand between the tiles that it steps onto, nor between them and its own.
  return along.every((i) => {
    const sides = [-1, 1].filter((side) => i + side >= 0 && i + side < size);
    const from = [0, ...sides].map((side) => (dx !== 0 ? [-dx, side] : [side, -dz]) as never);
    const between = sides.map((side) => (dx !== 0 ? [0, side] : [side, 0]) as never);
    const [tx, tz] = dx !== 0 ? [toX, z + i] : [x + i, toZ];
    return !walls.isShut(level, tx, tz, [...from, ...between]);
  });
}

/** The step that it takes towards a place, or null if something is in the way. */
export function stepTo(
  walls: Walls,
  level: number,
  b: Body,
  goal: Tile,
  isTaken: (to: Body) => boolean = () => false,
): Body | null {
  const [dx, dz] = [Math.sign(goal.x - b.x), Math.sign(goal.z - b.z)];
  // Those that are larger than one tile do not walk slantwise.
  const ways = [...(b.size === 1 ? [[dx, dz] as const] : []), [dx, 0] as const, [0, dz] as const];
  for (const [sx, sz] of ways) {
    if (sx === 0 && sz === 0) continue;
    if (!canStep(walls, level, b, sx, sz)) continue;
    const to = { ...b, x: b.x + sx, z: b.z + sz };
    const besides =
      sx !== 0 && sz !== 0
        ? [
            { ...to, x: b.x },
            { ...to, z: b.z },
          ]
        : [];
    if (![to, ...besides].some(isTaken)) return to;
  }
  return null;
}

/** Whether a creature stands on this tile. */
export const covers = (b: Body, at: Tile): boolean => gap(b, at) === 0;

/** Whether a creature and somebody next to it can hit each other: not slantwise, nor over a wall. */
export function touches(walls: Walls, level: number, b: Body, at: Tile): boolean {
  const near = nearestOf(b, at);
  const [dx, dz] = [near.x - at.x, near.z - at.z];
  return Math.abs(dx) + Math.abs(dz) === 1 && !walls.hasWall(level, at.x, at.z, dx, dz);
}

/** Beside which side of somebody a creature wants to stand. */
function sideOf(b: Body, to: Tile): Tile {
  const { size } = b;
  const [dx, dz] = [b.x - to.x, b.z - to.z];
  const [sum, difference] = [dx + dz, dx - dz];
  const [isWest, isNorth, isEast, isSouth] = [
    difference < 0,
    sum >= 1 - size,
    difference > 0,
    sum <= 1 - size,
  ];
  if (isWest && !isNorth) {
    const aside =
      sum >= -size ? Math.min(sum + size, 0) : difference > -size ? -size - difference : 0;
    return { x: to.x - size, z: to.z + aside };
  }
  if (isNorth && !isEast) {
    const aside =
      difference >= -1 ? Math.min(difference + 1, 0) : sum < 1 ? Math.max(sum - 1, 1 - size) : 0;
    return { x: to.x + aside, z: to.z + 1 };
  }
  if (isEast && !isSouth) {
    const aside = difference <= 1 ? 1 - difference : sum < 1 ? Math.max(sum - 1, 1 - size) : 0;
    return { x: to.x + 1, z: to.z + aside };
  }
  const aside =
    sum > -size
      ? Math.min(sum + size, 0)
      : difference < size
        ? Math.max(difference - size, 1 - size)
        : 0;
  return { x: to.x + aside, z: to.z - size };
}

/** Where a creature sets out for that is after somebody. */
export function chaseGoal(walls: Walls, level: number, b: Body, to: Tile): Tile {
  let at: Body = { ...b, ...sideOf(b, to) };
  if (covers(at, to)) return at;
  const isSlantwise =
    (at.x + b.size === to.x || at.x - 1 === to.x) && (at.z + b.size === to.z || at.z - 1 === to.z);
  if (isSlantwise) return at;
  while (at.x !== to.x && at.z !== to.z) {
    const [dx, dz] = [Math.sign(to.x - at.x), Math.sign(to.z - at.z)];
    const way = ([[dx, dz], [dx, 0], [0, dz]] as const) // prettier-ignore
      .find(([sx, sz]) => canStep(walls, level, at, sx, sz));
    if (!way) break;
    at = { ...at, x: at.x + way[0], z: at.z + way[1] };
  }
  return at;
}

/** The next step of a creature that is after somebody, or null if it does not get any nearer. */
export function chase(walls: Walls, level: number, b: Body, to: Tile): Body | null {
  const goal = chaseGoal(walls, level, b, to);
  if (goal.x === b.x && goal.z === b.z) return null;
  return stepTo(walls, level, b, goal, (next) => covers(next, to));
}
