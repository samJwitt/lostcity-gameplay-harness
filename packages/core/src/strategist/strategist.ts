import { ModelError, type Message, type ModelProvider } from '@harness/model';
import {
  MOST_PLANNED,
  parsePlan,
  parseSteps,
  planTool,
  stepsTool,
  type PlanArgs,
  type ChatMessage,
  type QueuedGoal,
  type Snapshot,
  type World,
} from '@harness/protocol';
import { describeGoals, measuredRates, NO_RATES, type Rates } from '../methods.ts';
import { duration } from '../operator/describe.ts';
import { isReached, missing, parseGoal, type ParsedGoal } from '../operator/goal.ts';
import { describeEarning } from '../earning.ts';
import { readGoal } from '../operator/reading.ts';
import type { Player } from '../player.ts';
import type { NewGoal, Objective, Store } from '../store.ts';
import { candidates, describeCandidate, standing, type Candidate } from './planner.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The plan is thought over at least this often. */
const EVERY_MS = 6 * HOUR;
/** Something small, such as a new thing to gather, is only worth it after this long. */
const APART_MS = HOUR;
/** What an hour of work gave lately says how fast a skill goes. */
const RATES_DAYS = 7;
const THINKING_TOKENS = 2000;
const REPLY_TOKENS = 1500;
/** The steps for one goal take less thought, and are not looked at more often than this. */
const STEPS_THINKING_TOKENS = 1500;
const REVIEW_APART_MS = 10 * MINUTE;
const TIMEOUT_MS = 5 * MINUTE;
const TRIES = 3;
const MOST_PAST = 8;
const MOST_LESSONS = 8;
const MOST_EARNERS = 5;
/** What the owner has said lately counts for the plan. */
const HEED_MS = DAY;
const MOST_HEEDED = 6;
const RUNNING = 'R';

export const STRATEGIST_PROMPT = `You plan for a character in a private, self-hosted fantasy role-playing world in the style of 2004. The aim in the long run is to complete all quests and to reach level 99 in all skills. You decide what to do next and in what order. Another part of you then plays, one job at a time, with your plan in view.

Reply with one call of plan.

- order is what to do, the first first. Use the ids of the list. The owner's goals (G) always come first, in the order given. After them come three to five others: RUNNING (R) if it should go on, and candidates (C).
- If R is not the first after the owner's goals, it is put off. Do that only for a good reason, because it costs what was begun. That THE OWNER wants something else first is one.
- What comes first may be in no candidate, such as something that THE OWNER asks for, or only a part of R. Then make a goal of your own: give it the id N1, the next one N2, and say in goal what is to be reached, in levels, quests or numbers of things, for example: "Get 40 Mining", "Complete the quest "Cook's Assistant"", "Get 20000 Coins". For all others goal is null.
- Whoever plays works for one goal at a time, and is told the ways, the needs and the guide only for what its words ask for. So a quest, or a level for something else, is no step of a goal that does not ask for it: it is a goal by itself, before or after that one.
- why is for the owner: one short, plain sentence on why this and why now.
- steps say how to go about it, in one to six short lines. Each is one job that ends where the next one begins, for example: "net shrimps to 20 fishing", "sell them for a fly fishing rod and feathers", "fly fish to 40". Buy or make what is missing in the first steps. Name only things that the list below names; whoever plays can look up where to get them. For a quest, one step says what to bring and one says to do it: a guide leads through the quest itself.

How to choose:
- Times are guesses by code. Gives, needs, ways and risks come from the game's own data.
- Early on, quests that need little are quick and open up others. Quests with fights come after some training if the character is weak.
- What opens several other things is worth more than what opens nothing.
- What THE OWNER SAID comes before your own ideas, and the last word before earlier ones: put order and steps so that they fit it, and leave out what it speaks against. What it asks for once and is done already needs nothing more.
- METHODS are the ways to train what the goals ask for: what suits the level now, what comes LATER, what each takes and costs, and what is NOT THERE YET. Which to use, and up to which level, is your choice: let the steps say it, with the level at which one ends and the next begins, and with a step that gets what is missing or earns the coins for it.
- EARN lists the ways to get coins, and what each brings in an hour. NOT YET names what opens a better one. If a goal or THE OWNER needs more coins than there are, a step says which of these earns them, and how many. What is SPARE may be sold for a little; what is NOT SPARE is stock for a skill that is to reach 99 as well, so it is no source of coins.
- A step that says whom to fight goes by what they leave as well as by experience: drops that a goal or a skill can use, or that are worth a lot, are had along the way.
- Before a goal with fights, a step gets the weapon and armour that GEAR names, if that is worth its price.
- Months of one skill are dull: mix quick and slow goals.
- Do not plan again at once what RECENT says led nowhere, unless what was in the way is gone.`;

