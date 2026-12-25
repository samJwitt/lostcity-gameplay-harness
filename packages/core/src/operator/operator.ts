import { ModelError, type ModelProvider } from '@harness/model';
import {
  operatorToolSchemas,
  parseOperatorCall,
  type GameEvent,
  type OperatorToolName,
  type PlayState,
  type Snapshot,
} from '@harness/protocol';
import { findResource, isGathered, recipes, resources } from '../facts.ts';
import { carried, NotPlaying, type Death, type Player } from '../player.ts';
import { eventNow } from '../random-events.ts';
import { findRecipe, howToMake } from '../recipes.ts';
import { runSkill, skills, type SkillReport } from '../skills/runner.ts';
import { flee } from '../skills/flee.ts';
import { closeWindow } from '../skills/skill.ts';
import { threats } from '../threats.ts';
import { traveller } from '../whereabouts.ts';
import { canGather, describeWork, safeWork, whereToGather } from '../workplaces.ts';
import { callText, type StoryKind, type Objective, type Store } from '../store.ts';
import { Conversation } from './conversation.ts';
import { describe, describeReport, duration, fighting } from './describe.ts';
import { Memory } from './memory.ts';
import { missing, parseGoal, parts, type AmountGoal, type ParsedGoal } from './goal.ts';
import { Progress } from './progress.ts';
import { appraise, weigh } from './worth.ts';

/** A new conversation is started above this many tokens. */
const MOST_TOKENS = 24_000;
const MODEL_TIMEOUT_MS = 60_000;
const MAX_REPLY_TOKENS = 400;
/** Ask for the next skill when the current one is this far. */
const DECIDE_AHEAD_AT = 0.8;
/** The same call is refused after it has failed this often in a row. */
const SAME_FAILURES = 3;
/** After this many failures in a row, whatever they are, take a break and start afresh. */
const ALL_FAILURES = 8;
const BREAK_MS = 60_000;
const RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 60_000;
/** While the model is away, the last good skill is repeated for at most this long. */
const FALLBACK_MS = 30 * 60_000;
const FALLBACK_MINUTES = 5;
const FALLBACK_AMOUNT = 28;
/** After so many combat levels, whom to fight is said again. */
const COMBAT_STEP = 5;
const REMEMBERED_RUNS = 8;
/** Then it is time to do something. */
const MOST_LOOKUPS = 4;

const offered = [
  ...Object.keys(skills),
  'reclaim',
  'lookup',
  'remember',
  'finish_objective',
] as OperatorToolName[];

/** What lies on the ground after a death is gone after two minutes. */
const LOST_AFTER_MS = 110_000;
/** Dying on the way back again and again only makes it worse. */
const MOST_DEATHS = 2;

const MINUTE = 60_000;
/** After so long without progress: ask again, start all over, give the objective a rest. */
const LADDER = [5 * MINUTE, 15 * MINUTE, 30 * MINUTE];
/** A skill that got further within this time is left to go on, at the first step. */
const ADVANCING_MS = MINUTE;
const REST_MS = 24 * 60 * MINUTE;
/** What the model works on while the owner's objective rests. It chooses what to train. */
const MEANWHILE = 'Train something safe';
const ASIDE = 'aside';
const GATHERED = 'gathered';
/** The same random event seen again after so long is another one. */
const SAME_EVENT_TICKS = 500;
const CHECK_MODEL_MS = MINUTE;
const WILDERNESS = /\b(wilderness|wildy)\b/i;

const advice = [
  'NO PROGRESS for 5 minutes: no experience, no new items, nowhere new. What you do does not work, so do something different.',
  'NO PROGRESS for 15 minutes. All that is listed under SO FAR led nowhere, so do not repeat any of it. Think of another way to reach the objective: another place, another resource, or something that has to be done or bought first. Use lookup if you do not know one.',
];

