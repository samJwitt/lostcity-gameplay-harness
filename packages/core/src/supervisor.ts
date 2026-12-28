import type { ClientStatus, GameBridge, Mode, SupervisorState } from '@harness/protocol';
import { loginProblem } from './login-problem.ts';

export interface Account {
  name: string;
  password: string;
}

export interface SupervisorOptions {
  bridge: GameBridge;
  account(): Account | null;
  /** Called when the server refuses a name. Return true if there is a new one to try. */
  onRefused?(): Promise<boolean>;
  onLogin?(): void;
  /** The character was thrown out of the game, and not by the harness. */
  onLost?(why: string): void;
  /** Whether the character can be left alone where it is. Without this it always can. */
  isSafe?(): boolean;
  now?: () => number;
}

const STALL_MS = 10_000;
const LOAD_MS = 5 * 60_000;
const BUSY_MS = 90_000;
const LOGOUT_RETRY_MS = 15_000;
/** The way to somewhere safe may take so long. Then the character logs out where it is. */
const LEAVE_MS = 4 * 60_000;
/** The page is loaded again once a day, because its memory grows. */
const PAGE_MS = 24 * 3_600_000;

/** Keeps the character logged in. Call tick() about once a second. */
export class Supervisor {
  mode: Mode = 'run';
  state: SupervisorState = 'starting';
  detail = 'Loading the game';
  needsOwner = false;
  status: ClientStatus | null = null;
  loggedInSince: number | null = null;
  reconnects = 0;
  /** Why there is no use in being logged in right now. The character logs out until it is null. */
  rest: string | null = null;

  readonly #o: SupervisorOptions;
  readonly #now: () => number;
  #ticking = false;
  #lastTick = 0;
  #lastCycle = -1;
  /** When the page last showed signs of life. */
  #alive: number;
  #pageStarted: number;
  #busySince: number | null = null;
  #attempted = false;
  #nextLogin = 0;
  #reloads = 0;
  #logoutAsked = 0;
  /** Since when the character has been on its way out. */
  #leavingSince: number | null = null;
  /** Do not go anywhere first. */
  #hurry = false;
  /** It was this that logged the character out. */
  #left = false;
  #pageSince: number;

  constructor(options: SupervisorOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#alive = this.#pageStarted = this.#pageSince = this.#lastTick = this.#now();
  }

  /** The character should go somewhere safe now, because it is about to log out. */
  get leaving(): boolean {
    return this.#leavingSince !== null && !this.#hurry;
  }

  /** `hurry` logs out right where the character is. */
  async setMode(mode: Mode, hurry = false): Promise<void> {
    this.mode = mode;
    this.#logoutAsked = 0;
    this.#hurry = hurry;
    if (mode === 'run' || mode === 'pause') this.retry();
    await this.#o.bridge.setOwnerControl(mode === 'owner');
    await this.tick();
  }

  /** Try to log in again at once, for example after the owner changed the account. */
  retry(): void {
    this.needsOwner = false;
    this.#nextLogin = 0;
  }

  async pageCrashed(): Promise<void> {
    await this.#reload('The game page crashed. Loading it again.');
  }

