import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelError, type ChatRequest, type ModelProvider } from '@harness/model';
import type { Snapshot, World } from '@harness/protocol';
import { Notices, NotPlaying, Operator, Pilot, Player, runSkill, Store } from '../src/index.ts';
import { Progress } from '../src/operator/progress.ts';
import { weigh } from '../src/operator/worth.ts';
import { fakeBridge, item, npc, snapshot, thing } from './fake-bridge.ts';

type Game = ReturnType<typeof fakeBridge>;
const player = (t: Game, world: World | null = null) =>
  new Player(t.bridge, new AbortController().signal, undefined, () => world);
const wait = { limit_seconds: 1, condition: '' };
const hurt = (now: number, more = {}) => ({
  stats: { hitpoints: { level: 10, now, xp: 1154 }, ...more },
});
const values: Record<string, number> = { 'Rune pickaxe': 32_000, Logs: 4, 'Gold bar': 300 };
const world = (steps = 50): World => ({
  route: () => ({
    steps: Array.from({ length: steps }, (_, i) => ({ x: 3200 + i, z: 3200, level: 0 })),
    cost: steps,
    short: 0,
  }),
  drive: () => null,
  snags: () => [],
  missing: () => null,
  reaches: () => true,
  sees: () => true,
  spells: {},
  autocast: null,
  prayers: {},
  rewards: {},
  find: () => null,
  places: () => [],
  near: () => null,
  nearestBank: () => null,
  shops: () => [],
  around: () => null,
  value: (name) => values[name] ?? null,
  leftBy: () => null,
  lookup: () => '',
  ...{ finds: [], nearest: () => [], called: () => null },
  hunters: {},
  foes: {},
  wearables: {},
  recipes: [],
  stationKinds: [],
  stations: () => [],
  foods: {},
  stacks: () => false,
  isArms: () => false,
  shelved: () => null,
  lairs: () => [],
  hits: {},
  resources: [],
  ...{ magic: [], thefts: [], marks: () => [], courses: [], bones: {} },
  ...{
    workplaces: () => [],
    sources: () => [],
    quests: [],
    guides: [],
    clues: {},
    script: () => null,
  },
});

describe('poison', () => {
  const said = (text: string) => ({ messages: [{ seq: 1, text }] });

  it('drinks something against it at once', async () => {
    const potion = item('i1', 'Antipoison(2)', ['Drink', 'Drop']);
    const t = fakeBridge(
      snapshot({ inventory: [potion] }),
      () => ({ inventory: [item('i1', 'Antipoison(1)', ['Drink', 'Drop'])] }),
      (s) => (s.tick === 1 ? said('You have been poisoned!') : {}),
    );
    await runSkill(player(t), 'wait', wait);
    expect(t.actions).toEqual([{ do: 'interact', target: 'i1', option: 'Drink' }]);
  });

  it('eats earlier when there is nothing against it', async () => {
    const start = snapshot({ ...hurt(6), inventory: [item('i1', 'Bread', ['Eat'])] });
    const eat = () => ({ ...hurt(9), inventory: [] });
    const well = fakeBridge(start, eat);
    await runSkill(player(well), 'wait', wait);
    expect(well.actions).toEqual([]);
    const ill = fakeBridge(start, eat, (s) =>
      s.tick === 1 ? said('You have been poisoned!') : {},
    );
    await runSkill(player(ill), 'wait', wait);
    expect(ill.actions).toEqual([{ do: 'interact', target: 'i1', option: 'Eat' }]);
  });
});

describe('getting away by magic', () => {
  const bear = npc('n1', 'Grizzly bear', ['Attack'], { level: 21, target: 'me', steps: 1 });
  const runes = [item('i1', 'Law rune', [], 2), item('i2', 'Air rune', [], 9)];
  const start = (magic: number) =>
    snapshot({
      ...hurt(3, { magic: { level: magic, now: magic, xp: 0 } }),
      npcs: [bear],
      inventory: runes,
      worn: [item('w1', 'Staff of fire')],
      openTabs: ['inventory', 'magic'],
    });
  const play = async (magic: number) => {
    const t = fakeBridge(start(magic), (a, s) =>
      a.do === 'cast'
        ? { npcs: [], me: { ...s.me, x: 3213, z: 3424 } }
        : a.do === 'walk'
          ? { npcs: [], me: { ...s.me, x: a.x, z: a.z } }
          : {},
    );
    await runSkill(player(t), 'wait', wait);
    return t.actions.map((a) => a.do);
  };

  it('teleports when badly hurt and out of food', async () => {
    expect(await play(25)).toContain('cast');
  });

  it('runs if it cannot cast', async () => {
    const did = await play(24);
    expect(did).not.toContain('cast');
    expect(did).toContain('walk');
  });
});

