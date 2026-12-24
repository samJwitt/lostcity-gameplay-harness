import type { DecisionTrace, PlayState, TimelineEntry } from './play.ts';

export type SupervisorState =
  'starting' | 'logging_in' | 'playing' | 'paused' | 'owner_control' | 'recovering' | 'logged_out';

/** For people to read. */
export const stateNames: Record<SupervisorState, string> = {
  starting: 'Starting',
  logging_in: 'Logging in',
  playing: 'Playing',
  paused: 'Paused',
  owner_control: 'You are in control',
  recovering: 'Recovering',
  logged_out: 'Logged out',
};

/** What the owner has asked for. */
export type Mode = 'run' | 'pause' | 'owner' | 'stop';

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  /** The game can be played without it. */
  optional?: true;
}

export interface SkillView {
  name: string;
  /** What it is right now, such as the hitpoints that are left. */
  now: number;
  level: number;
  xp: number;
  /** Experience left to the next level, and how far it is. Null at the highest. */
  next: { xp: number; share: number } | null;
}

/** Everything the window shows. Never contains a password. */
export interface AppState {
  server: { address: string; checks: Check[] } | null;
  modelUrl: string;
  /** Set in .env, so not to be changed in the app. */
  fixed: { server: boolean; modelUrl: boolean; accountName: string | null };
  account: { name: string; generated: boolean } | null;
  mode: Mode;
  state: SupervisorState;
  /** Why the app is in this state, in plain words. */
  detail: string;
  /** What the AI is doing in the game, or null when it is not playing. */
  activity: string | null;
  /** The model's play, or null before there is a game. */
  play: PlayState | null;
  /** The character's levels, or null outside the game. */
  stats: { combatLevel: number; skills: SkillView[] } | null;
  /** The harness cannot go on until the owner does something. */
  needsOwner: boolean;
  loggedInSince: number | null;
  loopHz: number | null;
  drawHz: number | null;
  lowestLoopHz: number | null;
  reconnects: number;
  lastScreenshot: number | null;
}

/** What the window may ask the app to do. Each returns an error text, or null. */
export interface AppCommands {
  setServer(address: string): Promise<string | null>;
  setModelUrl(url: string): Promise<string | null>;
  setAccount(name: string, password: string): Promise<string | null>;
  createAccount(): Promise<string | null>;
  copyPassword(): Promise<string | null>;
  setMode(mode: Mode): Promise<string | null>;
  openScreenshots(): Promise<string | null>;
  /** Give the AI something to do. An empty text takes the current goal away. */
  setGoal(goal: string): Promise<string | null>;
}

/** What the window may ask to see. */
export interface AppQueries {
  /** Newest first. */
  timeline(): Promise<TimelineEntry[]>;
  trace(id: string): Promise<DecisionTrace | null>;
}
