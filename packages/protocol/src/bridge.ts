import type { ActResult, Action, Snapshot, Stat } from './snapshot.ts';

/** What the harness reads from the game page about once a second. */
export interface ClientStatus {
  /** The client has loaded and its main loop runs. */
  ready: boolean;
  /** Something is wrong that a reload may not fix, such as a missing client field. */
  fault: string | null;
  /** Progress of the first download of game files; null once it is done. */
  downloading: string | null;
  loopCycle: number;
  /** Game loop steps per second over the last seconds; the design rate is 50. */
  loopHz: number | null;
  /** Frames drawn per second. Drops first when the page is throttled. */
  drawHz: number | null;
  ingame: boolean;
  /** The world around the character has loaded. */
  sceneReady: boolean;
  /** A login started by the harness is under way. */
  loginBusy: boolean;
  /** The client lost its connection and is trying to get it back by itself. */
  reconnecting: boolean;
  /** Text on the login screen. */
  loginMessage: string;
  /** Levels and experience, for the owner to see. Null outside the game. */
  stats: { combatLevel: number; skills: Record<string, Stat> } | null;
}

/** A place in the world, with the name that goes on a picture. */
export interface Mark {
  id: string;
  x: number;
  z: number;
}

/** What the owner can have drawn over the game. */
export interface Overlay {
  /** The way ahead, step by step. */
  route: { x: number; z: number }[];
  /** What the character is after. */
  target: { name: string; x: number; z: number } | null;
}

/** All access to the running game goes through this. */
export interface GameBridge {
  status(): Promise<ClientStatus>;
  /** Start logging in. The outcome shows in status(). */
  login(name: string, password: string): Promise<void>;
  /** Press the game's own logout button. */
  logout(): Promise<void>;
  /** Let the owner's mouse and keyboard through to the game, or block them. */
  setOwnerControl(on: boolean): Promise<void>;
  /** The game canvas as a WebP image. */
  screenshot(): Promise<Uint8Array>;
  /**
   * The game canvas as a PNG in a data URL, for the model to look at, with a label on each of
   * these places that is in view. Null if there is no picture.
   */
  picture(marks: Mark[]): Promise<string | null>;
  /**
   * The state after the next burst of data from the server, once it has settled.
   * Null while the world is not loaded.
   */
  snapshot(): Promise<Snapshot | null>;
  /** Do one thing in the game. Success means it was sent, not that it worked. */
  act(action: Action): Promise<ActResult>;
  /** Load the game page again. */
  reload(): Promise<void>;
}
