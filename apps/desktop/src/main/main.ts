import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  Notification,
  powerSaveBlocker,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import {
  cleanName,
  cleanRecords,
  randomName,
  randomPassword,
  readConfig,
  readLoginKey,
  toNextLevel,
  type LoginKey,
} from '@harness/core';
import { OpenAiProvider, suggestName, type ModelInfo } from '@harness/model';
import {
  defaultLimits,
  limitsProblem,
  type AppCommands,
  type AppQueries,
  type AppState,
  type ClientStatus,
  type Limits,
  type Mode,
} from '@harness/protocol';
import { Game, recordsDir } from './game.ts';
import { Knowledge } from './knowledge.ts';
import { setStartAtLogin, startsAtLogin } from './login-item.ts';
import { encrypts, keepPasswordsWithoutKeyring, Settings } from './settings.ts';
import { MenuBar } from './tray.ts';
import type { Bounds } from './preload.ts';

if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', path.join(app.getPath('appData'), 'lostcity-harness'));
}
// Keep the game at full speed when its window is closed, covered or on a locked screen.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const LOGOUT_WAIT_MS = 10_000;
const MODEL_CHECK_MS = 60_000;
const MAX_GOAL = 300;
const MAX_ANSWER = 300;
const modes: Mode[] = ['run', 'pause', 'owner', 'stop'];

let settings: Settings;
let knowledge: Knowledge;
/** Null if the window was destroyed rather than hidden. The game goes on without it. */
let window: BrowserWindow | null = null;
let game: Game | null = null;
let menuBar: MenuBar | null = null;
let gameBounds: Bounds | null = null;
let quitting = false;
let opening = false;
let modelInfo: ModelInfo | null = null;
/** Why the saved server is not connected. */
let connectProblem = '';

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

function appState(): AppState {
  const s = game?.supervisor;
  const account = game && settings.account(game.origin);
  return {
    server: game && { address: game.origin, checks: checks(game) },
    modelUrl: settings.modelUrl,
    modelName: settings.model?.model ?? '',
    hasModelKey: Boolean(settings.model?.apiKey),
    modelInfo,
    loginKey: game && settings.loginKey(game.origin),
    startAtLogin: startsAtLogin(),
    encrypts,
    fixed: {
      server: settings.config.server !== null,
      modelUrl: settings.config.modelUrl !== null,
      accountName: settings.config.accountName,
    },
    account: account ? { name: account.name, generated: account.generated } : null,
    mode: s?.mode ?? 'run',
    state: s?.state ?? 'starting',
    detail: s?.detail ?? connectProblem,
    activity: game?.pilot.activity ?? null,
    play: game?.operator.state ?? null,
    model: game?.model ?? null,
    limits: settings.limits,
    overlay: settings.overlay,
    stats: stats(s?.status?.stats ?? null),
    needsOwner: s?.needsOwner ?? false,
    loggedInSince: s?.loggedInSince ?? null,
    loopHz: s?.status?.loopHz ?? null,
    drawHz: s?.status?.drawHz ?? null,
    lowestLoopHz: game?.lowestLoopHz ?? null,
    reconnects: s?.reconnects ?? 0,
    lastScreenshot: game?.screenshots.last ?? null,
  };
}

function stats(all: ClientStatus['stats']): AppState['stats'] {
  return (
    all && {
      combatLevel: all.combatLevel,
      skills: Object.entries(all.skills).map(([name, stat]) => ({
        name,
        ...stat,
        next: toNextLevel(stat),
      })),
    }
  );
}

function checks(g: Game) {
  const { status } = g.supervisor;
  const loaded = status?.ready === true && !status.fault;
  return [
    ...g.checks,
    knowledge.check,
    {
      name: 'Game',
      ok: loaded,
      detail: status?.fault ?? (loaded ? 'Loaded and running' : 'Loading game data'),
    },
  ];
}

function sendState(): void {
  const state = appState();
  window?.webContents.send('state', state);
  menuBar?.show(state);
}

