import { describe, expect, it } from 'vitest';
import {
  callItem,
  guideSchema,
  type ItemSlot,
  type QuestFacts,
  type Snapshot,
  type Spot,
  type World,
  type GuideStep,
} from '@harness/protocol';
import {
  belowAdvice,
  findQuest,
  forget,
  freshMemory,
  hasDoses,
  holds,
  itemsToGet,
  leftOf,
  listen,
  lowOnPoints,
  nextStep,
  willDo,
} from '../src/quests/guide.ts';
import { clear, finishTalk, perform } from '../src/quests/perform.ts';
import { findRecipe } from '../src/recipes.ts';
import { stagesFor } from '../src/quests/stage.ts';
import { makeRoom } from '../src/skills/fight.ts';
import { fareOf, keepFor } from '../src/skills/step.ts';
import type { Ctx } from '../src/skills/skill.ts';
import { Player } from '../src/index.ts';
import { bankNear, traveller } from '../src/whereabouts.ts';
import { fakeBridge, item, npc, snapshot, thing } from './fake-bridge.ts';

const guide = guideSchema.parse({
  ...{ id: 'cake', name: 'The Cake', requires: {}, minutes: 5 },
  items: [{ item: 'Coins', count: 5, how: 'work' }],
  steps: [
    { id: 'start', when: { stage: 0 }, do: { talk: 'Baker', choose: ['Yes.'] } },
    {
      id: 'buy',
      when: { stage: 1, lacks: ['Egg'] },
      needs: { Coins: 5 },
      do: { talk: 'Farmer' },
      done: { has: { Egg: 1 } },
    },
    { id: 'pull', when: { stage: 1, before: ['pull'] }, do: { interact: 'Lever', option: 'Pull' } },
    { id: 'give', when: { stage: [1, 2] }, needs: { Egg: 1 }, do: { talk: 'Baker' } },
  ],
});
const having = (...names: string[]) =>
  snapshot({ inventory: names.map((name, i) => item(`i${i}`, name)) });

