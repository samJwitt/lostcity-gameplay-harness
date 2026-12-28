import { createHash } from 'node:crypto';
import path from 'node:path';
import { app, powerMonitor } from 'electron';
import {
  changedFiles,
  GameServer,
  Heartbeat,
  Journeys,
  LiveCheck,
  Notices,
  Operator,
  Pilot,
  randomName,
  readServerInfo,
  Recorder,
  Screenshots,
  serverOrigin,
  startProxy,
  Store,
  Supervisor,
  type Proxy,
  type NoticeKind,
  type ServerInfo,
} from '@harness/core';
import { OpenAiProvider, Meter } from '@harness/model';
import type { Check, ModelSummary } from '@harness/protocol';
import pins from '../../../../game-version.json' with { type: 'json' };
import { GameView } from './game-view.ts';
import type { Knowledge } from './knowledge.ts';
import type { Settings } from './settings.ts';

const PORT = 28943;
const MAX_NEW_NAMES = 5;

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

function serverProblem(origin: string, error: unknown): string {
  // macOS answers this at once, without trying, when an app may not use the local network.
  const { code } = error as NodeJS.ErrnoException;
  if (process.platform === 'darwin' && code === 'EHOSTUNREACH') {
    return `Cannot reach ${origin}. If the server is running, macOS is probably blocking this app: open System Settings > Privacy & Security > Local Network and turn on Electron.`;
  }
  return `The server at ${origin} did not answer as expected: ${text(error)}.`;
}

/** What the operator has to say that the owner may want to hear at once. */
const toldAtOnce = new Set<string>(['no_progress', 'model_away', 'question', 'owner_step']);

export interface FoundServer {
  server: GameServer;
  origin: string;
  info: ServerInfo;
}

/** One folder for each server. */
export const recordsDir = () => path.join(app.getPath('userData'), 'servers');

/** One server with its page, account, records and supervisor. */
export class Game {
  readonly origin: string;
  readonly checks: Check[];
  readonly view: GameView;
  readonly supervisor: Supervisor;
  readonly pilot: Pilot;
  readonly operator: Operator;
  readonly store: Store;
  readonly screenshots: Screenshots;
  readonly screenshotDir: string;
  readonly #notices: Notices;
  lowestLoopHz: number | null = null;

  readonly #proxy: Proxy;
  readonly #heartbeat: Heartbeat;
  readonly #timer: NodeJS.Timeout;
  #locked = false;
  #newNames = 0;
  #recording = false;
  readonly #check: LiveCheck | null;
  #checked = false;
  #model: { key: string; provider: Meter } | null = null;
  readonly #settings: Settings;
  #hasOverlay = false;
  #ownerPlayed = false;

  /** Check the address and the server. Throws with a plain reason. */
  static async check(input: string): Promise<FoundServer> {
    const server = new GameServer(input);
    const origin = serverOrigin(await server.resolve());
    try {
      return { server, origin, info: await readServerInfo(server) };
    } catch (error) {
      throw new Error(serverProblem(origin, error), { cause: error });
    }
  }

  /** Load the game from a server that has been checked. */
  static async open(
    { server, origin, info }: FoundServer,
    settings: Settings,
    windowHidden: () => boolean,
    knowledge: Knowledge,
    notify: (title: string, body: string) => void,
  ): Promise<Game> {
    const checks: Check[] = [
      { name: 'Address', ok: true, detail: 'On your own computer, network or VPN' },
      {
        name: 'Server',
        ok: true,
        detail: `World ${info.nodeId}${info.members ? ', members' : ''}`,
      },
    ];
    const changed = changedFiles(info.checksums, pins.checksums);
    if (changed.length > 0) {
      const detail = `Not the version that the harness knows: ${changed.join(', ')}. Names, routes and guides may be wrong.`;
      checks.push({ name: 'Game content', ok: false, optional: true, detail });
    }
    const clientDir = path.join(import.meta.dirname, 'client');
    const loginKey = settings.loginKey(origin);
    const proxy = await startProxy({ port: PORT, server, info, clientDir, loginKey });
    return new Game(origin, checks, proxy, settings, windowHidden, knowledge, notify);
  }