/** Kept until they are gone, or a click on one would do nothing. */
const notifications = new Set<Notification>();

function notify(title: string, body: string): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  notifications.add(n);
  n.on('click', showWindow);
  for (const end of ['close', 'click', 'failed'] as const) {
    n.on(end as 'close', () => notifications.delete(n));
  }
  n.show();
}

const windowHidden = () => !window || !window.isVisible() || window.isMinimized();

function attachGame(): void {
  if (!game || !window) return;
  window.contentView.addChildView(game.view.view);
  placeGame();
}

function placeGame(): void {
  if (!game) return;
  game.view.view.setVisible(gameBounds !== null);
  if (gameBounds) game.view.view.setBounds(gameBounds);
}

/** Without a login key, the one saved for the server stays. Null is for the client's own. */
async function openServer(address: string, key?: LoginKey | null): Promise<void> {
  if (opening) throw new Error('Still connecting. Try again in a moment.');
  opening = true;
  try {
    // Keep the old server until the new one has passed. They share one local port.
    const found = await Game.check(address);
    const old = game;
    if (old) {
      await stopPlaying(old);
      window?.contentView.removeChildView(old.view.view);
      game = null;
      await old.close();
    }
    if (key !== undefined) settings.setLoginKey(found.origin, key);
    game = await Game.open(found, settings, windowHidden, knowledge, notify);
    settings.set({ server: game.origin });
    attachGame();
    connectProblem = '';
  } finally {
    opening = false;
  }
}

