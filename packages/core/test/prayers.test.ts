import { describe, expect, it } from 'vitest';
import type { Snapshot, Spot, World } from '@harness/protocol';
import { altarOnWay, describeAltar, describePrayers, prayersAsked } from '../src/prayers.ts';
import { item, snapshot } from './fake-bridge.ts';

const prayer = (level: number, does: string, drain: number, ...excludes: string[]) => ({
  ...{ level, variable: level, does, drain, excludes },
});
const prayers = {
  'Rock Skin': prayer(10, 'Increases your defence by 10%', 6, 'Steel Skin'),
  'Protect Item': prayer(25, 'Keep 1 extra item if you die', 2),
  'Steel Skin': prayer(28, 'Increases your defence by 15%', 12, 'Rock Skin'),
  'Protect from Missiles': prayer(40, 'Protection from ranged attacks', 12, 'Protect from Melee'),
  'Protect from Melee': prayer(43, 'Protection from close attacks', 12, 'Protect from Missiles'),
};
const at = (x: number, z = 3100): Spot => ({ x, z, level: 0 });
const from = at(3100);
const away = (a: Spot, b: Spot) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));

/** A plain with altars on it. Beyond the sea there is no way, or only one with a ship. */
function plain(altars: { x: number; strong?: boolean; z?: number }[], sea = Infinity, ship = 0) {
  const crosses = (a: Spot, b: Spot) => a.x > sea !== b.x > sea;
  const way = (a: Spot, b: Spot) => away(a, b) + (crosses(a, b) ? ship : 0);
  return {
    prayers,
    wearables: { 'Holy symbol': { slot: 2, levels: {}, bonuses: { prayerbonus: 15 } } },
    stations: (me: Spot) =>
      altars
        .map(({ x, z, strong }) => ({ ...at(x, z), strong }))
        .filter((a) => ship > 0 || !crosses(me, a))
        .map(({ strong, ...a }) => ({
          ...{ ...a, kind: 'altar', count: 1, bank: null, way: way(me, a) },
          attackers: strong ? [{ name: 'Demon', level: 80, often: 1 }] : [],
        })),
    route: (a: Spot, b: Spot) =>
      ship === 0 && crosses(a, b) ? null : { steps: [{ ...b }], cost: way(a, b), short: 0 },
  } as unknown as World;
}

const praying = (level: number, now = level, change: Partial<Snapshot> = {}) => {
  const s = snapshot({ me: { ...snapshot().me, ...from }, ...change });
  return { ...s, stats: { ...s.stats, prayer: { level, now, xp: 0 } } };
};

describe('the way by an altar', () => {
  const s = praying(43, 5);

  it('is the one that takes the least more, and not the one that is nearest', () => {
    const world = plain([{ x: 3080 }, { x: 3150 }]);
    expect(altarOnWay(world, s, at(3200), 60)).toMatchObject({ x: 3150 });
    expect(altarOnWay(world, s, from, 60)).toMatchObject({ x: 3080 });
  });

  it('may be far, but no farther than was said', () => {
    const world = plain([{ x: 2950 }]);
    expect(altarOnWay(world, s, at(3200), 60)).toBeNull();
    expect(altarOnWay(world, s, at(3200), 400)).toMatchObject({ x: 2950 });
  });

  it('does not lead over the sea, past somebody strong, or into the Wilderness', () => {
    expect(altarOnWay(plain([{ x: 3150 }], 3120), s, from, 400)).toBeNull();
    expect(altarOnWay(plain([{ x: 3150 }], 3120, 300), s, from, 400)).toBeNull();
    expect(altarOnWay(plain([{ x: 3110, strong: true }]), s, from, 400)).toBeNull();
    const wild = plain([{ x: 3100, z: 3600 }]);
    expect(altarOnWay(wild, s, at(3100, 3500), 600)).toBeNull();
    expect(altarOnWay(wild, s, at(3100, 3500), 600, true)).toMatchObject({ z: 3600 });
  });

  it('is not taken without a known way on from there', () => {
    expect(altarOnWay(plain([{ x: 3110 }], 3120), s, at(3200), 400)).toBeNull();
  });

  it('is told in words', () => {
    expect(describeAltar(plain([{ x: 3080 }]), s)).toBe(
      'the nearest altar is at 3080,3100,0, 20 steps away',
    );
    expect(describeAltar(plain([]), s)).toContain('no altar can be reached');
  });
});

describe('prayers', () => {
  const world = plain([]);

  it('are told apart by what they are for, whatever the letters', () => {
    const asked = ['steel skin', 'Protect Items', 'Protect from melee', 'Protect from Missiles'];
    expect(prayersAsked(world, praying(43), asked)).toEqual({
      wards: ['Protect from Melee', 'Protect from Missiles'],
      boosts: ['Steel Skin', 'Protect Item'],
    });
    expect(prayersAsked(null, praying(1), [])).toEqual({ wards: [], boosts: [] });
  });

  it('are listed with what they do and how long the points last', () => {
    expect(describePrayers(world, praying(9))).toBeNull();
    // 30 points of 60 ticks each, a tenth of that in ticks a point for Rock Skin: 3 minutes.
    expect(describePrayers(world, praying(30))).toBe(
      'PRAYERS for these fights, with how many minutes all 30 points last for each alone: Rock Skin (+10% defence, 3), Protect Item (keep 1 extra item if you die, 9), Steel Skin (+15% defence, 1.5). LATER Protect from Missiles from prayer 40',
    );
    const holy = praying(30, 30, { worn: [item('w1', 'Holy symbol')] });
    expect(describePrayers(world, holy)).toContain('Rock Skin (+10% defence, 4.5)');
  });
});
