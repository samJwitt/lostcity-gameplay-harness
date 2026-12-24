import type { Tile } from './snapshot.ts';

/** A tile on one of the four levels. The ground is level 0. */
export interface Spot extends Tile {
  level: number;
}

/** Something that has to be used to go on: a closed door, a ladder, the crew of a boat. */
export interface Passage extends Spot {
  name: string;
  option: string;
  /** A character to talk to, rather than scenery. */
  npc: boolean;
  /** What to answer when asked, whichever of these is offered. */
  answers: string[];
  /** The character is moved by it. A door is only opened, and has to be walked through. */
  moves: boolean;
  /** Items this takes, such as coins. */
  items: Record<string, number>;
}

export interface RouteStep extends Spot {
  /** What to use at the step before, to get to this one. */
  by?: Passage;
}

export interface Route {
  /** Every tile on the way, without the first. */
  steps: RouteStep[];
  /** How long it takes, as steps, with danger and waiting counted in. */
  cost: number;
  /** How far from the goal it ends, because the goal itself cannot be stood on. */
  short: number;
}

/** What decides which ways are open to a character, and which are dangerous. */
export interface Traveller {
  combat: number;
  levels: Record<string, number>;
  items: Record<string, number>;
}

export interface FoundPlace extends Spot {
  name: string;
  /** This is only beside the place: no way into it is known. */
  outside?: true;
}

/** What is known about the game's world, from the pinned content. */
export interface World {
  /** The best way, or null if there is none. `closed` are spots of doors, ladders and tiles. */
  route(from: Spot, to: Spot, who: Traveller, closed?: ReadonlySet<string>): Route | null;
  /** What it would take to get there, if anything is known that would do. */
  missing(from: Spot, to: Spot, who: Traveller): string | null;
  /** A place, shop, character or thing by name: the nearest if there are several. */
  find(text: string, from: Spot, who: Traveller): FoundPlace | null;
  /** All places with a name that can be got to. */
  places(): FoundPlace[];
  /** The nearest town or other named place, as the crow flies. */
  near(at: Spot): FoundPlace | null;
  nearestBank(from: Spot, who: Traveller): FoundPlace | null;
  /** What an item is worth in coins, by the game's own list. */
  value(item: string): number | null;
  /** A short answer to a question about the game. */
  lookup(query: string, from: Spot, who: Traveller): string;
  /** Creatures that attack first, and from how many tiles away. */
  readonly hunters: Record<string, { range: number; always?: true }>;
}

/** Where other rules hold and strong creatures are, with its dungeons. */
export const inWilderness = ({ x, z }: Tile) =>
  x >= 2944 && x < 3392 && ((z >= 3520 && z < 3968) || (z >= 9920 && z < 10368));

export const spotKey = ({ x, z, level }: Spot) => `${x},${z},${level}`;
