import { describe, expect, it } from 'vitest';
import {
  guideSchema,
  type Lair,
  type Recipe,
  type Action,
  type ItemSlot,
  type Scenery,
  type Snapshot,
  type Spot,
  type Traveller,
  type Workplace,
  type World,
} from '@harness/protocol';
import { findPlace, findResource, oreIn, places, roadTo } from '../src/facts.ts';
import { learnHits, Player, runSkill } from '../src/index.ts';
import { describe as describeState } from '../src/operator/describe.ts';
import { parseGoal } from '../src/operator/goal.ts';
import { describeFights, describeWork, quietWork } from '../src/workplaces.ts';
import { questsFirst, timesFrom, workUp } from '../src/recipes.ts';
import { describeGear } from '../src/skills/gear.ts';
import { tally, xpForLevel } from '../src/skills/until.ts';
import { fakeBridge, item, npc, snapshot, thing, unshelved } from './fake-bridge.ts';
import { somethingToMake } from './resources.ts';
import { wearables } from './wearables.ts';

type Game = ReturnType<typeof fakeBridge>;
const COPPER = 2090;
const never = { count: null, level: null, minutes: null };

const player = (t: Game) => new Player(t.bridge, new AbortController().signal);
const at = (s: Snapshot, x: number, z: number) => ({ me: { ...s.me, x, z } });
const gained = (s: Snapshot, skill: string, xp: number, level = 1) => ({
  stats: { ...s.stats, [skill]: { level, now: level, xp: (s.stats[skill]?.xp ?? 0) + xp } },
});
const actions = (t: Game, kind: Action['do']) => t.actions.filter((a) => a.do === kind);

describe('facts', () => {
  const here = { x: 3222, z: 3218 };

  it('finds places by name, loosely, and by coordinates', () => {
    expect(findPlace('lumbridge', here)).toMatchObject({ name: 'Lumbridge' });
    expect(findPlace('the Varrock east mine', here)).toMatchObject({ name: 'Varrock east mine' });
    expect(findPlace('nearest bank', here)).toMatchObject({ name: 'Draynor bank' });
    expect(findPlace('3200,3201,1', here)).toMatchObject({ x: 3200, z: 3201, level: 1 });
    expect(findPlace('Atlantis', here)).toBeNull();
  });

  it('finds resources by the names a model uses', () => {
    for (const name of ['copper_ore', 'Copper', 'copper ore']) {
      expect(findResource(name)).toMatchObject({ item: 'Copper ore' });
    }
    expect(findResource('trees')).toMatchObject({ item: 'Logs' });
    expect(findResource('normal logs')).toMatchObject({ item: 'Logs' });
    expect(findResource('oak_logs')).toMatchObject({ item: 'Oak logs' });
    expect(findResource('raw_shrimps')).toMatchObject({ item: 'Raw shrimps' });
    expect(findResource('gold bar')).toBeNull();
    expect(oreIn(COPPER)).toMatchObject({ item: 'Copper ore' });
  });

  it('follows the roads over long distances only', () => {
    expect(roadTo(here, { x: 3230, z: 3230 })).toEqual([]);
    const mine = places.find((p) => p.name === 'Varrock east mine')!;
    const way = roadTo(here, mine);
    expect(way.length).toBeGreaterThan(2);
    for (const [i, stop] of way.slice(1).entries()) {
      expect(Math.abs(stop.z - way[i]!.z) + Math.abs(stop.x - way[i]!.x)).toBeLessThan(110);
    }
  });
});

describe('until', () => {
  it('knows the experience for a level', () => {
    expect([xpForLevel(2), xpForLevel(15), xpForLevel(99)]).toEqual([83, 2411, 13_034_431]);
  });

  it('ends at whichever comes first', () => {
    const s = snapshot();
    const start = { s, at: 0 };
    const until = { count: 10, level: null, minutes: 5 };
    expect(tally(until, 'mining', start, { s, at: 60_000, count: 5 })).toMatchObject({
      share: 0.5,
      over: null,
    });
    expect(tally(until, 'mining', start, { s, at: 60_000, count: 10 }).over).toBe('Got 10.');
    expect(tally(until, 'mining', start, { s, at: 300_000, count: 1 }).over).toMatch(/5 minutes/);
    expect(tally(never, 'mining', start, { s, at: 16 * 60_000, count: 1 }).over).toMatch(/15 min/);
  });
});

describe('travel', () => {
  it('opens a door when the way is closed', async () => {
    let open = false;
    const door = thing('l1', 'Door', ['Open'], { x: 3205, z: 3218, steps: 1 });
    const t = fakeBridge(snapshot({ ...at(snapshot(), 3200, 3218), scenery: [door] }), (a, s) => {
      if (a.do === 'interact') {
        open = true;
        return { scenery: [], messages: [{ seq: 1, text: 'Creak.' }] };
      }
      if (a.do === 'walk' && open) return at(s, 3233, 3221);
      return { ok: false, reason: 'no_path', detail: 'No open way.' };
    });
    const report = await runSkill(player(t), 'travel', { place: 'Lumbridge' });
    expect(report).toMatchObject({ status: 'done', reason: 'Arrived at Lumbridge.' });
  });

  it('says where it got stuck, and refuses other floors', async () => {
    const closed = { ok: false, reason: 'no_path', detail: 'No open way.' } as const;
    const t = fakeBridge(snapshot(at(snapshot(), 3200, 3218)), () => closed);
    expect(await runSkill(player(t), 'travel', { place: 'Lumbridge' })).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('No way found from 3200,3218') as unknown,
    });
    expect(await runSkill(player(t), 'travel', { place: '3200,3218,1' })).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('another floor') as unknown,
    });
  });
});