export interface OperatorOptions {
  /** The model to ask, or null if none is set. */
  model: () => ModelProvider | null;
  store: Store;
  /** Told about what the owner may want to know at once. */
  notify?: (kind: StoryKind, text: string) => void;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

interface Call {
  id: number;
  tool: string;
  args: Record<string, unknown>;
}

/** Asks the model what to do next, does it, and tells the model how it went. */
export class Operator {
  readonly #o: OperatorOptions;
  readonly #now: () => number;
  readonly #tools = operatorToolSchemas(offered);
  #objective: Objective | null;
  #talk: Conversation | null = null;
  #doing: string | null = null;
  #share: number | null = null;
  #why: string | null = null;
  #next: string | null = null;
  #parts: PlayState['parts'] = [];
  #problem: string | null = null;
  #busyMs = 0;
  #idleMs = 0;
  readonly #failed = new Map<string, number>();
  #failures = 0;
  #lastGood: Omit<Call, 'id'> | null = null;
  #modelAwaySince: number | null = null;
  readonly #memory: Memory;
  /** The skill that is running. */
  #current: Call | null = null;
  #deaths = 0;
  /** How many questions were asked since something was last done. */
  #lookups = 0;
  /** The character died while the model was thinking, so its answer is out of date. */
  #died = false;
  /** What was gathered since the owner gave the goal, over restarts, deaths and rests. */
  #gathered: Record<string, number> = {};
  readonly #progress = new Progress();
  /** The step of the ladder that has been taken. */
  #step = 0;
  /** How far the running skill has come, and since when. */
  #furthest = 0;
  #advancedAt = -Infinity;
  /** To be told to the model with whatever it is told next. */
  #advice: string | null = null;
  /** The objective that rests, while something safe is trained. */
  #aside: PlayState['resting'] = null;
  /** What the model was warned of while it works on this objective. */
  readonly #told = new Set<string>();
  /** What lies where the character died last. */
  #lost: { death: Death; items: Record<string, number> } | null = null;
  /** The last random event, and when it was last seen. */
  #event: { name: string; tick: number } | null = null;
  #away: string | null = null;
  #checking = false;
  #checkedAt = 0;

  constructor(options: OperatorOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#objective = options.store.objective();
    this.#memory = new Memory(options.store, this.#now);
    this.#gathered = JSON.parse(options.store.recall(GATHERED) ?? '{}') as Record<string, number>;
    this.#aside = JSON.parse(options.store.recall(ASIDE) ?? 'null') as PlayState['resting'];
  }

  /** Why there is no use in staying in the game right now, or null. */
  get away(): string | null {
    return this.#away;
  }

  /** Call about once a second. Looks whether a model that was away is back. */
  async tick(): Promise<void> {
    if (!this.#away || this.#checking || this.#now() - this.#checkedAt < CHECK_MODEL_MS) return;
    this.#checking = true;
    this.#checkedAt = this.#now();
    try {
      if (!(await this.#o.model()?.ready())) return;
      this.#away = this.#modelAwaySince = this.#problem = null;
    } catch {
      // Still away.
    } finally {
      this.#checking = false;
    }
  }

  get state(): PlayState {
    const all = this.#busyMs + this.#idleMs;
    return {
      objective: this.#objective?.text ?? null,
      resting: this.#aside,
      parts: this.#parts,
      doing: this.#doing,
      share: this.#share,
      why: this.#why,
      next: this.#next,
      idleShare: all > 0 ? this.#idleMs / all : null,
      problem: this.#problem,
    };
  }

  /** The owner wants this now, instead of whatever goes on. Null takes the goal away. */
  setGoal(text: string | null): void {
    if (this.#objective) this.#end('dropped', 'The owner changed the goal.');
    this.#layAside(null);
    this.#gathered = {};
    this.#o.store.keep(GATHERED, '{}');
    if (text) this.#objective = this.#o.store.startObjective(text, 'owner');
  }

  /**
   * What code understands of the objective. Read anew each time, because the names of what can be
   * gathered come with the knowledge pack, which may be later.
   */
  get #goal(): ParsedGoal {
    const { source, text } = this.#objective ?? {};
    // Only for the model and the owner are the words a goal.
    return parseGoal(source === 'code' ? '' : (text ?? ''));
  }

  /** The amounts that the objective asks for, with how many there are. */
  #amounts(): (AmountGoal & { now: number })[] {
    return this.#goal.amounts.map((a) => ({ ...a, now: this.#gathered[a.item] ?? 0 }));
  }

  #measure(s: Snapshot): PlayState['parts'] {
    const amounts = this.#amounts().map((a) => ({ label: a.item, now: a.now, goal: a.count }));
    return [...parts(s, this.#goal), ...amounts];
  }

  /** Whatever comes with experience in its own skill was gathered or made, not bought or fetched. */
  #count(news: GameEvent[]): void {
    let isNew = false;
    for (const e of news) {
      if (e.type !== 'item_gained') continue;
      const skills = [
        ...resources.filter((r) => r.item === e.item),
        ...recipes.filter((r) => r.product === e.item),
      ].map((r) => r.skill);
      if (!news.some((o) => o.type === 'xp' && skills.includes(o.skill))) continue;
      this.#gathered[e.item] = (this.#gathered[e.item] ?? 0) + e.count;
      isNew = true;
    }
    if (isNew) this.#o.store.keep(GATHERED, JSON.stringify(this.#gathered));
  }

  #layAside(what: PlayState['resting']): void {
    this.#aside = what;
    this.#o.store.keep(ASIDE, JSON.stringify(what));
  }

  #end(status: 'done' | 'dropped' | 'blocked', reason: string): void {
    this.#o.store.endObjective(this.#objective!.id, status, reason);
    this.#memory.forgetWork();
    this.#objective = null;
    this.#talk = null;
    this.#parts = [];
    this.#why = this.#next = null;
    this.#failed.clear();
    this.#failures = this.#busyMs = this.#idleMs = 0;
    this.#lastGood = this.#modelAwaySince = this.#problem = this.#advice = null;
    this.#progress.reset();
    this.#step = 0;
    this.#lost = null;
    this.#told.clear();
  }