  private constructor(
    origin: string,
    checks: Check[],
    proxy: Proxy,
    settings: Settings,
    windowHidden: () => boolean,
    knowledge: Knowledge,
    notify: (title: string, body: string) => void,
  ) {
    this.origin = origin;
    this.checks = checks;
    this.#settings = settings;
    this.#proxy = proxy;
    const key = createHash('sha256').update(origin).digest('hex').slice(0, 12);
    const dir = path.join(recordsDir(), key);
    this.screenshotDir = path.join(dir, 'screenshots');

    this.view = new GameView(proxy.origin, `persist:game-${key}`, () => {
      void this.supervisor.pageCrashed();
    });
    this.supervisor = new Supervisor({
      bridge: this.view,
      account: () => {
        const account = settings.account(origin);
        return account && { name: account.name, password: settings.password(account) };
      },
      onRefused: async () => {
        const account = settings.account(origin);
        // Only a name the app made up and never used may be replaced, never one set in .env.
        if (settings.config.accountName) return false;
        if (!account?.generated || account.confirmed || this.#newNames >= MAX_NEW_NAMES)
          return false;
        this.#newNames++;
        settings.setAccount(origin, randomName(), settings.password(account), true);
        return true;
      },
      onLogin: () => settings.confirmAccount(origin),
      onLost: (why) => this.store.addEvent('disconnected', why),
      isSafe: () => this.pilot.safe,
    });
    const recorder = new Recorder(path.join(dir, 'recordings'));
    this.store = new Store(
      path.join(dir, 'harness.sqlite'),
      Date.now,
      settings.limits.keepTraceDays,
    );
    this.#notices = new Notices(notify);
    this.operator = new Operator({
      store: this.store,
      notify: (kind, what) => {
        if (toldAtOnce.has(kind)) this.#notices.send(kind as NoticeKind, what);
      },
      plans: true,
      isLearning: () => knowledge.isComing,
      limits: () => settings.limits,
      model: () => {
        const { model } = settings;
        if (!model) return null;
        const key = JSON.stringify(model);
        if (this.#model?.key !== key) {
          this.#model = { key, provider: new Meter(new OpenAiProvider(model)) };
        }
        return this.#model.provider;
      },
    });
    // Started with --journeys=50, the app first travels between so many random places.
    const journeys = Number(app.commandLine.getSwitchValue('journeys')) || 0;
    // Started with --live-check, it only tries the basics, and then the app quits.
    this.#check = app.commandLine.hasSwitch('live-check') ? new LiveCheck() : null;
    const trial =
      this.#check ??
      (journeys > 0 ? new Journeys(path.join(dir, 'journeys.jsonl'), journeys) : null);
    this.pilot = new Pilot({
      bridge: this.view,
      ...(!this.#check && { operator: this.operator }),
      world: () => knowledge.atlas,
      ...(trial && { trial }),
      record: (entry) => {
        recorder.add(entry);
        if (entry.events) this.store.addEvents(entry.events);
        for (const e of entry.events ?? []) {
          if (e.type === 'quest_done') this.#notices.send('quest_done', e.quest);
        }
        if (entry.events?.some((e) => e.type === 'died')) {
          this.#notices.send(
            'died',
            'It is back in Lumbridge, and sees whether to fetch its things.',
          );
        }
      },
    });
    this.screenshots = new Screenshots({
      bridge: this.view,
      dir: this.screenshotDir,
    });
    this.#heartbeat = new Heartbeat(path.join(dir, 'heartbeat.jsonl'));

    powerMonitor.on('lock-screen', this.#onLock);
    powerMonitor.on('unlock-screen', this.#onUnlock);
    this.view.load().catch(() => {}); // the supervisor sees that it is not ready, and tries again
    this.#timer = setInterval(() => void this.#second(windowHidden()), 1000);
  }

  /** How the model server does, or null before it was asked anything. */
  get model(): ModelSummary | null {
    const summary = this.#model?.provider.summary;
    return summary && summary.requests > 0 ? summary : null;
  }

  /** Nothing is drawn while nobody can see it. */
  #showOverlay(windowHidden: boolean): void {
    const overlay = this.#settings.overlay && !windowHidden ? this.pilot.overlay : null;
    if (!overlay && !this.#hasOverlay) return;
    this.#hasOverlay = overlay !== null;
    this.view.setOverlay(overlay).catch(() => {}); // the page is loading
  }

  #doCheck(check: LiveCheck): void {
    const { status, detail, mode } = this.supervisor;
    const next = check.tick({ ingame: status?.ingame ?? false, detail });
    if (next === 'log out' && mode === 'run') void this.supervisor.setMode('stop');
    if (next !== 'over' || this.#checked) return;
    this.#checked = true;
    console.log(check.ok ? 'The live check passed.' : 'THE LIVE CHECK DID NOT PASS.');
    process.exitCode = check.ok ? 0 : 1;
    app.quit();
  }

  async #second(windowHidden: boolean): Promise<void> {
    void this.operator.tick();
    this.#showOverlay(windowHidden);
    this.supervisor.rest = this.operator.away;
    await this.supervisor.tick();
    const { mode, leaving, needsOwner, detail } = this.supervisor;
    if (mode === 'owner') this.#ownerPlayed = true;
    else if (mode === 'run' && this.#ownerPlayed) {
      this.#ownerPlayed = false;
      this.operator.handedBack();
    }
    this.pilot.tick(
      (mode === 'run' || leaving) && this.supervisor.state === 'playing',
      leaving,
      this.supervisor.status?.sceneReady ?? false,
    );
    this.#notices.watch(needsOwner, detail);
    if (this.#check) this.#doCheck(this.#check);
    if (this.#recording) return;
    this.#recording = true;
    try {
      const { state, status, reconnects, loggedInSince } = this.supervisor;
      const loopHz = status?.loopHz ?? null;
      // The first seconds after a login include loading, which says nothing about throttling.
      const settled = loggedInSince !== null && Date.now() - loggedInSince > 15_000;
      if (settled && loopHz !== null) {
        this.lowestLoopHz = Math.min(this.lowestLoopHz ?? Infinity, loopHz);
      }
      await this.#heartbeat.tick({
        state,
        ingame: status?.ingame ?? false,
        loopHz: settled ? loopHz : null,
        drawHz: settled ? (status?.drawHz ?? null) : null,
        windowHidden,
        screenLocked: this.#locked,
        reconnects,
        memoryMb: this.#memory(),
      });
      await this.screenshots.tick(state, status?.sceneReady ?? false);
    } catch (error) {
      console.error(`Recording failed: ${text(error)}`);
    } finally {
      this.#recording = false;
    }
  }

  #memory(): number | null {
    const pid = this.view.view.webContents.getOSProcessId();
    const process = app.getAppMetrics().find((m) => m.pid === pid);
    return process ? Math.round(process.memory.workingSetSize / 1024) : null;
  }

  async close(): Promise<void> {
    clearInterval(this.#timer);
    this.pilot.tick(false);
    powerMonitor.off('lock-screen', this.#onLock);
    powerMonitor.off('unlock-screen', this.#onUnlock);
    this.view.close();
    await this.#proxy.close();
    // The page is gone, so what the pilot waits for may never come.
    await Promise.race([this.pilot.stopped(), new Promise((done) => setTimeout(done, 1000))]);
    this.store.close();
  }

  readonly #onLock = () => void (this.#locked = true);
  readonly #onUnlock = () => void (this.#locked = false);
}
