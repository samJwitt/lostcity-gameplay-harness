import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Player, runSkill } from '@harness/core';
import { Atlas, buildKnowledge } from '@harness/knowledge';
import { withStaves } from '../../knowledge/test/staves.ts';
import { files } from '../../knowledge/test/world.ts';
import { Game, Land } from '../src/index.ts';

const all = withStaves(files);
let dir: string;
let atlas: Atlas;
let land: Land;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'staves-'));
  const file = path.join(dir, 'knowledge.sqlite');
  buildKnowledge(all, file, 'test');
  atlas = new Atlas(file);
  land = new Land(all);
});
afterAll(() => {
  atlas.close();
  rmSync(dir, { recursive: true });
});

const until = { count: 2, level: null, minutes: null };
const fight = {
  ...{ npc: 'ogre', area: null, style: 'magic', spell: 'Earth Dart', food: null, loot: null },
  until,
};

async function mage(held: string | null, runes: Record<string, number>, bag: string[] = []) {
  let n = 77;
  const random = () => (n = (n * 16807) % 2147483647) / 2147483647;
  const game = new Game(land, {
    ...{ start: { x: 3248, z: 3248, level: 0 }, danger: true, openDoors: 0, random },
    items: [...(held ? [held] : []), ...bag],
  });
  for (const [rune, count] of Object.entries(runes)) game.give(rune, count);
  for (const skill of ['attack', 'strength', 'defence', 'hitpoints', 'magic']) {
    game.gain(skill, 200_000);
  }
  game.hp = game.level('hitpoints');
  const player = new Player(game, new AbortController().signal, undefined, () => atlas);
  const run = (skill: string, args: object) => runSkill(player, skill, args);
  if (held) await run('equip', { items: [held] });
  const cast: string[] = [];
  const act = game.act.bind(game);
  game.act = (a) => {
    if (a.do === 'cast') cast.push(a.spell);
    return act(a);
  };
  return { game, run, cast };
}

describe('fighting with a staff in the hand', () => {
  it('has the game cast by itself, and only the other runes are used up', async () => {
    const { game, run, cast } = await mage('Breeze staff', { 'Earth rune': 200 });
    const report = await run('fight', fight);
    expect(report).toMatchObject({
      status: 'done',
      reason: expect.stringMatching(/^Got 2\. 2 kills\./),
    });
    expect(cast).toEqual([]);
    expect(report.xp['magic']).toBeGreaterThan(0);
    expect(report.xp['attack']).toBeUndefined();
    expect(game.has('Earth rune')).toBeLessThan(200);
  });

  it('casts for nothing what the staff has all the runes for', async () => {
    const { run, cast } = await mage('Breeze staff', {});
    const report = await run('fight', { ...fight, spell: 'Air Dart' });
    expect(report).toMatchObject({
      status: 'done',
      reason: expect.stringMatching(/^Got 2\. 2 kills\./),
    });
    expect(cast).toEqual([]);
  });

  it('does not go on with the staff itself when the runes are used up', async () => {
    const { game, run } = await mage('Breeze staff', { 'Earth rune': 3 });
    const report = await run('fight', { ...fight, until: { ...until, count: 50 } });
    expect(report.reason).toContain('not enough runes for Earth Dart');
    expect(report.xp['attack']).toBeUndefined();
    expect(game.has('Earth rune')).toBe(0);
  });

  it('casts each spell by hand where the game does not do it', async () => {
    const { run, cast } = await mage('Odd club', { 'Earth rune': 200 });
    const report = await run('fight', fight);
    expect(report).toMatchObject({
      status: 'done',
      reason: expect.stringMatching(/^Got 2\. 2 kills\./),
    });
    expect(new Set(cast)).toEqual(new Set(['Earth Dart']));
  });

  it('strikes with the staff when it is told to, though a spell was set before', async () => {
    const { game, run } = await mage('Breeze staff', { 'Earth rune': 200 });
    await run('fight', fight);
    const left = game.has('Earth rune');
    const report = await run('fight', { ...fight, style: 'attack', spell: null });
    expect(report).toMatchObject({ status: 'done' });
    expect(report.xp['attack']).toBeGreaterThan(0);
    expect(report.xp['magic']).toBeUndefined();
    expect(game.has('Earth rune')).toBe(left);
  });

  it('takes a staff out of the bag into the hand, and brings none of its runes', async () => {
    const { game, run, cast } = await mage(null, {}, ['Breeze staff']);
    game.bank.set('Air rune', 500);
    const report = await run('fight', { ...fight, spell: 'Air Dart' });
    expect(report).toMatchObject({
      status: 'done',
      reason: expect.stringMatching(/^Got 2\. 2 kills\./),
    });
    expect(game.worn).toContain('Breeze staff');
    expect(cast).toEqual([]);
    expect(game.bank.get('Air rune')).toBe(500);
  });

  it('says which weapon the staff took the place of', async () => {
    const { game, run } = await mage('Odd club', {});
    game.give('Breeze staff');
    const { reason } = await run('fight', { ...fight, spell: 'Air Dart' });
    expect(reason).toContain('Breeze staff is in the hand now in place of Odd club');
  });

  it('fetches a staff from the bank in place of its runes', async () => {
    const { game, run, cast } = await mage(null, {});
    game.bank.set('Breeze staff', 1);
    game.bank.set('Air rune', 500);
    const report = await run('fight', { ...fight, spell: 'Air Dart' });
    expect(report).toMatchObject({
      status: 'done',
      reason: expect.stringMatching(/^Got 2\. 2 kills\./),
    });
    expect(game.worn).toContain('Breeze staff');
    expect(cast).toEqual([]);
    expect(game.bank.get('Air rune')).toBe(500);
  });

  it('leaves the staff alone if something else was put on in its place', async () => {
    const { game, run } = await mage('Breeze staff', { 'Air rune': 200 }, ['Odd club']);
    await run('equip', { items: ['Odd club'] });
    const air = { ...fight, spell: 'Air Dart' };
    const first = await run('fight', air);
    expect(first.reason).toMatch(/^NOT STARTED YET: .*Breeze staff from BAG with equip/);
    const { reason, xp } = await run('fight', air);
    expect(reason).not.toContain('NOT STARTED');
    expect(xp['magic']).toBeGreaterThan(0);
    expect(game.worn).toContain('Odd club');
  });
});
