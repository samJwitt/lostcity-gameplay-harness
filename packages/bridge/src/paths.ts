import type { ClientEntity, CollisionMap, GameClient, LocType } from './client-access.ts';

/** Tiles along one side of the loaded area. */
export const SIZE = 104;
const FAR = 0x7fffffff;

// Which flags stop a player entering a tile, by the direction of the step (CollisionFlag.ts).
const steps = [
  { dx: -1, dz: 0, blocked: 0x280108 },
  { dx: 1, dz: 0, blocked: 0x280180 },
  { dx: 0, dz: -1, blocked: 0x280102 },
  { dx: 0, dz: 1, blocked: 0x280120 },
  { dx: -1, dz: -1, blocked: 0x28010e },
  { dx: 1, dz: -1, blocked: 0x280183 },
  { dx: -1, dz: 1, blocked: 0x280138 },
  { dx: 1, dz: 1, blocked: 0x2801e0 },
];
const alongX = (dx: number) => (dx < 0 ? 0x280108 : 0x280180);
const alongZ = (dz: number) => (dz < 0 ? 0x280102 : 0x280120);
const index = (x: number, z: number) => x * SIZE + z;
const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < SIZE && z < SIZE;

/** Walking distance from one local tile to all others, by the same rules as the client's tryMove. */
export function distances(map: CollisionMap, fromX: number, fromZ: number): Int32Array {
  const { flags } = map;
  const distance = new Int32Array(SIZE * SIZE).fill(FAR);
  const queue = new Int32Array(SIZE * SIZE);
  let end = 0;
  if (inside(fromX, fromZ)) {
    distance[index(fromX, fromZ)] = 0;
    queue[end++] = index(fromX, fromZ);
  }
  for (let at = 0; at < end; at++) {
    const here = queue[at]!;
    const x = Math.floor(here / SIZE);
    const z = here % SIZE;
    for (const { dx, dz, blocked } of steps) {
      const to = index(x + dx, z + dz);
      if (!inside(x + dx, z + dz) || distance[to] !== FAR || (flags[to]! & blocked) !== 0) continue;
      const diagonal = dx !== 0 && dz !== 0;
      if (diagonal && (flags[index(x + dx, z)]! & alongX(dx)) !== 0) continue;
      if (diagonal && (flags[index(x, z + dz)]! & alongZ(dz)) !== 0) continue;
      distance[to] = distance[here]! + 1;
      queue[end++] = to;
    }
  }
  return distance;
}

/**
 * The reachable tile nearest to a place that may lie outside the loaded area, or null if
 * nowhere is nearer than where the character stands.
 */
export function nearestTile(
  distance: Int32Array,
  from: { x: number; z: number },
  to: { x: number; z: number },
): { x: number; z: number } | null {
  const away = (x: number, z: number) => (x - to.x) ** 2 + (z - to.z) ** 2;
  let best = away(from.x, from.z);
  let steps = 0;
  let found: { x: number; z: number } | null = null;
  // The outermost tiles are left out: the area is loaded anew before they are reached.
  for (let x = 1; x < SIZE - 1; x++) {
    for (let z = 1; z < SIZE - 1; z++) {
      const d = distance[index(x, z)]!;
      if (d === FAR) continue;
      const left = away(x, z);
      if (left < best || (left === best && found && d < steps)) {
        best = left;
        steps = d;
        found = { x, z };
      }
    }
  }
  return found;
}

/** The nearest tile around a w×l area from which `reaches` holds. */
function nearest(
  distance: Int32Array,
  [x, z, w, l]: [x: number, z: number, w: number, l: number],
  reaches: (x: number, z: number) => boolean,
): number | null {
  let best = FAR;
  for (let tx = x - 1; tx <= x + w; tx++) {
    for (let tz = z - 1; tz <= z + l; tz++) {
      if (!inside(tx, tz)) continue;
      const d = distance[index(tx, tz)]!;
      if (d < best && ((tx === x && tz === z) || reaches(tx, tz))) best = d;
    }
  }
  return best === FAR ? null : best;
}

export function stepsToTile(distance: Int32Array, x: number, z: number): number | null {
  const d = inside(x, z) ? distance[index(x, z)]! : FAR;
  return d === FAR ? null : d;
}

export function stepsToEntity(
  map: CollisionMap,
  distance: Int32Array,
  entity: ClientEntity,
): number | null {
  const x = entity.routeX[0]!;
  const z = entity.routeZ[0]!;
  return nearest(distance, [x, z, 1, 1], (tx, tz) => map.testLoc(tx, tz, x, z, 1, 1, 0));
}

/** The same choice of rules as the client's interactWithLoc. */
export function stepsToLoc(
  client: GameClient,
  map: CollisionMap,
  distance: Int32Array,
  { x, z, typecode, type }: { x: number; z: number; typecode: number; type: LocType },
): number | null {
  const info = client.world!.typeCode2(client.minusedlevel, x, z, typecode);
  if (info === -1) return null;
  const shape = info & 0x1f;
  const angle = (info >> 6) & 3;
  if (shape === 10 || shape === 11 || shape === 22) {
    const turned = angle === 1 || angle === 3;
    const w = turned ? type.length : type.width;
    const l = turned ? type.width : type.length;
    const side = type.forceapproach;
    const turnedSide = angle === 0 ? side : ((side << angle) & 0xf) + (side >> (4 - angle));
    return nearest(distance, [x, z, w, l], (tx, tz) => map.testLoc(tx, tz, x, z, w, l, turnedSide));
  }
  return nearest(
    distance,
    [x, z, 1, 1],
    (tx, tz) =>
      ((shape < 4 || shape === 9) && map.testWall(tx, tz, x, z, shape, angle)) ||
      (shape < 9 && map.testWDecor(tx, tz, x, z, shape, angle)),
  );
}
