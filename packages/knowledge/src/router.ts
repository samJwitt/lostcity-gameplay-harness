import {
  inWilderness,
  spotKey,
  type Passage,
  type Route,
  type RouteStep,
  type Spot,
  type Traveller,
} from '@harness/protocol';
import { SIDE, squareOf, STEPS, TILES, tileOf } from './collision.ts';
import type { Door, Link } from './links.ts';

/** A place where something stands that attacks first. */
export interface Hunter extends Spot {
  name: string;
  fights: number;
  /** The most that one attack takes. */
  hit: number;
  /** What the shield against its fire leaves of that, if it breathes any. */
  shielded?: number;
  range: number;
  always: boolean;
  wander: number;
}

export interface RouterData {
  /** For each square of 64 by 64 tiles: the ways off each tile, with doors closed and open. */
  squares: Map<number, { closed: Uint8Array; open: Uint8Array }>;
  doors: Door[];
  links: Link[];
  hunters: Hunter[];
  /** The names of weapons and armour. */
  arms: ReadonlySet<string>;
}

const DOOR = 4;
/** Whoever hits no harder than this is walked past, whatever the level. */
const SCRATCH = 1;
/** A coin is worth this many steps: a poor character walks round a toll if it is not far. */
const COIN = 5;
const FAR = 0x7fffffff;
/** More than the most that one step can cost. */
const RING = 1024;
/** Whoever drives an animal round a corner has to walk round it, which takes about so long. */
const TURN = 4;
/** No animal is driven farther than this many ways of standing beside it. */
const MOST_DRIVEN = 60_000;
/** How far beside a goal that nobody can stand on a way may end. */
const BESIDE = 3;

type Terms = Pick<
  Link,
  'levels' | 'items' | 'oneOf' | 'quests' | 'stages' | 'shut' | 'unarmed' | 'breaks'
>;

export const canUse = (
  { levels, items, oneOf, quests = [], stages = {}, shut = {}, unarmed, breaks = [] }: Terms,
  who: Traveller,
  arms: ReadonlySet<string>,
) =>
  quests.every(
    (q) =>
      who.quests?.includes(q) ||
      (!who.onlyOpen && (who.stages?.[q] ?? -1) >= (stages[q] ?? Infinity)),
  ) &&
  !Object.entries(shut).some(
    ([q, at]) => !who.quests?.includes(q) && at.includes(who.stages?.[q] ?? 0),
  ) &&
  (!unarmed || !Object.keys(who.items).some((name) => arms.has(name))) &&
  !breaks.some((name) => (who.items[name] ?? 0) > 0) &&
  Object.entries(levels).every(([skill, level]) => (who.levels[skill] ?? 1) >= level) &&
  Object.entries(items).every(([item, count]) => (who.items[item] ?? 0) >= count) &&
  (!oneOf || oneOf.some((item) => (who.items[item] ?? 0) > 0));

/** Every tile of the world, and the quickest way between any two of them. */
export class Router {
  readonly #slots = new Map<number, number>();
  readonly #squares: number[] = [];
  readonly #closed: Uint8Array;
  readonly #open: Uint8Array;
  readonly #links = new Map<number, Link[]>();
  readonly #doors = new Map<number, Door[]>();
  readonly #hunters: Hunter[];
  readonly #arms: ReadonlySet<string>;
  /** The slots to the west, east, south and north of each. */
  readonly #beside: Int32Array;
  readonly #cost: Int32Array;
  readonly #from: Int32Array;
  /** The coins that the way to each tile has taken. */
  readonly #spent: Int32Array;
  readonly #danger: Uint8Array;
  #dangerFor = -1;
  /** What was measured last, as long as nothing else has been looked for since. */
  #measured: string | null = null;

