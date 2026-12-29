import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  learnHits,
  learnHunters,
  learnRecipes,
  learnResources,
  LiveCheck,
  Player,
  runSkill,
} from '@harness/core';
import { Atlas, buildKnowledge, filesFrom, Library, openContent } from '@harness/knowledge';
import { fillUp } from '../../core/src/skills/prayer.ts';
import { Surplus } from '../../core/src/surplus.ts';
import { traveller } from '../../core/src/whereabouts.ts';
import { files } from '../../knowledge/test/world.ts';
import { guideSchema, type Attack, type Foe } from '@harness/protocol';
import { Game, Land, type GameOptions } from '../src/index.ts';
import { Tables } from '../src/tables.ts';

const at = (x: number, z: number, level = 0) => ({ x, z, level });
const HOME = at(3205, 3205);
let dir: string;
let atlas: Atlas;
let land: Land;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sim-'));
  const file = path.join(dir, 'knowledge.sqlite');
  buildKnowledge(files, file, 'test');
  atlas = new Atlas(file);
  learnResources(atlas.resources);
  learnRecipes(atlas.recipes);
  learnHunters(atlas.hunters);
  learnHits(atlas.hits);
  land = new Land(files);
});
afterAll(() => {
  atlas.close();
  rmSync(dir, { recursive: true });
});

function play(options: Partial<GameOptions> = {}) {
  // The same luck each time.
  let n = 77;
  const random = () => (n = (n * 16807) % 2147483647) / 2147483647;
  const game = new Game(land, { start: HOME, danger: false, openDoors: 0, random, ...options });
  const player = new Player(game, new AbortController().signal, undefined, () => atlas);
  const run = (skill: string, args: object) => runSkill(player, skill, args);
  return { game, player, run };
}

/** The same world without an altar in it. */
const farFromAltars = new Proxy({} as Atlas, {
  get(_, key) {
    if (key === 'stations') return () => [];
    const value = Reflect.get(atlas, key, atlas) as unknown;
    return typeof value === 'function' ? (value.bind(atlas) as unknown) : value;
  },
});