  /** Play until the signal ends it. Always throws, in the end, a NotPlaying. */
  async play(player: Player, signal: AbortSignal): Promise<never> {
    let queued: Call | null = null;
    let objective = this.#objective;
    /** The goal is reached, and what is left in the bag has been taken to the bank. */
    let stored = false;
    const drop = (call: Call | null, reason: string) => {
      if (call) this.#answer(call, 'not run', `NOT RUN. ${reason}`);
    };
    try {
      player.bank = this.#memory.bank;
      player.told = this.#told;
      player.watch = (s, news) => {
        this.#count(news);
        this.#look(s, player.bank);
      };
      await player.next();
      // The welcome window, or whatever the owner left open.
      await closeWindow(player);
      this.#tell(`You were away for a while. The state now:\n${this.#describe(player)}`);
      const before = this.#memory.resume();
      if (before && objective) {
        const why = 'Going on with what was stopped.';
        queued = this.#byCode(objective, before.tool, before.args, why);
      }
      for (;;) {
        if (objective !== this.#objective) {
          objective = this.#objective;
          queued = null;
          stored = false;
        }
        const s = player.now!;
        this.#parts = this.#measure(s);
        player.mayEnterWilderness = WILDERNESS.test(objective?.text ?? '');
        if (!objective || (this.#away && !player.death)) {
          // Without a goal there is nothing to fetch things for.
          if (!objective) player.death = null;
          await this.#idle(
            player,
            () => objective !== this.#objective || (objective !== null && !this.#away),
          );
          continue;
        }
        if (player.death) {
          drop(queued, 'The character died.');
          queued = null;
          await this.#afterDeath(player, objective);
          this.#died = false;
          this.#tell(this.#describe(player));
          continue;
        }
        if (this.#goal.complete && missing(s, this.#goal).length === 0) {
          drop(queued, 'The objective is reached.');
          queued = null;
          if (!stored && s.inventory.some(isGathered)) {
            stored = true;
            const args = { deposit: 'all_except_tools', withdraw: [] };
            const why = 'The objective is reached, so this puts away the last load.';
            await this.#runByCode(player, objective, 'bank', args, why);
            continue;
          }
          this.#end('done', 'All levels are reached.');
          continue;
        }

        if (this.#hasRested()) {
          drop(queued, 'The time for it is over.');
          queued = null;
          this.#endRest();
          continue;
        }
        const step = this.#due();
        if (step > this.#step) {
          drop(queued, 'There was no progress.');
          queued = null;
          this.#step = step;
          if (step === LADDER.length) {
            if (objective.source !== 'code') this.#giveRest(objective);
            else this.#startAfresh();
            continue;
          }
          this.#advice = advice[step - 1]!;
          if (step === 1) this.#tell(this.#describe(player));
          else {
            // What was begun would only lead back to the same.
            this.#memory.forgetWork();
            this.#talk = null;
          }
        }

        const idleFrom = this.#now();
        const call: Call | null =
          queued ?? (await this.#whilePlaying(player, this.#decide(player, signal, null)));
        queued = null;
        if (!call || objective !== this.#objective) {
          this.#idleMs += this.#now() - idleFrom;
          continue;
        }
        if (this.#died) {
          this.#died = false;
          this.#answer(
            call,
            'not run',
            `NOT RUN. The character died in the meantime.\n${this.#describe(player)}`,
          );
          continue;
        }
        this.#next = null;
        if (call.tool === 'finish_objective') {
          this.#finish(call, player);
          continue;
        }
        if (call.tool === 'remember') {
          this.#memory.learn(String(call.args['fact']), String(call.args['about']));
          this.#answer(call, 'done', `NOTED. What do you do next?\n${this.#describe(player)}`);
          continue;
        }
        if (call.tool === 'lookup') {
          const { status, text } = this.#lookup(player, String(call.args['query']));
          this.#answer(call, status, `${text}\n${this.#describe(player)}`);
          continue;
        }
        if (call.tool === 'reclaim') {
          if (this.#lostFor() <= 0) {
            const text = `NOT DONE. Nothing lies anywhere any more.\n${this.#describe(player)}`;
            this.#answer(call, 'refused', text);
            continue;
          }
          const { death, items } = this.#lost!;
          const { x, z, level } = death;
          call.args = { ...call.args, x, z, level, items: Object.keys(items) };
        }
        const astray = this.#astray(call, player);
        if (astray) {
          this.#answer(call, 'refused', `${astray}\n${this.#describe(player)}`);
          continue;
        }
        const key = JSON.stringify([call.tool, { ...call.args, why: '' }]);
        if ((this.#failed.get(key) ?? 0) >= SAME_FAILURES) {
          this.#answer(
            call,
            'refused',
            `REFUSED. This has failed ${SAME_FAILURES} times. Do something else.\n${this.#describe(player)}`,
          );
          await this.#failure(player);
          continue;
        }

        this.#why = String(call.args['why'] ?? '');
        this.#idleMs += this.#now() - idleFrom;
        const from = this.#now();
        const running = objective;
        // Set from the progress report below, so TypeScript cannot follow it.
        const ahead: { next: Promise<Call | null> | null } = { next: null };
        this.#current = call;
        this.#furthest = 0;
        this.#lookups = 0;
        const report = await runSkill(player, call.tool, call.args, {
          progress: (share, doing) => {
            this.#doing = doing;
            this.#share = share;
            if (share !== null && share > this.#furthest) {
              this.#furthest = share;
              this.#advancedAt = this.#now();
            }
            this.#parts = this.#measure(player.now!);
            if (share === null || share < DECIDE_AHEAD_AT || share >= 1 || ahead.next) return;
            if (this.#objective !== running || this.#modelAwaySince !== null) return;
            if (call.tool === 'wait' || this.#completes(call, player)) return;
            const text = `RUNNING ${callText(call.tool, call.args)}, ${Math.round(share * 100)}% done. It ends by itself. Once it has ended as asked, what do you do next?`;
            // A failure here only means that the next skill is chosen later.
            ahead.next = this.#decide(player, signal, text).catch(() => null);
          },
          interrupt: () => this.#interrupt(running),
        });
        this.#current = null;
        // Waiting on purpose is idle time too.
        if (call.tool === 'wait') this.#idleMs += this.#now() - from;
        else this.#busyMs += this.#now() - from;
        this.#doing = this.#share = null;
        this.#o.store.addRun(call.id, running.id, call.tool, call.args, report);
        const waitFrom = this.#now();
        const next = ahead.next && (await this.#whilePlaying(player, ahead.next));
        this.#idleMs += this.#now() - waitFrom;
        if (this.#objective !== running) {
          this.#o.store.endDecision(call.id, report.status, describeReport(report));
          continue;
        }

        // If nothing was there, or no way, trying again does not help.
        if (call.tool === 'reclaim' && ['done', 'blocked'].includes(report.status)) {
          this.#lost = null;
        }
        this.#memory.ended(call, report);
        const good = report.status === 'done';
        const result = `LAST ${callText(call.tool, call.args)} → ${describeReport(report)}`;
        this.#o.store.endDecision(call.id, report.status, result);
        if (good) {
          this.#failed.delete(key);
          this.#failures = this.#deaths = 0;
          if (['gather', 'make', 'fight'].includes(call.tool)) this.#lastGood = call;
        } else {
          this.#failed.set(key, (this.#failed.get(key) ?? 0) + 1);
        }
        if (next && good && next.tool !== 'wait') {
          queued = next;
          this.#carried = result;
        } else {
          const unused = good
            ? 'NOT RUN. There is nothing to wait for.'
            : 'NOT RUN, because the skill before it did not end well.';
          if (next) this.#o.store.endDecision(next.id, 'not run', unused);
          this.#next = null;
          this.#tell(`${next ? `${unused}\n` : ''}${result}\n${this.#describe(player)}`);
        }
        if (!good) await this.#failure(player);
      }
    } catch (error) {
      this.#o.store.closeDecisions();
      if (this.#current) this.#memory.stopped(this.#current, 'Play was stopped or handed over.');
      this.#memory.leave(this.#current);
      this.#current = null;
      this.#doing = this.#share = this.#next = null;
      throw error;
    } finally {
      player.watch = null;
    }
  }

  /** Called with every new state. */
  #look(s: Snapshot, bank: Player['bank']): void {
    const name = eventNow(s);
    if (name) {
      const passed = s.tick - (this.#event?.tick ?? -Infinity);
      if (this.#event?.name !== name || passed > SAME_EVENT_TICKS) {
        this.#o.store.addEvent('random_event', name);
      }
      this.#event = { name, tick: s.tick };
    }
    // Without the model nothing much can be expected.
    if (!this.#objective || this.#modelAwaySince !== null) return this.#progress.pause();
    if (this.#progress.look(s, bank, this.#now()) < LADDER[0]!) this.#step = 0;
  }

  /** Which step of the ladder should have been taken by now. */
  #due(): number {
    const step = LADDER.filter((ms) => this.#progress.quietMs >= ms).length;
    // Getting closer to where it is going is progress too, but not for ever.
    const advancing = this.#current !== null && this.#now() - this.#advancedAt < ADVANCING_MS;
    return step === 1 && advancing ? 0 : step;
  }

  #interrupt(running: Objective): string | null {
    if (this.#objective !== running) return 'The owner changed the goal.';
    if (this.#hasRested()) return 'The time for it is over.';
    if (this.#due() <= this.#step) return null;
    return `There was no progress for ${Math.floor(this.#progress.quietMs / MINUTE)} minutes.`;
  }

  /** Nothing helps, so do something else for a day and then try again. */
  #giveRest({ text }: Objective): void {
    const why = `"${text}" made no progress for 30 minutes. It rests for a day, and the model trains something else.`;
    this.#note('no_progress', why);
    this.#end('blocked', 'No progress for 30 minutes.');
    this.#layAside({ text, until: this.#now() + REST_MS });
    this.#objective = this.#o.store.startObjective(MEANWHILE, 'code');
  }

  #note(kind: StoryKind, text: string): void {
    this.#o.store.addEvent(kind, text);
    this.#o.notify?.(kind, text);
  }

  /** The owner's objective has rested long enough. */
  #hasRested(): boolean {
    if (this.#objective?.source !== 'code') return false;
    return !this.#aside || this.#now() >= this.#aside.until;
  }

  #endRest(): void {
    const text = this.#aside?.text;
    this.#end('done', 'The time for it is over.');
    this.#layAside(null);
    if (text) this.#objective = this.#o.store.startObjective(text, 'owner');
  }

  /** What the model has tried led nowhere, so it thinks again without all that. */
  #startAfresh(): void {
    this.#progress.reset();
    this.#step = 0;
    this.#memory.forgetWork();
    this.#talk = null;
  }

  /** The result of a skill whose successor was already chosen, to be told with the next one. */
  #carried: string | null = null;

  #carry(text: string): void {
    this.#carried = [this.#carried, text].filter(Boolean).join('\n');
  }

  #tell(text: string): void {
    if (!this.#talk) return;
    this.#talk.tell([this.#carried, this.#advice, text].filter(Boolean).join('\n'));
    this.#carried = this.#advice = null;
  }

  /** What could be gathered when the model was last told where. */
  #workTold = '';

  /** The places to work, if the model does not know them yet or something new can be gathered. */
  #describeWork({ world, now }: Player): string {
    if (!world) return '';
    const known = [
      ...resources.filter((r) => canGather(now!, r)).map((r) => r.item),
      // Now and then there is something better to fight.
      Math.floor(now!.me.combatLevel / COMBAT_STEP),
    ];
    if (this.#workTold === known.join()) return '';
    this.#workTold = known.join();
    return `${describeWork(world, now!)}\n`;
  }

  #describe(player: Player): string {
    this.#memory.bank = player.bank;
    const objective = this.#objective;
    let text = objective?.text ?? '';
    if (objective?.source === 'code' && this.#aside) {
      const hours = Math.ceil((this.#aside.until - this.#now()) / (60 * MINUTE));
      text = `${MEANWHILE} for the next ${hours} hours. What to train, and where, is your choice. "${this.#aside.text}" led nowhere, so it rests until then: do not work on it now.`;
    }
    const lost = this.#describeLost(player);
    const state = describe(
      player.now!,
      objective && { text, parsed: this.#goal, amounts: this.#amounts() },
      [...(lost ? [lost] : []), ...this.#memory.lines(player.now!, objective?.text ?? '')],
      player.world,
      player.bank,
    );
    return this.#describeWork(player) + state;
  }

  /**
   * Says once that a skill is not what the goal still asks for. There may be a good reason to
   * train it, so asking again is enough.
   */
  #astray({ tool, args }: Call, { now, world, bank }: Player): string | null {
    const text = this.#objective?.text.toLowerCase() ?? '';
    const left = missing(now!, this.#goal);
    const thing = tool === 'gather' ? findResource(String(args['resource'])) : null;
    const made =
      tool === 'make' && world ? findRecipe(world, now!, bank, String(args['product'])) : null;
    const skill = thing?.skill ?? made?.skill ?? (tool === 'fight' ? String(args['style']) : null);
    if (!skill || left.length === 0) return null;
    // To make food is part of fighting.
    const fights = left.some((l) => fighting.has(l.skill));
    if (made && fights && world!.foods[made.product] !== undefined) return null;
    if (left.some((l) => l.skill === skill || (tool === 'fight' && l.skill === 'hitpoints'))) {
      return null;
    }
    const isReached = this.#goal.levels.some((l) => l.skill === skill);
    const word = (thing?.item ?? made?.product)
      ?.toLowerCase()
      .replace(/^raw /, '')
      .split(' ')[0]!
      .replace(/s$/, '');
    const isNamed = word !== undefined && new RegExp(`\\b${word}`).test(text);
    if (isNamed || (!isReached && text.includes(skill))) return null;
    const key = `astray ${skill}`;
    if (this.#told.has(key)) return null;
    this.#told.add(key);
    const asks = left.map((l) => `${l.skill} ${l.level}`).join(', ');
    const what = isReached
      ? `has reached the level that OBJECTIVE asks for`
      : `is not in OBJECTIVE`;
    const work =
      world &&
      safeWork(
        world,
        now!,
        left.map((l) => l.skill),
      );
    return `NOT STARTED YET: ${skill} ${what}, which still asks for ${asks}.${work ? ` This can go on now, without a fight: ${work}.` : ''} Ask for the same again if it is needed for that.`;
  }

  /** How long what was lost at the last death still lies there, in milliseconds. */
  #lostFor(): number {
    return this.#lost ? LOST_AFTER_MS - (Date.now() - this.#lost.death.at) : 0;
  }

  /** What the model needs to know to decide whether to go back for it. */
  #describeLost(player: Player): string | null {
    const left = this.#lostFor();
    if (!this.#lost || left <= 0) return null;
    const { death, items } = this.#lost;
    const { coins, onlyTools, risky, wayMs } = appraise(
      player.now!,
      death,
      items,
      player.bank,
      player.world,
    );
    const names = Object.entries(items).map(([name, n]) => (n > 1 ? `${name}×${n}` : name));
    const by = death.by && `${death.by.name}, level ${death.by.level}`;
    return [
      `LOST at ${death.x},${death.z}: ${names.join(', ')}. Worth about ${coins} coins.`,
      onlyTools.length > 0 && `There is no other ${onlyTools.join(', ')}.`,
      `It is gone in ${duration(left)}, and ${wayMs === null ? 'no way there is known' : `the way takes about ${duration(wayMs)}`}.`,
      by && `${by}, may still be there${risky ? ' and is too strong to fight' : ''}.`,
      this.#deaths > 1 && `The character has died ${this.#deaths} times in a row.`,
      'Whether to go back for it is your choice: reclaim does it.',
    ]
      .filter(Boolean)
      .join(' ');
  }

  #lookup(player: Player, query: string): { status: string; text: string } {
    if (!player.world) {
      return { status: 'refused', text: 'NOT KNOWN. The knowledge pack is not ready yet.' };
    }
    if (++this.#lookups > MOST_LOOKUPS) {
      return { status: 'refused', text: 'ENOUGH LOOKED UP. Now do something with it.' };
    }
    const s = player.now!;
    const found = player.world.lookup(query, s.me, traveller(s));
    const r = findResource(query);
    const made = howToMake(player.world, s, query);
    const work = `${r ? `${whereToGather(player.world, s, r)}\n` : ''}${made ? `${made}\n` : ''}`;
    return { status: 'done', text: `FOUND\n${work}${found}` };
  }

  /** Take note of a death. Whether to go back is for the model to decide, if there is one. */
  async #afterDeath(player: Player, objective: Objective): Promise<void> {
    const death = player.death!;
    player.death = null;
    this.#died = true;
    this.#deaths++;
    this.#memory.died(death);
    const has = carried(player.now!);
    const names = Object.keys(death.had).filter((name) => (has[name] ?? 0) < death.had[name]!);
    const lost = Object.fromEntries(
      names.map((name) => [name, death.had[name]! - (has[name] ?? 0)]),
    );
    this.#lost = names.length > 0 ? { death, items: lost } : null;
    if (names.length === 0 || this.#modelAwaySince === null) {
      this.#carry(`THE CHARACTER DIED at ${death.x},${death.z}. It is back in Lumbridge.`);
      return;
    }
    // What was lost does not wait for the model to come back.
    const { fetch, why } =
      this.#deaths > MOST_DEATHS
        ? { fetch: false, why: 'the character has died too often there' }
        : weigh(player.now!, death, lost, player.bank, player.world, this.#lostFor());
    this.#lost = null;
    if (!fetch) {
      this.#carry(
        `THE CHARACTER DIED at ${death.x},${death.z}. Given up: ${names.join(', ')}, because ${why}.`,
      );
      return;
    }
    const report = await this.#runByCode(
      player,
      objective,
      'reclaim',
      { x: death.x, z: death.z, level: death.level, items: names },
      'The character died while the model was away, so this fetches what was lost.',
    );
    this.#carry(
      `THE CHARACTER DIED at ${death.x},${death.z}. Fetching what was lost: ${describeReport(report)}`,
    );
  }

  /** Run a skill that the model did not ask for. */
  async #runByCode(
    player: Player,
    objective: Objective,
    tool: string,
    args: Record<string, unknown>,
    why: string,
  ): Promise<SkillReport> {
    const call = this.#byCode(objective, tool, args, why);
    this.#why = why;
    const from = this.#now();
    const report = await runSkill(player, call.tool, call.args, {
      progress: (share, doing) => {
        this.#doing = doing;
        this.#share = share;
      },
      interrupt: () => this.#interrupt(objective),
    });
    this.#busyMs += this.#now() - from;
    this.#doing = this.#share = null;
    this.#o.store.addRun(call.id, objective.id, call.tool, call.args, report);
    this.#o.store.endDecision(call.id, report.status, describeReport(report));
    return report;
  }

  /** Something that code decides, noted like the model's own decisions. */
  #byCode(objective: Objective, tool: string, args: Record<string, unknown>, why: string): Call {
    const all = { ...args, why };
    const id = this.#o.store.addDecision({
      objectiveId: objective.id,
      tool,
      args: all,
      why,
      input: '',
      ahead: false,
      modelMs: 0,
      promptTokens: 0,
      cachedTokens: 0,
      completionTokens: 0,
    });
    return { id, tool, args: all };
  }

  /** Nothing comes after this call, because the objective is reached when it ends well. */
  #completes({ tool, args }: Call, player: Player): boolean {
    if (!this.#goal.complete || !['gather', 'make'].includes(tool)) return false;
    const { world, now, bank } = player;
    const { skill } =
      (tool === 'gather'
        ? findResource(String(args['resource']))
        : world && findRecipe(world, now!, bank, String(args['product']))) ?? {};
    const { level } = (tool === 'gather' ? args['until'] : args) as { level: number | null };
    return missing(player.now!, this.#goal).every(
      (l) => l.skill === skill && l.level <= (level ?? 0),
    );
  }

  #answer(call: Call, status: string, text: string): void {
    this.#o.store.endDecision(call.id, status, text);
    this.#tell(text);
  }

  /** Accept that the objective is done, unless the game says otherwise. */
  #finish(call: Call, player: Player): void {
    if (this.#objective!.source === 'code') {
      const text =
        'NOT FINISHED: this lasts until its time is over. Train something else if you like.';
      return this.#answer(call, 'refused', `${text}\n${this.#describe(player)}`);
    }
    const short = missing(player.now!, this.#goal);
    const few = this.#amounts().filter((a) => a.now < a.count);
    if (short.length === 0 && few.length === 0) {
      this.#o.store.endDecision(call.id, 'done', 'Accepted.');
      const checked = this.#measure(player.now!).length > 0 ? '' : ' Not checked by code.';
      this.#end('done', `${String(call.args['evidence'])}${checked}`);
      return;
    }
    const left = [
      ...short.map((l) => `${l.skill} is not ${l.level} yet`),
      ...few.map(
        (a) =>
          `${a.now} of ${a.count} ${a.item} are ${a.made ? 'made' : 'gathered'}, ${a.count - a.now} to go`,
      ),
    ];
    this.#answer(call, 'refused', `NOT FINISHED: ${left.join(', ')}.\n${this.#describe(player)}`);
  }

  async #failure(player: Player): Promise<void> {
    if (++this.#failures < ALL_FAILURES) return;
    this.#problem = `${this.#failures} attempts in a row have failed. Taking a break.`;
    this.#failures = 0;
    this.#failed.clear();
    this.#talk = null;
    await this.#pause(player, BREAK_MS);
    this.#problem = null;
  }

  /** Keep looking at the game while something else is awaited, so that the state is fresh. */
  async #whilePlaying<T>(player: Player, work: Promise<T>): Promise<T> {
    let settled = false;
    const end = () => void (settled = true);
    work.then(end, end);
    while (!settled) {
      await player.next();
      // No skill is running that would look out for danger.
      if (threats(player.now!).some((n) => n.target === 'me')) await flee(player, null);
      // What was lost does not lie there for long.
      if (player.death && this.#objective) await this.#afterDeath(player, this.#objective);
    }
    return work;
  }

  async #pause(player: Player, ms: number): Promise<void> {
    const objective = this.#objective;
    const end = this.#now() + ms;
    await this.#idle(player, () => this.#now() >= end || this.#objective !== objective);
  }

  /** Do nothing but look after the character until something is so. */
  async #idle(player: Player, enough: () => boolean): Promise<void> {
    do {
      const interrupt = () => (enough() ? 'Enough.' : null);
      await runSkill(player, 'wait', { condition: '', limit_seconds: 60 }, { interrupt });
      await player.next();
    } while (!enough() && !player.death);
  }

  /**
   * Ask the model for one call. Returns null if there is none to be had right now.
   * `running` says what is still going on when this asks for what comes after it.
   */
  async #decide(player: Player, signal: AbortSignal, running: string | null): Promise<Call | null> {
    const objective = this.#objective!;
    const ahead = running !== null;
    const model = this.#o.model();
    if (!model) {
      const none = new ModelError('unreachable', 'No model server is set.');
      return ahead ? null : await this.#withoutModel(none, signal);
    }
    if (!this.#talk) this.#talk = this.#open(player, running);
    else if (running) this.#tell(`${running}\n${this.#describe(player)}`);
    const talk = this.#talk;

    for (let attempt = 1; ; attempt++) {
      let reply;
      try {
        reply = await model.chat(
          {
            messages: talk.messages,
            tools: this.#tools,
            effort: 'none',
            maxTokens: MAX_REPLY_TOKENS,
          },
          { signal, timeoutMs: MODEL_TIMEOUT_MS },
        );
      } catch (error) {
        if (signal.aborted) throw new NotPlaying('Stopped.');
        if (!(error instanceof ModelError)) throw error;
        return ahead ? null : await this.#withoutModel(error, signal);
      }
      this.#modelAwaySince = null;
      this.#problem = null;
      if (this.#talk !== talk) return null;

      const [made] = reply.toolCalls;
      const parsed = made
        ? parseOperatorCall(made.function.name, made.function.arguments)
        : ({ ok: false, reason: 'there was no tool call' } as const);
      const known = parsed.ok && (offered as string[]).includes(parsed.name);
      if (!made || !parsed.ok || !known) {
        const reason = parsed.ok ? `"${parsed.name}" is not available` : parsed.reason;
        if (attempt >= 3) {
          this.#problem = `The model gives no usable answer: ${reason}`;
          this.#talk = null;
          if (!ahead) await this.#sleep(RETRY_MS, signal);
          return null;
        }
        talk.tell(`That reply could not be used: ${reason}. Reply with one valid tool call.`);
        continue;
      }

      const input = talk.news;
      talk.replied(reply, made);
      const id = this.#o.store.addDecision({
        objectiveId: objective.id,
        tool: parsed.name,
        args: parsed.args,
        why: String(parsed.args['why'] ?? ''),
        input,
        ahead,
        modelMs: reply.totalMs,
        promptTokens: reply.usage.promptTokens,
        cachedTokens: reply.usage.cachedTokens,
        completionTokens: reply.usage.completionTokens,
      });
      if (reply.usage.promptTokens > MOST_TOKENS) this.#talk = null;
      const call = { id, tool: parsed.name, args: parsed.args };
      if (ahead) this.#next = callText(call.tool, call.args);
      return call;
    }
  }

  /** Start a conversation with the objective, what has been done for it, and the state. */
  #open(player: Player, running: string | null): Conversation {
    const talk = new Conversation();
    this.#workTold = '';
    const runs = this.#o.store.lastRuns(this.#objective!.id, REMEMBERED_RUNS);
    const before = runs.map(
      (r) => `- ${callText(r.tool, JSON.parse(r.args) as object)} → ${describeReport(r.report)}`,
    );
    talk.tell(
      [
        before.length > 0 ? `SO FAR\n${before.join('\n')}` : null,
        this.#advice,
        running,
        this.#describe(player),
      ]
        .filter(Boolean)
        .join('\n'),
    );
    this.#carried = this.#advice = null;
    return talk;
  }

  /** Wait for the model to come back, doing more of what last worked. */
  async #withoutModel(error: ModelError, signal: AbortSignal): Promise<Call | null> {
    this.#problem = `The model does not answer: ${error.message}`;
    this.#modelAwaySince ??= this.#now();
    const away = this.#now() - this.#modelAwaySince;
    const objective = this.#objective;
    const wait = Math.min(LONGEST_RETRY_MS, error.retryAfterMs ?? RETRY_MS + away / 4);
    await this.#sleep(wait, signal);
    if (signal.aborted || !objective || this.#objective !== objective) return null;
    if (away > FALLBACK_MS) {
      const why = 'The model server has not answered for 30 minutes.';
      if (!this.#away) this.#note('model_away', `${why} The character logs out until it does.`);
      this.#checkedAt = this.#now();
      this.#away = `${why} Waiting for it to come back.`;
      return null;
    }
    if (!this.#lastGood || away < RETRY_MS) return null;

    const { tool } = this.#lastGood;
    const args = {
      ...this.#lastGood.args,
      ...(tool === 'make'
        ? { amount: FALLBACK_AMOUNT }
        : { until: { count: null, level: null, minutes: FALLBACK_MINUTES } }),
    };
    return this.#byCode(objective, tool, args, 'The model does not answer, so this goes on.');
  }

  #sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (this.#o.sleep) return this.#o.sleep(ms, signal);
    return new Promise((done) => {
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true });
    });
  }
}
