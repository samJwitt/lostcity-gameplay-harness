import { describe, expect, it } from 'vitest';
import { ModelError, type ChatRequest, type ModelProvider } from '@harness/model';
import { guideSchema, type QuestFacts, type Snapshot, type World } from '@harness/protocol';
import {
  candidates,
  NotPlaying,
  Operator,
  overview,
  parseGoal,
  Player,
  Store,
  type Known,
} from '../src/index.ts';
import { resources } from '../src/facts.ts';
import { fakeBridge, item, snapshot } from './fake-bridge.ts';
import './resources.ts';

const quest = (key: string, name: string, change: Partial<QuestFacts> = {}): QuestFacts => ({
  ...{ key, name, variable: key, complete: 2, points: 1, xp: {}, items: {} },
  stages: [
    { at: 0, texts: ['I can start this quest by speaking to somebody.'] },
    { at: 1, texts: ['I have promised to find a spoon for the king of the hill.'] },
  ],
  ...change,
});
const guide = (id: string, name: string, change: object = {}) =>
  guideSchema.parse({
    ...{ id, name, requires: {}, minutes: 10 },
    steps: [{ id: 'talk', when: { stage: 0 }, do: { talk: 'Cook' } }],
    ...change,
  });

const world = {
  ...{ resources, magic: [], thefts: [], courses: [], bones: {}, spells: {} },
  ...{ recipes: [], foods: {}, hits: {}, lairs: () => [], workplaces: () => [], near: () => null },
  ...{ shops: () => [], leftBy: () => null, marks: () => [], stations: () => [] },
  ...{ nearestBank: () => null, route: () => null, value: () => 1, script: () => null },
  ...{ called: () => null, nearest: () => [], prayers: {}, wearables: {} },
  quests: [
    quest('cook', "Cook's Assistant", { xp: { cooking: 300 } }),
    quest('sword', "The Knight's Sword", { points: 2 }),
    quest('arrav', 'Shield of Arrav'),
    quest('hero', "Hero's Quest"),
    quest('far', 'Far Away'),
  ],
  guides: [
    guide('cook', "Cook's Assistant", {
      items: [{ item: 'Egg', count: 2, how: 'at a farm' }],
      steps: [{ id: 'give', when: { stage: 0 }, needs: { Egg: 2 }, do: { talk: 'Cook' } }],
    }),
    guide('sword', "The Knight's Sword", { requires: { skills: { mining: 10 } } }),
    guide('arrav', 'Shield of Arrav', {
      steps: [{ id: 'trade', when: {}, do: { owner: 'Trade half of it with a friend.' } }],
    }),
    guide('hero', "Hero's Quest", { requires: { quests: ['arrav'], combat: 50 } }),
  ],
} as unknown as World;

const quests = (done: string[], started: string[] = []) => ({ quests: { done, started } });

describe('goals about quests', () => {
  const names = world.quests.map((q) => q.name);
  it.each([
    ['Complete the quest "Cook\'s Assistant"', ["Cook's Assistant"]],
    ['do the cooks assistant quest', ["Cook's Assistant"]],
    ["Hero's Quest", ["Hero's Quest"]],
    ["finish the Knight's Sword and Shield of Arrav", ['Shield of Arrav', "The Knight's Sword"]],
  ])('reads "%s"', (text, found) => {
    const goal = parseGoal(text, names);
    expect(goal.complete).toBe(true);
    expect([...goal.quests!].sort()).toEqual(found.sort());
  });

  it('knows when something else is asked for, or no quest at all', () => {
    expect(parseGoal("do Hero's Quest and get 20 mining", names)).toMatchObject({
      levels: [{ skill: 'mining', level: 20 }],
      complete: true,
    });
    expect(parseGoal("do Hero's Quest and dance", names).complete).toBe(false);
    expect(parseGoal('fish somewhere far away', names).quests).toBeUndefined();
  });
});

