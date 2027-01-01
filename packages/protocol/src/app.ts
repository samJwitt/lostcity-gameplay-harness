import type {
  ChatMessage,
  Lesson,
  DecisionTrace,
  ModelSummary,
  PlayState,
  ProgressView,
  TimelineEntry,
} from './play.ts';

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

/** What the owner can set, with what it is at first. */
export const defaultLimits = {
  /** Minutes without progress until the model is asked again. */
  askAgainMinutes: 5,
  /** Until it starts all over, without what it has tried. */
  startOverMinutes: 15,
  /** Until the goal rests. */
  restAfterMinutes: 30,
  restHours: 24,
  /** Days to keep what the model was told, screenshots and recordings. */
  keepTraceDays: 14,
  keepScreenshotDays: 14,
  keepRecordingDays: 7,
};
export type Limits = typeof defaultLimits;

/** Why these do not go together, or null if they do. */
export function limitsProblem(l: Limits): string | null {
  if (Object.values(l).some((n) => !Number.isInteger(n) || n < 1 || n > 1000)) {
    return 'Use whole numbers from 1 to 1000.';
  }
  return l.askAgainMinutes < l.startOverMinutes && l.startOverMinutes < l.restAfterMinutes
    ? null
    : 'Each step without progress has to come later than the one before.';
}

/** Everything the window shows. Never contains a password. */
export interface AppState {
  server: { address: string; checks: Check[] } | null;
  modelUrl: string;
  /** The model that was asked for. Empty for the first one that the server lists. */
  modelName: string;
  hasModelKey: boolean;
  /** What answers there, or null as long as nothing does. */
  modelInfo: { model: string; isTuned: boolean } | null;
  /** The login key of this server, if it has one of its own. */
  loginKey: { modulus: string; exponent: string } | null;
  /** Whether the app starts when the user logs in. Null if it cannot. */
  startAtLogin: boolean | null;
  /** Passwords are encrypted. A Linux without a keyring cannot do that. */
  encrypts: boolean;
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
  /** How the model server does, or null before it was asked anything. */
  model: ModelSummary | null;
  limits: Limits;
  /** Show the way and the target over the game. */
  overlay: boolean;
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
  /** The login key only for a server that has its own, or else empty. */
  setServer(address: string, modulus: string, exponent: string): Promise<string | null>;
  /** Without a key, the one saved for this address stays. */
  setModel(url: string, name: string, key: string): Promise<string | null>;
  setAccount(name: string, password: string): Promise<string | null>;
  createAccount(): Promise<string | null>;
  copyPassword(): Promise<string | null>;
  setMode(mode: Mode): Promise<string | null>;
  openScreenshots(): Promise<string | null>;
  /** Give the AI something to do. An empty text takes the current goal away. */
  setGoal(goal: string): Promise<string | null>;
  /** Do this after what the owner has asked for already, but before Qwen's own goals. */
  addGoal(goal: string): Promise<string | null>;
  /** Do this at once. What goes on now is put off, not given up. */
  doNow(goal: string): Promise<string | null>;
  moveGoal(id: number, way: 'up' | 'down'): Promise<string | null>;
  deleteGoal(id: number): Promise<string | null>;
  /** Say something to Qwen, which it reads before its next choice. */
  tell(text: string): Promise<string | null>;
  /** Qwen forgets what was said, or what it has noted. */
  deleteMessage(id: number): Promise<string | null>;
  deleteLesson(id: number): Promise<string | null>;
  /** The owner has looked at a proposed fix for a guide. */
  dropFix(id: number): Promise<string | null>;
  /** Answer something that the AI has asked. */
  answer(id: number, text: string): Promise<string | null>;
  setLimits(limits: Limits): Promise<string | null>;
  setOverlay(on: boolean): Promise<string | null>;
  setStartAtLogin(on: boolean): Promise<string | null>;
}

/** What the window may ask to see. */
export interface AppQueries {
  /** Newest first. */
  timeline(): Promise<TimelineEntry[]>;
  trace(id: string): Promise<DecisionTrace | null>;
  /** Null before the character has been in the game. */
  progress(): Promise<ProgressView | null>;
  /** Oldest first. */
  messages(): Promise<ChatMessage[]>;
  /** What Qwen has noted and is still reminded of, newest first. */
  lessons(): Promise<Lesson[]>;
}