describe('a guide', () => {
  it('has a next step for every stage and bag', () => {
    const memory = freshMemory(1);
    const next = (at: number[], ...bag: string[]) =>
      nextStep(guide, at, having(...bag), memory)?.id;
    expect(next([0])).toBe('start');
    expect(next([1])).toBe('buy');
    expect(next([1], 'Egg')).toBe('pull');
    memory.after.push('pull');
    expect(next([1], 'Egg')).toBe('give');
    expect(next([5])).toBeUndefined();
  });

  it('says when too few points are left for a prayer that the character knows', () => {
    const [step] = guideSchema.parse({
      ...guide,
      steps: [{ id: 'ogre', when: { stage: 1 }, do: { kill: 'Ogre', pray: 'Shield' } }],
    }).steps;
    const altar = { kind: 'altar', x: 3110, z: 3100, level: 0, way: 14, attackers: [] };
    const world = {
      prayers: { Shield: { level: 43, variable: 97 } },
      stations: () => [{ ...altar, way: 80, x: 3150 }, altar],
    } as unknown as World;
    const says = (level: number, now: number) => {
      const s = snapshot({});
      return lowOnPoints(world, [step!], {
        ...s,
        stats: { ...s.stats, prayer: { level, now, xp: 0 } },
      });
    };
    expect(says(43, 12)).toContain('only 12 of 43 points are left for Shield');
    expect(says(43, 12)).toContain('the nearest altar is at 3110,3100,0, 14 steps away');
    expect(says(43, 43)).toBeNull();
    expect(says(42, 0)).toBeNull();
  });

  it('goes on in the middle of a step that was broken off, though it has brought its item', () => {
    const vault = guideSchema.parse({
      ...guide,
      steps: [
        {
          id: 'vault',
          when: { stage: 1, lacks: ['Egg'] },
          do: [{ use: 'Key', on: 'Door' }, { take: 'Egg' }, { use: 'Key', on: 'Door' }],
          done: { has: { Egg: 1 } },
        },
        { id: 'give', when: { stage: 1 }, do: { talk: 'Baker' } },
      ],
    });
    const s = having('Egg');
    const open = { step: 'vault', part: 2, acted: null, from: s.me };
    const next = (memory: object) => nextStep(vault, [1], s, { ...freshMemory(1), ...memory })?.id;
    expect(next({})).toBe('give');
    expect(next({ open })).toBe('vault');
    // From far away, as after a death, it is begun afresh.
    expect(next({ open: { ...open, from: { ...s.me, x: s.me.x + 100 } } })).toBe('give');
  });

  it('goes out for more meals as long as the bank has some', () => {
    const steps = [
      { id: 'out', when: { meals: 2 }, do: { interact: 'Door', option: 'Open' } },
      { id: 'fight', when: {}, do: { kill: 'Ghost' } },
    ];
    const tomb = guideSchema.parse({ ...guide, steps });
    const next = (meals: number, hasMeals: boolean) => {
      const inventory = Array.from({ length: meals }, (_, i) => item(`i${i}`, 'Trout', ['Eat']));
      return nextStep(tomb, [1], snapshot({ inventory }), { ...freshMemory(1), hasMeals })?.id;
    };
    expect(next(1, true)).toBe('out');
    expect(next(2, true)).toBe('fight');
    expect(next(0, false)).toBe('fight');
  });

  it('knows places by several areas, on whichever floor', () => {
    const floors = [0, 1].map((level) => ({ at: `3100,3095,${level}`, within: 5 }));
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        { id: 'in', when: { near: floors }, do: { talk: 'Baker' } },
        { id: 'out', when: { away: floors }, do: { talk: 'Farmer' } },
      ],
    });
    const from = (x: number, level: number) => {
      const s = having();
      const there = { ...s, me: { ...s.me, x, level } };
      return nextStep({ ...guide, steps }, [1], there, freshMemory(1))?.id;
    };
    expect([from(3100, 0), from(3105, 1), from(3106, 1), from(3100, 2)]).toEqual([
      ...['in', 'in', 'out', 'out'],
    ]);
  });

  it('knows who is in view, and by the option whether he can be talked to', () => {
    const memory = freshMemory(1);
    const sees = (...options: string[]) =>
      holds(
        { seen: { npc: 'Bird', option: 'Attack' } },
        [],
        snapshot({ npcs: [npc('n1', 'Bird', options)] }),
        memory,
      );
    expect([sees('Attack', 'Pluck'), sees('Pluck')]).toEqual([true, false]);
  });

  it('finds the way on from wherever a fall has left the character', () => {
    const [cave, pit] = ['10,20,0', '30,40,0'];
    const steps = [
      { id: 'climb', when: { stage: 1, reach: [pit], cut_off: [cave] }, do: { interact: 'Rocks' } },
      { id: 'swing', when: { stage: 1, reach: [cave] }, do: { interact: 'Rope' }, tries: 9 },
    ];
    const chasm = guideSchema.parse({ ...guide, items: [], steps });
    const from = (...open: string[]) =>
      nextStep(chasm, [1], having(), freshMemory(1), {
        reaches: (_, { x, z, level }) => open.includes(`${x},${z},${level}`),
      } as Partial<World> as World)?.id;
    expect(from(pit)).toBe('climb');
    expect(from(cave)).toBe('swing');
    expect(from(cave, pit)).toBe('swing');
    expect(from()).toBeUndefined();
  });

  it('knows by the journal what parts of a stage are done', () => {
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        { id: 'end', when: { written: ['back to the Baker'] }, do: { talk: 'Baker' } },
        { id: 'egg', when: { unwritten: ['I have the egg'] }, do: { take: 'Egg' } },
        { id: 'milk', when: { unwritten: ['I have the milk'] }, do: { talk: 'Farmer' } },
      ],
    });
    const next = (journal: string) =>
      nextStep({ ...guide, steps }, [1], having(), { ...freshMemory(1), journal })?.id;
    expect(next('I must find things.')).toBe('egg');
    expect(next('I have the egg. I must find milk.')).toBe('milk');
    expect(next('Now I should go back to the baker.')).toBe('end');
  });

  it('knows what is still to be brought', () => {
    expect(itemsToGet(guide, [0], having(), { Coins: 2 })).toEqual([
      { item: 'Coins', count: 5, how: 'work', inBank: 2, isLater: false, isOptional: false },
    ]);
    // The egg is there, so nothing has to be paid any more.
    expect(itemsToGet(guide, [1], having('Egg'), null)).toEqual([]);
    expect(itemsToGet(guide, [1], having(), { Egg: 1 })).toEqual([]);
  });

  it('leaves for later what comes after a place that lets nobody in with it', () => {
    const tomb = guideSchema.parse({
      ...guide,
      items: ['Rope', 'Air rune'].map((name) => ({ item: name, count: 1, how: 'a shop' })),
      steps: [
        { id: 'well', when: { stage: 0 }, needs: { Rope: 1 }, do: { talk: 'Baker' } },
        { id: 'tomb', when: { stage: 1 }, bag: 'none', do: { interact: 'Tomb', option: 'Open' } },
        { id: 'pillar', when: { stage: 2 }, needs: { 'Air rune': 1 }, do: { talk: 'Baker' } },
      ],
    });
    const later = (at: number[]) =>
      itemsToGet(tomb, at, having(), null).map(({ item, isLater }) => [item, isLater]);
    expect(later([0])).toEqual([
      ['Rope', false],
      ['Air rune', true],
    ]);
    expect(later([2])).toEqual([['Air rune', false]]);
    // The guide may also say so itself.
    const items = tomb.items.map((i) => ({ ...i, later: true as const }));
    const [air] = itemsToGet({ ...tomb, items }, [2], having(), null);
    expect(air?.isLater).toBe(true);
  });

  it('leaves room for food, and fetches things only at the step that says so', () => {
    const { steps, ...rest } = guide;
    const feast = guideSchema.parse({
      ...{ ...rest, items: ['Rope', 'Egg'].map((name) => ({ item: name, count: 1, how: 'shop' })) },
      steps: [
        { ...steps[0], when: { stage: 0 }, needs: { Rope: 1 } },
        { id: 'cook', when: { stage: 1 }, bag: 'later', needs: { Egg: 1 }, do: { talk: 'Baker' } },
      ],
    });
    const later = (at: number[]) =>
      itemsToGet(feast, at, having(), null).map(({ item, isLater }) => [item, isLater]);
    expect(later([0])).toEqual([
      ['Rope', false],
      ['Egg', true],
    ]);
    expect(later([1])).toEqual([['Egg', false]]);
  });

  it('takes any axe for the cheapest one, but nothing else for something else', () => {
    const chop = guideSchema.parse({
      ...guide,
      items: [{ item: 'Bronze axe', count: 1, how: 'the axe shop' }],
      steps: [
        { id: 'get', when: { lacks: ['Bronze axe'] }, do: { kill: 'Zombie' } },
        { id: 'wield', when: {}, needs: { 'Bronze axe': 1 }, do: { wear: 'Bronze axe' } },
      ],
    });
    const next = (name: string) => nextStep(chop, [1], having(name), freshMemory(1))?.id;
    expect(['Steel axe', 'Bronze axe', 'Steel pickaxe', 'Battleaxe'].map(next)).toEqual([
      ...['wield', 'wield', 'get', 'get'],
    ]);
    const inBank = (bank: Record<string, number>) => itemsToGet(chop, [1], having(), bank)[0];
    expect(inBank({ 'Mithril axe': 1 })?.inBank).toBe(1);
    expect(inBank({ 'Iron pickaxe': 1 })?.inBank).toBe(0);
  });

  it('is content with any of several things, and does not listen to what is no longer so', () => {
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        { id: 'cage', when: {}, do: { talk: 'Thormac' }, done: { any: ['Cage (a)', 'Cage (b)'] } },
        { id: 'crawl', when: { unheard: ['signed by Zambo'] }, do: { talk: 'Zambo' } },
        { id: 'again', when: {}, do: { talk: 'Guard' }, forget: ['signed by Zambo'] },
      ],
    });
    const crawl = { ...guide, steps };
    const memory = freshMemory(1);
    const s = (...bag: string[]) => ({
      ...having(...bag),
      messages: [{ seq: 7, text: 'It is signed by Zambo.', from: null }],
    });
    const next = (...bag: string[]) => nextStep(crawl, [1], s(...bag) as never, memory)?.id;
    expect([next(), next('Cage (c)'), next('Cage (b)')]).toEqual(['cage', 'cage', 'crawl']);
    listen(crawl, s('Cage (b)') as never, memory);
    expect(next('Cage (b)')).toBe('again');
    forget(steps[2]!, s() as never, memory);
    // The old message is still in view.
    listen(crawl, s() as never, memory);
    expect(next('Cage (b)')).toBe('crawl');
  });

  it('takes what is filled for the same when it is empty, but not the other way round', () => {
    const [empty, filled] = ['Druid pouch (empty)', 'Druid pouch (filled)'];
    expect([empty, filled, 'Pigeon cage (empty)'].map(willDo(empty))).toEqual([true, true, false]);
    expect([empty, filled].map(willDo(filled))).toEqual([false, true]);
  });

  it('takes more doses for fewer, but not the other way round', () => {
    const all = ['Serum 207 (1)', 'Serum 207 (3)', 'Serum 207(p) (3)', 'Olive oil(3)'];
    expect(all.map(willDo('Serum 207 (1)'))).toEqual([true, true, false, false]);
    expect(all.map(willDo('Serum 207 (3)'))).toEqual([false, true, false, false]);
  });

  it('works on until the game says that it cannot go on, each time anew', async () => {
    const building = guideSchema.parse({
      ...guide,
      steps: [
        {
          id: 'build',
          when: {},
          do: {
            ...{ interact: 'Wall', option: 'Repair', maybe: true, times: 9 },
            until: ['You need more bricks.'],
          },
        },
      ],
    });
    let clicks = 0;
    const start = snapshot({ scenery: [thing('l1', 'Wall', ['Repair'])] });
    const { bridge, game } = fakeBridge(start, () =>
      ++clicks % 3 === 0
        ? { messages: [{ seq: clicks, text: 'You need more bricks.' }] }
        : { me: { ...game.now.me, energy: clicks } },
    );
    const player = new Player(bridge, new AbortController().signal);
    const memory = freshMemory(1);
    player.listen = (s) => listen(building, s, memory);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, building.steps[0]!, memory)).toBeNull();
    expect(clicks).toBe(3);
    // The old message is still to be seen, but what it says may no longer be so.
    expect(await perform(ctx, building.steps[0]!, memory)).toBeNull();
    expect(clicks).toBe(6);
  });

  it('pulls only those levers that the plan shows the wrong way', async () => {
    const lever = (option: string, picture: number) => ({
      ...{ interact: 'Lever', option, shown: { 7: picture } },
    });
    const puzzle = guideSchema.parse({
      ...guide,
      steps: [
        {
          id: 'levers',
          when: {},
          do: [{ interact: 'Plan', option: 'Check' }, lever('Pull', 41), lever('Push', 42)],
        },
      ],
    });
    const scenery = [thing('l1', 'Plan', ['Check']), thing('l2', 'Lever', ['Pull', 'Push'])];
    const { bridge, actions } = fakeBridge(snapshot({ scenery }), (a, s) => {
      if (a.do === 'close') return { window: null };
      if (a.do === 'interact' && a.option === 'Check') {
        const shows = { component: 1, text: [], buttons: [], items: [], design: false };
        return { window: { ...shows, pictures: { 7: 42 } } };
      }
      return { me: { ...s.me, energy: s.me.energy - 1 } };
    });
    const player = new Player(bridge, new AbortController().signal);
    const memory = freshMemory(1);
    player.listen = (s) => listen(puzzle, s, memory);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, puzzle.steps[0]!, memory)).toBeNull();
    expect(actions.flatMap((a) => (a.do === 'interact' ? [a.option] : []))).toEqual([
      'Check',
      'Push',
    ]);
  });

  it('rests until it has the energy for a run', async () => {
    const running = guideSchema.parse({
      ...guide,
      steps: [
        { id: 'run', when: {}, do: { interact: 'Lever', option: 'Pull', rested: 30, wait: 1 } },
      ],
    });
    const start = snapshot({ scenery: [thing('l1', 'Lever', ['Pull'])] });
    start.me = { ...start.me, energy: 20, running: true };
    let at = 0;
    const { bridge, game } = fakeBridge(start, (a, s) => {
      if (a.do === 'interact') at = s.me.energy;
      return { messages: [{ seq: 1, text: 'You pull the lever.', from: null }] } as never;
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, patient: false } as unknown as Ctx;
    // Whoever only stands there is not stuck.
    ctx.progress = () => {
      game.now = { ...game.now, me: { ...game.now.me, energy: game.now.me.energy + 1 } };
    };
    expect(await perform(ctx, running.steps[0]!, freshMemory(1))).toBeNull();
    expect(at).toBeGreaterThanOrEqual(30);
    expect(ctx.patient).toBe(false);
  });

  it('asks until it has heard what it wants to know, and then no more', async () => {
    const asking = guideSchema.parse({
      ...guide,
      steps: [
        { id: 'ask', when: {}, do: { talk: 'Boy', times: 9 }, done: { heard: ['by the mill'] } },
      ],
    });
    const says = (text: string) => ({ text: [text], choices: [], canContinue: true });
    let talks = 0;
    const { bridge } = fakeBridge(snapshot({ npcs: [npc('n1', 'Boy', ['Talk-to'])] }), (action) => {
      if (action.do !== 'interact') return { dialogue: null };
      return { dialogue: says(++talks === 3 ? 'It is by the mill.' : 'Go away.') };
    });
    const player = new Player(bridge, new AbortController().signal);
    const memory = freshMemory(1);
    player.listen = (s) => listen(asking, s, memory);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, asking.steps[0]!, memory)).toBeNull();
    expect(talks).toBe(3);
  });

  it('leaves to the model what the guide leaves to it, and goes on after that', async () => {
    const reward = guideSchema.parse({
      ...guide,
      steps: [{ id: 'reward', when: {}, do: { talk: 'Boy', decide: ['Magic', 'Prayer'] } }],
    });
    const asks = { text: ['Which skill?'], choices: ['Prayer', 'Magic'], canContinue: false };
    const says = { text: ['So be it.'], choices: [], canContinue: true };
    const { bridge } = fakeBridge(snapshot({ npcs: [npc('n1', 'Boy', ['Talk-to'])] }), (action) => {
      if (action.do === 'interact') return { dialogue: asks };
      return { dialogue: action.do === 'choose' ? says : null };
    });
    const player = new Player(bridge, new AbortController().signal);
    const memory = freshMemory(1);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, reward.steps[0]!, memory)).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('for you to decide: 1. Prayer 2. Magic') as string,
    });
    expect(await finishTalk(ctx, reward, memory)).toMatchObject({ status: 'blocked' });
    await player.do({ do: 'choose', option: 2 });
    expect(await finishTalk(ctx, reward, memory)).toBeNull();
    expect(player.now!.dialogue).toBeNull();
  });

  it('closes the window that a question waits behind', async () => {
    const looking = guideSchema.parse({
      ...guide,
      steps: [
        {
          ...{ id: 'look', when: {} },
          do: { interact: 'Telescope', option: 'Use', choose: ['I see stars.'] },
        },
      ],
    });
    const view = { design: false, buttons: [], component: 1, text: ['The sky'], items: [] };
    const asks = { text: [], choices: ['I see nothing.', 'I see stars.'], canContinue: false };
    const start = snapshot({ scenery: [thing('l1', 'Telescope', ['Use'], { steps: 1 })] });
    const { bridge, actions } = fakeBridge(start, (action) => {
      if (action.do === 'interact') return { window: view };
      if (action.do === 'close') return { window: null, dialogue: asks };
      return { dialogue: null };
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, looking.steps[0]!, freshMemory(1))).toBeNull();
    expect(actions.at(-1)).toMatchObject({ do: 'choose', option: 2 });
  });

  it('gives an answer that was not given yet first, where a talk goes round', async () => {
    const asking = guideSchema.parse({
      ...guide,
      steps: [{ id: 'ask', when: {}, do: { talk: 'Smith', choose: ['Where?', 'Who?', 'Bye.'] } }],
    });
    const asks = { text: [], choices: ['Who?', 'Where?', 'Bye.'], canContinue: false };
    const said: number[] = [];
    const start = snapshot({ npcs: [npc('n1', 'Smith', ['Talk-to'])] });
    const { bridge } = fakeBridge(start, (action) => {
      if (action.do === 'choose') said.push(action.option);
      return { dialogue: said.includes(3) ? null : asks };
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, asking.steps[0]!, freshMemory(1))).toBeNull();
    expect(said).toEqual([2, 1, 3]);
  });

  it('waits for a skill that has gone down, when the game asks for more of it', async () => {
    const boulder = thing('l1', 'Boulder', ['Smash']);
    const mining = (now: number) => ({ mining: { level: 52, now, xp: 0 } });
    let smashed = 0;
    const { bridge } = fakeBridge(
      snapshot({ scenery: [boulder], stats: mining(51) }),
      (_, s) => {
        const isAble = s.stats['mining']!.now >= 52;
        if (isAble) smashed = s.tick;
        const text = isAble ? 'It breaks.' : 'You need a Mining level of 52 for that.';
        return { messages: [...s.messages, { seq: s.tick, text }] };
      },
      (s) => (s.tick === 60 ? { stats: mining(52) } : {}),
    );
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [{ id: 'smash', when: {}, do: { interact: 'Boulder', option: 'Smash' } }],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(smashed).toBeGreaterThanOrEqual(60);
  });

  it('tries each of several things in the bag that look the same', async () => {
    const herbs = ['i0', 'i1'].map((id) => item(id, 'Herb', ['Identify']));
    const { bridge } = fakeBridge(snapshot({ inventory: herbs }), (a, s) => {
      const isIt = a.do === 'interact' && a.target === 'i1';
      const inventory = isIt ? [herbs[0]!, item('i1', 'Snake weed')] : s.inventory;
      return { inventory, messages: [{ seq: s.tick, text: 'You look at the herb.' }] };
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.next();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        {
          ...{ id: 'look', when: { stage: 1 }, done: { has: { 'Snake weed': 1 } } },
          do: { interact: 'Herb', option: 'Identify' },
        },
      ],
    });
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(player.now!.inventory[1]!.name).toBe('Snake weed');
  });

  it('slips past a character only while it is far enough away', async () => {
    const sneaking = guideSchema.parse({
      ...guide,
      steps: [
        {
          id: 'sneak',
          when: {},
          do: { go: true, at: '3104,3095,0', unseen: { by: 'Witch', within: 3 } },
        },
      ],
    });
    // She comes nearer first, and goes away afterwards.
    let ticks = 0;
    const witch = () => npc('n1', 'Witch', [], { x: 3106 + Math.abs(++ticks - 5) });
    const set: number[] = [];
    const { bridge, game } = fakeBridge(
      snapshot({ npcs: [witch()] }),
      (action, s) => {
        if (action.do !== 'walk') return {};
        set.push(s.npcs[0]!.x);
        return { me: { ...s.me, x: action.x, z: action.z } };
      },
      () => ({ npcs: [witch()] }),
    );
    const steps = [1, 2, 3, 4].map((n) => ({ x: 3100 + n, z: 3095, level: 0 }));
    const world = { route: () => ({ steps, short: 0 }) } as unknown as World;
    const signal = new AbortController().signal;
    const player = new Player(bridge, signal, undefined, () => world);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, sneaking.steps[0]!, freshMemory(1))).toBeNull();
    expect(game.now.me.x).toBe(3104);
    // On the third tile, after three ticks, she can still not be within three of it.
    expect(set).toEqual([3111]);
  });

  it('slips past guards who go rounds, once it knows where they will be', async () => {
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        {
          id: 'sneak',
          when: {},
          do: { go: true, at: '3104,3095,0', unseen: { by: 'Guard', ahead: 1 } },
        },
      ],
    });
    // He goes up and down across the way, so that somebody on it is seen now and then.
    const lane = [3092, 3093, 3094, 3095, 3096, 3097, 3096, 3095, 3094, 3093];
    const guard = (tick: number) =>
      npc('n1', 'Guard', [], { x: 3102, z: lane[tick % lane.length]! });
    let caught = 0;
    const { bridge, game } = fakeBridge(
      snapshot({ npcs: [guard(0)] }),
      (action, s) =>
        action.do === 'walk' ? { me: { ...s.me, x: action.x, z: action.z, running: false } } : {},
      (s) => {
        const [now, next] = [guard(s.tick), guard(s.tick + 1)];
        if (s.me.x === now.x && [now.z, next.z].includes(s.me.z)) caught++;
        return { npcs: [now] };
      },
    );
    const world = {
      reaches: () => true,
      route: (_: Spot, to: Spot) => ({ steps: [to], short: 0 }),
    } as unknown as World;
    const player = new Player(bridge, new AbortController().signal, undefined, () => world);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect([game.now.me.x, caught]).toEqual([3104, 0]);
  });

  it('types a number when the game asks for one', async () => {
    const { bridge, actions } = fakeBridge(
      snapshot(),
      (action) => (action.do === 'amount' ? { asksAmount: false } : {}),
      (s) => (s.tick === 4 ? { asksAmount: true } : {}),
    );
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [{ id: 'bet', when: {}, do: { enter: 101 } }],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(actions).toEqual([{ do: 'amount', value: 101 }]);
  });

  it('drives an animal from behind, until the game takes it on', async () => {
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        {
          id: 'drive',
          when: {},
          do: { drive: 'Sheep', option: 'Prod', at: '3105,3095,0', to: '3108,3095,0' },
        },
      ],
    });
    const PEN = 3200;
    const { bridge, actions, game } = fakeBridge(
      snapshot({ npcs: [npc('n1', 'Sheep', ['Prod'], { x: 3105 })] }),
      (action, s) => {
        if (action.do === 'walk') return { me: { ...s.me, x: action.x, z: action.z } };
        if (action.do !== 'interact') return {};
        const [sheep] = s.npcs;
        const x = sheep!.x === 3108 ? PEN : sheep!.x + Math.sign(sheep!.x - s.me.x);
        return { me: { ...s.me, x: sheep!.x - 1 }, npcs: [{ ...sheep!, x }] };
      },
    );
    const world = {
      drive: (from: Spot, to: Spot) =>
        from.x === PEN
          ? null
          : Array.from({ length: to.x - from.x }, (_, i) => ({ ...from, x: from.x + i + 1 })),
      reaches: () => false,
    } as unknown as World;
    const signal = new AbortController().signal;
    const player = new Player(bridge, signal, undefined, () => world);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(game.now.npcs[0]!.x).toBe(PEN);
    // Behind it once, and then three steps and the last one.
    expect(actions.map((a) => a.do)).toEqual(['walk', ...Array(4).fill('interact')]);
  });

  it.each([undefined, 'Hare'])('goes where something points, until it is there', async (on) => {
    const hare = { x: 3131, z: 3072 };
    const seek = { seek: 'Charm', option: 'Ask', ...(on && { on }) };
    const [step] = guideSchema.parse({
      ...guide,
      steps: [{ id: 'hunt', when: {}, do: seek }],
    }).steps;
    let seq = 0;
    const say = ({ me }: Snapshot) => {
      const [dx, dz] = [hare.x - me.x, hare.z - me.z];
      const side = (by: number, plus: string, minus: string) =>
        by > 0 ? plus : by < 0 ? minus : '';
      const isThere = Math.max(Math.abs(dx), Math.abs(dz)) < 4;
      const way = `${side(dz, 'north', 'south')}-${side(dx, 'east', 'west')}`;
      const text = isThere ? 'It is here!' : `It is to the ${way.replace(/^-|-$/g, '')}.`;
      return { messages: [{ seq: ++seq, text }] };
    };
    const { bridge, actions, game } = fakeBridge(
      snapshot({
        inventory: [item('i1', 'Charm', ['Ask'])],
        npcs: [npc('n1', 'Hare', [], hare)],
      }),
      (action, s) =>
        action.do === 'walk'
          ? { me: { ...s.me, x: action.x, z: action.z } }
          : action.do === 'interact'
            ? say(s)
            : {},
    );
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, step!, freshMemory(1))).toBeNull();
    const { x, z } = game.now.me;
    expect(Math.max(Math.abs(x - hare.x), Math.abs(z - hare.z))).toBeLessThan(4);
    const asked = actions.filter((a) => a.do === 'interact').length;
    // What is in view is gone to at once. Else each answer halves the ground.
    expect(asked).toBeLessThanOrEqual(on ? 2 : 6);
  });

  it('uses the key again if a meal came between it and the door', async () => {
    const use = { use: 'Key', on: 'Door', at: '3105,3095,0', into: '3106,3095,0' };
    const steps = [{ id: 'door', when: {}, danger: true, do: use }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const start = { ...having('Key'), scenery: [thing('l1', 'Door', ['Open'], { x: 3105 })] };
    const { bridge, actions } = fakeBridge(start, (_, s) => {
      player.disturbed = actions.length < 2;
      return player.disturbed ? {} : { me: { ...s.me, x: 3106, z: 3095 } };
    });
    const world = { reaches: () => false, route: () => null } as unknown as World;
    const player = new Player(bridge, new AbortController().signal, undefined, () => world);
    await player.state();
    const ctx = { player, progress: () => {}, hurry: false } as unknown as Ctx;
    expect(await perform(ctx, step!, freshMemory(1))).toBeNull();
    expect(actions.map((a) => a.do)).toEqual(['use', 'use']);
    expect(ctx.hurry).toBe(false);
  });

  it('feels its way over ground that gives way, and remembers what has held', async () => {
    const lanes = (x: number) =>
      [3091, 3095].map((z) => `${x},${z},0 - ${x + 2},${z},0`) as [string, string];
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [{ id: 'grid', when: {}, do: { go: true, feel: [lanes(3100), lanes(3102)] } }],
    });
    const start = { x: 3099, z: 3095, level: 0 };
    // The second half holds on the other side only. Whoever falls lands far away.
    const { bridge, game } = fakeBridge(snapshot({ me: { ...snapshot().me, ...start } }), (a, s) =>
      a.do === 'walk'
        ? { me: { ...s.me, x: a.x, z: a.x > 3102 && a.z === 3095 ? 3200 : a.z } }
        : {},
    );
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    const memory = freshMemory(1);
    expect(await perform(ctx, steps[0]!, memory)).toMatch('gave way at 3102,3095');
    expect(memory.lanes).toEqual({
      '3100,3095,0 - 3102,3095,0': true,
      '3102,3095,0 - 3104,3095,0': false,
    });
    game.now = { ...game.now, me: { ...game.now.me, ...start } };
    await player.next();
    expect(await perform(ctx, steps[0]!, memory)).toBeNull();
    expect(game.now.me).toMatchObject({ x: 3104, z: 3091 });
  });

  it('takes everything off, and remembers what to put on again', async () => {
    const worn = ['Helmet', 'Sword'].map((name, i) => item(`w${i}`, name, ['Remove']));
    const { bridge } = fakeBridge(snapshot({ worn }), (a, s) => ({
      worn: s.worn.filter((i) => a.do !== 'interact' || i.id !== a.target),
    }));
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [{ id: 'strip', when: {}, do: { remove: true } }],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    const memory = freshMemory(1);
    expect(await perform(ctx, steps[0]!, memory)).toBeNull();
    expect(player.now!.worn).toEqual([]);
    expect(memory.laid).toEqual(['Helmet', 'Sword']);
  });

  it('changes clothes without waiting for the end of a fight around it', async () => {
    const guard = npc('n1', 'Guard', ['Attack'], { target: 'me', level: 43 });
    const hat = item('i1', 'Hat', ['Wear']);
    const { bridge, game } = fakeBridge(
      snapshot({ npcs: [guard], inventory: [hat], worn: [item('w1', 'Boots', ['Remove'])] }),
      (a) => ('option' in a && a.option === 'Wear' ? { inventory: [], worn: [hat] } : { worn: [] }),
      // It hits back all the time.
      (s) => ({ me: { ...s.me, animating: true } }),
    );
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [{ id: 'dress', when: {}, do: [{ remove: 'Boots' }, { wear: 'Hat' }] }],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    const { tick } = game.now;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(player.now!.worn).toEqual([hat]);
    expect(game.now.tick - tick).toBeLessThan(6);
  });

  it('is done with a talk that has ended, even while somebody attacks', async () => {
    const guard = npc('n1', 'Guard', ['Attack'], { target: 'me', level: 43 });
    const asks = { text: ['Get in?'], choices: ['Yes.', 'No.'], canContinue: false };
    const { bridge, game } = fakeBridge(
      snapshot({ npcs: [guard], scenery: [thing('l1', 'Cart', ['Search'], { steps: 1 })] }),
      (a) => ({ dialogue: a.do === 'interact' ? asks : null }),
      // It hits back all the time.
      (s) => ({ me: { ...s.me, animating: true } }),
    );
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        { id: 'cart', when: {}, do: { interact: 'Cart', option: 'Search', choose: ['Yes.'] } },
      ],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    const { tick } = game.now;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(game.now.tick - tick).toBeLessThan(15);
  });

  it('gathers what it can get at before what is shut off, and stops with a full bag', async () => {
    const rock = (id: string, x: number, steps: number | null) =>
      thing(id, 'Rocks', ['Mine'], { x, z: 3100, steps });
    const start = snapshot({
      scenery: [
        ...[rock('r1', 3100, 1), rock('r2', 3101, null), rock('r3', 3102, 1)],
        thing('g1', 'Gate', ['Open'], { x: 3102, z: 3101, steps: 1 }),
      ],
      inventory: Array.from({ length: 26 }, (_, i) => item(`i${i}`, 'Boots')),
    });
    const { bridge, actions } = fakeBridge(start, (a, s) =>
      'option' in a && a.option === 'Mine' && s.inventory.length < 28
        ? { inventory: [...s.inventory, item(`i${s.inventory.length}`, 'Rock')] }
        : {},
    );
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        {
          ...{ id: 'rocks', when: {}, done: { has: { Rock: 15 } } },
          do: { interact: 'Rocks', option: 'Mine', at: '3100,3100,0' },
        },
      ],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBe('The bag is full.');
    const clicked = actions.flatMap((a) => ('target' in a ? [a.target] : []));
    expect(clicked.slice(0, 2)).toEqual(['r1', 'r3']);
  });

  it('knows when food runs short, and how good it has to be', () => {
    const pie = (n: number) =>
      snapshot({ inventory: Array.from({ length: n }, (_, i) => item(`i${i}`, 'Pie', ['Eat'])) });
    const isShort = (n: number) => holds({ meals_below: 2 }, [], pie(n), freshMemory(1));
    expect([isShort(1), isShort(2)]).toEqual([true, false]);
    const hard = guideSchema.parse({
      ...guide,
      requires: { food: 12, advised: { agility: 50 } },
    });
    expect(belowAdvice(hard, pie(0))).toBe('agility 50 (now 1)');
  });

  it('eats what there is in the bag, and stops when it is gone', async () => {
    const inventory = ['i1', 'i2'].map((id) => item(id, 'Stew', ['Eat']));
    const { bridge, actions } = fakeBridge(snapshot({ inventory }), (a, s) => ({
      inventory: s.inventory.filter((i) => a.do !== 'interact' || i.id !== a.target),
    }));
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        { id: 'eat', when: {}, do: { interact: 'Stew', option: 'Eat', times: 3, maybe: true } },
      ],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(actions.map((a) => a.do)).toEqual(['interact', 'interact']);
  });

  it('presses a button to the beat that the guide gives', async () => {
    const button = { component: 7, text: 'Add coal' };
    const window = { component: 1, design: false, text: [], buttons: [button], items: [] };
    const pressed: number[] = [];
    const { bridge } = fakeBridge(snapshot({ window } as never), (a, s) => {
      if (a.do === 'press') pressed.push(s.tick);
      return {};
    });
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [{ id: 'stoke', when: {}, do: { press: 'Add coal', times: 3, wait: 5 } }],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(pressed.map((tick) => tick - pressed[0]!)).toEqual([0, 5, 10]);
  });

  it('presses a button in a tab, and goes back to the one before', async () => {
    const dance = { component: 166, kind: 'press' as const, text: '', sets: null };
    const { bridge, actions } = fakeBridge(snapshot(), (action) =>
      action.do === 'tab'
        ? {
            tab: action.tab,
            side:
              action.tab === 'controls'
                ? { component: 147, text: [], buttons: [dance], items: [], design: false }
                : null,
          }
        : {},
    );
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const [step] = guideSchema.parse({
      ...guide,
      steps: [{ id: 'dance', when: {}, do: { press: 166, tab: 'controls' } }],
    }).steps;
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, step!, freshMemory(1))).toBeNull();
    expect(actions).toEqual([
      { do: 'tab', tab: 'controls' },
      { do: 'press', component: 166 },
      { do: 'tab', tab: 'inventory' },
    ]);
  });

  it('waits no longer than until it has got what it waits for', async () => {
    const { bridge, game } = fakeBridge(
      snapshot(),
      () => ({}),
      (s) => (s.tick === 30 ? { inventory: [item('i1', 'Letter', ['Read'])] } : {}),
    );
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        {
          id: 'post',
          when: {},
          do: { go: true, wait: 50, times: 4 },
          done: { has: { Letter: 1 } },
        },
      ],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(game.now.tick).toBeLessThan(35);
  });

  it('waits no longer than until somebody comes', async () => {
    const { bridge, game } = fakeBridge(
      snapshot(),
      () => ({}),
      (s) => (s.tick === 30 ? { npcs: [npc('n1', 'Bird', ['Attack'])] } : {}),
    );
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [
        {
          id: 'lure',
          when: {},
          do: { go: true, wait: 50, times: 4 },
          done: { seen: { npc: 'Bird', option: 'Attack' } },
        },
      ],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(game.now.tick).toBeLessThan(35);
  });

  it('talks to ogres too, whose option has another name', async () => {
    const { bridge, actions } = fakeBridge(
      snapshot({ npcs: [npc('n1', 'Baker', ['Talk'])] }),
      (a) => ({
        dialogue:
          a.do === 'interact' ? { text: ['Me bake.'], choices: [], canContinue: true } : null,
      }),
    );
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, guide.steps[3]!, freshMemory(1))).toBeNull();
    expect(actions[0]).toMatchObject({ target: 'n1', option: 'Talk' });
  });

  it('leaves out an enemy that may be dead already', async () => {
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [{ id: 'kill', when: {}, do: { kill: 'Rat', maybe: true } }],
    });
    const { bridge, actions } = fakeBridge(snapshot(), () => ({}));
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(actions).toEqual([]);
  });

  it('does not look all over the world for what may be nowhere', async () => {
    const steps = [
      { id: 'open', when: {}, do: { interact: 'Pouch', option: 'Open', maybe: true } },
    ];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const { bridge, actions } = fakeBridge(snapshot(), () => ({}));
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    // Any look at the map would fail here.
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, step!, freshMemory(1))).toBeNull();
    expect(actions).toEqual([]);
  });

  it('says what is wrong with a step that does two things at once', () => {
    const step = { id: 'x', when: {}, do: { talk: 'Baker', take: 'Egg' } };
    expect(() => guideSchema.parse({ ...guide, steps: [step] })).toThrow('Exactly one of');
  });
});