describe('weighing a death', () => {
  const s = snapshot();
  const death = (level: number) => ({
    ...{ x: 3150, z: 3150, level: 0, at: 0, had: {} },
    by: { name: 'Someone', level },
  });
  const judge = (lost: Record<string, number>, level = 1, steps = 50, left = 100_000) =>
    weigh(s, death(level), lost, {}, world(steps), left);

  it('fetches what is worth it', () => {
    expect(judge({ 'Gold bar': 1 }).fetch).toBe(true);
    expect(judge({ 'Bronze axe': 1 }).fetch).toBe(true);
    expect(judge({ 'Rune pickaxe': 1 }, 90).fetch).toBe(true);
  });

  it('leaves what is not, or not with such a killer about', () => {
    expect(judge({ Logs: 2 })).toMatchObject({ fetch: false, why: /only about 8 coins/ });
    expect(judge({ 'Bronze axe': 1 }, 90)).toMatchObject({ fetch: false, why: /level 90/ });
  });

  it('does not set out for what will be gone', () => {
    expect(judge({ 'Rune pickaxe': 1 }, 1, 900)).toMatchObject({ fetch: false, why: /too far/ });
    expect(judge({ 'Rune pickaxe': 1 }, 1, 50, -1)).toMatchObject({ fetch: false });
  });
});

describe('guardrails', () => {
  const bag = [
    item('i1', 'Rune pickaxe', ['Drop']),
    item('i2', 'Bronze axe', ['Drop']),
    item('i3', 'Bronze axe', ['Drop']),
    item('i4', 'Logs', ['Drop']),
    item('i5', 'Coins', ['Drop'], 50),
  ];
  const drop = async (target: string, inventory = bag) => {
    const t = fakeBridge(snapshot({ inventory }), () => ({ inventory: [] }));
    const p = player(t, world());
    await p.state();
    return (await p.send({ do: 'interact', target, option: 'Drop' })) === null;
  };

  it('never drops the last tool, coins or anything precious', async () => {
    expect(await drop('i1')).toBe(false);
    expect(await drop('i5')).toBe(false);
    expect(await drop('i2')).toBe(true);
    expect(await drop('i2', [bag[1]!])).toBe(false);
    expect(await drop('i4')).toBe(true);
  });

  it('never sells the last tool in a shop', async () => {
    const sell = async (inventory: typeof bag, option: string) => {
      const items = inventory.map((i) => ({ ...i, id: `s${i.id}`, options: ['Sell 1', 'Sell 5'] }));
      const side = { component: 1, text: [], buttons: [], items, design: false };
      const p = player(
        fakeBridge(snapshot({ inventory, side }), () => ({})),
        world(),
      );
      await p.state();
      return (await p.send({ do: 'interact', target: 'si2', option })) === null;
    };
    expect(await sell(bag, 'Sell 1')).toBe(true);
    expect(await sell(bag, 'Sell 5')).toBe(false);
    expect(await sell([bag[1]!], 'Sell 1')).toBe(false);
  });

  it('goes into the Wilderness only when the objective says so', async () => {
    const t = fakeBridge(snapshot(), (a, s) =>
      a.do === 'walk' ? { me: { ...s.me, x: a.x, z: a.z } } : {},
    );
    const p = player(t);
    const go = () => runSkill(p, 'travel', { place: '3100,3530' });
    expect(await go()).toMatchObject({ status: 'blocked', reason: /Wilderness/ });
    expect(t.actions).toEqual([]);
    p.mayEnterWilderness = true;
    expect(await go()).toMatchObject({ status: 'done' });
  });
});

