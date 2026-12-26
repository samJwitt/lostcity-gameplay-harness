import type { NpcSeen } from '@harness/protocol';

interface Tile {
  x: number;
  z: number;
}
const same = (a: Tile, b: Tile) => a.x === b.x && a.z === b.z;
const keyOf = ({ x, z }: Tile) => `${x},${z}`;

/** Whoever has repeated this many tiles goes the same round again. */
const REPEATED = 6;
/** Longer rounds than this are not looked for. */
const LONGEST = 60;

/**
 * The rounds of guards, learned by watching them: who goes the same way again and again will be
 * where he was one round ago.
 */
export class Rounds {
  /** Where each one was, one entry for each tick, the last at `#until`. None while out of view. */
  readonly #tracks = new Map<string, (Tile | null)[]>();
  #until = 0;

  see(tick: number, guards: readonly NpcSeen[]): void {
    if (tick === this.#until) return;
    // Nobody knows what went on meanwhile.
    if (tick !== this.#until + 1) this.#tracks.clear();
    this.#until = tick;
    for (const { id } of guards) if (!this.#tracks.has(id)) this.#tracks.set(id, []);
    for (const [id, track] of this.#tracks) {
      const { x, z } = guards.find((g) => g.id === id) ?? {};
      track.push(x === undefined || z === undefined ? null : { x, z });
      if (track.length > 2 * LONGEST) track.shift();
    }
  }

  /** Everyone whose round is known. */
  known(): string[] {
    return [...this.#tracks.keys()].filter((id) => this.lasts(id) !== null);
  }

  /** Whether the rounds of all who were seen are known. */
  areKnown(): boolean {
    return this.known().length === this.#tracks.size;
  }

  /** After how many ticks this one is back where it was, or null if that is not known yet. */
  lasts(id: string): number | null {
    const track = this.#tracks.get(id) ?? [];
    for (let n = 1; n <= LONGEST; n++) {
      let repeated = 0;
      for (let i = track.length - 1; i >= n && repeated < REPEATED; i--) {
        const [now, before] = [track[i], track[i - n]];
        if (!now || !before) continue;
        if (!same(now, before)) {
          repeated = 0;
          break;
        }
        repeated++;
      }
      if (repeated >= REPEATED) return n;
    }
    return null;
  }

  /** Where this one will be, or null if that is not known, or out of view. */
  at(id: string, tick: number): Tile | null {
    const track = this.#tracks.get(id);
    const lasts = this.lasts(id);
    if (!track || lasts === null) return null;
    for (let back = (((this.#until - tick) % lasts) + lasts) % lasts; back < track.length;) {
      const tile = track[track.length - 1 - back];
      if (tile) return tile;
      back += lasts;
    }
    return null;
  }

  /** The tiles that a guard sees who looks so many tiles ahead, the way it has last stepped. */
  sees(id: string, tick: number, ahead: number): string[] {
    const now = this.at(id, tick);
    if (!now) return [];
    const [from, to] = [this.at(id, tick - 1) ?? now, now];
    const [dx, dz] = [Math.sign(to.x - from.x), Math.sign(to.z - from.z)];
    return Array.from({ length: ahead + 1 }, (_, n) =>
      keyOf({ x: now.x + n * dx, z: now.z + n * dz }),
    );
  }
}

/**
 * The way to a goal on which nobody sees the character, tile by tile for each tick, or null if
 * there is none within so many ticks. It may stand still, or go one step, or two when it runs.
 */
export function slipBy(
  from: Tile,
  goal: Tile,
  {
    next,
    isSeen,
    speed,
    ticks,
  }: {
    /** The tiles that are one step away. */
    next: (at: Tile) => Tile[];
    /** Whether anyone sees this tile so many ticks from now. */
    isSeen: (at: Tile, ticks: number) => boolean;
    speed: 1 | 2;
    ticks: number;
  },
): Tile[] | null {
  let now = new Map<string, Tile[]>([[keyOf(from), []]]);
  if (same(from, goal)) return [];
  for (let tick = 1; tick <= ticks && now.size > 0; tick++) {
    const later = new Map<string, Tile[]>();
    for (const way of now.values()) {
      const at = way.at(-1) ?? from;
      const steps = next(at);
      const all = [at, ...steps, ...(speed === 2 ? steps.flatMap(next) : [])];
      for (const to of all) {
        if (later.has(keyOf(to)) || isSeen(to, tick)) continue;
        if (same(to, goal)) return [...way, to];
        later.set(keyOf(to), [...way, to]);
      }
    }
    now = later;
  }
  return null;
}
