import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Player, runSkill } from '@harness/core';
import { Atlas, buildKnowledge } from '@harness/knowledge';
import { files } from '../../knowledge/test/world.ts';
import { Game, Land, type GameOptions } from '../src/index.ts';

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
  land = new Land(files);
});
afterAll(() => {
  atlas.close();
  rmSync(dir, { recursive: true });
});

function play(options: Partial<GameOptions> = {}) {
  const game = new Game(land, { start: HOME, danger: false, openDoors: 0, ...options });
  const player = new Player(game, new AbortController().signal, undefined, () => atlas);
  const run = (skill: string, args: object) => runSkill(player, skill, args);
  return { game, run };
}

describe('the simulated game', () => {
  it('stops at walls and lets through at doors', async () => {
    const { game, run } = play();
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

  it('kills, and leaves on the ground what is lost', async () => {
    const { game } = play({
      start: at(3225, 3231),
      danger: true,
      items: ['Pot', 'Bucket', 'Shortbow', 'Bread', 'Bones'],
    });
    for (let i = 0; i < 400 && game.deaths === 0; i++) game.step();
    expect(game.deaths).toBe(1);
    expect(game.damage['Ogre']).toBeGreaterThanOrEqual(10);
    expect(game.bag).toHaveLength(3);
    expect(game.bag[0]!.name).toBe('Shortbow');
    expect(game.loot).toHaveLength(2);
  });

  it('keeps things in the bank', async () => {
    const { game, run } = play({ start: at(3248, 3248), items: ['Pot', 'Pot', 'Bucket'] });
    const withdraw = [{ item: 'Coins', amount: 7 }];
    const report = await run('bank', { deposit: 'all', withdraw });
    expect(report.status).toBe('done');
    expect([game.has('Pot'), game.has('Coins')]).toEqual([0, 7]);
    expect(Object.fromEntries(game.bank)).toEqual({ Coins: 18, Pot: 2, Bucket: 1 });
  });

  it('sells and buys in shops, with what is in the bank', async () => {
    const { game, run } = play({ start: at(3248, 3248), items: ['Pot'] });
    game.bank.set('Oak logs', 12);
    const sell = [{ item: 'oak_logs', amount: null }];
    const sold = await run('shop', { shop: 'general store', buy: [], sell });
    // The price falls from 8 coins, so it stops early.
    expect(sold).toMatchObject({ status: 'done' });
    expect(sold.reason).toMatch(/^Sold Oak logs×10 for 49 coins. The price of Oak logs has fallen/);
    expect(game.has('Oak logs')).toBe(2);
    const buy = [{ item: 'Bronze pickaxe', amount: 2 }];
    const wrong = await run('shop', { shop: 'general store', buy, sell: [] });
    expect(wrong.status).toBe('blocked');
    expect(wrong.reason).toMatch(/no Bronze pickaxe/);
    const bought = await run('shop', { shop: "Bert's Picks", buy, sell: [] });
    expect(bought).toMatchObject({ status: 'done', items: { 'Bronze pickaxe': 2 } });
    expect(bought.reason).toBe('Bought Bronze pickaxe×2 for 20 coins.');
  });

  it('keeps some coins, and says who sells what', async () => {
    const { game, run } = play({ coins: 40 });
    game.bank.clear();
    const statue = [{ item: 'Statue', amount: null }];
    const dear = await run('shop', { shop: 'Hometown General Store', buy: statue, sell: [] });
    expect(dear.status).toBe('blocked');
    const other = await run('shop', { shop: 'Bert', buy: statue, sell: [] });
    expect(other.reason).toContain('Statue is sold at: Hometown General Store (130 coins).');
    expect(game.has('Coins')).toBe(40);
  });

  it('sells several things in one go, and says where to buy what a shop lacks', async () => {
    const { game, run } = play();
    game.bank.set('Oak logs', 50);
    game.bank.set('Pretty gem', 50);
    const sell = ['Oak logs', 'Pretty gem'].map((item) => ({ item, amount: null }));
    const buy = [{ item: 'Bronze pickaxe', amount: 1 }];
    const { reason } = await run('shop', { shop: 'general store', buy, sell });
    expect(reason).toMatch(/Sold Oak logs×\d+, Pretty gem×\d+ for/);
    expect(reason).toContain("Bronze pickaxe is sold at: Bert's Picks (10 coins).");
  });

  it('says where to buy a missing tool, and leaves the choice to the model', async () => {
    const { game, run } = play();
    game.bank.set('Oak logs', 50);
    const until = { count: 1, level: null, minutes: 1 };
    const args = { resource: 'copper_ore', area: '3205,3205', when_full: 'bank', until };
    const report = await run('gather', args);
    expect(report.status).toBe('blocked');
    expect(report.reason).toContain(
      "Bert's Picks (Bronze pickaxe for 10 coins). There are 25 coins",
    );
    expect(Object.fromEntries(game.bank)).toEqual({ Coins: 25, 'Oak logs': 50 });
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
