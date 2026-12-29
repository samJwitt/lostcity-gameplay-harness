import type {
  ItemSlot,
  Action,
  GameBridge,
  GameEvent,
  Mark,
  Overlay,
  Snapshot,
  World,
} from '@harness/protocol';
import { eventsBetween } from './events.ts';
import { isFood } from './facts.ts';
import { forbidden } from './guardrails.ts';
import type { QuestMemory } from './quests/guide.ts';
import type { SkillReport } from './skills/runner.ts';
import { Surplus } from './surplus.ts';
import { isAttacker } from './threats.ts';

export interface Outcome {
  status: 'ok' | 'failed' | 'timeout';
  reason: string;
  events: GameEvent[];
}

export interface PlayerRecord {
  /** The state before an action, or when something new showed. */
  snapshot?: Snapshot;
  action?: Action;
  outcome?: Outcome;
  events?: GameEvent[];
}

/** The game has said no. */
const refusal =
  /can't reach that|nothing interesting happens|you can't |you cannot |not enough|you need |don't have/i;
/** An action that shows no effect after this many ticks has not worked. */
const NO_EFFECT_TICKS = 6;
/** Long jobs, such as cutting a tree, end when the character has been still for this long. */
const STILL_TICKS = 3;
const LONGEST_TICKS = 100;
/**
 * After something was made or used up, the game often holds the character for a moment, and drops
 * what it is asked to do meanwhile without a word. For so long after it, what brings no answer is
 * asked again at every tick. While the game holds the character, asking again changes nothing.
 */
const HELD_TICKS = 5;
/** Recording the whole state at every action would fill the disk during long jobs. */
const SNAPSHOT_EVERY_TICKS = 50;
/** Whoever has not attacked for longer than this has not killed the character either. */
const KILLER_TICKS = 10;

/** What the bridge says while the owner has the character. */
const OWNER_PLAYS = 'The owner is playing.';

/** The reason given when a reflex got in between. The action may have to be done again. */
export const DISTURBED = 'Something else came first.';

/** More steps than this are never in view. */
const MOST_ROUTE = 100;

/** Longer than this without a world is no loading any more. */
const LOADING_MS = 20_000;

/** A door or ladder that did not work is left alone for five minutes. */
const SHUT_TICKS = 500;

export const STOPPED = 'Play was stopped or handed over.';

/** `report` is what had come of the skill that this ended. */
export class NotPlaying extends Error {
  report: SkillReport | null = null;
}

/** Ends whatever goes on, however deep inside a reflex. */
export class Died extends Error {}

export interface Death {
  x: number;
  z: number;
  level: number;
  at: number;
  /** Who attacked last, or null if that was too long ago to be the cause, as with poison. */
  by: { name: string; level: number } | null;
  /** Everything carried and worn at the time. */
  had: Record<string, number>;
}

export const carried = (s: Snapshot) => {
  const all: Record<string, number> = {};
  for (const i of [...s.inventory, ...s.worn]) all[i.name] = (all[i.name] ?? 0) + i.count;
  return all;
};

/** Looks at every new state, and may act on it or throw to end the current skill. */
export type Guard = (s: Snapshot, news: GameEvent[]) => Promise<void>;

/** Ends the watching of an action early, by giving a reason. */
export type Until = (s: Snapshot, news: GameEvent[]) => string | null;

