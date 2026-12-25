import { Notices, Operator, Pilot, Store, Supervisor } from '@harness/core';
import { ModelError, type ChatReply, type ModelProvider } from '@harness/model';
import type { ClientStatus, GameBridge, Snapshot, World } from '@harness/protocol';
import type { Game } from './game.ts';

const TICK_MS = 600;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LOGIN_MS = 3_000;
const RELOAD_MS = 20_000;

/** What goes wrong, at which hour of every day, and for how many minutes. */
const troubles = {
  'server restart': { hour: 3, minutes: 5 },
  'network drop': { hour: 6, minutes: 1 },
  'model away': { hour: 9, minutes: 120 },
  'page stuck': { hour: 14, minutes: Infinity },
} as const;
type Trouble = keyof typeof troubles;

/** What the owner asks for, one after another. Nobody can do the second, and the third takes days. */
const goals = [
  'get 30 Mining, 30 Woodcutting and 30 Fishing',
  'find the end of the rainbow',
  'get 99 Mining, 99 Woodcutting and 99 Fishing',
];
/** The owner looks in at this hour and gives the last goal, whatever goes on. */
const OWNER_HOUR = 40;

export interface SoakReport {
  hours: number;
  /** Share of the time in the game, from 0 to 1. */
  loggedIn: number;
  deaths: number;
  /** The longest time in the game with a goal and without any experience, in minutes. */
  longestIdle: number;
  events: Game['events'];
  reconnects: number;
  reloads: number;
  logouts: number;
  /** How often each trouble came. */
  troubles: Partial<Record<Trouble, number>>;
  notices: string[];
  goals: string[];
  /** All that was decided, with the hour. */
  story: string[];
  state: string;
  errors: string[];
}

export interface SoakOptions {
  /** The hour of the first day at which it begins, to see one trouble without waiting for it. */
  from?: number;
  /** Stop after so long in real time, wherever it has got to. */
  mostMs?: number;
  /** The owner never asks for anything. */
  idle?: boolean;
}

