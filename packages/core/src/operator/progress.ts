import type { Snapshot } from '@harness/protocol';
import { carried } from '../player.ts';
import type { QuestMemory } from '../quests/guide.ts';
import { together } from '../recipes.ts';
import { inEvent } from '../random-events.ts';
import { isPest } from '../threats.ts';

/** A look that comes later than this after the one before says nothing about the time between. */
const LONGEST_STEP_MS = 5_000;
const MOST_TALK = 2_000;
/** What a random event gives comes a moment after it. */
const AFTER_EVENT_TICKS = 15;
/** The character may still be running from whoever chased it for this long. */
const AFTER_CHASE_TICKS = 50;

/**
 * Tells how long nothing has come of anything. What counts is experience, more of an item than
 * there ever was in the bag and the bank together, a part of the world not seen before, and
 * something not heard before from those the character talks to, and a step of a quest or a part of
 * one. What random events give, and where they take the character, does not count, because they
 * come whatever it does.
 */
export class Progress {
  #quietMs = 0;
  #at: number | null = null;
  #xp = -1;
  #most: Record<string, number> = {};
  #knowsBank = false;
  #eventAt = -Infinity;
  #chasedAt = -Infinity;
  readonly #places = new Set<string>();
  readonly #heard = new Set<string>();
  readonly #quests = new Set<string>();

  get quietMs(): number {
    return this.#quietMs;
  }

  /** Begin anew, for another objective. */
  reset(): void {
    this.#quietMs = 0;
    this.#at = null;
    this.#xp = -1;
    this.#most = {};
    this.#knowsBank = false;
    this.#places.clear();
    this.#heard.clear();
    this.#quests.clear();
  }

  /** The time that something else takes does not count against the objective. */
  pause(): void {
    this.#at = null;
  }

  /** Look at a new state. Returns for how long there has been no progress. */
  look(
    s: Snapshot,
    bank: Record<string, number> | null,
    now: number,
    quests: ReadonlyMap<string, QuestMemory> = new Map(),
  ): number {
    const passed = this.#at === null ? 0 : Math.min(LONGEST_STEP_MS, now - this.#at);
    this.#at = now;
    this.#quietMs = this.#isNew(s, bank, quests) ? 0 : this.#quietMs + passed;
    return this.#quietMs;
  }

  #isNew(
    s: Snapshot,
    bank: Record<string, number> | null,
    quests: ReadonlyMap<string, QuestMemory>,
  ): boolean {
    if (inEvent(s)) this.#eventAt = s.tick;
    if (s.npcs.some(isPest)) this.#chasedAt = s.tick;
    const isPast = (at: number, ticks: number) => s.tick - at > ticks || s.tick < at;
    const counts = isPast(this.#eventAt, AFTER_EVENT_TICKS);
    let is = false;
    const xp = Object.values(s.stats).reduce((n, stat) => n + stat.xp, 0);
    if (xp > this.#xp) [is, this.#xp] = [true, xp];

    // When the bank is opened for the first time, what it holds is not new.
    const firstBank = bank !== null && !this.#knowsBank;
    if (firstBank) this.#knowsBank = true;
    // While the bank is open, things are on their way between the two.
    if (!s.window || firstBank) {
      const has = together(carried(s), bank);
      for (const [name, n] of Object.entries(has)) {
        if (n <= (this.#most[name] ?? 0)) continue;
        this.#most[name] = n;
        is ||= counts && !firstBank;
      }
    }

    const place = `${s.me.x >> 6},${s.me.z >> 6},${s.me.level}`;
    if (!this.#places.has(place)) {
      this.#places.add(place);
      is ||= counts && isPast(this.#chasedAt, AFTER_CHASE_TICKS);
    }
    const talk = s.dialogue?.text.join(' ');
    if (talk && !this.#heard.has(talk) && this.#heard.size < MOST_TALK) {
      this.#heard.add(talk);
      is ||= counts;
    }
    for (const [key, { at, after, open }] of quests) {
      // Some steps are long, such as the levers of a cellar, so their parts count too.
      const stage = `${key} ${at} ${after.join()} ${open ? `${open.step} ${open.part}` : ''}`;
      if (this.#quests.has(stage)) continue;
      this.#quests.add(stage);
      is = true;
    }
    return is;
  }
}
