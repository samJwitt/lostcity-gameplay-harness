/** What the harness sees of the game at one moment. Positions are world tiles. */
export interface Tile {
  x: number;
  z: number;
}

/** Something in the world that can be acted on. IDs last while the thing stays in view. */
export interface Entity extends Tile {
  /** `n12` for NPCs, `l7` for scenery, `g3` for items on the ground. */
  id: string;
  name: string;
  /** Menu options, without "Examine". */
  options: string[];
  /** Steps to a tile from which it can be used, or null if there is no open path. */
  steps: number | null;
}

export interface NpcSeen extends Entity {
  /** The game's number for this type. A whirlpool looks like any "Fishing spot" without it. */
  kind: number;
  /** Combat level; 0 if it cannot be fought. */
  level: number;
  /** Share of hitpoints left while its health bar shows, 0 to 1. */
  health: number | null;
  animating: boolean;
  /** The game's number for how it moves right now, or null if it does nothing special. */
  animation: number | null;
  /** What it is facing: this character, someone else, or nothing. */
  target: 'me' | 'other' | null;
  /** How many tiles wide it is, if that is more than one. It stands on the south western one. */
  size?: number;
}

export interface Scenery extends Entity {
  /** The game's number for this type. Different ores all look like "Rocks" without it. */
  kind: number;
}

export interface GroundItem extends Entity {
  count: number;
}

const NOTED = ' (noted)';
/**
 * Banks give notes for items: any number of them takes one slot, but they are no use for anything
 * except to be sold, dropped or brought back. They go by a name of their own, so that nothing
 * takes them for the item.
 */
export const noted = (item: string) => item + NOTED;
export const isNoted = (name: string) => name.toLowerCase().trim().endsWith(NOTED);
/** The name of the item that a note stands for. Other names stay as they are. */
export const unnoted = (name: string) =>
  isNoted(name) ? name.trim().slice(0, -NOTED.length) : name;

export interface ItemSlot {
  /** `i5` for inventory slot 5, `w3` for worn, `c<component>_<slot>` elsewhere. */
  id: string;
  name: string;
  count: number;
  options: string[];
}

export interface Stat {
  level: number;
  /** After boosts, drains and damage. */
  now: number;
  xp: number;
}

/** A button in an open window or tab. */
export interface Button {
  component: number;
  kind: 'press' | 'toggle' | 'select' | 'close' | 'continue' | 'spell';
  text: string;
  /** For toggles and choices: the game variable it sets, and to what. */
  sets: { variable: number; value: number } | null;
  /** It is what is set now. Only for toggles and choices. */
  on?: true;
}

export interface OpenWindow {
  component: number;
  text: string[];
  buttons: Button[];
  items: ItemSlot[];
  /** The character design window, which only shows for a new account. */
  design: boolean;
  /** The game's numbers for the items shown as pictures only, in order. Left out if none are. */
  models?: number[];
  /** The game's numbers for all other pictures, by the parts that show them. Left out as well. */
  pictures?: Record<number, number>;
}

export interface Dialogue {
  text: string[];
  canContinue: boolean;
  /** Choices, in the order shown. */
  choices: string[];
}

export interface GameMessage {
  /** Counts up from the page load. */
  seq: number;
  text: string;
}

export const tabs = [
  'combat',
  'skills',
  'quests',
  'inventory',
  'worn',
  'prayer',
  'magic',
  'unused',
  'friends',
  'ignore',
  'logout',
  'options',
  'controls',
  'music',
] as const;
export type Tab = (typeof tabs)[number];

export interface Snapshot {
  /** False if the game was still changing when the wait ran out. */
  settled: boolean;
  /** Counts bursts of data from the server, so about one per game tick. */
  tick: number;
  me: Tile & {
    name: string;
    level: number;
    combatLevel: number;
    moving: boolean;
    animating: boolean;
    /** ID of the NPC the character is facing or fighting. */
    target: string | null;
    energy: number;
    /** Set to run rather than walk. */
    running: boolean;
    weight: number;
  };
  stats: Record<string, Stat>;
  /**
   * The quests that are begun and those that are done, by the colours in the game's list, and the
   * stages that were read in the journal.
   */
  quests?: { started: string[]; done: string[]; at?: Record<string, number> };
  npcs: NpcSeen[];
  /** Other players: names and places only. There are no actions on players. */
  players: (Tile & { name: string; level: number })[];
  scenery: Scenery[];
  ground: GroundItem[];
  inventory: ItemSlot[];
  worn: ItemSlot[];
  dialogue: Dialogue | null;
  /** The large window over the game view, such as a bank or a shop. */
  window: OpenWindow | null;
  /** What the side panel shows. */
  side: OpenWindow | null;
  tab: Tab;
  openTabs: Tab[];
  /** The variables of the prayers that are on, as the client shows them in its tab. */
  prayers?: number[];
  /** A tab icon that flashes because the game wants it opened. */
  flashingTab: Tab | null;
  /** The game's instructions on Tutorial Island: the title, then the text. */
  tutorial: { title: string; text: string } | null;
  /** The yellow arrow. */
  hint: { npc: string } | Tile | null;
  /** The game asks for an amount. */
  asksAmount: boolean;
  messages: GameMessage[];
}

/**
 * Everything the harness can do in the game. All of it is what a player can do with the
 * mouse. There is deliberately no public chat, no command and no action on other players.
 */
export type Action =
  /**
   * With `near`, walk to the reachable tile nearest to a place that may be far away. With `avoid`,
   * go round these places if there is a way round, possibly only as far as the next turn.
   */
  | ({ do: 'walk'; near?: boolean; avoid?: (Tile & { radius: number })[] } & Tile)
  /** Choose a menu option of an NPC, scenery or an item. */
  | { do: 'interact'; target: string; option: string }
  | { do: 'use'; item: string; target: string }
  /** Drag an item in a window, such as the bank, onto another one there. */
  | { do: 'move'; item: string; onto: string }
  | { do: 'cast'; spell: string; target: string | null }
  | { do: 'continue' }
  /** Counted from 1. */
  | { do: 'choose'; option: number }
  | { do: 'press'; component: number }
  | { do: 'tab'; tab: Tab }
  | { do: 'amount'; value: number }
  | { do: 'close' };

export type ActResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'stale' | 'no_option' | 'no_path' | 'not_allowed' | 'not_open';
      detail: string;
      /** For `stale`: what else of the same kind is in view. */
      alternatives?: string[];
    };

export type GameEvent =
  | { type: 'xp'; skill: string; gained: number }
  | { type: 'level_up'; skill: string; level: number }
  | { type: 'item_gained' | 'item_lost'; item: string; count: number }
  | { type: 'hp'; from: number; to: number }
  | { type: 'quest_started' | 'quest_done'; quest: string }
  | { type: 'dialogue_opened' | 'window_opened'; text: string }
  | { type: 'tutorial'; title: string }
  | { type: 'message'; text: string }
  | { type: 'npc_targeting_me'; npc: string }
  | { type: 'died' };
