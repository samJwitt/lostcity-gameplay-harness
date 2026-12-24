import type { Action, GameBridge, GameEvent, Snapshot } from '@harness/protocol';
import { eventsBetween } from './events.ts';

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

export class NotPlaying extends Error {}

/** Acts through the bridge and watches what comes of it. */
export class Player {
  now: Snapshot | null = null;
  readonly #bridge: GameBridge;
  readonly #record: (entry: PlayerRecord) => void;
  readonly #signal: AbortSignal;

  constructor(
    bridge: GameBridge,
    signal: AbortSignal,
    record: (entry: PlayerRecord) => void = () => {},
  ) {
    this.#bridge = bridge;
    this.#signal = signal;
    this.#record = record;
  }

  /** Wait for the next tick. Returns what changed. */
  async next(): Promise<GameEvent[]> {
    if (this.#signal.aborted) throw new NotPlaying('Stopped.');
    const before = this.now;
    const after = await this.#bridge.snapshot();
    if (this.#signal.aborted) throw new NotPlaying('Stopped.');
    if (!after) throw new NotPlaying('The world is not loaded.');
    this.now = after;
    const events = before ? eventsBetween(before, after) : [];
    if (events.length > 0) this.#record({ events });
    return events;
  }

  /** Do something, then wait until it has finished, failed, or the game wants an answer. */
  async do(action: Action): Promise<Outcome> {
    if (!this.now) await this.next();
    this.#record({ snapshot: this.now!, action });
    const sent = await this.#bridge.act(action);
    const outcome = sent.ok
      ? await this.#watch(action)
      : {
          status: 'failed' as const,
          reason: [sent.detail, ...(sent.alternatives ?? [])].join(' '),
          events: [],
        };
    this.#record({ outcome });
    return outcome;
  }

  async #watch(action: Action): Promise<Outcome> {
    const events: GameEvent[] = [];
    const first = this.now!;
    let effect = false;
    let still = 0;
    for (let tick = 1; tick <= LONGEST_TICKS; tick++) {
      const before = this.now!;
      const news = await this.next();
      const now = this.now!;
      events.push(...news);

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

      // A step or two can start and end between two looks.
      const moved = now.me.x !== before.me.x || now.me.z !== before.me.z;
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

const same = (a: Snapshot, b: Snapshot) =>
  JSON.stringify(a.dialogue) === JSON.stringify(b.dialogue);