describe('a step', () => {
  it('ends a fight when the loser asks for its life, and gives the answer of the guide', async () => {
    const dialogue = (text: string, ...choices: string[]) => ({
      dialogue: { text: [text], choices, canContinue: choices.length === 0 },
    });
    let hits = 0;
    const { bridge, actions } = fakeBridge(
      snapshot({ npcs: [npc('n1', 'Knight', ['Attack'], { level: 3, steps: 1 })] }),
      (action, s) => {
        if (action.do === 'continue') {
          return s.dialogue!.text[0] === 'Stop!'
            ? dialogue('Will you spare me?', 'No.', 'Yes, I will.')
            : { dialogue: null };
        }
        if (action.do === 'choose') return { dialogue: null };
        if (action.do !== 'interact') return {};
        // First comes a new level, which is no reason to stop.
        return { ...dialogue(++hits === 1 ? 'You just advanced a level!' : 'Stop!') };
      },
    );
    const player = new Player(bridge, new AbortController().signal);
    const steps = [{ id: 'spare', when: {}, do: { kill: 'Knight', choose: ['Yes, I will.'] } }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    await player.state();
    expect(await perform(ctx as never, step!, freshMemory(1))).toBeNull();
    expect(hits).toBe(2);
    expect(actions.at(-1)).toEqual({ do: 'choose', option: 2 });
  });

  it('fights only those of the level that the guide asks for', async () => {
    const monk = (id: string, level: number, steps: number) =>
      npc(id, 'Monk', ['Attack'], { level, steps });
    const start = snapshot({ npcs: [monk('n1', 17, 1), monk('n2', 30, 4)] });
    const { bridge, actions } = fakeBridge(start, (action, s) =>
      action.do === 'interact'
        ? {
            npcs: s.npcs.filter(({ id }) => id !== action.target),
            stats: { ...s.stats, strength: { level: 1, now: 1, xp: 1e6 } },
          }
        : {},
    );
    const player = new Player(bridge, new AbortController().signal);
    const steps = [{ id: 'monk', when: {}, do: { kill: 'Monk', level: 30 } }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    await player.state();
    expect(await perform(ctx as never, step!, freshMemory(1))).toBeNull();
    expect(actions.filter((a) => a.do === 'interact')).toMatchObject([{ target: 'n2' }]);
  });

  it('fights on until the game says that it is over, though others have died before', async () => {
    let kills = 0;
    const yields = { text: ['Enough! You have won.'], choices: [], canContinue: true };
    const ghost = () => npc(`n${kills}`, 'Ghost', ['Attack'], { steps: 1 });
    const { bridge, actions } = fakeBridge(snapshot({ npcs: [ghost()] }), (action) => {
      if (action.do === 'continue') return { dialogue: null };
      if (action.do !== 'interact') return {};
      kills++;
      return { npcs: [ghost()], ...(kills === 3 && { dialogue: yields }) };
    });
    const player = new Player(bridge, new AbortController().signal);
    const steps = [{ id: 'g', when: {}, do: { kill: 'Ghost', says: 'You have won' } }];
    const duel = guideSchema.parse({ ...guide, steps });
    const memory = freshMemory(1);
    player.listen = (s) => listen(duel, s, memory);
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    await player.state();
    expect(await perform(ctx as never, duel.steps[0]!, memory)).toBeNull();
    expect(actions.filter((a) => a.do === 'interact')).toHaveLength(3);
  });

  it('does not look for somebody who was beaten before the fight began', async () => {
    const start = snapshot({ scenery: [thing('l1', 'Tomb', ['Search'])] });
    const { bridge, actions } = fakeBridge(start, (a) => ({
      dialogue:
        a.do === 'interact'
          ? { text: ['The ghost fades away.'], choices: [], canContinue: true }
          : null,
    }));
    const player = new Player(bridge, new AbortController().signal);
    const [step] = guideSchema.parse({
      ...guide,
      steps: [
        {
          ...{ id: 'ghost', when: { unheard: ['The ghost fades'] } },
          do: [{ interact: 'Tomb', option: 'Search' }, { kill: 'Ghost' }],
        },
      ],
    }).steps;
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    await player.state();
    const memory = { ...freshMemory(1), heard: ['The ghost fades'] };
    expect(await perform(ctx as never, step!, memory)).toBeNull();
    expect(actions.filter((a) => a.do === 'interact')).toHaveLength(1);
  });

  it('does not call up again who was beaten in the middle of the step', async () => {
    const start = snapshot({ scenery: [thing('l1', 'Tomb', ['Search'])] });
    const { bridge, actions } = fakeBridge(start, () => ({}));
    const player = new Player(bridge, new AbortController().signal);
    const [step] = guideSchema.parse({
      ...guide,
      steps: [
        {
          ...{ id: 'ghost', when: { unheard: ['The ghost fades'] } },
          do: [
            { kill: 'Ghost', maybe: true },
            { interact: 'Tomb', option: 'Search' },
            { kill: 'Ghost' },
          ],
        },
      ],
    }).steps;
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    await player.state();
    const memory = { ...freshMemory(1), heard: ['The ghost fades'] };
    expect(await perform(ctx as never, step!, memory)).toBeNull();
    expect(actions.filter((a) => a.do === 'interact')).toEqual([]);
  });

  it('puts down what comes along when the bag is full of it', async () => {
    const bag = (...names: string[]) => names.map((name, i) => item(`i${i}`, name, ['Drop']));
    const others = Array.from({ length: 26 }, () => 'Rope');
    const { bridge, actions } = fakeBridge(
      snapshot({ npcs: [npc('n1', 'Fishing spot', ['Net'])], inventory: bag(...others) }),
      (action, s) => {
        if (action.do !== 'interact') return {};
        const names = s.inventory.map((i) => i.name);
        if (action.option === 'Drop') {
          return { inventory: s.inventory.filter((i) => i.id !== action.target) };
        }
        return {
          inventory: bag(...names, names.includes('Raw shrimps') ? 'Raw trout' : 'Raw shrimps'),
        };
      },
    );
    const player = new Player(bridge, new AbortController().signal);
    const [step] = guideSchema.parse({
      ...guide,
      steps: [
        {
          ...{ id: 'fish', when: {}, done: { has: { 'Raw trout': 2 } } },
          do: { interact: 'Fishing spot', option: 'Net' },
        },
      ],
    }).steps;
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    await player.state();
    await perform(ctx as never, step!, freshMemory(1));
    expect(player.now!.inventory.filter((i) => i.name === 'Rope')).toHaveLength(26);
    expect(actions.some((a) => a.do === 'interact' && a.option === 'Drop')).toBe(true);
    expect(player.now!.inventory.filter((i) => i.name === 'Raw trout').length).toBeGreaterThan(0);

    // What it had caught when it was broken off is told apart from what was there before.
    const own = [...others.slice(1), 'Raw shrimps', 'Raw shrimps', 'Raw cod'];
    const held = { fish: ['Rope', 'Raw cod'] };
    const again = fakeBridge(snapshot({ inventory: bag(...own) }), (action, s) =>
      action.do === 'interact'
        ? { inventory: s.inventory.filter((i) => i.id !== action.target) }
        : {},
    );
    const next = new Player(again.bridge, new AbortController().signal);
    await next.state();
    await clear(next, held.fish, { 'Raw trout': 2 });
    expect(new Set(next.now!.inventory.map((i) => i.name))).toEqual(new Set(['Rope', 'Raw cod']));
  });

  it('clicks a door only while there is no way to what lies behind it', async () => {
    const spots = { at: '3102,3095,0', into: '3103,3095,0' };
    const [step] = guideSchema.parse({
      ...guide,
      steps: [
        {
          ...{ id: 'in', when: {} },
          do: { interact: 'Door', option: 'Open', exact: true, ...spots },
        },
      ],
    }).steps;
    const open = async (needed: number) => {
      let clicks = 0;
      const start = snapshot({ scenery: [thing('l1', 'Door', ['Open'])] });
      const says = { text: ['It opens.'], choices: [], canContinue: true };
      const { bridge } = fakeBridge(start, (a) => {
        if (a.do === 'interact') clicks++;
        return { dialogue: a.do === 'interact' ? says : null };
      });
      const route = () => ({ steps: [], cost: 0, short: clicks < needed ? 1 : 0 });
      const world = { route } as unknown as World;
      const player = new Player(bridge, new AbortController().signal, undefined, () => world);
      await player.state();
      const ctx = { player, progress: () => {} } as unknown as Ctx;
      expect(await perform(ctx, step!, freshMemory(1))).toBeNull();
      return clicks;
    };
    expect(await open(0)).toBe(0);
    expect(await open(1)).toBe(1);
    // A fight or bad luck kept it shut.
    expect(await open(3)).toBe(3);
  });

  it('goes on with the way that comes next, once those before it have shut behind it', async () => {
    const ways = [
      { interact: 'Gate', option: 'Open', at: '3095,3095,0', into: '3096,3095,0' },
      { interact: 'Boulder', option: 'Smash', at: '3098,3095,0', into: '3099,3095,0' },
      { interact: 'Rock', option: 'Smash', at: '3102,3095,0', into: '3103,3095,0' },
    ];
    const steps = [{ id: 'in', when: {}, do: ways.map((d) => ({ ...d, exact: true })) }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const start = snapshot({ scenery: [thing('l1', 'Rock', ['Smash'])] });
    const { bridge, actions } = fakeBridge(start, () => ({}));
    const isShut = (x: number) => x < 3099 || (x > 3102 && actions.length === 0);
    const route = (_: Spot, { x }: Spot) => ({ steps: [], cost: 0, short: isShut(x) ? 5 : 0 });
    const world = { route, missing: () => null } as unknown as World;
    const player = new Player(bridge, new AbortController().signal, undefined, () => world);
    await player.state();
    const ctx = { player, progress: () => {}, heard: [] } as unknown as Ctx;
    expect(await perform(ctx, step!, freshMemory(1))).toBeNull();
    expect(actions).toEqual([{ do: 'interact', target: 'l1', option: 'Smash' }]);
  });
});

describe('a click of a step', () => {
  const start = (spell?: string) => {
    const to = spell ? { cast: spell, on: 'Guard' } : { interact: 'Guard', option: 'Rob' };
    const steps = [{ id: 'a', when: {}, do: to, done: { has: { Key: 1 } } }];
    return guideSchema.parse({ ...guide, steps }).steps[0]!;
  };
  const ctxOf = async (bridge: ReturnType<typeof fakeBridge>['bridge']) => {
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    return { player, progress: () => {} } as unknown as Ctx;
  };

  it('opens no door for a spell, which only needs a clear view', async () => {
    const scenery = [thing('l1', 'Door', ['Open'])];
    const npcs = [npc('n1', 'Guard', ['Rob'], { steps: null })];
    const { bridge, actions } = fakeBridge(snapshot({ scenery, npcs }), () => ({
      inventory: [item('i1', 'Key')],
    }));
    const ctx = await ctxOf(bridge);
    expect(await perform(ctx, start('Wind Strike'), freshMemory(1))).toBeNull();
    expect(actions).toEqual([{ do: 'cast', spell: 'Wind Strike', target: 'n1' }]);
  });

  it('takes the way of the map round a door that is locked', async () => {
    const scenery = [thing('l1', 'Door', ['Open'])];
    const guard = (steps: number | null) =>
      npc('n1', 'Guard', ['Rob'], { steps, x: 3103, z: 3095 });
    const { bridge, actions } = fakeBridge(
      snapshot({ scenery, npcs: [guard(null)] }),
      (a, { me }) => {
        if (a.do === 'walk') return { me: { ...me, x: a.x, z: a.z }, npcs: [guard(1)] };
        const isDoor = a.do === 'interact' && a.option === 'Open';
        return isDoor ? {} : { inventory: [item('i1', 'Key')] };
      },
    );
    const steps = [3101, 3102].map((x) => ({ x, z: 3095, level: 0 }));
    const route = ({ x }: Spot) => ({ steps: steps.filter((s) => s.x > x), cost: 0, short: 1 });
    const world = { route, missing: () => null, find: () => null } as unknown as World;
    const player = new Player(bridge, new AbortController().signal, undefined, () => world);
    await player.state();
    const ctx = { player, progress: () => {}, heard: [] } as unknown as Ctx;
    expect(await perform(ctx, start(), freshMemory(1))).toBeNull();
    const clicks = actions.map((a) => (a.do === 'interact' ? a.option : a.do));
    expect(clicks[0]).toBe('Open');
    expect(clicks.filter((c) => c === 'Open')).toHaveLength(1);
    expect(clicks).toContain('walk');
    expect(clicks.at(-1)).toBe('Rob');
  });

  it('goes round to what is close by behind a wall, and has no door', async () => {
    const guard = (steps: number | null) =>
      npc('n1', 'Guard', ['Rob'], { steps, x: 3102, z: 3095 });
    const { bridge, actions } = fakeBridge(snapshot({ npcs: [guard(null)] }), (a, s) => {
      if (a.do === 'walk') return { me: { ...s.me, x: a.x, z: a.z }, npcs: [guard(1)] };
      if (s.npcs[0]!.steps === null) return { ok: false, reason: 'no_path', detail: 'No way.' };
      return { inventory: [item('i1', 'Key')] };
    });
    // Out to the north, along the wall, and back.
    const steps = [3096, 3097, 3098].map((z) => ({ x: 3100, z, level: 0 }));
    steps.push({ x: 3102, z: 3098, level: 0 }, { x: 3102, z: 3096, level: 0 });
    const route = ({ x, z }: Spot) => {
      const at = steps.findIndex((q) => q.x === x && q.z === z);
      return { steps: steps.slice(at + 1), cost: 0, short: 1 };
    };
    const world = { route, missing: () => null, find: () => null } as unknown as World;
    const player = new Player(bridge, new AbortController().signal, undefined, () => world);
    await player.state();
    const ctx = { player, progress: () => {}, heard: [] } as unknown as Ctx;
    expect(await perform(ctx, start(), freshMemory(1))).toBeNull();
    const clicks = actions.map((a) => (a.do === 'interact' ? a.option : a.do));
    expect(clicks).toContain('walk');
    expect(clicks.filter((c) => c === 'Rob')).toHaveLength(2);
    expect(clicks.at(-1)).toBe('Rob');
  });

  it('is over as soon as it has brought its item, though the character goes on', async () => {
    let ticks = 0;
    const npcs = [npc('n1', 'Guard', ['Rob'], { steps: 1 })];
    const { bridge, game } = fakeBridge(
      snapshot({ npcs }),
      (_, s) => ({ me: { ...s.me, animating: true } }),
      (s) => (s.me.animating && ++ticks === 5 ? { inventory: [item('i1', 'Key')] } : {}),
    );
    const ctx = await ctxOf(bridge);
    expect(await perform(ctx, start(), freshMemory(1))).toBeNull();
    expect(game.now.tick).toBeLessThan(20);
  });
});

describe('a lever', () => {
  const pull = { interact: 'Lever', option: 'Pull', says: 'is now up' };
  const [step] = guideSchema.parse({ ...guide, steps: [{ id: 'pull', when: {}, do: pull }] }).steps;

  /** One that goes up and down in turn, and tells so. */
  const pulled = async (isUp: boolean, fights: boolean) => {
    let up = isUp;
    let blow = 0;
    const { bridge, actions } = fakeBridge(
      snapshot({ scenery: [thing('l1', 'Lever', ['Pull'])] }),
      (_, { messages }) => {
        up = !up;
        const text = `The lever is now ${up ? 'up' : 'down'}.`;
        return { messages: [...messages, { seq: messages.length + 1, text }] };
      },
      // Whoever is attacked never comes to rest.
      ({ me }) => (fights ? { me: { ...me, animating: blow++ % 2 === 0 } } : {}),
    );
    const player = new Player(bridge, new AbortController().signal);
    const memory = freshMemory(1);
    player.listen = (s) => listen({ ...guide, steps: [step!] }, s, memory);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, step!, memory)).toBeNull();
    return [actions.length, up];
  };

  it('is pulled until the game says that it is where it should be', async () => {
    expect(await pulled(false, false)).toEqual([1, true]);
    expect(await pulled(true, false)).toEqual([2, true]);
  });

  it('is not pulled back down in the middle of a fight', async () => {
    expect(await pulled(false, true)).toEqual([1, true]);
  });
});

describe('a way that the map does not know of', () => {
  it('is walked if it is in view, as after a web was cut', async () => {
    const { bridge, game } = fakeBridge(snapshot(), (a, s) =>
      a.do === 'walk' ? { me: { ...s.me, x: a.x, z: a.z } } : {},
    );
    const world = { route: () => null, missing: () => null } as unknown as World;
    const player = new Player(bridge, new AbortController().signal, undefined, () => world);
    await player.state();
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map() } as unknown as Ctx;
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [{ id: 'out', when: {}, do: { go: true, at: '3104,3095,0', within: 0 } }],
    });
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(game.now.me).toMatchObject({ x: 3104, z: 3095 });
  });
});