/** Log out through the game and wait until it is done, but not for ever. */
async function stopPlaying(g: Game): Promise<void> {
  await g.supervisor.setMode('stop', true).catch(() => {});
  const end = Date.now() + LOGOUT_WAIT_MS;
  while (g.supervisor.status?.ingame && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function newName(): Promise<string> {
  if (settings.config.accountName) return settings.config.accountName;
  if (settings.model) {
    try {
      const name = cleanName(await suggestName(new OpenAiProvider(settings.model)));
      if (name) return name;
    } catch (error) {
      console.error(`The model did not suggest a name: ${text(error)}`);
    }
  }
  return randomName();
}

function current(): Game {
  if (!game) throw new Error('Connect to a server first.');
  return game;
}

/** What the owner wants of Qwen, in one line. */
function wish(input: string): string {
  const clean = String(input).replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('Write something first.');
  if (clean.length > MAX_GOAL) throw new Error(`Use at most ${MAX_GOAL} characters.`);
  if (!settings.modelUrl) throw new Error('Set the model server first, under Settings.');
  return clean;
}

const commands: {
  [K in keyof AppCommands]: (...args: Parameters<AppCommands[K]>) => Promise<void>;
} = {
  async setServer(address, modulus, exponent) {
    if (settings.config.server) throw new Error('The game server is set in .env.');
    await openServer(String(address), readLoginKey(String(modulus), String(exponent)));
  },
  async setModel(url, name, key) {
    if (settings.config.modelUrl) throw new Error('The model server is set in .env.');
    const clean = String(url).trim().replace(/\/+$/, '');
    if (clean && !/^https?:\/\/[^/]+.*\/v1$/.test(clean)) {
      throw new Error('Enter an address that ends in /v1, such as http://my-model-server:8080/v1');
    }
    const model = {
      baseUrl: clean,
      model: String(name).trim(),
      // Never sent to another address than the one it was entered for.
      apiKey:
        String(key).trim() || (clean === settings.modelUrl ? settings.model?.apiKey : '') || '',
    };
    const info = clean ? await new OpenAiProvider(model).info() : null;
    settings.setModel(clean, model.model, model.apiKey);
    modelInfo = info;
  },
  async setAccount(name, password) {
    const g = current();
    const clean = settings.config.accountName ?? cleanName(String(name));
    if (!clean) throw new Error('Names have 1 to 12 letters, digits or spaces.');
    if (!password || String(password).length > 20) {
      throw new Error('Passwords have 1 to 20 characters.');
    }
    settings.setAccount(g.origin, clean, String(password), false);
    g.supervisor.retry();
  },
  async createAccount() {
    const g = current();
    if (settings.account(g.origin)) throw new Error('There is already an account.');
    settings.setAccount(g.origin, await newName(), randomPassword(), true);
    g.supervisor.retry();
  },
  async copyPassword() {
    const account = settings.account(current().origin);
    if (!account) throw new Error('There is no account yet.');
    clipboard.writeText(settings.password(account));
  },
  async setMode(mode) {
    if (!modes.includes(mode)) throw new Error('Unknown mode.');
    await current().supervisor.setMode(mode);
  },
  async openScreenshots() {
    const { screenshotDir } = current();
    await mkdir(screenshotDir, { recursive: true });
    const failed = await shell.openPath(screenshotDir);
    if (failed) throw new Error(failed);
  },
  async setGoal(goal) {
    current().operator.setGoal(String(goal).trim() ? wish(goal) : null);
  },
  async addGoal(goal) {
    current().operator.addGoal(wish(goal));
  },
  async doNow(goal) {
    current().operator.doNow(wish(goal));
  },
  async moveGoal(id, way) {
    if (way !== 'up' && way !== 'down') throw new Error('Unknown way.');
    current().operator.moveGoal(Number(id), way);
  },
  async deleteGoal(id) {
    current().operator.deleteGoal(Number(id));
  },
  async tell(message) {
    current().operator.tell(wish(message));
  },
  async deleteMessage(id) {
    current().operator.deleteMessage(Number(id));
  },
  async deleteLesson(id) {
    current().operator.deleteLesson(Number(id));
  },
  async dropFix(id) {
    current().store.dropFix(Number(id));
  },
  async answer(id, answer) {
    const clean = String(answer).replace(/\s+/g, ' ').trim();
    if (!clean) throw new Error('Write an answer first.');
    if (clean.length > MAX_ANSWER) throw new Error(`Use at most ${MAX_ANSWER} characters.`);
    current().operator.answer(Number(id), clean);
  },
  async setLimits(limits) {
    const names = Object.keys(defaultLimits) as (keyof Limits)[];
    const clean = Object.fromEntries(names.map((n) => [n, Number(limits[n])])) as Limits;
    const problem = limitsProblem(clean);
    if (problem) throw new Error(problem);
    settings.setLimits(clean);
    if (game) game.store.keepTraceDays = clean.keepTraceDays;
  },
  async setOverlay(on) {
    settings.set({ overlay: on === true });
  },
  async setStartAtLogin(on) {
    setStartAtLogin(on === true);
  },
};

const queries: AppQueries = {
  timeline: async () => game?.store.timeline() ?? [],
  trace: async (id) => game?.store.trace(String(id)) ?? null,
  progress: async () => game?.operator.progress(knowledge.atlas) ?? null,
  messages: async () => game?.store.messages() ?? [],
  lessons: async () => game?.operator.lessons ?? [],
};

function showWindow(): void {
  if (window) {
    if (window.isMinimized()) window.restore();
    window.show();
  } else if (app.isReady() && !quitting) {
    createWindow();
    attachGame();
  }
}

function createWindow(): void {
  const created = new BrowserWindow({
    width: 1180,
    height: 640,
    minWidth: 860,
    minHeight: 480,
    title: 'Lost City Harness',
    backgroundColor: '#16181b',
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  window = created;
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  created.webContents.on('will-navigate', (event) => event.preventDefault());
  // Closing the window only hides it; the game goes on. Many Linux desktops show no tray icons, so
  // there it stays in the list of windows, or nothing could bring it back.
  created.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    if (process.platform === 'linux') created.minimize();
    else created.hide();
  });
  created.on('closed', () => {
    window = null;
    gameBounds = null;
  });
  void created.loadFile(path.join(import.meta.dirname, 'index.html'));
}

const fromWindow = (event: IpcMainEvent | IpcMainInvokeEvent) =>
  event.sender === window?.webContents && event.senderFrame === window.webContents.mainFrame;

function listen(): void {
  ipcMain.handle('command', async (event, name: keyof AppCommands, args: unknown[]) => {
    if (!fromWindow(event) || !Object.hasOwn(commands, name)) return 'Refused';
    try {
      await (commands[name] as (...a: unknown[]) => Promise<void>)(...args);
      return null;
    } catch (error) {
      return text(error);
    } finally {
      sendState();
    }
  });
  ipcMain.handle('query', async (event, name: keyof AppQueries, args: unknown[]) => {
    if (!fromWindow(event) || !Object.hasOwn(queries, name)) throw new Error('Refused');
    return (queries[name] as (...a: unknown[]) => Promise<unknown>)(...args);
  });
  ipcMain.on('ui-ready', (event) => fromWindow(event) && sendState());
  ipcMain.on('place-game', (event, bounds: Bounds | null) => {
    if (!fromWindow(event)) return;
    gameBounds = bounds && {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
    placeGame();
  });
}

// Electron would open a dialog for each of these and wait for someone to close it.
process.on('uncaughtException', (error) => console.error('Unexpected error:', error));
process.on('unhandledRejection', (error) => console.error('Unexpected error:', error));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  app.on('window-all-closed', () => {});
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    void (async () => {
      if (game) await stopPlaying(game);
      await game?.close().catch(() => {});
      knowledge?.close();
      app.exit(Number(process.exitCode ?? 0));
    })();
  });

  // Not awaited here: Electron is only ready once this file has finished loading.
  void app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      dialog.showErrorBox('The app could not start', text(error));
      app.exit(1);
    });
}