describe('gather', () => {
  const pick = item('i0', 'Bronze pickaxe', ['Wield', 'Drop']);
  /** Rocks that give an ore on the second tick and are then empty. */
  function mine(start: Partial<Snapshot> = {}) {
    let rock = 1;
    let busy = 0;
    const rocks = () => [
      thing(`l${rock}`, 'Rocks', ['Mine'], { kind: COPPER, x: 3285, z: 3363, steps: 1 }),
      thing('l99', 'Rocks', ['Mine'], { kind: 450, x: 3284, z: 3363, steps: 0 }),
    ];
    const t: Game = fakeBridge(
      snapshot({ ...at(snapshot(), 3285, 3362), inventory: [pick], scenery: rocks(), ...start }),
      (a, s) => {
        if (a.do !== 'interact') return {};
        if (a.option === 'Drop') return { inventory: s.inventory.filter((i) => i.id !== a.target) };
        busy = 2;
        return {};
      },
      (s) => {
        if (busy === 0 || --busy > 0) return { me: { ...s.me, animating: busy > 0 } };
        rock++;
        const id = `i${100 + rock}`;
        return {
          me: { ...s.me, animating: false },
          scenery: rocks(),
          inventory: [...s.inventory, item(id, 'Copper ore', ['Drop'])],
          ...gained(s, 'mining', 17.5),
        };
      },
    );
    return t;
  }
  const copper = { resource: 'copper_ore', area: null, when_full: 'drop' };

  it('mines only rocks that hold the ore, until it has enough', async () => {
    const t = mine();
    const shares: (number | null)[] = [];
    const report = await runSkill(
      player(t),
      'gather',
      { ...copper, until: { ...never, count: 4 } },
      { progress: (share) => shares.push(share) },
    );
    expect(report).toMatchObject({ status: 'done', items: { 'Copper ore': 4 } });
    expect(report.xp['mining']).toBe(70);
    expect(t.actions.map((a) => 'target' in a && a.target)).toEqual(['l1', 'l2', 'l3', 'l4']);
    expect(shares).toContain(0.75);
  });

  it('drops only what it gathered when the bag is full', async () => {
    const other = Array.from({ length: 25 }, (_, i) => item(`i${i + 1}`, 'Bucket', ['Drop']));
    const t = mine({ inventory: [pick, ...other] });
    const until = { ...never, count: 5 };
    const report = await runSkill(player(t), 'gather', { ...copper, until });
    expect(report.status).toBe('done');
    expect(t.game.now.inventory.filter((i) => i.name === 'Bucket')).toHaveLength(25);
    expect(t.actions.filter((a) => a.do === 'interact' && a.option === 'Drop')).toHaveLength(4);
  });

  /** Puts a bank booth in view, with a bank behind it that works. */
  function withBank(t: ReturnType<typeof fakeBridge>, holds: string[] = [], how = '') {
    const teller = npc('n50', 'Banker', ['Talk-to', 'Bank'], { steps: 2 });
    const booth =
      how === ', in a chest'
        ? thing('l50', 'Bank chest', ['Use'], { steps: 2 })
        : thing('l50', 'Bank booth', ['Use', 'Use-quickly'], { steps: 2 });
    let inside = holds;
    const show = (s: Snapshot): Snapshot => {
      const named = (id: string, name: string, option: string) => item(id, name, [option]);
      const part = { design: false, buttons: [], component: 1 };
      const items = inside.map((name, n) => named(`c${n}`, name, 'Withdraw All'));
      const bagged = s.inventory.map((i) => named(`s${i.id}`, i.name, 'Deposit All'));
      const window = { ...part, text: ['The Bank of RuneScape'], items };
      return { ...s, window, side: { ...part, text: [], items: bagged } };
    };
    const { act, snapshot: seen } = t.bridge;
    t.bridge.act = async (a) => {
      const s = t.game.now;
      const find = (all: ItemSlot[] = []) => all.find((i) => 'target' in a && i.id === a.target);
      const [bagged, banked] = [find(s.side?.items), find(s.window?.items)];
      if (a.do === 'close') t.game.now = { ...s, window: null, side: null };
      else if (a.do === 'interact' && /^(Use|Bank)/.test(a.option)) t.game.now = show(s);
      else if (bagged) {
        inside = [...inside, bagged.name];
        const inventory = s.inventory.filter((i) => i.name !== bagged.name);
        t.game.now = show({ ...s, inventory });
      } else if (banked) {
        inside = inside.filter((name) => name !== banked.name);
        t.game.now = show({ ...s, inventory: [...s.inventory, item('i9', banked.name)] });
      } else return act(a);
      return { ok: true };
    };
    t.bridge.snapshot = async () => {
      const s = (await seen())!;
      return how === ', by a teller'
        ? { ...s, npcs: [...s.npcs, teller] }
        : { ...s, scenery: [...s.scenery, booth] };
    };
    return () => inside;
  }

  it.each(['', ', in a chest', ', by a teller'])(
    'banks all but its tool and food, the last load too%s',
    async (how) => {
      const bread = item('i7', 'Bread', ['Eat', 'Drop']);
      const t = mine({ inventory: [pick, item('i6', 'Bronze axe'), bread] });
      const inside = withBank(t, [], how);
      const until = { ...never, count: 14 };
      const args = { ...copper, area: 'Varrock east mine', when_full: 'bank', until };
      const p = player(t);
      const report = await runSkill(p, 'gather', args);
      expect(report).toMatchObject({ status: 'done' });
      expect(report.reason).toMatch(/^Got 14.*Deposited 2 kinds/);
      expect(t.game.now.inventory.map((i) => i.name)).toEqual(['Bronze pickaxe', 'Bread']);
      expect(inside()).toEqual(['Bronze axe', 'Copper ore']);
      expect(Object.keys(p.bank!)).toEqual(['Bronze axe', 'Copper ore']);
    },
  );

  it('does not walk to the bank for a few items', async () => {
    const t = mine({ me: { ...snapshot().me, x: 3285, z: 3365 } });
    const until = { ...never, count: 3 };
    const report = await runSkill(player(t), 'gather', { ...copper, when_full: 'bank', until });
    expect(report).toMatchObject({ status: 'done', items: { 'Copper ore': 3 } });
    expect(report.reason).toContain('The last 3 are in the bag.');
  });

  it('opens the bank again if a swarm drives it away', async () => {
    const t = mine({ inventory: [item('i6', 'Bronze axe'), item('i7', 'Bucket')] });
    const inside = withBank(t, ['Bronze pickaxe']);
    const { act } = t.bridge;
    t.bridge.act = async (a) => {
      const s = t.game.now;
      const come = { target: 'me' as const, x: s.me.x + 1, z: s.me.z };
      const swarm = npc('n1', 'Swarm', ['Attack'], come);
      if (a.do === 'walk') {
        t.game.now = { ...s, npcs: [], window: null, side: null, ...at(s, a.x, a.z) };
        return { ok: true };
      }
      const result = await act(a);
      if (a.do === 'interact' && a.option === 'Deposit All' && inside().length === 2) {
        t.game.now = { ...t.game.now, npcs: [swarm] };
      }
      return result;
    };
    const p = player(t);
    const report = await runSkill(p, 'bank', {
      deposit: 'all',
      withdraw: [{ item: 'Bronze pickaxe', amount: null }],
    });
    expect(report).toMatchObject({ status: 'done' });
    expect(t.game.now.inventory.map((i) => i.name)).toEqual(['Bronze pickaxe']);
    expect(Object.keys(p.bank!)).toEqual(['Bronze axe', 'Bucket']);
  });

  it('takes the best tool that it can use out of the bank', async () => {
    const t = mine({ inventory: [] });
    withBank(t, ['Bronze axe', 'Bronze pickaxe', 'Iron pickaxe', 'Rune pickaxe']);
    const until = { ...never, count: 1 };
    const report = await runSkill(player(t), 'gather', { ...copper, until });
    expect(report).toMatchObject({ status: 'done' });
    expect(t.game.now.inventory[0]).toMatchObject({ name: 'Iron pickaxe' });
  });

  it('stops at a full bag if told to, or if it cannot make room', async () => {
    const full = Array.from({ length: 27 }, (_, i) => item(`i${i + 1}`, 'Bucket', ['Drop']));
    const inventory = [pick, ...full];
    const until = { ...never, count: 5 };
    expect(
      await runSkill(player(mine({ inventory })), 'gather', {
        ...copper,
        when_full: 'stop',
        until,
      }),
    ).toMatchObject({ status: 'done', reason: expect.stringContaining('bag is full') as unknown });
    expect(
      await runSkill(player(mine({ inventory })), 'gather', { ...copper, until }),
    ).toMatchObject({ status: 'blocked' });
  });

  it('leaves a tree alone that is really a creature', async () => {
    const ent = npc('n1', 'Tree', ['Chop down'], { steps: 1 });
    const tree = thing('l1', 'Tree', ['Chop down'], { steps: 9 });
    const t = fakeBridge(
      snapshot({ npcs: [ent], scenery: [tree], inventory: [item('i0', 'Bronze axe')] }),
      (_, s) => ({ inventory: [...s.inventory, item('i1', 'Logs')] }),
    );
    const until = { ...never, count: 1 };
    await runSkill(player(t), 'gather', { ...copper, resource: 'logs', until });
    expect(t.actions).toEqual([{ do: 'interact', target: 'l1', option: 'Chop down' }]);
  });

  it('refuses at once what cannot work', async () => {
    const run = (resource: string, start?: Partial<Snapshot>) =>
      runSkill(player(mine(start)), 'gather', { ...copper, resource, until: never });
    expect(await run('iron_ore')).toMatchObject({ status: 'blocked' });
    expect(await run('unobtainium')).toMatchObject({ status: 'blocked' });
    // The bank is known to hold none, so there is no use in going there.
    const p = player(mine({ inventory: [] }));
    p.bank = { Coins: 25 };
    expect(await runSkill(p, 'gather', { ...copper, until: never })).toMatchObject({
      reason: expect.stringContaining('cannot be had without pickaxe') as unknown,
    });
  });

  const place = (item: string, x: number, z: number, more: Partial<Workplace> = {}) => ({
    ...{ item, x, z, level: 0, count: 5, bank: { name: 'Some bank', steps: 30 } },
    ...{ way: 50, attackers: [], ...more },
  });
  /** Knows some places to work, and how many of anything there are around a place. */
  const map = (here: number, sites: Workplace[] = [], asked: Spot[] = []) => {
    const nearest = { name: 'Elsewhere', x: 3300, z: 3301, level: 0 };
    const nobody = {
      nearestBank: () => null,
      near: () => null,
      missing: () => null,
      reaches: () => true,
      ...{ recipes: [], foods: {}, hits: {}, lairs: () => [], shops: () => [] },
    };
    const world = {
      ...unshelved,
      ...nobody,
      ...{ find: () => null, places: () => [], hunters: {}, shops: () => [] },
      workplaces: () => sites,
      value: () => null,
      route: (_: Spot, to: Spot) => (asked.push(to), null),
      around: () => ({ here, nearest: here > 0 ? null : nearest }),
      sources: () => [],
    } as unknown as World;
    return (t: Game) => new Player(t.bridge, new AbortController().signal, undefined, () => world);
  };

  it('looks at the other end of the place before it says that there is none', async () => {
    const [x, z] = [3310, 3362];
    const rock = thing('l1', 'Rocks', ['Mine'], { kind: COPPER, x, z: z + 1, steps: 1 });
    const pick = item('i0', 'Bronze pickaxe');
    const run = async (isThere: boolean) => {
      const start = { ...at(snapshot(), 3285, 3362), inventory: [pick] };
      const t = fakeBridge(snapshot(start), (a, s) => {
        if (a.do !== 'walk') return { inventory: [...s.inventory, item('i1', 'Copper ore')] };
        const isNear = isThere && Math.abs(a.x - x) <= 6;
        return { ...at(s, a.x, a.z), scenery: isNear ? [rock] : [] };
      });
      const world = {
        ...unshelved,
        ...{ nearestBank: () => null, near: () => null, missing: () => null, reaches: () => true },
        ...{ find: () => null, places: () => [], hunters: {}, workplaces: () => [] },
        around: () => ({ here: 1, nearest: null }),
        sources: () => [{ x, z: z + 1, level: 0 }],
        route: (from: Spot, to: Spot) => {
          const step = Math.sign(to.x - from.x);
          const way = Array.from({ length: Math.abs(to.x - from.x) }, (_, i) => i + 1);
          const steps = way.map((n) => ({ x: from.x + n * step, z, level: 0 }));
          return { steps, cost: steps.length, short: 0 };
        },
      } as unknown as World;
      const p = new Player(t.bridge, new AbortController().signal, undefined, () => world);
      const until = { ...never, count: 1 };
      const args = { resource: 'copper_ore', area: '3285,3362', when_full: 'drop', until };
      return { end: await runSkill(p, 'gather', args), t };
    };
    expect((await run(true)).end).toMatchObject({ status: 'done', items: { 'Copper ore': 1 } });
    const { end, t } = await run(false);
    expect(end.reason).toMatch(/^There is no Copper ore to be had near 3285,3362/);
    // Once is enough, and it is back where it was sent.
    expect(Math.abs(t.game.now.me.x - 3285)).toBeLessThanOrEqual(6);
    expect(t.game.now.tick).toBeLessThan(200);
  });

  it('says once what speaks against a place, whatever the place and the resource', async () => {
    const levels = Object.fromEntries(
      ['mining', 'woodcutting', 'fishing'].map((n) => [n, { level: 60, now: 60, xp: 273742 }]),
    );
    const start = { stats: { ...snapshot().stats, ...levels } };
    const until = { ...never, minutes: 0.001 };
    const told = async (here: number, sites: Workplace[], resource: string, area: string) => {
      const p = map(here, sites)(mine(start));
      const args = { resource, area, when_full: 'bank', until };
      const { reason } = await runSkill(p, 'gather', args);
      // It is only said once, also if the place has another name the next time.
      for (const again of [area, ...sites.slice(0, 1).map((w) => `${w.x},${w.z}`)]) {
        const next = await runSkill(p, 'gather', { ...args, area: again });
        if (again === area || here > 0) expect(next.reason).not.toContain('NOT STARTED YET');
      }
      return reason;
    };
    const good = place('Oak logs', 3161, 3416);
    // There is none.
    expect(await told(0, [good], 'Oak logs', '3200,3200')).toMatch(
      /No Oak logs can be had within 30 tiles of 3200,3200. Other places .*: 3161,3416 \(/,
    );
    // It is far from a bank, or under attack, and somewhere else is much better.
    const far = place('Oak logs', 3205, 3200, { bank: { name: 'Some bank', steps: 200 } });
    expect(await told(5, [far, good], 'Oak logs', '3200,3200')).toMatch(/200 steps from Some bank/);
    const bad = place('Oak logs', 3205, 3200, {
      attackers: [{ name: 'Troll', level: 90, often: 0.2 }],
    });
    expect(await told(5, [bad, good], 'Oak logs', '3200,3200')).toMatch(/BY Troll lvl90/);
    // A mine is an odd place for trees, even if it has some.
    const trees = place('Oak logs', 3290, 3360, { way: 60 });
    const rocks = [place('Copper ore', 3285, 3362), place('Tin ore', 3284, 3362)];
    expect(await told(5, [trees, ...rocks, good], 'Oak logs', 'Varrock east mine')).toMatch(
      /Varrock east mine is a place for mining: Copper ore, Tin ore\./,
    );
    // Nothing is wrong with these.
    const near = place('Oak logs', 3205, 3200, { way: 60 });
    expect(await told(5, [near, good], 'Oak logs', '3200,3200')).not.toContain('NOT STARTED');
    expect(await told(5, [far], 'Oak logs', '3200,3200')).not.toContain('NOT STARTED');
    expect(await told(5, rocks, 'Tin ore', 'Varrock east mine')).not.toContain('NOT STARTED');
  });

  it('says once that somebody attacks where a weak character is to work', async () => {
    const mugger = { attackers: [{ name: 'Mugger', level: 6, often: 0.2 }] };
    const rat = { way: 400, attackers: [{ name: 'Giant rat', level: 6, often: 0.01 }] };
    const sites = [
      place('Copper ore', 3285, 3362, mugger),
      place('Logs', 3400, 3300),
      place('Tin ore', 3410, 3300),
      place('Copper ore', 3420, 3300, rat),
    ];
    const until = { ...never, minutes: 0.001 };
    for (const area of [null, '3285,3362']) {
      const args = { ...copper, area, until };
      const hitpoints = { level: 10, now: 3, xp: 1154 };
      const weak = map(5, sites)(mine({ stats: { ...snapshot().stats, hitpoints } }));
      const { reason } = await runSkill(weak, 'gather', args);
      expect(reason).toMatch(
        /^NOT STARTED YET: Mugger, level 6, will attack .* 3 of 10 hitpoints left, nothing to eat.*go on with mining .*: Copper ore .* 3420,.*Giant rat lvl6 comes by seldom\).*Tin ore .*Other work in safety: Logs/,
      );
      expect((await runSkill(weak, 'gather', args)).reason).not.toContain('NOT STARTED YET');
      const healthy = map(5, sites)(mine());
      expect((await runSkill(healthy, 'gather', args)).reason).not.toContain('NOT STARTED YET');
    }
  });

  it('says what else of the goal can go on while the character is too weak to fight', () => {
    const sites = [place('Copper ore', 3420, 3300), place('Logs', 3285, 3300)];
    const { world } = map(5, sites)(mine());
    const goal = { text: 'x', parsed: parseGoal('5 attack and 9 mining') };
    const state = (now: number) => {
      const hitpoints = { level: 10, now, xp: 1154 };
      const s = snapshot({ stats: { ...snapshot().stats, hitpoints } });
      return describeState(s, goal, [], world);
    };
    expect(state(3)).toMatch(
      /WHILE HEALING .* in about 7 minutes.*needs no fight: mining: Copper ore .* 3420,3300/,
    );
    expect(/WHILE HEALING.*/.exec(state(3))![0]).not.toContain('Logs');
    expect(state(10)).not.toContain('WHILE HEALING');
  });

  it('does not call a place safe that the character was just driven from', () => {
    const rat = { attackers: [{ name: 'Giant rat', level: 6, often: 0.01 }] };
    const sites = [
      place('Copper ore', 3285, 3362, rat),
      place('Tin ore', 3290, 3365, rat),
      place('Copper ore', 3420, 3300, { way: 400 }),
    ];
    const { world } = map(5, sites)(mine());
    const say = (from: Spot[]) => quietWork(world!, snapshot(), findResource('Copper ore')!, from);
    expect(say([])).toMatch(/Copper ore .* 3285,3362 .*Tin ore/);
    const after = say([{ x: 3284, z: 3364, level: 0 }]);
    expect(after).toContain('Copper ore (17.5 xp) at 3420,3300');
    expect(after).not.toMatch(/3285,3362|3290,3365/);
  });

  it('goes to the best place by itself if none is named', async () => {
    const t = mine({ ...at(snapshot(), 3285, 3300), scenery: [] });
    const sites = [
      place('Tin ore', 3285, 3301),
      place('Copper ore', 3400, 3300, { way: 120 }),
      place('Copper ore', 3285, 3362, { way: 65 }),
    ];
    const until = { ...never, minutes: 0.002 };
    const asked: Spot[] = [];
    await runSkill(map(5, sites, asked)(t), 'gather', { ...copper, until });
    expect(asked[0]).toMatchObject({ x: 3285, z: 3362 });
  });

  it('does not mind that a net brings up other fish too', async () => {
    const stats = { ...snapshot().stats, fishing: { level: 15, now: 15, xp: 2411 } };
    const net = item('i0', 'Small fishing net');
    const spot = npc('n1', 'Fishing spot', ['Net'], { steps: 1 });
    let casts = 0;
    const t = fakeBridge(snapshot({ stats, npcs: [spot], inventory: [net] }), (a, s) => {
      if (a.do !== 'interact') return {};
      if (a.option === 'Drop') return { inventory: s.inventory.filter((i) => i.id !== a.target) };
      const name = ++casts > 12 ? 'Raw anchovies' : 'Raw shrimps';
      // The spot moves after each catch.
      return {
        ...gained(s, 'fishing', 10),
        npcs: [{ ...spot, id: `n${casts + 1}` }],
        inventory: [...s.inventory, item(`f${casts}`, name, ['Drop'])],
      };
    });
    const args = { resource: 'anchovies', area: null, when_full: 'drop' };
    const report = await runSkill(player(t), 'gather', { ...args, until: { ...never, count: 1 } });
    expect(report).toMatchObject({ status: 'done', items: { 'Raw anchovies': 1 } });
  });

  it('takes a rod and all of the bait out of the bank, and names what is missing', async () => {
    const stats = { ...snapshot().stats, fishing: { level: 20, now: 20, xp: 4470 } };
    const trout = { resource: 'trout', area: '3285,3362', when_full: 'bank', until: never };
    const t = mine({ inventory: [], stats });
    withBank(t, ['Fly fishing rod', 'Feather', 'Feather']);
    await runSkill(player(t), 'gather', { ...trout, until: { ...never, minutes: 0.02 } });
    expect(t.game.now.inventory.map((i) => i.name)).toEqual(
      expect.arrayContaining(['Fly fishing rod', 'Feather']),
    );
    const p = player(mine({ inventory: [item('i0', 'Fly fishing rod')], stats }));
    p.bank = { Coins: 25 };
    const { reason } = await runSkill(p, 'gather', trout);
    expect(reason).toContain('Raw trout cannot be had without Feather, which');
  });

  it('leaves the rod in the bag, but puts what is left of the bait in the bank', async () => {
    const bag = ['Fishing rod', 'Fishing bait', 'Fly fishing rod', 'Feather', 'Raw trout'];
    const t = mine({ inventory: bag.map((name, i) => item(`i${i}`, name)) });
    const inside = withBank(t);
    const args = { deposit: 'all_except_tools', withdraw: [] };
    expect(await runSkill(player(t), 'bank', args)).toMatchObject({ status: 'done' });
    expect(t.game.now.inventory.map((i) => i.name)).toEqual(['Fishing rod', 'Fly fishing rod']);
    expect(inside()).toEqual(['Fishing bait', 'Feather', 'Raw trout']);
  });

  it('says once that a creature does not live where it is to be fought', async () => {
    const t = fakeBridge(snapshot({ npcs: [] }), () => ({}));
    const args = { npc: 'Cow', area: 'Lumbridge', style: 'attack', until: never };
    const report = await runSkill(map(0)(t), 'fight', args);
    expect(report.reason).toMatch(
      /^NOT STARTED YET: No Cow lives within .* of Lumbridge\. The near/,
    );
    expect(t.actions).toEqual([]);
    // One that was called up is there all the same.
    const cow = npc('n1', 'Cow', ['Attack'], { level: 2, steps: 1, target: 'me' });
    const called = fakeBridge(snapshot({ npcs: [cow] }), () => ({ npcs: [] }));
    const fought = await runSkill(map(0)(called), 'fight', {
      ...args,
      until: { ...never, minutes: 0.01 },
    });
    expect(fought.reason).not.toContain('NOT STARTED YET');
  });

  it('goes back from the bank to where it worked, not to the middle of the place', async () => {
    const t = mine();
    const inside = withBank(t);
    // The rocks lie 20 tiles from the middle.
    const args = {
      ...copper,
      area: '3285,3343',
      when_full: 'bank',
      until: { ...never, count: 30 },
    };
    expect(await runSkill(player(t), 'gather', args)).toMatchObject({ status: 'done' });
    expect(inside()).toEqual(['Copper ore']);
    expect(actions(t, 'walk')).toEqual([]);
  });

  it('puts a lost pickaxe head back', async () => {
    const t = fakeBridge(
      snapshot({
        ...at(snapshot(), 3285, 3362),
        inventory: [item('i0', 'Pickaxe handle')],
        ground: [{ ...thing('g1', 'Pickaxe head', ['Take']), count: 1 }],
        scenery: [],
      }),
      (a, s) => {
        if (a.do === 'use') return { inventory: [pick] };
        if (a.do === 'interact' && a.option === 'Take') {
          return { ground: [], inventory: [...s.inventory, item('i1', 'Pickaxe head')] };
        }
        return {};
      },
    );
    const args = { ...copper, area: '3285,3362', until: never };
    const report = await runSkill(player(t), 'gather', args);
    expect(actions(t, 'use')).toEqual([{ do: 'use', item: 'i1', target: 'i0' }]);
    expect(report.items).toMatchObject({ 'Bronze pickaxe': 1, 'Pickaxe handle': -1 });
  });
});

