import { ModelError, type ModelProvider } from '@harness/model';
import {
  operatorToolSchemas,
  parseOperatorCall,
  type OperatorToolName,
  type PlayState,
} from '@harness/protocol';
import { findResource, isGathered } from '../facts.ts';
import { carried, NotPlaying, type Player } from '../player.ts';
import { runSkill, skills, type SkillReport } from '../skills/runner.ts';
import { flee } from '../skills/flee.ts';
import { closeWindow } from '../skills/skill.ts';
import { threats } from '../threats.ts';
import { traveller } from '../whereabouts.ts';
import { callText, type Objective, type Store } from '../store.ts';
import { Conversation } from './conversation.ts';
import { describe, describeReport } from './describe.ts';
import { Memory } from './memory.ts';
import { missing, parseGoal, parts, type ParsedGoal } from './goal.ts';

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
const REMEMBERED_RUNS = 8;
/** Then it is time to do something. */
const MOST_LOOKUPS = 4;

const offered = [
  ...Object.keys(skills),
  'lookup',
  'remember',
  'finish_objective',
] as OperatorToolName[];

/** What lies on the ground after a death is gone after two minutes. */
const LOST_AFTER_MS = 110_000;
/** Dying on the way back again and again only makes it worse. */
const MOST_DEATHS = 2;

export interface OperatorOptions {
  /** The model to ask, or null if none is set. */
  model: () => ModelProvider | null;
  store: Store;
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
  #goal: ParsedGoal = { levels: [], complete: false };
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