describe('a step in which luck decides', () => {
  const chest = (x: number) => ({
    ...{ interact: 'Chest', option: 'Search', at: `${x},3095,0`, exact: true },
  });
  const [step] = guideSchema.parse({
    ...guide,
    steps: [
      {
        ...{ id: 'search', any: true, when: { lacks: ['Egg'], hungry: false } },
        do: [chest(3101), chest(3103), chest(3105)],
        done: { has: { Key: 3 } },
      },
    ],
  }).steps;

  /** The chests are searched one after the other. What comes of each search is told by its number. */
  const search = async (comes: (n: number) => Partial<Snapshot>) => {
    const scenery = [3101, 3105].map((x) => ({ ...thing(`l${x}`, 'Chest', ['Search']), x }));
    const { bridge, actions } = fakeBridge(snapshot({ scenery }), (a) =>
      a.do === 'interact' ? comes(actions.length) : {},
    );
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    const problem = await perform(ctx, step!, { ...freshMemory(1), fed: true });
    return [problem, actions.flatMap((a) => (a.do === 'interact' ? [a.target] : []))];
  };
  const bread = item('i9', 'Bread', ['Eat']);
  const keys = (n: number) => ({ inventory: [bread, item('i0', 'Key', [], n)] });

  it('passes over what fails, and goes round until it has enough', async () => {
    const [problem, searched] = await search(keys);
    expect(problem).toBeNull();
    expect(searched).toEqual(['l3101', 'l3105', 'l3101']);
  });

  it('stops when it is not its time any more, such as without food', async () => {
    const [, searched] = await search((n) => (n < 2 ? keys(1) : { inventory: [] }));
    expect(searched).toEqual(['l3101', 'l3105']);
  });
});

