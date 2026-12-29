import { describe, expect, it } from 'vitest';
import type { Guard, NpcSeen, Snapshot, World } from '@harness/protocol';
import { describeBlows } from '../src/arms.ts';
import { Player, runSkill } from '../src/index.ts';
import { gives, runesToBring } from '../src/spells.ts';
import { betterForSpells, holdStaff, stavesFor } from '../src/staves.ts';
import { fakeBridge, item, npc, snapshot, unshelved } from './fake-bridge.ts';

const staff = (gives: string[], levels = {}) => ({
  ...{ slot: 3, levels, bonuses: { magicattack: 10 }, isStaff: true, gives },
});
const guard: Guard = {
  ...{ defence: 40, wits: 40, stab: 0, slash: 0, crush: 0, range: 0, magic: 0 },
};
const world = {
  ...unshelved,
  wearables: {
    'Staff of air': staff(['Air rune']),
    'Lava battlestaff': staff(['Earth rune', 'Fire rune'], { magic: 30, attack: 30 }),
    'Steel platebody': { slot: 4, levels: {}, bonuses: { magicattack: -30 } },
  },
  spells: {
    'Fire strike': {
      ...{ level: 13, most: 8, xp: 11.5, button: 5 },
      runes: { 'Mind rune': 1, 'Fire rune': 3, 'Air rune': 2 },
    },
  },
  shops: () => [
    {
      ...{ name: 'A staff shop', way: 50, general: false, pays: 0.4, delta: 0 },
      sells: [
        { item: 'Staff of air', price: 1500, count: 2 },
        { item: 'Air rune', price: 4, count: 500 },
      ],
    },
  ],
  ...{ hits: {}, foes: { Farmer: { 80: { hitpoints: 60, hit: 8, guard } } } },
  ...{
    hunters: {},
    foods: {},
    stacks: () => true,
    lairs: () => [],
    called: (name: string) => name,
    value: () => 4,
    sees: () => true,
    nearestBank: () => null,
    route: () => null,
    missing: () => null,
  },
} as unknown as World;
const level = (n: number) => ({ level: n, now: n, xp: 0 });
const mage = (worn: string[], bag: Record<string, number> = {}, n = 40): Snapshot =>
  snapshot({
    stats: Object.fromEntries(
      ['attack', 'strength', 'defence', 'hitpoints', 'magic'].map((skill) => [skill, level(n)]),
    ),
    worn: worn.map((name) => item(`w${world.wearables[name]!.slot}`, name)),
    inventory: Object.entries(bag).map(([name, count], i) => item(`i${i}`, name, [], count)),
  });
const { runes } = world.spells['Fire strike']!;

describe('a staff in the hand', () => {
  it('stands for its runes, whatever it is called', () => {
    const s = mage(['Lava battlestaff']);
    expect(gives(world, s, 'Fire rune')).toBe(true);
    expect(gives(world, s, 'Air rune')).toBe(false);
    expect(runesToBring(world, s, runes)).toEqual({ 'Mind rune': 1, 'Air rune': 2 });
  });

  it('is offered out of what there is, and from shops for what is left', () => {
    const all = stavesFor(world, mage([], { Coins: 2000 }), { 'Lava battlestaff': 1 }, [
      ...Object.keys(runes),
    ]);
    expect(all.map((x) => [x.name, x.isOwned, x.isAtHand])).toEqual([
      ['Lava battlestaff', true, true],
      ['Staff of air', false, true],
    ]);
    const [poor] = stavesFor(world, mage([]), { 'Lava battlestaff': 1 }, ['Air rune']);
    expect(poor).toMatchObject({ name: 'Staff of air', isAtHand: false });
    // It takes level 30.
    expect(stavesFor(world, mage([], {}, 20), { 'Lava battlestaff': 1 }, ['Fire rune'])).toEqual(
      [],
    );
  });

  it('is only told of if it saves more than what is held', () => {
    const tell = (worn: string[], bank: Record<string, number>) =>
      betterForSpells(world, mage(worn), bank, 'Fire strike', guard);
    expect(tell([], { 'Staff of air': 1 })).toContain('Staff of air from the bank');
    expect(tell(['Staff of air'], { 'Lava battlestaff': 1 })).toContain('Lava battlestaff');
    expect(tell(['Lava battlestaff'], { 'Staff of air': 1 })).toBeNull();
    expect(tell(['Lava battlestaff', 'Steel platebody'], {})).toMatch(
      /Steel platebody -30\. Fire strike hits \d+% of the time with it, and \d+% without/,
    );
  });

  it('is told of with what the spell does', () => {
    const s = mage(['Staff of air'], { 'Mind rune': 5, 'Fire rune': 9 });
    expect(describeBlows(world, s, 'Farmer', 80)).toMatch(/about \d+ from Fire strike/);
    expect(describeBlows(world, mage(['Staff of air']), 'Farmer', 80)).not.toContain('Fire strike');
  });
});