  constructor(options: OperatorOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#objective = options.store.objective();
    this.#memory = new Memory(options.store, this.#now);
    if (this.#objective) this.#goal = parseGoal(this.#objective.text);
  }

  get state(): PlayState {
    const all = this.#busyMs + this.#idleMs;
    return {
      objective: this.#objective?.text ?? null,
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
    if (!text) return;
    this.#objective = this.#o.store.startObjective(text, 'owner');
    this.#goal = parseGoal(text);
  }

  #end(status: 'done' | 'dropped', reason: string): void {
    this.#o.store.endObjective(this.#objective!.id, status, reason);
    this.#memory.forgetWork();
    this.#objective = null;
    this.#goal = { levels: [], complete: false };
    this.#talk = null;
    this.#parts = [];
    this.#why = this.#next = null;
    this.#failed.clear();
    this.#failures = this.#busyMs = this.#idleMs = 0;
    this.#lastGood = this.#modelAwaySince = this.#problem = null;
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
        this.#parts = parts(s, this.#goal);
        if (!objective) {
          await player.next();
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
        const key = JSON.stringify([call.tool, { ...call.args, why: '' }]);
        if ((this.#failed.get(key) ?? 0) >= SAME_FAILURES) {
          this.#answer(
            call,
            'refused',
            `REFUSED. This has failed ${SAME_FAILURES} times. Do something else.\n${this.#describe(player)}`,
          );
          await this.#failure(player, signal);
          continue;
        }

        this.#why = String(call.args['why'] ?? '');
        this.#idleMs += this.#now() - idleFrom;
        const from = this.#now();
        const running = objective;
        // Set from the progress report below, so TypeScript cannot follow it.
        const ahead: { next: Promise<Call | null> | null } = { next: null };
        this.#current = call;
        this.#lookups = 0;
        const report = await runSkill(player, call.tool, call.args, {
          progress: (share, doing) => {
            this.#doing = doing;
            this.#share = share;
            this.#parts = parts(player.now!, this.#goal);
            if (share === null || share < DECIDE_AHEAD_AT || share >= 1 || ahead.next) return;
            if (this.#objective !== running || this.#modelAwaySince !== null) return;
            if (call.tool === 'wait' || this.#completes(call, player)) return;
            const text = `RUNNING ${callText(call.tool, call.args)}, ${Math.round(share * 100)}% done. It ends by itself. Once it has ended as asked, what do you do next?`;
            // A failure here only means that the next skill is chosen later.
            ahead.next = this.#decide(player, signal, text).catch(() => null);
          },
          interrupt: () => (this.#objective === running ? null : 'The owner changed the goal.'),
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

        this.#memory.ended(call, report);
        const good = report.status === 'done';
        const result = `LAST ${callText(call.tool, call.args)} → ${describeReport(report)}`;
        this.#o.store.endDecision(call.id, report.status, result);
        if (good) {
          this.#failed.delete(key);
          this.#failures = this.#deaths = 0;
          if (call.tool === 'gather' || call.tool === 'fight') this.#lastGood = call;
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
        if (!good) await this.#failure(player, signal);
      }
    } catch (error) {
      this.#o.store.closeDecisions();
      if (this.#current) this.#memory.stopped(this.#current, 'Play was stopped or handed over.');
      this.#memory.leave(this.#current);
      this.#current = null;
      this.#doing = this.#share = this.#next = null;
      throw error;
    }
  }

  /** The result of a skill whose successor was already chosen, to be told with the next one. */
  #carried: string | null = null;

  #carry(text: string): void {
    this.#carried = [this.#carried, text].filter(Boolean).join('\n');
  }

  #tell(text: string): void {
    if (!this.#talk) return;
    this.#talk.tell([this.#carried, text].filter(Boolean).join('\n'));
    this.#carried = null;
  }

  #describe(player: Player): string {
    this.#memory.bank = player.bank;
    return describe(
      player.now!,
      this.#objective && { text: this.#objective.text, parsed: this.#goal },
      this.#memory.lines(player.now!, this.#objective?.text ?? ''),
      player.world,
    );
  }

  #lookup(player: Player, query: string): { status: string; text: string } {
    if (!player.world) {
      return { status: 'refused', text: 'NOT KNOWN. The knowledge pack is not ready yet.' };
    }
    if (++this.#lookups > MOST_LOOKUPS) {
      return { status: 'refused', text: 'ENOUGH LOOKED UP. Now do something with it.' };
    }
    const s = player.now!;
    return { status: 'done', text: `FOUND\n${player.world.lookup(query, s.me, traveller(s))}` };
  }

  /** Fetch what was lost, before it is gone. What came of it is told with the next state. */
  async #afterDeath(player: Player, objective: Objective): Promise<void> {
    const death = player.death!;
    player.death = null;
    this.#died = true;
    this.#memory.died(death);
    const has = carried(player.now!);
    const items = Object.keys(death.had).filter((name) => (has[name] ?? 0) < death.had[name]!);
    const late = Date.now() - death.at > LOST_AFTER_MS;
    if (items.length === 0 || late || ++this.#deaths > MOST_DEATHS) {
      const lost = items.length > 0 ? ` Lost for good: ${items.join(', ')}.` : '';
      this.#carry(`THE CHARACTER DIED at ${death.x},${death.z}.${lost}`);
      return;
    }
    const report = await this.#runByCode(
      player,
      objective,
      'reclaim',
      { x: death.x, z: death.z, level: death.level, items },
      'The character died, so this fetches what was lost.',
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
      interrupt: () => (this.#objective === objective ? null : 'The owner changed the goal.'),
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
    if (!this.#goal.complete || tool !== 'gather') return false;
    const { skill } = findResource(String(args['resource'])) ?? {};
    const { level } = args['until'] as { level: number | null };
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
    const short = missing(player.now!, this.#goal);
    if (short.length === 0) {
      this.#o.store.endDecision(call.id, 'done', 'Accepted.');
      const checked = this.#goal.levels.length > 0 ? '' : ' Not checked by code.';
      this.#end('done', `${String(call.args['evidence'])}${checked}`);
      return;
    }
    const levels = short.map((l) => `${l.skill} is not ${l.level} yet`).join(', ');
    this.#answer(call, 'refused', `NOT FINISHED: ${levels}.\n${this.#describe(player)}`);
  }

  async #failure(player: Player, signal: AbortSignal): Promise<void> {
    if (++this.#failures < ALL_FAILURES) return;
    this.#problem = `${this.#failures} attempts in a row have failed. Taking a break.`;
    this.#failures = 0;
    this.#failed.clear();
    this.#talk = null;
    await this.#pause(player, signal, BREAK_MS);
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

  async #pause(player: Player, signal: AbortSignal, ms: number): Promise<void> {
    const objective = this.#objective;
    const end = this.#now() + ms;
    while (this.#now() < end && this.#objective === objective && !signal.aborted) {
      await player.next();
    }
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
      this.#problem = 'No model server is set.';
      if (!ahead) await this.#sleep(RETRY_MS, signal);
      return null;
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
    const runs = this.#o.store.lastRuns(this.#objective!.id, REMEMBERED_RUNS);
    const before = runs.map(
      (r) => `- ${callText(r.tool, JSON.parse(r.args) as object)} → ${describeReport(r.report)}`,
    );
    talk.tell(
      [before.length > 0 ? `SO FAR\n${before.join('\n')}` : null, running, this.#describe(player)]
        .filter(Boolean)
        .join('\n'),
    );
    this.#carried = null;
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
    if (!this.#lastGood || away < RETRY_MS || away > FALLBACK_MS || !objective) return null;
    if (this.#objective !== objective) return null;

    const { tool } = this.#lastGood;
    const args = {
      ...this.#lastGood.args,
      until: { count: null, level: null, minutes: FALLBACK_MINUTES },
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