describe('hunger', () => {
  const { steps } = guideSchema.parse({
    ...guide,
    steps: [
      { id: 'out', when: { hungry: true }, do: { go: true } },
      { id: 'fight', when: { hungry: false }, do: [{ go: true }, { kill: 'Ogre' }] },
    ],
  });
  const hunger = { ...guide, steps };
  const next = (memory: object, ...food: string[]) => {
    const inventory = food.map((name, i) => item(`i${i}`, name, ['Eat']));
    return nextStep(hunger, [1], snapshot({ inventory }), { ...freshMemory(1), ...memory })?.id;
  };

  it('is only felt by those who had food with them', () => {
    expect(next({})).toBe('fight');
    expect(next({ fed: true }, 'Bread')).toBe('fight');
    expect(next({ fed: true })).toBe('out');
  });

  it('is a reason not to go on with a step that was broken off', () => {
    const open = { step: 'fight', part: 1, acted: null, from: snapshot().me };
    expect(next({ open, fed: true }, 'Bread')).toBe('fight');
    expect(next({ open, fed: true })).toBe('out');
  });

  it('is a reason not to go on with a fight that the character has run from', () => {
    const steps = [
      { id: 'out', when: { meals_below: 1 }, do: { interact: 'Door', option: 'Open' } },
      { id: 'fight', when: {}, do: [{ interact: 'Altar', option: 'Touch' }, { kill: 'Ghost' }] },
    ];
    const ghost = guideSchema.parse({ ...guide, steps });
    const open = { step: 'fight', part: 1, acted: null, from: snapshot().me };
    const after = (more: object) =>
      nextStep(ghost, [1], snapshot(), { ...freshMemory(1), open, fed: true, ...more })?.id;
    expect(after({})).toBe('fight');
    expect(after({ lost: 'fight' })).toBe('out');
  });
});

