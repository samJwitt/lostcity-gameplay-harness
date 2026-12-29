import { describe, expect, it } from 'vitest';
import type { Attack, Guard, Snapshot, World } from '@harness/protocol';
import { blowsWith, describeBlows, describeMeans, weakestTo } from '../src/arms.ts';
import { Player, runSkill } from '../src/index.ts';
import { betterGear, describeGear, wearBest, type Against } from '../src/skills/gear.ts';
import { fakeBridge, item, npc, snapshot, unshelved } from './fake-bridge.ts';
import { wearables } from './wearables.ts';

const guard = (change: Partial<Guard> = {}): Guard => ({
  ...{ defence: 40, wits: 40, stab: 0, slash: 0, crush: 0, range: 0, magic: 0 },
  ...change,
});
const blows: Attack = { how: 'melee', against: 'slash', roll: 5000, most: 8 };
const spells: Attack = { how: 'magic', against: 'magic', roll: 5000, most: 8 };
const foe = (against: Guard, attacks = [blows]) => ({
  80: { hitpoints: 60, hit: 8, guard: against, attacks },
});
const world = {
  ...unshelved,
  wearables,
  shops: () => [],
  hits: {},
  foes: {
    Golem: foe(guard({ slash: 90, stab: 90 })),
    Wraith: foe(guard({ wits: 1, magic: -10 })),
    Farmer: foe(guard()),
    Sorcerer: foe(guard(), [spells]),
    Druid: foe(guard(), [blows, spells]),
  },
} as unknown as World;
const level = (n: number) => ({ level: n, now: n, xp: 0 });
const strong = (weapon: string | null, bag: string[] = [], done: string[] = []) =>
  snapshot({
    stats: Object.fromEntries(
      ['attack', 'strength', 'defence', 'hitpoints'].map((skill) => [skill, level(60)]),
    ),
    worn: weapon === null ? [] : [item('w3', weapon, ['Remove'])],
    inventory: bag.map((name, i) => item(`i${i}`, name, ['Wield'])),
    quests: { started: [], done },
  });
const names = (all: { name: string }[]) => all.map((i) => i.name);

describe('what is put on by itself', () => {
  it('is never worse than what is held already', () => {
    for (const held of ['Dragon longsword', 'Rune battleaxe', 'Rune mace', 'Rune longsword']) {
      const s = strong(held, ['Bronze dagger', 'Bronze sword', 'Iron longsword']);
      expect(betterGear(world, s)).toEqual([]);
    }
  });

  it('is what the levels and the quests that are done allow', () => {
    const bag = ['Dragon longsword'];
    expect(names(betterGear(world, strong('Bronze scimitar', bag, ['Lost City'])))).toEqual(bag);
    expect(betterGear(world, strong('Bronze scimitar', bag))).toEqual([]);
    const weak = { ...strong('Bronze scimitar', ['Rune scimitar']), stats: { attack: level(39) } };
    expect(betterGear(world, weak)).toEqual([]);
  });

  it('is not what somebody has taken off', async () => {
    const start = strong('Rune scimitar', ['Wooden shield']);
    start.worn.push(item('w4', 'Iron platebody', ['Remove']));
    const t = fakeBridge(start, (a, s) => {
      const off = a.do === 'interact' && s.worn.find((i) => i.id === a.target);
      if (!off) return {};
      return {
        worn: s.worn.filter((i) => i !== off),
        inventory: [...s.inventory, item('i9', off.name, ['Wear'])],
      };
    });
    const player = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    const args = { items: [], take_off: ['Iron platebody'] };
    expect((await runSkill(player, 'equip', args)).reason).toBe('Wearing: Rune scimitar.');
    const { now, meant, passed } = player;
    expect(names(betterGear(world, now!, meant, passed))).toEqual(['Wooden shield']);
    expect((await runSkill(player, 'equip', args)).reason).toBe('Not worn: Iron platebody.');
  });

  it('is not what somebody has just chosen another one over', async () => {
    const t = fakeBridge(strong('Rune scimitar', ['Rune mace']), (a, s) => {
      const slot = a.do === 'interact' && s.inventory.find((i) => i.id === a.target);
      if (!slot) return {};
      const [before] = s.worn;
      return {
        worn: [{ ...slot, id: 'w3' }],
        inventory: before ? [{ ...before, id: slot.id, options: ['Wield'] }] : [],
      };
    });
    const player = new Player(
      t.bridge,
      new AbortController().signal,
      () => {},
      () => world,
    );
    await runSkill(player, 'equip', { items: ['Rune mace'] });
    await runSkill(player, 'wait', { seconds: 1, for: null });
    expect(names(player.now!.worn)).toEqual(['Rune mace']);
    await runSkill(player, 'equip', { items: ['best'] });
    expect(names(player.now!.worn)).toEqual(['Rune scimitar']);
  });
});