  constructor({ squares, doors, links, hunters, arms }: RouterData) {
    this.#arms = arms;
    this.#hunters = hunters;
    const size = squares.size * TILES;
    this.#closed = new Uint8Array(size);
    this.#open = new Uint8Array(size);
    for (const [square, { closed, open }] of squares) {
      const slot = this.#squares.length;
      this.#slots.set(square, slot);
      this.#squares.push(square);
      this.#closed.set(closed, slot * TILES);
      this.#open.set(open, slot * TILES);
    }
    this.#beside = new Int32Array(this.#squares.length * 9);
    for (const [slot, square] of this.#squares.entries()) {
      const [level, mx, mz] = [square & 3, square >> 10, (square >> 2) & 255];
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const other = this.#slots.get(((mx + dx) * 256 + mz + dz) * 4 + level);
          this.#beside[slot * 9 + (dx + 1) * 3 + dz + 1] = other ?? -1;
        }
      }
    }
    this.#cost = new Int32Array(size);
    this.#from = new Int32Array(size);
    this.#spent = new Int32Array(size);
    this.#danger = new Uint8Array(size);
    const add = <T>(map: Map<number, T[]>, at: Spot, thing: T) => {
      const node = this.#node(at);
      if (node < 0) return;
      const all = map.get(node);
      if (all) all.push(thing);
      else map.set(node, [thing]);
    };
    for (const link of links) if (this.#node(link.to) >= 0) add(this.#links, link.from, link);
    for (const door of doors) add(this.#doors, door, door);
  }

  #node({ level, x, z }: Spot): number {
    const slot = this.#slots.get(squareOf(level, x, z));
    return slot === undefined ? -1 : slot * TILES + tileOf(x, z);
  }

  #spot(node: number): Spot {
    const square = this.#squares[Math.floor(node / TILES)]!;
    const tile = node % TILES;
    return {
      x: (square >> 10) * SIDE + (tile >> 6),
      z: ((square >> 2) & 255) * SIDE + (tile & 63),
      level: square & 3,
    };
  }

  /** The tile one step on, or -1 at the end of the map. */
  #step(node: number, dx: number, dz: number): number {
    const slot = Math.floor(node / TILES);
    const x = ((node >> 6) & 63) + dx;
    const z = (node & 63) + dz;
    if (x >= 0 && x < SIDE && z >= 0 && z < SIDE) return slot * TILES + x * SIDE + z;
    const other =
      this.#beside[slot * 9 + (x < 0 ? 0 : x < SIDE ? 1 : 2) * 3 + (z < 0 ? 0 : z < SIDE ? 1 : 2)]!;
    return other < 0 ? -1 : other * TILES + (x & 63) * SIDE + (z & 63);
  }

  /** A tile can be stood on if there is a way off it, or a link. */
  #stands(node: number): boolean {
    return node >= 0 && (this.#open[node] !== 0 || this.#links.has(node));
  }

  #learnDanger(combat: number): void {
    if (this.#dangerFor === combat) return;
    this.#dangerFor = combat;
    this.#danger.fill(0);
    for (const h of this.#hunters) {
      if (!h.always && combat > h.fights * 2) continue;
      const share = h.fights / Math.max(combat, 1);
      const extra = h.hit <= SCRATCH ? 1 : share > 1.5 ? 12 : share > 0.7 ? 3 : 1;
      const radius = h.range + Math.min(h.wander, 4) + 1;
      for (let x = h.x - radius; x <= h.x + radius; x++) {
        for (let z = h.z - radius; z <= h.z + radius; z++) {
          const node = this.#node({ x, z, level: h.level });
          if (node >= 0) this.#danger[node] = Math.max(this.#danger[node]!, extra);
        }
      }
    }
  }

  /**
   * Find the cost of the way to every tile, or until one of them is reached. Costs are small
   * whole numbers, so a ring of lists serves as the queue.
   */
  #flood(from: number, until: number, who: Traveller, closed?: ReadonlySet<string>): void {
    this.#measured = null;
    this.#learnDanger(who.combat);
    const shut = new Set<number>();
    for (const key of closed ?? []) {
      const [x = 0, z = 0, level = 0] = key.split(',').map(Number);
      shut.add(this.#node({ x, z, level }));
    }
    // Doors and ladders that did not work are known by where they are.
    const isShut = (door: Spot) => closed !== undefined && closed.has(spotKey(door));
    const wild = [from, until].some((n) => n >= 0 && inWilderness(this.#spot(n)));
    const tame = new Map<number, boolean>();
    const allowed = (node: number) => {
      if (wild) return true;
      const square = this.#squares[Math.floor(node / TILES)]!;
      let is = tame.get(square);
      if (is === undefined) tame.set(square, (is = !inWilderness(this.#spot(node))));
      return is;
    };

    const cost = this.#cost.fill(FAR);
    const ring: number[][] = Array.from({ length: RING }, () => []);
    cost[from] = 0;
    this.#from[from] = -1;
    this.#spent[from] = 0;
    ring[0]!.push(from);
    let waiting = 1;
    const reach = (node: number, at: number, by: number, coins = 0) => {
      if (at >= cost[node]!) return;
      cost[node] = at;
      this.#from[node] = by;
      this.#spent[node] = this.#spent[by]! + coins;
      ring[at % RING]!.push(node);
      waiting++;
    };
    for (let now = 0; waiting > 0; now++) {
      const list = ring[now % RING]!;
      for (let i = 0; i < list.length; i++) {
        waiting--;
        const node = list[i]!;
        if (cost[node] !== now) continue;
        if (node === until) return;
        const closedWays = this.#closed[node]!;
        const ways = closedWays | this.#open[node]!;
        for (let d = 0; ways >> d; d++) {
          if (!((ways >> d) & 1)) continue;
          const door = !((closedWays >> d) & 1);
          // Nobody walks through a door at a slant.
          if (door && d > 3) continue;
          const { dx, dz } = STEPS[d]!;
          const next = this.#step(node, dx, dz);
          if (next < 0 || (shut.size > 0 && shut.has(next)) || !allowed(next)) continue;
          if (door) {
            const by = this.#doorBetween(node, next);
            if (!by || isShut(by)) continue;
          }
          reach(next, now + 1 + this.#danger[next]! + (door ? DOOR : 0), node);
        }
        for (const link of this.#links.get(node) ?? []) {
          if (!canUse(link, who, this.#arms) || isShut(link.use)) continue;
          const next = this.#node(link.to);
          if (!allowed(next)) continue;
          // Whoever goes to what is in the way wants to use it, and not to stand there.
          if (link.opens && next === until) continue;
          const coins = link.items['Coins'] ?? 0;
          // Two boats take the fare twice.
          if (this.#spent[node]! + coins > (who.items['Coins'] ?? 0)) continue;
          reach(next, now + Math.min(RING - 1, link.cost + coins * COIN), node, coins);
        }
      }
      list.length = 0;
    }
  }

  #doorBetween(a: number, b: number): Door | undefined {
    return (this.#doors.get(a) ?? this.#doors.get(b))?.[0];
  }

  /** The nearest tile to this one that can be stood on. */
  #near(at: Spot, fits: (node: number) => boolean, within = BESIDE): number {
    for (let r = 0; r <= within; r++) {
      let best = -1;
      let least = Infinity;
      for (let x = at.x - r; x <= at.x + r; x++) {
        for (let z = at.z - r; z <= at.z + r; z++) {
          if (Math.max(Math.abs(x - at.x), Math.abs(z - at.z)) !== r) continue;
          const node = this.#node({ x, z, level: at.level });
          // Beside is better than at a corner.
          const off = Math.abs(x - at.x) + Math.abs(z - at.z);
          if (off < least && node >= 0 && this.#stands(node) && fits(node)) {
            [best, least] = [node, off];
          }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  route(from: Spot, to: Spot, who: Traveller, closed?: ReadonlySet<string>): Route | null {
    const start = this.#near(from, () => true, 1);
    if (start < 0) return null;
    let end = this.#node(to);
    this.#flood(start, end, who, closed);
    if (end < 0 || this.#cost[end] === FAR) {
      end = this.#near(to, (node) => this.#cost[node] !== FAR);
      if (end < 0) return null;
    }
    const at = this.#spot(end);
    const steps: RouteStep[] = [];
    for (let node = end; node !== start; node = this.#from[node]!) {
      const before = this.#from[node]!;
      const by = this.#passage(before, node, who);
      steps.push({ ...this.#spot(node), ...(by && { by }) });
    }
    return {
      steps: steps.reverse(),
      cost: this.#cost[end]!,
      short: Math.max(Math.abs(at.x - to.x), Math.abs(at.z - to.z)),
    };
  }

  /** One bit for each way off a tile, with all doors closed or all of them open. */
  exits(at: Spot, doors: 'closed' | 'open'): number {
    const node = this.#node(at);
    return node < 0 ? 0 : (doors === 'open' ? this.#open : this.#closed)[node]!;
  }

  /**
   * The way for an animal that goes one step away from whoever is beside it: the tile behind it
   * has to be free as well. Nobody opens a door for it.
   */
  drive(from: Spot, to: Spot, by: Spot): Spot[] | null {
    const [start, end] = [this.#node(from), this.#node(to)];
    if (start < 0 || end < 0) return null;
    const [dx, dz] = [from.x - by.x, from.z - by.z];
    // As the first four of STEPS.
    const facing = Math.abs(dz) > Math.abs(dx) ? (dz > 0 ? 3 : 2) : dx > 0 ? 1 : 0;
    const isOpen = (node: number, way: number) => ((this.#closed[node]! >> way) & 1) === 1;
    const first = start * 4 + facing;
    const cost = new Map([[first, 0]]);
    const before = new Map<number, number>();
    const lists: number[][] = [[first]];
    for (let now = 0; now < lists.length && cost.size < MOST_DRIVEN; now++) {
      for (const state of lists[now] ?? []) {
        if (cost.get(state) !== now) continue;
        const node = Math.floor(state / 4);
        if (node === end) {
          const way: Spot[] = [];
          for (let s = state; s !== first; s = before.get(s)!) {
            way.push(this.#spot(Math.floor(s / 4)));
          }
          return way.reverse();
        }
        for (let way = 0; way < 4; way++) {
          const step = STEPS[way]!;
          const behind = this.#step(node, -step.dx, -step.dz);
          if (behind < 0 || !isOpen(behind, way) || !isOpen(node, way)) continue;
          // Some edges can only be crossed one way, so nobody gets behind it there.
          if (!isOpen(node, way ^ 1)) continue;
          const next = this.#step(node, step.dx, step.dz) * 4 + way;
          const at = now + 1 + (way === state % 4 ? 0 : TURN);
          if (next < 0 || at >= (cost.get(next) ?? Infinity)) continue;
          cost.set(next, at);
          before.set(next, state);
          (lists[at] ??= []).push(next);
        }
      }
    }
    return null;
  }

  /** What has to be used to get from one tile to the next on a route. */
  #passage(a: number, b: number, who: Traveller): Passage | undefined {
    const d = STEPS.findIndex(({ dx, dz }) => this.#step(a, dx, dz) === b);
    if (d >= 0) {
      if ((this.#closed[a]! >> d) & 1) return undefined;
      if ((this.#open[a]! >> d) & 1) {
        const { x, z, level, name, option } = this.#doorBetween(a, b)!;
        return { x, z, level, name, option, npc: false, answers: [], moves: false, items: {} };
      }
    }
    const link = this.#links
      .get(a)!
      .filter((l) => this.#node(l.to) === b && canUse(l, who, this.#arms))
      .sort((p, q) => p.cost - q.cost)[0]!;
    const { use, answers, press, note, risky, astray, oneOf = [], applied } = link;
    const any = oneOf.find((name) => (who.items[name] ?? 0) > 0);
    const item = link.with ?? (applied && any);
    const items = { ...link.items, ...(any && { [any]: 1 }) };
    return {
      ...{ ...use, answers, moves: !link.opens, items },
      ...(press !== undefined && { press }),
      ...(note && { note }),
      ...(astray && { astray }),
      ...(risky && { risky }),
      ...(item && { with: item }),
    };
  }

  /** Measure the ways to everywhere. What it returns is only good until the next question. */
  measure(
    from: Spot,
    who: Traveller,
    closed?: ReadonlySet<string>,
  ): (to: Spot, within?: number) => number | null {
    const start = this.#near(from, () => true, 1);
    if (start < 0) return () => null;
    const asked = `${start} ${JSON.stringify(who)} ${[...(closed ?? [])].join(' ')}`;
    if (this.#measured !== asked) this.#flood(start, -1, who, closed);
    this.#measured = asked;
    return (to, within = 1) => {
      const node = this.#near(to, (n) => this.#cost[n] !== FAR, within);
      return node < 0 ? null : this.#cost[node]!;
    };
  }

  /** After measuring: whether there was a way to this tile. */
  isReached(at: Spot): boolean {
    const node = this.#node(at);
    return node >= 0 && this.#cost[node] !== FAR;
  }

  /** After measuring: the nearest tile to this one that there was a way to. */
  nearReached(at: Spot, within: number): Spot | null {
    const node = this.#near(at, (n) => this.#cost[n] !== FAR, within);
    return node < 0 ? null : this.#spot(node);
  }

  /** All tiles that can be got to, for tests. */
  reached(from: Spot, who: Traveller): Spot[] {
    this.measure(from, who);
    const all: Spot[] = [];
    for (let node = 0; node < this.#cost.length; node++) {
      if (this.#cost[node] !== FAR) all.push(this.#spot(node));
    }
    return all;
  }
}