describe('bank', () => {
  it('keeps the tools, deposits the rest and takes out an exact number', async () => {
    const deposit = ['Deposit 1', 'Deposit All'];
    const out = ['Withdraw 1', 'Withdraw 5', 'Withdraw 10', 'Withdraw All', 'Withdraw X'];
    const side = (names: string[]) => ({
      component: 2,
      design: false,
      text: [],
      buttons: [],
      items: names.map((n, i) => item(`s${i}`, n, deposit)),
    });
    const vault = (coins: number) => ({
      component: 1,
      design: false,
      text: ['The Bank of RuneScape'],
      buttons: [],
      items: [item('b0', 'Coins', out, coins)],
    });
    const booth = thing('l1', 'Bank booth', ['Use', 'Use-quickly'], { steps: 2 });
    const t = fakeBridge(
      snapshot({
        scenery: [booth],
        inventory: [item('i0', 'Bronze axe'), item('i1', 'Logs'), item('i2', 'Logs')],
      }),
      (a) => {
        if (a.do === 'close') return { window: null, side: null };
        if (a.do === 'amount') return { asksAmount: false, window: vault(100 - a.value) };
        if (a.do !== 'interact') return {};
        if (a.target === 'l1') {
          return { window: vault(100), side: side(['Bronze axe', 'Logs', 'Logs']) };
        }
        if (a.option === 'Withdraw X') return { asksAmount: true };
        return { side: side(['Bronze axe']), inventory: [item('i0', 'Bronze axe')] };
      },
    );
    const report = await runSkill(player(t), 'bank', {
      deposit: 'all_except_tools',
      withdraw: [{ item: 'coins', amount: 30 }],
    });
    expect(report).toMatchObject({ status: 'done' });
    expect(t.actions).toEqual([
      { do: 'interact', target: 'l1', option: 'Use-quickly' },
      { do: 'interact', target: 's1', option: 'Deposit All' },
      { do: 'interact', target: 'b0', option: 'Withdraw X' },
      { do: 'amount', value: 30 },
      { do: 'close' },
    ]);
  });
});

describe('talk', () => {
  it('reads on to a choice and says what the choices are', async () => {
    const page = (text: string, choices: string[] = []) => ({
      dialogue: { text: [text], choices, canContinue: choices.length === 0 },
    });
    const cook = npc('n1', 'Cook', ['Talk-to']);
    const t = fakeBridge(snapshot({ npcs: [cook] }), (a) =>
      a.do === 'continue' ? page('What will you do?', ['Help', 'Leave']) : page('Oh dear.'),
    );
    const report = await runSkill(player(t), 'talk', { npc: 'cook' });
    expect(report.status).toBe('done');
    expect(report.reason).toContain('1. Help 2. Leave');
  });
});

describe('fight', () => {
  it('counts kills and takes what it was told to', async () => {
    const goblin = (id: string) => npc(id, 'Goblin', ['Attack'], { level: 2, steps: 1 });
    let alive = 1;
    const t = fakeBridge(snapshot({ npcs: [goblin('n1')], openTabs: ['inventory'] }), (a, s) => {
      if (a.do !== 'interact') return {};
      if (a.option === 'Take') {
        return { ground: [], inventory: [...s.inventory, item('i9', 'Coins', [], 5)] };
      }
      alive++;
      return {
        npcs: [goblin(`n${alive}`)],
        ground: [
          { ...thing('g1', 'Coins', ['Take']), count: 5 },
          { ...thing('g2', 'Bones', ['Take']), count: 1 },
        ],
        ...gained(s, 'strength', 20),
      };
    });
    const report = await runSkill(player(t), 'fight', {
      npc: 'goblins',
      area: null,
      style: 'strength',
      loot: ['Coins'],
      until: { ...never, count: 2 },
    });
    expect(report).toMatchObject({
      status: 'done',
      reason: expect.stringMatching(/^Got 2\. 2 kills\./),
    });
    expect(t.actions.map((a) => 'target' in a && a.target)).toEqual(['n1', 'g1', 'n2', 'g1']);
  });

  /** One goblin is killed, which leaves these. Says what was picked up. */
  const looting = async (
    left: string[],
    args: object,
    world: World | null = null,
    inventory: Snapshot['inventory'] = [],
  ) => {
    const goblin = npc('n1', 'Goblin', ['Attack'], { level: 2, steps: 1 });
    const t = fakeBridge(
      snapshot({ npcs: [goblin], openTabs: ['inventory'], inventory }),
      (a, s) => {
        if (a.do !== 'interact') return {};
        if (s.inventory.some((i) => i.id === a.target)) {
          return { inventory: s.inventory.filter((i) => i.id !== a.target) };
        }
        const it = s.ground.find((g) => g.id === a.target);
        if (it) {
          const ground = s.ground.filter((g) => g !== it);
          return { ground, inventory: [...s.inventory, item(`i${it.id}`, it.name, [], 1)] };
        }
        const ground = left.map((name, i) => ({ ...thing(`g${i}`, name, ['Take']), count: 1 }));
        return { npcs: [], ground, ...gained(s, 'strength', 20) };
      },
    );
    const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    const report = await runSkill(one, 'fight', {
      ...{ npc: 'Goblin', area: null, style: 'strength', until: { ...never, count: 1 } },
      ...args,
    });
    return { report, bag: one.now!.inventory.map((i) => i.name) };
  };

  it('takes all of a kind, and nothing that is not on the list', async () => {
    const left = ['Ashes', 'Fire rune', 'Coins', 'Chaos rune', 'Bronze arrow'];
    const some = await looting(left, { loot: ['runes'] });
    expect(some.bag).toEqual(['Fire rune', 'Chaos rune']);
    expect(some.report.reason).toMatch(/Left lying there: .*Ashes/);
    expect((await looting(left, { loot: [] })).bag).toEqual([]);
    // A guide's fight goes on as before where the guide does not say.
    const guided = await looting(left, { loot: null, forGuide: true });
    expect(guided.bag).toEqual(['Fire rune', 'Coins', 'Chaos rune', 'Bronze arrow']);
  });

  const leaving = (...items: string[]) =>
    ({
      ...{ hits: {}, foods: { Trout: 7 }, bones: {}, wearables: {}, foes: {}, spells: {} },
      ...{ value: () => 1, stacks: () => false, around: () => null, nearestBank: () => null },
      ...{ shops: () => [], near: () => null, recipes: [], quests: [], prayers: {} },
      ...{ guides: [], shelved: () => null, route: () => null, missing: () => null },
      leftBy: (item: string) => (item === 'Gem' ? null : 'Unicorn level 15'),
      lairs: () => [
        { name: 'Goblin', leaves: items.map((name) => ({ item: name, count: 1, share: 1 })) },
      ],
    }) as unknown as World;

  it('takes every clue scroll, though each has a name of its own', async () => {
    const scroll = 'Clue scroll (2677)';
    const left = ['Ashes', scroll];
    expect((await looting(left, { loot: ['Clue scroll'] })).bag).toEqual([scroll]);
    expect((await looting(left, { loot: ['Clue scroll (2678)'] })).bag).toEqual([]);
    // Its price is next to nothing, but a meal gives way to it.
    const world = leaving('Clue scroll');
    const food = Array.from({ length: 28 }, (_, i) => item(`i${i}`, 'Trout', ['Eat', 'Drop']));
    const { bag } = await looting(left, { loot: ['Clue scroll'] }, world, food);
    expect(bag.filter((name) => name !== 'Trout')).toEqual([scroll]);
    expect(bag).toHaveLength(28);
  });

  it('knows Bones from other bones, and says what is never left there', async () => {
    const args = { loot: ['Bones'] };
    const left = ['Big bones', 'Bones'];
    expect((await looting(left, args, leaving(...left))).bag).toEqual(['Bones']);
    expect((await looting(['Big bones'], args, leaving('Big bones'))).bag).toEqual(['Big bones']);
    const { report } = await looting(
      [],
      { loot: ['Herb', 'Horn', 'Unidentified herb', 'Gem'] },
      leaving('Herb'),
    );
    expect(report).toMatchObject({
      status: 'blocked',
      reason: expect.stringMatching(
        /^NOT STARTED YET: Goblin is not known to leave Unidentified herb, Gem\. What it does: leaves Herb\./,
      ),
    });
  });

  it('names those whose name is like one that nobody has', async () => {
    const world = {
      ...leaving(),
      hits: { Giant: { 28: 4 }, 'Moss giant': { 42: 6 }, Cow: { 2: 1 } },
    };
    const t = fakeBridge(snapshot({ npcs: [] }), () => ({}));
    const args = { npc: 'Hill giant', area: null, style: 'attack', until: never };
    const { reason } = await runSkill(
      new Player(t.bridge, new AbortController().signal, undefined, () => world as World),
      'fight',
      args,
    );
    expect(reason).toMatch(/where one lives\. Known by a name like it: Giant \(level 28\)\.$/);
  });

  it('waits on its tile for somebody who has faded away', async () => {
    const ghost = (options: string[]) => npc('n1', 'Ghost', options, { level: 5, steps: 1 });
    const start = snapshot({ npcs: [ghost(['Attack'])] });
    const { me } = start;
    const refuge = { x: me.x + 3, z: me.z, level: me.level };
    let blows = 0;
    const t = fakeBridge(start, (a, s) => {
      if (a.do === 'walk') return { me: { ...me, x: a.x, z: a.z }, npcs: [ghost(['Attack'])] };
      if (a.do !== 'interact') return {};
      return ++blows === 1 ? { npcs: [ghost([])] } : { npcs: [], ...gained(s, 'attack', 9) };
    });
    const until = { ...never, count: 1 };
    const args = { npc: 'ghost', area: null, style: 'attack', refuge, until };
    expect(await runSkill(player(t), 'fight', args)).toMatchObject({ status: 'done' });
    const acts = t.actions.filter((a) => a.do === 'walk' || a.do === 'interact');
    expect(acts.map((a) => a.do)).toEqual(['interact', 'walk', 'interact']);
    expect(acts[1]).toMatchObject({ x: refuge.x, z: refuge.z });
  });

  it('leaves who strikes from afar when the food is gone', async () => {
    const ghost = npc('n1', 'Ghost', ['Attack'], { level: 5, steps: 1 });
    const s0 = snapshot();
    const start = snapshot({
      npcs: [ghost],
      inventory: [item('i1', 'Trout', ['Eat'])],
      stats: { ...s0.stats, hitpoints: { now: 20, level: 20, xp: 5000 } },
    });
    const { x, z, level } = start.me;
    const t = fakeBridge(start, (a, s) => ({
      inventory: [],
      stats: { ...s.stats, hitpoints: { now: 5, level: 20, xp: 5000 } },
    }));
    const until = { ...never, count: 1 };
    const args = { npc: 'ghost', area: null, style: 'attack', until, forGuide: true } as const;
    const refuge = { x, z, level };
    const report = await runSkill(player(t), 'fight', { ...args, refuge });
    expect(report).toMatchObject({ status: 'done', reason: 'The food is eaten up.' });
  });

  it('opens the door to somebody who has walked behind it', async () => {
    const goblin = npc('n1', 'Goblin', ['Attack'], { level: 2, steps: null });
    const door = thing('l1', 'Door', ['Open']);
    const t = fakeBridge(snapshot({ npcs: [goblin], scenery: [door] }), (a, s) => {
      if (a.do !== 'interact') return {};
      if (a.target === 'l1') return { scenery: [], npcs: [{ ...goblin, steps: 2 }] };
      return { npcs: [], ...gained(s, 'attack', 9) };
    });
    const until = { ...never, count: 1 };
    const args = { npc: 'goblin', area: null, style: 'attack', food: null, loot: null, until };
    expect(await runSkill(player(t), 'fight', args)).toMatchObject({ status: 'done' });
    const clicked = t.actions.flatMap((a) => (a.do === 'interact' ? [a.target] : []));
    expect(clicked).toEqual(['l1', 'n1']);
  });
});