describe('candidates', () => {
  const known = (change: Partial<Known> = {}): Known => ({
    ...{ world, s: snapshot(quests([])), bank: { Egg: 1 }, rates: { skills: {}, methods: {} } },
    ...{ avoid: [], taken: [], waiting: [] },
    ...change,
  });
  const texts = (k: Known) => candidates(k).map((c) => c.text);

  it('offers quests that can be begun, and what stands before the others', () => {
    const all = candidates(known());
    expect(all.length).toBeLessThanOrEqual(8);
    expect(all[0]).toMatchObject({
      text: 'Complete the quest "Cook\'s Assistant"',
      minutes: 15,
      gives: ['1 quest point', '300 cooking xp'],
      needs: ['1 Egg (at a farm)'],
    });
    expect(all[1]!.gives).toContain("opens Hero's Quest");
    expect(all.find((c) => c.text === 'Get 10 Mining')?.gives).toEqual([
      "is needed for The Knight's Sword",
    ]);
    expect(texts(known()).join()).not.toMatch(/Hero|Far Away/);
  });

  it('leaves out what is done, planned, waiting or has led nowhere', () => {
    const cook = 'Complete the quest "Cook\'s Assistant"';
    expect(texts(known({ s: snapshot(quests(["Cook's Assistant"])) }))).not.toContain(cook);
    expect(texts(known({ taken: [cook] }))).not.toContain(cook);
    expect(texts(known({ avoid: [{ text: cook }] }))).not.toContain(cook);
    expect(texts(known({ waiting: ['Shield of Arrav'] })).join()).not.toContain('Arrav');
  });

  it('tells first of what the owner has named, even if it cannot be begun yet', () => {
    const [first, second, ...others] = candidates(known({ named: ["The Knight's Sword"] }));
    expect(first).toMatchObject({
      text: 'Complete the quest "The Knight\'s Sword"',
      needs: ['before it can begin, mining 10 (now 1)', 'nothing to bring'],
    });
    expect(second!.text).toBe('Get 10 Mining');
    expect(others.map((c) => c.text)).not.toContain('Get 10 Mining');
    expect(texts(known({ named: ["Hero's Quest"] }))[0]).toContain("Hero's Quest");
  });

  it('reckons with what was measured', () => {
    const minutes = (rates: Record<string, number>) =>
      candidates(known({ rates: { skills: rates, methods: {} } })).find(
        (c) => c.text === 'Get 10 Mining',
      )!.minutes;
    expect(minutes({ mining: 60_000 })).toBeLessThan(minutes({ mining: 1000 }));
  });
});

type Reply = [tool: string, args: object] | Error;
/** "N1=Get 5 Mining" is a goal in the model's own words. */
const plan = (...ids: string[]): Reply => [
  'plan',
  {
    order: ids.map((text) => {
      const [id, goal = null] = text.split('=');
      return { id, goal, why: `Because of ${id}.`, steps: [`Do ${id}`] };
    }),
  },
];
const wait: Reply = ['wait', { condition: 'x', limit_seconds: 1 }];

