import type { Workplace } from './world.ts';

/** How to go about making something. */
export interface Method {
  /** What to use on what, in this order, for one batch. Null is the station. */
  use: [item: string, on: string | null][];
  /** An option of the station that opens the same as using an item on it. */
  option?: string;
  /** An option of the material itself, such as to identify a herb. */
  own?: string;
  /** The answer to give when the game asks what to make. */
  choice?: string;
  /**
   * The buttons to press for so many, where the game shows a choice of things by their pictures.
   * With `x`, it asks how many. If there are none, one use makes one, or the window has the
   * product in it.
   */
  buttons?: { 1?: number; 5?: number; 10?: number; x?: number };
  /** What the window shows for it, if that is not the product. */
  shown?: string;
}

/** Something that can be cooked, smithed, crafted, mixed or lit. */
export interface Recipe {
  product: string;
  /** Null if it needs none, such as filling a bucket. */
  skill: string | null;
  level: number;
  /** Experience for one time. */
  xp: number;
  /** How many one time gives. */
  makes: number;
  /** What one time uses up. Thread lasts for five times, so it takes a fifth. */
  materials: { item: string; count: number }[];
  /** What has to be carried but is kept. */
  tools: string[];
  /** What is left over, such as an empty bucket. */
  leaves: string[];
  /** The kinds of places where it can be made. Null: anywhere. */
  stations: string[] | null;
  /**
   * The chance that it turns out well, for each kind of station, at level 1 and at level 99 out
   * of 256. Null if it never fails.
   */
  chance: Record<string, [low: number, high: number]> | null;
  /** The share that turns out to be the product, where nobody knows before: 1 in 4 herbs, say. */
  share?: number;
  how: Method;
}

/** A place with something to make things at, such as a range or an anvil. */
export type Station = Omit<Workplace, 'item'> & { kind: string };

/** How to recognise a kind of station when it is in view. */
export interface StationKind {
  kind: string;
  /** A character, such as a tanner. */
  npc: boolean;
  /** The game's numbers for it. */
  ids: number[];
}

/** The share that turns out well, from 0 to 1, as the game works it out. */
export function chanceOf(recipe: Recipe, station: string | null, level: number): number {
  const both = recipe.chance?.[station ?? ''];
  if (!both) return 1;
  const [low, high] = both;
  const now = Math.min(99, Math.max(1, level));
  const points = Math.floor((low * (99 - now)) / 98) + Math.floor((high * (now - 1)) / 98) + 1;
  return Math.min(1, Math.max(0, points / 256));
}
