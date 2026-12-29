import type { Trains, Style, Way, Wearable } from '@harness/protocol';

const ways = (...all: [Trains, Style][]): Way[] => all.map(([trains, hits]) => ({ trains, hits }));
const blade = ways(
  ['attack', 'slash'],
  ['strength', 'slash'],
  ['shared', 'stab'],
  ['defence', 'slash'],
);
const point = ways(
  ['attack', 'stab'],
  ['strength', 'stab'],
  ['strength', 'slash'],
  ['defence', 'stab'],
);
const axe = ways(
  ['attack', 'slash'],
  ['strength', 'slash'],
  ['strength', 'crush'],
  ['defence', 'slash'],
);
const arm = (
  attack: number,
  [stab, slash, crush, strength]: number[],
  rate: number,
  its: Way[],
): Wearable => ({
  ...{ slot: 3, levels: { attack }, rate, ways: its },
  bonuses: {
    ...{ stabattack: stab!, slashattack: slash!, crushattack: crush! },
    strengthbonus: strength!,
  },
});
const armour = (slot: number, defence: number, all: number): Wearable => ({
  ...{ slot, levels: { defence } },
  bonuses: { stabdefence: all, slashdefence: all, crushdefence: all, rangedefence: all },
});

/** Some arms and armour with rough numbers of their own. */
export const wearables: Record<string, Wearable> = {
  'Bronze dagger': arm(1, [4, 2, -4, 3], 4, point),
  'Bronze sword': arm(1, [4, 3, -2, 5], 4, point),
  'Bronze axe': arm(1, [0, 4, 2, 5], 5, axe),
  'Bronze scimitar': arm(1, [1, 7, -2, 6], 4, blade),
  'Iron longsword': arm(1, [6, 15, -2, 16], 5, blade),
  'Steel longsword': arm(5, [9, 20, -2, 20], 5, blade),
  'Steel 2h sword': { ...arm(5, [-4, 27, 20, 30], 7, axe), isTwoHanded: true },
  'Rune scimitar': arm(40, [7, 45, -2, 44], 4, blade),
  'Rune longsword': arm(40, [38, 47, -2, 49], 5, blade),
  'Rune battleaxe': arm(40, [-2, 48, 43, 64], 6, axe),
  'Rune mace': arm(
    40,
    [20, -2, 39, 36],
    5,
    ways(['attack', 'crush'], ['strength', 'crush'], ['shared', 'stab'], ['defence', 'crush']),
  ),
  'Dragon longsword': { ...arm(60, [58, 69, -2, 71], 5, blade), quest: 'Lost City' },
  'Wooden shield': armour(5, 1, 4),
  'Iron platebody': armour(4, 1, 20),
  'Mithril platebody': armour(4, 20, 45),
  'Rune platebody': {
    ...armour(4, 40, 80),
    bonuses: { ...armour(4, 40, 80).bonuses, magicdefence: -6 },
  },
  'Dragonhide body': {
    ...armour(4, 40, 40),
    bonuses: { ...armour(4, 40, 40).bonuses, magicdefence: 20 },
  },
};
