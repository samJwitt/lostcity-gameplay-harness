import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { GameBridge, SupervisorState } from '@harness/protocol';
import { localDay } from './clean-up.ts';

const EVERY_MS = 60_000;

export interface ScreenshotOptions {
  bridge: Pick<GameBridge, 'screenshot'>;
  dir: string;
  now?: () => number;
}

/** Saves one picture of the game a minute while the account is being played. */
export class Screenshots {
  last: number | null = null;
  readonly #o: ScreenshotOptions;

  constructor(options: ScreenshotOptions) {
    this.#o = options;
  }

  /** Call about once a second. Returns the file it wrote, if any. */
  async tick(state: SupervisorState, sceneReady: boolean): Promise<string | null> {
    const now = (this.#o.now ?? Date.now)();
    if (!sceneReady || (state !== 'playing' && state !== 'owner_control')) return null;
    if (this.last !== null && now - this.last < EVERY_MS) return null;
    this.last = now;

    const { day, time } = localTime(now);
    const folder = path.join(this.#o.dir, day);
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, `${time}.webp`);
    await writeFile(file, await this.#o.bridge.screenshot());
    return file;
  }
}

function localTime(ms: number): { day: string; time: string } {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    day: localDay(ms),
    time: `${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`,
  };
}
