import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { learnHits, learnHunters, learnRecipes, learnResources } from '@harness/core';
import { Atlas, isCurrent, readGuides } from '@harness/knowledge';
import type { Check } from '@harness/protocol';
import pins from '../../../../game-version.json' with { type: 'json' };

const COMMIT = pins.sources['LostCityRS/Content'];
const RETRY_MS = 10 * 60_000;

/**
 * The knowledge pack. It is built once on this computer from the pinned game content, away from
 * the main process, because that takes some seconds. Until then the character plays without it.
 */
export class Knowledge {
  atlas: Atlas | null = null;
  #doing = 'Starting';
  #retry: NodeJS.Timeout | null = null;
  readonly #file: string;

  constructor(dir: string) {
    this.#file = path.join(dir, 'knowledge.sqlite');
  }

  get check(): Check {
    return {
      name: 'Knowledge',
      optional: true,
      ok: this.atlas !== null,
      detail: this.atlas ? 'Maps, routes and game facts are ready' : this.#doing,
    };
  }

  /** It is being built, and will be there in some minutes. */
  isComing = false;

  start(): void {
    if (this.#open()) return;
    this.isComing = true;
    const worker = new Worker(new URL('./knowledge-worker.js', import.meta.url), {
      workerData: { file: this.#file, commit: COMMIT },
    });
    let problem = '';
    worker.on('message', (text: string) => (this.#doing = text));
    worker.on('error', (error) => (problem = error instanceof Error ? error.message : 'unknown'));
    worker.on('exit', () => {
      this.isComing = false;
      if (this.#open()) return;
      this.#doing = `Could not be built, trying again in 10 minutes: ${problem}`;
      console.error(`Knowledge: ${problem}`);
      this.#retry = setTimeout(() => this.start(), RETRY_MS);
    });
  }

  #open(): boolean {
    if (!isCurrent(this.#file, COMMIT)) return false;
    this.atlas = new Atlas(this.#file, readGuides(path.join(import.meta.dirname, 'guides')));
    learnHunters(this.atlas.hunters);
    learnHits(this.atlas.hits);
    learnResources(this.atlas.resources);
    learnRecipes(this.atlas.recipes);
    return true;
  }

  close(): void {
    if (this.#retry) clearTimeout(this.#retry);
    this.atlas?.close();
    this.atlas = null;
  }
}
