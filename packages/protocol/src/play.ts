/** Something to do later. The owner's goals come before Qwen's own. */
export interface QueuedGoal {
  id: number;
  text: string;
  source: 'owner' | 'qwen';
  /** Why Qwen wants it. Empty for the owner's. */
  why: string;
  /** How Qwen means to go about it. */
  steps: string[];
  /** About how long it takes, if that is known. */
  minutes: number | null;
  /** It rests until then, because it made no progress. */
  until: number | null;
}

/** Something that only the owner can do in the game. */
export interface OwnerStep {
  id: number;
  at: number;
  quest: string;
  /** The step of the guide. */
  step: string;
  /** What to do, in plain words. */
  text: string;
}

export interface ChatMessage {
  id: number;
  at: number;
  from: 'owner' | 'qwen';
  text: string;
  /** The owner's goal that it was said about is over, so Qwen is not reminded of it any more. */
  over: boolean;
}

/** Something that Qwen has noted for later. */
export interface Lesson {
  id: number;
  at: number;
  about: string;
  text: string;
}

/** What worked where a guide did not, for the owner to look at. */
export interface GuideFix {
  id: number;
  at: number;
  quest: string;
  step: string;
  /** What the guide says. */
  guide: string;
  /** What was done instead. */
  worked: string[];
}

export interface ProgressView {
  quests: {
    name: string;
    state: 'done' | 'begun' | 'open';
    points: number;
    /** The harness has a guide for it. */
    guide: boolean;
    /** It cannot go on without the owner. */
    waits: boolean;
  }[];
  skills: {
    name: string;
    level: number;
    /** Experience for each hour of this work, or null if it has not been done lately. */
    xpPerHour: number | null;
    /** Hours to level 99, or null if that cannot be told. */
    hours: number | null;
  }[];
  /** Hours of play to the end of all that can be reckoned. */
  hoursLeft: number;
  fixes: GuideFix[];
}

/** What the AI is doing, for the window. */
export interface PlayState {
  /** How Qwen means to reach the objective. */
  steps: string[];
  /** What comes after the objective, in this order. */
  queue: QueuedGoal[];
  /** What waits for the owner to do it by hand. */
  waiting: OwnerStep[];
  objective: string | null;
  /** The owner's goal, while it rests because it made no progress. */
  resting: { text: string; until: number } | null;
  /** The measurable parts of the objective. */
  parts: { label: string; now: number; goal: number }[];
  /** The skill that is running, in plain words. */
  doing: string | null;
  /** How far along the skill is, from 0 to 1, if that can be known. */
  share: number | null;
  /** The model's reason for what it is doing. */
  why: string | null;
  /** What it has already chosen to do next. */
  next: string | null;
  /** Part of the playing time with no skill running, from 0 to 1. */
  idleShare: number | null;
  /** Playing time since the last progress. Null when there is no goal to make progress on. */
  quietMs: number | null;
  /** The model cannot be reached or does not answer properly. */
  problem: string | null;
  /** What the model has asked the owner, and has no answer to yet. */
  questions: { id: number; text: string }[];
}

/** How the model server does, over its last few hundred answers. */
export interface ModelSummary {
  /** Since the app was started. */
  requests: number;
  errors: number;
  lastError: { at: number; text: string } | null;
  /** From question to answer: half of them are faster than this. */
  delayMs: number | null;
  /** One in twenty takes longer than this. */
  slowMs: number | null;
  tokensPerSecond: number | null;
  /** The part of what is sent that the server still knew, from 0 to 1. */
  cacheRate: number | null;
}

export interface TimelineEntry {
  id: string;
  at: number;
  kind: 'decision' | 'event' | 'objective';
  title: string;
  /** The model's reason, or details. */
  text: string;
  /** How it ended. Null while it goes on. */
  status: string | null;
  result: string;
}

/** Everything kept about one decision. */
export interface DecisionTrace {
  /** What the model was told since the decision before. */
  input: string;
  call: string;
  result: string;
  modelMs: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  /** Asked while the skill before it was still running. */
  ahead: boolean;
  skillMs: number | null;
  xp: Record<string, number>;
  items: Record<string, number>;
}