/** Acts through the bridge and watches what comes of it. */
export class Player {
  now: Snapshot | null = null;
  guard: Guard | null = null;
  /** Told of every new state, whatever goes on. */
  watch: ((s: Snapshot, news: GameEvent[]) => void) | null = null;
  /** The same, for the quest that a step was last done of, in between its steps too. */
  listen: ((s: Snapshot) => void) | null = null;
  /** Set by the guard when it has done something that ends what the character was doing. */
  disturbed = false;
  /** Set when the character dies, until someone has dealt with it. */
  death: Death | null = null;
  /** Only an objective that asks for it leads into the Wilderness. */
  mayEnterWilderness = false;
  /** The tick at which poison last hurt the character, or null if it is not poisoned. */
  poisoned: number | null = null;
  /** Strange plants in view: since when, and when they were last tried. Outlasts a skill. */
  readonly plants = new Map<string, { since: number; asked: number }>();
  /** What the model was warned of. If it asks for the same again, it gets it. */
  told = new Set<string>();
  /** What fights have cost in hitpoints that food had to make up for, and slots of loot, by who. */
  readonly loads = new Map<string, { hitpoints: number; slots: number }>();
  /** What no bank takes, as far as it is known. */
  readonly unbankable = new Set(['Lamp']);
  /** What nobody needs and yet could not be dropped, so that it is not tried forever. */
  readonly undroppable = new Set<string>();
  /** What a genie's lamp in the bag is to train, or null if nobody has said so. */
  lampFor: string | null = null;
  /** What the bank held when it was last open, or null if that is not known. */
  bank: Record<string, number> | null = null;
  /** What the rest of the objective still takes, as far as that can be reckoned. */
  needs: Record<string, number> = {};
  /** What shops still have of what was sold to them. */
  surplus = new Surplus();
  /** What is remembered of each quest, by its key. */
  readonly quests = new Map<string, QuestMemory>();
  /** How far each quest had come when its journal was last read, by its name. */
  readonly stages: Record<string, number> = {};
  /**
   * The clue scroll that was last worked on, and which of its steps are done. And what was worn and
   * went to the bank for a clue where nobody gets with weapons and armour.
   */
  readonly trail: { item: string | null; after: string[]; laid?: string[] | undefined } = {
    item: null,
    after: [],
  };
  /** What a quest needs, such as a cabbage. It is not eaten. */
  kept: ReadonlySet<string> = new Set();
  /** What was put on because a quest asked for it. */
  readonly meant = new Set<string>();
  /** What was in the bag when something else was put on in its place. It stays off by itself. */
  readonly passed = new Set<string>();
  /** Whether the character strikes back by itself when it is attacked, as it does at first. */
  strikesBack = true;
  /** The way that is being walked, for the owner to see. */
  route: Overlay['route'] = [];
  #target: { id: string; name: string; x: number; z: number } | null = null;
  /** What did not work on the way somewhere, by `spotKey`, and until which tick to remember it. */
  readonly #shut = new Map<string, number>();
  #attacker: { name: string; level: number; tick: number } | null = null;
  readonly #bridge: GameBridge;
  readonly #record: (entry: PlayerRecord) => void;
  readonly #signal: AbortSignal;
  readonly #world: () => World | null;
  #guarding = false;
  #recordedAt = -Infinity;
  #recordNext = true;
  /** The tick at which something last came of what the character does. */
  #cameAt = -Infinity;

  /** Something in the bag that may be eaten. */
  readonly isMeal = (i: ItemSlot): boolean => isFood(i) && !this.kept.has(i.name);

  constructor(
    bridge: GameBridge,
    signal: AbortSignal,
    record: (entry: PlayerRecord) => void = () => {},
    world: () => World | null = () => null,
  ) {
    this.#bridge = bridge;
    this.#signal = signal;
    this.#record = record;
    this.#world = world;
  }

  /** What is known about the world. It may come later, because it has to be built first. */
  get world(): World | null {
    return this.#world();
  }

