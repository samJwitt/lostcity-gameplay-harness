import { describe, expect, it } from 'vitest';
import { ModelError, type ChatRequest, type ModelProvider } from '@harness/model';
import type { Snapshot, World } from '@harness/protocol';
import { NotPlaying, Operator, Player, Store } from '../src/index.ts';
import { fightsOtherwise, Memory } from '../src/operator/memory.ts';
import { Surplus } from '../src/surplus.ts';
import { fakeBridge, item, npc, snapshot, thing } from './fake-bridge.ts';

type Reply = [tool: string, args: object] | string | Error | ((r: ChatRequest) => Reply);
const never = { count: null, level: null, minutes: null };
const gather = (resource: string, until: object): Reply => [
  'gather',
  { resource, area: null, when_full: 'drop', until: { ...never, ...until } },
];
const wait: Reply = ['wait', { condition: 'x', limit_seconds: 1 }];

/** A model that gives these replies in order, then has nothing more to say. */
function fakeModel(...replies: Reply[]) {
  const requests: ChatRequest[] = [];
  const provider: ModelProvider = {
    ready: async () => 'fake',
    chat: async (request, options) => {
      requests.push(structuredClone(request));
      let reply = replies.shift();
      if (reply === undefined) {
        return new Promise((_, fail) =>
          options?.signal?.addEventListener('abort', () => fail(new Error('aborted'))),
        );
      }
      while (typeof reply === 'function') reply = reply(request);
      if (reply instanceof Error) throw reply;
      const said = typeof reply === 'string' && reply.startsWith('say: ') ? reply.slice(5) : '';
      const [name, args] = typeof reply === 'string' ? [reply, null] : reply;
      return {
        content: said,
        thinking: '',
        toolCalls: [
          {
            id: `call${requests.length}`,
            type: 'function',
            function: {
              name,
              arguments: args ? JSON.stringify({ why: 'Because.', ...args }) : '{',
            },
          },
        ],
        finishReason: 'tool_calls',
        usage: {
          promptTokens: 1000,
          cachedTokens: 900,
          completionTokens: 30,
          thinkingTokens: 0,
          queueMs: null,
          promptMs: null,
          generateMs: null,
        },
        totalMs: 1500,
        firstTokenMs: null,
      };
    },
  };
  return { provider, requests };
}

/** A place with trees and copper rocks, where every swing gives one, and a whole level. */
function world() {
  const things = () => [
    thing('l1', 'Tree', ['Chop down'], { steps: 1 }),
    thing('l2', 'Rocks', ['Mine'], { kind: 2090, steps: 1 }),
  ];
  let swinging: string | null = null;
  let n = 10;
  const train = (s: Snapshot, skill: string) => {
    const level = (s.stats[skill]?.level ?? 1) + 1;
    return { ...s.stats, [skill]: { level, now: level, xp: (s.stats[skill]?.xp ?? 0) + 25 } };
  };
  return fakeBridge(
    snapshot({
      stats: { ...snapshot().stats, woodcutting: { level: 1, now: 1, xp: 0 } },
      scenery: things(),
      inventory: [item('i0', 'Bronze axe'), item('i1', 'Bronze pickaxe')],
    }),
    (a, s) => {
      if (a.do === 'interact' && a.option === 'Drop') {
        return { inventory: s.inventory.filter((i) => i.id !== a.target) };
      }
      if (a.do === 'interact') swinging = a.target;
      return {};
    },
    (s) => {
      if (!swinging) return {};
      const wood = swinging === 'l1';
      swinging = null;
      return {
        stats: train(s, wood ? 'woodcutting' : 'mining'),
        inventory: [...s.inventory, item(`i${n++}`, wood ? 'Logs' : 'Copper ore', ['Drop'])],
      };
    },
  );
}

async function until(enough: () => boolean): Promise<void> {
  for (let i = 0; i < 4000 && !enough(); i++) await new Promise((done) => setImmediate(done));
  expect(enough()).toBe(true);
}

function setup(...replies: Reply[]) {
  const model = fakeModel(...replies);
  const store = new Store(':memory:');
  // The bank is known to be empty, so nobody goes there for a tool.
  store.saveBank({});
  let skipped = 0;
  const operator = new Operator({
    model: () => model.provider,
    store,
    sleep: () => new Promise((done) => setImmediate(done)),
    now: () => Date.now() + skipped,
  });
  const skip = (ms: number) => (skipped += ms);
  const t = world();
  const known: { current: World | null } = { current: null };
  let abort = new AbortController();
  /** Play until something is so, then take the character away. */
  const playUntil = async (enough: () => boolean) => {
    abort = new AbortController();
    const playing = operator
      .play(new Player(t.bridge, abort.signal, undefined, () => known.current), abort.signal)
      .then(
        () => {},
        (error: unknown) => {
          if (!(error instanceof NotPlaying)) throw error;
        },
      );
    await until(enough);
    abort.abort();
    await playing;
  };
  const decisions = () =>
    store
      .timeline()
      .filter((e) => e.kind === 'decision')
      .reverse();
  /** Every tool message answers the call right before it, and every call is answered. */
  const wellFormed = () => {
    for (const { messages } of model.requests) {
      for (const [i, m] of messages.entries()) {
        const before = messages[i - 1];
        const called = before?.role === 'assistant' ? before.tool_calls?.[0]?.id : undefined;
        expect(m.role === 'tool' ? m.tool_call_id : undefined).toBe(called);
      }
    }
  };
  return { ...model, store, operator, t, skip, playUntil, decisions, wellFormed, world: known };
}

const last = (r: ChatRequest) => String(r.messages.at(-1)!.content);

