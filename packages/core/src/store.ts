import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ChatMessage,
  DecisionTrace,
  GameEvent,
  GuideFix,
  Lesson,
  OwnerStep,
  QueuedGoal,
  TimelineEntry,
} from '@harness/protocol';
import type { SkillReport } from './skills/runner.ts';

const DAY_MS = 24 * 3_600_000;
/** How long the full traces of decisions are kept, unless the owner sets something else. */
export const KEEP_TRACE_DAYS = 14;

const SCHEMA = `
  CREATE TABLE objectives (
    id INTEGER PRIMARY KEY, text TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '', started_at INTEGER NOT NULL, ended_at INTEGER
  ) STRICT;
  CREATE TABLE decisions (
    id INTEGER PRIMARY KEY, objective_id INTEGER NOT NULL, at INTEGER NOT NULL,
    tool TEXT NOT NULL, args TEXT NOT NULL, why TEXT NOT NULL, input TEXT NOT NULL,
    result TEXT NOT NULL DEFAULT '', status TEXT, ahead INTEGER NOT NULL,
    model_ms INTEGER NOT NULL, prompt_tokens INTEGER NOT NULL, cached_tokens INTEGER NOT NULL,
    completion_tokens INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE skill_runs (
    id INTEGER PRIMARY KEY, decision_id INTEGER, objective_id INTEGER NOT NULL,
    started_at INTEGER NOT NULL, ms INTEGER NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL,
    status TEXT NOT NULL, reason TEXT NOT NULL, xp TEXT NOT NULL, items TEXT NOT NULL
  ) STRICT;
  CREATE TABLE events (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, type TEXT NOT NULL, detail TEXT NOT NULL
  ) STRICT;
  CREATE INDEX decisions_at ON decisions (at);
  CREATE INDEX events_at ON events (at);
  PRAGMA user_version = 1;
`;

/** Added in version 2. */
const MEMORY = `
  CREATE TABLE memory (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE facts (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, about TEXT NOT NULL, text TEXT NOT NULL,
    x INTEGER, z INTEGER, times INTEGER NOT NULL DEFAULT 1, at INTEGER NOT NULL,
    UNIQUE (kind, about, text)
  ) STRICT;
  PRAGMA user_version = 2;
`;

/** Added in version 3. The bank was in the memory table before. */
const HISTORY = `
  CREATE TABLE questions (
    id INTEGER PRIMARY KEY, objective_id INTEGER NOT NULL, at INTEGER NOT NULL,
    text TEXT NOT NULL, answer TEXT, answered_at INTEGER, dropped INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE progress (
    at INTEGER PRIMARY KEY, xp TEXT NOT NULL, quests TEXT NOT NULL
  ) STRICT;
  CREATE TABLE bank (
    id INTEGER PRIMARY KEY CHECK (id = 1), items TEXT NOT NULL, at INTEGER NOT NULL
  ) STRICT;
  INSERT INTO bank SELECT 1, value, 0 FROM memory WHERE key = 'bank' AND value != 'null';
  DELETE FROM memory WHERE key = 'bank';
  PRAGMA user_version = 3;
`;

/** Added in version 4: what comes later, and what the owner and the model have to tell each other. */
const PLANS = `
  ALTER TABLE objectives ADD COLUMN why TEXT NOT NULL DEFAULT '';
  ALTER TABLE objectives ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE objectives ADD COLUMN minutes INTEGER;
  CREATE TABLE goals (
    id INTEGER PRIMARY KEY, text TEXT NOT NULL, source TEXT NOT NULL, why TEXT NOT NULL,
    steps TEXT NOT NULL, minutes INTEGER, until INTEGER, place INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE owner_steps (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, quest TEXT NOT NULL, step TEXT NOT NULL,
    text TEXT NOT NULL, goal TEXT NOT NULL, done_at INTEGER
  ) STRICT;
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL,
    told INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE fixes (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, quest TEXT NOT NULL, step TEXT NOT NULL,
    guide TEXT NOT NULL, worked TEXT NOT NULL, dropped INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  PRAGMA user_version = 4;
`;

