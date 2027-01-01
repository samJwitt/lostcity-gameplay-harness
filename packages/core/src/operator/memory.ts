import { aboveGround, isUnderground } from '@harness/protocol';
import type { Lesson, Snapshot } from '@harness/protocol';
import { distance, findResource, isGathered, nearestPlace } from '../facts.ts';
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
const RUNNING = 'running';
/** Work towards a level, which ends in the right place however often it was stopped. */
const TRAINS = ['gather', 'make', 'fight', 'thieve', 'agility', 'pray', 'train'];
/** What is worth coming back to. Single steps only make sense at the time. */
const LASTING = new Set([...TRAINS, 'bank', 'cast', 'travel', 'quest_step', 'clue']);
/** Going somewhere is only a means, so doing one of these settles it. */
const PURPOSES = new Set([...TRAINS, 'bank', 'cast', 'quest_step', 'clue']);
const MOST_UNFINISHED = 3;
const MOST_FACTS = 10;
const NEARBY = 120;
const DAY_MS = 24 * 3_600_000;
const FACT_DAYS = 30;

const ABOUT = ['resource', 'product', 'npc', 'quest', 'course', 'bones', 'spell', 'method'];
/** What is stolen from, and what it is that a job is about, whatever else it is told. */
const about = ({ tool, args }: Call) => {
  const key = tool === 'thieve' ? 'target' : ABOUT.find((name) => name in args);
  return `${tool} ${String(args[key ?? ''] ?? '')}`;
};

/** Whether a job is the same work as another, however long and with whatever food. */
export function isSameWork(a: Call, b: Call): boolean {
  const how = ({ args }: Call) => [args['style'], args['spell'], args['skill']].join();
  const [here, there] = [a.args['area'] ?? null, b.args['area'] ?? null];
  const isThere = here === null || there === null || here === there;
  return about(a).toLowerCase() === about(b).toLowerCase() && how(a) === how(b) && isThere;
}

/** Whether one fight is to do otherwise with what is left lying, or with its prayers. */
export function fightsOtherwise(a: Call, b: Call): boolean {
  const how = ({ args }: Call) => {
    const loot = (args['loot'] ?? []) as string[];
    const prayers = (args['prayers'] ?? []) as string[];
    const sorted = (all: string[]) => all.map((name) => name.toLowerCase()).sort();
    return `${args['meals'] ?? ''} ${args['bury'] ?? false} ${sorted(loot)} ${sorted(prayers)} ${args['prayer_doses'] ?? 0}`;
  };
  return a.tool === 'fight' && b.tool === 'fight' && how(a) !== how(b);
}

/** The level that a job is to reach, if any. */
const levelOf = ({ args }: Call) =>
  (args['until'] as { level?: number | null } | undefined)?.level ??
  (args['level'] as number | null | undefined) ??
  null;

/** What must not be forgotten: unfinished work, dangers and lessons. Outlasts a restart. */
export class Memory {
  readonly #store: Store;
  readonly #now: () => number;
  #unfinished: Unfinished[];
  #bank: Record<string, number> | null;

  constructor(store: Store, now: () => number) {
    this.#store = store;
    this.#now = now;
    this.#bank = store.bank?.items ?? null;
    this.#unfinished = JSON.parse(store.recall(KEY) ?? '[]') as Unfinished[];
  }

  /** What the bank held when it was last open. */
  get bank(): Record<string, number> | null {
    return this.#bank;
  }

  set bank(holds: Record<string, number> | null) {
    if (!holds || JSON.stringify(holds) === JSON.stringify(this.#bank)) return;
    this.#bank = holds;
    this.#store.saveBank(holds);
  }

  #save(all: Unfinished[]): void {
    this.#unfinished = all.slice(-MOST_UNFINISHED);
    this.#store.keep(KEY, JSON.stringify(this.#unfinished));
  }

  /** The goal has gone, and with it all that was begun for it. */
  forgetWork(): void {
    this.#save([]);
    this.leave(null);
  }

  /** Take note of how a skill ended. */
  ended(call: Call, report: SkillReport): void {
    for (const { name, level, x, z } of report.met ?? []) {
      this.#danger({ name, level }, { x, z }, `${name}, level ${level}, attacks`);
    }
    if (report.status === 'done') {
      this.#save(
        this.#unfinished.filter(
          (u) =>
            (about(u) !== about(call) || (levelOf(u) !== null && levelOf(call) === null)) &&
            !(u.tool === 'travel' && PURPOSES.has(call.tool)),
        ),
      );
    } else if (report.status !== 'blocked') {
      this.stopped(call, report.reason);
    } else if (call.tool !== 'bank') {
      // It cannot be done so, and the model has been told why.
      this.#save(this.#unfinished.filter((u) => about(u) !== about(call)));
    }
  }

  /** Play ends in the middle of this, or between two skills. */
  leave(call: Call | null): void {
    this.#store.keep(RUNNING, JSON.stringify(call && { tool: call.tool, args: call.args }));
  }

  /**
   * What to go straight on with when play begins again, once. Only work towards a level, a quest
   * or the end of a treasure trail: it ends in the right place however often it was stopped.
   */
  resume(): Call | null {
    const call = JSON.parse(this.#store.recall(RUNNING) ?? 'null') as Call | null;
    this.leave(null);
    if (call?.tool === 'quest_step' || call?.tool === 'clue') return call;
    if (!call || !TRAINS.includes(call.tool)) return null;
    return levelOf(call) === null ? null : call;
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
    const place = nearestPlace(aboveGround(at));
    const near =
      place && distance(place, aboveGround(at)) <= 60
        ? `, ${isUnderground(at) ? 'underground, ' : ''}${distance(place, aboveGround({ x, z }))} tiles from ${place.name}`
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

  /** What the model has noted and may still be reminded of. */
  get lessons(): Lesson[] {
    return this.#store.lessons(this.#now() - FACT_DAYS * DAY_MS);
  }

  /** What to put before the model with every state. */
  lines(s: Snapshot, objective: string): string[] {
    const open = this.#unfinished.filter((u) => {
      // Nothing is left to bank if it was lost or dropped.
      if (u.tool === 'bank') return s.inventory.some(isGathered);
      const skill = findResource(String(u.args['resource']))?.skill;
      const level = levelOf(u);
      return !skill || !level || (s.stats[skill]?.level ?? 1) < level;
    });
    const bank = Object.entries(this.bank ?? {}).map(([name, n]) =>
      n > 1 ? `${name}×${n}` : name,
    );
    return [
      this.bank
        ? `BANK ${bank.join(', ') || 'empty'}`
        : 'BANK not opened yet, so what it holds is not known',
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
      `${objective} ${s.npcs.map((n) => n.name).join(' ')} ${nearestPlace(aboveGround(s.me))?.name} ${s.inventory.map((i) => i.name).join(' ')}`.toLowerCase();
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