it('fights the one that lives, though a dead one of the same name lies nearer', async () => {
  const birds = [npc('n1', 'Bird', ['Pluck'], { steps: 1 }), npc('n2', 'Bird', ['Attack'])];
  const t = fakeBridge(snapshot({ npcs: birds }), (a, s) =>
    a.do === 'interact' ? { npcs: birds.slice(0, 1), ...gained(s, 'attack', 9) } : {},
  );
  const until = { ...never, count: 1 };
  const args = { npc: 'bird', area: null, style: 'attack', food: null, loot: null, until };
  await runSkill(player(t), 'fight', args);
  expect(t.actions.find((a) => a.do === 'interact')).toMatchObject({ target: 'n2' });
});

it('waits for what somebody leaves behind, which comes after the fall', async () => {
  const rat = (id: string, health: number | null = null) =>
    npc(id, 'Rat', ['Attack'], { level: 1, steps: 1, health });
  let fallen = -1;
  const t = fakeBridge(
    snapshot({ npcs: [rat('n1'), rat('n2')], openTabs: ['inventory'] }),
    (a, s) => {
      if (a.do !== 'interact') return {};
      if (a.option === 'Take') return { ground: [], inventory: [item('i9', "Rat's tail")] };
      fallen = 0;
      return { npcs: [rat('n1', 0), rat('n2')], ...gained(s, 'attack', 9) };
    },
    () => {
      if (fallen < 0 || ++fallen !== 5) return {};
      const tail = { ...thing('g1', "Rat's tail", ['Take']), count: 1 };
      return { npcs: [rat('n2')], ground: [tail] };
    },
  );
  const until = { ...never, count: 1 };
  const args = { npc: 'rat', area: null, style: 'attack', food: null, loot: ["Rat's tail"], until };
  await runSkill(player(t), 'fight', args);
  const targets = t.actions.flatMap((a) => (a.do === 'interact' ? [a.target] : []));
  expect(targets.slice(0, 2)).toEqual(['n1', 'g1']);
});

it('says once, before a fight, which better gear there is', async () => {
  const shop = {
    ...{ name: 'Sword shop', x: 3204, z: 3398, level: 0, way: 200, general: false },
    sells: [
      { item: 'Iron longsword', price: 182, count: 3 },
      { item: 'Steel 2h sword', price: 100, count: 3 },
      { item: 'Rune longsword', price: 32_000, count: 1 },
      // Only if somebody has sold one to it.
      { item: 'Steel longsword', price: 300, count: 0 },
    ],
  };
  const world = { shops: () => [shop], wearables } as unknown as World;
  const s = snapshot({
    worn: [item('w3', 'Bronze scimitar', ['Remove'])],
    inventory: [item('i1', 'Coins', [], 500)],
  });
  const bank = { 'Iron platebody': 1, 'Mithril platebody': 1 };
  expect(describeGear(world, s, bank)).toBe(
    'GEAR weapon (now Bronze scimitar): Iron longsword for 182 coins at Sword shop, 200 steps away · body (now none): Iron platebody from the bank',
  );
  expect(describeGear(world, { ...s, inventory: [] }, {})).toBeNull();
});

it('buys by the bare name what a shop only has in doses', async () => {
  const shop = {
    ...{ name: "Jim's Jungle Store", x: 3104, z: 3095, level: 0, way: 2, keepers: ['Jim'] },
    ...{ option: 'Trade', answers: [], general: false, asks: 1, pays: 0.6, delta: 0 },
    sells: [{ item: 'Antipoison(3)', price: 432, count: 10, every: 0 }],
  };
  const world = {
    ...{ shops: () => [shop], foods: {}, value: () => 288, called: () => null },
    ...{ route: () => null, spells: {}, wearables: {} },
  } as unknown as World;
  const t = fakeBridge(
    snapshot({
      npcs: [npc('n1', 'Jim', ['Trade'], { steps: 1 })],
      inventory: [item('i0', 'Coins', [], 1000)],
    }),
    (a) => {
      if (a.do === 'close') return { window: null };
      if (a.do !== 'interact') return {};
      if (a.option === 'Trade') {
        const items = [item('b0', 'Antipoison(3)', ['Value', 'Buy 1'])];
        return { window: { ...{ items, text: [], buttons: [] }, design: false } } as never;
      }
      return { inventory: [item('i0', 'Coins', [], 568), item('i1', 'Antipoison(3)')] };
    },
  );
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  one.bank = {};
  const buy = [{ item: 'Antipoison', amount: 1 }];
  const end = await runSkill(one, 'shop', { shop: "Jim's Jungle Store", buy, sell: [] });
  expect(end).toMatchObject({
    status: 'done',
    reason: 'Bought Antipoison(3)×1 for 432 coins. There are 568 coins now.',
  });
});

it('tells of a better weapon in the bag, and does not put it into the bank', async () => {
  const world = {
    ...unshelved,
    ...nowhere,
    ...{ foods: { Trout: 7 }, hits: {}, foes: {}, spells: {}, value: () => 1, shops: () => [] },
    ...{ nearestBank: () => null, route: () => null, wearables },
    ...{ around: () => null, isArms: () => false, called: () => null },
  } as unknown as World;
  const bag = ['Rune longsword', 'Bones'];
  const window = {
    ...{ component: 1, design: false, text: ['The Bank of RuneScape'], buttons: [] },
    items: [item('b0', 'Trout', ['Withdraw 1', 'Withdraw All'])],
  };
  const side = (names: string[]) => ({
    ...{ component: 2, design: false, text: [], buttons: [] },
    items: names.map((n) => item(`s ${n}`, n, ['Deposit 1', 'Deposit All'])),
  });
  const attack = { level: 40, now: 40, xp: 37_224 };
  const t = fakeBridge(
    snapshot({
      stats: { ...snapshot().stats, attack },
      worn: [item('w3', 'Prod', ['Remove'])],
      inventory: bag.map((n) => item(`i ${n}`, n, n === 'Bones' ? ['Bury'] : ['Wield'])),
      scenery: [thing('l1', 'Bank booth', ['Use', 'Use-quickly'], { steps: 1 })],
      npcs: [npc('n1', 'Rat', ['Attack'], { level: 1 })],
    }),
    (a, s) => {
      if (a.do === 'close') return { window: null, side: null };
      if (a.do !== 'interact') return {};
      if (a.target === 'l1') return { window, side: side(s.inventory.map((i) => i.name)) };
      if (a.option !== 'Deposit All') return {};
      const inventory = s.inventory.filter((i) => a.target !== `s ${i.name}`);
      return { inventory, side: side(inventory.map((i) => i.name)) };
    },
  );
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  one.bank = { Trout: 20 };
  // A quest that is not over yet has had this put on.
  one.meant.add('Prod');
  const until = { ...never, minutes: 0.005 };
  const args = { npc: 'rat', area: null, style: 'attack', food: 'Trout', loot: null, until };
  one.told.add('fight in poor gear, any');
  const first = await runSkill(one, 'fight', args);
  expect(first.reason).toMatch(/^NOT STARTED YET: .*Rune longsword from BAG with equip/);
  await runSkill(one, 'fight', args);
  expect(actions(t, 'interact')).toContainEqual({
    ...{ do: 'interact', target: 's Bones', option: 'Deposit All' },
  });
  expect(t.game.now.inventory.map((i) => i.name)).toContain('Rune longsword');
});

it('takes only what it was told to take from a kill', async () => {
  const goblin = npc('n1', 'Goblin', ['Attack'], { level: 2, steps: 1 });
  const t = fakeBridge(snapshot({ npcs: [goblin], openTabs: ['inventory'] }), (a, s) => {
    if (a.do !== 'interact') return {};
    if (a.option === 'Take') return { ground: s.ground.filter((g) => g.id !== a.target) };
    const ground = ['Coins', 'Bones'].map((name, i) => thing(`g${i}`, name, ['Take']));
    return { npcs: [], ground: ground.map((g) => ({ ...g, count: 1 })), ...gained(s, 'attack', 9) };
  });
  const until = { ...never, count: 1 };
  const args = { npc: 'goblin', area: null, style: 'attack', food: null, loot: ['bones'], until };
  await runSkill(player(t), 'fight', args);
  expect(t.actions.map((a) => 'target' in a && a.target)).toEqual(['n1', 'g1']);
});