describe('a fight with a bow', () => {
  it('puts the bow in the hand for it, and then the sword again', async () => {
    const names = ['Sword', 'Bow', 'Ice arrows'];
    const all = names.map((name, i) => item(`i${i}`, name, ['Wield']));
    const [sword, bow, arrows] = all as [ItemSlot, ItemSlot, ItemSlot];
    const ogre = npc('n1', 'Ogre', ['Attack'], { level: 5, health: 1 });
    const held: string[] = [];
    const { bridge } = fakeBridge(
      snapshot({ worn: [sword], inventory: [bow, arrows], npcs: [ogre] }),
      (a, s) => {
        if (a.do !== 'interact') return {};
        if (a.option === 'Attack') {
          held.push(...s.worn.map((i) => i.name));
          const stats = { ...s.stats, ranged: { level: 1, now: 1, xp: 40 } };
          return { stats, npcs: [{ ...ogre, health: 0 }] };
        }
        const put = s.inventory.find((i) => i.id === a.target)!;
        const isArrow = (i: ItemSlot) => i.name === 'Ice arrows';
        const [off, on] = [true, false].map((goes) =>
          s.worn.filter((i) => (isArrow(i) === isArrow(put)) === goes),
        );
        const rest = s.inventory.filter((i) => i.id !== a.target);
        return { worn: [...on!, put], inventory: [...rest, ...off!] };
      },
    );
    const by = { bow: 'Bow', arrows: 'Ice arrows' };
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [{ id: 'fight', when: {}, do: { kill: 'Ogre', by } }],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, fled: new Map(), progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, steps[0]!, freshMemory(1))).toBeNull();
    expect(held.sort()).toEqual(['Bow', 'Ice arrows']);
    expect(player.now!.worn.map((i) => i.name)).toContain('Sword');
  });
});

describe('a fight from out of reach', () => {
  const spells = { 'Fire strike': { level: 13, runes: { 'Fire rune': 3 } } };
  const known = {
    ...{ spells, prayers: {}, sees: () => true, hits: {}, nearestBank: () => null },
    route: () => ({ steps: [], cost: 0, short: 0 }),
  };
  const world = known as unknown as World;
  const { steps } = guideSchema.parse({
    ...guide,
    steps: [
      {
        id: 'fight',
        when: {},
        do: { kill: 'Ogre', by: { cast: ['Fire strike'] }, from: '3200,3200,0' },
      },
    ],
  });
  const fightWith = async (
    magic: number,
    x: number,
    /** `led`: so many tiles away from there by the first spell. */
    { led = 0, step = steps[0]! }: { led?: number; step?: GuideStep } = {},
  ) => {
    const runes = item('i1', 'Fire rune', ['Drop'], 9);
    const ogre = npc('n1', 'Ogre', ['Attack'], {
      ...{ level: 5, health: 1, x, z: 3200, size: 2 },
      ...(led > 0 && { target: 'me' }),
    });
    const start = snapshot({ inventory: [runes], npcs: [ogre] });
    const stats = { ...start.stats, magic: { level: magic, now: magic, xp: 0 } };
    const me = { ...start.me, x: 3200, z: 3200, level: 0 };
    const { bridge, actions } = fakeBridge({ ...start, me, stats }, (a, s) => {
      if (a.do === 'cast' && s.me.x < 3200 + led) return { me: { ...me, x: 3200 + led } };
      if (a.do !== 'cast' && !(a.do === 'interact' && a.option === 'Attack')) return {};
      const learned = { ...s.stats, magic: { level: magic, now: magic, xp: 40 } };
      return { stats: learned, npcs: [{ ...ogre, health: 0 }] };
    });
    const player = new Player(
      bridge,
      new AbortController().signal,
      () => {},
      () => world,
    );
    await player.state();
    const ctx = { player, fled: new Map(), progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, step, freshMemory(1))).toBeNull();
    return actions.filter((a) => a.do !== 'tab' && a.do !== 'press');
  };

  it('casts from the tile of the guide', async () => {
    expect(await fightWith(13, 3205)).toEqual([{ do: 'cast', spell: 'Fire strike', target: 'n1' }]);
  });

  it('is done by hand without the level for it', async () => {
    const actions = await fightWith(12, 3201);
    expect(actions).toEqual([{ do: 'interact', target: 'n1', option: 'Attack' }]);
  });

  it('does not go back to the tile for somebody who only hits from afar', async () => {
    const [fight] = steps;
    const step = { ...fight!, do: [{ ...fight!.do[0]!, pray: ['Protect from Magic'] }] };
    const cast = { do: 'cast', spell: 'Fire strike', target: 'n1' };
    expect(await fightWith(13, 3208, { step, led: 3 })).toEqual([cast, cast]);
  });

  it('is done by hand if the bow is not there', async () => {
    const [fight] = steps;
    const by = { bow: 'Shortbow', arrows: 'Iron arrow' };
    const step = { ...fight!, do: [{ ...fight!.do[0]!, by }] };
    expect(await fightWith(1, 3201, { step })).toEqual([
      { do: 'interact', target: 'n1', option: 'Attack' },
    ]);
  });

  it('ends with the last of the runes, and does not come out to fight by hand', async () => {
    const [fight] = steps;
    const step = { ...fight!, do: [{ ...fight!.do[0]!, by: ['Fire strike'] }] };
    const ogre = npc('n1', 'Ogre', ['Attack'], { level: 5, health: 1, x: 3205, z: 3200 });
    const start = snapshot({ npcs: [ogre] });
    const me = { ...start.me, x: 3200, z: 3200, level: 0 };
    const stats = { ...start.stats, magic: { level: 13, now: 13, xp: 0 } };
    const text = 'You do not have enough Fire Runes to cast this spell.';
    const { bridge, actions } = fakeBridge({ ...start, me, stats }, (a) =>
      a.do === 'cast' ? { messages: [{ seq: 1, text }] } : {},
    );
    const signal = new AbortController().signal;
    const player = new Player(bridge, signal, undefined, () => world);
    await player.state();
    const ctx = { player, fled: new Map(), progress: () => {} } as unknown as Ctx;
    // The guide has a step for whoever has none left.
    expect(await perform(ctx, step, freshMemory(1))).toBeNull();
    const deeds = actions.filter((a) => a.do === 'cast' || a.do === 'interact');
    expect(deeds).toEqual([{ do: 'cast', spell: 'Fire strike', target: 'n1' }]);
  });

  it('casts what hurts the enemy by what the game has said, and else waits', async () => {
    const turns = { 'turns blue': ['Water strike'], 'turns orange': [] };
    const { steps: changing } = guideSchema.parse({
      ...guide,
      steps: [
        {
          id: 'fight',
          when: {},
          do: { kill: 'Ogre', by: { cast: ['Fire strike'], turns }, from: '3200,3200,0' },
        },
      ],
    });
    const more = { ...spells, 'Water strike': { level: 5, runes: { 'Water rune': 1 } } };
    const runes = ['Fire rune', 'Water rune'].map((name, i) => item(`i${i}`, name, ['Drop'], 99));
    const ogre = npc('n1', 'Ogre', ['Attack'], { level: 5, health: 1, x: 3205, z: 3200 });
    const start = snapshot({ inventory: runes, npcs: [ogre] });
    const magic = (xp: number) => ({ ...start.stats, magic: { level: 13, now: 13, xp } });
    const me = { ...start.me, x: 3200, z: 3200, level: 0 };
    const said = (seq: number, text: string) => ({ messages: [{ seq, text, from: null }] });
    const cast: string[] = [];
    const { bridge } = fakeBridge(
      { ...start, me, stats: magic(0) },
      (a, s) => {
        if (a.do !== 'cast') return {};
        cast.push(`${a.spell} from ${s.messages[0]?.text ?? 'the start'}`);
        const npcs = a.spell === 'Water strike' ? [{ ...ogre, health: 0 }] : [ogre];
        return { stats: magic(40 * cast.length), npcs };
      },
      ({ tick }) =>
        tick === 20 ? said(1, 'It turns orange.') : tick === 40 ? said(2, 'It turns blue.') : {},
    );
    const signal = new AbortController().signal;
    const knows = { ...world, spells: more } as unknown as World;
    const player = new Player(
      bridge,
      signal,
      () => {},
      () => knows,
    );
    await player.state();
    const ctx = { player, fled: new Map(), progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, changing[0]!, freshMemory(1))).toBeNull();
    expect(new Set(cast)).toEqual(
      new Set(['Fire strike from the start', 'Water strike from It turns blue.']),
    );
  });
});