  async tick(): Promise<void> {
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      await this.#tick();
    } finally {
      this.#ticking = false;
    }
  }

  async #tick(): Promise<void> {
    const now = this.#now();
    if (now - this.#lastTick > 15_000) {
      // The Mac was asleep. Give the page a moment before calling it stuck.
      this.#alive = this.#pageStarted = now;
      this.#busySince = null;
    }
    this.#lastTick = now;

    const status = await this.#o.bridge.status().catch(() => null);
    this.status = status;
    if (status && status.loopCycle !== this.#lastCycle) this.#alive = now;
    if (status) this.#lastCycle = status.loopCycle;

    const waiting = status && (status.loginBusy || status.reconnecting);
    this.#busySince = waiting ? (this.#busySince ?? now) : null;

    if (status?.fault) return this.#reload(status.fault);
    if (!status?.ready) {
      if (now - this.#pageStarted > LOAD_MS) return this.#reload('The game did not load.');
      if (this.loggedInSince !== null) this.#lost('The game page started over.');
      return this.#set(this.#reloads > 0 ? 'recovering' : 'starting', 'Loading the game');
    }
    // The client's loop stands still while it reconnects, so that has its own, longer limit.
    if (this.#busySince !== null && now - this.#busySince > BUSY_MS) {
      return this.#reload('The login did not finish.');
    }
    if (!waiting && now - this.#alive > STALL_MS) return this.#reload('The game stopped running.');

    if (status.ingame) return this.#inGame(now);
    if (this.loggedInSince !== null) this.#lost(status.loginMessage || 'The connection was lost.');
    await this.#loggedOut(status, now);
  }

  async #inGame(now: number): Promise<void> {
    if (this.loggedInSince === null) {
      this.loggedInSince = now;
      this.#o.onLogin?.();
    }
    this.#attempted = false;
    this.#reloads = 0;
    this.needsOwner = false;
    const why = this.#whyLeave(now);
    if (why === null) this.#leavingSince = null;
    else {
      this.#leavingSince ??= now;
      const safe = this.#hurry || (this.#o.isSafe?.() ?? true);
      if (!safe && now - this.#leavingSince < LEAVE_MS) {
        return this.#set('playing', `${why} Going somewhere safe first.`);
      }
      this.#left = true;
      if (now - this.#logoutAsked >= LOGOUT_RETRY_MS) {
        this.#logoutAsked = now;
        await this.#o.bridge.logout();
      }
      return this.#set('playing', `${why} Logging out.`);
    }
    if (this.mode === 'owner') return this.#set('owner_control', 'You are playing');
    if (this.mode === 'pause') return this.#set('paused', 'Logged in, doing nothing');
    this.#set('playing', 'Logged in');
  }

  /** The character is to log out for this, or null if it is to stay. */
  #whyLeave(now: number): string | null {
    if (this.mode === 'stop') return 'Stopping.';
    if (this.mode !== 'run') return null;
    if (this.rest) return this.rest;
    return now - this.#pageSince > PAGE_MS ? 'Loading the game afresh, as every day.' : null;
  }

  async #loggedOut(status: ClientStatus, now: number): Promise<void> {
    this.#leavingSince = null;
    if (this.mode === 'owner') return this.#set('owner_control', 'You are in control');
    if (this.mode === 'stop') return this.#set('logged_out', 'Stopped');
    if (this.mode === 'run' && now - this.#pageSince > PAGE_MS) {
      return this.#reload('Loading the game afresh, as every day.');
    }
    if (this.mode === 'run' && this.rest) return this.#set('logged_out', this.rest);
    if (status.reconnecting) return this.#set('recovering', 'Connection lost. Reconnecting.');
    if (status.loginBusy) return this.#set('logging_in', 'Logging in');

    if (this.#attempted) {
      this.#attempted = false;
      const problem = loginProblem(status.loginMessage);
      if (problem.refused && (await this.#o.onRefused?.())) {
        this.#nextLogin = now + 5_000;
        this.detail = 'That name is taken. Trying another.';
      } else {
        this.needsOwner = problem.retryMs === null;
        this.#nextLogin = now + (problem.retryMs ?? Infinity);
        this.detail = problem.text;
      }
      this.state = this.needsOwner ? 'logged_out' : 'recovering';
      return;
    }

    let account: Account | null;
    try {
      account = this.#o.account();
    } catch {
      // For example when the owner did not let a new build use the key in the keychain.
      this.needsOwner = true;
      return this.#set(
        'logged_out',
        'The saved password cannot be read. Start the app again and allow it to use its key, or enter the password again under Settings.',
      );
    }
    if (!account) {
      this.needsOwner = true;
      return this.#set('logged_out', 'The AI needs a game account');
    }
    // Logging in earlier works, but the world would stay black or empty while files arrive.
    if (status.downloading && now - this.#pageStarted < LOAD_MS) {
      return this.#set('starting', status.downloading);
    }
    if (now < this.#nextLogin) return; // keep showing why
    this.#attempted = true;
    this.#set('logging_in', 'Logging in');
    await this.#o.bridge.login(account.name, account.password);
  }

  #lost(why: string): void {
    this.loggedInSince = null;
    if (!this.#left && (this.mode === 'run' || this.mode === 'pause')) {
      this.reconnects++;
      this.#o.onLost?.(why);
    }
    this.#left = false;
  }

  async #reload(why: string): Promise<void> {
    const now = this.#now();
    // Wait longer after each failure in a row: 0, 10, 20, 40 … 300 seconds.
    const wait = this.#reloads === 0 ? 0 : Math.min(300_000, 5_000 * 2 ** this.#reloads);
    this.#set('recovering', why);
    if (this.loggedInSince !== null) this.#lost(why);
    if (now - this.#pageStarted < wait) return;
    this.#reloads++;
    this.#attempted = false;
    this.#busySince = null;
    this.#pageStarted = this.#pageSince = this.#alive = now;
    this.#lastCycle = -1;
    await this.#o.bridge.reload();
    await this.#o.bridge.setOwnerControl(this.mode === 'owner').catch(() => {});
  }

  #set(state: SupervisorState, detail: string): void {
    this.state = state;
    this.detail = detail;
  }
}
