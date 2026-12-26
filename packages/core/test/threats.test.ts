import { afterAll, describe, expect, it } from 'vitest';
import { Player, runSkill } from '../src/index.ts';
import { inTheWay, isPassable, learnHunters, nextBlows } from '../src/threats.ts';
import { fakeBridge, item, npc, snapshot } from './fake-bridge.ts';

learnHunters({
  'Small rat': { range: 1, hits: { 6: 1, 30: 4 } },
  Brute: { range: 1, hits: { 14: 2, 28: 4 } },
});
afterAll(() => learnHunters({ 'Small rat': { range: 1 }, Brute: { range: 1 } }));

const hitpoints = (now: number, level = 10) => ({
  stats: { ...snapshot().stats, hitpoints: { level, now, xp: 1154 } },
});

describe('walking past creatures that attack', () => {
  const near = (name: string, level: number) => npc('n1', name, ['Attack'], { level, steps: 2 });

  it('goes by how hard they hit and by the hitpoints of the moment', () => {
    const passable = (name: string, level: number, now: number) =>
      isPassable(snapshot(hitpoints(now, Math.max(now, 10))), near(name, level));
    expect([4, 3].map((now) => passable('Small rat', 6, now))).toEqual([true, false]);
    // The same creature on another level, and one that the character grows out of fearing.
    expect(passable('Small rat', 30, 10)).toBe(false);
    expect([10, 12, 13, 40].map((now) => passable('Brute', 28, now))).toEqual([
      ...[false, false, true, true],
    ]);
    // Of others nothing is known.
    expect(passable('Stranger', 1, 40)).toBe(false);
  });

  it('fears fire less behind the shield against it', () => {
    learnHunters({ Dragon: { range: 1, hits: { 83: 70 }, shielded: { 83: 10 } } });
    const npcs = [npc('n1', 'Dragon', ['Attack'], { level: 83, target: 'me' })];
    const shield = { ...item('w1', 'Dragonfire shield'), slot: 5 };
    expect(nextBlows(snapshot({ npcs }))).toBe(70);
    expect(nextBlows(snapshot({ npcs, worn: [shield] }))).toBe(10);
  });

  it('keeps away from the others only', () => {
    const npcs = [near('Small rat', 6), { ...near('Brute', 28), id: 'n2' }];
    const s = snapshot({ ...hitpoints(4), npcs });
    expect(inTheWay(s).map((n) => n.name)).toEqual(['Brute']);
  });

  it('walks on instead of fighting back', async () => {
    const rat = npc('n1', 'Small rat', ['Attack'], { level: 6, target: 'me' });
    const start = snapshot({ ...hitpoints(6), npcs: [rat] });
    const { x, z } = start.me;
    // Each time the rat bites, the character stops. It takes three walks to arrive.
    let walks = 0;
    const t = fakeBridge(start, (a, s) =>
      a.do === 'walk' ? { me: { ...s.me, x: x + 4 * ++walks, moving: false, target: 'n1' } } : {},
    );
    const player = new Player(t.bridge, new AbortController().signal);
    const report = await runSkill(player, 'travel', { place: `${x + 12},${z}` });
    expect(report.status).toBe('done');
    expect(t.actions.filter((a) => a.do === 'interact')).toEqual([]);
    expect(t.actions.some((a) => a.do === 'walk' && a.avoid)).toBe(false);
  });
});