describe('reflexes', () => {
  const wait = { limit_seconds: 0.25, condition: '' };
  const hurt = (now: number) => ({
    stats: { hitpoints: { level: 10, now, xp: 1154 } },
  });

  it('eats when half the hitpoints are gone', async () => {
    const t = fakeBridge(
      snapshot({ ...hurt(4), inventory: [item('i3', 'Bread', ['Eat', 'Drop'])] }),
      () => ({ ...hurt(9), inventory: [] }),
    );
    await runSkill(player(t), 'wait', wait);
    expect(t.actions).toEqual([{ do: 'interact', target: 'i3', option: 'Eat' }]);
  });

  it('eats sooner if whoever attacks hits hard', async () => {
    const bread = [item('i3', 'Bread', ['Eat', 'Drop'])];
    const giant = npc('n1', 'Hard hitter', [], { level: 5, target: 'me', steps: 1 });
    learnHits({ 'Hard hitter': { 5: 4 } });
    const t = fakeBridge(snapshot({ ...hurt(7), inventory: bread, npcs: [giant] }), () => ({
      ...hurt(9),
      inventory: [],
    }));
    await runSkill(player(t), 'wait', wait);
    expect(t.actions).toEqual([{ do: 'interact', target: 'i3', option: 'Eat' }]);
  });

  it('runs from a fight that the next blow could end', async () => {
    learnHits({ 'Hard hitter': { 5: 4 } });
    const hitter = npc('n1', 'Hard hitter', ['Attack'], { level: 5, target: 'me', steps: 1 });
    const first = async (hp: number) => {
      const t = fakeBridge(snapshot({ npcs: [hitter], ...hurt(hp), inventory: [] }), () => ({}));
      await runSkill(player(t), 'wait', wait);
      return t.actions[0]?.do;
    };
    expect(await first(5)).toBe('interact');
    expect(await first(4)).toBe('walk');
  });

  it('fights back against something small, then goes on', async () => {
    const spider = npc('n1', 'Giant spider', ['Attack'], { level: 2, target: 'me', steps: 1 });
    const tree = (n: number) => thing(`l${n}`, 'Tree', ['Chop down'], { steps: 1 });
    const t = fakeBridge(
      snapshot({ scenery: [tree(1)], inventory: [item('i0', 'Bronze axe')] }),
      (a, s) => {
        if (a.do !== 'interact') return {};
        if (a.target === 'n1') return { npcs: [], ...gained(s, 'attack', 20) };
        // It comes at the first swing, before there is any wood.
        if (t.actions.length === 1) return { npcs: [spider] };
        return { inventory: [...s.inventory, item('i1', 'Logs')], scenery: [tree(2)] };
      },
    );
    const until = { ...never, count: 1 };
    const args = { resource: 'logs', area: null, when_full: 'drop', until };
    expect(await runSkill(player(t), 'gather', args)).toMatchObject({ status: 'done' });
    expect(t.actions.map((a) => 'target' in a && a.target)).toEqual(['l1', 'n1', 'l1']);
  });

  it('leaves a question that was open already, and stops for a new one', async () => {
    const asking = (text: string) => ({
      text: [text],
      choices: ['Yes.', 'No.'],
      canContinue: false,
    });
    const old = fakeBridge(snapshot({ dialogue: asking('Got any more quests?') }), () => ({}));
    expect((await runSkill(player(old), 'wait', wait)).status).toBe('done');
    const tree = thing('l1', 'Tree', ['Chop down'], { steps: 1 });
    const axe = [item('i0', 'Bronze axe')];
    const asked = fakeBridge(snapshot({ scenery: [tree], inventory: axe }), () => ({
      dialogue: asking('Can you help me?'),
    }));
    const args = {
      ...{ resource: 'logs', area: null, when_full: 'drop' },
      until: { ...never, count: 1 },
    };
    const report = await runSkill(player(asked), 'gather', args);
    expect(report).toMatchObject({ status: 'interrupted' });
    expect(report.reason).toContain('asks a question');
  });

  it('leaves alone what it cannot hurt', async () => {
    const spider = npc('n1', 'Giant spider', ['Attack'], { level: 2, target: 'me', steps: 1 });
    const t = fakeBridge(snapshot({ npcs: [spider] }), () => ({}));
    await runSkill(player(t), 'wait', wait);
    expect(t.actions).toHaveLength(3);
  });

  it('runs when there is energy for it, at the start and on the way', async () => {
    const run = {
      component: 153,
      kind: 'select' as const,
      text: 'Run',
      sets: { variable: 173, value: 1 },
    };
    const side = { component: 147, design: false, text: [], buttons: [run], items: [] };
    const me = { ...snapshot().me, running: false, energy: 10 };
    const t = fakeBridge(
      snapshot({ me, side, openTabs: ['inventory', 'controls'] }),
      (a, s) => (a.do === 'press' ? { me: { ...s.me, running: true } } : {}),
      (s) => (s.tick === 5 ? { me: { ...s.me, moving: true, energy: 40 } } : {}),
    );
    await runSkill(player(t), 'wait', wait);
    const press = { do: 'press', component: 153 };
    expect(t.actions).toEqual([
      { do: 'tab', tab: 'controls' },
      press,
      { do: 'tab', tab: 'inventory' },
    ]);
    t.game.now = { ...t.game.now, me: { ...me, energy: 90 } };
    await runSkill(player(t), 'wait', wait);
    expect(actions(t, 'press')).toEqual([press, press]);
    // Not in the middle of a fight, before the skill has said whether it stays in it.
    const spider = npc('n1', 'Giant spider', ['Attack'], { level: 2, target: 'me', steps: 1 });
    t.game.now = { ...t.game.now, me: { ...me, energy: 90 }, npcs: [spider] };
    await runSkill(player(t), 'wait', wait);
    expect(actions(t, 'press')).toEqual([press, press]);
  });

  const bear = (change = {}) =>
    npc('n1', 'Bear', ['Attack'], { level: 21, target: 'me', x: 3101, z: 3095, ...change });

  it('does not go back to a rock where it would only have to run again', async () => {
    const rock = (id: string, x: number) =>
      thing(id, 'Rocks', ['Mine'], { kind: COPPER, x, z: 3362, steps: 3 });
    const mugger = npc('n1', 'Mugger', ['Attack'], { level: 6, target: 'me', x: 3286, z: 3362 });
    const play = async (rocks: Scenery[]) => {
      const t = fakeBridge(
        snapshot({
          ...at(snapshot(), 3285, 3362),
          ...hurt(2),
          inventory: [item('i0', 'Bronze pickaxe')],
          scenery: rocks,
        }),
        (a, s) => {
          if (a.do === 'walk') return { npcs: [], ...at(s, a.x, a.z) };
          if (a.do !== 'interact' || a.option !== 'Mine') return {};
          if (a.target === 'l1') return { npcs: [mugger] };
          return { inventory: [...s.inventory, item('i1', 'Copper ore')] };
        },
      );
      const args = { resource: 'copper_ore', area: '3285,3362', when_full: 'drop' };
      const report = await runSkill(player(t), 'gather', {
        ...args,
        until: { ...never, count: 1 },
      });
      const mined = actions(t, 'interact').map((a) => 'target' in a && a.target);
      return { report, mined };
    };
    const alone = await play([rock('l1', 3285)]);
    expect(alone.mined).toEqual(['l1']);
    expect(alone.report.status).toBe('interrupted');
    expect(alone.report.reason).toMatch(
      /^Ran away from Mugger, level 6, .* 2 of 10 hitpoints left/,
    );
    // Another rock, out of its reach, will do.
    const other = await play([rock('l1', 3285), rock('l2', 3302)]);
    expect(other.mined).toEqual(['l1', 'l2']);
    expect(other.report.status).toBe('done');
  });

  it('does not run for ever from what follows it but cannot hurt it', async () => {
    const thrower = (x: number) => bear({ level: 90, x: x + 6 });
    const t = fakeBridge(
      snapshot({ npcs: [thrower(3100)] }),
      (a, s) => (a.do === 'walk' ? at(s, a.x, a.z) : {}),
      (s) => ({ npcs: [thrower(s.me.x)] }),
    );
    const long = { limit_seconds: 1, condition: '' };
    expect(await runSkill(player(t), 'wait', long)).toMatchObject({ status: 'done' });
    // It ran once, for as long as it may, and not again and again.
    const ran = actions(t, 'walk').length;
    expect(ran).toBeGreaterThan(0);
    expect(ran).toBeLessThan(40);
  });

  it('runs again from somebody it had not minded any more, once that has hurt it', async () => {
    const thrower = (x: number) => bear({ level: 90, x: x + 6 });
    // Long after the first flight, a rock hits.
    const LATER = 200;
    const walks: number[] = [];
    const t = fakeBridge(
      snapshot({ npcs: [thrower(3100)] }),
      (a, s) => {
        if (a.do !== 'walk') return {};
        walks.push(s.tick);
        return at(s, a.x, a.z);
      },
      (s) => ({ npcs: [thrower(s.me.x)], ...(s.tick === LATER && hurt(8)) }),
    );
    await runSkill(player(t), 'wait', { limit_seconds: 3, condition: '' });
    expect(walks.some((tick) => tick < LATER / 2)).toBe(true);
    expect(walks.some((tick) => tick > LATER / 2 && tick < LATER)).toBe(false);
    expect(walks.some((tick) => tick >= LATER)).toBe(true);
  });

  it('runs from what is far too strong, then goes on', async () => {
    const t = fakeBridge(snapshot({ npcs: [bear()] }), (a, s) =>
      a.do === 'walk' ? { npcs: [], ...at(s, a.x, a.z) } : {},
    );
    expect(await runSkill(player(t), 'wait', wait)).toMatchObject({ status: 'done' });
    expect(t.game.now.me.x).toBeLessThan(3095);
  });

  it('walks away from a swarm, which shows no level, and then goes on', async () => {
    const swarm = npc('n1', 'Swarm', ['Attack'], { target: 'me', x: 3101, z: 3095 });
    const rocks = thing('l1', 'Rocks', ['Mine'], { kind: COPPER, steps: 1 });
    const t = fakeBridge(
      snapshot({ npcs: [swarm], scenery: [rocks], inventory: [item('i0', 'Bronze pickaxe')] }),
      (a, s) => {
        if (a.do === 'walk') return { npcs: [], ...at(s, a.x, a.z) };
        return { inventory: [...s.inventory, item('i1', 'Copper ore')] };
      },
    );
    const until = { ...never, count: 1 };
    const args = { resource: 'copper_ore', area: null, when_full: 'drop', until };
    expect(await runSkill(player(t), 'gather', args)).toMatchObject({ status: 'done' });
    expect(t.actions[0]).toMatchObject({ do: 'walk' });
    expect(t.actions.some((a) => 'option' in a && a.option === 'Attack')).toBe(false);
    expect(t.actions.at(-1)).toMatchObject({ option: 'Mine' });
  });

  it('runs right past a swarm rather than to and fro in front of it', async () => {
    const swarm = npc('n1', 'Swarm', ['Attack'], { target: 'me', x: 3103, z: 3095 });
    // On a tongue of land: the only way out is behind the swarm.
    const t = fakeBridge(snapshot({ npcs: [swarm] }), (a, s) => {
      if (a.do !== 'walk') return {};
      if (!a.avoid?.length && a.x > 3103) return { npcs: [], ...at(s, a.x, a.z) };
      return at(s, s.me.x === 3100 ? 3099 : 3100, 3095);
    });
    expect(await runSkill(player(t), 'wait', wait)).toMatchObject({ status: 'done' });
    expect(t.game.now.me.x).toBeGreaterThan(3103);
  });

  it('steps away from a rock that hisses, and mines another', async () => {
    const rock = (id: string, kind: number, x: number) =>
      thing(id, 'Rocks', ['Mine'], { kind, x, steps: Math.abs(x - 3100) - 1 });
    const pick = item('i0', 'Bronze pickaxe');
    const t = fakeBridge(
      snapshot({ scenery: [rock('l1', 2090, 3101), rock('l2', 2090, 3108)], inventory: [pick] }),
      (a, s) => {
        if (a.do === 'walk') return { me: { ...s.me, x: a.x, z: a.z, animating: false } };
        if (a.do !== 'interact') return {};
        const me = { ...s.me, animating: true };
        if (a.target === 'l1') return { me, scenery: [rock('l9', 2119, 3101), s.scenery[1]!] };
        return { inventory: [...s.inventory, item('i1', 'Copper ore')] };
      },
    );
    const until = { ...never, count: 1 };
    const args = { resource: 'copper_ore', area: null, when_full: 'drop', until };
    expect(await runSkill(player(t), 'gather', args)).toMatchObject({ status: 'done' });
    expect(t.actions.map((a) => a.do)).toEqual(['interact', 'walk', 'interact']);
    expect(t.actions.at(-1)).toMatchObject({ target: 'l2' });
  });

  it('picks up the net that a fish throws away, but not one that it drops itself', async () => {
    const net = { ...thing('g1', 'Small fishing net', ['Take'], { steps: 3 }), count: 1 };
    const run = async (steps: number) => {
      const t = fakeBridge(
        snapshot({ inventory: [item('i0', net.name)] }),
        (_, s) => ({ ground: [], inventory: [...s.inventory, item('i0', net.name)] }),
        (s) => (s.tick === 1 ? { inventory: [], ground: [{ ...net, steps }] } : {}),
      );
      await runSkill(player(t), 'wait', wait);
      return t.actions;
    };
    expect(await run(3)).toEqual([{ do: 'interact', target: 'g1', option: 'Take' }]);
    expect(await run(0)).toEqual([]);
  });

  it('runs from the guardians of random events, however weak they are', async () => {
    const zombie = npc('n1', 'Zombie', ['Attack'], { kind: 419, level: 14, target: 'me' });
    const me = { ...snapshot().me, combatLevel: 40 };
    const t = fakeBridge(snapshot({ me, npcs: [zombie] }), () => ({ npcs: [] }));
    await runSkill(player(t), 'wait', wait);
    expect(t.actions.map((a) => a.do)).toEqual(['walk']);
  });

  it('does not run from a visitor, which shows no level either', async () => {
    const t = fakeBridge(snapshot({ npcs: [dwarf] }), () => ({ npcs: [] }));
    await runSkill(player(t), 'wait', wait);
    expect(t.actions).toEqual([{ do: 'interact', target: 'n1', option: 'Talk-to' }]);
  });

  const dwarf = npc('n1', 'Drunken Dwarf', ['Talk-to'], { target: 'me', steps: 1 });
  const cheers = { text: ["'Ere you are!"], choices: [], canContinue: true };
  /** At which ticks it was spoken to. */
  const talksTo = (start: Partial<Snapshot>, hears: (tick: number) => boolean) => {
    const talks: number[] = [];
    let isGone = false;
    let n = 0;
    const t = fakeBridge(
      snapshot({ npcs: [dwarf], ...start }),
      (a, s) => {
        if (a.do === 'continue') return { dialogue: null };
        if (a.do !== 'interact' || a.target !== 'n1') return {};
        talks.push(s.tick);
        isGone = hears(s.tick);
        return isGone ? { npcs: s.npcs.filter((o) => o.id !== 'n1'), dialogue: cheers } : {};
      },
      // Something happens all the time, as when fish are caught.
      (s) => ({ messages: [...s.messages, { seq: ++n, text: 'You catch a fish.' }].slice(-5) }),
    );
    return { t, talks, isGone: () => isGone };
  };

  it('asks a visitor again that did not hear it yet, though the work goes on', async () => {
    const o = talksTo({}, (tick) => tick > 6);
    await runSkill(player(o.t), 'wait', wait);
    expect(o.isGone()).toBe(true);
    expect(o.talks).toHaveLength(2);
    expect(o.talks[1]! - o.talks[0]!).toBeLessThan(10);
  });

  it('leaves a visitor alone that never answers', async () => {
    const o = talksTo({}, () => false);
    await runSkill(player(o.t), 'wait', wait);
    expect(o.talks).toHaveLength(8);
  });

  it('answers a visitor in the middle of a fight, unless it is about to be lost', async () => {
    const rat = npc('n2', 'Rat', ['Attack'], { level: 1, target: 'me', steps: 1 });
    const until = { ...never, minutes: 0.005 };
    const args = { npc: 'rat', area: null, style: 'attack', food: null, loot: null, until };
    const fight = async (hp: number) => {
      const o = talksTo({ npcs: [dwarf, rat], ...hurt(hp) }, () => true);
      await runSkill(player(o.t), 'fight', args);
      return o.isGone();
    };
    expect(await fight(9)).toBe(true);
    expect(await fight(4)).toBe(false);
  });

  it('does not run from one danger into another', async () => {
    // Something small attacks from the east. To the west, straight away from it, is a bear.
    const spider = npc('n2', 'Giant spider', ['Attack'], {
      level: 2,
      target: 'me',
      x: 3101,
      z: 3095,
    });
    const waiting = bear({ target: null, x: 3090, z: 3095 });
    const t = fakeBridge(snapshot({ npcs: [spider, waiting], ...hurt(2) }), (a, s) =>
      a.do === 'walk' ? { npcs: [waiting], ...at(s, a.x, a.z) } : {},
    );
    await runSkill(player(t), 'wait', wait);
    const [walk] = actions(t, 'walk');
    expect(walk).toMatchObject({ avoid: [expect.anything(), { x: 3090, z: 3095, radius: 3 }] });
    const { x, z } = t.game.now.me;
    expect(Math.max(Math.abs(x - 3090), Math.abs(z - 3095))).toBeGreaterThan(10);
  });

  it('eats while running away', async () => {
    let bites = 0;
    const t = fakeBridge(
      snapshot({
        npcs: [bear()],
        ...hurt(4),
        inventory: [item('i1', 'Bread', ['Eat']), item('i2', 'Shrimps', ['Eat'])],
      }),
      (a, s) => {
        if (a.do === 'interact') {
          bites++;
          return { inventory: s.inventory.filter((i) => i.id !== a.target) };
        }
        return a.do === 'walk' ? { npcs: [bear({ x: a.x, z: a.z })], ...at(s, a.x, a.z) } : {};
      },
      (s) => (s.tick === 20 ? { npcs: [] } : {}),
    );
    await runSkill(player(t), 'wait', wait);
    expect(bites).toBe(2);
    expect(actions(t, 'walk').length).toBeGreaterThan(2);
  });

  it('goes on past danger when it is on the way somewhere', async () => {
    const t = fakeBridge(
      snapshot({ npcs: [bear()], me: { ...snapshot().me, x: 3080, z: 3095 } }),
      (a, s) =>
        // The bear makes it turn round at first.
        a.do === 'walk' && actions(t, 'walk').length < 3
          ? { me: { ...s.me, target: 'n1' } }
          : { npcs: [], ...at(s, 3093, 3120) },
    );
    const report = await runSkill(player(t), 'travel', { place: '3093,3120' });
    expect(report).toMatchObject({ status: 'done', reason: 'Arrived at 3093,3120.' });
    expect(actions(t, 'walk').every((a) => 'x' in a && a.x === 3093)).toBe(true);
  });

  it('leaves a tree next to a bear for another', async () => {
    const t = fakeBridge(
      snapshot({
        npcs: [bear({ target: null, x: 3110, z: 3095 })],
        scenery: [
          thing('l1', 'Tree', ['Chop down'], { x: 3109, z: 3095, steps: 8 }),
          thing('l2', 'Tree', ['Chop down'], { x: 3085, z: 3095, steps: 14 }),
        ],
        inventory: [item('i0', 'Bronze axe')],
      }),
      (a, s) => (a.do === 'interact' ? { inventory: [...s.inventory, item('i1', 'Logs')] } : {}),
    );
    const until = { ...never, count: 1 };
    await runSkill(player(t), 'gather', { resource: 'logs', area: null, when_full: 'drop', until });
    expect(t.actions).toEqual([{ do: 'interact', target: 'l2', option: 'Chop down' }]);
  });

  it('refuses to stand about until it is healed', async () => {
    const t = fakeBridge(snapshot(hurt(3)), () => ({}));
    const report = await runSkill(player(t), 'wait', {
      condition: 'hitpoints at 10',
      limit_seconds: 90,
    });
    expect(report).toMatchObject({
      status: 'blocked',
      reason: expect.stringMatching(/one a minute/) as unknown,
    });
  });

  it('puts on the best that it can use', async () => {
    const gear = ['Bronze dagger', 'Bronze sword', 'Rune scimitar', 'Wooden shield', 'Bronze axe'];
    const t = fakeBridge(
      snapshot({ inventory: gear.map((name, n) => item(`i${n}`, name, ['Wield'])) }),
      (a, s) => {
        const slot = a.do === 'interact' && s.inventory.find((i) => i.id === a.target);
        if (!slot) return {};
        const worn = { ...slot, id: `w${wearables[slot.name]!.slot}` };
        return { inventory: s.inventory.filter((i) => i !== slot), worn: [...s.worn, worn] };
      },
    );
    const world = { ...unshelved, wearables } as unknown as World;
    const p = new Player(
      t.bridge,
      new AbortController().signal,
      () => {},
      () => world,
    );
    await runSkill(p, 'wait', wait);
    expect(t.game.now.worn.map((i) => i.name)).toEqual(['Bronze sword', 'Wooden shield']);
  });

  it('closes message boxes and answers a genie', async () => {
    const genie = npc('n1', 'Genie', ['Talk-to'], { target: 'me' });
    const box = { text: ['Congratulations!'], choices: [], canContinue: true };
    const t = fakeBridge(snapshot({ npcs: [genie], dialogue: box }), (a) =>
      a.do === 'interact' ? { npcs: [], dialogue: box } : { dialogue: null },
    );
    await runSkill(player(t), 'wait', wait);
    expect(t.actions).toEqual([
      { do: 'continue' },
      { do: 'interact', target: 'n1', option: 'Talk-to' },
      { do: 'continue' },
    ]);
  });

  it('closes a message box without waiting for the job to end', async () => {
    const box = { text: ['Level up!'], choices: [], canContinue: true };
    const busy = { me: { ...snapshot().me, animating: true } };
    let ateAt = Infinity;
    const t = fakeBridge(
      snapshot({ ...busy, dialogue: box, inventory: [item('i3', 'Bread', ['Eat', 'Drop'])] }),
      (a, now) => {
        // Hurt while the box closes: eating must not wait until the job is over.
        if (a.do === 'continue') return { dialogue: null, ...hurt(4) };
        ateAt = now.tick;
        return { ...hurt(9), inventory: [] };
      },
    );
    await runSkill(player(t), 'wait', wait);
    expect(ateAt).toBeLessThan(10);
  });

  it('closes a window that nobody asked for, before and during a skill', async () => {
    const welcome = {
      component: 5993,
      design: false,
      text: ['Close Window', 'Welcome to RuneScape'],
      buttons: [],
      items: [],
    };
    const t = fakeBridge(
      snapshot({ window: welcome }),
      () => ({ window: null }),
      (s) => (s.tick === 20 ? { window: welcome } : {}),
    );
    await runSkill(player(t), 'wait', wait);
    expect(t.actions).toEqual([{ do: 'close' }, { do: 'close' }]);
    expect(t.game.now.window).toBeNull();
  });

  it('stops for a question and for death', async () => {
    const question = { text: ['Sure?'], choices: ['Yes', 'No'], canContinue: false };
    const asked = fakeBridge(
      snapshot(),
      () => ({}),
      (s) => (s.tick === 3 ? { dialogue: question } : {}),
    );
    expect(await runSkill(player(asked), 'wait', wait)).toMatchObject({ status: 'interrupted' });
    const dead = fakeBridge(
      snapshot(),
      () => ({}),
      (s) => (s.tick === 3 ? { messages: [{ seq: 1, text: 'Oh dear, you are dead!' }] } : {}),
    );
    expect(await runSkill(player(dead), 'wait', wait)).toMatchObject({
      status: 'interrupted',
      reason: 'THE CHARACTER DIED at 3100,3095. It is back in Lumbridge.',
    });
  });

  it('calls it stuck when nothing changes, after one more try', async () => {
    // A page that never goes away, however often it is clicked.
    const t = fakeBridge(snapshot({ scenery: [] }), () => ({}));
    const page = { text: ['Please wait.'], choices: [], canContinue: false };
    t.game.now = { ...t.game.now, npcs: [npc('n1', 'Cook', ['Talk-to'])], dialogue: page };
    const report = await runSkill(player(t), 'talk', { npc: 'Cook' });
    expect(report).toMatchObject({ status: 'stuck' });
    expect(actions(t, 'walk')).toHaveLength(1);
  });
});

