/** What the AI is doing, for the window. */
export interface PlayState {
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
  /** The model cannot be reached or does not answer properly. */
  problem: string | null;
  /** What the model has asked the owner, and has no answer to yet. */
  questions: { id: number; text: string }[];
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
