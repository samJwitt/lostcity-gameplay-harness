import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { GameBridge, SupervisorState } from '@harness/protocol';

const EVERY_MS = 60_000;
const DAY_MS = 24 * 3_600_000;

export interface ScreenshotOptions {
  bridge: Pick<GameBridge, 'screenshot'>;
  dir: string;
  keepDays: () => number;
  now?: () => number;
}

/** Saves one picture of the game a minute while the account is being played. */
export class Screenshots {
  last: number | null = null;
  readonly #o: ScreenshotOptions;
  #cleaned = '';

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
    if (this.#cleaned !== day) {
      this.#cleaned = day;
      await this.#clean(now);
    }
    return file;
  }

  /** Remove day folders past the limit. Anything not named like one is left alone. */
  async #clean(now: number): Promise<void> {
    const oldest = localTime(now - this.#o.keepDays() * DAY_MS).day;
    for (const name of await readdir(this.#o.dir)) {
      if (/^\d{4}-\d\d-\d\d$/.test(name) && name < oldest) {
        await rm(path.join(this.#o.dir, name), { recursive: true });
      }
    }
  }
}

function localTime(ms: number): { day: string; time: string } {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    day: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
    time: `${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`,
  };
}