/** The strategist and the operator are told apart by their tools. */
function setup(
  plans: Reply[],
  jobs: Reply[],
  start: Partial<Snapshot> = quests([]),
  goals: Reply[] = [],
) {
  const asked = {
    ...{ plans: [] as ChatRequest[], jobs: [] as ChatRequest[], goals: [] as ChatRequest[] },
  };
  const model: ModelProvider = {
    ready: async () => 'fake',
    chat: async (request, options) => {
      const tool = request.tools?.[0]?.function.name ?? '';
      const isPlan = ['plan', 'steps', 'goal'].includes(tool);
      const list = tool === 'goal' ? asked.goals : isPlan ? asked.plans : asked.jobs;
      list.push(structuredClone(request));
      const nothing = { levels: [], amounts: [], quests: [], either: false, rest: null };
      const reply =
        tool === 'goal'
          ? (goals.shift() ?? (['goal', nothing] as Reply))
          : (isPlan ? plans : jobs).shift();
      if (!reply) {
        return new Promise((_, fail) =>
          options?.signal?.addEventListener('abort', () => fail(new Error('aborted'))),
        );
      }
      if (reply instanceof Error) throw reply;
      const [name, args] = reply;
      const call = { name, arguments: JSON.stringify(isPlan ? args : { why: 'So.', ...args }) };
      return {
        ...{ content: '', thinking: '', finishReason: 'tool_calls', firstTokenMs: null },
        toolCalls: [{ id: 'call', type: 'function' as const, function: call }],
        usage: {
          ...{ promptTokens: 1000, cachedTokens: 0, completionTokens: 30, thinkingTokens: 0 },
          ...{ queueMs: null, promptMs: null, generateMs: null },
        },
        totalMs: 1,
      };
    },
  };
  const store = new Store(':memory:');
  store.saveBank({});
  const notices: string[] = [];
  const operator = new Operator({
    ...{ model: () => model, store, plans: true },
    notify: (kind, text) => notices.push(`${kind}: ${text}`),
    sleep: () => new Promise((done) => setImmediate(done)),
  });
  const t = fakeBridge(snapshot(start), () => ({}));
  const playUntil = async (enough: () => boolean) => {
    const abort = new AbortController();
    const player = new Player(t.bridge, abort.signal, undefined, () => world);
    const playing = operator.play(player, abort.signal).catch((error: unknown) => {
      if (!(error instanceof NotPlaying)) throw error;
    });
    for (let i = 0; i < 4000 && !enough(); i++) await new Promise((done) => setImmediate(done));
    const got = enough();
    abort.abort();
    await playing;
    expect(got).toBe(true);
  };
  return { asked, store, operator, t, notices, playUntil };
}
const last = (r: ChatRequest) => String(r.messages.at(-1)!.content);