/** Added in version 5: what a job has used up and brought, with what lies in the bank. */
const STOCK = `
  ALTER TABLE skill_runs ADD COLUMN stock TEXT;
  PRAGMA user_version = 5;
`;

/** Added in version 6: the owner's goal that a message was about, and whether that is over. */
const TOPICS = `
  ALTER TABLE messages ADD COLUMN goal TEXT;
  ALTER TABLE messages ADD COLUMN over INTEGER NOT NULL DEFAULT 0;
  PRAGMA user_version = 6;
`;

/** Something learned about the world, by the model or by code. */
export interface Fact {
  kind: 'danger' | 'lesson';
  about: string;
  text: string;
  /** Where, if it is about a place. */
  x: number | null;
  z: number | null;
  times: number;
}

export interface Objective {
  id: number;
  text: string;
  startedAt: number;
  source: Source;
  why: string;
  /** How the model means to go about it. */
  steps: string[];
  /** About how long it takes, if that is known. */
  minutes: number | null;
}

/** A goal that is over. */
export interface PastObjective {
  text: string;
  source: Source;
  status: 'done' | 'dropped' | 'blocked';
  reason: string;
  endedAt: number;
}

/** A goal for later, as it is put into the queue. */
export type NewGoal = Pick<QueuedGoal, 'text' | 'source'> &
  Partial<Pick<QueuedGoal, 'why' | 'steps' | 'minutes' | 'until'>>;

/** Who wants it. Code only ever wants to pass the time usefully. */
export type Source = 'owner' | 'qwen' | 'code';

export interface NewDecision {
  objectiveId: number;
  tool: string;
  args: Record<string, unknown>;
  why: string;
  input: string;
  ahead: boolean;
  modelMs: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
}

/** Something the model wants to know from the owner. */
export interface Question {
  id: number;
  at: number;
  text: string;
  /** What it was about. An answer means nothing for any other goal. */
  goal: string;
  answer: string | null;
  answeredAt: number | null;
}

/** How far the character was at some time. */
export interface Milestone {
  at: number;
  xp: Record<string, number>;
  quests: { started: string[]; done: string[] };
}

export interface PastRun {
  objectiveId: number;
  tool: string;
  args: string;
  /** What the model asked for it for. */
  why: string;
  report: SkillReport;
}

const titles = {
  level_up: 'Level up',
  died: 'Death',
  quest_started: 'Quest begun',
  quest_done: 'Quest done',
  no_progress: 'No progress',
  model_away: 'Model away',
  random_event: 'Random event',
  disconnected: 'Connection lost',
  question: 'Question for you',
  answer: 'Your answer',
  owner_step: 'Waiting for you',
  message: 'Your message',
  guide_fix: 'A fix for a guide',
  objective: 'Goal',
};
/** What is worth telling later, besides decisions and goals. */
export type StoryKind = Exclude<keyof typeof titles, 'objective'>;

/** So many of the last jobs say how fast a skill goes, if they took this long together. */
const MOST_RATED = 500;
const LEAST_RATED_MS = 10 * 60_000;

type Row = Record<string, string | number | null>;

/** What was wanted, decided and done on one server, in one SQLite file. */
export class Store {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  /** Full traces are kept for so many days, the rest for ever. */
  keepTraceDays: number;
  #prunedAt = 0;

  /** Use ":memory:" for a store that is not kept. */
  constructor(file: string, now: () => number = Date.now, keepTraceDays = KEEP_TRACE_DAYS) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    this.#now = now;
    this.keepTraceDays = keepTraceDays;
    this.#db = new DatabaseSync(file);
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    const version = (this.#db.prepare('PRAGMA user_version').get() as Row)['user_version'];
    if (version === 0) this.#db.exec(`BEGIN; ${SCHEMA} COMMIT;`);
    if (Number(version) < 2) this.#db.exec(`BEGIN; ${MEMORY} COMMIT;`);
    if (Number(version) < 3) this.#db.exec(`BEGIN; ${HISTORY} COMMIT;`);
    if (Number(version) < 4) this.#db.exec(`BEGIN; ${PLANS} COMMIT;`);
    if (Number(version) < 5) this.#db.exec(`BEGIN; ${STOCK} COMMIT;`);
    if (Number(version) < 6) this.#db.exec(`BEGIN; ${TOPICS} COMMIT;`);
    this.closeDecisions();
    this.prune();
  }

