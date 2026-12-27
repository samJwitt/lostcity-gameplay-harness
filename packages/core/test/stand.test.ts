import { describe, expect, it } from 'vitest';
import type { NpcSeen, Snapshot, World } from '@harness/protocol';
import { Player, runSkill } from '../src/index.ts';
import { fakeBridge, item, npc, snapshot, thing } from './fake-bridge.ts';

const KINDS = ['Melee', 'Missiles', 'Magic'];
const prayers = Object.fromEntries(
  KINDS.map((kind, i) => [`Protect from ${kind}`, { level: 37 + i, variable: 95 + i }]),
);

interface Place {
  /** How many tiles there are to each side of where the character stands. */
  room: number;
  now: number;
  foe?: Partial<NpcSeen>;
  meals?: number;
  prayer?: number;
  /** What the prayer has to be against. */
  kind?: string;
  /** A door out of its reach. It takes 3 ticks to get to it, if nothing else is clicked. */
  door?: boolean;
}

/** A titan follows the character for as long as it lives, and hits for 2 every third tick. */
function game({ room, now, foe = {}, meals = 0, prayer = 1, kind = 'Melee', door }: Place) {
  const bare = snapshot();
  const start = { ...bare, me: { ...bare.me, combatLevel: 40 } };
  const { x, z } = start.me;
  const stats = {
    hitpoints: { level: 40, now, xp: 0 },
    prayer: { level: prayer, now: prayer, xp: 0 },
    attack: { level: 40, now: 40, xp: 0 },
  };
  const titan = npc('n1', 'Titan', ['Attack'], {
    ...{ level: 60, target: 'me', health: 1, steps: 1, x: x + 1, z },
    ...foe,
  });
  const food = Array.from({ length: meals }, (_, i) => item(`i${i}`, 'Trout', ['Eat']));
  let attacks = false;
  let opensAt = Infinity;
  let least = now;
  const within = (to: number, from: number) => Math.min(from + room, Math.max(from - room, to));
  const t = fakeBridge(
    {
      ...{ ...start, stats, npcs: [titan], inventory: food, openTabs: ['prayer'], prayers: [] },
      scenery: door ? [thing('l1', 'Door', ['Open'])] : [],
    },
    (a, s) => {
      opensAt = a.do === 'interact' && a.option === 'Open' ? s.tick + 3 : Infinity;
      if (a.do === 'walk') {
        attacks = false;
        return { me: { ...s.me, x: within(a.x, x), z: within(a.z, z) } };
      }
      if (a.do === 'tab') return { tab: a.tab, side: a.tab === 'prayer' ? side(s) : null };
      if (a.do === 'press') return { prayers: [a.component] };
      if (a.do !== 'interact') return {};
      attacks = a.option === 'Attack';
      if (a.option !== 'Eat') return {};
      const hitpoints = { ...s.stats['hitpoints']!, now: s.stats['hitpoints']!.now + 10 };
      const inventory = s.inventory.filter((i) => i.id !== a.target);
      return { inventory, stats: { ...s.stats, hitpoints } };
    },
    (s) => {
      const [it] = s.npcs;
      if (!it) return {};
      if (s.tick >= opensAt) return { me: { ...s.me, x: x + 20 }, npcs: [], scenery: [] };
      const isFar = Math.abs(s.me.x - x) > 12 || Math.abs(s.me.z - z) > 12;
      if (isFar || it.health === 0) return { npcs: [] };
      const { hitpoints, attack } = s.stats;
      const isStopped = s.prayers?.includes(prayers[`Protect from ${kind}`]!.variable);
      const left = hitpoints!.now - (s.tick % 3 === 0 && !isStopped ? 2 : 0);
      least = Math.min(least, left);
      return {
        npcs: [
          {
            ...it,
            x: s.me.x + 1,
            z: s.me.z,
            health: Math.max(0, it.health! - (attacks ? 0.1 : 0)),
          },
        ],
        stats: {
          ...s.stats,
          hitpoints: { ...hitpoints!, now: left },
          attack: { ...attack!, xp: attack!.xp + (attacks ? 4 : 0) },
        },
      };
    },
  );
  const world = {
    ...{ foods: { Trout: 10 }, value: () => 1, recipes: [], hits: {}, foes: {}, prayers },
    snags: () => [],
    ...{ nearestBank: () => null, route: () => null, stacks: () => false, around: () => null },
    ...{ lairs: () => [], isArms: () => false, spells: {} },
  } as unknown as World;
  const one = new Player(t.bridge, new AbortController().signal, undefined, () => world);
  const attacked = () => t.actions.filter((a) => a.do === 'interact' && a.option === 'Attack');
  return { t, one, attacked, least: () => least };
}