describe('the strategist', () => {
  it('makes a plan when there is none, and plays by it', async () => {
    const o = setup([plan('C1', 'C2', 'C3')], []);
    await o.playUntil(() => o.asked.jobs.length > 0);
    const [request] = o.asked.plans;
    expect(request).toMatchObject({
      effort: 'medium',
      thinkingBudget: expect.any(Number) as number,
    });
    expect(last(request!)).toMatch(/^WHY NOW There is no plan yet/);
    expect(last(request!)).toContain('C1 Complete the quest "Cook\'s Assistant"');
    expect(o.operator.state).toMatchObject({
      objective: 'Complete the quest "Cook\'s Assistant"',
      steps: ['Do C1'],
      queue: [{ source: 'qwen', why: 'Because of C2.' }, { source: 'qwen' }],
    });
    const told = last(o.asked.jobs[0]!);
    expect(told).toContain('PLAN 1. Do C1');
    expect(told).toContain("QUEST Cook's Assistant: quest_step does it by a guide");
    expect(told).toContain('Still to bring: 2 Egg (at a farm)');
  });

  it('asks once what a goal means whose words it cannot read, and counts by that', async () => {
    const read: Reply = [
      'goal',
      {
        ...{ levels: [{ skill: 'mining', level: 5 }], quests: [], either: true, rest: null },
        amounts: [{ item: 'gold', count: 500, how: 'have' }],
      },
    ];
    const o = setup([plan('R', 'C1', 'C2', 'C3')], [wait, wait], quests([]), [read]);
    const text = 'dig about until you are at mining 5, or have 500 gold';
    o.operator.setGoal(text);
    await o.playUntil(() => o.asked.jobs.length > 0);
    expect(o.asked.goals).toHaveLength(1);
    expect(last(o.asked.goals[0]!)).toBe(`GOAL ${text}`);
    // There is no gold in this world, so that part does not count.
    expect(last(o.asked.jobs[0]!)).toMatch(/OBJECTIVE .*[Mm]ining (to )?5/);
    const mining = { level: 5, now: 5, xp: 400 };
    o.t.game.now = { ...o.t.game.now, stats: { ...o.t.game.now.stats, mining } };
    await o.playUntil(() => o.store.pastObjectives(1).length > 0);
    expect(o.store.pastObjectives(1)).toMatchObject([{ status: 'done', text }]);
    expect(o.asked.goals).toHaveLength(1);
  });

  it('asks again when the plan cannot be used', async () => {
    const o = setup([plan('C1', 'C99', 'C2'), plan('C1'), plan('C2', 'C1', 'C3')], []);
    await o.playUntil(() => o.asked.jobs.length > 0);
    expect(last(o.asked.plans[1]!)).toContain('there is no "C99"');
    expect(last(o.asked.plans[2]!)).toContain('at least 3');
    expect(o.operator.state.objective).toBe('Complete the quest "Shield of Arrav"');
  });

  it('goes on to the next goal when a quest is done, and plans again meanwhile', async () => {
    const o = setup([plan('C1', 'C3', 'C4'), plan('R', 'C1', 'C2')], [wait, wait, wait]);
    await o.playUntil(() => o.asked.jobs.length > 0);
    o.t.game.now = { ...o.t.game.now, ...quests(["Cook's Assistant"]) };
    await o.playUntil(() => o.asked.plans.length > 1 && o.operator.state.steps[0] === 'Do R');
    expect(o.store.pastObjectives(1)).toMatchObject([
      { status: 'done', reason: "Complete: Cook's Assistant." },
    ]);
    expect(last(o.asked.plans[1]!)).toContain('This is done: Complete the quest');
    expect(o.operator.state.objective).not.toContain('Cook');
  });

  it('is told the methods for what the goals ask for, and so is whoever plays', async () => {
    const o = setup([plan('R', 'C1', 'C2', 'C3')], [wait]);
    o.operator.setGoal('get 15 mining');
    await o.playUntil(() => o.asked.plans.length > 0 && o.asked.jobs.length > 0);
    for (const request of [o.asked.plans[0]!, o.asked.jobs[0]!]) {
      expect(last(request)).toMatch(
        /METHODS for mining, level 1 now, up to 15:\n- Copper ore: level 1/,
      );
    }
  });

  it('thinks the steps over when a method unlocks, and leaves the rest of the plan', async () => {
    const hat: Reply = ['equip', { items: ['Hat'], take_off: null }];
    const steps: Reply = ['steps', { keep: false, why: 'Iron is better.', steps: ['iron to 20'] }];
    const o = setup([plan('R', 'C1', 'C2', 'C3'), steps], [hat, wait, hat, hat], {
      ...{ ...quests([]), worn: [item('w1', 'Hat')] },
    });
    o.operator.setGoal('get 20 mining');
    await o.playUntil(() => o.asked.plans.length > 0 && o.asked.jobs.length > 1);
    const { queue } = o.operator.state;
    const mining = { level: 15, now: 15, xp: 2411 };
    o.t.game.now = { ...o.t.game.now, stats: { ...o.t.game.now.stats, mining } };
    await o.playUntil(() => o.operator.state.steps[0] === 'iron to 20');
    expect(last(o.asked.plans[1]!)).toContain('WHY NOW This is possible now in mining: Iron ore');
    expect(last(o.asked.plans[1]!)).toContain('STEPS 1. Do R');
    expect(o.operator.state.queue).toEqual(queue);
    expect(o.store.objective()!.steps).toEqual(['iron to 20']);
  });

  it("puts its own goal off for the owner's, and says so to nobody but the store", async () => {
    const o = setup([plan('C1', 'C2', 'C3')], [wait, wait]);
    await o.playUntil(() => o.asked.jobs.length > 0);
    o.operator.addGoal('get 5 mining');
    await o.playUntil(() => o.operator.state.objective === 'get 5 mining');
    expect(o.operator.state.queue[0]!.text).toContain("Cook's Assistant");
  });

  it('does at once what the owner wants at once, and then goes on as before', async () => {
    const o = setup([], []);
    o.operator.setGoal('get 20 fishing');
    o.operator.doNow('get 1 mining');
    expect(o.operator.state).toMatchObject({
      objective: 'get 1 mining',
      queue: [{ text: 'get 20 fishing', source: 'owner' }],
    });
  });

  it('hears what the owner says, and answers', async () => {
    const o = setup([plan('R', 'C1', 'C2')], [['tell_owner', { text: 'Very well.' }], wait]);
    o.operator.setGoal('get 20 fishing');
    o.operator.tell('How is it going?');
    await o.playUntil(() => o.asked.jobs.length > 1);
    expect(last(o.asked.jobs[0]!)).toContain('THE OWNER SAYS "How is it going?"');
    expect(o.store.messages().map((m) => [m.from, m.text])).toEqual([
      ['owner', 'How is it going?'],
      ['qwen', 'Very well.'],
    ]);
  });

  it('thinks the plan over with what the owner says, and changes the steps', async () => {
    const o = setup(
      [plan('R', 'C1', 'C2'), plan('R', 'C2', 'C1')],
      [wait, ['tell_owner', { text: 'I will.' }], wait, wait, wait],
    );
    o.operator.setGoal('get 20 fishing');
    await o.playUntil(() => o.asked.plans.length > 0);
    o.operator.tell('Do not wait for quest points.');
    await o.playUntil(() => o.asked.plans.length > 1 && !!o.operator.state.steps.length);
    expect(last(o.asked.plans[1]!)).toMatch(
      /THE OWNER SAID \d+s ago: "Do not wait for quest points\."/,
    );
  });

  it('keeps what was said during a goal of its own, which is about more than that', async () => {
    const o = setup(
      [plan('C1', 'C3', 'C4'), plan('R', 'C1', 'C2'), plan('R', 'C1', 'C2')],
      [['tell_owner', { text: 'I will.' }], wait, wait, wait, wait],
    );
    o.operator.tell('Sell nothing.');
    await o.playUntil(() => o.asked.jobs.length > 1);
    o.t.game.now = { ...o.t.game.now, ...quests(["Cook's Assistant"]) };
    await o.playUntil(() => o.store.pastObjectives(1).length > 0);
    expect(o.store.messages()[0]).toMatchObject({ text: 'Sell nothing.', over: false });
  });

  it('plans once with what was said about a goal that is over by then', async () => {
    const o = setup([plan('C1', 'C2', 'C3')], [['tell_owner', { text: 'I will.' }], wait]);
    o.operator.setGoal('get 5 fishing');
    o.store.addMessage('owner', 'Then do something quiet.');
    o.store.takeMessages('get 5 fishing');
    o.operator.setGoal(null);
    expect(o.store.messages()[0]).toMatchObject({ over: true });
    await o.playUntil(() => o.asked.jobs.length > 0);
    expect(last(o.asked.plans[0]!)).toContain('"Then do something quiet."');
    expect(last(o.asked.jobs[0]!)).not.toContain('Then do something quiet.');
  });

  // On December 29, 2026 it agreed with the owner to do a quest first, which was no candidate for
  // want of a level. It could only write that into the steps of "Get 60 Attack and 60 Strength and
  // 60 Defence", and went on fighting.
  it('changes its goal for what the owner says, also to one that is no candidate', async () => {
    const o = setup(
      [
        plan('C1', 'C2', 'C3'),
        plan('N1=Get 5 Mining', 'N2=Complete the quest "The Knight\'s Sword"', 'R'),
      ],
      [wait, ['tell_owner', { text: 'I will.' }], wait, wait, wait],
    );
    await o.playUntil(() => o.asked.jobs.length > 0);
    const before = o.operator.state.objective!;
    o.operator.tell("Maybe you could do The Knight's Sword quest first.");
    await o.playUntil(() => o.operator.state.objective === 'Get 5 Mining');
    const told = last(o.asked.plans[1]!);
    expect(told).toContain('C1 Complete the quest "The Knight\'s Sword"');
    expect(told).toContain('before it can begin, mining 10 (now 1)');
    expect(o.operator.state).toMatchObject({
      steps: ['Do N1'],
      queue: [{ text: 'Complete the quest "The Knight\'s Sword"' }, { text: before }],
    });
  });

  it.each([
    ['N1', 'goal does not say what N1 is'],
    ['N1=Complete the quest "Nowhere"', 'N1 names no quest that there is'],
    ['N1=Get 10 Mining', 'C2 is there twice'],
    ['N1=Complete the quest "Cook\'s Assistant"', 'N1 is reached already'],
  ])('does not take %s for a goal of its own', async (own, wrong) => {
    const o = setup(
      [plan(own, 'C1', 'C2'), plan('C1', 'C2', 'C3')],
      [],
      quests(["Cook's Assistant"]),
    );
    await o.playUntil(() => o.asked.jobs.length > 0);
    expect(last(o.asked.plans[1]!)).toContain(wrong);
  });

  it('leaves to the owner what only the owner can do, and takes it up again', async () => {
    const o = setup(
      [plan('R', 'C1', 'C3'), plan('C1', 'C2', 'C3')],
      [['quest_step', { quest: 'Shield of Arrav', food: null }]],
    );
    const goal = 'Complete the quest "Shield of Arrav"';
    o.operator.setGoal(goal);
    await o.playUntil(() => o.operator.state.waiting.length > 0 && o.asked.jobs.length > 1);
    expect(o.notices).toEqual(['owner_step: Shield of Arrav: Trade half of it with a friend.']);
    expect(o.operator.state.objective).not.toBe(goal);
    o.operator.handedBack();
    // Nothing was done, so it goes on waiting.
    await o.playUntil(() => o.notices.length > 1);
    expect(o.operator.state.waiting).toHaveLength(1);
    o.t.game.now = { ...o.t.game.now, ...quests(['Shield of Arrav']) };
    o.operator.handedBack();
    await o.playUntil(() => o.operator.state.waiting.length === 0);
  });

  it('waits while the model is away, and then makes the plan', async () => {
    const away = new ModelError('unreachable', 'No route.');
    const o = setup([away, away, plan('C1', 'C2', 'C3')], []);
    await o.playUntil(() => o.asked.jobs.length > 0);
    expect(o.operator.state.problem).toBeNull();
  });
});