describe('describe', () => {
  it('says how much is left to a level', () => {
    const goal = { levels: [{ skill: 'mining', level: 15 }], amounts: [], complete: true };
    const mining = { level: 14, now: 14, xp: 2187 };
    const s = snapshot({ stats: { ...snapshot().stats, mining } });
    expect(describeState(s, { text: 'get 15 mining', parsed: goal })).toMatch(
      /mining 14\/15: 224 xp to go, that is .*13 Tin ore/,
    );
  });

  it('names the ore in rocks, leaves out empty ones, and hides player names', () => {
    const s = snapshot({
      scenery: [
        thing('l1', 'Rocks', ['Mine'], { kind: COPPER }),
        thing('l2', 'Rocks', ['Mine'], { kind: COPPER, steps: 5 }),
        thing('l3', 'Rocks', ['Mine'], { kind: 450 }),
      ],
      dialogue: { text: ['Hello there Bot!'], choices: ['Hi'], canContinue: false },
      messages: [
        { seq: 1, text: 'You swing.' },
        { seq: 2, text: 'You swing.' },
      ],
    });
    const text = describeState(s, null);
    expect(text).toContain('l1 Rocks with Copper ore [Mine] and 1 more (3 steps)');
    expect(text).not.toContain('l3');
    expect(text).toContain('SCREEN dialogue "Hello there someone!" 1. Hi');
    expect(text).toContain('MESSAGES You swing.');
    expect(text).not.toContain('Bot');
    expect(text).toMatch(/CAN GATHER .*Copper ore/);
    expect(text).not.toContain('Iron ore');
  });

  it('names the quests for a skill that no work trains yet', () => {
    const potion = {
      ...{ product: 'Attack potion(3)', skill: 'herblore', level: 3, xp: 25, makes: 1 },
      ...{ materials: [{ item: 'Guam leaf', count: 1 }], tools: [], leaves: [], stations: null },
      ...{ chance: null, how: { use: [] } },
    };
    const world = {
      ...{ recipes: [potion], resources: [], foods: {} },
      quests: ['Ritual', 'Ruse'].map((name) => ({ name, xp: { herblore: 250 } })),
      guides: ['Ritual', 'Ruse'].map((name) => ({
        ...{ name, minutes: 20, requires: { skills: name === 'Ruse' ? { herblore: 31 } : {} } },
      })),
    } as unknown as World;
    const told = 'Quests that do: Ritual (250 xp)';
    const at = (level: number, done: string[] = []) =>
      questsFirst(
        world,
        snapshot({
          stats: { herblore: { level, now: level, xp: 0 } },
          quests: { started: [], done },
        }),
        'herblore',
      );
    expect(at(1)).toMatch(/Nothing .* trains herblore at level 1\. /);
    expect(at(1)?.endsWith(told)).toBe(true);
    expect([at(3), at(1, ['Ritual'])]).toEqual([null, null]);
  });

  it('leaves out messages from before the objective was given', () => {
    const messages = ['Congratulations! Quest complete!', 'You swing.'].map((text, i) => ({
      ...{ seq: i + 1, text },
    }));
    const said = (heard: number) =>
      /MESSAGES (.*)/.exec(
        describeState(snapshot({ messages }), null, [], null, null, new Map(), heard),
      )?.[1];
    expect([said(0), said(1), said(2)]).toEqual([
      'Congratulations! Quest complete! | You swing.',
      'You swing.',
      undefined,
    ]);
  });

  it('says what can be made from what there is', () => {
    const world = {
      ...{ recipes: somethingToMake, foods: { Shrimps: 3, Trout: 7 }, lairs: () => [] },
      shops: () => [],
      ...{ near: () => null, nearestBank: () => null, workplaces: () => [], quests: [] },
      ...{ guides: [], script: () => null },
    } as unknown as World;
    const stats = { ...snapshot().stats, cooking: { level: 1, now: 1, xp: 0 } };
    const s = snapshot({ stats, inventory: [item('i0', 'Raw shrimps')] });
    const goal = { text: 'x', parsed: parseGoal('5 cooking') };
    const text = describeState(s, goal, [], world, { 'Raw shrimps': 408, 'Raw trout': 9 });
    expect(text).toContain('CAN MAKE from what is in BAG and BANK: Shrimps×409 (cooking 30 xp');
    expect(text).toMatch(/xp each, heals 3\)/);
    expect(text).toMatch(/cooking 1\/5: 388 xp to go, that is 13 Shrimps/);
    expect(describeState(s, goal, [], world)).toContain('Shrimps×1 ');
  });

  it('counts what can be made by way of its own materials', () => {
    const recipe = (product: string, materials: string[], more: Partial<Recipe> = {}) =>
      ({
        ...{ product, skill: 'crafting', level: 1, xp: 6, makes: 1, tools: [], how: { use: [] } },
        materials: materials.map((m) => ({ item: m, count: 1 })),
        ...more,
      }) as unknown as Recipe;
    const pot = recipe('Pot', ['Unfired pot']);
    const world = {
      recipes: [
        pot,
        recipe('Unfired pot', ['Soft clay']),
        recipe('Soft clay', ['Clay', 'Bucket of water'], { skill: null }),
        recipe('Bucket of water', ['Bucket'], { skill: null }),
        // Round in a circle.
        recipe('Clay', ['Soft clay']),
      ],
    } as unknown as World;
    const s = snapshot();
    expect(timesFrom(world, s, pot, { Clay: 5, Bucket: 3 })).toBe(3);
    expect(timesFrom(world, s, pot, { Bucket: 3 })).toBe(0);
    expect(workUp(world, s, pot, 'Unfired pot', { Clay: 5, Bucket: 3 })).toMatchObject({
      ...{ recipe: { product: 'Unfired pot' }, times: 3 },
    });
  });

  it('does not take the depth of a cave for a distance', () => {
    const bank = { name: 'Some bank', x: 3000, z: 3360, level: 0 };
    const world = {
      ...{ recipes: [], foods: {}, hits: {}, lairs: () => [], shops: () => [] },
      near: () => ({ name: 'Ice Mountain', x: 3010, z: 3478, level: 0 }),
      nearestBank: () => bank,
      route: () => ({ steps: Array(137).fill(bank), cost: 137, short: 0 }),
      ...{ workplaces: () => [], quests: [], guides: [], script: () => null },
    } as unknown as World;
    const s = snapshot();
    const cave = { ...s, me: { ...s.me, x: 3025, z: 9848 } };
    const text = describeState(cave, null, [], world);
    expect(text).toContain('YOU (3025,9848,0) underground, 30 tiles from Ice Mountain');
    expect(text).toContain('nearest bank: Some bank, 137 steps from here');
    const lost = { ...world, route: () => null } as unknown as World;
    expect(describeState(cave, null, [], lost)).toMatch(/nearest bank: Some bank$/m);
  });

  it('lists what can be gathered, the best places first, and what comes next', () => {
    const site = (item: string, x: number, steps: number, way: number): Workplace => ({
      ...{ item, x, z: 3300, level: 0, count: 5, bank: { name: 'Some bank', steps } },
      ...{ way, attackers: [{ name: 'Mugger', level: 6, often: 0.2 }] },
    });
    const lair = (name: string, hitpoints: number, hit: number, way: number): Lair => ({
      ...{ name, fights: hitpoints, hitpoints, hit, x: 3200, z: 3300, level: 0, count: 5 },
      ...{ bank: { name: 'Some bank', steps: 50 }, way, attackers: [] },
    });
    const leaves = [
      { item: 'Bones', count: 1, share: 1 },
      { item: 'Horn', count: 1, share: 1 },
      { item: 'Coins', count: 5, share: 0.34 },
      { item: 'Rare thing', count: 1, share: 0.01 },
    ];
    const world = {
      near: () => null,
      workplaces: () => [
        site('Copper ore', 3301, 90, 20),
        site('Copper ore', 3302, 20, 150),
        site('Copper ore', 3303, 95, 300),
        site('Iron ore', 3304, 20, 20),
        site('Coal', 3305, 20, 20),
      ],
      lairs: () => [
        lair('Goblin', 5, 1, 50),
        { ...lair('Rat', 2, 0, 20), leaves },
        lair('Bear', 25, 5, 10),
      ],
      value: (item: string) => ({ Horn: 20, Bones: 0, Coins: 1 })[item] ?? null,
      bones: { Bones: 3 },
      recipes: [],
      prayers: {},
    } as unknown as World;
    const text = describeWork(world, snapshot());
    expect(text).toMatch(
      /- Copper ore \(mining, 17.5 xp\): 3302,3300 \(.*; 5 there; 150 steps away; 20 steps from Some bank; ATTACKED BY Mugger lvl6\) · 3301,/,
    );
    expect(text).not.toContain('3303');
    expect(text).toContain('LATER Iron ore from mining 15 (35 xp)');
    expect(text).not.toContain('Coal');
    expect(text).toMatch(
      /FIGHT.*\n- Rat.*, leaves Bones \(3 prayer xp if buried\), Horn \(worth 20 coins\), Coins×5 \(1 in 3\), seldom Rare thing; its drops are worth about 22 coins a kill: .*\n- Goblin lvl5, 5 hitpoints, hits up to 1: 3200,3300/,
    );
    expect(text).not.toContain('Bear');
  });
});

