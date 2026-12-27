import type { Player } from '../player.ts';
import { callText } from '../store.ts';

export interface Call {
  id: number;
  tool: string;
  args: Record<string, unknown>;
  /** For a job chosen ahead: what must be so when its turn comes. */
  onlyIf: string | null;
}

/** More than this would be chosen on too old a state. */
export const MOST_AHEAD = 3;
/** Soon over, and with a result that is easy to foresee. Something can follow at once. */
const BRIEF = new Set([
  ...['travel', 'talk', 'choose', 'interact', 'use_item'],
  ...['bank', 'shop', 'equip', 'loot'],
]);

export const isBrief = (tool: string): boolean => BRIEF.has(tool);

/** What the model has chosen to do after the job that is running, in order. */
export class Ahead {
  jobs: Call[] = [];
  /** While the model is asked for one more. */
  asking: Promise<void> | null = null;
  /** The model wants to see first how these go. */
  enough = false;

  /** Whether one more job may be asked for. After a long one, that has time until it runs. */
  get canGrow(): boolean {
    const last = this.jobs.at(-1);
    return !this.enough && this.jobs.length < MOST_AHEAD && (!last || BRIEF.has(last.tool));
  }

  get hasRoom(): boolean {
    return !this.asking && this.canGrow;
  }

  take(): Call | null {
    const next = this.jobs.shift() ?? null;
    if (this.jobs.length === 0) this.enough = false;
    return next;
  }

  /** Forget them all. Returns what they were. */
  clear(): Call[] {
    const all = this.jobs;
    this.jobs = [];
    this.enough = false;
    return all;
  }

  /** For people to read. */
  get text(): string | null {
    return this.jobs.map((j) => callText(j.tool, j.args)).join(', then ') || null;
  }
}

/** What the player sees, for a picture with labels: the closest things that have an ID. */
export function marksNear({ now }: Player, most: number) {
  return [...now!.npcs, ...now!.scenery, ...now!.ground]
    .filter((t) => t.steps !== null)
    .sort((a, b) => (a.steps ?? 0) - (b.steps ?? 0))
    .slice(0, most)
    .map(({ id, name, x, z }) => ({ id, name, x, z }));
}