const side = (s: Snapshot) => ({
  ...{ component: 1, text: [], items: [], design: false },
  buttons: Object.values(prayers).map(({ variable }) => ({
    ...{ component: variable, text: '', kind: 'press' as const },
    sets: { variable, value: s.prayers?.includes(variable) ? 0 : 1 },
  })),
});

const kill = { npc: 'Titan', until: { count: 1, minutes: null, level: null }, style: 'keep' };
/** Whom the character keeps away from, whatever it is doing. */
const strong = { level: 90 };
const long = { limit_seconds: 1, condition: '' };

describe('a place with no way out', () => {
  it('goes on with the fight that it cannot leave, and says so', async () => {
    const { one, attacked } = game({ room: 2, now: 15 });
    const end = await runSkill(one, 'fight', kill);
    expect(end).toMatchObject({ status: 'done' });
    expect(end.reason).toMatch(/1 kills\..* THERE WAS NO WAY OUT from Titan, level 60, at 3\d+,/);
    expect(attacked().length).toBeGreaterThan(1);
  });

  it('runs away as before where there is a way, and fights no more', async () => {
    const { one, attacked } = game({ room: 99, now: 15 });
    const end = await runSkill(one, 'fight', kill);
    expect(end.reason).toMatch(/^Ran away from Titan, level 60/);
    expect(end.reason).not.toContain('NO WAY OUT');
    expect(attacked()).toHaveLength(1);
  });

  it('goes on with what it was at first, as that may lead out', async () => {
    const { one, t, attacked } = game({ room: 2, now: 30, foe: strong, door: true });
    const end = await runSkill(one, 'interact', { target: 'Door', option: 'Open' });
    expect(t.actions.some((a) => a.do === 'interact' && a.option === 'Open')).toBe(true);
    expect(attacked()).toEqual([]);
    expect(end.reason).not.toContain('NO WAY OUT');
  });

  it('fights back in the middle of something else, and eats', async () => {
    const { one, t, attacked, least } = game({ room: 2, now: 18, meals: 3, foe: strong });
    const end = await runSkill(one, 'wait', long);
    expect(end.reason).toContain('THERE WAS NO WAY OUT from Titan');
    expect(attacked().length).toBeGreaterThan(0);
    expect(t.game.now.npcs).toEqual([]);
    expect(least()).toBeGreaterThan(5);
  });

  it('tries the prayers that may help one after the other, and turns them off at the end', async () => {
    const { one, t, least } = game({ room: 2, now: 38, prayer: 43, kind: 'Missiles', foe: strong });
    await runSkill(one, 'wait', long);
    const pressed = t.actions.flatMap((a) => (a.do === 'press' ? [a.component] : []));
    const [melee, missiles] = Object.values(prayers).map((p) => p.variable);
    // The last press turns it off again.
    expect(pressed).toEqual([melee, missiles, missiles]);
    expect(least()).toBeGreaterThan(5);
  });

  it('gives up with the reason when it cannot get at whoever attacks', async () => {
    const { one } = game({
      room: 2,
      now: 30,
      foe: { ...strong, steps: null, options: ['Talk-to'] },
    });
    one.world!.hits['Titan'] = { 60: 20 };
    const end = await runSkill(one, 'wait', long);
    expect(end).toMatchObject({ status: 'interrupted' });
    expect(end.reason).toMatch(/^Titan, .* cannot be hurt from here\. THERE WAS NO WAY OUT/);
  });
});