it('names those with the best drops besides those that train best', () => {
  const lair = (name: string, hitpoints: number, item?: string): Lair => ({
    ...{ name, fights: 5, hitpoints, hit: 0, x: 3200, z: 3300, level: 0, count: 5 },
    ...{ bank: { name: 'Some bank', steps: 50 }, way: 10, attackers: [] },
    leaves: item ? [{ item, count: 1, share: 0.5 }] : [],
  });
  const identify = (product: string, share: number) => ({
    ...{ product, share, materials: [{ item: 'Herb', count: 1 }], how: { own: 'Identify' } },
  });
  const world = {
    ...{ near: () => null, foes: {}, wearables: {}, bones: {} },
    lairs: () => [
      ...['Ox', 'Elk', 'Yak'].map((name, i) => lair(name, 30 - i)),
      lair('Bat', 9, 'Coins'),
      ...[lair('Red snail', 8, 'Shell'), lair('Blue snail', 7, 'Shell'), lair('Thug', 9, 'Herb')],
    ],
    recipes: [identify('Guam leaf', 0.5), identify('Ranarr weed', 0.5)],
    value: (item: string) => ({ Shell: 150, 'Guam leaf': 3, 'Ranarr weed': 25 })[item] ?? 1,
  } as unknown as World;
  // The blue snail is killed sooner than the red one, and one of a sort is enough.
  const all = describeFights(world, snapshot(), { trained: 2, looted: 2 });
  expect(all.map((line) => /- (.*) lvl/.exec(line)![1])).toEqual([
    ...['Ox', 'Elk', 'Blue snail', 'Thug'],
  ]);
  // A herb is worth what it may turn out to be.
  expect(all[3]).toMatch(/leaves Herb \(1 in 2\); its drops are worth about 7 coins a kill: /);
});

it('makes room for what the owner gets for a quest before it hands over', async () => {
  const name = 'Pete and the Key';
  const world = {
    foods: { Trout: 7 },
    value: () => 1,
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: {} },
        steps: [{ id: 'key', when: {}, do: { owner: 'Trade for it.' }, done: { has: { Key: 1 } } }],
      }),
    ],
  } as unknown as World;
  const bag = [...Array(27).fill('Rope'), 'Trout'].map((n: string, i) =>
    item(`i${i}`, n, n === 'Trout' ? ['Eat', 'Drop'] : ['Drop']),
  );
  const start = snapshot({ quests: { started: [], done: [] }, inventory: bag });
  const t = fakeBridge(start, (a, s) =>
    a.do === 'interact' ? { inventory: s.inventory.filter((i) => i.id !== a.target) } : {},
  );
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  const end = await runSkill(one, 'quest_step', { quest: name, food: null });
  expect(end.waits).toMatchObject({ step: 'key' });
  expect(one.now!.inventory.map((i) => i.name)).toEqual(Array(27).fill('Rope'));
});

it('hears what is said after a quest step was broken off', async () => {
  const name = 'Pete and the Cart';
  const world = {
    ...{ foods: {}, value: () => 1, script: () => null },
    ...{ nearestBank: () => null, route: () => null, stacks: () => false },
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: {} },
        steps: [{ id: 'cart', when: { unheard: ['off it goes'] }, do: { owner: 'Push it.' } }],
      }),
    ],
  } as unknown as World;
  const text = ['And off it goes!'];
  const t = fakeBridge(snapshot({ quests: { started: [], done: [] } }), () => ({
    dialogue: { kind: 'message', name: null, text, choices: [], canContinue: true },
  }));
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  await runSkill(one, 'quest_step', { quest: name, food: null });
  await one.do({ do: 'close' }, () => 'Closed.');
  await one.next();
  expect(one.quests.get('pete')?.heard).toEqual(['off it goes']);
});

it('wears what a quest had put on for no longer than that takes', async () => {
  const name = 'Pete and the Sheep dog';
  const world = {
    ...{ foods: {}, value: () => 1, script: () => null, wearables },
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: {} },
        steps: [{ id: 'prod', when: {}, do: { wear: 'Prod' } }],
      }),
    ],
  } as unknown as World;
  const t = fakeBridge(
    snapshot({
      ...{ quests: { started: [], done: [name] }, worn: [item('w3', 'Prod', ['Remove'])] },
      inventory: [item('i1', 'Bronze sword', ['Wield'])],
    }),
    (a) => (a.do === 'interact' ? { inventory: [], worn: [item('w3', 'Bronze sword')] } : {}),
  );
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  for (const thing of ['Prod', 'Monkey charm']) one.meant.add(thing);
  const end = await runSkill(one, 'quest_step', { quest: name, food: null });
  expect(end.reason).toMatch(/is complete/);
  expect([...one.meant]).toEqual(['Monkey charm']);
  await runSkill(one, 'wait', { limit_seconds: 0, condition: '' });
  expect(t.game.now.worn.map((i) => i.name)).toEqual(['Bronze sword']);
});

it('beats whoever keeps it from reading the journal, and else says who that is', async () => {
  const name = 'Pete and the Orb';
  const text = 'Pete wants his orb back from the thieves in the north.';
  const world = {
    ...nowhere,
    ...{ foods: {}, value: () => 1, script: () => null, hits: {}, foes: {}, wearables: {} },
    ...{ nearestBank: () => null, route: () => null, stacks: () => false },
    quests: [
      {
        ...{ key: 'pete', name, complete: 2, items: {}, xp: {} },
        stages: [{ at: 1, texts: [text] }],
      },
    ],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: {} },
        steps: [{ id: 'orb', when: { stage: 1 }, do: { owner: 'Get the orb.' } }],
      }),
    ],
  } as unknown as World;
  const go = async (isBeatable: boolean) => {
    const thief = npc('n1', 'Thief', ['Attack'], { level: 3, target: 'me', steps: 1 });
    const button = { component: 7, kind: 'press' as const, text: name, sets: null };
    const page = { component: 9, design: false, text: [text], buttons: [], items: [] };
    const t = fakeBridge(
      snapshot({
        ...{ quests: { started: [name], done: [] }, npcs: [thief] },
        side: { component: 3, design: false, text: [], buttons: [button], items: [] },
      }),
      (a, s) => {
        if (a.do === 'close') return { window: null };
        // Every blow closes it at once.
        if (a.do === 'press') return s.npcs.length > 0 ? {} : { window: page };
        if (a.do !== 'interact' || !isBeatable) return {};
        return { npcs: [], ...gained(s, 'attack', 9) };
      },
      ({ tick, stats }) => ({
        stats: { ...stats, hitpoints: { level: 10, now: 9, xp: 1154 + tick } },
      }),
    );
    const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    return runSkill(one, 'quest_step', { quest: name, food: null });
  };
  expect((await go(true)).waits).toMatchObject({ step: 'orb' });
  expect((await go(false)).reason).toMatch(/because Thief, level 3, attacks/);
});

/** A world in which nothing can be had anywhere. */
const nowhere = {
  ...{ stations: () => [], workplaces: () => [], marks: () => [], lairs: () => [] },
  ...{ finds: [], nearest: () => [], leftBy: () => null },
};

it('says so when what the game gives only once is gone', async () => {
  const name = 'Pete and the Pouch';
  const world = {
    ...nowhere,
    ...{ foods: {}, value: () => 1, script: () => null },
    ...{ nearestBank: () => ({}), route: () => null, stacks: () => false },
    ...{ shops: () => [], recipes: [] },
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: {} },
        once: { Pouch: 'Pete gives it' },
        steps: [
          { id: 'fill', when: {}, needs: { Pouch: 1, Egg: 1 }, do: { use: 'Egg', on: 'Pouch' } },
        ],
      }),
    ],
  } as unknown as World;
  const reason = async (...bag: string[]) => {
    const inventory = bag.map((n, i) => item(`i${i}`, n));
    const start = snapshot({ quests: { started: [], done: [] }, inventory });
    const t = fakeBridge(start, () => ({}));
    const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    one.bank = {};
    return (await runSkill(one, 'quest_step', { quest: name, food: null })).reason;
  };
  expect(await reason('Egg')).toContain(
    'The game gives Pouch only once: Pete gives it. If it is lost, there is no way to get another, and Pete and the Pouch cannot be finished.',
  );
  expect(await reason('Pouch')).not.toContain('only once');
});

it('eats and starts to run before a step in which there is no time for it', async () => {
  const name = 'Pete and the Bolts';
  const world = {
    ...{ foods: { Trout: 7 }, value: () => 1, script: () => null },
    ...{ nearestBank: () => null, route: () => null, stacks: () => false },
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: {} },
        steps: [{ id: 'well', when: {}, rested: true, do: { use: 'Doll', on: 'Well' } }],
      }),
    ],
  } as unknown as World;
  const run = { component: 153, kind: 'select' as const, text: 'Run' };
  const buttons = [{ ...run, sets: { variable: 173, value: 1 } }];
  const s0 = snapshot();
  const start = snapshot({
    ...{ quests: { started: [], done: [] }, openTabs: ['inventory', 'controls'] },
    me: { ...s0.me, running: false, energy: 12 },
    side: { component: 147, design: false, text: [], buttons, items: [] },
    inventory: [item('i1', 'Doll'), ...['i2', 'i3', 'i4'].map((i) => item(i, 'Trout', ['Eat']))],
    stats: { ...s0.stats, hitpoints: { now: 5, level: 20, xp: 5000 } },
    scenery: [thing('l1', 'Well', [])],
  });
  const t = fakeBridge(start, (a, s) => {
    if (a.do === 'press') return { me: { ...s.me, running: true } };
    if (a.do !== 'interact') return {};
    const { hitpoints } = s.stats;
    return {
      inventory: s.inventory.filter((i) => i.id !== a.target),
      stats: { ...s.stats, hitpoints: { ...hitpoints!, now: hitpoints!.now + 7 } },
    };
  });
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  await runSkill(one, 'quest_step', { quest: name, food: null });
  // The third meal would be wasted.
  const done = t.actions.filter((a) => a.do !== 'tab').map((a) => a.do);
  expect(done.slice(0, 4)).toEqual(['interact', 'interact', 'press', 'use']);
});

it('says why a fight of a quest was lost, and once more before it would lose it again', async () => {
  const name = 'Pete and the Titan';
  const titan = npc('n1', 'Titan', ['Attack'], { level: 60, steps: 1 });
  const world = {
    ...{ foods: { Trout: 7 }, value: () => 1, recipes: [], hits: {}, script: () => null },
    ...{ nearestBank: () => null, foes: { Titan: { 60: { hitpoints: 100, hit: 9 } } } },
    snags: () => [{ x: 1, z: 1, level: 0 }],
    ...{ route: () => null, stacks: () => false, around: () => null },
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: { combat: 70, food: 12 } },
        steps: [{ id: 'titan', when: {}, do: { kill: 'Titan' } }],
      }),
    ],
  } as unknown as World;
  const start = snapshot({ quests: { started: [], done: [] }, npcs: [titan] });
  const t = fakeBridge(start, (a, s) => {
    if (a.do === 'walk') return { ...at(s, a.x, a.z), npcs: [titan] };
    if (a.do !== 'interact') return {};
    const { hitpoints } = s.stats;
    return {
      npcs: [{ ...titan, target: 'me', health: 0.5 }],
      stats: { ...s.stats, hitpoints: { ...hitpoints!, now: 2 } },
    };
  });
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  one.bank = { Trout: 3 };
  const go = async () => (await runSkill(one, 'quest_step', { quest: name, food: null })).reason;
  expect(await go()).toMatch(
    /^Ran away from Titan, .*Titan has 100 hitpoints, of which about 50 were left, and hits up to 9\. There is a place for flinching near it: .*\. FOOD in the bag: none · in the bank: Trout×3/,
  );
  expect(await go()).toMatch(
    /^Kill Titan: NOT STARTED YET: .* nothing to eat .* from combat level 70 \(now \d+\), with meals that heal 12 or more/,
  );
  // The model may have its reasons.
  t.game.now = { ...start, tick: t.game.now.tick };
  expect(await go()).toMatch(/^Ran away from Titan/);
});

