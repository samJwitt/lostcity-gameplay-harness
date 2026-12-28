import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { PlayerRecord } from './player.ts';

/**
 * Writes what the character saw and did, one JSON object a line and one file a day.
 * For making test fixtures. The files hold names, so they stay on this computer.
 */
export class Recorder {
  readonly #dir: string;
  readonly #now: () => number;
  #writing: Promise<void> = Promise.resolve();
  #day = '';

  constructor(dir: string, now: () => number = Date.now) {
    this.#dir = dir;
    this.#now = now;
  }

  readonly add = (entry: PlayerRecord): void => {
    const at = this.#now();
    const line = `${JSON.stringify({ at, ...entry })}\n`;
    this.#writing = this.#writing
      .then(() => this.#write(at, line))
      .catch((error: unknown) => console.error('Recording failed:', error));
  };

  /** Resolves when everything so far is on disk. */
  done(): Promise<void> {
    return this.#writing;
  }

  async #write(at: number, line: string): Promise<void> {
    const day = new Date(at).toISOString().slice(0, 10);
    if (day !== this.#day) {
      await mkdir(this.#dir, { recursive: true });
      this.#day = day;
    }
    await appendFile(path.join(this.#dir, `${day}.jsonl`), line);
  }
}
