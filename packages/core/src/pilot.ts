import type { Action, GameBridge, Overlay, Snapshot, World } from '@harness/protocol';
import type { Operator } from './operator/operator.ts';
import { NotPlaying, Player, type PlayerRecord } from './player.ts';
import { retreat } from './skills/retreat.ts';
import { doorTowards, tutorialStep, type Step } from './tutorial.ts';

/** Something to play before the operator does. */
export interface Trial {
  readonly activity: string | null;
  play(player: Player, sleep: (ms: number) => Promise<void>): Promise<void>;
}

export interface PilotOptions {
  bridge: GameBridge;
  /** Plays on after Tutorial Island. Without one, the character then stands still. */
  operator?: Operator;
  /** A test to do before the operator plays. */
  trial?: Trial;
  record?: (entry: PlayerRecord) => void;
  /** What is known about the world, once it is. */
  world?: () => World | null;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/** Give up waiting after this many ticks in which nothing at all happens. */
const IDLE_TICKS = 15;
/** An instruction that is not understood may just be about to change. */
const PUZZLED_TICKS = 10;
const TRIES_BEFORE_MOVING = 4;
const TRIES_BEFORE_SLOWING = 20;
const SLOW_MS = 30_000;
const STEP_ASIDE = 'Step aside and try again';
const ERROR_MS = 5_000;

/** What shows that the character is getting somewhere. */
const progress = (s: Snapshot) =>
  JSON.stringify([
    s.tutorial,
    s.dialogue,
    s.window?.component,
    s.tab,
    s.inventory,
    s.worn,
    Object.values(s.stats).map((stat) => stat.xp),
  ]);

/** Plays while the character is the harness's to play: Tutorial Island, then the operator. */
export class Pilot {
  #activity: string | null = null;
  finished = false;
  /** The character is where it can be left alone. Only looked for when it is about to leave. */
  safe = false;
  #leaving = false;
  readonly #o: PilotOptions;
  #abort: AbortController | null = null;
  #playing: Promise<void> = Promise.resolve();
  #player: Player | null = null;

  constructor(options: PilotOptions) {
    this.#o = options;
  }

  /** What it is doing, in plain words. */
  get activity(): string | null {
    return this.#activity ?? this.#o.trial?.activity ?? null;
  }

  /** The way and the target, or null while nobody plays. */
  get overlay(): Overlay | null {
    return this.#abort && this.#player ? this.#player.overlay : null;
  }

  /**
   * Call about once a second with whether it may play now, and whether it should rather go
   * somewhere safe, because the character is about to log out. Between two parts of the world the
   * game loads for a moment. Nothing begins then, but what goes on is not stopped: it waits.
   */
  tick(mayPlay: boolean, leaving = false, isLoaded = true): void {
    if (leaving !== this.#leaving) {
      this.#leaving = leaving;
      this.safe = false;
      this.#abort?.abort();
      this.#abort = null;
      this.finished = false;
    }
    if (!mayPlay) {
      this.#abort?.abort();
      this.#abort = null;
      this.#activity = null;
      // Someone else has the character now, so look again afterwards.
      this.finished = false;
    } else if (!this.#abort && !this.finished && isLoaded) {
      const abort = (this.#abort = new AbortController());
      const before = this.#playing;
      const work = leaving
        ? before.then(() => this.#leave(abort.signal))
        : this.#play(abort.signal);
      this.#playing = work.finally(() => {
        if (this.#abort === abort) this.#abort = null;
      });
    }
  }

  /** Resolves when nothing is being done any more. Call tick(false) first. */
  stopped(): Promise<void> {
    return this.#playing;
  }

  async #leave(signal: AbortSignal): Promise<void> {
    this.#activity = 'Going somewhere safe';
    try {
      await retreat(new Player(this.#o.bridge, signal, this.#o.record, this.#o.world));
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof NotPlaying)) console.error('Going somewhere safe failed:', error);
    }
    this.safe = this.finished = true;
    this.#activity = null;
  }

  async #play(signal: AbortSignal): Promise<void> {
    try {
      const player = new Player(this.#o.bridge, signal, this.#o.record, this.#o.world);
      this.#player = player;
      await this.#tutorial(player);
      const { trial, operator } = this.#o;
      if (trial || operator) this.#activity = null;
      if (trial) await trial.play(player, (ms) => this.#sleep(ms));
      if (operator) {
        await operator.play(player, signal);
      }
      this.finished = true;
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof NotPlaying)) console.error('Playing failed:', error);
      this.#activity = 'Looking around';
      await this.#sleep(ERROR_MS);
    }
  }

  async #tutorial(player: Player): Promise<void> {
    let idle = 0;
    let puzzled = 0;
    let tries = 0;
    let before = '';
    let instruction: Snapshot['tutorial'] = null;

    for (;;) {
      const news = await player.next();
      const s = player.now!;
      if (s.tutorial && !s.tutorial.title.startsWith('Please wait')) instruction = s.tutorial;

      let step = tutorialStep(s);
      if (step === 'finished') {
        this.#activity = 'Tutorial Island is finished';
        return;
      }
      if (step === 'wait') {
        idle = news.length > 0 || s.me.moving || s.me.animating ? 0 : idle + 1;
        if (idle < IDLE_TICKS) continue;
        // "Please wait" stays on screen if the job was interrupted. Go by what came before.
        step = tutorialStep({ ...s, dialogue: null, tutorial: instruction });
        if (typeof step === 'string') step = this.#stepAside(s);
      }
      idle = 0;
      if ('stuck' in step) {
        if (++puzzled < PUZZLED_TICKS) continue;
        this.#activity = `Stuck: ${step.stuck}`;
        this.#o.record?.({ snapshot: s });
        await this.#sleep(SLOW_MS);
        continue;
      }
      puzzled = 0;

      const now = progress(s);
      tries = now === before ? tries + 1 : 0;
      before = now;
      if (tries >= TRIES_BEFORE_SLOWING) {
        this.#activity = `Stuck: ${step.why} does not work`;
        await this.#sleep(SLOW_MS);
      } else if (tries > 0 && tries % TRIES_BEFORE_MOVING === 0) {
        step = this.#stepAside(s);
      }

      const aside = step.why === STEP_ASIDE;
      this.#activity = step.why;
      const outcome = await player.do(step.act);
      if (outcome.status !== 'ok' && step.act.do === 'walk' && !aside) {
        const door = doorTowards(player.now!, step.act);
        if (door) {
          this.#activity = door.why;
          await player.do(door.act);
        }
      }
    }
  }

  /** Something small and harmless, for when the same thing keeps not working. */
  #stepAside(s: Snapshot): Extract<Step, { act: Action }> {
    const random = this.#o.random ?? Math.random;
    const offset = () => Math.round(random() * 6) - 3;
    return {
      act: { do: 'walk', x: s.me.x + offset(), z: s.me.z + offset() },
      why: STEP_ASIDE,
    };
  }

  #sleep(ms: number): Promise<void> {
    return (this.#o.sleep ?? ((t) => new Promise((done) => setTimeout(done, t))))(ms);
  }
}
