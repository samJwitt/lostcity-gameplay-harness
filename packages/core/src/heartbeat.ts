import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

/** One line a minute, enough to judge a long unattended run. Holds no names or chat. */
export interface Beat {
  /** Start of the minute, in milliseconds. */
  at: number;
  state: string;
  /** Logged in for the whole minute. */
  ingame: boolean;
  lowestLoopHz: number | null;
  lowestDrawHz: number | null;
  windowHidden: boolean;
  screenLocked: boolean;
  reconnects: number;
  memoryMb: number | null;
}

export type Sample = Omit<Beat, 'at' | 'lowestLoopHz' | 'lowestDrawHz'> & {
  loopHz: number | null;
  drawHz: number | null;
};

const lower = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.min(a, b);

export class Heartbeat {
  readonly #file: string;
  readonly #now: () => number;
  #beat: Beat | null = null;

  constructor(file: string, now: () => number = Date.now) {
    this.#file = file;
    this.#now = now;
  }

  /** Call about once a second. */
  async tick(s: Sample): Promise<void> {
    const at = Math.floor(this.#now() / 60_000) * 60_000;
    const old = this.#beat;
    if (old?.at === at) {
      this.#beat = {
        at,
        state: s.state,
        ingame: old.ingame && s.ingame,
        lowestLoopHz: lower(old.lowestLoopHz, s.loopHz),
        lowestDrawHz: lower(old.lowestDrawHz, s.drawHz),
        windowHidden: old.windowHidden && s.windowHidden,
        screenLocked: old.screenLocked && s.screenLocked,
        reconnects: s.reconnects,
        memoryMb: s.memoryMb,
      };
      return;
    }
    const { loopHz, drawHz, ...rest } = s;
    this.#beat = { at, ...rest, lowestLoopHz: loopHz, lowestDrawHz: drawHz };
    if (old) {
      await mkdir(path.dirname(this.#file), { recursive: true });
      await appendFile(this.#file, `${JSON.stringify(old)}\n`);
    }
  }
}

export interface SoakReport {
  minutes: number;
  from: number | null;
  lowestLoopHz: number | null;
  lowestDrawHz: number | null;
  passed: boolean;
}

/**
 * Milestone M1: the longest run of whole minutes logged in with the window closed and the
 * screen locked. It passes when that is long enough, with the loop above 45 Hz throughout.
 */
export function soakReport(beats: Beat[], minutesNeeded: number): SoakReport {
  let best: Beat[] = [];
  let run: Beat[] = [];
  for (const beat of beats) {
    const last = run.at(-1);
    const good = beat.ingame && beat.windowHidden && beat.screenLocked;
    if (!good) run = [];
    else if (last && beat.at - last.at === 60_000 && beat.reconnects === last.reconnects) {
      run.push(beat);
    } else run = [beat];
    if (run.length > best.length) best = [...run];
  }
  const lowest = best.reduce<number | null>((n, b) => lower(n, b.lowestLoopHz), null);
  return {
    minutes: best.length,
    from: best[0]?.at ?? null,
    lowestLoopHz: lowest,
    lowestDrawHz: best.reduce<number | null>((n, b) => lower(n, b.lowestDrawHz), null),
    passed: best.length >= minutesNeeded && lowest !== null && lowest > 45,
  };
}
