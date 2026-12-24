import type { Snapshot } from '@harness/protocol';
import { distance, isGathered, nearestPlace } from '../facts.ts';
import type { Death } from '../player.ts';
import type { SkillReport } from '../skills/runner.ts';
import { callText, type Fact, type Store } from '../store.ts';

interface Call {
  tool: string;
  args: Record<string, unknown>;
}

/** Something that was begun for a reason and has not been done yet. */
interface Unfinished extends Call {
  why: string;
  stopped: string;
  tries: number;
}

const KEY = 'unfinished';
/** What is worth coming back to. Single steps only make sense at the time. */
const LASTING = new Set(['bank', 'gather', 'fight', 'travel']);
/** Going somewhere is only a means, so doing one of these settles it. */
const PURPOSES = new Set(['bank', 'gather', 'fight']);
const MOST_UNFINISHED = 3;
const MOST_FACTS = 10;
const NEARBY = 120;
const DAY_MS = 24 * 3_600_000;
const FACT_DAYS = 30;

const about = ({ tool, args }: Call) => `${tool} ${String(args['resource'] ?? args['npc'] ?? '')}`;

/** What must not be forgotten: unfinished work, dangers and lessons. Outlasts a restart. */
export class Memory {
  readonly #store: Store;
  readonly #now: () => number;
  #unfinished: Unfinished[];

  constructor(store: Store, now: () => number) {
    this.#store = store;
    this.#now = now;
    this.#unfinished = JSON.parse(store.recall(KEY) ?? '[]') as Unfinished[];
  }

  #save(all: Unfinished[]): void {
    this.#unfinished = all.slice(-MOST_UNFINISHED);
    this.#store.keep(KEY, JSON.stringify(this.#unfinished));
  }

  /** The goal has gone, and with it all that was begun for it. */
  forgetWork(): void {
    this.#save([]);
  }

  /** Take note of how a skill ended. */
  ended(call: Call, report: SkillReport): void {
    for (const { name, level, x, z } of report.met ?? []) {
      this.#danger({ name, level }, { x, z }, `${name}, level ${level}, attacks`);
    }
    if (report.status === 'done') {
      this.#save(
        this.#unfinished.filter(
          (u) => about(u) !== about(call) && !(u.tool === 'travel' && PURPOSES.has(call.tool)),
        ),
      );
    } else if (report.status !== 'blocked') {
      this.stopped(call, report.reason);
    }
  }

  /** Something was begun, and stopped before it was done. */
  stopped(call: Call, reason: string): void {
    if (!LASTING.has(call.tool)) return;
    const before = this.#unfinished.find((u) => about(u) === about(call));
    this.#save([
      ...this.#unfinished.filter((u) => u !== before && u.tool !== 'travel'),
      {
        tool: call.tool,
        args: call.args,
        why: before?.why ?? String(call.args['why'] ?? ''),
        stopped: reason,
        tries: (before?.tries ?? 0) + 1,
      },
    ]);
  }

  died({ x, z, by }: Death): void {
    if (by)
      this.#danger(by, { x, z }, `The character was KILLED by ${by.name}, level ${by.level},`);
  }

  #danger(who: { name: string; level: number }, at: { x: number; z: number }, what: string): void {
    // To the nearest ten tiles, so that one creature does not make a fact for every step.
    const [x, z] = [Math.round(at.x / 10) * 10, Math.round(at.z / 10) * 10];
    const place = nearestPlace(at);
    const near =
      place && distance(place, at) <= 60
        ? `, ${distance(place, { x, z })} tiles from ${place.name}`
        : '';
    this.#store.addFact({
      kind: 'danger',
      about: who.name,
      text: `${what} near ${x},${z}${near}`,
      x,
      z,
    });
  }

  learn(text: string, subject: string): void {
    this.#store.addFact({ kind: 'lesson', about: subject, text, x: null, z: null });
  }

  /** What to put before the model with every state. */
  lines(s: Snapshot, objective: string): string[] {
    const open = this.#unfinished.filter(
      // Nothing is left to bank if it was lost or dropped.
      (u) => u.tool !== 'bank' || s.inventory.some(isGathered),
    );
    return [
      ...open.map(
        (u) =>
          `UNFINISHED ${callText(u.tool, u.args)} ("${u.why}") · stopped: ${u.stopped} · tried ${u.tries === 1 ? 'once' : `${u.tries} times`}`,
      ),
      ...this.#facts(s, objective).map(
        (f) => `REMEMBER ${f.text}${f.times > 1 ? ` (${f.times} times)` : ''}`,
      ),
    ];
  }

  /** Those that matter here and now: nearby, or about something in view or in the goal. */
  #facts(s: Snapshot, objective: string): Fact[] {
    const now =
      `${objective} ${s.npcs.map((n) => n.name).join(' ')} ${nearestPlace(s.me)?.name} ${s.inventory.map((i) => i.name).join(' ')}`.toLowerCase();
    const fits = (f: Fact) =>
      f.x !== null && f.z !== null
        ? distance({ x: f.x, z: f.z }, s.me) <= NEARBY
        : f.about
            .toLowerCase()
            .split(/[^a-z]+/)
            .some((word) => word.length > 2 && now.includes(word.replace(/s$/, '')));
    return this.#store
      .facts(this.#now() - FACT_DAYS * DAY_MS)
      .filter(fits)
      .slice(0, MOST_FACTS);
  }
}