describe('a staff that is not in the hand', () => {
  const holder = (bag: string[], worn: string[] = []) => {
    const start = mage(worn, {});
    start.inventory = bag.map((name, i) => item(`i${i}`, name, ['Wield']));
    const t = fakeBridge(start, (a, s) => {
      if (a.do !== 'interact' || a.option !== 'Wield') return {};
      const slot = s.inventory.find((i) => i.id === a.target)!;
      return { worn: [slot], inventory: s.inventory.filter((i) => i !== slot) };
    });
    return new Player(t.bridge, new AbortController().signal, undefined, () => world);
  };
  const heldAfter = async (player: Player) => {
    await player.state();
    await holdStaff(player, runes);
    return player.now!.worn.map((i) => i.name);
  };

  it('is taken out of the bag if it saves more runes than what is held', async () => {
    expect(await heldAfter(holder(['Staff of air']))).toEqual(['Staff of air']);
    expect(await heldAfter(holder(['Staff of air', 'Lava battlestaff']))).toEqual([
      'Lava battlestaff',
    ]);
    expect(await heldAfter(holder(['Staff of air'], ['Lava battlestaff']))).toEqual([
      'Lava battlestaff',
    ]);
  });

  it('stays there if something else was put on instead of it', async () => {
    const player = holder(['Staff of air']);
    player.passed.add('Staff of air');
    expect(await heldAfter(player)).toEqual([]);
  });

  it('is named before runes are bought that it gives', async () => {
    const buy = async (bag: string[], item: string) => {
      const player = holder(bag);
      player.bank = { Coins: 5000 };
      const args = { shop: 'A staff shop', buy: [{ item, amount: 100 }], sell: [] };
      return (await runSkill(player, 'shop', args)).reason;
    };
    expect(await buy(['Staff of air'], 'Air rune')).toMatch(
      /^NOT STARTED YET: Staff of air is there already, .* stands for all Air runes/,
    );
    expect(await buy([], 'Air rune')).not.toContain('NOT STARTED');
  });

  it('is not put on together with another one for the same hand', async () => {
    const player = holder(['Staff of air', 'Lava battlestaff']);
    const items = ['Staff of air', 'Lava battlestaff'];
    const { status, reason } = await runSkill(player, 'equip', { items });
    expect(status).toBe('blocked');
    expect(reason).toMatch(/name one: Staff of air, Lava battlestaff\.$/);
    expect(player.now!.worn).toEqual([]);
  });

  it('is no news if it is fetched anyway', () => {
    const tell = (coming: string | null) =>
      betterForSpells(world, mage([]), { 'Staff of air': 1 }, 'Fire strike', guard, coming);
    expect(tell(null)).toContain('Staff of air from the bank');
    expect(tell('Staff of air')).toBeNull();
  });
});

describe('casting by hand', () => {
  const farmer = (id: string, change: Partial<NpcSeen>) =>
    npc(id, 'Farmer', ['Attack'], { level: 8, ...change });

  it('stays with whoever it has begun with, though others come nearer', async () => {
    const start = {
      ...mage([], { 'Mind rune': 90, 'Fire rune': 270, 'Air rune': 180 }),
      npcs: [farmer('n1', { steps: 3 }), farmer('n2', { steps: 5 })],
    };
    const left: Record<string, number> = { n1: 3, n2: 3 };
    const t = fakeBridge(start, (a, s) => {
      if (a.do !== 'cast') return {};
      left[a.target!]!--;
      const magic = { ...s.stats['magic']!, xp: s.stats['magic']!.xp + 11 };
      // The other one comes near and attacks, and the one that was hit walks off a little.
      const npcs = s.npcs
        .filter((n) => left[n.id]! > 0)
        .map((n) =>
          n.id === a.target
            ? { ...n, steps: 9, target: null }
            : { ...n, steps: 1, target: 'me' as const },
        );
      return { npcs, stats: { ...s.stats, magic } };
    });
    const player = new Player(t.bridge, new AbortController().signal, undefined, () => world);
    const args = {
      ...{ npc: 'Farmer', area: null, style: 'magic', spells: ['Fire strike'], loot: [] },
      until: { count: 2, level: null, minutes: null },
    };
    const { reason } = await runSkill(player, 'fight', args);
    expect(reason).toBe('Got 2. 2 kills.');
    const targets = t.actions.flatMap((a) => (a.do === 'cast' ? [a.target] : []));
    expect(targets).toEqual(['n1', 'n1', 'n1', 'n2', 'n2', 'n2']);
  });
});
