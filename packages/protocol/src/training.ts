import type { Spot } from './world.ts';

/** Chances out of 256, at level 1 and at level 99. */
export type Odds = [low: number, high: number];

/** The share that turns out well at a level, from 0 to 1, as the game works it out. */
export function oddsAt([low, high]: Odds, level: number): number {
  const now = Math.min(99, Math.max(1, level));
  const points = Math.floor((low * (99 - now)) / 98) + Math.floor((high * (now - 1)) / 98) + 1;
  return Math.min(1, Math.max(0, points / 256));
}

/** Somebody whose pocket can be picked, or a stall or chest to steal from. */
export interface Theft {
  /** The name of the creature or stall. Chests go by what is in them, as they all look alike. */
  name: string;
  kind: 'pocket' | 'stall' | 'chest';
  level: number;
  /** Experience for one that succeeds. */
  xp: number;
  option: string;
  /** The game's numbers for the creatures or the scenery. */
  kinds: number[];
  /** What one theft gives on average, by item. */
  gives: Record<string, number>;
  /** Null if it always succeeds. */
  odds: Odds | null;
  /** Hitpoints lost by whoever is caught. */
  hurts: number;
  /** Ticks for which whoever is caught can do nothing. */
  stun: number;
  /** Ticks until there is something to steal again. Pockets are never empty. */
  every: number;
  /** Who attacks a thief in their sight. */
  guards: string[];
  /** Who does not let anybody steal in their sight. */
  owner: string | null;
  /** What has to be carried, and is kept. */
  needs: string[];
  /** The quest that has to be done first. */
  quest: string | null;
  /** The thief is taken far away by it. */
  carriesOff: boolean;
}

/** One thing on an agility course. */
export interface Obstacle {
  name: string;
  option: string;
  /** The game's numbers for it. */
  kinds: number[];
  /** Where it is, and where to stand to begin. */
  at: Spot;
  from: Spot;
  /** Null if nobody falls. */
  odds: Odds | null;
}

/** An agility course, whose obstacles have to be passed in this order. */
export interface Course {
  name: string;
  level: number;
  /** Experience for a whole lap without a fall. */
  xp: number;
  /** How long such a lap takes. */
  ticks: number;
  obstacles: Obstacle[];
  /** What leads in, if there is no other way. */
  entry: Obstacle[];
  /** What has to be done before somebody is let in. */
  needs: string | null;
  /** The most that a fall takes, as a share of all hitpoints. */
  hurts: number;
}

/** What spells other than those for fighting are for. */
export type SpellUse =
  'alchemy' | 'enchanting' | 'smelting' | 'teleport' | 'bones' | 'curse' | 'other';

export interface Spell {
  /** As in the spell book. */
  name: string;
  level: number;
  runes: Record<string, number>;
  xp: number;
  use: SpellUse;
  /** For enchanting: what becomes of what. */
  turns: Record<string, string>;
  /** For alchemy: the share of an item's value that it pays. */
  pays: number;
  /** Ticks from one cast to the next. */
  ticks: number;
  /** For curses: about so many ticks until one that has worked can be cast on the same creature. */
  rests?: number;
}