describe('Operator', () => {
  it('says once that a skill is not in the goal', async () => {
    const o = setup(
      gather('logs', { count: 1 }),
      gather('logs', { count: 1 }),
      gather('copper_ore', { count: 1 }),
      wait,
    );
    o.operator.setGoal('get 5 attack, then 9 mining');
    await o.playUntil(() => o.requests.length >= 4);
    const ends = o.decisions().map((d) => d.status);
    expect(ends.slice(0, 3)).toEqual(['refused', 'done', 'done']);
    expect(last(o.requests[1]!)).toMatch(
      /NOT STARTED YET: woodcutting is not in OBJECTIVE, which still asks for attack 5, mining 9\./,
    );
  });

  it('keeps what a job has brought until play was stopped', async () => {
    const o = setup(gather('logs', { count: 1000 }));
    o.operator.setGoal('cut 1000 logs');
    const logs = () => o.t.game.now.inventory.filter((i) => i.name === 'Logs').length;
    await o.playUntil(() => logs() >= 3);
    const [run, ...more] = o.store.lastRuns(null, 9);
    expect(more).toEqual([]);
    const report = { status: 'interrupted', reason: 'Play was stopped or handed over.' };
    expect(run).toMatchObject({ tool: 'gather', report });
    expect(run!.report.items['Logs']).toBeGreaterThanOrEqual(3);
  });

  it('says nothing if the goal names the thing, or no levels', async () => {
    for (const goal of ['cut 50 logs, then 9 mining', 'get rich']) {
      const o = setup(gather('logs', { count: 1 }), wait);
      o.operator.setGoal(goal);
      await o.playUntil(() => o.requests.length >= 2);
      expect(o.decisions()[0]!.status).toBe('done');
    }
  });

  it('reaches levels in two skills and ends the goal by itself', async () => {
    const o = setup(gather('copper_ore', { level: 5 }), gather('logs', { level: 5 }));
    o.operator.setGoal('get 5 Mining and 5 Woodcutting');
    await o.playUntil(() => o.operator.state.objective === null);
    expect(o.decisions()).toMatchObject([
      { title: 'gather copper_ore to level 5', status: 'done' },
      { title: 'gather logs to level 5', status: 'done' },
      // There is no bank in this world.
      { title: 'bank', text: expect.stringContaining('last load') as unknown },
    ]);
    expect(o.requests[0]!.tools!.map((t) => t.function.name)).toContain('train');
    expect(o.requests[0]).toMatchObject({ effort: 'medium', thinkingBudget: 600 });
    expect(o.store.timeline().at(-1)).toMatchObject({ kind: 'objective', status: 'done' });
    o.wellFormed();
  });

  it('is told in a new conversation why the jobs before were chosen', async () => {
    const o = setup(gather('copper_ore', { count: 1 }), wait, wait);
    o.operator.setGoal('get 9 Mining');
    await o.playUntil(() => o.requests.length >= 2);
    const again = new Operator({
      model: () => o.provider,
      store: o.store,
      sleep: () => new Promise((done) => setImmediate(done)),
    });
    const n = o.requests.length;
    const abort = new AbortController();
    const player = new Player(o.t.bridge, abort.signal, undefined, () => null);
    const playing = again.play(player, abort.signal).catch((error: unknown) => {
      if (!(error instanceof NotPlaying)) throw error;
    });
    await until(() => o.requests.length > n);
    abort.abort();
    await playing;
    const told = o.requests[n]!.messages.map((m) => String(m.content)).join('\n');
    expect(told).toMatch(/SO FAR\n- gather copper_ore[^\n]* \("Because\."\) → done/);
  });

  it('closes the welcome window before anything else', async () => {
    const o = setup(wait);
    const window = { component: 1, design: false, text: ['Welcome'], buttons: [], items: [] };
    o.t.game.now = { ...o.t.game.now, window };
    // The fake world does not close windows, so do that here.
    const { act } = o.t.bridge;
    o.t.bridge.act = (a) => {
      if (a.do === 'close') o.t.game.now = { ...o.t.game.now, window: null };
      return act(a);
    };
    o.operator.setGoal('wait');
    await o.playUntil(() => o.requests.length === 1);
    expect(o.t.actions).toEqual([{ do: 'close' }]);
    expect(last(o.requests[0]!)).toContain('SCREEN no dialogue, no window');
  });

  it('says what can be picked in a window', async () => {
    const o = setup(['interact', { target: 'Orb', option: 'Rub' }], wait);
    o.t.game.now = { ...o.t.game.now, inventory: [item('i0', 'Orb', ['Rub', 'Drop'])] };
    const button = (component: number, text: string) => ({
      ...{ component, text, kind: 'press' as const, sets: null },
    });
    const buttons = [button(1, 'Advance Attack'), button(2, 'Advance Magic'), button(3, 'Confirm')];
    const { act } = o.t.bridge;
    o.t.bridge.act = (a) => {
      if (a.do === 'interact') {
        const window = { component: 9, text: ['Choose'], buttons, items: [], design: false };
        o.t.game.now = { ...o.t.game.now, window };
      }
      return act(a);
    };
    o.operator.setGoal('get rich');
    await o.playUntil(() => o.requests.length === 2);
    expect(last(o.requests[1]!)).toContain('window "Choose" 1. Advance Attack 2. Advance Magic\n');
  });

  it('uses a lamp by itself, for what the objective asks for', async () => {
    const o = setup(wait);
    const lamp = item('i9', 'Lamp', ['Rub', 'Drop']);
    o.t.game.now = { ...o.t.game.now, inventory: [...o.t.game.now.inventory, lamp] };
    const texts = ['Advance Attack', 'Advance Woodcutting', 'Confirm'];
    const buttons = texts.map((text, i) => ({
      ...{ component: i + 1, text, kind: 'press' as const, sets: null },
    }));
    const { act } = o.t.bridge;
    o.t.bridge.act = (a) => {
      const window = { component: 9, text: ['Choose'], buttons, items: [], design: false };
      if (a.do === 'interact') o.t.game.now = { ...o.t.game.now, window };
      if (a.do === 'press' && a.component === 3) {
        const inventory = o.t.game.now.inventory.filter((i) => i.id !== 'i9');
        o.t.game.now = { ...o.t.game.now, window: null, inventory };
      }
      return act(a);
    };
    o.operator.setGoal('get 20 woodcutting');
    await o.playUntil(() => o.requests.length === 1);
    expect(o.t.actions.filter((a) => a.do === 'press')).toEqual([
      { do: 'press', component: 2 },
      { do: 'press', component: 3 },
    ]);
    expect(last(o.requests[0]!)).toContain('use lamp');
    expect(o.t.game.now.inventory.map((i) => i.name)).not.toContain('Lamp');
  });

  it('has the owner answered before anything else', async () => {
    const chop: Reply = ['interact', { target: 'Tree', option: 'Chop down' }];
    const o = setup(chop, ['tell_owner', { text: 'I sell the logs.' }], wait);
    o.operator.setGoal('get rich');
    o.operator.tell('What are the logs for?');
    await o.playUntil(() => o.requests.length === 3);
    expect(last(o.requests[1]!)).toMatch(/NOT DONE YET. .*"What are the logs for\?".*tell_owner/);
    expect(o.store.messages().map((m) => m.text)).toEqual([
      ...['What are the logs for?', 'I sell the logs.'],
    ]);
    expect(o.t.actions).not.toContainEqual(expect.objectContaining({ option: 'Chop down' }));
    // It does not keep the model from playing for ever.
    o.operator.tell('Hello?');
    expect(o.store.hasMessages).toBe(true);
  });

  // On January 1, 2027 it was told for hours that the logs were in the bank, which had been about
  // the goal before. They had long been used up.
  it('does not repeat what was said about a goal that is over', async () => {
    const o = setup(['tell_owner', { text: 'I see.' }], wait, wait, wait);
    o.operator.setGoal('get 20 fletching');
    o.operator.tell('The logs are in the bank.');
    await o.playUntil(() => o.requests.length === 2);
    // Put off, it goes on later, and what was said still holds then.
    o.operator.doNow('get 5 mining');
    expect(o.store.messages()[0]).toMatchObject({ over: false });
    o.operator.deleteGoal(o.store.goals()[0]!.id);
    expect(o.store.messages()[0]).toMatchObject({ over: true });
    await o.playUntil(() => o.requests.length === 3);
    expect(JSON.stringify(o.requests[2]!.messages)).not.toContain('The logs are in the bank.');
  });

  it('still has the owner answered if the goal is over before that', async () => {
    const o = setup(
      () => {
        o.operator.setGoal('get 5 mining');
        return wait;
      },
      ['tell_owner', { text: 'I see.' }],
      wait,
    );
    o.operator.setGoal('get 20 fletching');
    o.operator.tell('The logs are in the bank.');
    await o.playUntil(() => o.requests.length === 2);
    expect(last(o.requests[1]!)).toMatch(
      /THE OWNER SAID .*"The logs are in the bank\."  ?It has no answer yet/,
    );
  });

  it('forgets what the owner deletes', async () => {
    const o = setup(
      ['tell_owner', { text: 'I see.' }],
      ['remember', { fact: 'The yews stand by the mine.', about: 'mining' }],
      ...[wait, wait, wait],
    );
    o.operator.setGoal('get 20 mining');
    o.operator.tell('The logs are in the bank.');
    await o.playUntil(() => o.requests.length === 3);
    expect(JSON.stringify(o.requests[2]!.messages)).toContain('The logs are in the bank.');
    o.operator.deleteMessage(o.store.messages()[0]!.id);
    await o.playUntil(() => o.requests.length === 4);
    const told = JSON.stringify(o.requests[3]!.messages);
    expect(told).not.toContain('The logs are in the bank.');
    expect(told).toContain('REMEMBER The yews stand by the mine.');
    o.operator.deleteLesson(o.operator.lessons[0]!.id);
    await o.playUntil(() => o.requests.length === 5);
    expect(JSON.stringify(o.requests[4]!.messages)).not.toContain('The yews stand by the mine.');
  });

  it('forgets what is deleted before it was answered', async () => {
    const o = setup(() => {
      o.operator.deleteMessage(o.store.messages()[0]!.id);
      return wait;
    }, wait);
    o.operator.setGoal('get 20 mining');
    o.operator.tell('The logs are in the bank.');
    await o.playUntil(() => o.requests.length === 2);
    expect(JSON.stringify(o.requests[1]!.messages)).not.toContain('The logs are in the bank.');
  });

  /** Chop until the owner has a word, and see what the model makes of it. */
  async function spokenTo(then: Reply) {
    const o = setup(
      gather('logs', { level: 20 }),
      (r) => {
        expect(last(r)).toMatch(/THE OWNER SAYS "Is that still best\?"/);
        expect(last(r)).toMatch(/RUNNING gather logs[^]*NOW call tell_owner/);
        return ['tell_owner', { text: 'I will see.' }];
      },
      (r) => {
        expect(last(r)).toMatch(
          /RUNNING gather logs[^]*THINK IT OVER.*The owner has said "Is that still best\?"/,
        );
        expect(last(r)).toMatch(/NOW call wait to let the running job go on[^\n]*$/);
        return then;
      },
      wait,
    );
    o.operator.setGoal('get 20 woodcutting and 5 mining');
    const playing = o.playUntil(() => o.requests.length === 4);
    await until(() => (o.t.game.now.stats['woodcutting']?.level ?? 1) >= 3);
    o.operator.tell('Is that still best?');
    await playing;
    o.wellFormed();
    return o;
  }

  it('answers the owner in the middle of a job, and may let that go on', async () => {
    const o = await spokenTo(wait);
    expect(o.store.messages().map((m) => m.text)).toEqual(['Is that still best?', 'I will see.']);
    expect(o.decisions()[0]).toMatchObject({ title: 'gather logs to level 20', status: 'done' });
  });

  it('stops the running job for what the model would rather do now', async () => {
    const o = await spokenTo(gather('copper_ore', { level: 5 }));
    const [first] = o.decisions();
    expect(first).toMatchObject({ title: 'gather logs to level 20', status: 'interrupted' });
    expect(o.t.game.now.stats['woodcutting']!.level).toBeLessThan(20);
    expect(o.t.game.now.stats['mining']!.level).toBe(5);
    // It was given up for good, so it is no failure and nothing that is left to be done.
    expect(last(o.requests[3]!)).toMatch(/LAST gather copper_ore[^\n]* → done/);
    expect(last(o.requests[3]!)).not.toMatch(/UNFINISHED|NOT RUN/);
  });

  it('goes on if the same is asked for in other words', async () => {
    const o = await spokenTo(gather('Logs', { level: 12 }));
    expect(o.decisions()[0]).toMatchObject({ title: 'gather logs to level 20', status: 'done' });
  });

  it('takes a fight that is to pick up something else for another one', () => {
    const fight = (args: object) => ({ tool: 'fight', args: { npc: 'Unicorn', ...args } });
    const running = fight({ food: 'Trout', loot: null });
    expect(fightsOtherwise(fight({ food: 'Trout', loot: ['Unicorn horn'] }), running)).toBe(true);
    expect(fightsOtherwise(fight({ food: 'Trout', meals: 5, loot: null }), running)).toBe(true);
    expect(fightsOtherwise(fight({ food: 'Cod', meals: null, loot: [] }), running)).toBe(false);
    expect(fightsOtherwise(fight({ loot: [], bury: false }), running)).toBe(false);
    expect(fightsOtherwise(fight({ loot: [], bury: true }), running)).toBe(true);
    expect(fightsOtherwise(fight({ loot: [], prayers: [], prayer_doses: null }), running)).toBe(
      false,
    );
    expect(fightsOtherwise(fight({ loot: [], prayers: ['Rock Skin'] }), running)).toBe(true);
    expect(fightsOtherwise(fight({ loot: [], prayer_doses: 3 }), running)).toBe(true);
    const both = [
      ['Bones', 'Unicorn horn'],
      ['unicorn horn', 'bones'],
    ].map((loot) => fight({ loot }));
    expect(fightsOtherwise(both[0]!, both[1]!)).toBe(false);
  });

  it('thinks a long job over when the level has gone up a good deal', async () => {
    const o = setup(
      gather('logs', { level: 20 }),
      (r) => {
        expect(last(r)).toMatch(/THINK IT OVER.*woodcutting has gone from 1 to \d+/);
        return gather('copper_ore', { level: 3 });
      },
      wait,
    );
    o.operator.setGoal('get 20 woodcutting and 3 mining');
    const playing = o.playUntil(() => o.requests.length === 3);
    await until(() => (o.t.game.now.stats['woodcutting']?.level ?? 1) >= 3);
    o.skip(6 * 60_000);
    await playing;
    expect(o.decisions()[0]!.status).toBe('interrupted');
    expect(o.t.game.now.stats['mining']!.level).toBe(3);
  });

  it('waits for the knowledge pack before it asks the model', async () => {
    const model = fakeModel(wait);
    let isLearning = true;
    const operator = new Operator({
      ...{ model: () => model.provider, store: new Store(':memory:') },
      isLearning: () => isLearning,
    });
    operator.setGoal('get rich');
    const abort = new AbortController();
    const t = world();
    const playing = operator.play(new Player(t.bridge, abort.signal), abort.signal).catch(() => {});
    await until(() => operator.state.problem !== null);
    for (let i = 0; i < 200; i++) await new Promise((done) => setImmediate(done));
    expect(operator.state.problem).toMatch(/knowledge pack/);
    expect(model.requests).toHaveLength(0);
    isLearning = false;
    await until(() => model.requests.length === 1);
    expect(operator.state.problem).toBeNull();
    abort.abort();
    await playing;
  });

  it('does not forget what danger stopped, even over a restart', async () => {
    const o = setup(['bank', { why: 'The bag is full.', deposit: 'all', withdraw: [] }], wait);
    o.t.game.now = { ...o.t.game.now, inventory: [item('i5', 'Logs')] };
    o.operator.setGoal('get rich');
    const guard = npc('n1', 'Jail guard', ['Attack'], { level: 26 });
    const { snapshot: look } = o.t.bridge;
    // Wherever it goes, the guard is there.
    o.t.bridge.snapshot = async () => {
      const s = (await look())!;
      const { x, z } = s.me;
      const stats = { ...s.stats, hitpoints: { level: 10, now: 4, xp: 1154 } };
      return { ...s, stats, npcs: [{ ...guard, x, z, target: 'me' as const }] };
    };
    // The second is for what comes after the bank.
    await o.playUntil(() => o.requests.length === 3);
    expect(last(o.requests[2]!)).toMatch(
      /UNFINISHED bank \("The bag is full\."\) · stopped: Had to run/,
    );
    // A new start of the app, with the same database.
    const after = fakeModel(wait);
    const again = new Operator({ model: () => after.provider, store: o.store });
    const abort = new AbortController();
    const playing = again.play(new Player(o.t.bridge, abort.signal), abort.signal).catch(() => {});
    await until(() => after.requests.length === 1);
    abort.abort();
    await playing;
    expect(last(after.requests[0]!)).toContain('UNFINISHED bank');
    // It belongs to the goal, and goes with it.
    again.setGoal(null);
    expect(o.store.recall('unfinished')).toBe('[]');
  });

  it('lets the model decide whether to go back for what was lost at death', async () => {
    const o = setup(wait, ['reclaim', {}], wait);
    o.operator.setGoal('get rich');
    const lost = o.t.game.now.inventory;
    const { snapshot: look, act } = o.t.bridge;
    let died = false;
    o.t.bridge.snapshot = async () => {
      if (o.t.game.now.tick === 1 && !died) {
        died = true;
        const messages = [{ seq: 1, text: 'Oh dear you are dead!' }];
        const ground = lost.map((i, n) => ({ ...thing(`g${n}`, i.name, ['Take']), count: 1 }));
        o.t.game.now = { ...o.t.game.now, messages, inventory: [], ground };
      }
      return look();
    };
    o.t.bridge.act = async (a) => {
      const s = o.t.game.now;
      const taken = a.do === 'interact' && s.ground.find((g) => g.id === a.target);
      if (!taken) return act(a);
      const ground = s.ground.filter((g) => g !== taken);
      o.t.game.now = { ...s, ground, inventory: [...s.inventory, item(taken.id, taken.name)] };
      return { ok: true };
    };
    await o.playUntil(() => o.requests.length === 3);
    expect(last(o.requests[1]!)).toMatch(/THE CHARACTER DIED/);
    expect(last(o.requests[1]!)).toMatch(
      /LOST at .*: Bronze axe, Bronze pickaxe.*your choice: reclaim does it/,
    );
    expect(last(o.requests[2]!)).toMatch(/LAST reclaim.* done after/);
    expect(last(o.requests[2]!)).not.toContain('LOST at');
    expect(o.t.game.now.inventory.map((i) => i.name)).toEqual(['Bronze axe', 'Bronze pickaxe']);
    expect(o.store.timeline().map((e) => e.title)).toContainEqual(
      expect.stringMatching(/^reclaim/),
    );
  });

  it('runs from danger even while the model thinks', async () => {
    const o = setup();
    o.operator.setGoal('get rich');
    const bear = npc('n1', 'Bear', ['Attack'], { level: 21 });
    o.t.game.now = { ...o.t.game.now, npcs: [{ ...bear, target: 'me' }] };
    await o.playUntil(() => o.t.actions.some((a) => a.do === 'walk'));
    expect(o.requests).toHaveLength(1);
  });

  it('keeps a lesson, and shows it where it matters', async () => {
    const o = setup(
      ['remember', { fact: 'Trees by the bank are best.', about: 'Woodcutting' }],
      wait,
    );
    o.operator.setGoal('get 5 woodcutting');
    await o.playUntil(() => o.requests.length === 2);
    expect(last(o.requests[1]!)).toContain('REMEMBER Trees by the bank are best.');
  });

  it('shows the model everything in the bank, however much it is', () => {
    const store = new Store(':memory:');
    const names = Array.from({ length: 200 }, (_, i) => `Thing ${i}`);
    store.saveBank(Object.fromEntries(names.map((name) => [name, 2])));
    const [bank] = new Memory(store, () => 0).lines(snapshot(), '');
    expect(bank).toBe(`BANK ${names.map((name) => `${name}×2`).join(', ')}`);
  });

  it('traces the ways to a goal back, as part of what may be asked in a row', async () => {
    const ask: Reply = ['ways', { goal: '2 bread', to: null }];
    const o = setup(ask, ask, ask, ask, ask, wait);
    const none = () => [];
    o.world.current = {
      ...{ recipes: [], foods: {}, hits: {}, lairs: none, quests: [], guides: [], finds: [] },
      ...{ stations: none, workplaces: none, marks: none, nearest: none, resources: [] },
      ...{ prayers: {}, wearables: {} },
      ...{ nearestBank: () => null, near: () => null, leftBy: () => null, value: () => 12 },
      called: (name: string) => (name === 'bread' ? 'Bread' : null),
      shops: () => [
        {
          ...{
            name: 'Baker',
            x: 3210,
            z: 3400,
            level: 0,
            way: 100,
            keepers: [],
            general: false,
            delta: 0,
          },
          sells: [{ item: 'Bread', price: 12, count: 10 }],
        },
      ],
    } as unknown as World;
    o.operator.setGoal('get rich');
    await o.playUntil(() => o.requests.length === 6);
    expect(last(o.requests[1]!)).toMatch(
      /^WAYS to get 2 Bread, .*\n1\. BUY, .*24 coins.*: shop Baker: buy 2 Bread \(24 coins\)/,
    );
    expect(last(o.requests[5]!)).toMatch(/^ENOUGH LOOKED UP/);
    o.wellFormed();
  });

  it('answers questions about the world, but not for ever', async () => {
    const ask: Reply = ['lookup', { query: 'iron ore' }];
    const o = setup(ask, ask, ask, ask, ask, wait);
    const queries: string[] = [];
    o.world.current = {
      ...{ recipes: [], foods: {}, hits: {}, lairs: () => [], quests: [], guides: [] },
      ...{
        stations: () => [],
        marks: () => [],
        nearest: () => [],
        shops: () => [],
        prayers: {},
        wearables: {},
      },
      value: () => null,
      lookup: (query: string) => (queries.push(query), 'Iron ore: mined at level 15.'),
      nearestBank: () => null,
      near: () => null,
      workplaces: () => [
        {
          ...{ item: 'Iron ore', x: 3285, z: 3368, level: 0, count: 4, way: 178 },
          ...{ bank: { name: 'Varrock east bank', steps: 92 }, attackers: [] },
        },
      ],
    } as unknown as World;
    o.operator.setGoal('get rich');
    await o.playUntil(() => o.requests.length === 6);
    // Where there is work is said once, and again when something is asked about.
    expect(last(o.requests[0]!)).toMatch(/^WORK, .*\n- LATER Iron ore from mining 15/);
    expect(last(o.requests[1]!)).toMatch(
      /^FOUND\nIron ore \(mining level 15, .*3285,3368 \(.*\nIron ore: mined at level 15\.\nOBJECTIVE/,
    );
    expect(last(o.requests[5]!)).toMatch(/^ENOUGH LOOKED UP/);
    expect(queries).toEqual(Array(4).fill('iron ore'));
    o.wellFormed();
  });

  it('says so when there is no knowledge yet', async () => {
    const o = setup(['lookup', { query: 'iron ore' }], wait);
    o.operator.setGoal('get rich');
    await o.playUntil(() => o.requests.length === 2);
    expect(last(o.requests[1]!)).toMatch(/^NOT KNOWN/);
  });

  it('asks ahead, and only ever adds to the conversation', async () => {
    const o = setup(
      gather('copper_ore', { count: 10 }),
      gather('logs', { count: 10 }),
      gather('copper_ore', { count: 10 }),
    );
    o.operator.setGoal('gather things');
    await o.playUntil(() => o.requests.length === 4);
    expect(last(o.requests[1]!)).toMatch(/^RUNNING gather copper_ore 10 times, \d+% done/);
    // The result of the first is told together with the news about the second.
    expect(last(o.requests[2]!)).toMatch(/^LAST gather copper_ore 10 times → done[^]*\nRUNNING/);
    expect(o.store.trace('d2')).toMatchObject({ ahead: true, cachedTokens: 900 });
    for (let i = 1; i < o.requests.length; i++) {
      const before = o.requests[i - 1]!.messages;
      expect(o.requests[i]!.messages.slice(0, before.length)).toEqual(before);
    }
    o.wellFormed();
  });

  it('drops what it chose ahead if the skill then goes wrong', async () => {
    const o = setup(gather('copper_ore', { count: 10 }), (r) => {
      // The pickaxe disappears while the model thinks, and the bank has no other.
      o.t.game.now = { ...o.t.game.now, inventory: [item('i0', 'Bronze axe')] };
      void r;
      return gather('logs', { count: 10 });
    });
    o.operator.setGoal('gather things');
    await o.playUntil(() => o.requests.length === 3);
    expect(o.decisions()).toMatchObject([{ status: 'blocked' }, { status: 'not run' }]);
    expect(last(o.requests[2]!)).toMatch(/^NOT RUN[^]*→ blocked/);
    o.wellFormed();
  });

  it('says once that a job ahead of it buys the same already, and then does as it is told', async () => {
    const buy = (item: string): Reply => [
      'shop',
      { shop: 'Baker', buy: [{ item, amount: 1 }], sell: [] },
    ];
    const o = setup(gather('logs', { count: 10 }), buy('Bread'), buy('bread'), buy('bread'), wait);
    o.operator.setGoal('gather things');
    let next = '';
    await o.playUntil(() => {
      next = [next, o.operator.state.next ?? ''].sort((a, b) => b.length - a.length)[0]!;
      return o.requests.length === 5;
    });
    expect(last(o.requests[3]!)).toContain(
      'NOT QUEUED: "shop Baker buy 1 Bread" comes before it and buys 1 Bread already.',
    );
    expect(next).toBe('shop Baker buy 1 Bread, then shop Baker buy 1 bread');
    expect(o.decisions()[2]).toMatchObject({ status: 'refused' });
  });

  it('has up to three jobs chosen ahead, and does each only if it still applies', async () => {
    const chop = (onlyIf: string | null): Reply => [
      'interact',
      { target: 'l1', option: 'Chop down', only_if: onlyIf },
    ];
    const o = setup(
      gather('logs', { count: 10 }),
      chop('Logs >= 2'),
      chop('Logs >= 5000'),
      ['interact', { target: 'l2', option: 'Mine', only_if: null }],
      wait,
    );
    o.operator.setGoal('gather things');
    let most = '';
    await o.playUntil(() => {
      const next = o.operator.state.next ?? '';
      if (next.length > most.length) most = next;
      return o.requests.length === 5;
    });
    const [tree, rock] = ['interact l1 Chop down', 'interact l2 Mine'];
    expect(most).toBe(`${tree}, then ${tree}, then ${rock}`);
    expect(last(o.requests[2]!)).toMatch(/^QUEUED interact l1 Chop down.\nRUNNING gather logs/);
    expect(last(o.requests[2]!)).toContain(`After it: ${tree}. Once all`);
    expect(last(o.requests[2]!)).not.toMatch(/^OBJECTIVE/m);
    expect(last(o.requests[2]!)).toMatch(
      /\n\nNOW choose the job that comes after the running one[^\n]+$/,
    );
    expect(last(o.requests[0]!)).toMatch(/\n\nNOW choose what gets on with OBJECTIVE[^\n]+$/);
    expect(last(o.requests[4]!)).toMatch(
      /only to be done if Logs >= 5000, and now there is \d+\.\nNOT RUN: interact l2 Mine\. The job/,
    );
    expect(o.decisions().map((d) => d.status)).toEqual([
      ...['done', 'done', 'not run', 'not run', 'interrupted'],
    ]);
    o.wellFormed();
  });

  it('answers what it wants to know while a job runs', async () => {
    const o = setup(
      gather('logs', { count: 10 }),
      ['remember', { fact: 'Trees are near.', about: 'Tree' }],
      gather('copper_ore', { count: 1 }),
    );
    o.operator.setGoal('gather things');
    await o.playUntil(() => o.requests.length === 4);
    expect(last(o.requests[2]!)).toMatch(/^NOTED[^]*\nRUNNING gather logs/);
    expect(o.decisions().map((d) => d.status)).toEqual(['done', 'done', 'done']);
    o.wellFormed();
  });

  it('asks the owner, plays on, and tells the model the answer', async () => {
    const ask: Reply = ['ask_owner', { question: 'Which bank do you like?' }];
    const o = setup(ask, gather('logs', { count: 1 }), (r) => {
      const [question] = o.operator.state.questions;
      expect(last(r)).toMatch(
        /ASKED the owner \d+s ago, no answer yet: "Which bank do you like\?"/,
      );
      o.operator.answer(question!.id, 'The one in Varrock.');
      return gather('logs', { count: 1 });
    });
    o.operator.setGoal('gather things');
    await o.playUntil(() => o.requests.length === 4);
    expect(last(o.requests[1]!)).toMatch(/^ASKED/);
    expect(last(o.requests[3]!)).toContain(
      'THE OWNER ANSWERS "Which bank do you like?": The one in Varrock.',
    );
    expect(o.operator.state.questions).toEqual([]);
    o.wellFormed();
  });

  it('does not take the answer for one goal as the answer for the next', async () => {
    const ask: Reply = ['ask_owner', { question: 'Go on, or wait for the guide?' }];
    const o = setup(ask, wait, wait, wait, wait, wait);
    o.operator.setGoal('gather things');
    await o.playUntil(() => o.operator.state.questions.length === 1);
    const { id } = o.operator.state.questions[0]!;
    /** What the model is told when it begins afresh with this goal. */
    const toldFor = async (goal: string) => {
      o.operator.doNow(goal);
      const n = o.requests.length;
      await o.playUntil(() => o.requests.length > n);
      return JSON.stringify(o.requests[n]!.messages);
    };
    expect(await toldFor('see the world')).not.toContain('wait for the guide');
    // The first goal comes again, so this is still open.
    o.operator.answer(id, 'Wait there.');
    expect(await toldFor('see more of it')).not.toContain('Wait there.');
    expect(await toldFor('gather things')).toMatch(/THE OWNER ANSWERED \d+s ago [^]*Wait there\./);
  });

  it('looks at a picture apart from the conversation', async () => {
    const o = setup(['look', { question: 'What is this?' }], 'say: A tree.\nIt is l1.', wait);
    o.operator.setGoal('gather things');
    await o.playUntil(() => o.requests.length === 3);
    expect(o.requests[1]!.tools).toBeUndefined();
    expect(o.requests[1]!.messages).toHaveLength(1);
    expect(JSON.stringify(o.requests[1]!.messages)).toMatch(/image_url[^]*l1 Tree[^]*What is this/);
    expect(last(o.requests[2]!)).toMatch(/^SEEN: A tree. It is l1.\n/);
    o.requests.splice(1, 1);
    o.wellFormed();
  });

  it('asks again after a reply that cannot be used', async () => {
    const o = setup('gather', ['fly', {}], gather('logs', { count: 1 }));
    o.operator.setGoal('gather things');
    await o.playUntil(() => o.requests.length === 4);
    expect(last(o.requests[1]!)).toContain('not valid JSON');
    expect(last(o.requests[2]!)).toContain('unknown tool "fly"');
    expect(o.decisions()).toHaveLength(1);
    o.wellFormed();
  });

  it('refuses a call that has failed three times', async () => {
    const iron = gather('iron_ore', { count: 1 });
    const o = setup(iron, iron, iron, iron);
    o.operator.setGoal('gather things');
    await o.playUntil(() => o.requests.length === 5);
    expect(o.decisions().map((d) => d.status)).toEqual([
      'blocked',
      'blocked',
      'blocked',
      'refused',
    ]);
    expect(last(o.requests[4]!)).toMatch(/^REFUSED/);
  });

  it('does not believe that an amount is gathered when it is not', async () => {
    const done: Reply = ['finish_objective', { evidence: 'Well under way.' }];
    const o = setup(done, gather('logs', { count: 2 }), done, gather('logs', { count: 1 }), done);
    o.operator.setGoal('cut 3 logs for the house');
    await o.playUntil(() => o.requests.length >= 4);
    expect(last(o.requests[1]!)).toMatch(/^NOT FINISHED: 0 of 3 Logs are gathered, 3 to go/);
    expect(last(o.requests[3]!)).toMatch(/^NOT FINISHED: 2 of 3 Logs are gathered, 1 to go/);
    expect(last(o.requests[3]!)).toMatch(/OBJECTIVE .*now 2\/3 Logs gathered since it was given/);
    // The count is still there for whoever goes on after a restart.
    const after = new Operator({ model: () => null, store: o.store });
    expect(JSON.parse(o.store.recall('gathered')!)).toEqual({ Logs: 2 });
    after.setGoal('cut 3 logs for the house');
    expect(o.store.recall('gathered')).toBe('{}');
  });

  it('accepts an amount that was gathered, whatever became of it', async () => {
    const done: Reply = ['finish_objective', { evidence: 'All cut.' }];
    // They are dropped as they come.
    const o = setup(gather('logs', { count: 3 }), done);
    o.operator.setGoal('cut 3 logs for the house');
    await o.playUntil(() => o.operator.state.objective === null);
    expect(o.store.timeline().find((e) => e.kind === 'objective')).toMatchObject({
      status: 'done',
      result: 'All cut.',
    });
  });

  it('does not believe that a level is reached when it is not', async () => {
    const done: Reply = ['finish_objective', { evidence: 'All done.' }];
    const o = setup(done, gather('logs', { level: 3 }), done);
    o.operator.setGoal('get 3 woodcutting for the house');
    await o.playUntil(() => o.operator.state.objective === null);
    expect(last(o.requests[1]!)).toMatch(/^NOT FINISHED: woodcutting is not 3 yet/);
    expect(o.decisions().map((d) => d.status)).toEqual(['refused', 'done', 'done']);
  });

  it('stops at once for a new goal, and starts a new conversation', async () => {
    const o = setup(gather('logs', { count: 9999 }), gather('copper_ore', { count: 1 }));
    o.operator.setGoal('chop for ever');
    const played = o.playUntil(() => o.requests.length === 3);
    await until(() => o.operator.state.doing !== null);
    o.operator.setGoal('mine one');
    await played;
    expect(o.decisions()[0]).toMatchObject({ status: 'interrupted' });
    expect(o.requests[1]!.messages).toHaveLength(2);
    expect(last(o.requests[1]!)).toContain('OBJECTIVE mine one');
    expect(o.store.timeline().filter((e) => e.kind === 'objective')).toMatchObject([
      { text: 'mine one', status: 'active' },
      { text: 'chop for ever', status: 'dropped' },
    ]);
  });

  it('goes on with the same goal after the owner has played', async () => {
    const o = setup(gather('logs', { count: 9999 }), wait);
    o.operator.setGoal('chop for ever');
    await o.playUntil(() => o.operator.state.doing !== null);
    expect(o.decisions()).toMatchObject([{ status: 'interrupted' }]);
    await o.playUntil(() => o.requests.length === 2);
    expect(last(o.requests[1]!)).toMatch(/^You were away[^]*OBJECTIVE chop for ever/);
    o.wellFormed();
  });

  it('goes straight on with the job after the owner has played, without asking', async () => {
    const o = setup(gather('logs', { level: 90 }), gather('logs', { count: 1 }), wait);
    o.operator.setGoal('get 99 Woodcutting');
    await o.playUntil(() => o.operator.state.doing !== null);
    await o.playUntil(() => (o.t.game.now.stats['woodcutting']?.level ?? 1) >= 20);
    expect(o.requests).toHaveLength(1);
    expect(o.decisions()).toMatchObject([
      { title: 'gather logs to level 90', status: 'interrupted' },
      { title: 'gather logs to level 90', text: 'Going on with what was stopped.' },
    ]);
    // With another goal it is not wanted any more.
    o.operator.setGoal('sit still');
    await o.playUntil(() => o.requests.length === 2);
    o.wellFormed();
  });

  it('does not take a short job for the end of a long one', async () => {
    const o = setup(gather('logs', { count: 1 }), wait);
    o.operator.setGoal('get 99 Woodcutting');
    const args = { resource: 'logs', until: { ...never, level: 99 } };
    o.store.keep('unfinished', JSON.stringify([{ tool: 'gather', args, why: 'x', tries: 1 }]));
    const again = new Operator({ model: () => o.provider, store: o.store });
    const abort = new AbortController();
    const playing = again.play(new Player(o.t.bridge, abort.signal), abort.signal).catch(() => {});
    await until(() => o.requests.length === 2);
    abort.abort();
    await playing;
    expect(last(o.requests[1]!)).toContain('UNFINISHED gather logs to level 99');
  });

  it('knows after a restart what shops still have of what was sold to them', async () => {
    const o = setup(gather('logs', { count: 1 }));
    const store = { name: 'General Store', sells: [] };
    const sold = new Surplus();
    sold.look(store, [{ name: 'Pot', count: 30 }]);
    o.store.keep('surplus', sold.save());
    o.operator.setGoal('get 99 Woodcutting');
    const abort = new AbortController();
    const player = new Player(o.t.bridge, abort.signal);
    const playing = o.operator.play(player, abort.signal).catch(() => {});
    await until(() => o.requests.length > 0);
    expect(player.surplus.of(store, 'Pot')).toBe(30);
    player.surplus.look(store, [{ name: 'Pot', count: 40 }]);
    abort.abort();
    await playing;
    expect(new Surplus(o.store.recall('surplus')).of(store, 'Pot')).toBe(40);
  });

  it('repeats what last worked while the model is away', async () => {
    const away = new ModelError('unreachable', 'No route.');
    let now = 0;
    const model = fakeModel(gather('logs', { count: 2 }), away, away, away);
    const store = new Store(':memory:');
    const operator = new Operator({
      model: () => model.provider,
      store,
      now: () => now,
      sleep: async () => void (now += 5000),
    });
    operator.setGoal('gather things');
    const abort = new AbortController();
    const playing = operator.play(new Player(world().bridge, abort.signal), abort.signal);
    playing.catch(() => {});
    const repeated = () => store.timeline().find((e) => /for 5 min/.test(e.title));
    for (let i = 0; i < 2000 && !repeated(); i++) await new Promise((done) => setImmediate(done));
    expect(repeated()).toMatchObject({ text: 'The model does not answer, so this goes on.' });
    expect(operator.state.problem).toContain('No route.');
    abort.abort();
    await expect(playing).rejects.toThrow(NotPlaying);
  });
});

describe('Store', () => {
  it('forgets traces after two weeks, but not what happened', () => {
    let now = 0;
    const store = new Store(':memory:', () => now);
    const { id } = store.startObjective('a goal', 'owner');
    const usage = { modelMs: 1, promptTokens: 1, cachedTokens: 0, completionTokens: 1 };
    const decision = {
      objectiveId: id,
      tool: 'wait',
      args: {},
      why: 'Because.',
      input: 'All of it.',
      ahead: false,
      ...usage,
    };
    const d = store.addDecision(decision);
    store.endDecision(d, 'done', 'Waited.');
    store.addEvents([{ type: 'level_up', skill: 'mining', level: 2 }, { type: 'died' }]);
    expect(store.trace(`d${d}`)).toMatchObject({ input: 'All of it.', result: 'Waited.' });
    now = 15 * 24 * 3_600_000;
    // The next decision clears what is too old.
    store.addDecision({ ...decision });
    expect(store.trace(`d${d}`)).toMatchObject({ input: '', result: '' });
    expect(store.timeline()).toHaveLength(5);
    expect(store.trace('e1')).toBeNull();
  });
});