it('says once before a quest what in the bank keeps the spells of its enemy off better', async () => {
  const name = 'Pete and the Wizard';
  const spells = { how: 'magic', against: 'magic', roll: 5000, most: 9 };
  const guard = { ...{ defence: 1, wits: 1, stab: 0, slash: 0, crush: 0 }, range: 0, magic: 0 };
  const world = {
    ...{ foods: {}, value: () => 1, recipes: [], hits: {}, script: () => null, wearables },
    ...{ nearestBank: () => null, route: () => null, stacks: () => false, around: () => null },
    foes: { Wizard: { 60: { hitpoints: 100, hit: 9, guard, attacks: [spells] } } },
    ...{ find: () => null, lairs: () => [], prayers: {}, snags: () => [] },
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: {} },
        steps: [{ id: 'wizard', when: {}, do: { kill: 'Wizard' } }],
      }),
    ],
  } as unknown as World;
  const stats = Object.fromEntries(
    ['defence', 'ranged'].map((skill) => [skill, { level: 60, now: 60, xp: 0 }]),
  );
  const worn = [item('w4', 'Rune platebody')];
  const start = snapshot({ quests: { started: [], done: [] }, worn, stats });
  const t = fakeBridge(start, () => ({}));
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  one.bank = { 'Dragonhide body': 1 };
  await one.state();
  const go = async () => (await runSkill(one, 'quest_step', { quest: name, food: null })).reason;
  expect(await go()).toMatch(
    /NOT STARTED YET: .* casts spells, .*body \(now Rune platebody, \d+% .*\): Dragonhide body from the bank, \d+%/,
  );
  expect(await go()).not.toContain('NOT STARTED YET');
});

it('says once that the weapon and armour are missing with which a quest goes well', async () => {
  const name = 'Pete and the Giant';
  const world = {
    ...{ foods: {}, value: () => 1, recipes: [], hits: {}, script: () => null, foes: {} },
    ...{ nearestBank: () => null, route: () => null, stacks: () => false, around: () => null },
    find: () => null,
    isArms: (n: string) => /sword|body/.test(n),
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: { gear: 'Adamant' } },
        steps: [{ id: 'giant', when: {}, danger: true, do: { interact: 'Lever', option: 'Pull' } }],
      }),
    ],
  } as unknown as World;
  const adamant = [item('w0', 'Adamant longsword'), item('w1', 'Adamant platebody')];
  const quests = { started: [], done: [] };
  const t = fakeBridge(snapshot({ quests, worn: adamant }), () => ({}));
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  one.bank = { 'Rune longsword': 1, Rope: 2 };
  await one.state();
  const go = async () => {
    await one.next();
    return (await runSkill(one, 'quest_step', { quest: name, food: null })).reason;
  };
  expect(await go()).not.toContain('NOT STARTED YET');
  // It has died, and picked up what was at hand.
  t.game.now = { ...t.game.now, worn: [item('w0', 'Iron longsword')] };
  expect(await go()).toMatch(
    /NOT STARTED YET: .* of Adamant, or better\. The character lacks a weapon and body armour of that kind\. Worn: Iron longsword\. In the bag: nothing\. In the bank: Rune longsword\./,
  );
  // The model may want to go on like that.
  expect(await go()).not.toContain('NOT STARTED YET');
  // After the next death things are different again.
  t.game.now = { ...t.game.now, worn: [] };
  expect(await go()).toContain('Worn: nothing.');
});

it('brings what it had fetched back to the bank, if a step needs the room', async () => {
  const name = 'Pete and the Crates';
  const world = {
    ...nowhere,
    ...{ foods: {}, value: () => 1, recipes: [], hits: {}, script: () => null, foes: {} },
    ...{ nearestBank: () => null, route: () => null, stacks: () => false, around: () => null },
    shops: () => [],
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: {} },
        items: [{ item: 'Rope', count: 27, how: 'a shop' }],
        steps: [
          {
            id: 'crate',
            when: { lacks: ['Egg'] },
            room: 5,
            do: { interact: 'Crate', option: 'Open' },
          },
          { id: 'tie', when: {}, needs: { Rope: 27 }, do: { use: 'Rope', on: 'Crate' } },
        ],
      }),
    ],
  } as unknown as World;
  const out = ['Withdraw 1', 'Withdraw All'];
  const ropes = Array.from({ length: 27 }, (_, i) => item(`i${i}`, 'Rope'));
  const window = {
    ...{ component: 1, design: false, text: ['The Bank of RuneScape'], buttons: [] },
    items: [item('b0', 'Coins', out)],
  };
  const side = {
    ...{ component: 2, design: false, text: [], buttons: [] },
    items: ropes.map((r, i) => item(`s${i}`, r.name, ['Deposit 1', 'Deposit All'])),
  };
  const t = fakeBridge(
    snapshot({
      quests: { started: [], done: [] },
      inventory: ropes,
      scenery: [
        thing('l1', 'Bank booth', ['Use', 'Use-quickly'], { steps: 1 }),
        thing('l2', 'Crate', ['Open'], { steps: 1 }),
      ],
    }),
    (a) => {
      if (a.do === 'close') return { window: null, side: null };
      if (a.do !== 'interact') return {};
      if (a.target === 'l1') return { window, side };
      if (a.option === 'Deposit All') return { inventory: [], side: { ...side, items: [] } };
      return a.target === 'l2' ? { inventory: [item('i0', 'Egg')] } : {};
    },
  );
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  await runSkill(one, 'quest_step', { quest: name, food: null });
  const options = t.actions.flatMap((a) => ('option' in a ? [a.option] : []));
  expect(options.slice(0, 3)).toEqual(['Use-quickly', 'Deposit All', 'Open']);
});

it('puts what is of no use for the quest into the bank if the bag is too full for a step', async () => {
  const name = 'Pete and the Sheep';
  let isOverseas = false;
  const world = {
    ...unshelved,
    ...{ foods: {}, value: () => 1, recipes: [], hits: {}, script: () => null, foes: {} },
    // Overseas, only who can pay the fare gets to it.
    nearestBank: (_: Spot, { items }: Traveller) =>
      isOverseas && !items['Coins'] ? null : { name: 'Bank', x: 3100, z: 3100, level: 0 },
    ...{
      route: () => ({ steps: [{ x: 3100, z: 3101, level: 0 }], cost: 40, short: 0 }),
      stacks: () => false,
      around: () => null,
      reaches: () => true,
    },
    find: () => null,
    missing: () => null,
    isArms: () => false,
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: {} },
        steps: [
          {
            ...{ id: 'shear', when: {}, do: { use: 'Shears', on: 'Sheep' } },
            done: { has: { Wool: 20 } },
          },
        ],
      }),
    ],
  } as unknown as World;
  const names = ['Shears', 'Bronze axe', ...Array.from({ length: 12 }, () => 'Logs')];
  const bag = (all: string[]) => all.map((n, i) => item(`i${i}`, n));
  const window = {
    ...{ component: 1, design: false, text: ['The Bank of RuneScape'], buttons: [] },
    items: [item('b0', 'Coins', ['Withdraw 1'])],
  };
  const side = (all: string[]) => ({
    ...{ component: 2, design: false, text: [], buttons: [] },
    items: all.map((n, i) => item(`s${i}`, n, ['Deposit 1', 'Deposit All'])),
  });
  const booth = thing('l1', 'Bank booth', ['Use', 'Use-quickly'], { steps: 40 });
  const play = async (held: string[], isOpen = true) => {
    const t = fakeBridge(
      snapshot({
        quests: { started: [], done: [] },
        // The bank is some way off.
        me: { ...snapshot().me, x: 3100, z: 3140 },
        ...{ inventory: bag(held), scenery: isOpen ? [{ ...booth, x: 3100, z: 3100 }] : [] },
      }),
      (a, s) => {
        if (a.do === 'close') return { window: null, side: null };
        if (a.do === 'walk') {
          const scenery = s.scenery.map((l) => ({ ...l, steps: 1 }));
          return { me: { ...s.me, x: a.x, z: a.z }, scenery };
        }
        if (a.do !== 'interact') return {};
        if (a.target === 'l1') return { window, side: side(s.inventory.map((i) => i.name)) };
        if (a.option !== 'Deposit All') return {};
        const gone = s.side!.items.find((i) => i.id === a.target)!.name;
        const kept = s.inventory.map((i) => i.name).filter((n) => n !== gone);
        return { inventory: bag(kept), side: side(kept) };
      },
    );
    const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    one.bank = {};
    const { reason } = await runSkill(one, 'quest_step', { quest: name, food: null });
    if (!isOpen) return reason;
    return t.game.now.inventory.map((i) => i.name);
  };
  expect(await play(names)).toEqual(['Shears']);
  // Here it all fits, so there is no need to go to the bank.
  expect(await play(['Shears', 'Bronze axe'])).toEqual(['Shears', 'Bronze axe']);
  // Without a way to the bank, it goes on with the step all the same.
  expect(await play(names, false)).toMatch(/Sheep/);
  // The coins for a ship may be all that there is for the quest.
  isOverseas = true;
  const rich = [...names, 'Coins'];
  expect(await play(rich)).toEqual(rich);
});

it('leaves weapons and armour in the bank, but not the clothes that the step takes', async () => {
  const name = 'Pete in the Mine';
  let bank: object | null = { name: 'Bank', x: 3100, z: 3100, level: 0 };
  const world = {
    ...unshelved,
    ...{ foods: {}, value: () => 1, recipes: [], hits: {}, script: () => null, foes: {} },
    ...{ nearestBank: () => bank, route: () => null, stacks: () => false, around: () => null },
    isArms: () => true,
    quests: [{ ...{ key: 'pete', name, complete: 2, items: {}, xp: {} }, stages: [] }],
    guides: [
      guideSchema.parse({
        ...{ id: 'pete', name, minutes: 5, requires: {} },
        steps: [
          {
            ...{ id: 'mine', when: { has: { 'Slave boots': 1 } }, needs: { 'Desert boots': 1 } },
            ...{ arms: 'none', do: { interact: 'Crate', option: 'Open' } },
          },
        ],
      }),
    ],
  } as unknown as World;
  const names = ['Slave boots', 'Dagger', 'Desert boots'];
  const both = ['Deposit 1', 'Deposit All'];
  const window = {
    ...{ component: 1, design: false, text: ['The Bank of RuneScape'], buttons: [] },
    items: [item('b0', 'Coins', ['Withdraw 1'])],
  };
  const side = {
    ...{ component: 2, design: false, text: [], buttons: [] },
    items: names.map((n, i) => item(`s${i}`, n, both)),
  };
  const without = <T extends { name: string }>(all: T[]) => all.filter((i) => i.name !== 'Dagger');
  const t = fakeBridge(
    snapshot({
      quests: { started: [], done: [] },
      inventory: names.map((n, i) => item(`i${i}`, n)),
      scenery: [
        thing('l1', 'Bank booth', ['Use', 'Use-quickly'], { steps: 1 }),
        thing('l2', 'Crate', ['Open'], { steps: 1 }),
      ],
    }),
    (a, s) => {
      if (a.do === 'close') return { window: null, side: null };
      if (a.do !== 'interact') return {};
      if (a.option === 'Remove') return { worn: [], inventory: [...s.inventory, ...s.worn] };
      if (a.target === 'l1') return { window, side };
      if (a.option !== 'Deposit All') return {};
      return { inventory: without(s.inventory), side: { ...side, items: without(side.items) } };
    },
  );
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  await runSkill(one, 'quest_step', { quest: name, food: null });
  const taken = t.actions.flatMap((a) => ('option' in a && 'target' in a ? [a.target] : []));
  expect(taken.slice(0, 3)).toEqual(['l1', 's1', 'l2']);

  // In a cell without a way to a bank, it is enough that nothing is worn.
  bank = null;
  const before = t.actions.length;
  t.game.now = { ...t.game.now, worn: [item('w3', 'Dagger', ['Remove'])] };
  await one.next();
  await runSkill(one, 'quest_step', { quest: name, food: null });
  const next = t.actions.slice(before).flatMap((a) => ('target' in a ? [a.target] : []));
  expect(next.slice(0, 2)).toEqual(['w3', 'l2']);
});

describe('wearing things', () => {
  it('is over once they are worn or refused, even while somebody attacks', async () => {
    const [hat, crown] = [item('i1', 'Hat', ['Wear']), item('i2', 'Crown', ['Wear'])];
    // Out of reach, or the character would fight it or run from it first.
    const archer = npc('n1', 'Archer', ['Attack'], { target: 'me', level: 43, steps: null });
    const t = fakeBridge(
      snapshot({ npcs: [archer], inventory: [hat, crown] }),
      (a) => ('target' in a && a.target === 'i1' ? { inventory: [crown], worn: [hat] } : {}),
      // It hits back all the time.
      (s) => ({ me: { ...s.me, animating: true } }),
    );
    const { tick } = t.game.now;
    expect(await runSkill(player(t), 'equip', { items: ['Hat'] })).toMatchObject({
      status: 'done',
      reason: 'Wearing: Hat.',
    });
    expect(await runSkill(player(t), 'equip', { items: ['Crown'] })).toMatchObject({
      status: 'blocked',
    });
    expect(t.game.now.tick - tick).toBeLessThan(20);
  });
});