describe('Progress', () => {
  const steps = (p: Progress, s: Snapshot, bank: Record<string, number> | null, n = 1) => {
    let quiet = 0;
    for (let i = 0; i < n; i++) quiet = p.look(s, bank, (now += 1000));
    return quiet;
  };
  let now = 0;

  it('is experience, new items, new places and new words', () => {
    const p = new Progress();
    const s = snapshot();
    expect(steps(p, s, null, 11)).toBe(10_000);
    const more = { ...s, ...hurt(10, { mining: { level: 1, now: 1, xp: 5 } }) };
    expect(steps(p, more, null)).toBe(0);
    const ore = { ...more, inventory: [item('i1', 'Copper ore')] };
    expect(steps(p, ore, null)).toBe(0);
    const away = { ...ore, me: { ...ore.me, x: 3300 } };
    expect(steps(p, away, null)).toBe(0);
    expect(steps(p, ore, null)).toBe(1000);
  });

  it('is not a new place that somebody chased the character to', () => {
    const p = new Progress();
    const s = snapshot();
    const swarm = npc('n1', 'Swarm', ['Attack'], { level: 0, target: 'me' });
    steps(p, { ...s, tick: 100, npcs: [swarm] }, null);
    // It ran on for a while after the swarm was gone.
    expect(steps(p, { ...s, tick: 130, me: { ...s.me, x: 3300 } }, null)).toBe(1000);
    expect(steps(p, { ...s, tick: 200, me: { ...s.me, x: 3400 } }, null)).toBe(0);
  });

  it('is not moving things between the bag and the bank', () => {
    const p = new Progress();
    const ore = snapshot({ inventory: [item('i1', 'Copper ore')] });
    steps(p, ore, null);
    expect(steps(p, snapshot(), { 'Copper ore': 5 })).toBe(1000);
    expect(steps(p, ore, { 'Copper ore': 4 })).toBe(2000);
    expect(steps(p, ore, { 'Copper ore': 5 })).toBe(0);
  });

  it('does not count the time that nobody looked', () => {
    const p = new Progress();
    const s = snapshot();
    steps(p, s, null, 2);
    p.pause();
    now += 3_600_000;
    expect(steps(p, s, null)).toBe(1000);
  });
});

describe('Operator without anyone watching', () => {
  afterEach(() => void vi.restoreAllMocks());

  function setup(chat: (r: ChatRequest) => Error | null, reply: [string, object] = ['wait', wait]) {
    let now = 1_000_000;
    // Skills go by the same clock, or it would matter how fast this computer is.
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const requests: string[] = [];
    let ready = false;
    const model: ModelProvider = {
      ready: async () => {
        if (!ready) throw new ModelError('unreachable', 'No route.');
        return 'fake';
      },
      chat: async (request) => {
        requests.push(String(request.messages.at(-1)!.content));
        const error = chat(request);
        if (error) throw error;
        const args = JSON.stringify({ why: 'Because.', ...reply[1] });
        return {
          ...{ content: '', thinking: '', finishReason: 'tool_calls', firstTokenMs: null },
          toolCalls: [
            {
              id: `c${requests.length}`,
              type: 'function',
              function: { name: reply[0], arguments: args },
            },
          ],
          usage: {
            ...{ promptTokens: 1, cachedTokens: 0, completionTokens: 1, thinkingTokens: 0 },
            ...{ queueMs: null, promptMs: null, generateMs: null },
          },
          totalMs: 1,
        };
      },
    };
    const store = new Store(':memory:', () => now);
    store.saveBank({});
    const notify = vi.fn();
    const make = () =>
      new Operator({
        ...{ model: () => model, store, notify, now: () => now },
        sleep: async () => {
          now += 60_000;
          await new Promise((done) => setImmediate(done));
        },
      });
    const t = fakeBridge(
      snapshot({ scenery: [thing('l1', 'Tree', ['Chop down'])] }),
      () => ({ ok: false, reason: 'no_path', detail: 'No.' }),
      () => {
        now += 4000;
        return {};
      },
    );
    const playUntil = async (operator: Operator, enough: () => boolean) => {
      const abort = new AbortController();
      const playing = operator.play(new Player(t.bridge, abort.signal), abort.signal);
      playing.catch(() => {});
      for (let i = 0; i < 20_000 && !enough(); i++) await new Promise((go) => setImmediate(go));
      expect(enough()).toBe(true);
      abort.abort();
      await expect(playing).rejects.toThrow(NotPlaying);
    };
    return {
      ...{ store, notify, make, requests, playUntil, t },
      skip: (ms: number) => (now += ms),
      answer: () => (ready = true),
    };
  }

  it('asks again, starts afresh, then lets the goal rest for a day', async () => {
    const o = setup(() => null);
    let operator = o.make();
    operator.setGoal('find the end of the rainbow');
    await o.playUntil(operator, () => operator.state.resting !== null);
    const told = (what: string) => o.requests.filter((r) => r.includes(what));
    expect(told('NO PROGRESS for 5 minutes')).toHaveLength(1);
    expect(told('NO PROGRESS for 15 minutes')).toHaveLength(1);
    expect(told('NO PROGRESS for 15 minutes')[0]).toContain('SO FAR');
    expect(o.notify).toHaveBeenCalledExactlyOnceWith(
      'no_progress',
      expect.stringContaining('rainbow'),
    );
    expect(o.store.timeline(1000)).toContainEqual(
      expect.objectContaining({ text: 'find the end of the rainbow', status: 'blocked' }),
    );

    // The model chooses what to do meanwhile, after a restart too.
    operator = o.make();
    const asked = o.requests.length;
    await o.playUntil(operator, () => o.requests.length > asked);
    expect(o.requests.at(-1)).toMatch(/What to train, and where, is your choice.*rainbow/);
    expect(operator.state).toMatchObject({
      objective: 'Train something safe',
      resting: { text: 'find the end of the rainbow' },
    });

    o.skip(24 * 3_600_000);
    await o.playUntil(operator, () => operator.state.objective === 'find the end of the rainbow');
    expect(operator.state.resting).toBeNull();
  });

  it('does not let the model end the rest early', async () => {
    const o = setup(() => null, ['finish_objective', { evidence: 'Trained enough.' }]);
    o.store.keep('aside', JSON.stringify({ text: 'get 5 Mining', until: 1_000_000 + 3_600_000 }));
    o.store.startObjective('Train something safe', 'code');
    const operator = o.make();
    await o.playUntil(operator, () => o.requests.length > 1);
    expect(o.requests[1]).toContain('NOT FINISHED');
    expect(operator.state).toMatchObject({
      objective: 'Train something safe',
      resting: { text: 'get 5 Mining' },
    });
  });

  it('forgets the resting goal when the owner sets another', async () => {
    const o = setup(() => null);
    const operator = o.make();
    operator.setGoal('find the end of the rainbow');
    await o.playUntil(operator, () => operator.state.resting !== null);
    operator.setGoal('get 5 Mining');
    expect(operator.state).toMatchObject({ objective: 'get 5 Mining', resting: null });
    expect(o.make().state.resting).toBeNull();
  });

  it('looks after the character without a goal too', async () => {
    const o = setup(() => null);
    const operator = o.make();
    const { now } = o.t.game;
    o.t.game.now = { ...now, ...hurt(3), inventory: [item('i1', 'Bread', ['Eat'])] };
    await o.playUntil(operator, () => o.t.actions.length > 0);
    expect(o.t.actions[0]).toEqual({ do: 'interact', target: 'i1', option: 'Eat' });
    expect(o.requests).toEqual([]);
  });

  it('writes down each random event once', async () => {
    const o = setup(() => null);
    const operator = o.make();
    const { now } = o.t.game;
    o.t.game.now = { ...now, npcs: [npc('n1', 'Genie', [], { target: 'me' })] };
    await o.playUntil(operator, () => o.t.game.now.tick > 50);
    const seen = o.store.timeline().filter((e) => e.title === 'Random event');
    expect(seen.map((e) => e.text)).toEqual(['Genie']);
  });

  it('wants to leave when the model stays away, and comes back with it', async () => {
    const o = setup(() => new ModelError('unreachable', 'No route.'));
    const operator = o.make();
    operator.setGoal('get 5 Mining');
    await o.playUntil(operator, () => operator.away !== null);
    expect(o.notify).toHaveBeenCalledExactlyOnceWith('model_away', expect.any(String));
    // Being without the model is not the goal's fault.
    expect(operator.state.resting).toBeNull();
    o.skip(61_000);
    await operator.tick();
    expect(operator.away).not.toBeNull();
    o.answer();
    await operator.tick(); // not a minute later yet
    expect(operator.away).not.toBeNull();
    o.skip(61_000);
    await operator.tick();
    expect(operator).toMatchObject({ away: null, state: { objective: 'get 5 Mining' } });
  });
});