describe('a weapon against somebody', () => {
  it('does by its own numbers and theirs', () => {
    const s = strong('Rune scimitar');
    const does = (weapon: string, against: Guard) =>
      blowsWith(world, s, weapon, against)!.perMinute;
    expect(does('Rune scimitar', guard())).toBeGreaterThan(does('Rune mace', guard()));
    const golem = guard({ slash: 90, stab: 90 });
    expect(does('Rune mace', golem)).toBeGreaterThan(does('Rune scimitar', golem));
  });

  it('is used with the button that trains the skill and gets through best', () => {
    const s = strong('Rune battleaxe');
    const button = (against: Guard, trains: 'attack' | 'strength' | 'defence') =>
      blowsWith(world, s, 'Rune battleaxe', against, trains)!.button;
    const golem = guard({ slash: 90 });
    expect(button(guard(), 'strength')).toBe(1);
    expect(button(golem, 'strength')).toBe(2);
    // Only strength can be trained by crushing with it.
    expect(button(golem, 'attack')).toBe(0);
    expect(button(golem, 'defence')).toBe(3);
  });

  it('is told of with what they are weakest to, if it matters', () => {
    expect(weakestTo(guard())).toBeNull();
    expect(weakestTo(guard({ slash: 90, stab: 90 }))).toBe('crush');
    const s = strong('Rune scimitar');
    expect(describeBlows(world, s, 'Golem', 80)).toMatch(
      /^takes about \d+ damage a minute from Rune scimitar, weakest to crush$/,
    );
    expect(describeBlows(world, s, 'Wraith', 80)).toMatch(
      /Rune scimitar, easy to hit with spells$/,
    );
  });

  it('is compared with the others that there are', () => {
    const s = strong('Rune scimitar', ['Rune mace']);
    const against = { guard: guard({ slash: 90, stab: 90 }), trains: 'strength' as const };
    expect(describeGear(world, s, {}, against)).toMatch(
      /^GEAR weapon \(now Rune scimitar, about \d+ damage a minute\): Rune mace from BAG with equip, about \d+ damage a minute$/,
    );
    expect(describeGear(world, s, {})).toBeNull();
  });
});