describe('the simulated game', () => {
  it('leaves what looks alike as what it is where somebody dies', () => {
    const { game } = play();
    for (let i = 0; i < 4; i++) game.give('Herb', 1, 'unidentified_tarromin');
    game.die(1);
    expect(game.bag.map((b) => b.key)).toEqual(['unidentified_tarromin']);
    expect(game.loot.map((b) => b.key)).toEqual(Array(3).fill('unidentified_tarromin'));
  });

  it('identifies the herbs that the level is high enough for', async () => {
    const { game, player, run } = play({ levels: { herblore: 5 } });
    for (const key of ['unidentified_tarromin', 'unidentified_guam', 'unidentified_guam']) {
      game.give('Herb', 1, key);
    }
    const end = await run('make', { product: 'Guam leaf', amount: null, level: null, area: null });
    expect(end.reason).toMatch(/^Identified 2 Herb: Guam leaf×2\. .*higher level of herblore/);
    expect(player.now!.inventory.map((i) => i.name).sort()).toEqual([
      ...['Guam leaf', 'Guam leaf', 'Herb'],
    ]);
  });

  it('shoots from afar with a bow, as long as there are arrows', async () => {
    const more = `
[bow]
name=Bow
wearpos=righthand
category=weapon_bow
param=attackrange,7
param=rangeattack,60
[arrow]
name=Arrow
wearpos=quiver
stackable=yes
category=arrows
param=rangebonus,7`;
    const armed = new Land({
      list: (folder) => [...files.list(folder), ...(folder === 'scripts' ? ['bow.obj'] : [])],
      read: (folder, file) => (file === 'bow.obj' ? more : files.read(folder, file)),
    });
    const game = new Game(armed, {
      ...{ start: at(3225, 3226), danger: false, openDoors: 0, random: () => 0.4 },
      items: ['Bow', 'Arrow', 'Arrow'],
    });
    for (const { id } of [...game.look().inventory].reverse()) {
      await game.act({ do: 'interact', target: id, option: 'Wield' });
    }
    expect(game.look().worn.map((i) => [i.name, i.count])).toEqual([
      ['Arrow', 2],
      ['Bow', 1],
    ]);
    const start = game.me;
    const ogre = game.look().npcs.find((n) => n.name === 'Ogre')!;
    const gap = Math.max(Math.abs(ogre.x - start.x), Math.abs(ogre.z - start.z));
    expect(gap).toBeGreaterThan(1);
    await game.act({ do: 'interact', target: ogre.id, option: 'Attack' });
    for (let i = 0; i < 30; i++) await game.snapshot();
    const said = game.look().messages.map((m) => m.text);
    expect(said).toContain('There is no ammo left in your quiver.');
    expect(game.me).toEqual(start);
    expect(game.look().worn.map((i) => i.name)).toEqual(['Bow']);
  });

  it('gives creatures a hitpoint back now and then', async () => {
    const { game } = play({ start: at(3225, 3226) });
    for (const skill of ['attack', 'strength']) game.gain(skill, 1_000_000);
    const ogre = () => game.look().npcs.find((n) => n.name === 'Ogre')!;
    await game.act({ do: 'interact', target: ogre().id, option: 'Attack' });
    for (let i = 0; i < 50 && ogre().health === null; i++) game.step();
    await game.act({ do: 'walk', x: 3225, z: 3222, near: true });
    const before = ogre().health!;
    for (let i = 0; i < 100; i++) game.step();
    // It has 60 in all.
    expect(ogre().health! - before).toBeCloseTo(1 / 60);
  });

  it('stops at walls and lets through at doors', async () => {
    // Nobody else opens a door with this luck.
    const { game, run } = play({ random: () => 0.5 });
    const report = await run('travel', { place: '3240,3205,0' });
    expect(report.status).toBe('done');
    expect(game.me.x).toBeGreaterThan(3230);
    expect(game.counts.doors).toBeGreaterThan(0);
  });

  it('goes up ladders and down trapdoors', async () => {
    const up = play();
    expect((await up.run('travel', { place: '3213,3212,1' })).status).toBe('done');
    expect(up.game.me.level).toBe(1);
    const down = play();
    expect((await down.run('travel', { place: '3222,9620,0' })).status).toBe('done');
    expect(down.game.me.z).toBeGreaterThan(9600);
  });

  it('takes the fare for a ship, and nobody without it', async () => {
    const island = { place: '2976,3168,0' };
    const rich = play({ coins: 40 });
    const report = await rich.run('travel', { place: '2956,3143,1' });
    expect(report).toMatchObject({ status: 'done', items: { Coins: -30 } });
    expect(rich.game.counts.ships).toBe(1);
    const poor = play({ coins: 10 });
    expect((await poor.run('travel', island)).status).toBe('blocked');
    expect(poor.game.has('Coins')).toBe(10);
  });

  it('flies with the gnomes, for those whom they trust', async () => {
    const field = { place: '2974,3166,0' };
    const friend = play({ quests: ['The Grand Tree'] });
    expect(await friend.run('travel', field)).toMatchObject({ status: 'done' });
    const stranger = await play().run('travel', field);
    expect(stranger.reason).toMatch(/takes the quest "The Grand Tree" done/);
  });

  it('kills, and leaves on the ground what is lost', async () => {
    const { game } = play({
      start: at(3225, 3231),
      danger: true,
      items: ['Pot', 'Bucket', 'Oak logs', 'Bread', 'Bones'],
    });
    for (let i = 0; i < 400 && game.deaths === 0; i++) game.step();
    expect(game.deaths).toBe(1);
    expect(game.damage['Ogre']).toBeGreaterThanOrEqual(10);
    expect(game.bag).toHaveLength(3);
    expect(game.bag[0]!.name).toBe('Oak logs');
    expect(game.loot).toHaveLength(2);
  });

  it('piles up what stacks, and nothing else', () => {
    const { game } = play();
    for (const name of ['Bronze arrow', 'Bones', 'Bronze arrow', 'Bones']) game.drop(name, 2);
    const piles = game.loot.map(({ name, count }) => `${count} ${name}`);
    expect(piles).toEqual(['4 Bronze arrow', '2 Bones', '2 Bones']);
  });

  it('keeps things in the bank', async () => {
    const { game, run } = play({ start: at(3248, 3248), items: ['Pot', 'Pot', 'Bucket'] });
    const withdraw = [{ item: 'Coins', amount: 7 }];
    const report = await run('bank', { deposit: 'all', withdraw });
    expect(report.status).toBe('done');
    expect([game.has('Pot'), game.has('Coins')]).toEqual([0, 7]);
    expect(Object.fromEntries(game.bank)).toEqual({ Coins: 18, Pot: 2, Bucket: 1 });
  });

  describe('a tidy bank', () => {
    const [MESS, TIDY] = [
      ['Raw shrimps', 'Oak logs', 'Shrimps', 'Hammer', 'Bronze arrow', 'Law rune', 'Shortbow'],
      ['Coins', 'Bronze arrow', 'Shrimps', 'Shortbow', 'Hammer', 'Raw shrimps'],
    ];
    const nothing = { deposit: 'none', withdraw: [] };
    /** Counts the drags, and what the bank shows from slot to slot. */
    function banker(options: Partial<GameOptions> = {}) {
      const t = play({ start: at(3248, 3248), ...options });
      const act = t.game.act.bind(t.game);
      let drags = 0;
      t.game.act = (a) => {
        if (a.do === 'move') drags++;
        return act(a);
      };
      const order = async () => {
        await act({ do: 'interact', target: t.game.look().scenery[0]!.id, option: 'Use-quickly' });
        return t.game.look().window?.items.map((i) => i.name) ?? [];
      };
      return { ...t, order, drags: () => drags };
    }
    const places = (names: string[]) => names.map((name) => atlas.shelved(name)!.place);

    it('is put in order on the first visit, and costs nothing after that', async () => {
      const t = banker();
      for (const name of MESS!) t.game.bank.set(name, 3);
      let shown: string[] = [];
      const look = t.game.look.bind(t.game);
      t.game.look = () => {
        const s = look();
        if (s.window) shown = s.window.items.map((i) => i.name);
        return s;
      };
      expect(await t.run('bank', nothing)).toMatchObject({ status: 'done' });
      expect(shown).toHaveLength(8);
      expect(places(shown)).toEqual(places(shown).toSorted((a, b) => a - b));
      expect(shown.filter((name) => TIDY!.includes(name))).toEqual(TIDY);
      const first = t.drags();
      expect(first).toBeGreaterThan(0);
      await t.run('bank', nothing);
      expect(t.drags()).toBe(first);
      // What is new comes last, and takes one drag to its place. What was taken out is no trouble.
      await t.run('bank', { deposit: 'none', withdraw: [{ item: 'Shrimps', amount: null }] });
      await t.run('bank', { deposit: 'all', withdraw: [] });
      expect(t.drags()).toBe(first + 1);
      expect(places(shown)).toEqual(places(shown).toSorted((a, b) => a - b));
      expect(Object.fromEntries(t.game.bank)).toMatchObject({ Coins: 25, Shrimps: 3, Hammer: 3 });
    });

    it('has nothing in it that nobody needs, nor has the bag', async () => {
      const t = banker({ items: ['Burnt shrimp', 'Hammer', 'Burnt shrimp'] });
      t.game.bank.set('Burnt shrimp', 40);
      t.game.bank.set('Bones', 2);
      const report = await t.run('bank', {
        deposit: 'all',
        withdraw: [{ item: 'Bones', amount: 1 }],
      });
      expect(report.status).toBe('done');
      expect(report.reason).toContain('Threw away what is of no use any more: 42 Burnt shrimp.');
      expect(Object.fromEntries(t.game.bank)).toEqual({ Coins: 25, Hammer: 1, Bones: 1 });
      // It came as an item, though the bank had given notes before.
      expect(t.game.bag.map((i) => i.name)).toEqual(['Bones']);
    });

    it('drops it before other work too, but not what is still asked for', async () => {
      const t = play({ items: ['Burnt shrimp', 'Hammer'] });
      const go = { place: '3207,3205,0' };
      t.player.needs = { 'Burnt shrimp': 1 };
      await t.run('travel', go);
      expect(t.game.has('Burnt shrimp')).toBe(1);
      t.player.needs = {};
      await t.run('travel', { place: '3205,3205,0' });
      expect([t.game.has('Burnt shrimp'), t.game.has('Hammer')]).toEqual([0, 1]);
    });

    it('keeps what a finished quest has used, unless its guide says that it is spent', async () => {
      // Such as a greegree, which is still the way back to where it was used.
      const [quest] = atlas.quests;
      const own = guideSchema.parse({
        ...{ id: quest!.key, name: quest!.name, minutes: 1, requires: {} },
        items: [{ item: 'Statue', count: 1, how: 'x' }],
        steps: [{ id: 'go', when: {}, do: { go: true, at: '3210,3210,0' } }],
      });
      const world = new Atlas(path.join(dir, 'knowledge.sqlite'), [own]);
      const quests = [quest!.name];
      const { game } = play({ start: at(3248, 3248), items: ['Statue'], quests });
      const player = new Player(game, new AbortController().signal, undefined, () => world);
      await runSkill(player, 'bank', { deposit: 'all', withdraw: [] });
      expect(game.bank.get('Statue')).toBe(1);
      world.close();
    });

    it('keeps what a quest leaves behind until it is done, and until no other needs it', async () => {
      const [quest] = atlas.quests;
      const guide = (id: string, name: string, more: object) =>
        guideSchema.parse({
          ...{ id, name, minutes: 1, requires: {} },
          steps: [{ id: 'go', when: {}, do: { go: true, at: '3210,3210,0' } }],
          ...more,
        });
      const own = guide(quest!.key, quest!.name, { spent: ['Statue', 'Hammer'] });
      const other = guide('other', 'Another Tale', {
        items: [{ item: 'Hammer', count: 1, how: 'x' }],
      });
      const world = new Atlas(path.join(dir, 'knowledge.sqlite'), [own, other]);
      for (const quests of [[], [quest!.name]]) {
        const { game } = play({ start: at(3248, 3248), items: ['Statue', 'Hammer'], quests });
        const player = new Player(game, new AbortController().signal, undefined, () => world);
        await runSkill(player, 'bank', { deposit: 'all', withdraw: [] });
        expect(game.bank.get('Statue')).toBe(quests.length > 0 ? undefined : 1);
        expect(game.bank.get('Hammer')).toBe(1);
      }
      world.close();
    });
  });

  it('puts all herbs in the bank and gets them back, though they are of several kinds', async () => {
    const { game, player, run } = play({ start: at(3248, 3248), levels: { herblore: 20 } });
    for (const n of [1, 2, 3, 4, 5]) {
      game.give('Herb', 1, n > 2 ? 'unidentified_tarromin' : 'unidentified_guam');
    }
    const stored = await run('bank', { deposit: 'all', withdraw: [] });
    expect([stored.status, game.has('Herb'), game.bank.get('Herb')]).toEqual(['done', 0, 5]);
    expect(player.bank).toMatchObject({ Herb: 5 });
    await run('bank', { deposit: 'none', withdraw: [{ item: 'Herb', amount: 4 }] });
    expect([game.has('Herb'), player.bank!['Herb']]).toEqual([4, 1]);
    const end = await run('make', { product: 'Herb', amount: null, level: null, area: null });
    expect(end.reason).toMatch(/^Identified 5 Herb: (Guam leaf×2, Tarromin×3|Tarromin×3, Guam)/);
  });

  it('sells and buys in shops, with what is in the bank', async () => {
    const { game, run } = play({ start: at(3248, 3248), items: ['Pot'] });
    game.bank.set('Oak logs', 12);
    const sell = [{ item: 'oak_logs', amount: null }];
    const sold = await run('shop', { shop: 'general store', buy: [], sell });
    // The price falls from 8 coins, so it stops early.
    expect(sold).toMatchObject({ status: 'done' });
    expect(sold.reason).toMatch(
      /^Sold Oak logs×10 for 49 coins. The price of Oak logs has fallen to half/,
    );
    expect(game.has('Oak logs (noted)')).toBe(2);
    const buy = [{ item: 'Bronze pickaxe', amount: 2 }];
    const wrong = await run('shop', { shop: 'general store', buy, sell: [] });
    expect(wrong.status).toBe('blocked');
    expect(wrong.reason).toMatch(/does not sell Bronze pickaxe/);
    const bought = await run('shop', { shop: "Bert's Picks", buy, sell: [] });
    expect(bought).toMatchObject({ status: 'done', items: { 'Bronze pickaxe': 2 } });
    expect(bought.reason).toBe('Bought Bronze pickaxe×2 for 20 coins. There are 54 coins now.');
  });

  it('gets new goods in shops after a while', async () => {
    const { game, player, run } = play({ start: at(3248, 3248), coins: 500 });
    const buy = [{ item: 'Bronze pickaxe', amount: 6 }];
    const first = await run('shop', { shop: "Bert's Picks", buy, sell: [] });
    expect(first.reason).toMatch(/run out of stock.* It has 5 at most, one more every 60 s\./);
    const had = game.has('Bronze pickaxe');
    for (let i = 0; i < 100; i++) await player.next();
    // The first time it says that there are some already.
    await run('shop', { shop: "Bert's Picks", buy, sell: [] });
    await run('shop', { shop: "Bert's Picks", buy, sell: [] });
    expect(game.has('Bronze pickaxe')).toBeGreaterThan(had);
  });

  it('keeps some coins, and says who sells what', async () => {
    const { game, run } = play({ coins: 40 });
    game.bank.clear();
    const statue = [{ item: 'Statue', amount: null }];
    const dear = await run('shop', { shop: 'Hometown General Store', buy: statue, sell: [] });
    expect(dear.status).toBe('blocked');
    const other = await run('shop', { shop: 'Bert', buy: statue, sell: [] });
    expect(other.reason).toMatch(
      /Statue is sold at: Hometown General Store \(130 coins, \d+ steps away\)\./,
    );
    expect(game.has('Coins')).toBe(40);
  });

  it('sells several things in one go', async () => {
    const { game, run } = play();
    game.bank.set('Oak logs', 50);
    game.bank.set('Pretty gem', 50);
    const sell = ['Oak logs', 'Pretty gem'].map((item) => ({ item, amount: null }));
    const { reason } = await run('shop', { shop: 'general store', buy: [], sell });
    expect(reason).toMatch(/Sold Oak logs×\d+, Pretty gem×\d+ for/);
  });

  it('takes any number along as notes, and sells them in one trip', async () => {
    const { game, run } = play();
    game.bank.set('Oak logs', 500);
    const sell = [{ item: 'Oak logs', amount: 300 }];
    const { status, reason } = await run('shop', { shop: 'general store', buy: [], sell });
    expect(status).toBe('done');
    expect(reason).toMatch(/^Sold Oak logs×300 for/);
    expect([game.bank.get('Oak logs'), game.bag.length]).toEqual([200, 1]);
  });

  it('says what a sale would do before it is done, and then obeys', async () => {
    const { game, player, run } = play();
    game.bank.set('Oak logs', 60);
    player.bank = { 'Oak logs': 60 };
    player.needs = { 'Oak logs': 50 };
    const sell = [{ item: 'oak logs', amount: 300 }];
    const doubt = await run('shop', { shop: 'general store', buy: [], sell });
    expect(doubt.status).toBe('blocked');
    expect(doubt.reason).toContain('There are only 60 Oak logs in the bag and the bank, not 300.');
    expect(doubt.reason).toContain('still takes about 50 Oak logs, and this would leave 0 of 60.');
    expect(doubt.reason).toMatch(/pays 8 for the first Oak logs and \d for the last, so 60 bring/);
    expect(game.bank.get('Oak logs')).toBe(60);
    const sold = await run('shop', { shop: 'general store', buy: [], sell });
    expect(sold.reason).toMatch(/^Sold Oak logs×60 for/);
  });

  it('remembers what a shop still has of what was sold to it, until that is gone', async () => {
    const { game, player, run } = play();
    player.surplus = new Surplus(null, () => game.tick * 600);
    game.bank.set('Oak logs', 60);
    const args = { shop: 'general store', buy: [], sell: [{ item: 'Oak logs', amount: 10 }] };
    const first = await run('shop', args);
    expect(first.reason).toMatch(
      /^Sold Oak logs×10 for 49 coins\. .* has 10 Oak logs too many now, and pays \d for the next instead of 8\. It gets rid of one every 60 s, so it pays the full price again in about 10 min\./,
    );
    // The same again is a new question now, although it is the same call.
    const doubt = await run('shop', args);
    expect(doubt.reason).toMatch(/^NOT STARTED YET: .* Oak logs too many now/);
    expect(game.bank.get('Oak logs')).toBe(50);
    const kept = new Surplus(player.surplus.save(), () => game.tick * 600);
    const store = atlas.shops(HOME, traveller(player.now!)).find((s) => s.general)!;
    expect(kept.of(store, 'Oak logs')).toBeGreaterThan(5);
    for (let i = 0; i < 1000; i++) await player.next();
    expect(kept.of(store, 'Oak logs')).toBe(0);
    const later = await run('shop', args);
    expect(later.reason).toMatch(/^NOT STARTED YET: Hometown General Store pays 8 for the first/);
    expect((await run('shop', args)).reason).toMatch(/^Sold Oak logs×10 for 49 coins/);
  });

  it('reports what a job has used up and brought, wherever that lay before', async () => {
    const { game, player, run } = play({ items: ['Pot'] });
    game.bank.set('Oak logs', 12);
    player.bank = { 'Oak logs': 12, Coins: 25 };
    const withdraw = [{ item: 'Oak logs', amount: 5 }];
    const { items, stock } = await run('bank', { deposit: 'none', withdraw });
    expect(items).toMatchObject({ 'Oak logs': 5 });
    expect(stock).toEqual({});
  });

  it('gives notes for items when it is asked to, and turns them back', async () => {
    const { game, player, run } = play();
    for (const [name, n] of [
      ['Oak logs', 90],
      ['Raw shrimps', 40],
    ] as const)
      game.bank.set(name, n);
    const withdraw = [
      { item: 'oak logs (noted)', amount: 80 },
      { item: 'Coins (noted)', amount: 5 },
      { item: 'Raw shrimps', amount: 3 },
    ];
    expect(await run('bank', { deposit: 'none', withdraw })).toMatchObject({ status: 'done' });
    expect([game.has('Oak logs (noted)'), game.has('Raw shrimps')]).toEqual([80, 3]);
    expect(player.now!.inventory.filter((i) => i.name === 'Oak logs (noted)')).toHaveLength(1);
    // The model is told what did not fit, and what would.
    const many = [{ item: 'Oak logs', amount: 60 }];
    const doubt = await run('bank', { deposit: 'none', withdraw: many });
    expect(doubt.reason).toMatch(/^NOT STARTED YET: 60 items take 60 slots.*"Oak logs \(noted\)"/);
    const all = [{ item: 'Oak logs', amount: null }];
    await run('bank', { deposit: 'all', withdraw: [] });
    const full = await run('bank', { deposit: 'none', withdraw: all });
    expect(full.reason).toContain(
      'Only 28 of 90 Oak logs fitted in the bag. "Oak logs (noted)" would',
    );
    await run('bank', { deposit: 'all', withdraw: [] });
    // Notes in the bag are not the thing itself, but can be made into it at the bank.
    game.bank.delete('Raw shrimps');
    game.give('Raw shrimps (noted)', 20);
    const cooked = await run('make', { product: 'Shrimps', amount: 10, level: null, area: null });
    expect(cooked.reason).toMatch(/^Made \d+ Shrimps/);
    await run('bank', { deposit: 'all', withdraw: [] });
    expect(game.bank.get('Oak logs')).toBe(90);
    expect([...game.bank.keys()].join()).not.toContain('noted');
  });

  it('sells nothing to pay for what there are coins for', async () => {
    const { game, run } = play();
    game.bank.set('Oak logs', 50);
    const sell = [{ item: 'Oak logs', amount: null }];
    const buy = [{ item: 'Bronze pickaxe', amount: 1 }];
    const wrong = await run('shop', { shop: 'general store', buy, sell });
    expect(wrong.status).toBe('blocked');
    expect(wrong.reason).toMatch(
      /sold at: Bert's Picks \(10 coins, \d+ steps away\)\. There are 25 coins/,
    );
    expect(wrong.reason).toContain('ENOUGH');
    const right = await run('shop', { shop: "Bert's Picks", buy, sell: [] });
    expect(right).toMatchObject({ status: 'done', items: { 'Bronze pickaxe': 1 } });
    expect(game.bank.get('Oak logs')).toBe(50);
    // Asked for in the same breath, the sale is left out too.
    game.bank.set('Coins', 200);
    await run('bank', { deposit: 'none', withdraw: [] });
    const statue = [{ item: 'Statue', amount: 1 }];
    const both = await run('shop', { shop: 'general store', buy: statue, sell });
    expect(both.reason).toMatch(/^Bought Statue×1 for 130 coins.*Nothing was sold/);
  });

  it('says once that there is one already, and then does as it is told', async () => {
    const { game, run } = play({ coins: 40 });
    game.bank.clear();
    game.bank.set('Bronze pickaxe', 1);
    const args = { shop: "Bert's Picks", buy: [{ item: 'Bronze pickaxe', amount: 1 }], sell: [] };
    expect((await run('shop', args)).reason).toContain('There is Bronze pickaxe×1 already');
    expect(await run('shop', args)).toMatchObject({ status: 'done' });
  });

  it('says once that few coins would be left, and then does as it is told', async () => {
    const { game, run } = play({ coins: 140 });
    game.bank.clear();
    const args = { shop: 'general store', buy: [{ item: 'Statue', amount: 1 }], sell: [] };
    expect((await run('shop', args)).reason).toContain('leave 10 coins');
    expect(await run('shop', args)).toMatchObject({ status: 'done' });
  });

  it('mines where the map has rocks, and brings it all to the bank', async () => {
    const { game, run } = play({ items: ['Bronze pickaxe'] });
    const until = { count: 30, level: null, minutes: 20 };
    const args = { resource: 'pretty gem', area: null, when_full: 'bank', until };
    expect((await run('gather', args)).status).toBe('done');
    expect(game.bank.get('Pretty gem')).toBeGreaterThanOrEqual(27);
  });

  it('says where to buy a missing tool, and leaves the choice to the model', async () => {
    const { game, run } = play();
    const until = { count: 1, level: null, minutes: 1 };
    const args = { resource: 'pretty_gem', area: '3240,3208', when_full: 'bank', until };
    const text = async (coins: number) => {
      game.bank.clear();
      game.bank.set('Coins', coins);
      game.bank.set('Oak logs', 50);
      await run('bank', { deposit: 'none', withdraw: [] });
      const { status, reason } = await run('gather', args);
      expect(status).toBe('blocked');
      expect(Object.fromEntries(game.bank)).toEqual({ Coins: coins, 'Oak logs': 50 });
      return reason;
    };
    expect(await text(25)).toMatch(
      /Bert's Picks \(Bronze pickaxe for 10 coins, \d+ steps away\).*ENOUGH/,
    );
    expect(await text(4)).toMatch(
      /6 too few\. Hometown General Store, \d+ steps away, buys anything\. .*\d of the 50 Oak logs would do as well\. Ways to earn them: \(1\)/,
    );
  });

  describe('fighting', () => {
    const until = { count: 2, level: null, minutes: null };
    const fight = { npc: 'ogre', area: null, style: 'attack', food: null, loot: null, until };
    /** Strong enough to win, and to be hurt a good deal. */
    const fighter = (options: Partial<GameOptions> = {}) => {
      const all = play({ start: at(3248, 3248), danger: true, ...options });
      for (const skill of ['attack', 'strength', 'defence', 'hitpoints']) {
        all.game.gain(skill, 100_000);
      }
      all.game.hp = all.game.level('hitpoints');
      return all;
    };

    it('finds the creature, and trains what it was told to', async () => {
      const { run } = fighter({ random: () => 0.55 });
      const report = await run('fight', fight);
      expect(report).toMatchObject({
        status: 'done',
        reason: expect.stringMatching(/^Got 2\. 2 kills\./),
      });
      expect(report.xp['attack']).toBeGreaterThan(300);
      expect(report.xp['strength']).toBeUndefined();
    });

    it('has the buttons of what is in hand, and learns by the one that is pressed', async () => {
      const { game } = fighter({ random: () => 0.55, start: at(3225, 3226) });
      const buttons = async () => {
        await game.act({ do: 'tab', tab: 'combat' });
        const all = (await game.snapshot()).side!.buttons;
        return all.filter((b) => b.sets?.variable === 43);
      };
      expect((await buttons()).map((b) => b.text)).toEqual([
        'crush, attack',
        'crush, strength',
        'crush, defence',
      ]);
      await game.act({ do: 'press', component: (await buttons())[2]!.component });
      game.gain('attack', 200_000);
      const ogre = (await game.snapshot()).npcs.find((n) => n.name === 'Ogre')!;
      const before = game.look().stats['defence']!.xp;
      await game.act({ do: 'interact', target: ogre.id, option: 'Attack' });
      for (let i = 0; i < 40; i++) game.step();
      expect(game.look().stats['defence']!.xp).toBeGreaterThan(before);
    });

    it('shoots from afar, and picks the arrows up again', async () => {
      const { game, run } = fighter({ items: ['Shortbow', 'Bronze arrow'], danger: false });
      game.give('Bronze arrow', 3);
      game.gain('ranged', 200_000);
      await run('equip', { items: ['Shortbow', 'Bronze arrow'] });
      expect(game.worn).toEqual(expect.arrayContaining(['Shortbow', 'Bronze arrow']));
      expect((await game.snapshot()).me.weight).toBe(1);
      const long = { ...until, count: 300 };
      const report = await run('fight', { ...fight, style: 'ranged', until: long });
      // One of five breaks, so four are good for some twenty shots.
      expect(report).toMatchObject({ status: 'done', reason: 'There are no arrows left.' });
      expect(report.xp['ranged']).toBeGreaterThan(50);
      expect(report.xp['attack']).toBeUndefined();
      expect([game.has('Bronze arrow'), game.worn]).toEqual([0, ['Shortbow']]);
    });

    it('casts each spell until it has hit, and fights by hand without runes', async () => {
      const { game, run } = fighter({ items: ['Air rune', 'Earth rune'], danger: false });
      game.give('Air rune', 5);
      game.give('Earth rune', 5);
      game.gain('magic', 1_000_000);
      const cast: string[] = [];
      const act = game.act.bind(game);
      game.act = (a) => {
        if (a.do === 'cast') cast.push(a.spell);
        return act(a);
      };
      const spells = ['Air Dart', 'Earth Dart'];
      const report = await run('fight', { ...fight, style: 'magic', spells });
      expect(report).toMatchObject({
        status: 'done',
        reason: expect.stringMatching(/^Got 2\. 2 kills\./),
      });
      expect(new Set(cast)).toEqual(new Set(spells));
      expect(cast[0]).toBe('Air Dart');
      expect([game.has('Air rune'), game.has('Earth rune')]).toEqual([0, 0]);
    });

    it('casts from behind a table, where nobody gets at the character', async () => {
      // The ogre walks straight at whoever it is after, and does not find the way around.
      const table = Array.from({ length: 11 }, (_, i) => `0 ${19 + i} 33: 11 10 0`).join('\n');
      const read = (folder: string, file: string) => {
        const text = files.read(folder, file);
        if (file === 'all.loc') return text.replace('name=Crate', 'name=Crate\nblockrange=no');
        if (file !== 'm50_50.jm2') return text;
        return text.replace('==== LOC ====', `==== LOC ====\n${table}`);
      };
      const game = new Game(new Land({ ...files, read }), {
        ...{ start: at(3225, 3236), danger: true, openDoors: 0, random: () => 0.45 },
        items: ['Air rune'],
      });
      const player = new Player(game, new AbortController().signal, undefined, () => atlas);
      game.give('Air rune', 300);
      for (const skill of ['magic', 'attack', 'defence', 'hitpoints']) game.gain(skill, 1_000_000);
      game.hp = game.level('hitpoints');
      const seen: string[] = [];
      const act = game.act.bind(game);
      game.act = (a) => {
        if (a.do === 'cast') seen.push(`${game.me.x},${game.me.z}`);
        return act(a);
      };
      const cast = ['Earth Dart', 'Air Dart'];
      const way = { style: 'magic', cast, from: [at(3225, 3236)], forGuide: true };
      const report = await runSkill(player, 'fight', {
        ...fight,
        ...way,
        until: { ...until, count: 1 },
      });
      expect(report).toMatchObject({
        status: 'done',
        reason: expect.stringMatching(/^Got 1\. 1 kills\./),
      });
      expect(new Set(seen)).toEqual(new Set(['3225,3236']));
      expect(game.damage).toEqual({});
    });

    it('prays for as long as the fight lasts, or the points do', async () => {
      const { game, player, run } = fighter();
      const way = { pray: ['Invisible Shield'], until: { ...until, count: 1 } };
      expect(atlas.prayers['Invisible Shield']).toEqual({
        ...{ level: 5, variable: 97, does: '', drain: 12, excludes: [] },
      });
      expect(atlas.prayers['Mighty Arms']).toEqual({
        ...{ level: 4, variable: 87, drain: 6, excludes: ['Arms'] },
        does: 'Increases your strength by 10%',
      });
      // Without the level, it goes on without it.
      await run('fight', { ...fight, ...way });
      expect(game.damage['Ogre']).toBeGreaterThan(0);

      game.gain('prayer', 100_000);
      const on = new Set<string>();
      let before: number | null = null;
      const act = game.act.bind(game);
      game.act = (a) => {
        if (a.do === 'interact') on.add(`${a.option} ${game.look().prayers}`);
        if (a.do === 'interact') before ??= game.damage['Ogre']!;
        return act(a);
      };
      expect(await run('fight', { ...fight, ...way })).toMatchObject({ status: 'done' });
      expect([...on]).toEqual(['Attack 97']);
      expect(game.damage['Ogre']).toBe(before);
      expect(player.now!.prayers).toEqual([]);
      const { now, level } = player.now!.stats['prayer']!;
      expect(now).toBeLessThan(level);

      // With no more points, it goes off by itself.
      game.scripted.start('if_button,prayer:prayer_shield', {});
      expect(game.look().prayers).toEqual([97]);
      for (let i = 0; i < 5 * now + 5; i++) game.step();
      expect(game.look()).toMatchObject({ prayers: [], stats: { prayer: { now: 0, level } } });
    });

    it('wears other armour against somebody who casts spells, and only for that fight', async () => {
      const body = (key: string, name: string, metal: number, magic: number) => `
[${key}]
name=${name}
wearpos=torso
iop2=Wear
category=armour_body
param=stabdefence,${metal}
param=slashdefence,${metal}
param=crushdefence,${metal}
param=rangedefence,${metal}
param=magicdefence,${magic}`;
      const more = body('plate', 'Iron platebody', 50, -6) + body('hide', 'Dragonhide body', 9, 20);
      const [name, end] = ['bodies.obj', path.join(dir, 'bodies.sqlite')];
      const dressed = {
        list: (folder: string) => [...files.list(folder), ...(folder === 'scripts' ? [name] : [])],
        read: (folder: string, file: string) => (file === name ? more : files.read(folder, file)),
      };
      buildKnowledge(dressed, end, 'test');
      const known = new Atlas(end);
      const [[level, ogre]] = Object.entries(known.foes['Ogre']!) as [[string, Foe]];
      const spells: Attack = { how: 'magic', against: 'magic', roll: 5000, most: 5 };
      known.foes['Ogre']![Number(level)] = { ...ogre, attacks: [spells] };
      const game = new Game(new Land(dressed), {
        ...{ start: at(3225, 3226), danger: true, openDoors: 0, random: () => 0.55 },
        items: ['Iron platebody'],
      });
      for (const skill of ['attack', 'strength', 'defence', 'hitpoints']) game.gain(skill, 1e6);
      game.hp = game.level('hitpoints');
      const player = new Player(game, new AbortController().signal, undefined, () => known);
      const args = { ...fight, npc: 'Ogre', until: { ...until, count: 1 } };
      const wears = () => game.worn.join();
      const travel = () => runSkill(player, 'travel', { place: '3225,3222' });
      player.bank = { 'Dragonhide body': 1 };
      const told = await runSkill(player, 'fight', args);
      expect(told.reason).toMatch(/now Iron platebody, .*Dragonhide body from the bank, \d+% of/);
      expect(wears()).toBe('Iron platebody');
      game.give('Dragonhide body', 1);
      await travel();
      expect(await runSkill(player, 'fight', args)).toMatchObject({ status: 'done' });
      expect(wears()).toBe('Dragonhide body');
      await travel();
      expect(wears()).toBe('Iron platebody');
      known.close();
    });

    describe('with prayers that the model chose', () => {
      const chosen = { ...fight, prayers: ['mighty arms'], until: { ...until, count: 1 } };
      /** Somebody with this many points left, and how many there are at each blow. */
      const praying = (points: number, options: Partial<GameOptions> = {}) => {
        const all = fighter(options);
        const { game } = all;
        game.gain('prayer', 100_000);
        const now = () => game.look().stats['prayer']!.now;
        game.scripted.start('if_button,prayer:prayer_shield', {});
        while (now() > points) game.step();
        if (points > 0) game.scripted.start('if_button,prayer:prayer_shield', {});
        const blows: string[] = [];
        const act = game.act.bind(game);
        game.act = (a) => {
          if (a.do === 'interact' && ['Attack', 'Pray-at', 'Drink'].includes(a.option)) {
            blows.push(`${a.option} ${game.look().prayers}`);
          }
          return act(a);
        };
        return { ...all, now, blows };
      };

      it('has them on together for the fight, and off after it', async () => {
        const { player, run, blows } = praying(40);
        await run('fight', { ...chosen, prayers: ['Mighty Arms', 'Invisible Shield'] });
        expect(new Set(blows)).toEqual(new Set(['Attack 97,87']));
        expect(player.now!.prayers).toEqual([]);
      });

      it('goes to an altar first with few points, and leaves the potion alone', async () => {
        const { game, run, blows } = praying(3, { items: ['Prayer potion(2)'] });
        expect(await run('fight', chosen)).toMatchObject({ status: 'done' });
        expect(blows[0]).toBe('Pray-at ');
        expect(new Set(blows.slice(1))).toEqual(new Set(['Attack 87']));
        expect(game.has('Prayer potion(2)')).toBe(1);
      });

      it('goes back to the altar between two fights when the points are gone', async () => {
        const { run, blows } = praying(40, { items: Array<string>(24).fill('Shrimps') });
        const report = await run('fight', { ...chosen, until: { ...until, count: 20 } });
        expect(report.status).toBe('done');
        expect(blows[0]).toBe('Attack 87');
        expect(blows).toContain('Pray-at ');
        expect(blows.at(-1)).toBe('Attack 87');
      });

      it('fetches no more potions than it may drink, and says so if there are none', async () => {
        const args = { ...chosen, prayer_doses: 3 };
        expect(await praying(40).run('fight', args)).toMatchObject({
          status: 'blocked',
          reason: expect.stringContaining('no Prayer potion') as string,
        });
        const { game, run } = praying(40);
        for (const n of [1, 2]) game.bank.set(`Prayer potion(${n})`, 5);
        expect(await run('fight', args)).toMatchObject({ status: 'done' });
        expect(game.bank.get('Prayer potion(2)')).toBe(3);
        expect(game.bank.get('Prayer potion(1)')).toBe(5);
      });

      it('says what is wrong with those that cannot be used', async () => {
        const says = async (level: number, ...prayers: string[]) => {
          const { game, run } = fighter();
          if (level > 1) game.gain('prayer', 100_000);
          return (await run('fight', { ...chosen, prayers })).reason;
        };
        expect(await says(1, 'Mighty Arms')).toBe('Mighty Arms needs level 4 prayer; it is 1.');
        expect(await says(40, 'Rock Skin')).toMatch(
          /no prayer "Rock Skin". There are: .*Arms \(level 2\)/,
        );
        expect(await says(40, 'Arms', 'Mighty Arms')).toContain('cannot be on together');
      });

      it('makes blows harder, and gives points of health back faster', () => {
        const { game } = praying(30);
        const least = (prayer: string, ticks: number) => {
          game.scripted.set(prayer, 1);
          game.hp = 1;
          for (let i = 0; i < ticks; i++) game.step();
          game.scripted.set(prayer, 0);
          return game.hp;
        };
        expect(least('prayer7', 200)).toBe(5);
        expect(least('prayer6', 200)).toBe(3);
      });

      it('keeps one thing more at a death with the prayer for that', () => {
        const { game } = play({ items: ['Shrimps', 'Shrimps', 'Shrimps', 'Shrimps', 'Shrimps'] });
        game.scripted.set('prayer8', 1);
        game.die();
        expect(game.bag.length).toBe(4);
      });
    });

    describe('with a prayer potion', () => {
      const way = { pray: ['Invisible Shield'], prayer_doses: 9, until: { ...until, count: 4 } };
      const drinks = (points: number) => {
        const items = ['Prayer potion(2)', ...Array<string>(12).fill('Shrimps')];
        const { game } = fighter({ items });
        const player = new Player(
          game,
          new AbortController().signal,
          undefined,
          () => farFromAltars,
        );
        const run = (skill: string, args: object) => runSkill(player, skill, args);
        game.gain('prayer', 100_000);
        const now = () => game.look().stats['prayer']!.now;
        game.scripted.start('if_button,prayer:prayer_shield', {});
        while (now() > points) game.step();
        if (points > 0) game.scripted.start('if_button,prayer:prayer_shield', {});
        const left: number[] = [];
        const act = game.act.bind(game);
        game.act = async (a) => {
          if (a.do === 'interact' && a.option === 'Drink') left.push(now());
          return act(a);
        };
        return { game, player, run, left };
      };

      it('drinks when the points are nearly gone, dose by dose, and says when none are left', async () => {
        const { game, run, left } = drinks(8);
        const report = await run('fight', { ...fight, ...way, until: { ...until, count: 12 } });
        expect(left).toEqual([5, 5]);
        expect(game.bag.map((i) => i.name)).toContain('Vial');
        expect(report).toMatchObject({ status: 'done' });
        expect(report.reason).toContain('The prayer points have run out');
      });

      it('drinks before all else when there are no points at the start', async () => {
        const { game, run, left } = drinks(0);
        await run('fight', { ...fight, ...way, until: { ...until, count: 1 } });
        expect(left[0]).toBe(0);
        expect(game.damage).toEqual({ Ogre: 0 });
      });

      it('drinks no more doses than it may, and none unless told to', async () => {
        for (const prayer_doses of [1, null]) {
          const { run, left } = drinks(0);
          const report = await run('fight', { ...fight, ...way, prayer_doses });
          expect(left.length).toBe(prayer_doses ?? 0);
          expect(report.reason).toContain('no altar can be reached');
        }
      });

      it('does not drink with enough points, or without the level for the prayer', async () => {
        const { run, left } = drinks(30);
        await run('fight', { ...fight, ...way, until: { ...until, count: 1 } });
        expect(left).toEqual([]);
        const { game, run: novice } = fighter({ items: ['Prayer potion(2)'] });
        await novice('fight', { ...fight, ...way, until: { ...until, count: 1 } });
        expect(game.has('Prayer potion(2)')).toBe(1);
      });

      it('gets potions of any doses for a guide, and eats before a step that leaves no time', async () => {
        const step = { id: 'go', when: {}, rested: true, do: { go: true, at: '3210,3210,0' } };
        const wants = { 'Prayer potion(1)': 2 };
        const guide = guideSchema.parse({
          ...{
            id: atlas.quests[0]!.key,
            name: atlas.quests[0]!.name,
            minutes: 1,
            requires: { quests: [] },
            risks: 'none',
          },
          items: [{ item: 'Prayer potion(1)', count: 2, how: 'x' }],
          steps: [{ ...step, wants }],
        });
        const world = new Atlas(path.join(dir, 'knowledge.sqlite'), [guide]);
        const { game } = play({ items: ['Shrimps', 'Shrimps', 'Shrimps'] });
        for (const n of [1, 2]) game.bank.set(`Prayer potion(${n})`, 1);
        const player = new Player(game, new AbortController().signal, undefined, () => world);
        game.hp = 4;
        await runSkill(player, 'quest_step', { quest: guide.name, food: null });
        expect(game.bag.map((i) => i.name)).toEqual(
          expect.arrayContaining(['Prayer potion(1)', 'Prayer potion(2)']),
        );
        expect(game.hp).toBeGreaterThan(9);
        world.close();
      });

      it('goes on fighting and eating when a drink does nothing', async () => {
        const { game, run, left } = drinks(0);
        const act = game.act.bind(game);
        game.act = async (a) =>
          a.do === 'interact' && a.option === 'Drink'
            ? (left.push(0), { ok: true as const })
            : act(a);
        game.hp = 15;
        const since = game.tick;
        const report = await run('fight', { ...fight, ...way, until: { ...until, count: 1 } });
        expect(report.status).toBe('done');
        expect(left.length).toBe(3);
        expect(game.has('Shrimps')).toBeLessThan(12);
        expect(game.tick - since).toBeLessThan(600);
      });
    });

    describe('by flinching', () => {
      /** As much of a fight as whoever does it cannot win by standing there. */
      const weak = (from: { x: number; z: number }, read: typeof files.read, world: Atlas) => {
        let n = 77;
        const random = () => (n = (n * 16807) % 2147483647) / 2147483647;
        const game = new Game(new Land({ ...files, read }), {
          ...{ start: at(from.x, from.z), danger: true, openDoors: 0, random },
          items: [],
        });
        for (const skill of ['attack', 'strength', 'hitpoints']) game.gain(skill, 20_000);
        game.hp = game.level('hitpoints');
        const player = new Player(game, new AbortController().signal, undefined, () => world);
        const flinch = (more: object) =>
          runSkill(player, 'fight', { ...fight, until: { ...until, count: 1 }, ...more });
        return { game, flinch };
      };

      it('beats whoever never leaves its tile, and is not hit once', async () => {
        const read = (folder: string, file: string) => {
          const text = files.read(folder, file);
          return file === 'all.npc'
            ? text.replace('name=Ogre', 'name=Ogre\nmoverestrict=nomove\nmaxrange=0')
            : text;
        };
        const { game, flinch } = weak({ x: 3227, z: 3228 }, read, atlas);
        // One blow could be the end, and there is nothing to eat.
        game.hp = 5;
        const ogre = (await game.snapshot()).npcs.find((n) => n.name === 'Ogre')!;
        const report = await flinch({ flinch: [at(ogre.x + 2, ogre.z)], forGuide: true });
        expect(report).toMatchObject({
          status: 'done',
          reason: expect.stringMatching(/^Got 1\. 1 kills\./),
        });
        expect(game.damage).toEqual({});
      });

      it('finds where somebody gets stuck who comes after the character', async () => {
        const fence = '0 24 31: 11 0 1\n0 25 31: 11 0 1';
        const read = (folder: string, file: string) => {
          const text = files.read(folder, file);
          return file === 'm50_50.jm2'
            ? text.replace('==== LOC ====', `==== LOC ====\n${fence}`)
            : text;
        };
        const file = path.join(dir, 'fence.sqlite');
        buildKnowledge({ ...files, read }, file, 'fence');
        const world = new Atlas(file);
        const { game, flinch } = weak({ x: 3227, z: 3228 }, read, world);
        const report = await flinch({ flinch: true });
        world.close();
        expect(report).toMatchObject({
          status: 'done',
          reason: expect.stringMatching(/^Got 1\. 1 kills\./),
        });
        expect(Object.values(game.damage).reduce((sum, n) => sum + n, 0)).toBeLessThan(15);
      });

      it('says so where nothing holds anybody back, and that it takes a blow', async () => {
        const { flinch } = weak({ x: 3227, z: 3228 }, files.read, atlas);
        const report = await flinch({ flinch: true });
        expect(report.status).toBe('blocked');
        expect(report.reason).toMatch(/^Ogre cannot be flinched at .*No other Ogre is known/);
        expect((await flinch({ flinch: true, style: 'magic', forGuide: true })).reason).toMatch(
          /^Only blows flinch/,
        );
      });
    });

    it('tries the next prayer when one does not help', async () => {
      const { game, run } = fighter();
      game.gain('prayer', 100_000);
      const seen: string[] = [];
      const act = game.act.bind(game);
      game.act = (a) => {
        if (a.do === 'interact') seen.push(`${game.look().prayers}`);
        return act(a);
      };
      const pray = ['Invisible Cloak', 'Invisible Shield'];
      await run('fight', { ...fight, pray, until: { ...until, count: 2 } });
      expect(new Set(seen)).toEqual(new Set(['95', '97']));
      expect(game.look().prayers).toEqual([]);
    });

    it('turns off a prayer that was left on, and fills up at an altar on the way', async () => {
      const { game, player, run } = play();
      game.gain('prayer', 100_000);
      game.scripted.start('if_button,prayer:prayer_shield', {});
      for (let i = 0; i < 200; i++) game.step();
      expect(game.look().prayers).toEqual([97]);
      await run('wait', { ticks: 1 });
      expect(player.now!.prayers).toEqual([]);
      const { level } = player.now!.stats['prayer']!;
      expect(player.now!.stats['prayer']!.now).toBeLessThan(level / 2);
      const ctx = { player, progress: () => {} } as never;
      await fillUp(ctx, ['Invisible Shield'], at(3215, 3215));
      expect(player.now!.stats['prayer']!.now).toBe(level);
    });

    it('gets food out of the bank first, and again when it is eaten up', async () => {
      const { game, run } = fighter();
      // Whoever is as strong as an ogre needs luck for so many of them.
      for (const skill of ['strength', 'hitpoints']) game.gain(skill, 200_000);
      game.bank.set('Shrimps', 200);
      const report = await run('fight', {
        ...fight,
        food: 'shrimp',
        until: { ...until, count: 12 },
      });
      expect(report).toMatchObject({
        status: 'done',
        reason: expect.stringMatching(/^Got 12\. 12 kills\./),
      });
      expect(game.deaths).toBe(0);
      expect(game.bank.get('Shrimps')).toBeLessThan(178);
    });

    it('fills the bag with food before it goes, though a little is left in it', async () => {
      const { game, run } = fighter({ items: ['Shrimps'] });
      game.bank.set('Shrimps', 200);
      await run('fight', { ...fight, food: 'Shrimps', until: { ...until, count: 1 } });
      expect(game.bank.get('Shrimps')).toBeLessThanOrEqual(180);
    });

    it('does not go for food with enough of it in the bag', async () => {
      const { game, run } = fighter({ items: Array<string>(14).fill('Shrimps') });
      game.bank.set('Shrimps', 200);
      await run('fight', { ...fight, food: 'Shrimps', until: { ...until, count: 1 } });
      expect(game.bank.get('Shrimps')).toBe(200);
    });

    it('eats to make room for loot when it is hurt', async () => {
      const { game, run } = fighter({ items: Array<string>(28).fill('Shrimps') });
      game.hp = game.level('hitpoints') - 20;
      const loot = ['Bones'];
      const report = await run('fight', { ...fight, loot, until: { ...until, count: 1 } });
      expect(report).toMatchObject({ status: 'done', items: { Bones: 1 } });
      expect(game.look().ground.map((g) => g.name)).not.toContain('Shrimps');
    });

    it('brings food back to the bank for loot when it is not hurt', async () => {
      const items = Array<string>(28).fill('Shrimps');
      const { game, player, run } = fighter({ items });
      player.watch = () => void (game.hp = game.level('hitpoints'));
      const loot = ['Bones'];
      const report = await run('fight', { ...fight, loot, until: { ...until, count: 1 } });
      expect(report).toMatchObject({ status: 'done', items: { Bones: 1 } });
      expect(game.look().ground.map((g) => g.name)).not.toContain('Shrimps');
      expect(game.has('Shrimps') + (game.bank.get('Shrimps') ?? 0)).toBe(28);
    });

    it('picks up no more than is wanted', async () => {
      const { game, run } = fighter({ items: ['Bones'] });
      const loot = ['Bones'];
      const args = { ...fight, loot, until: { ...until, count: 1 } };
      await run('fight', { ...args, most: { Bones: 1 } });
      expect(game.has('Bones')).toBe(1);
      await run('fight', { ...args, most: { Bones: 2 } });
      expect(game.has('Bones')).toBe(2);
    });

    it('buries bones where they fall if it is told to, and no others', async () => {
      const { game, run } = fighter({ items: ['Bones', 'Bones'] });
      const args = { ...fight, loot: [], bury: true, until: { ...until, count: 3 } };
      const report = await run('fight', args);
      expect(report).toMatchObject({
        status: 'done',
        reason: expect.stringMatching(/^Got 3\. 3 kills\. Buried 3 bones\./),
      });
      expect(report.xp['prayer']).toBeGreaterThan(0);
      expect(game.has('Bones')).toBe(2);
      expect(report.reason).not.toMatch(/Left lying.*Bones/);
    });

    it('gives up no meal for the bones that it buries', async () => {
      const { game, player, run } = fighter({ items: Array<string>(28).fill('Shrimps') });
      player.watch = () => void (game.hp = game.level('hitpoints'));
      const args = { ...fight, loot: [], bury: true, until: { ...until, count: 3 } };
      expect((await run('fight', args)).reason).toMatch(/Buried 3 bones/);
      expect(game.has('Shrimps') + (game.bank.get('Shrimps') ?? 0)).toBe(28);
    });

    it('leaves food where it is for the loot that nobody asked for', async () => {
      const { run } = fighter({ items: Array<string>(28).fill('Shrimps') });
      const report = await run('fight', { ...fight, until: { ...until, count: 1 } });
      expect(report.items['Bones']).toBeUndefined();
    });

    it('takes a bag full of loot to the bank, and comes back with food', async () => {
      const bag = ['Shrimps', 'Bones'].flatMap((name) => Array<string>(14).fill(name));
      const { game, player, run } = fighter({ items: bag });
      game.bank.set('Shrimps', 200);
      const meals: number[] = [];
      player.watch = (s) => {
        meals.push(s.inventory.filter((i) => i.name === 'Shrimps').length);
        // Hurt so little that to eat would waste food.
        game.hp = game.level('hitpoints') - 1;
      };
      const report = await run('fight', {
        ...{ ...fight, food: 'Shrimps', loot: ['Bones'] },
        until: { ...until, count: 20 },
      });
      expect(report).toMatchObject({
        status: 'done',
        reason: expect.stringMatching(/^Got 20\. 20 kills\./),
      });
      expect(game.bank.get('Bones')! + game.has('Bones')).toBeGreaterThanOrEqual(14 + 18);
      expect(game.look().ground.map((g) => g.name)).not.toContain('Shrimps');
      // It has learned how little a load takes.
      expect(meals.at(-1)).toBeLessThan(10);
      expect(game.deaths).toBe(0);
    });

    it('wastes no food on loot, and takes less of it once it knows what a load takes', async () => {
      const { game, player, run } = fighter({ items: Array<string>(12).fill('Shrimps') });
      game.bank.set('Shrimps', 200);
      const args = { ...fight, food: 'Shrimps', meals: 12, loot: ['Bones'] };
      const report = await run('fight', { ...args, until: { ...until, count: 40 } });
      expect(report.reason).toMatch(/^Got 40\. 40 kills\./);
      const heals = atlas.foods['Shrimps']!;
      const lost = Object.values(game.damage).reduce((sum, n) => sum + n, 0);
      const gone = 212 - game.has('Shrimps') - game.bank.get('Shrimps')!;
      expect(gone).toBeLessThanOrEqual(Math.ceil(lost / heals));
      // Little is left lying when the bag is just full.
      expect(game.bank.get('Bones')! + game.has('Bones')).toBeGreaterThanOrEqual(36);
      expect(player.loads.get(fight.npc.toLowerCase())!.slots).toBeGreaterThan(14);
      expect(report.reason).toMatch(/\d+ Shrimps are enough until the bag is full of loot/);
      expect(game.deaths).toBe(0);
      // It plays forty fights, which takes slow machines longer than the usual limit.
    }, 30_000);

    it('takes only so many meals, puts the others back, and has room for loot', async () => {
      const { game, player, run } = fighter({ items: Array<string>(28).fill('Shrimps') });
      game.bank.set('Shrimps', 200);
      const bags: Record<string, number>[] = [];
      player.watch = (s) => {
        bags.push({ meals: s.inventory.filter((i) => i.name === 'Shrimps').length });
        game.hp = game.level('hitpoints');
      };
      const report = await run('fight', {
        ...{ ...fight, food: 'Shrimps', meals: 5, loot: ['Bones'] },
        until: { ...until, count: 3 },
      });
      expect(report).toMatchObject({ status: 'done', items: { Bones: 3 } });
      expect(game.has('Shrimps')).toBe(5);
      expect(game.bank.get('Shrimps')).toBe(223);
      expect(game.look().ground.map((g) => g.name)).not.toContain('Shrimps');
      expect(report.reason).not.toMatch(/Left lying/);
    });

    it('brings no more than so many meals when it comes back for more', async () => {
      const { game, player, run } = fighter();
      for (const skill of ['strength', 'hitpoints']) game.gain(skill, 200_000);
      game.bank.set('Shrimps', 200);
      game.hp = 40;
      const meals: number[] = [];
      player.watch = (s) => {
        meals.push(s.inventory.filter((i) => i.name === 'Shrimps').length);
      };
      const report = await run('fight', {
        ...{ ...fight, food: 'Shrimps', meals: 5 },
        until: { ...until, count: 12 },
      });
      expect(report.status).toBe('done');
      expect(Math.max(...meals)).toBe(5);
      expect(game.bank.get('Shrimps')).toBeLessThan(195);
    });

    it('tells what the hits took and what was left lying', async () => {
      const { game, run } = fighter({ items: ['Shrimps'] });
      const report = await run('fight', { ...fight, food: 'Shrimps' });
      const lost = Object.values(game.damage).reduce((sum, n) => sum + n, 0);
      expect(lost).toBeGreaterThan(0);
      const heal = Math.ceil(lost / atlas.foods['Shrimps']!);
      expect(report.reason).toBe(
        `Got 2. 2 kills. Hits took ${lost} hitpoints in all, as much as ${heal} Shrimps heal. Left lying there: Bones×2.`,
      );
    });

    it('says once that there is food in the bank, and what there is if it is another', async () => {
      const { game, run } = fighter();
      game.bank.set('Shrimps', 4);
      await run('bank', { deposit: 'all', withdraw: [] });
      const first = await run('fight', fight);
      expect(first.reason).toMatch(
        /food was not set. FOOD in the bag: none · in the bank: Shrimps×4/,
      );
      const other = await run('fight', { ...fight, food: 'Lobster' });
      expect(other).toMatchObject({ status: 'blocked' });
      expect(other.reason).toMatch(/^There is no Lobster in the bank. FOOD .*Shrimps×4/);
    });
  });

  describe('making things', () => {
    const make = (product: string, amount: number | null = null) => ({
      ...{ product, amount, level: null, area: null, why: '' },
    });
    const random = () => 0.4;

    it('cooks all that is in the bank, one load after the other', async () => {
      const { game, run } = play({ start: at(3248, 3248), items: ['Pot'], random });
      game.bank.set('Raw shrimps', 40);
      const report = await run('make', make('Shrimps'));
      expect(report.status).toBe('done');
      expect(report.xp).toMatchObject({ cooking: 1200 });
      expect((game.bank.get('Shrimps') ?? 0) + game.has('Shrimps')).toBe(40);
      expect(game.has('Raw shrimps') + (game.bank.get('Raw shrimps') ?? 0)).toBe(0);
    });

    it('answers a visitor in the middle of the work, and goes on with it', async () => {
      const { game, player, run } = play({ start: at(3248, 3248), items: ['Pot'], random });
      game.bank.set('Raw shrimps', 28);
      player.watch = () => {
        if (game.has('Shrimps') === 3 && !game.events.came.Genie) game.befall('Genie');
      };
      const report = await run('make', make('Shrimps'));
      expect(game.events).toMatchObject({ solved: { Genie: 1 }, harmed: {} });
      expect(report).toMatchObject({ status: 'done', xp: { cooking: 840 } });
    });

    it('puts the next one on as soon as the last one is done', async () => {
      const items = ['Raw shrimps', 'Raw shrimps', 'Raw shrimps', 'Raw shrimps', 'Raw shrimps'];
      const { game, run } = play({ start: at(3248, 3248), items, random });
      await run('make', make('Shrimps', 1));
      const before = game.tick;
      const report = await run('make', make('Shrimps', 4));
      expect(report).toMatchObject({ status: 'done', items: { Shrimps: 4 } });
      expect((game.tick - before) / 4).toBeLessThanOrEqual(4);
    });

    it.each([
      ['Bucket of water', 'Empty bucket', 2],
      ['Soft clay', 'Clay', 3],
    ])(
      'makes %s without a break, though the game does not listen right after each',
      async (product, from, most) => {
        const { game, player, run } = play({ start: at(3248, 3250) });
        const water = product === 'Bucket of water' ? 0 : 8;
        for (let i = 0; i < 8; i++) game.give(from);
        for (let i = 0; i < water; i++) game.give('Bucket of water');
        const ticks: number[] = [];
        let last = 0;
        player.watch = () => {
          if (game.has(product) > last) ticks.push(game.tick);
          last = game.has(product);
        };
        const report = await run('make', make(product, 8));
        expect(report).toMatchObject({ status: 'done', items: { [product]: 8 } });
        expect(ticks).toHaveLength(8);
        expect((ticks.at(-1)! - ticks[0]!) / 7).toBeLessThanOrEqual(most);
      },
    );

    it('cooks as many as it was told to, and knows them by what they are made of', async () => {
      const { game, run } = play({ start: at(3248, 3248), random });
      game.bank.set('Raw shrimps', 40);
      const report = await run('make', make('raw shrimps', 5));
      expect(report).toMatchObject({ status: 'done', items: { Shrimps: 5 } });
    });

    it('says what burnt', async () => {
      let luck = 1;
      const dice = () => (luck = (luck * 16807) % 2147483647) / 2147483647;
      const { game, run } = play({ start: at(3248, 3248), random: dice });
      game.bank.set('Raw shrimps', 10);
      const report = await run('make', make('Shrimps'));
      expect(report.reason).toMatch(/Made \d Shrimps, \d failed/);
    });

    it('smiths in the window of the anvil', async () => {
      const { game, run } = play({ start: at(3248, 3248), random });
      for (const item of ['Hammer', 'Bronze bar']) game.bank.set(item, item === 'Hammer' ? 1 : 7);
      const report = await run('make', make('bronze daggers'));
      expect(report).toMatchObject({ items: { 'Bronze dagger': 7, Hammer: 1 } });
      expect(report.xp['smithing']).toBeCloseTo(87, 0);
    });

    it('chooses among pictures, and asks for the right number', async () => {
      const items = ['Knife', ...Array<string>(9).fill('Oak logs')];
      const { run } = play({ items, random });
      const report = await run('make', make('Oak shortbow', 7));
      expect(report).toMatchObject({
        status: 'done',
        items: { 'Oak shortbow': 7, 'Oak logs': -7 },
      });
    });

    it('says what is missing, and what level it takes', async () => {
      const { run } = play({ start: at(3248, 3248) });
      const short = await run('make', make('Bronze dagger'));
      expect(short.status).toBe('blocked');
      expect(short.reason).toMatch(/Not in the bag or the bank: Hammer, Bronze bar/);
      expect((await run('make', make('Oak longbow'))).reason).toMatch(/needs level 25 fletching/);
      expect((await run('make', make('oak table'))).reason).toMatch(/Something like it: Oak/);
    });
  });

  describe('spells', () => {
    const lost = (magic: number, items: string[] = []) => {
      const all = play({ start: at(2970, 3160), items });
      all.game.gain('magic', magic);
      return all;
    };
    const runes = ['Law rune', 'Air rune', 'Air rune', 'Air rune', 'Earth rune'];

    it('take the character over the sea, for the level and the runes', async () => {
      const { game, run } = lost(20_000, runes);
      const { status } = await run('travel', { place: '3225,3215,0', teleport: true });
      expect(status).toBe('done');
      expect(game.counts.ships).toBe(0);
      expect(game.bag).toEqual([]);
      expect(game.level('magic')).toBeGreaterThan(31);
    });

    it('hit from afar what is in view, and make the character go no nearer', async () => {
      const { game } = play({ start: at(3225, 3218), items: Array(9).fill('Air rune') });
      const ogre = (await game.snapshot()).npcs.find((q) => q.name === 'Ogre')!;
      const far = () => Math.max(Math.abs(ogre.x - game.me.x), Math.abs(ogre.z - game.me.z));
      while (game.bag.length > 0 && game.tick < 200) {
        await game.act({ do: 'cast', spell: 'Wind Strike', target: ogre.id });
        const { x, z } = (await game.snapshot()).npcs.find((q) => q.id === ogre.id)!;
        Object.assign(ogre, { x, z });
      }
      // One in five ticks, however often it is asked for.
      expect(game.tick).toBeGreaterThan(8 * 5);
      expect(far()).toBeGreaterThan(1);
      expect(game.look().stats['magic']!.xp).toBeGreaterThan(0);
    });

    it('do nothing without them', async () => {
      const cast = { do: 'cast', spell: 'Lumbridge teleport', target: null } as const;
      for (const { game } of [lost(20_000), lost(0, runes)]) {
        await game.act(cast);
        for (let i = 0; i < 5; i++) game.step();
        expect(game.me.x).toBe(2970);
      }
    });
  });

  describe('poison', () => {
    it('hurts every 30 ticks, less and less', () => {
      const { game } = play();
      game.gain('hitpoints', 100_000);
      const full = (game.hp = game.level('hitpoints'));
      game.poison(6);
      for (let i = 0; i < 90; i++) game.step();
      expect(game.damage['Poison']).toBe(2 + 1 + 1);
      expect(game.hp).toBe(full - 4);
    });

    it('is cured with what is in the bag, and stays away for a while', async () => {
      const { game, run } = play({ items: ['Antipoison(2)'] });
      const step = game.step.bind(game);
      game.step = () => {
        step();
        if (game.tick === 5 || game.tick === 40) game.poison(20);
      };
      await run('travel', { place: '3225,3225,0' });
      expect(game.bag[0]!.name).toBe('Antipoison(1)');
      while (game.tick < 100) game.step();
      expect(game.damage['Poison']).toBeUndefined();
    });
  });

  it('follows whoever walks on after having been clicked', async () => {
    for (const n of [0.3, 0.7]) {
      let i = 2;
      // The ogre sets out for a corner of its field all the time.
      const { game } = play({
        start: at(3225, 3218),
        random: () => [0.1, n > 0.5 ? 0.99 : 0, n][i++ % 3]!,
      });
      const ogre = (await game.snapshot()).npcs.find((q) => q.name === 'Ogre')!;
      await game.act({ do: 'interact', target: ogre.id, option: 'Attack' });
      for (let tick = 0; tick < 80; tick++) await game.snapshot();
      const { me, npcs } = await game.snapshot();
      const now = npcs.find((q) => q.id === ogre.id)!;
      expect([now.x, now.z]).not.toEqual([3225, 3230]);
      expect(Math.max(Math.abs(now.x - me.x), Math.abs(now.z - me.z))).toBe(1);
    }
  });

  it('keeps whom a script put there for its time, though the character leaves', async () => {
    const script = 'scripts/quests/quest_tale/guardian.rs2';
    const text = '[apnpc1,smith]\nnpc_add(coord, ogre, 200);';
    const guarded = new Land({
      list: (folder) => [
        ...files.list(folder),
        ...(folder === 'scripts' ? [script.slice('scripts/'.length)] : []),
      ],
      read: (folder, file) => (`${folder}/${file}` === script ? text : files.read(folder, file)),
    });
    const game = new Game(guarded, { start: at(3225, 3240), random: () => 0.5 });
    for (const skill of ['defence', 'hitpoints']) game.gain(skill, 5_000_000);
    const ogres = () => game.look().npcs.filter((n) => n.name === 'Ogre').length;
    const before = ogres();
    game.scripted.start('apnpc1,smith', {});
    expect(ogres()).toBe(before + 1);
    const [added] = game
      .look()
      .npcs.filter((n) => n.name === 'Ogre')
      .sort((a, b) => b.z - a.z);
    await game.act({ do: 'interact', target: added!.id, option: 'Attack' });
    for (let i = 0; i < 5; i++) game.step();
    game.me = at(3225, 3228);
    for (let i = 0; i < 50; i++) game.step();
    expect(ogres()).toBe(before + 1);
    for (let i = 0; i < 200; i++) game.step();
    expect(ogres()).toBe(before);
  });

  it('answers from afar where a script of a quest says so, such as through bars', async () => {
    const script = 'scripts/quests/quest_tale/captive.rs2';
    const text = '[apnpc1,smith]\n~chatnpc("Let me out!");';
    const captive = new Land({
      list: (folder) => [
        ...files.list(folder),
        ...(folder === 'scripts' ? [script.slice('scripts/'.length)] : []),
      ],
      read: (folder, file) => (`${folder}/${file}` === script ? text : files.read(folder, file)),
    });
    const ask = async (x: number) => {
      const game = new Game(captive, { start: at(x, 3230), danger: false, random: () => 0.5 });
      const { npcs } = await game.snapshot();
      const bert = npcs.find((n) => n.name === 'Bert')!;
      await game.act({ do: 'interact', target: bert.id, option: 'Talk-to' });
      for (let tick = 0; tick < 12; tick++) {
        const { me, dialogue } = await game.snapshot();
        if (dialogue) return [dialogue.text.join(' '), me.x];
      }
      return null;
    };
    expect(await ask(3218)).toEqual(['Let me out!', 3218]);
    // From farther off, only as near as needed.
    expect(await ask(3222)).toEqual(['Let me out!', 3220]);
  });

  it('turns somebody into something else for a while', async () => {
    const script = 'scripts/quests/quest_tale/curse.rs2';
    const text = '[opnpc1,smith]\nnpc_changetype(ogre, 5);';
    const cursed = new Land({
      list: (folder) => [
        ...files.list(folder),
        ...(folder === 'scripts' ? [script.slice('scripts/'.length)] : []),
      ],
      read: (folder, file) => (`${folder}/${file}` === script ? text : files.read(folder, file)),
    });
    const game = new Game(cursed, { start: at(3218, 3230), danger: false, random: () => 0.5 });
    const bert = (await game.snapshot()).npcs.find((n) => n.name === 'Bert')!;
    await game.act({ do: 'interact', target: bert.id, option: 'Talk-to' });
    const names = new Set<string>();
    let name = '';
    for (let tick = 0; tick < 25; tick++) {
      name = (await game.snapshot()).npcs.find((n) => n.id === bert.id)?.name ?? name;
      names.add(name);
    }
    expect([[...names], name]).toEqual([['Bert', 'Ogre'], 'Bert']);
  });

  it('shows for a while that somebody makes a move', async () => {
    const script = 'scripts/quests/quest_tale/wave.rs2';
    const text = '[opnpc1,smith]\nnpc_anim(human_wave, 0);';
    const land = new Land({
      list: (folder) => [
        ...files.list(folder),
        ...(folder === 'scripts' ? [script.slice('scripts/'.length)] : []),
      ],
      read: (folder, file) => (`${folder}/${file}` === script ? text : files.read(folder, file)),
    });
    const game = new Game(land, { start: at(3218, 3230), danger: false, random: () => 0.5 });
    const bert = async () => (await game.snapshot()).npcs.find((n) => n.name === 'Bert')!;
    await game.act({ do: 'interact', target: (await bert()).id, option: 'Talk-to' });
    let moves = '';
    for (let tick = 0; tick < 25; tick++) moves += (await bert()).animating ? 'x' : '.';
    expect(moves).toMatch(/^\.*x{3}\.+$/);
  });

  it('lets the character walk on after a push', async () => {
    const script = 'scripts/quests/quest_tale/push.rs2';
    const text = (east: number) => `[opnpc1,smith]
npc_settimer(4);

[ai_timer,smith]
npc_settimer(1000);
huntall(npc_coord, 15, 0);
if (huntnext = true) {
  if (p_finduid(uid) = true) {
    p_telejump(movecoord(coord, ${east}, 0, 0));
  }
}`;
    const land = (east: number) =>
      new Land({
        list: (folder) => [
          ...files.list(folder),
          ...(folder === 'scripts' ? [script.slice('scripts/'.length)] : []),
        ],
        read: (folder, file) =>
          `${folder}/${file}` === script ? text(east) : files.read(folder, file),
      });
    const way = async (east: number) => {
      const game = new Game(land(east), {
        start: at(3218, 3230),
        danger: false,
        random: () => 0.5,
      });
      const bert = (await game.snapshot()).npcs.find((n) => n.name === 'Bert')!;
      await game.act({ do: 'walk', x: bert.x + 1, z: bert.z });
      for (let i = 0; i < 12; i++) await game.snapshot();
      if (east !== 0) await game.act({ do: 'interact', target: bert.id, option: 'Talk-to' });
      await game.snapshot();
      const { x, z } = game.me;
      await game.act({ do: 'walk', x: x - 8, z });
      const seen: number[] = [];
      for (let i = 0; i < 14; i++) seen.push((await game.snapshot()).me.x - x);
      return seen;
    };
    const [free, back, on] = [await way(0), await way(1), await way(-1)];
    expect([free, back, on].map((seen) => seen.at(-1))).toEqual([-8, -8, -8]);
    // One tick is lost, and one step has to be taken twice, or none if the push went the same way.
    expect(back.indexOf(-8) - free.indexOf(-8)).toBe(2);
    expect(on.indexOf(-8) - free.indexOf(-8)).toBe(0);
  });

  it('is good enough for the live check', async () => {
    const { game, player } = play({ start: at(3245, 3245) });
    const check = new LiveCheck();
    await check.play(player, async () => {});
    expect(check.results.map((r) => [r.step, r.ok])).toEqual([
      ['log in', true],
      ['walk', true],
      ['bank', true],
      ['talk', true],
    ]);
    expect(game.counts.steps).toBeGreaterThan(15);
    const state = { ingame: true, detail: '' };
    expect(check.tick(state)).toBe('log out');
    expect(check.ok).toBe(false);
    expect(check.tick({ ...state, ingame: false })).toBe('over');
    expect(check.ok).toBe(true);
  });

  it('takes the character into a maze, and lets it out again', async () => {
    const { game, run } = play({ start: at(3205, 3205) });
    game.me = at(2891, 4555);
    game.step();
    // From wherever it was taken, so also from here.
    expect(game.befall('Maze')).toBe(true);
    await run('wait', { condition: 'x', limit_seconds: 0 });
    expect(game.events.solved).toEqual({ Maze: 1 });
  });

  it('has a mime to copy and a box to open', async () => {
    const { game, run } = play();
    game.befall('Mime');
    expect(game.me).toEqual(at(2008, 4762));
    await run('travel', { place: '3215,3205,0' });
    expect(game.events).toMatchObject({ solved: { Mime: 1 }, harmed: {} });
    game.befall('Strange box');
    await run('travel', { place: '3205,3205,0' });
    expect(game.events).toMatchObject({ solved: { 'Strange box': 1 }, harmed: {} });
    expect(game.bag).toEqual([{ name: 'Coins', count: 80 }]);
  });

  it('has a lamp that trains the skill that is picked, and that no bank takes', async () => {
    const { game, player, run } = play();
    game.give('Lamp');
    game.give('Oak logs');
    const everything = { deposit: 'all', withdraw: [] };
    const banked = await run('bank', everything);
    expect(banked).toMatchObject({ status: 'done', reason: /No bank takes Lamp/ });
    expect(game.bank.get('Oak logs')).toBe(1);
    // It is known now, so nobody tries again.
    game.give('Oak logs');
    expect(await run('bank', everything)).toMatchObject({ status: 'done' });
    expect(game.bag).toEqual([{ name: 'Lamp', count: 1 }]);

    const asked = await run('interact', { target: 'Lamp', option: 'Rub' });
    expect(asked).toMatchObject({ status: 'done', reason: /Now choose: 1\. Advance / });
    const option = Number(/(\d+)\. Advance cooking/.exec(asked.reason)![1]);
    const before = player.now!.stats['cooking']!.xp;
    const chosen = await run('choose', { option });
    expect(chosen).toMatchObject({ status: 'done', reason: /granted/, xp: { cooking: 10 } });
    expect(player.now!.stats['cooking']!.xp).toBe(before + 10);
    expect(game.bag).toEqual([]);
    expect(player.now!.window).toBeNull();

    game.give('Lamp');
    await player.next();
    const used = await run('use_lamp', { skill: 'cooking' });
    expect(used).toMatchObject({ status: 'done', xp: { cooking: 10 } });
    expect(game.bag).toEqual([]);
  });

  it('has a lamp used in the middle of a job, before a bank could refuse it', async () => {
    const { game, player } = play({ items: ['Bronze pickaxe'] });
    player.watch = () => (player.lampFor = 'cooking');
    const until = { count: 40, level: null, minutes: 20 };
    const args = { resource: 'pretty gem', area: null, when_full: 'bank', until };
    let given = false;
    const progress = () => {
      if (!given) game.give('Lamp');
      given = true;
    };
    const end = await runSkill(player, 'gather', args, { progress });
    expect(end).toMatchObject({ status: 'done', xp: { cooking: 10 } });
    expect(game.has('Lamp')).toBe(0);
  });

  it('plays the same game for the same numbers', async () => {
    const same = async () => {
      let n = 7;
      const random = () => (n = (n * 16807) % 2147483647) / 2147483647;
      const { game } = play({ start: at(3225, 3231), danger: true, random });
      for (let i = 0; i < 60; i++) game.step();
      return [game.hp, game.deaths, game.look().npcs];
    };
    expect(await same()).toEqual(await same());
  });
});

