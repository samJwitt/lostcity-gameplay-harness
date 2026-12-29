import type { GuideStep } from './guides.ts';
import type { Spot } from './world.ts';

/** The three kinds of trails. Longer ones bring more. */
export type ClueTier = 'easy' | 'medium' | 'hard';

/**
 * What a clue asks for: to dig, with a spade alone or with all that it takes to read coordinates;
 * to search something, for which some need a key; or to talk to somebody, who may ask a question
 * or hand out a puzzle first.
 */
export type ClueKind =
  'dig' | 'coordinates' | 'search' | 'locked' | 'talk' | 'challenge' | 'puzzle';

/** What the end of a trail brings, by the value that the game gives things. */
export interface TrailReward {
  /** On average, in coins. */
  worth: number;
  /** Nine of ten bring more than the first, and nine of ten less than the second. */
  often: [low: number, high: number];
  /** What makes up the most of it, over all trails. */
  mostly: string[];
}

/** Who comes when a clue is dug up, and has to die before the casket can be had. */
export interface Guardian {
  name: string;
  level: number;
  /** How he strikes: 'melee', 'magic' or both. */
  strikes: string[];
  poisons: boolean;
}

/** One clue of a treasure trail. The scroll shows only its text, and its number says the rest. */
export interface Clue {
  /** The scroll as it is called here, with its number: "Clue scroll (2677)". */
  item: string;
  /** What the scripts call it. */
  key: string;
  tier: ClueTier;
  kind: ClueKind;
  /** What the scroll says. Maps say nothing of use. */
  text: string;
  /** How it is solved, in the format of quest guides. What is dug up is a casket, still shut. */
  steps: GuideStep[];
  /** Where, or null if it is about somebody who lives in several places. */
  at: Spot | null;
  /** Something of it is done in the Wilderness, if only to get the key. */
  isWild: boolean;
  guardian: Guardian | null;
  /** Why nobody can do it who leaves other players alone, or null if somebody can. */
  never: string | null;
  /** Who says nothing of what it takes while a quest is under way, and which quest that is. */
  silent: Record<string, string>;
}