describe('armour against somebody', () => {
  const dressed = (body: string, bag: string[], held = 'Rune scimitar') => {
    const s = strong(held, bag, ['Dragon Slayer']);
    s.worn.push(item('w4', body, ['Remove']));
    return s;
  };
  const caster = { guard: guard(), attacks: [spells] };
  const fighter = { guard: guard(), attacks: [blows] };
  const best = (s: Snapshot, foe?: Against) =>
    names(betterGear(world, s, undefined, undefined, foe));

  it('is dragonhide against spells, and metal against blows', () => {
    const [plate, hide] = ['Rune platebody', 'Dragonhide body'];
    expect(best(dressed(plate, [hide]), caster)).toEqual([hide]);
    expect(best(dressed(hide, [plate]), caster)).toEqual([]);
    for (const foe of [undefined, fighter]) {
      expect(best(dressed(plate, [hide]), foe)).toEqual([]);
      expect(best(dressed(hide, [plate]), foe)).toEqual([plate]);
    }
  });

  it('is left on whoever shoots, for whom dragonhide is made', () => {
    expect(best(dressed('Dragonhide body', ['Rune platebody'], 'Oak shortbow'))).toEqual([]);
  });

  it('is told of with how much of the attacks gets through', () => {
    const s = dressed('Rune platebody', []);
    const bank = { 'Dragonhide body': 1 };
    const told = describeGear(world, s, bank, caster);
    const [, now, then] =
      /^GEAR body \(now Rune platebody, (\d+)% of attacks get through\): Dragonhide body from the bank, (\d+)% of attacks get through$/.exec(
        told ?? '',
      ) ?? [];
    expect(Number(now)).toBeGreaterThan(Number(then) + 5);
    expect(describeGear(world, s, bank, fighter)).toBeNull();
    expect(describeGear(world, s, bank)).toBeNull();
    expect(describeGear(world, dressed('Dragonhide body', []), { 'Rune platebody': 1 })).toBe(
      'GEAR body (now Dragonhide body, better against spells): Rune platebody from the bank',
    );
  });

  it('is put on for a fight with somebody who casts spells', async () => {
    const t = fakeBridge(dressed('Rune platebody', ['Dragonhide body']), (a, s) => {
      const on = a.do === 'interact' && s.inventory.find((i) => i.id === a.target);
      if (!on) return {};
      const off = s.worn.find((i) => i.id === 'w4')!;
      return {
        worn: [...s.worn.filter((i) => i !== off), item('w4', on.name, ['Remove'])],
        inventory: [item('i0', off.name, ['Wear'])],
      };
    });
    const player = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    await player.state();
    await wearBest(player, caster);
    expect(names(player.now!.worn)).toContain('Dragonhide body');
    await wearBest(player);
    expect(names(player.now!.worn)).toContain('Rune platebody');
  });

  it('goes with what the enemies are said to do', () => {
    expect(describeMeans(world, 'Farmer', 80)).toBe('');
    expect(describeMeans(world, 'Sorcerer', 80)).toBe(' with spells');
    expect(describeMeans(world, 'Druid', 80)).toBe(' with blows and spells');
  });
});

it('presses the button for the kind of blow that somebody is guarded against least', async () => {
  const buttons = [0, 1, 2, 3].map((value) => ({
    ...{ component: 90 + value, kind: 'select' as const, text: '' },
    sets: { variable: 43, value },
  }));
  const pressed = async (name: string) => {
    const t = fakeBridge(
      {
        ...strong('Rune battleaxe'),
        inventory: [item('i1', 'Lobster', ['Eat'])],
        openTabs: ['inventory', 'combat'],
        npcs: [npc('n1', name, ['Attack'], { level: 80, steps: 1 })],
        side: { component: 5855, text: [], buttons, items: [], design: false },
      },
      (a, s) =>
        a.do === 'interact'
          ? { npcs: [], stats: { ...s.stats, strength: { ...level(60), xp: 9 } } }
          : {},
    );
    const known = { ...world, lairs: () => [], nearestBank: () => null } as unknown as World;
    const player = new Player(
      t.bridge,
      new AbortController().signal,
      () => {},
      () => known,
    );
    const until = { count: 1, level: null, minutes: null };
    const report = await runSkill(player, 'fight', {
      npc: name,
      area: null,
      style: 'strength',
      until,
    });
    expect(report.reason).toBe('Got 1. 1 kills.');
    return t.actions.flatMap((a) => (a.do === 'press' ? [a.component] : []));
  };
  expect(await pressed('Farmer')).toEqual([91]);
  expect(await pressed('Golem')).toEqual([92]);
});