describe('the tables of the scripts', () => {
  it('are searched by a column, and have one or more values to an entry', () => {
    const text = {
      'scripts/a.constant': '^most = 9',
      'scripts/a.dbtable':
        '[pens]\ncolumn=animal,npc,INDEXED\ncolumn=area,coord,coord\ncolumn=note,string',
      'scripts/a.dbrow': [
        '[one]\ntable=pens\ndata=animal,sheep\ndata=area,0_50_50_1_2,^most\ndata=area,3,null',
        '[two]\ntable=pens\ndata=animal,cow\ndata=note,Moo, it says',
      ].join('\n'),
    };
    const content = openContent(filesFrom(new Map(Object.entries(text))));
    const tables = new Tables(content, new Library(content));
    expect(tables.rows('pens')).toEqual(['one', 'two']);
    expect(tables.rowsWith('pens:animal', 'cow')).toEqual(['two']);
    expect(tables.entries('one', 'pens:area')).toEqual([
      [expect.objectContaining({ x: 3201, z: 3202, level: 0 }), 9],
      [3, null],
    ]);
    expect(tables.entries('two', 'pens:note')).toEqual([['Moo, it says']]);
  });

  it('may name their numbers', () => {
    const text = '[drains]\ninputtype=int\noutputtype=int\ndefault=1\nval=^shield,12\nval=3,6';
    const named = new Land({
      list: (folder) => [
        ...files.list(folder),
        ...(folder === 'scripts' ? ['drains.enum', 'drains.constant'] : []),
      ],
      read: (folder, file) =>
        ({ 'drains.enum': text, 'drains.constant': '^shield = 14' })[file] ??
        files.read(folder, file),
    });
    expect(['14', '3', '4'].map((key) => named.lookUp('drains', key))).toEqual(['12', '6', '1']);
  });
});