export const STEPS_PROMPT = `You plan for a character in a private, self-hosted fantasy role-playing world in the style of 2004. Another part of you plays, one job at a time, with your steps in view. Something has changed, so think over the steps for RUNNING, and only those.

Reply with one call of steps.

- keep is true if the steps are still right. Most often they are: change them only if WHY NOW or METHODS shows a better way or something in the way.
- Else steps say all that is still to do, in one to six short lines. Each is one job that ends where the next one begins, for example: "net shrimps to 20 fishing", "sell them for a fly fishing rod and feathers", "fly fish to 40". Buy, earn or make what is missing first. Name only things that are named below.
- RUNNING stays the goal. What it does not ask for, such as a quest, is no step of it: that is planned elsewhere.
- METHODS are the ways to train what RUNNING asks for: what suits the level now, what comes LATER, what each takes and costs, and what is NOT THERE YET. Times are guesses unless they are measured.
- EARN lists the ways to get coins, and what each brings in an hour. NOT YET names what opens a better one. What is NOT SPARE is stock for a skill that is to reach 99 as well, so it is no source of coins.
- What THE OWNER SAID comes before your own ideas.`;

const ownerSays = (text: string) => `The owner says: "${text}"`;

export interface StrategistOptions {
  model: () => ModelProvider | null;
  store: Store;
  now?: () => number;
  /** For how long something that led nowhere is not proposed again. */
  restMs: () => number;
  /** What code takes a goal to ask for. */
  goalOf: (text: string) => ParsedGoal;
}

/** What is going on while the plan is made. */
export interface Going {
  objective: Objective;
  /** Playing time spent on it so far. */
  ms: number;
}

/** Whether to go on with what goes on. */
export type Verdict = 'keep' | 'put off';

/** Makes the plan, with a conversation of its own, and keeps it in the store. */
export class Strategist {
  readonly #o: StrategistOptions;
  readonly #now: () => number;
  #due: string | null = null;
  /** Why the steps of what goes on have to be thought over. */
  #stepsDue: string | null = null;
  #reviewedAt = -Infinity;
  #plannedAt: number;
  problem: string | null = null;

  constructor(options: StrategistOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#plannedAt = Number(options.store.recall(PLANNED) ?? 0);
  }