describe('what is used on something', () => {
  it('finds it in the bag first, though there is the like of it in the room', async () => {
    const inventory = [item('i0', 'Tinderbox'), item('i1', 'Candle')];
    const scenery = [thing('l1', 'Candle', ['Take'])];
    const { bridge, actions } = fakeBridge(snapshot({ inventory, scenery }), () => ({}));
    const { steps } = guideSchema.parse({
      ...guide,
      steps: [{ id: 'light', when: {}, do: { use: 'Tinderbox', on: 'Candle' } }],
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    await perform({ player, progress: () => {} } as unknown as Ctx, steps[0]!, freshMemory(1));
    expect(actions[0]).toEqual({ do: 'use', item: 'i0', target: 'i1' });
  });

  it('has done its work once it is gone, whatever the game says of it', async () => {
    const start = { ...having('Horn'), scenery: [thing('l1', 'Well', [])] };
    const { bridge, actions } = fakeBridge(start, () => ({
      inventory: [],
      messages: [{ seq: 9, text: "A voice says: you can't hide." }],
    }));
    const steps = [{ id: 'feed', when: {}, do: { use: 'Horn', on: 'Well' } }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, step!, freshMemory(1))).toBeNull();
    expect(actions).toHaveLength(1);
  });
});

describe('what a guide keeps', () => {
  it('is what the steps from here on handle, so that the rest is only food', () => {
    const at = (stage: number, item: string) => ({
      ...guide.steps[0]!,
      when: { stage },
      needs: { [item]: 1 },
    });
    const salad = { ...guide, steps: [at(1, 'Swordfish'), at(2, 'Egg')] };
    expect(keepFor(salad, [1])).toEqual(expect.arrayContaining(['Swordfish', 'Egg']));
    expect(keepFor(salad, [2])).not.toContain('Swordfish');
  });

  it('is no more what was for a step that something said has ended', () => {
    const cook = {
      ...guide.steps[0]!,
      when: { stage: 1, unheard: ['It is cooked'] },
      needs: { Egg: 1 },
    };
    const memory = { ...freshMemory(1), heard: ['It is cooked'] };
    expect(leftOf({ ...guide, steps: [cook] }, freshMemory(1)).steps).toEqual([cook]);
    expect(leftOf({ ...guide, steps: [cook] }, memory).steps).toEqual([]);
    const burn = { ...cook, id: 'burn', when: { stage: 1 }, forget: ['It is cooked'] };
    expect(leftOf({ ...guide, steps: [cook, burn] }, memory).steps).toEqual([cook, burn]);
  });
});

describe('a light step', () => {
  it('leaves behind what only the other steps handle', () => {
    const [, buy, , give] = guide.steps;
    expect(keepFor(guide, [0], buy)).toEqual(expect.arrayContaining(['Coins', 'Egg']));
    expect(keepFor(guide, [0], { ...buy!, needs: {}, done: undefined, light: true })).toEqual([
      'Coins',
    ]);
    expect(keepFor(guide, [0], { ...give!, light: true })).toEqual(['Coins', 'Egg']);
  });
});

describe('a foe that a click calls up', () => {
  it('is not waited for once it attacks, nor run away from', async () => {
    const doing = [
      { interact: 'Trapdoor', option: 'Open', wait: 100 },
      { kill: 'Demon', choose: ['Go.'] },
    ];
    const steps = [{ id: 'demon', when: {}, do: doing }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    let calls = 0;
    let stands = false;
    const start = snapshot({ scenery: [thing('l1', 'Trapdoor', ['Open'])] });
    const { bridge } = fakeBridge(start, (action, s) => {
      if (action.do !== 'interact') return { dialogue: null };
      if (action.option === 'Attack') {
        return { dialogue: { text: ['Mercy!'], choices: ['Go.'], canContinue: false } };
      }
      calls = s.tick;
      return { npcs: [npc('n1', 'Demon', ['Attack'], { level: 99, steps: 1, target: 'me' })] };
    });
    const player = new Player(bridge, new AbortController().signal);
    const told = { progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    const ctx = { ...told, player, fighting: false };
    await player.state();
    player.watch = (s) => void (stands ||= ctx.fighting && s.npcs.length > 0);
    expect(await perform(ctx as never, step!, freshMemory(1))).toBeNull();
    expect(stands).toBe(true);
    expect(player.now!.tick - calls).toBeLessThan(20);
  });

  it('is fought as soon as a talk has ended, though the character hits back by itself', async () => {
    const doing = [{ talk: 'Demon' }, { kill: 'Demon' }];
    const steps = [{ id: 'demon', when: {}, do: doing }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    let calls = 0;
    let attacks = 0;
    const demon = (change = {}) =>
      npc('n1', 'Demon', ['Talk-to', 'Attack'], { level: 9, steps: 1, ...change });
    const { bridge } = fakeBridge(snapshot({ npcs: [demon()] }), (action, s) => {
      if (action.do === 'continue') {
        calls = s.tick;
        const me = { ...s.me, animating: true };
        return { me, dialogue: null, npcs: [demon({ target: 'me' })] };
      }
      if (action.do !== 'interact') return {};
      if (action.option === 'Talk-to') {
        return { dialogue: { text: ['Grr!'], choices: [], canContinue: true } };
      }
      attacks = s.tick;
      const { mining } = s.stats;
      return { npcs: [], stats: { ...s.stats, mining: { ...mining!, xp: 9 } } };
    });
    const player = new Player(bridge, new AbortController().signal);
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    await player.state();
    expect(await perform(ctx as never, step!, freshMemory(1))).toBeNull();
    expect(attacks - calls).toBeLessThan(10);
  });
});

describe('a step that was broken off', () => {
  it('goes on from where something was clicked, however far the way to it was', async () => {
    const steps = [
      { id: 'climb', when: {}, do: { interact: 'Tree', option: 'Climb', at: '3160,3095,0' } },
    ];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const memory = freshMemory(1);
    let from = 0;
    const tree = thing('l1', 'Tree', ['Climb'], { x: 3160 });
    const { bridge } = fakeBridge(snapshot(), (a, s) => {
      if (a.do === 'walk') return { me: { ...s.me, x: a.x, z: a.z }, scenery: [tree] };
      from = memory.open!.from.x;
      return { messages: [{ seq: 1, text: 'You climb the tree.', from: null }] } as never;
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    expect(await perform(ctx as never, step!, memory)).toBeNull();
    expect(from).toBeGreaterThan(3150);
  });

  it('is begun afresh if what it had called up is gone', async () => {
    const doing = [
      { interact: 'Tree', option: 'Chop' },
      { kill: 'Spirit', choose: ['Go.'] },
    ];
    const steps = [{ id: 'spirit', when: {}, do: doing }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const start = snapshot({ inventory: [item('i0', 'Tree', ['Chop'])] });
    const { bridge, actions } = fakeBridge(start, (action) => {
      const says = (...choices: string[]) => ({ text: ['Boo!'], choices, canContinue: true });
      if (action.do !== 'interact') return { dialogue: null };
      return action.option === 'Chop'
        ? { npcs: [npc('n1', 'Spirit', ['Attack'], { steps: 1 })], dialogue: says() }
        : { dialogue: says('Go.', 'Stay.') };
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const open = { step: 'spirit', part: 1, acted: null, from: start.me };
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    const memory = { ...freshMemory(1), open };
    expect(await perform(ctx as never, step!, memory)).toBeNull();
    const clicked = actions.flatMap((a) => (a.do === 'interact' ? [a.option] : []));
    expect(clicked).toEqual(['Chop', 'Attack']);
  });
});

describe('buying', () => {
  it('is done at the shop that has it, for as many as are still missing', async () => {
    const shop = {
      ...{ name: 'Wines', x: 3104, z: 3095, level: 0, keepers: ['Zambo'], option: 'Trade' },
      ...{ answers: [], sells: [{ item: 'Rum', price: 30, count: 3 }], general: false, delta: 0 },
    };
    const start = snapshot({
      npcs: [npc('n1', 'Zambo', ['Trade'], { steps: 1 })],
      inventory: [item('i0', 'Coins', [], 60), item('i1', 'Rum')],
    });
    const { bridge, actions } = fakeBridge(start, (a) => {
      if (a.do === 'close') return { window: null };
      if (a.do !== 'interact') return {};
      if (a.option === 'Trade') {
        const items = [item('b0', 'Rum', ['Value', 'Buy 1'])];
        return { window: { ...{ items, text: [], buttons: [] }, design: false } } as never;
      }
      return { inventory: [item('i0', 'Coins', [], 30), item('i1', 'Rum'), item('i2', 'Rum')] };
    });
    const other = { ...shop, name: 'Eggs', sells: [{ item: 'Egg', price: 1, count: 3 }] };
    const known = { value: () => 30, called: () => null, route: () => null };
    const world = { shops: () => [other, shop], ...known } as unknown as World;
    const player = new Player(bridge, new AbortController().signal, undefined, () => world);
    await player.state();
    const steps = [{ id: 'rum', when: {}, do: { buy: 'Rum' }, done: { has: { Rum: 2 } } }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const ctx = { player, progress: () => {}, heard: [] } as unknown as Ctx;
    expect(await perform(ctx, step!, freshMemory(1))).toBeNull();
    expect(actions.flatMap((a) => (a.do === 'interact' ? [a.option] : []))).toEqual([
      'Trade',
      'Buy 1',
    ]);
  });
});

describe('a shop that is on no map', () => {
  it('is bought from while its window is open', async () => {
    const items = [item('b0', 'Plank', ['Value', 'Buy 1'])];
    const window = { ...{ items, text: ['Builders'], buttons: [] }, design: false } as never;
    const start = snapshot({ inventory: [item('i0', 'Coins', [], 60)], window });
    const { bridge, actions } = fakeBridge(start, (a) =>
      a.do === 'close' ? { window: null } : { inventory: [item('i1', 'Plank')] },
    );
    const known = { value: () => 5, called: () => null };
    const world = { shops: () => [], ...known } as unknown as World;
    const player = new Player(bridge, new AbortController().signal, undefined, () => world);
    await player.state();
    const steps = [{ id: 'plank', when: {}, do: { buy: 'Plank' }, done: { has: { Plank: 1 } } }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const ctx = { player, progress: () => {}, heard: [] } as unknown as Ctx;
    expect(await perform(ctx, step!, freshMemory(1))).toBeNull();
    expect(actions[0]).toMatchObject({ target: 'b0', option: 'Buy 1' });
  });
});

describe('a shop that was closed when the step was broken off', () => {
  it('is opened again first', async () => {
    const items = [item('b0', 'Plank', ['Value', 'Buy 1'])];
    const window = { ...{ items, text: ['Builders'], buttons: [] }, design: false } as never;
    const start = snapshot({
      npcs: [npc('n1', 'Ceril', ['Trade'], { steps: 1 })],
      inventory: [item('i0', 'Coins', [], 60)],
    });
    const { bridge, actions } = fakeBridge(start, (a) => {
      if (a.do === 'close') return { window: null };
      if (a.do === 'interact' && a.option === 'Trade') return { window };
      return { inventory: [item('i1', 'Plank')] };
    });
    const far = {
      name: 'Far',
      x: 9,
      z: 9,
      level: 0,
      keepers: ['Bob'],
      option: 'Trade',
      answers: [],
    };
    const sells = [{ item: 'Plank', price: 1, count: 3 }];
    const shops = () => [{ ...far, sells, general: false, delta: 0 }];
    const world = { shops, value: () => 5, called: () => null };
    const signal = new AbortController().signal;
    const player = new Player(bridge, signal, undefined, () => world as unknown as World);
    await player.state();
    const doing = [{ interact: 'Ceril', option: 'Trade' }, { buy: 'Plank' }];
    const steps = [{ id: 'plank', when: {}, do: doing, done: { has: { Plank: 1 } } }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const open = { step: 'plank', part: 1, acted: null, from: start.me };
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    const memory = { ...freshMemory(1), open };
    expect(await perform(ctx as never, step!, memory)).toBeNull();
    const clicked = actions.flatMap((a) => (a.do === 'interact' ? [a.option] : []));
    expect(clicked).toEqual(['Trade', 'Buy 1']);
  });
});

describe('the way', () => {
  it('takes things that can be fetched, also if one of several would do', () => {
    expect(fareOf('1 Knife (or another that does it) and 2 Coins')).toEqual([
      { item: 'Knife', amount: 1 },
      { item: 'Coins', amount: 2 },
    ]);
    expect(fareOf('1 Knife and agility level 25')).toBeNull();
  });

  it('leads through doors that open once a quest has begun', () => {
    const quests = { started: ['Nature Spirit', 'Shield'], done: ['Cake'], at: { Shield: 3 } };
    const who = traveller({ ...snapshot(), quests } as never);
    expect(who.stages).toEqual({ 'Nature Spirit': 1, Shield: 3 });
  });

  it('leads to another bank if the door to the nearest one does not open', () => {
    const at = (name: string) => ({ name, x: 1, z: 1, level: 0 });
    const nearestBank = (...[, , , shut]: Parameters<World['nearestBank']>) =>
      at(shut?.size ? 'Varrock' : 'Canifis');
    const world = { nearestBank } as unknown as World;
    const bank = (...shut: string[]) =>
      bankNear(world, snapshot(), undefined, undefined, new Set(shut)).name;
    expect([bank(), bank('1,2,0')]).toEqual(['Canifis', 'Varrock']);
  });
});

describe('somebody who is meant to be on another floor', () => {
  it('is not mixed up with one of the same name on this one', async () => {
    const steps = [{ id: 'tell', when: {}, do: { talk: 'Ceril', at: '3105,3095,1' } }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const here = snapshot({ npcs: [npc('n1', 'Ceril', ['Talk-to'], { steps: 1 })] });
    const { bridge, actions } = fakeBridge(here, () => ({}));
    const world = { route: () => null, missing: () => null } as unknown as World;
    const player = new Player(bridge, new AbortController().signal, undefined, () => world);
    await player.state();
    const ctx = { player, progress: () => {} } as unknown as Ctx;
    expect(await perform(ctx, step!, freshMemory(1))).not.toBeNull();
    expect(actions.some((a) => a.do === 'interact')).toBe(false);
  });
});

describe('something that was picked up when a step was broken off', () => {
  it('is not waited for again', async () => {
    const doing = [{ interact: 'Tree', option: 'Chop' }, { take: 'Bones' }, { wear: 'Hat' }];
    const steps = [{ id: 'bones', when: {}, do: doing }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const start = snapshot({ inventory: [item('i0', 'Bones'), item('i1', 'Hat', ['Wear'])] });
    const { bridge, actions } = fakeBridge(start, () => ({ inventory: [item('i0', 'Bones')] }));
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const open = { step: 'bones', part: 1, acted: 0, from: start.me };
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    await perform(ctx as never, step!, { ...freshMemory(1), open });
    expect(actions.flatMap((a) => (a.do === 'interact' ? [a.option] : []))).not.toContain('Chop');
    expect(actions.length).toBeGreaterThan(0);
  });
});

describe('something to pick up', () => {
  it('gets the place of a meal if the bag is full', async () => {
    const steps = [{ id: 'bell', when: {}, do: { take: 'Bell' } }];
    const [step] = guideSchema.parse({ ...guide, steps }).steps;
    const inventory = Array.from({ length: 28 }, (_, i) => item(`i${i}`, 'Trout', ['Eat']));
    const bell = { id: 'g0', name: 'Bell', count: 1, x: 3200, z: 3200, steps: 0 };
    const start = snapshot({ inventory, ground: [{ ...bell, options: ['Take'] }] as never });
    const { bridge, actions } = fakeBridge(start, (action, s) => {
      if (action.do !== 'interact') return {};
      if (action.option === 'Drop') return { inventory: s.inventory.slice(1) };
      const isRoom = s.inventory.length < 28;
      return isRoom ? { inventory: [...s.inventory, item('i99', 'Bell')], ground: [] } : {};
    });
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    const ctx = { player, progress: () => {}, met: new Map(), fled: new Map(), heard: [] };
    expect(await perform(ctx as never, step!, freshMemory(1))).toBeNull();
    expect(actions.map((a) => 'option' in a && a.option)).toEqual(['Drop', 'Take']);
  });
});

describe('a talk that was broken off', () => {
  it('goes on where it was, with the answers of its step', async () => {
    const page = (text: string, ...choices: string[]) => ({
      dialogue: { text: [text], choices, canContinue: choices.length === 0 },
    });
    const start = snapshot(page('That was perfect.'));
    const { bridge, actions } = fakeBridge(start, (action, s) => {
      if (action.do === 'choose') return { dialogue: null };
      return s.dialogue ? page('Another one?', 'No.', 'Yes.') : {};
    });
    const player = new Player(bridge, new AbortController().signal);
    const { x, z, level } = start.me;
    const open = { step: 'start', part: 0, acted: 1, from: { x, z, level } };
    const memory = { ...freshMemory(0), open };
    await finishTalk({ player } as unknown as Ctx, guide, memory);
    expect(actions.map((a) => a.do)).toEqual(['continue', 'choose']);
    expect(memory.open.part).toBe(1);
  });
});

describe('what a quest needs', () => {
  it('is not mixed up with another item that the game calls the same', () => {
    expect([callItem(275, 'Key'), callItem(759, 'Key')]).toEqual([
      'Key (manor closet)',
      'Key (weapon store)',
    ]);
    expect([callItem(594, 'Torch'), callItem(596, 'Torch')]).toEqual([
      ...['Torch (lit)', 'Torch (unlit)'],
    ]);
    expect([callItem(2677, 'Clue scroll'), callItem(2678, 'Clue scroll')]).toEqual([
      ...['Clue scroll (2677)', 'Clue scroll (2678)'],
    ]);
    expect([2749, 3642, 3666].map((id) => callItem(id, 'Sliding piece'))).toEqual([
      ...['Sliding piece (1)', 'Sliding piece (24)', 'Sliding piece (24)'],
    ]);
    // In another version of the game the number may stand for something else.
    expect([callItem(275, 'Pot'), callItem(1, 'Pot')]).toEqual(['Pot', 'Pot']);
  });

  it('may have more doses than asked for, but no other number', () => {
    expect(['Serum 207 (3)', 'Serum 207 (1)'].map(hasDoses('Serum 207 (2)'))).toEqual([
      true,
      false,
    ]);
    expect(hasDoses('Clue scroll (2677)')('Clue scroll (2678)')).toBe(false);
  });

  it('is not eaten', () => {
    const { bridge } = fakeBridge(having('Cabbage'), () => ({}));
    const player = new Player(bridge, new AbortController().signal);
    const cabbage = item('i0', 'Cabbage', ['Eat']);
    expect(player.isMeal(cabbage)).toBe(true);
    player.kept = new Set(['Cabbage']);
    expect(player.isMeal(cabbage)).toBe(false);
  });

  it('does not make way for anything, as other food does', async () => {
    const food = ['Cabbage', 'Trout'].map((name, i) => item(`i${i}`, name, ['Eat', 'Drop']));
    const { bridge, actions } = fakeBridge(snapshot({ inventory: food }), (a, s) =>
      a.do === 'interact' ? { inventory: s.inventory.filter((i) => i.id !== a.target) } : {},
    );
    const player = new Player(bridge, new AbortController().signal);
    await player.state();
    player.kept = new Set(['Cabbage']);
    expect([await makeRoom(player), await makeRoom(player)]).toEqual([true, false]);
    expect(actions).toMatchObject([{ do: 'interact', target: 'i1' }]);
    expect(player.now!.inventory.map((i) => i.name)).toEqual(['Cabbage']);
  });
});

describe('quests', () => {
  const quest = (key: string, name: string) =>
    ({ key, name, stages: [], complete: 9 }) as unknown as QuestFacts;
  const world = {
    quests: [quest('priest', 'The Restless Ghost'), quest('hero', "Hero's Quest")],
  } as unknown as World;

  it.each(['the restless ghost', 'Restless Ghost', 'priest', 'The Restless Ghost quest'])(
    'finds "%s"',
    (text) => expect(findQuest(world, text)?.key).toBe('priest'),
  );

  it('tells the stage from the journal, or the stages that say the same', () => {
    const facts = {
      ...quest('x', 'X'),
      stages: [
        { at: 1, texts: ['I should talk to the old man by the river about his lost boat.'] },
        { at: 2, texts: ['I found the boat. I should bring it back to the old man.'] },
        { at: 3, texts: ['I found the boat. I should bring it back to the old man.'] },
      ],
    };
    const say = (text: string) => stagesFor(facts, text);
    expect(say('I should talk to the old man by the river about his lost boat.')).toEqual([1]);
    expect(say('I found the boat. I should bring it back to the old man.')).toEqual([2, 3]);
    expect(say('Something else entirely is written on this page of the book.')).toEqual([]);
    const more =
      'The miller has my word, his wife has my hat, and nobody has seen the cat for days.';
    expect(say(`I should talk to the old man by the river about his lost boat. ${more}`)).toEqual([
      1,
    ]);
    // Some pages say far more than what the stage alone puts there.
    const others = [...Array(60).keys()].map((n) => `Then came day ${n}, of which there is more.`);
    const found = 'I found the boat. I should bring it back to the old man.';
    expect(say([...others.slice(30), found, ...others.slice(0, 30)].join(' '))).toEqual([2, 3]);
  });
});

describe('recipes', () => {
  it('knows "Cooked meat" by its whole name, and "cooked shrimps" without the first word', () => {
    const cooked = (product: string, raw: string) => ({
      ...{ product, skill: 'cooking', level: 1, xp: 1, makes: 1, tools: [], leaves: [] },
      ...{ materials: [{ item: raw, count: 1 }], stations: ['range'], chance: null },
      how: { use: [[raw, null]] },
    });
    const recipes = [
      cooked('Shrimps', 'Raw shrimps'),
      cooked('Cooked meat', 'Raw beef'),
      cooked('Burnt meat', 'Cooked meat'),
    ];
    const world = { recipes } as unknown as World;
    const product = (text: string) => findRecipe(world, snapshot(), null, text)?.product;
    expect(product('Cooked meat')).toBe('Cooked meat');
    expect(product('burnt meat')).toBe('Burnt meat');
    expect(product('cooked shrimps')).toBe('Shrimps');
  });
});