describe('Pilot on the way out', () => {
  it('goes to the bank first, and plays on if it may stay', async () => {
    const t = fakeBridge(snapshot({ me: { ...snapshot().me, x: 3120, z: 3243 } }), (a, s) =>
      a.do === 'walk' ? { me: { ...s.me, x: a.x, z: a.z } } : {},
    );
    const pilot = new Pilot({ bridge: t.bridge });
    const tick = async (leaving: boolean, enough: () => boolean) => {
      for (let i = 0; i < 400 && !enough(); i++) {
        pilot.tick(true, leaving);
        await new Promise((done) => setTimeout(done, 2));
      }
      expect(enough()).toBe(true);
    };
    await tick(false, () => pilot.finished);
    expect(pilot.safe).toBe(false);
    await tick(true, () => pilot.safe);
    expect(t.game.now.me.x).toBeLessThan(3105);
    pilot.tick(true, false);
    expect(pilot.safe).toBe(false);
  });
});

describe('Notices', () => {
  it('tells each kind of news once in a while, and when the owner is needed', () => {
    let now = 0;
    const show = vi.fn();
    const n = new Notices(show, () => now);
    n.send('died', 'a');
    n.send('died', 'b');
    n.watch(true, 'Wrong password.');
    n.watch(true, 'Wrong password.');
    expect(show.mock.calls).toEqual([
      ['The character died', 'a'],
      ['The harness needs you', 'Wrong password.'],
    ]);
    now = 11 * 60_000;
    n.send('died', 'c');
    n.watch(true, 'Wrong password.');
    expect(show).toHaveBeenCalledTimes(3);
  });
});