async function start(): Promise<void> {
  const file =
    app.commandLine.getSwitchValue('config') ||
    (app.isPackaged
      ? path.join(app.getPath('userData'), '.env')
      : path.join(app.getAppPath(), '../../.env'));
  if (app.commandLine.getSwitchValue('password-store') === 'basic') keepPasswordsWithoutKeyring();
  settings = new Settings(app.getPath('userData'), readConfig(file));
  knowledge = new Knowledge(app.getPath('userData'));
  knowledge.start();
  session.defaultSession.webRequest.onBeforeRequest((details, answer) =>
    answer({ cancel: !/^(file|devtools|data|blob):/.test(details.url) }),
  );
  session.defaultSession.setPermissionRequestHandler((_c, _p, answer) => answer(false));
  powerSaveBlocker.start('prevent-app-suspension');
  listen();
  createWindow();
  menuBar = new MenuBar({
    setMode: (mode) => void game?.supervisor.setMode(mode).finally(sendState),
    showWindow,
    quit: () => app.quit(),
  });
  // Only macOS has a menu bar of its own. In the window it would only take up room.
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  setInterval(sendState, 1000);
  setInterval(() => void askModel(), MODEL_CHECK_MS);
  void askModel();
  setInterval(cleanUp, 24 * 3_600_000);
  cleanUp();
  if (settings.server) await reopen();
}

/** Learn once what the model server is. The game does not wait for it. */
async function askModel(): Promise<void> {
  if (modelInfo) return;
  try {
    const { model } = settings;
    if (model) modelInfo = await new OpenAiProvider(model).info();
  } catch {
    // It is away. The operator says so when it needs an answer.
  }
}

function cleanUp(): void {
  cleanRecords(recordsDir(), settings.limits).catch((error: unknown) =>
    console.error(`Old records were not removed: ${text(error)}`),
  );
}

/** Open the saved server, trying again until it answers. */
async function reopen(): Promise<void> {
  while (!game && !quitting) {
    try {
      await openServer(settings.server);
    } catch (error) {
      connectProblem = `${text(error)} Trying again.`;
      if (app.commandLine.hasSwitch('live-check')) {
        console.log(`THE LIVE CHECK DID NOT PASS. ${text(error)}`);
        process.exitCode = 1;
        return app.quit();
      }
      await new Promise((resolve) => setTimeout(resolve, 15_000));
    }
  }
}
