import { size, type Scenery } from './scenery.ts';

// The client's own flags (CollisionFlag.ts). Walls are marked on both sides.
const [NW, N, NE, E, SE, S, SW, W] = [1, 2, 4, 8, 16, 32, 64, 128];
const SCENERY = 0x100;
const GROUND = 0x200000;
const FULL = SCENERY | GROUND;

/** The eight directions of a step. An exits byte has one bit for each, in this order. */
export const STEPS = [
  { dx: -1, dz: 0, walls: E },
  { dx: 1, dz: 0, walls: W },
  { dx: 0, dz: -1, walls: N },
  { dx: 0, dz: 1, walls: S },
  { dx: -1, dz: -1, walls: NE | N | E },
  { dx: 1, dz: -1, walls: NW | N | W },
  { dx: -1, dz: 1, walls: SE | S | E },
  { dx: 1, dz: 1, walls: SW | S | W },
] as const;

export const SIDE = 64;
export const TILES = SIDE * SIDE;
/** A number for one level of one map square. */
export const squareOf = (level: number, x: number, z: number) =>
  ((x >> 6) * 256 + (z >> 6)) * 4 + level;
export const tileOf = (x: number, z: number) => (x & 63) * SIDE + (z & 63);

/** What stops walking, for the whole world. The same rules as the client's CollisionMap. */
export class Collision {
  readonly squares = new Map<number, Int32Array>();

  open(level: number, x: number, z: number): void {
    const square = squareOf(level, x, z);
    if (!this.squares.has(square)) this.squares.set(square, new Int32Array(TILES));
  }

  /** Tiles outside the map cannot be entered. */
  at(level: number, x: number, z: number): number {
    return this.squares.get(squareOf(level, x, z))?.[tileOf(x, z)] ?? FULL;
  }

  #add(level: number, x: number, z: number, flags: number): void {
    const square = this.squares.get(squareOf(level, x, z));
    if (square) square[tileOf(x, z)]! |= flags;
  }

  block(level: number, x: number, z: number): void {
    this.#add(level, x, z, GROUND);
  }

  place(it: Scenery): void {
    const { level, x, z, shape, angle, type } = it;
    if (!type.blocks) return;
    if (shape < 4) this.#wall(level, x, z, shape, angle);
    else if (shape >= 9 && shape < 22) {
      const { width, length } = size(it);
      for (let tx = x; tx < x + width; tx++) {
        for (let tz = z; tz < z + length; tz++) this.#add(level, tx, tz, SCENERY);
      }
    } else if (shape === 22 && type.active) this.#add(level, x, z, GROUND);
  }

  #wall(level: number, x: number, z: number, shape: number, angle: number): void {
    const sides = [
      [W, -1, 0, E],
      [N, 0, 1, S],
      [E, 1, 0, W],
      [S, 0, -1, N],
    ] as const;
    const corners = [
      [NW, -1, 1, SE],
      [NE, 1, 1, SW],
      [SE, 1, -1, NW],
      [SW, -1, -1, NE],
    ] as const;
    const both = ([here, dx, dz, there]: readonly [number, number, number, number]) => {
      this.#add(level, x, z, here);
      this.#add(level, x + dx, z + dz, there);
    };
    if (shape === 0) both(sides[angle]!);
    else if (shape === 2) {
      both(sides[angle]!);
      both(sides[(angle + 1) % 4]!);
    } else both(corners[angle]!);
  }

  canStand(level: number, x: number, z: number): boolean {
    return (this.at(level, x, z) & FULL) === 0;
  }

  /** One bit for each direction in which a tile can be left. */
  exits(level: number, x: number, z: number): number {
    let bits = 0;
    for (const [i, { dx, dz, walls }] of STEPS.entries()) {
      if (this.at(level, x + dx, z + dz) & (FULL | walls)) continue;
      if (dx !== 0 && dz !== 0) {
        if (this.at(level, x + dx, z) & (FULL | (dx < 0 ? E : W))) continue;
        if (this.at(level, x, z + dz) & (FULL | (dz < 0 ? N : S))) continue;
      }
      bits |= 1 << i;
    }
    return bits;
  }

  /** The tiles next to a piece of scenery from which it can be used. */
  *around(it: Scenery): Generator<{ x: number; z: number }> {
    const { level, x, z, shape, angle, type } = it;
    const { width, length } = size(it);
    const closed =
      angle === 0
        ? type.closedSides
        : ((type.closedSides << angle) & 15) + (type.closedSides >> (4 - angle));
    const inside = (tx: number, tz: number) =>
      tx >= x && tx < x + width && tz >= z && tz < z + length;
    for (let tx = x - 1; tx <= x + width; tx++) {
      for (let tz = z - 1; tz <= z + length; tz++) {
        if (!this.canStand(level, tx, tz)) continue;
        if (inside(tx, tz)) {
          yield { x: tx, z: tz };
          continue;
        }
        const [byX, byZ] = [tx >= x && tx < x + width, tz >= z && tz < z + length];
        if (byX === byZ) continue;
        const [side, wall] = byZ ? (tx < x ? [8, E] : [2, W]) : tz < z ? [4, N] : [1, S];
        // A wall that is the thing itself does not stand in the way of it.
        if (shape >= 4 && this.at(level, tx, tz) & wall) continue;
        if (!(closed & side)) yield { x: tx, z: tz };
      }
    }
  }
}