describe('the queue', () => {
  it("keeps the owner's goals first, and lets the owner take over one of the model's", () => {
    const store = new Store(':memory:');
    store.plan(new Map(), [
      { text: 'a', source: 'qwen' },
      { text: 'b', source: 'qwen' },
    ]);
    store.addGoal({ text: 'x', source: 'owner' });
    store.addGoal({ text: 'y', source: 'owner' });
    const order = () =>
      store
        .goals()
        .map((g) => g.text)
        .join('');
    const move = (text: string, way: 'up' | 'down') =>
      store.moveGoal(store.goals().find((g) => g.text === text)!.id, way);
    expect(order()).toBe('xyab');
    move('y', 'up');
    move('a', 'down');
    move('x', 'down');
    expect(order()).toBe('yxba');
    move('b', 'up');
    expect(order()).toBe('yxba');
    expect(store.goals().map((g) => g.source)).toEqual(['owner', 'owner', 'owner', 'qwen']);
  });

  it('tells how fast a skill went, and what is left', () => {
    const store = new Store(':memory:', () => 1e9);
    const report = { status: 'done' as const, reason: '', items: {}, ms: 1_800_000 };
    store.addRun(null, 1, 'gather', { resource: 'Iron ore' }, { ...report, xp: { mining: 900 } });
    store.addRun(
      null,
      1,
      'fight',
      { npc: 'Goblin' },
      { ...report, xp: { attack: 400, hitpoints: 133 } },
    );
    expect(store.rates(0)).toEqual({ mining: 1800, attack: 800, hitpoints: 266 });
    expect(store.methodRates(0)).toContainEqual({ skill: 'mining', name: 'Iron ore', rate: 1800 });
    const view = overview(store, world, snapshot(quests(["Cook's Assistant"])), 1e9);
    expect(view.quests.map((q) => q.state)).toEqual(['done', 'open', 'open', 'open', 'open']);
    expect(view.skills.find((s) => s.name === 'mining')?.xpPerHour).toBe(1800);
    expect(view.hoursLeft).toBeGreaterThan(100);
  });
});
