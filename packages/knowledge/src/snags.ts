import { chase, gap, touches, type Body, type Tile, type Walls } from './chase.ts';
import { STEPS } from './collision.ts';

/** Where to stand so that a creature that is after somebody gets stuck near by, but not beside. */
export interface Snag extends Tile {
  /** From which share of the tiles around it a creature gets stuck so. */
  share: number;
}

/** No farther from the creature than most of them follow. */
const RADIUS = 7;
/** Whoever is followed is not followed from exactly where the creature stood. */
const ABOUT = 4;
/** A runner takes so many steps in one tick, to strike and to be gone again. */
const DASH = 2;
/** After so many steps, it only goes to and fro. */
const LONGEST = 30;
/** With less than this, it does not get stuck there again after it has come loose. */
const LEAST = 0.3;
/** Another place is only another one from so far on. */
const APART = 2;
const MOST = 4;

const keyOf = ({ x, z }: Tile) => `${x},${z}`;
const STRAIGHT = STEPS.slice(0, 4);

interface Step extends Tile {
  /** Where it was come from. */
  by: Step | null;
}

/** All tiles in so many steps, the nearest first. */
function within(walls: Walls, level: number, { x, z }: Tile, steps: number): Map<string, Step> {
  const from: Step = { x, z, by: null };
  const found = new Map([[keyOf(from), from]]);
  let edge = [from];
  for (let i = 0; i < steps; i++) {
    const next: Step[] = [];
    for (const by of edge) {
      const exits = walls.exits(level, by.x, by.z);
      for (const [way, { dx, dz }] of STEPS.entries()) {
        const to = { x: by.x + dx, z: by.z + dz, by };
        if (((exits >> way) & 1) === 0 || found.has(keyOf(to))) continue;
        found.set(keyOf(to), to);
        next.push(to);
      }
    }
    edge = next;
  }
  return found;
}

/** The ways off each tile are all that is known, and they tell where walls are. */
export function wallsOf(exits: Walls['exits']): Walls {
  const leads = (level: number, x: number, z: number, dx: number, dz: number) =>
    ((exits(level, x, z) >> STRAIGHT.findIndex((s) => s.dx === dx && s.dz === dz)) & 1) === 1;
  return {
    exits,
    hasWall: (level, x, z, dx, dz) => !leads(level, x, z, dx, dz),
    // Large creatures only take straight steps, for which the straight sides are enough.
    isShut: (level, x, z, from) =>
      from.some(
        ([dx, dz]) => (dx === 0 || dz === 0) && !leads(level, x + dx, z + dz, -dx || 0, -dz || 0),
      ),
  };
}

/** Tells whether a creature that is after somebody at a tile gets stuck where they can strike it. */
function sticks(walls: Walls, level: number, at: Tile, dash: Tile[]): (from: Body) => boolean {
  const known = new Map<string, boolean>();
  return (from) => {
    const passed: string[] = [];
    let body = from;
    let is: boolean | undefined;
    while (is === undefined) {
      is = known.get(keyOf(body));
      if (is !== undefined) break;
      passed.push(keyOf(body));
      const isThere = gap(body, at) === 0 || touches(walls, level, body, at);
      const next = isThere ? null : chase(walls, level, body, at);
      if (next && passed.length <= LONGEST) body = next;
      else {
        const stuck = body;
        is = !isThere && !next && dash.some((to) => touches(walls, level, stuck, to));
      }
    }
    for (const key of passed) known.set(key, is);
    return is;
  };
}

/**
 * The places near a creature from which it can be flinched: whoever stands there is not reached,
 * as it walks straight at them and gets stuck behind something, but is one dash away from it. The
 * best come first. A door may stand open or not, so nothing may depend on it.
 */
export function snags(
  { closed, open }: { closed: Walls; open: Walls },
  level: number,
  creature: Body,
): Snag[] {
  const { size } = creature;
  const starts = [...within(closed, level, creature, ABOUT).values()]
    .map((at): Body => ({ x: at.x, z: at.z, size }))
    .filter((b) => isRoom(closed, level, b));
  const found: (Snag & { away: number })[] = [];
  for (const at of within(closed, level, creature, RADIUS).values()) {
    const dash = [...within(closed, level, at, DASH).values()];
    const ways = [closed, open].map((walls) => ({ walls, holds: sticks(walls, level, at, dash) }));
    const isHeld = (from: Body) => ways.every(({ holds }) => holds(from));
    const share = starts.filter(isHeld).length / starts.length;
    if (share < LEAST) continue;
    // It is struck where it stands, and comes along behind whoever runs from there.
    const run = [...within(closed, level, at, RADIUS + DASH).values()].find((to) =>
      touches(closed, level, creature, to),
    );
    const isCaught =
      run &&
      ways.every(({ walls, holds }) =>
        [1, 2].every((speed) => holds(follow(walls, level, creature, run, speed))),
      );
    if (isCaught) found.push({ x: at.x, z: at.z, share, away: gap(creature, at) });
  }
  found.sort((a, b) => b.share - a.share || a.away - b.away);
  const best: Snag[] = [];
  for (const { x, z, share } of found) {
    if (best.length === MOST) break;
    const isNew = best.every((b) => Math.max(Math.abs(b.x - x), Math.abs(b.z - z)) >= APART);
    if (isNew) best.push({ x, z, share });
  }
  return best;
}

/** Where a creature has got to once somebody has gone all the way that begins here. */
function follow(walls: Walls, level: number, creature: Body, way: Step, speed: number): Body {
  let body: Body = { ...creature };
  let at: Step = way;
  while (at.by) {
    for (let i = 0; i < speed && at.by; i++) at = at.by;
    if (touches(walls, level, body, at) || gap(body, at) === 0) continue;
    body = chase(walls, level, body, at) ?? body;
  }
  return body;
}

/** Whether nothing stands on any of the tiles that a creature would cover. */
function isRoom(walls: Walls, level: number, { x, z, size }: Body): boolean {
  for (let dx = 0; dx < size; dx++) {
    for (let dz = 0; dz < size; dz++) {
      if (dx > 0 && walls.hasWall(level, x + dx - 1, z + dz, 1, 0)) return false;
      if (dz > 0 && walls.hasWall(level, x + dx, z + dz - 1, 0, 1)) return false;
    }
  }
  return true;
}