  /** The doors, ladders and tiles to leave alone for now. */
  get shut(): ReadonlySet<string> {
    for (const [key, until] of this.#shut) if (this.now!.tick >= until) this.#shut.delete(key);
    return new Set(this.#shut.keys());
  }

  markShut(key: string): void {
    this.#shut.set(key, this.now!.tick + SHUT_TICKS);
  }

  /** Everything may be tried again. */
  forgetShut(): void {
    this.#shut.clear();
  }

  /** The current state, read if there is none yet. */
  async state(): Promise<Snapshot> {
    if (!this.now) await this.next();
    return this.now!;
  }

  /** Wait for the next tick. Returns what changed. */
  async next(): Promise<GameEvent[]> {
    if (this.#signal.aborted) throw new NotPlaying('Stopped.');
    const before = this.now;
    let after = await this.#bridge.snapshot();
    // Crossing into another part of the world, the game shows "Loading" for a moment.
    const since = Date.now();
    while (!after && !this.#signal.aborted && Date.now() - since < LOADING_MS) {
      await new Promise((done) => setTimeout(done, 50));
      after = await this.#bridge.snapshot();
    }
    if (this.#signal.aborted) throw new NotPlaying('Stopped.');
    if (!after) throw new NotPlaying('The world is not loaded.');
    if (after.quests) after.quests.at = this.stages;
    this.now = after;
    const events = before ? eventsBetween(before, after) : [];
    this.watch?.(after, events);
    this.listen?.(after);
    if (events.length > 0) this.#record({ events });
    if (events.some(isResult)) this.#cameAt = after.tick;
    const attackers = after.npcs.filter(isAttacker);
    const worst = attackers.sort((a, b) => b.level - a.level)[0];
    if (worst) this.#attacker = { name: worst.name, level: worst.level, tick: after.tick };
    if (before && events.some((e) => e.type === 'died')) {
      const { x, z, level } = before.me;
      const last = this.#attacker;
      const isKiller = last !== null && after.tick - last.tick <= KILLER_TICKS;
      const by = isKiller ? { name: last.name, level: last.level } : null;
      this.death = { x, z, level, at: Date.now(), by, had: carried(before) };
      this.#attacker = null;
      this.poisoned = null;
      if (this.guard) throw new Died('The character died.');
    }
    if (this.guard && !this.#guarding) {
      this.#guarding = true;
      try {
        await this.guard(after, events);
      } finally {
        this.#guarding = false;
      }
    }
    return events;
  }

  /** What to show the owner over the game. */
  get overlay(): Overlay {
    // Characters move.
    const target = this.now?.npcs.find((n) => n.id === this.#target?.id) ?? this.#target;
    return {
      route: this.route.slice(0, MOST_ROUTE).map(({ x, z }) => ({ x, z })),
      target: target && { name: target.name, x: target.x, z: target.z },
    };
  }

  /** Nothing is being done any more. */
  clearOverlay(): void {
    this.route = [];
    this.#target = null;
  }

  /** The game as a PNG in a data URL, with these labels on it. Null if there is no picture. */
  picture(marks: Mark[]): Promise<string | null> {
    return this.#bridge.picture(marks);
  }

  /** Do something without waiting for the outcome. Returns why it was refused, if it was. */
  async send(action: Action): Promise<string | null> {
    const s = await this.state();
    const no = forbidden(action, s, this.world);
    if (no) return no;
    const full =
      this.#recordNext || s.tutorial !== null || s.tick - this.#recordedAt >= SNAPSHOT_EVERY_TICKS;
    if (full) this.#recordedAt = s.tick;
    this.#recordNext = false;
    this.#record(full ? { snapshot: s, action } : { action });
    if ('target' in action) {
      const all = [...s.npcs, ...s.scenery, ...s.ground];
      this.#target = all.find((t) => t.id === action.target) ?? null;
    }
    const sent = await this.#bridge.act(action);
    if (this.#signal.aborted) throw new NotPlaying('Stopped.');
    // Nothing can be done until the owner hands the character back.
    if (!sent.ok && sent.detail === OWNER_PLAYS) throw new NotPlaying(OWNER_PLAYS);
    return sent.ok ? null : [sent.detail, ...(sent.alternatives ?? [])].join(' ');
  }

  /** Do something, then wait until it has finished, failed, or the game wants an answer. */
  async do(action: Action, until: Until = () => null): Promise<Outcome> {
    if (!this.#guarding) this.disturbed = false;
    const refused = await this.send(action);
    const outcome: Outcome =
      refused === null
        ? await this.#watch(action, until)
        : { status: 'failed', reason: refused, events: [] };
    this.#recordNext = outcome.status !== 'ok';
    this.#record({ outcome });
    return outcome;
  }

  async #watch(action: Action, until: Until): Promise<Outcome> {
    const events: GameEvent[] = [];
    const first = this.now!;
    const cameAt = this.#cameAt;
    let isHeard = !mayBeDropped(action);
    let effect = false;
    let still = 0;
    for (let tick = 1; tick <= LONGEST_TICKS; tick++) {
      const before = this.now!;
      const news = await this.next();
      const now = this.now!;
      events.push(...news);

      if (this.disturbed) {
        this.disturbed = false;
        return { status: 'ok', reason: DISTURBED, events };
      }
      const enough = until(now, news);
      if (enough !== null) return { status: 'ok', reason: enough, events };
      // Whoever is attacked fights on by itself, so it would not come to rest.
      const isOn = ({ ground }: Snapshot) =>
        'target' in action && ground.some((g) => g.id === action.target);
      if (isOn(before) && !isOn(now)) return { status: 'ok', reason: 'It is gone.', events };
      const said = news.find((e) => e.type === 'message' && refusal.test(e.text));
      if (said?.type === 'message') return { status: 'failed', reason: said.text, events };

      // The game waits for the player, so there is nothing more to see here.
      const answered = action.do === 'continue' || action.do === 'choose';
      const talk = JSON.stringify(now.dialogue) !== JSON.stringify(before.dialogue);
      const open = now.dialogue && (now.dialogue.canContinue || now.dialogue.choices.length > 0);
      if (open && (talk || answered) && !same(now, first)) {
        return { status: 'ok', reason: 'Dialogue is open.', events };
      }
      if (now.asksAmount && !first.asksAmount) {
        return { status: 'ok', reason: 'The game asks for an amount.', events };
      }
      if (now.window && now.window.component !== first.window?.component) {
        return { status: 'ok', reason: 'A window opened.', events };
      }

      // What went before may still have something to say, so a message does not mean that this
      // was heard.
      isHeard ||= news.some(isResult) || isAnswered(action, first, now);
      if (!isHeard && now.tick - cameAt < HELD_TICKS) {
        const refused = await this.send(action);
        if (refused !== null) return { status: 'failed', reason: refused, events };
        [tick, still, effect] = [0, 0, false];
        continue;
      }

      // A step or two can start and end between two looks.
      const moved =
        now.me.x !== before.me.x || now.me.z !== before.me.z || now.me.level !== before.me.level;
      const busy = moved || now.me.moving || now.me.animating;
      const changed =
        news.length > 0 ||
        talk ||
        JSON.stringify([now.inventory, now.worn]) !==
          JSON.stringify([before.inventory, before.worn]) ||
        now.tab !== before.tab ||
        !now.window !== !before.window;
      effect ||= busy || changed;
      still = busy || changed ? 0 : still + 1;
      if (effect && still >= STILL_TICKS) return { status: 'ok', reason: '', events };
      if (!effect && tick >= NO_EFFECT_TICKS) {
        return { status: 'timeout', reason: 'Nothing happened.', events };
      }
    }
    return { status: 'timeout', reason: 'Still going on.', events };
  }
}

/** Whether something was made, used up or learnt. */
const isResult = ({ type }: GameEvent) =>
  type === 'item_gained' || type === 'item_lost' || type === 'xp';

/** What the game does not listen to while it holds the character. */
const mayBeDropped = ({ do: what }: Action) =>
  what === 'walk' || what === 'use' || what === 'interact' || what === 'cast';

/** Whether it shows that the game has heard what it was asked to do. */
function isAnswered(action: Action, first: Snapshot, now: Snapshot): boolean {
  const { me } = now;
  const seen = (s: Snapshot) => {
    const id = 'target' in action ? action.target : null;
    const it = [...s.npcs, ...s.scenery, ...s.ground].find((t) => t.id === id);
    return JSON.stringify([it?.name, it?.options, s.dialogue, s.window?.component, s.worn]);
  };
  return (
    me.moving ||
    me.x !== first.me.x ||
    me.z !== first.me.z ||
    me.level !== first.me.level ||
    // One that goes on belongs to what was made before. It came together with that, never later.
    (me.animating && !first.me.animating) ||
    me.target !== first.me.target ||
    now.asksAmount !== first.asksAmount ||
    seen(now) !== seen(first)
  );
}

const same = (a: Snapshot, b: Snapshot) =>
  JSON.stringify(a.dialogue) === JSON.stringify(b.dialogue);