  /** Why the plan has to be thought over, or null. */
  get due(): string | null {
    if (this.#due) return this.#due;
    if (this.#plannedAt === 0) return 'There is no plan yet.';
    return this.#now() - this.#plannedAt >= EVERY_MS
      ? 'It is some hours since the last plan.'
      : null;
  }

  /** Have the plan thought over soon. What is `minor` waits for a while. */
  ask(why: string, minor = false): void {
    if (minor && this.#now() - this.#plannedAt < APART_MS) return;
    this.#due = this.#due && this.#due !== why ? `${this.#due} ${why}` : why;
  }

  /** The owner has said something, which is a reason to think the plan over. */
  hear(text: string): void {
    this.ask(ownerSays(text));
  }

  /** The owner has taken it back. */
  unhear(text: string): void {
    this.#due = this.#due?.replace(ownerSays(text), '').trim() || null;
  }

  /** Have the steps of what goes on thought over soon, but not again and again. */
  askSteps(why: string): void {
    if (this.#stepsDue?.includes(why)) return;
    this.#stepsDue = this.#stepsDue ? `${this.#stepsDue} ${why}` : why;
  }

  /** Why the steps have to be thought over now, or null. */
  get stepsDue(): string | null {
    return this.#now() - this.#reviewedAt >= REVIEW_APART_MS ? this.#stepsDue : null;
  }

  /** Another goal goes on now. */
  forgetSteps(): void {
    this.#stepsDue = null;
    this.#reviewedAt = -Infinity;
  }

  /** The next goal that may be begun, the owner's first. It stays in the queue. */
  next(): QueuedGoal | null {
    const now = this.#now();
    return this.#o.store.goals().find((g) => g.until === null || g.until <= now) ?? null;
  }

  /** Ask the model for a plan. Throws a ModelError if it does not answer. */
  async plan(player: Player, going: Going | null, signal: AbortSignal): Promise<Verdict> {
    const why = this.due ?? 'There is no plan.';
    const model = this.#o.model();
    if (!model) throw new ModelError('unreachable', 'No model server is set.');
    const { store } = this.#o;
    const list = this.#candidates(player, going);
    const owners = store.goals().filter((g) => g.source === 'owner');
    const messages: Message[] = [
      { role: 'system', content: STRATEGIST_PROMPT },
      { role: 'user', content: this.#situation(why, player, going, owners, list) },
    ];
    for (let attempt = 1; ; attempt++) {
      const reply = await model.chat(
        {
          ...{ messages, tools: [planTool], effort: 'medium', maxTokens: REPLY_TOKENS },
          thinkingBudget: THINKING_TOKENS,
        },
        { signal, timeoutMs: TIMEOUT_MS },
      );
      const [call] = reply.toolCalls;
      const made = call ? parsePlan(call.function.arguments) : 'there was no call of plan';
      const running = going?.objective ?? null;
      const plan = typeof made === 'string' ? made : withIds(made, owners, list, running);
      const wrong =
        typeof plan === 'string'
          ? plan
          : (check(plan, owners, list, running) ?? this.#checkOwn(plan, player.now!));
      const id = store.addDecision({
        ...{ objectiveId: going?.objective.id ?? 0, tool: 'plan', args: {}, why },
        ...{ input: String(messages.at(-1)!.content), ahead: false, modelMs: reply.totalMs },
        promptTokens: reply.usage.promptTokens,
        cachedTokens: reply.usage.cachedTokens,
        completionTokens: reply.usage.completionTokens,
      });
      if (typeof plan !== 'string' && !wrong) {
        const verdict = this.#take(plan, owners, list, running);
        store.endDecision(id, 'done', call!.function.arguments);
        this.#due = this.#stepsDue = null;
        this.#plannedAt = this.#now();
        store.keep(PLANNED, String(this.#plannedAt));
        return verdict;
      }
      store.endDecision(id, 'refused', `${wrong}\n${call?.function.arguments ?? reply.content}`);
      if (attempt >= TRIES) throw new ModelError('broken', `The plan could not be used: ${wrong}`);
      if (call) {
        messages.push(
          { role: 'assistant', content: reply.content || null, tool_calls: [call] },
          {
            role: 'tool',
            tool_call_id: call.id,
            content: `That could not be used: ${wrong}. Call plan again.`,
          },
        );
      }
    }
  }

  /**
   * Have the model keep or change the steps of what goes on (PLAN.md, section 8.6). Returns the
   * new ones, or null if they stand. Throws a ModelError if it does not answer.
   */
  async review(player: Player, going: Going, signal: AbortSignal): Promise<string[] | null> {
    const why = this.#stepsDue ?? '';
    const model = this.#o.model();
    if (!model) throw new ModelError('unreachable', 'No model server is set.');
    const { store } = this.#o;
    const input = this.#going(why, player, going).join('\n');
    // One try is enough, because the steps that there are still stand.
    this.#stepsDue = null;
    this.#reviewedAt = this.#now();
    const reply = await model.chat(
      {
        messages: [
          { role: 'system', content: STEPS_PROMPT },
          { role: 'user', content: input },
        ],
        ...{ tools: [stepsTool], effort: 'medium', maxTokens: REPLY_TOKENS },
        thinkingBudget: STEPS_THINKING_TOKENS,
      },
      { signal, timeoutMs: TIMEOUT_MS },
    );
    const [call] = reply.toolCalls;
    const made = call ? parseSteps(call.function.arguments) : 'there was no call of steps';
    const isWrong = typeof made === 'string';
    const id = store.addDecision({
      ...{ objectiveId: going.objective.id, tool: 'steps', args: {} },
      ...{ why: isWrong ? why : made.why, input, ahead: false, modelMs: reply.totalMs },
      promptTokens: reply.usage.promptTokens,
      cachedTokens: reply.usage.cachedTokens,
      completionTokens: reply.usage.completionTokens,
    });
    const said = call?.function.arguments ?? reply.content;
    store.endDecision(id, isWrong ? 'refused' : 'done', isWrong ? `${made}\n${said}` : said);
    if (isWrong || made.keep) return null;
    store.saveSteps(going.objective.id, made.steps);
    return made.steps;
  }

  /** Say in numbers what a goal in the owner's words asks for, or null if that is not clear. */
  async read(world: World, objective: Objective, signal: AbortSignal): Promise<ParsedGoal | null> {
    const model = this.#o.model();
    if (!model) throw new ModelError('unreachable', 'No model server is set.');
    const options = { signal, timeoutMs: TIMEOUT_MS };
    const { goal, spent, said } = await readGoal(model, world, objective.text, options);
    const why = 'This says what the goal asks for, so that it can be counted.';
    const id = this.#o.store.addDecision({ ...spent, objectiveId: objective.id, why });
    this.#o.store.endDecision(id, goal ? 'done' : 'refused', said);
    return goal;
  }

  get #rates(): (world: World) => Rates {
    const since = this.#now() - RATES_DAYS * DAY;
    return (world) => measuredRates(this.#o.store, world, since);
  }

  /** The methods for what these goals still ask for. */
  #methods(player: Player, goals: string[]): string[] {
    const { world, now } = player;
    const left = new Map<string, number>();
    for (const { skill, level } of goals.flatMap((text) => missing(now!, this.#o.goalOf(text)))) {
      left.set(skill, Math.max(level, left.get(skill) ?? 0));
    }
    const all = [...left].map(([skill, level]) => ({ skill, level }));
    return [...describeGoals(player, all, this.#rates(world!)).values()].flat();
  }

  /** What there is to know for the steps of what goes on. */
  #going(why: string, player: Player, going: Going): string[] {
    const { objective, ms } = going;
    const has = Object.entries(player.bank ?? {}).map(([item, n]) => `${item}×${n}`);
    return [
      `WHY NOW ${why}`,
      ...this.#standing(player),
      `RUNNING ${objective.text}, for ${Math.round(ms / MINUTE)} minutes so far.`,
      `STEPS ${objective.steps.map((step, i) => `${i + 1}. ${step}`).join(' ') || 'none'}`,
      ...(has.length > 0 ? [`BANK ${has.join(', ')}`] : []),
      ...this.#said(),
      ...this.#methods(player, [objective.text]),
      ...this.#earning(player),
    ];
  }

  /** How coins can be had, as nearly everything that is planned costs some. */
  #earning(player: Player): string[] {
    return describeEarning(player, null, MOST_EARNERS, this.#rates(player.world!));
  }

  #standing({ world, now, bank }: Player): string[] {
    return standing({
      ...{ world: world!, s: now!, bank, rates: NO_RATES },
      ...{ avoid: [], taken: [], waiting: [] },
    });
  }

  /** What is wrong with the goals that the model has put into its own words, or null. */
  #checkOwn({ order }: PlanArgs, s: Snapshot): string | null {
    for (const { id, goal } of order) {
      if (!OWN.test(id)) continue;
      if (!goal?.trim()) return `goal does not say what ${id} is`;
      const parsed = this.#o.goalOf(goal);
      if (/\bquest\b/i.test(goal) && !parsed.quests) return `${id} names no quest that there is`;
      if (isReached(s, parsed)) return `${id} is reached already`;
    }
    return null;
  }

  /**
   * What the owner has said lately, oldest first. What was said about a goal that is over counts
   * once more if no plan was made since, as it may have been about what comes next.
   */
  #heeded(): ChatMessage[] {
    return this.#o.store
      .messages()
      .filter((m) => m.from === 'owner' && m.at >= this.#now() - HEED_MS)
      .filter((m) => !m.over || m.at >= this.#plannedAt)
      .slice(-MOST_HEEDED);
  }

  #said(): string[] {
    return this.#heeded().map(
      (m) => `THE OWNER SAID ${duration(this.#now() - m.at)} ago: "${m.text}"`,
    );
  }

  #candidates(player: Player, going: Going | null): Candidate[] {
    const { store, restMs } = this.#o;
    const now = this.#now();
    const names = player.world!.quests.map((q) => q.name);
    return candidates({
      ...{ world: player.world!, s: player.now!, bank: player.bank },
      rates: this.#rates(player.world!),
      avoid: store
        .pastObjectives(MOST_PAST * 2)
        .filter((o) => o.status === 'blocked' || (o.status === 'dropped' && isOwners(o.reason)))
        .filter((o) => now - o.endedAt < restMs()),
      taken: [
        ...(going ? [going.objective.text] : []),
        ...store.goals().flatMap((g) => (g.source === 'owner' ? [g.text] : [])),
      ],
      waiting: store.ownerSteps().map((o) => o.quest),
      // Whatever the sentence is, a quest is looked for in it.
      named: this.#heeded().flatMap((m) => parseGoal(`do ${m.text}`, names).quests ?? []),
    });
  }

  #situation(
    why: string,
    player: Player,
    going: Going | null,
    owners: QueuedGoal[],
    list: Candidate[],
  ): string {
    const { store } = this.#o;
    const past = store.pastObjectives(MOST_PAST);
    const steps = (all: string[]) => (all.length > 0 ? ` The plan for it: ${all.join('; ')}.` : '');
    const lines = [
      `WHY NOW ${why}`,
      ...this.#standing(player),
      ...(past.length > 0
        ? ['RECENT', ...past.map((o) => `- ${o.text}: ${o.status}. ${o.reason}`)]
        : []),
      ...this.#said(),
      ...store
        .facts(this.#now() - RATES_DAYS * DAY)
        .slice(0, MOST_LESSONS)
        .map((f) => `NOTED ${f.about}: ${f.text}`),
      ...store.ownerSteps().map((o) => `WAITING FOR THE OWNER ${o.quest}: ${o.text}`),
      ...(going
        ? [
            `RUNNING ${RUNNING} ${going.objective.text}${going.objective.source === 'owner' ? " (the owner's goal, so it goes on)" : ''}, for ${Math.round(going.ms / MINUTE)} minutes so far${going.objective.minutes ? ` of about ${going.objective.minutes}` : ''}.${steps(going.objective.steps)}`,
          ]
        : []),
      ...(owners.length > 0 ? ["THE OWNER'S GOALS"] : []),
      ...owners.map(
        (g) => `${ownerId(g)} ${g.text}${g.until && g.until > this.#now() ? ' (rests)' : ''}`,
      ),
      ...this.#methods(player, [
        ...(going ? [going.objective.text] : []),
        ...owners.map((g) => g.text),
      ]),
      ...this.#earning(player),
      'CANDIDATES',
      ...list.map((c, i) => describeCandidate(`C${i + 1}`, c)),
    ];
    return lines.join('\n');
  }

  /** Save the plan. */
  #take(plan: PlanArgs, owners: QueuedGoal[], list: Candidate[], going: Objective | null): Verdict {
    const { store } = this.#o;
    const steps = new Map<number, string[]>();
    const own: NewGoal[] = [];
    let isFirst = false;
    for (const { id, goal, why, steps: how } of plan.order) {
      const owner = owners.find((g) => ownerId(g) === id);
      const candidate = list[Number(/^C(\d+)$/.exec(id)?.[1]) - 1];
      if (owner) steps.set(owner.id, how);
      else if (id === RUNNING && going) {
        if (own.length === 0) isFirst = true;
        else
          own.push({ text: going.text, source: 'qwen', why, steps: how, minutes: going.minutes });
        if (isFirst || going.source === 'owner') store.saveSteps(going.id, how);
      } else if (OWN.test(id) && goal && own.length < MOST_PLANNED) {
        own.push({ text: goal.trim(), source: 'qwen', why, steps: how });
      } else if (candidate && own.length < MOST_PLANNED) {
        const { text, minutes } = candidate;
        own.push({ text, minutes, source: 'qwen', why, steps: how });
      }
    }
    store.plan(steps, own);
    return !going || isFirst || going.source === 'owner' ? 'keep' : 'put off';
  }
}

const PLANNED = 'planned at';
/** The ids of goals that the model puts into its own words. */
const OWN = /^N\d+$/;
const ownerId = (g: QueuedGoal) => `G${g.id}`;
/** Whether it was the owner who ended a goal. */
const isOwners = (reason: string) => reason.startsWith('The owner');

/** A goal in the model's own words may be one of the list, and then it is that one. */
function withIds(
  { order }: PlanArgs,
  owners: QueuedGoal[],
  list: Candidate[],
  going: Objective | null,
): PlanArgs {
  const ids = new Map([
    ...list.map((c, i) => [c.text, `C${i + 1}`] as const),
    ...owners.map((g) => [g.text, ownerId(g)] as const),
    ...(going ? [[going.text, RUNNING] as const] : []),
  ]);
  return {
    order: order.map((o) =>
      OWN.test(o.id) ? { ...o, id: ids.get(o.goal?.trim() ?? '') ?? o.id } : o,
    ),
  };
}

/** What is wrong with a plan, or null. */
function check(
  { order }: PlanArgs,
  owners: QueuedGoal[],
  list: Candidate[],
  going: Objective | null,
): string | null {
  const ids = [
    ...(going ? [RUNNING] : []),
    ...owners.map(ownerId),
    ...list.map((_, i) => `C${i + 1}`),
  ];
  const strange = order.find((o) => !ids.includes(o.id) && !OWN.test(o.id));
  if (strange)
    return `there is no "${strange.id}", only ${ids.join(', ')}, and N1 for a goal of your own`;
  const twice = order.find((o, i) => order.findIndex((p) => p.id === o.id) !== i);
  if (twice) return `${twice.id} is there twice`;
  const own = order.filter((o) => !o.id.startsWith('G')).length;
  const least = Math.min(LEAST_PLANNED, ids.length - owners.length);
  if (own < least) return `it takes at least ${least} besides the owner's goals`;
  return null;
}
const LEAST_PLANNED = 3;
