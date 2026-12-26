/** What the owner wants to hear about when the window is closed. */
export type NoticeKind =
  'died' | 'quest_done' | 'no_progress' | 'model_away' | 'needs_owner' | 'question' | 'owner_step';

const titles: Record<NoticeKind, string> = {
  died: 'The character died',
  quest_done: 'A quest is done',
  no_progress: 'No progress',
  model_away: 'The model is away',
  needs_owner: 'The harness needs you',
  question: 'Qwen has a question',
  owner_step: 'A quest waits for you',
};
/** The same kind of news is not told more often than this. */
const APART_MS = 10 * 60_000;

/** Decides what to tell the owner, and shows each thing once. */
export class Notices {
  readonly #show: (title: string, body: string) => void;
  readonly #now: () => number;
  readonly #told = new Map<NoticeKind, number>();
  #needed = false;

  constructor(show: (title: string, body: string) => void, now: () => number = Date.now) {
    this.#show = show;
    this.#now = now;
  }

  send(kind: NoticeKind, body: string): void {
    const now = this.#now();
    if (now - (this.#told.get(kind) ?? -Infinity) < APART_MS) return;
    this.#told.set(kind, now);
    this.#show(titles[kind], body);
  }

  /** Call with every look at the supervisor. Tells when the owner begins to be needed. */
  watch(needsOwner: boolean, why: string): void {
    if (needsOwner && !this.#needed) this.send('needs_owner', why);
    this.#needed = needsOwner;
  }
}