/** A model that knows how to gather and nothing else, and now and then talks nonsense. */
function simpleModel(
  operator: () => Operator,
  isAway: () => boolean,
  sleep: (ms: number) => Promise<void>,
  random: () => number,
  levelOf: (skill: string) => number,
): ModelProvider {
  let calls = 0;
  /** How often it has been told in a row that something did not work. */
  let vain = 0;
  const pick = (told: string): [string, object] => {
    vain = /REFUSED|→ (blocked|stuck)/.test(told) ? vain + 1 : 0;
    if (random() < 0.05) return ['dance', {}];
    if (told.includes('LOST at')) return ['reclaim', {}];
    const seller = /nearest first: ([^(]+) \(([^)]*?) for \d+ coins/.exec(told);
    if (seller && /ENOUGH/.test(told)) {
      const [, shop, item] = seller;
      return ['shop', { shop, buy: [{ item, amount: 1 }], sell: [] }];
    }
    const { parts, objective } = operator().state;
    const meanwhile = ['mining', 'woodcutting', 'fishing'].map((label) => {
      return { label, now: levelOf(label), goal: 99 };
    });
    const open = (objective === 'Train something safe' ? meanwhile : parts)
      .filter((p) => p.now < p.goal)
      .sort((a, b) => a.now - b.now);
    // Try the next best thing when one does not work.
    const next = open[vain % open.length];
    if (!next) return ['wait', { condition: 'something happens', limit_seconds: 60 }];
    const resource = {
      mining: next.now >= 15 ? 'iron_ore' : 'copper_ore',
      woodcutting: next.now >= 15 ? 'oak_logs' : 'logs',
      fishing: 'raw_shrimps',
    }[next.label]!;
    const until = { count: null, level: Math.min(next.goal, next.now + 5), minutes: 60 };
    return ['gather', { resource, area: null, when_full: 'bank', until }];
  };
  const answer = async () => {
    await sleep(3000);
    if (isAway()) throw new ModelError('unreachable', 'No route to the model server.');
  };
  return {
    ready: async () => (await answer(), 'simple'),
    chat: async ({ messages }): Promise<ChatReply> => {
      await answer();
      const [name, args] = pick(String(messages.at(-1)!.content));
      const call = { name, arguments: JSON.stringify({ why: 'It is next.', ...args }) };
      return {
        ...{ content: '', thinking: '', finishReason: 'tool_calls', firstTokenMs: null },
        toolCalls: [{ id: `call${++calls}`, type: 'function', function: call }],
        usage: {
          ...{ promptTokens: 1000, cachedTokens: 900, completionTokens: 30, thinkingTokens: 0 },
          ...{ queueMs: null, promptMs: null, generateMs: null },
        },
        totalMs: 3000,
      };
    },
  };
}

/**
 * Days of unattended play in a minute or two: the whole harness but the window, with a simulated
 * game, a simple model, and everything that goes wrong in a day. It sets the clock of the whole
 * process, so do nothing else beside it.
 */
export async function soak(
  game: Game,
  world: World,
  hours: number,
  random: () => number,
  { from = 0, mostMs = Infinity, idle = false }: SoakOptions = {},
): Promise<SoakReport> {
  const realNow = Date.now;
  const realError = console.error;
  const start = realNow();
  const realEnd = performance.now() + mostMs;
  let now = start;
  Date.now = () => now;
  const errors: string[] = [];
  console.error = (...all: unknown[]) => void errors.push(all.map(String).join(' '));

  // Whoever waits for something is called when the time comes.
  let sleepers: { at: number; wake: () => void }[] = [];
  const sleep = (ms: number) =>
    new Promise<void>((wake) => void sleepers.push({ at: now + ms, wake }));
  let lookers: ((s: Snapshot | null) => void)[] = [];

  const page = { ingame: false, message: '', cycle: 0, loadedAt: now, loginAt: Infinity };
  const until: Partial<Record<Trouble, number>> = {};
  const is = (t: Trouble) => (until[t] ?? 0) > now;
  const report: SoakReport = {
    ...{ hours, loggedIn: 0, deaths: 0, longestIdle: 0, events: game.events },
    ...{ reconnects: 0, reloads: 0, logouts: 0, troubles: {}, notices: [], goals: [], story: [] },
    ...{ state: '', errors },
  };

  const bridge: GameBridge = {
    status: async (): Promise<ClientStatus> => ({
      ...(await game.status()),
      ready: now >= page.loadedAt,
      ingame: page.ingame,
      sceneReady: page.ingame,
      loopCycle: page.cycle,
      loginBusy: page.loginAt !== Infinity,
      reconnecting: is('network drop'),
      loginMessage: page.message,
    }),
    login: async () => void (page.loginAt = now + LOGIN_MS),
    logout: async () => {
      report.logouts++;
      page.ingame = false;
    },
    reload: async () => {
      report.reloads++;
      delete until['page stuck'];
      page.ingame = false;
      page.loginAt = Infinity;
      page.loadedAt = now + RELOAD_MS;
    },
    setOwnerControl: async () => {},
    screenshot: () => game.screenshot(),
    picture: () => game.picture(),
    snapshot: () => new Promise((look) => void lookers.push(look)),
    act: (action) =>
      page.ingame
        ? game.act(action)
        : Promise.resolve({ ok: false, reason: 'not_open', detail: 'The world is not loaded.' }),
  };

  const store = new Store(':memory:');
  const notices = new Notices((title, body) => report.notices.push(`${title}: ${body}`));
  const model = simpleModel(
    () => operator,
    () => is('model away'),
    sleep,
    random,
    (skill) => game.level(skill),
  );
  const operator = new Operator({
    ...{ store, sleep, model: () => model },
    notify: (kind, text) => {
      if (kind === 'no_progress' || kind === 'model_away') notices.send(kind, text);
    },
  });
  const pilot = new Pilot({ bridge, operator, sleep, world: () => world, random });
  const supervisor = new Supervisor({
    bridge,
    account: () => ({ name: 'sim', password: 'sim' }),
    isSafe: () => pilot.safe,
  });

  const begun = new Set<string>();
  /** Things that go wrong, and the end of them. */
  function bother(): void {
    const time = now - start + from * HOUR;
    const day = Math.floor(time / (24 * HOUR));
    for (const [name, { hour, minutes }] of Object.entries(troubles) as [
      Trouble,
      { hour: number; minutes: number },
    ][]) {
      const key = `${name} ${day}`;
      if (time < (day * 24 + hour) * HOUR || begun.has(key)) continue;
      begun.add(key);
      if (day === 0 && hour < from) continue;
      report.troubles[name] = (report.troubles[name] ?? 0) + 1;
      until[name] = now + minutes * MINUTE;
    }
    if (is('server restart') || is('network drop')) page.ingame = false;
    if (now < page.loginAt || now < page.loadedAt) return;
    page.loginAt = Infinity;
    const down = is('server restart') || is('network drop');
    page.message = down ? 'Error connecting to server.' : '';
    page.ingame = !down;
  }

  const todo = idle ? [] : [...goals];
  const xp = (s: Snapshot) => Object.values(s.stats).reduce((n, stat) => n + stat.xp, 0);
  let [most, gainedAt, played, ticks] = [0, now, 0, 0];
  try {
    while (now - start < hours * HOUR && performance.now() < realEnd) {
      now += TICK_MS;
      ticks++;
      bother();
      if (!is('page stuck')) page.cycle += 30;
      const due = sleepers.filter((s) => s.at <= now);
      if (due.length > 0) sleepers = sleepers.filter((s) => s.at > now);
      for (const { wake } of due) wake();

      const looking = lookers;
      lookers = [];
      if (page.ingame && !is('page stuck')) {
        game.step();
        const s = game.look();
        played++;
        if (xp(s) > most) [most, gainedAt] = [xp(s), now];
        report.longestIdle = Math.max(report.longestIdle, (now - gainedAt) / MINUTE);
        for (const look of looking) look(s);
        if (!operator.state.objective) gainedAt = now;
      } else {
        gainedAt += TICK_MS;
        for (const look of looking) look(null);
      }

      // The app does this once a second.
      if (ticks % 2 === 0) {
        void operator.tick();
        supervisor.rest = operator.away;
        await supervisor.tick();
        const { mode, state, leaving, needsOwner, detail } = supervisor;
        pilot.tick((mode === 'run' || leaving) && state === 'playing' && page.ingame, leaving);
        notices.watch(needsOwner, detail);
        if (todo.length === 1 && now - start >= (OWNER_HOUR - from) * HOUR) operator.setGoal(null);
        if (!operator.state.objective && todo.length > 0) operator.setGoal(todo.shift()!);
      }
      await new Promise((done) => setImmediate(done));
    }
    const story = store.timeline(100_000);
    report.story = story
      .reverse()
      .map((e) =>
        [((e.at - start) / HOUR).toFixed(2), e.title, e.text, e.status, e.result].join(' | '),
      );
    report.goals = story.filter((e) => e.kind === 'objective').map((e) => `${e.text}: ${e.status}`);
    report.hours = (now - start) / HOUR;
    report.loggedIn = played / ticks;
    report.deaths = game.deaths;
    report.reconnects = supervisor.reconnects;
    report.state = `${supervisor.state}, ${supervisor.detail}`;
    return report;
  } finally {
    pilot.tick(false);
    for (const look of lookers) look(null);
    for (const { wake } of sleepers) wake();
    Date.now = realNow;
    console.error = realError;
  }
}