  close(): void {
    this.#db.close();
  }

  /** Clear the traces that are too old. */
  prune(): void {
    this.#prunedAt = this.#now();
    this.#db
      .prepare("UPDATE decisions SET input = '', result = '' WHERE at < ? AND input != ''")
      .run(this.#now() - this.keepTraceDays * DAY_MS);
  }

  /** What the bank held when it was last open, and when. Null if that is not known. */
  get bank(): { items: Record<string, number>; at: number } | null {
    const row = this.#db.prepare('SELECT items, at FROM bank').get() as Row | undefined;
    return row ? { items: counts(row['items']), at: Number(row['at']) } : null;
  }

  saveBank(items: Record<string, number>): void {
    this.#db
      .prepare('INSERT OR REPLACE INTO bank (id, items, at) VALUES (1, ?, ?)')
      .run(JSON.stringify(items), this.#now());
  }

  addProgress(xp: Record<string, number>, quests: Milestone['quests']): void {
    this.#db
      .prepare('INSERT OR REPLACE INTO progress (at, xp, quests) VALUES (?, ?, ?)')
      .run(this.#now(), JSON.stringify(xp), JSON.stringify(quests));
  }

  /** How far the character was, since then, oldest first. */
  progress(since = 0): Milestone[] {
    const rows = this.#db
      .prepare('SELECT * FROM progress WHERE at >= ? ORDER BY at')
      .all(since) as Row[];
    return rows.map((row) => ({
      at: Number(row['at']),
      xp: counts(row['xp']),
      quests: JSON.parse(String(row['quests'])) as Milestone['quests'],
    }));
  }

  /** The model wants to know something from the owner. */
  ask(objectiveId: number, text: string): void {
    this.#db
      .prepare('INSERT INTO questions (objective_id, at, text) VALUES (?, ?, ?)')
      .run(objectiveId, this.#now(), text);
    this.addEvent('question', text);
  }

  /** Returns the question that this answers, or null if it is not open any more. */
  answer(id: number, answer: string): Question | null {
    const open = this.questions().find((q) => q.id === id && q.answer === null);
    if (!open) return null;
    const answeredAt = this.#now();
    this.#db
      .prepare('UPDATE questions SET answer = ?, answered_at = ? WHERE id = ?')
      .run(answer, answeredAt, id);
    this.addEvent('answer', answer);
    return { ...open, answer, answeredAt };
  }

  /** What was asked since the owner last gave a goal, oldest first. */
  questions(): Question[] {
    const rows = this.#db
      .prepare(
        `SELECT q.*, coalesce(o.text, '') AS goal FROM questions q
         LEFT JOIN objectives o ON o.id = q.objective_id WHERE dropped = 0 ORDER BY q.id`,
      )
      .all() as Row[];
    return rows.map((row) => ({
      id: Number(row['id']),
      at: Number(row['at']),
      text: String(row['text']),
      goal: String(row['goal']),
      answer: row['answer'] === null ? null : String(row['answer']),
      answeredAt: row['answered_at'] === null ? null : Number(row['answered_at']),
    }));
  }

  /** Once a goal is over, what was asked for it does not matter any more. Without one, all goals. */
  dropQuestions(goal: string | null = null): void {
    this.#db
      .prepare(
        `UPDATE questions SET dropped = 1
         WHERE ? IS NULL OR objective_id IN (SELECT id FROM objectives WHERE text = ?)`,
      )
      .run(goal, goal);
  }

  /** A small thing to know again after a restart. */
  keep(key: string, value: string): void {
    this.#db.prepare('INSERT OR REPLACE INTO memory (key, value) VALUES (?, ?)').run(key, value);
  }

  recall(key: string): string | null {
    const row = this.#db.prepare('SELECT value FROM memory WHERE key = ?').get(key) as
      Row | undefined;
    return row ? String(row['value']) : null;
  }

  /** Save a fact, or count it once more if it is known already. */
  addFact(f: Omit<Fact, 'times'>): void {
    this.#db
      .prepare(
        `INSERT INTO facts (kind, about, text, x, z, at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (kind, about, text) DO UPDATE SET times = times + 1, at = excluded.at`,
      )
      .run(f.kind, f.about, f.text, f.x, f.z, this.#now());
  }

  /** Facts learned or confirmed since then, newest first. */
  facts(since: number): Fact[] {
    const rows = this.#db
      .prepare('SELECT * FROM facts WHERE at >= ? ORDER BY at DESC, id DESC')
      .all(since) as Row[];
    return rows.map((row) => ({
      kind: row['kind'] as Fact['kind'],
      about: String(row['about']),
      text: String(row['text']),
      x: row['x'] === null ? null : Number(row['x']),
      z: row['z'] === null ? null : Number(row['z']),
      times: Number(row['times']),
    }));
  }

  /** What the model has noted since then, newest first. */
  lessons(since: number): Lesson[] {
    const rows = this.#db
      .prepare("SELECT * FROM facts WHERE kind = 'lesson' AND at >= ? ORDER BY at DESC, id DESC")
      .all(since) as Row[];
    return rows.map((row) => ({
      id: Number(row['id']),
      at: Number(row['at']),
      about: String(row['about']),
      text: String(row['text']),
    }));
  }

  deleteLesson(id: number): void {
    this.#db.prepare("DELETE FROM facts WHERE id = ? AND kind = 'lesson'").run(id);
  }

  objective(): Objective | null {
    const row = this.#db
      .prepare("SELECT * FROM objectives WHERE status = 'active' ORDER BY id DESC LIMIT 1")
      .get() as Row | undefined;
    if (!row) return null;
    return {
      id: Number(row['id']),
      text: String(row['text']),
      startedAt: Number(row['started_at']),
      source: row['source'] as Source,
      why: String(row['why']),
      steps: texts(row['steps']),
      minutes: numberOrNull(row['minutes']),
    };
  }

  startObjective(
    text: string,
    source: Source,
    { why = '', steps = [], minutes = null }: Partial<NewGoal> = {},
  ): Objective {
    const startedAt = this.#now();
    const { lastInsertRowid } = this.#db
      .prepare(
        `INSERT INTO objectives (text, source, status, started_at, why, steps, minutes)
         VALUES (?, ?, 'active', ?, ?, ?, ?)`,
      )
      .run(text, source, startedAt, why, JSON.stringify(steps), minutes);
    return { id: Number(lastInsertRowid), text, startedAt, source, why, steps, minutes };
  }

  /** The model has thought again about how to go about it. */
  saveSteps(id: number, steps: string[]): void {
    this.#db.prepare('UPDATE objectives SET steps = ? WHERE id = ?').run(JSON.stringify(steps), id);
  }

  /** The goals that ended last, newest first. */
  pastObjectives(most: number): PastObjective[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM objectives WHERE status != 'active' AND source != 'code'
         ORDER BY ended_at DESC, id DESC LIMIT ?`,
      )
      .all(most) as Row[];
    return rows.map((row) => ({
      text: String(row['text']),
      source: row['source'] as Source,
      status: row['status'] as PastObjective['status'],
      reason: String(row['reason']),
      endedAt: Number(row['ended_at']),
    }));
  }

  /** What comes later: the owner's goals first, then those of the model. */
  goals(): QueuedGoal[] {
    const rows = this.#db
      .prepare("SELECT * FROM goals ORDER BY source != 'owner', place, id")
      .all() as Row[];
    return rows.map((row) => ({
      id: Number(row['id']),
      text: String(row['text']),
      source: row['source'] as QueuedGoal['source'],
      why: String(row['why']),
      steps: texts(row['steps']),
      minutes: numberOrNull(row['minutes']),
      until: numberOrNull(row['until']),
    }));
  }

  /** Put a goal behind those of the same source, or before them. */
  addGoal(g: NewGoal, where: 'first' | 'last' = 'last'): void {
    const { low, high } = this.#db
      .prepare('SELECT min(place) AS low, max(place) AS high FROM goals')
      .get() as { low: number | null; high: number | null };
    this.#db
      .prepare(
        `INSERT INTO goals (text, source, why, steps, minutes, until, place)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        g.text,
        g.source,
        g.why ?? '',
        JSON.stringify(g.steps ?? []),
        g.minutes ?? null,
        g.until ?? null,
        where === 'first' ? (low ?? 0) - 1 : (high ?? 0) + 1,
      );
  }

  removeGoal(id: number): void {
    this.#db.prepare('DELETE FROM goals WHERE id = ?').run(id);
  }

  /** The model has made another plan. The owner's goals stay, with what it thinks of them. */
  plan(steps: Map<number, string[]>, own: NewGoal[]): void {
    this.#db.exec("DELETE FROM goals WHERE source = 'qwen'");
    for (const [id, list] of steps) {
      this.#db.prepare('UPDATE goals SET steps = ? WHERE id = ?').run(JSON.stringify(list), id);
    }
    for (const goal of own) this.addGoal(goal);
  }

  /** Move a goal past its neighbour. One of the model's that goes to the top becomes the owner's. */
  moveGoal(id: number, way: 'up' | 'down'): void {
    const all = this.goals();
    const i = all.findIndex((g) => g.id === id);
    const goal = all[i];
    if (!goal) return;
    const other = all[way === 'up' ? i - 1 : i + 1];
    if (other?.source !== goal.source) {
      if (way === 'down' || goal.source === 'owner') return;
      this.removeGoal(id);
      this.addGoal({ ...goal, source: 'owner' });
      return;
    }
    const place = this.#db.prepare('SELECT place FROM goals WHERE id = ?');
    const [mine, theirs] = [goal.id, other.id].map((n) => Number((place.get(n) as Row)['place']));
    const set = this.#db.prepare('UPDATE goals SET place = ? WHERE id = ?');
    set.run(theirs!, goal.id);
    set.run(mine!, other.id);
  }

  /** What the owner has to do by hand, oldest first. */
  ownerSteps(): (OwnerStep & { goal: string })[] {
    const rows = this.#db
      .prepare('SELECT * FROM owner_steps WHERE done_at IS NULL ORDER BY id')
      .all() as Row[];
    return rows.map((row) => ({
      id: Number(row['id']),
      at: Number(row['at']),
      quest: String(row['quest']),
      step: String(row['step']),
      text: String(row['text']),
      goal: String(row['goal']),
    }));
  }

  /** `goal` is what is taken up again afterwards. False if it waits already. */
  addOwnerStep(s: Pick<OwnerStep, 'quest' | 'step' | 'text'>, goal: string): boolean {
    if (this.ownerSteps().some((o) => o.quest === s.quest && o.step === s.step)) return false;
    this.#db
      .prepare('INSERT INTO owner_steps (at, quest, step, text, goal) VALUES (?, ?, ?, ?, ?)')
      .run(this.#now(), s.quest, s.step, s.text, goal);
    this.addEvent('owner_step', `${s.quest}: ${s.text}`);
    return true;
  }

  endOwnerStep(id: number): void {
    this.#db.prepare('UPDATE owner_steps SET done_at = ? WHERE id = ?').run(this.#now(), id);
  }

  addMessage(from: ChatMessage['from'], text: string): void {
    this.#db
      .prepare('INSERT INTO messages (at, sender, text) VALUES (?, ?, ?)')
      .run(this.#now(), from, text);
    if (from === 'owner') this.addEvent('message', text);
  }

  /** What was said, oldest first. */
  messages(most = 100): ChatMessage[] {
    const rows = this.#db
      .prepare('SELECT * FROM messages ORDER BY id DESC LIMIT ?')
      .all(most) as Row[];
    return rows.reverse().map((row) => ({
      id: Number(row['id']),
      at: Number(row['at']),
      from: row['sender'] as ChatMessage['from'],
      text: String(row['text']),
      over: row['over'] === 1,
    }));
  }

  /** Returns what it said, or null if there is no such message. */
  deleteMessage(id: number): string | null {
    const row = this.#db.prepare('DELETE FROM messages WHERE id = ? RETURNING text').get(id) as
      Row | undefined;
    return row ? String(row['text']) : null;
  }

  /** Once the owner's goal is over, what was said about it does not hold any more. */
  closeMessages(goal: string): void {
    this.#db.prepare('UPDATE messages SET over = 1 WHERE goal = ?').run(goal);
  }

  /**
   * What the owner has said that the model has not read, and mark it as read. `goal` is the
   * owner's goal that it is about, or null if there is none.
   */
  takeMessages(goal: string | null): string[] {
    const rows = this.#db
      .prepare("SELECT text FROM messages WHERE sender = 'owner' AND told = 0 ORDER BY id")
      .all() as Row[];
    this.#db
      .prepare("UPDATE messages SET told = 1, goal = ? WHERE sender = 'owner' AND told = 0")
      .run(goal);
    return rows.map((row) => String(row['text']));
  }

  get hasMessages(): boolean {
    const find = "SELECT 1 FROM messages WHERE sender = 'owner' AND told = 0 LIMIT 1";
    return this.#db.prepare(find).get() !== undefined;
  }

  addFix(fix: Omit<GuideFix, 'id' | 'at'>): void {
    this.#db
      .prepare('INSERT INTO fixes (at, quest, step, guide, worked) VALUES (?, ?, ?, ?, ?)')
      .run(this.#now(), fix.quest, fix.step, fix.guide, JSON.stringify(fix.worked));
    this.addEvent('guide_fix', `${fix.quest}, step "${fix.step}"`);
  }

  /** What the owner has not looked at yet, newest first. */
  fixes(): GuideFix[] {
    const rows = this.#db
      .prepare('SELECT * FROM fixes WHERE dropped = 0 ORDER BY id DESC')
      .all() as Row[];
    return rows.map((row) => ({
      id: Number(row['id']),
      at: Number(row['at']),
      quest: String(row['quest']),
      step: String(row['step']),
      guide: String(row['guide']),
      worked: texts(row['worked']),
    }));
  }

  dropFix(id: number): void {
    this.#db.prepare('UPDATE fixes SET dropped = 1 WHERE id = ?').run(id);
  }

  /** Experience for each hour of the jobs that gave most of it, by skill. */
  rates(since: number): Record<string, number> {
    const all = this.#rated(since, (skill) => skill);
    return Object.fromEntries(all.map(({ key, rate }) => [key, rate]));
  }

  /** The same for each thing that was gathered, made, fought and so on, as it was called then. */
  methodRates(since: number): { skill: string; name: string; rate: number }[] {
    const split = '\n';
    return this.#rated(since, (skill, row) => {
      const args = JSON.parse(String(row['args'])) as Record<string, unknown>;
      const name = METHOD_ARGS.map((k) => args[k]).find((v) => typeof v === 'string');
      return name === undefined ? null : `${skill}${split}${String(name)}`;
    }).map(({ key, rate }) => {
      const [skill = '', name = ''] = key.split(split);
      return { skill, name, rate };
    });
  }

  #rated(
    since: number,
    keyOf: (skill: string, row: Row) => string | null,
  ): { key: string; rate: number }[] {
    const rows = this.#db
      .prepare('SELECT ms, xp, args FROM skill_runs WHERE started_at >= ? ORDER BY id DESC LIMIT ?')
      .all(since, MOST_RATED) as Row[];
    const sums = new Map<string, { xp: number; ms: number }>();
    for (const row of rows) {
      const gains = Object.entries(counts(row['xp']));
      const most = Math.max(0, ...gains.map(([, n]) => n));
      for (const [skill, xp] of gains) {
        // Hitpoints come with every fight.
        if (xp < most && skill !== 'hitpoints') continue;
        const key = keyOf(skill, row);
        if (key === null) continue;
        const sum = sums.get(key) ?? { xp: 0, ms: 0 };
        sums.set(key, { xp: sum.xp + xp, ms: sum.ms + Number(row['ms']) });
      }
    }
    return [...sums]
      .filter(([, { ms }]) => ms >= LEAST_RATED_MS)
      .map(([key, { xp, ms }]) => ({ key, rate: Math.round((xp * 3_600_000) / ms) }));
  }

  endObjective(id: number, status: 'done' | 'dropped' | 'blocked', reason: string): void {
    this.#db
      .prepare('UPDATE objectives SET status = ?, reason = ?, ended_at = ? WHERE id = ?')
      .run(status, reason, this.#now(), id);
  }

  addDecision(d: NewDecision): number {
    if (this.#now() - this.#prunedAt > DAY_MS) this.prune();
    const { lastInsertRowid } = this.#db
      .prepare(
        `INSERT INTO decisions (objective_id, at, tool, args, why, input, ahead, model_ms,
           prompt_tokens, cached_tokens, completion_tokens)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.objectiveId,
        this.#now(),
        d.tool,
        JSON.stringify(d.args),
        d.why,
        d.input,
        Number(d.ahead),
        Math.round(d.modelMs),
        d.promptTokens,
        d.cachedTokens,
        d.completionTokens,
      );
    return Number(lastInsertRowid);
  }

  /** Mark what was going on when play ended. */
  closeDecisions(): void {
    this.#db.exec("UPDATE decisions SET status = 'interrupted' WHERE status IS NULL");
  }

  endDecision(id: number, status: string, result: string): void {
    this.#db
      .prepare('UPDATE decisions SET status = ?, result = ? WHERE id = ?')
      .run(status, result, id);
  }

  addRun(
    decisionId: number | null,
    objectiveId: number,
    tool: string,
    args: Record<string, unknown>,
    r: SkillReport,
  ): void {
    this.#db
      .prepare(
        `INSERT INTO skill_runs (decision_id, objective_id, started_at, ms, tool, args, status,
           reason, xp, items, stock) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        decisionId,
        objectiveId,
        this.#now() - r.ms,
        r.ms,
        tool,
        JSON.stringify(args),
        r.status,
        r.reason,
        JSON.stringify(r.xp),
        JSON.stringify(r.items),
        r.stock ? JSON.stringify(r.stock) : null,
      );
  }

  /** The last skills run for an objective, or for any of them, oldest first. */
  lastRuns(objectiveId: number | null, most: number): PastRun[] {
    const rows = this.#db
      .prepare(
        `SELECT r.*, d.why FROM skill_runs r LEFT JOIN decisions d ON d.id = r.decision_id
         WHERE ? IS NULL OR r.objective_id = ? ORDER BY r.id DESC LIMIT ?`,
      )
      .all(objectiveId, objectiveId, most) as Row[];
    return rows.reverse().map((row) => ({
      objectiveId: Number(row['objective_id']),
      tool: String(row['tool']),
      args: String(row['args']),
      why: String(row['why'] ?? ''),
      report: {
        status: row['status'] as SkillReport['status'],
        reason: String(row['reason']),
        ms: Number(row['ms']),
        xp: counts(row['xp']),
        items: counts(row['items']),
        ...(row['stock'] !== null && { stock: counts(row['stock']) }),
      },
    }));
  }

  /** Keep the events that tell the story: levels, quests and deaths. */
  addEvents(events: GameEvent[]): void {
    for (const e of events) {
      const detail =
        e.type === 'level_up'
          ? `${e.skill} ${e.level}`
          : e.type === 'quest_started' || e.type === 'quest_done'
            ? e.quest
            : e.type === 'died'
              ? 'The character died'
              : '';
      if (detail) this.addEvent(e.type as StoryKind, detail);
    }
  }

  addEvent(type: StoryKind, detail: string): void {
    this.#db
      .prepare('INSERT INTO events (at, type, detail) VALUES (?, ?, ?)')
      .run(this.#now(), type, detail);
  }

  /** Newest first. */
  timeline(most = 100): TimelineEntry[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM (
           SELECT 'd' || d.id AS id, d.at, 'decision' AS kind, d.tool AS title, d.args,
             d.why AS text, coalesce(r.status, d.status) AS status, coalesce(r.reason, '') AS result
           FROM decisions d LEFT JOIN skill_runs r ON r.decision_id = d.id
           UNION ALL
           SELECT 'e' || id, at, 'event', type, '', detail, NULL, '' FROM events
           UNION ALL
           SELECT 'o' || id, started_at, 'objective', 'objective', '', text, status, reason
           FROM objectives
         ) ORDER BY at DESC, kind = 'objective', id DESC LIMIT ?`,
      )
      .all(most) as Row[];
    return rows.map((row) => ({
      id: String(row['id']),
      at: Number(row['at']),
      kind: row['kind'] as TimelineEntry['kind'],
      title:
        row['kind'] === 'decision'
          ? callText(String(row['title']), JSON.parse(String(row['args'])) as object)
          : titles[row['title'] as StoryKind | 'objective'],
      text: String(row['text']),
      status: row['status'] === null ? null : String(row['status']),
      result: String(row['result']),
    }));
  }

  trace(id: string): DecisionTrace | null {
    const row = this.#db
      .prepare(
        `SELECT d.*, r.ms, r.xp, r.items FROM decisions d
         LEFT JOIN skill_runs r ON r.decision_id = d.id WHERE d.id = ?`,
      )
      .get(Number(id.replace(/^d/, '')) || 0) as Row | undefined;
    if (!row || !id.startsWith('d')) return null;
    return {
      input: String(row['input']),
      call: `${row['tool']} ${row['args']}`,
      result: String(row['result']),
      modelMs: Number(row['model_ms']),
      promptTokens: Number(row['prompt_tokens']),
      cachedTokens: Number(row['cached_tokens']),
      completionTokens: Number(row['completion_tokens']),
      ahead: row['ahead'] === 1,
      skillMs: row['ms'] === null ? null : Number(row['ms']),
      xp: counts(row['xp']),
      items: counts(row['items']),
    };
  }
}

/** What the arguments of the jobs that train something call the way to do it. */
const METHOD_ARGS = ['method', 'resource', 'product', 'npc', 'course', 'bones', 'spell', 'target'];

/** The way of working that a job stands for. Whom a spell is cast at makes no other way of it. */
export function methodOf({ tool, args }: Pick<PastRun, 'tool' | 'args'>): string {
  const a = JSON.parse(args) as Record<string, unknown>;
  const names = tool === 'fight' ? ['style', 'spell'] : METHOD_ARGS;
  return [tool, ...names.map((k) => a[k] ?? '')].join(' ').toLowerCase();
}

const texts = (json: unknown) => JSON.parse(String(json)) as string[];
const numberOrNull = (value: unknown) => (value === null ? null : Number(value));
const counts = (json: unknown) =>
  JSON.parse(typeof json === 'string' ? json : '{}') as Record<string, number>;

/** A call in a few plain words, such as "gather iron_ore until level 15". */
export function callText(tool: string, args: object): string {
  const a = args as Record<string, unknown>;
  const until = (a['until'] ?? {}) as Record<string, number | null>;
  const deals = (['sell', 'buy'] as const).flatMap((k) => {
    const list = (a[k] ?? []) as { item: string; amount: number | null }[];
    const some = list.map((i) => (i.amount === null ? `all ${i.item}` : `${i.amount} ${i.item}`));
    return some.length > 0 ? [`${k} ${some.join(', ')}`] : [];
  });
  const main = [
    'shop',
    'goal',
    'place',
    'quest',
    'npc',
    'resource',
    'product',
    'spell',
    'course',
    'bones',
    'skill',
    'method',
    'item',
    'target',
    'option',
    'items',
    'evidence',
    'fact',
    'question',
    'problem',
    'text',
  ]
    .filter((k) => a[k] !== undefined && a[k] !== null)
    .map((k) => (k === 'product' && a['amount'] ? `${a['amount']} ${a[k]}` : String(a[k])));
  const area = a['area'] ? [`at ${String(a['area'])}`] : [];
  const ends = [
    (until['level'] ?? a['level']) ? `to level ${until['level'] ?? a['level']}` : '',
    until['count'] ? `${until['count']} times` : '',
    until['minutes'] ? `for ${until['minutes']} min` : '',
  ].filter(Boolean);
  return [tool.replaceAll('_', ' '), ...main, ...deals, ...area, ends.join(' or ')]
    .filter(Boolean)
    .join(' ');
}
