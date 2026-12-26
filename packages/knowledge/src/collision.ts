import { size, type Scenery } from './scenery.ts';

// The client's own flags (CollisionFlag.ts). Walls are marked on both sides.
const [NW, N, NE, E, SE, S, SW, W] = [1, 2, 4, 8, 16, 32, 64, 128];
const SCENERY = 0x100;
const GROUND = 0x200000;
const FULL = SCENERY | GROUND;
/** What stands on a tile on its side towards a neighbour, from the south west to the north east. */
const SIDES = [SW, W, NW, S, 0, N, SE, E, NE] as const;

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

  /** One byte for each tile of a square, with the straight walls and the scenery on it. */
  packed(square: number): Uint8Array {
    return Uint8Array.from(this.squares.get(square)!, (flags) =>
      [N, E, S, W, SCENERY].reduce((bits, flag, i) => bits | (flags & flag ? 1 << i : 0), 0),
    );
  }

  unpack(square: number, packed: Uint8Array): void {
    const flagsOf = (bits: number) =>
      [N, E, S, W, SCENERY].reduce((all, flag, i) => all | (bits & (1 << i) ? flag : 0), 0);
    this.squares.set(square, Int32Array.from(packed, flagsOf));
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

  /** Take something away again. `others` are those about there that stay. */
  lift(it: Scenery, others: Iterable<Scenery>): void {
    const { level, x, z } = it;
    const alone = new Collision();
    const { width, length } = size(it);
    const about: [number, number][] = [];
    for (let tx = x - 1; tx <= x + width; tx++) {
      for (let tz = z - 1; tz <= z + length; tz++) about.push([tx, tz]);
    }
    for (const [tx, tz] of about) alone.open(level, tx, tz);
    alone.place(it);
    for (const [tx, tz] of about) {
      const square = this.squares.get(squareOf(level, tx, tz));
      // Ground that is blocked by itself stays so.
      if (square) square[tileOf(tx, tz)]! &= ~(alone.at(level, tx, tz) & ~GROUND);
    }
    for (const other of others) this.place(other);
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

  /** Whether a tile is taken up, or walled off from one of these neighbours. */
  isShut(level: number, x: number, z: number, from: readonly (readonly [number, number])[]) {
    const sides = from.reduce((all, [dx, dz]) => all | SIDES[(dx + 1) * 3 + dz + 1]!, FULL);
    return (this.at(level, x, z) & sides) !== 0;
  }

  /** Whether a wall stands between a tile and its neighbour in this direction. */
  hasWall(level: number, x: number, z: number, dx: number, dz: number): boolean {
    return (this.at(level, x, z) & SIDES[(dx + 1) * 3 + dz + 1]!) !== 0;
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

  /** Whether nothing stands in the way of looking from one tile to another, as in the game. */
  sees(level: number, from: { x: number; z: number }, to: { x: number; z: number }): boolean {
    if (from.x === to.x && from.z === to.z) return true;
    if (this.at(level, from.x, from.z) & SCENERY) return false;
    // What stands on the last tile itself is seen.
    return this.#isClear(level, from, to, SCENERY, 0);
  }

  /** Whether somebody could walk straight from one tile to another, as in the game. */
  leads(level: number, from: { x: number; z: number }, to: { x: number; z: number }): boolean {
    return this.#isClear(level, from, to, FULL, FULL);
  }

  /** Whether a straight line is free of walls and of these things, and of those on its last tile. */
  #isClear(
    level: number,
    from: { x: number; z: number },
    to: { x: number; z: number },
    things: number,
    last: number,
  ): boolean {
    const [dx, dz] = [to.x - from.x, to.z - from.z];
    if (dx === 0 && dz === 0) return true;
    const isLong = Math.abs(dx) > Math.abs(dz);
    const [wallX, wallZ] = [dx >= 0 ? W : E, dz >= 0 ? S : N];
    const isShut = (x: number, z: number, wall: number) => {
      const isLast = x === to.x && z === to.z;
      return (this.at(level, x, z) & (wall | (isLast ? last : things))) !== 0;
    };
    // Along the longer side tile by tile, and a share of the other side with each, in 65536ths.
    const [long, short] = isLong ? [dx, dz] : [dz, dx];
    const slope = Math.trunc((short * 65536) / Math.abs(long));
    let aside = (isLong ? from.z : from.x) * 65536 + 32768 + (short >= 0 ? 0 : -1);
    for (let i = 1; i <= Math.abs(long); i++) {
      const along = (isLong ? from.x : from.z) + i * Math.sign(long);
      const now = Math.floor(aside / 65536);
      const at = (side: number) => (isLong ? ([along, side] as const) : ([side, along] as const));
      if (isShut(...at(now), isLong ? wallX : wallZ)) return false;
      aside += slope;
      const next = Math.floor(aside / 65536);
      if (next !== now && isShut(...at(next), isLong ? wallZ : wallX)) return false;
    }
    return true;
  }

  /**
   * The tiles next to a piece of scenery from which it can be used. The game may have put a
   * character where nobody can walk to, and that will do too.
   */
  *around(it: Scenery, me?: { x: number; z: number }): Generator<{ x: number; z: number }> {
    const { level, x, z, shape, angle, type } = it;
    const { width, length } = size(it);
    const closed =
      angle === 0
        ? type.closedSides
        : ((type.closedSides << angle) & 15) + (type.closedSides >> (4 - angle));
    // What hangs on a wall is used from its own tile. Some are thrown onto one that is no way.
    if (shape === 4 || shape === 5) return yield { x, z };
    const inside = (tx: number, tz: number) =>
      tx >= x && tx < x + width && tz >= z && tz < z + length;
    for (let tx = x - 1; tx <= x + width; tx++) {
      for (let tz = z - 1; tz <= z + length; tz++) {
        if (!this.canStand(level, tx, tz) && !(tx === me?.x && tz === me.z)) continue;
        if (inside(tx, tz)) {
          yield { x: tx, z: tz };
          continue;
        }
        const [byX, byZ] = [tx >= x && tx < x + width, tz >= z && tz < z + length];
        if (byX === byZ) continue;
        const [side, wall] = byZ ? (tx < x ? [8, E] : [2, W]) : tz < z ? [4, N] : [1, S];
        if (shape === 0) {
          // A straight wall is used from its own tile, across it and from both its ends, but not
          // from behind its tile.
          const to = tx < x ? 0 : tz > z ? 1 : tx > x ? 2 : 3;
          if (to === (angle + 2) % 4) continue;
          if (to !== angle && this.at(level, tx, tz) & wall) continue;
        }
        // A wall that is the thing itself does not stand in the way of it.
        if (shape >= 4 && this.at(level, tx, tz) & wall) continue;
        if (!(closed & side)) yield { x: tx, z: tz };
      }
    }
  }
}
