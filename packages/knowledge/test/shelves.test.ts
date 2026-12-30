import { describe, expect, it } from 'vitest';
import { parseConfigs, type Content } from '../src/content.ts';
import { readShelves, type Known } from '../src/shelves.ts';

/** Items by file, each with its name and settings, and numbered as they come. */
const ITEMS: Record<string, [name: string, ...settings: string[]][]> = {
  'skill_magic/configs/runes.obj': [['Law rune'], ['Soul rune'], ['Earth rune'], ['Air rune']],
  'skill_firemaking/logs.obj': [
    ['Yew logs', 'model=logs', 'cost=160'],
    ['Tinderbox', 'model=box'],
    ['Oak logs', 'model=logs', 'cost=20'],
    ['Logs', 'model=logs', 'cost=4'],
  ],
  'skill_combat/knives.obj': [
    ['Bronze knife', 'model=knife', 'category=weapon_thrown'],
    ['Bronze dart', 'model=dart', 'category=weapon_thrown'],
    ['Iron arrow', 'model=arrow', 'category=arrows'],
    ['Rune arrow', 'model=arrow', 'category=arrows'],
    ['Bronze arrow', 'model=arrow', 'category=arrows'],
    ['Iron knife', 'model=knife', 'category=weapon_thrown'],
    ['Bronze knife(p)', 'model=knife_p', 'category=weapon_thrown'],
    ['Iron knife(p)', 'model=knife_p', 'category=weapon_thrown'],
  ],
  'skill_combat/daggers.obj': [
    ['Rune dagger', 'cost=8000'],
    ['Bronze helm', 'cost=44'],
    ['Iron helm', 'cost=154'],
    ['Rune helm', 'cost=35200'],
    ['Iron dagger', 'cost=35'],
    ['Black dagger', 'cost=1'],
    ['Bronze sword', 'cost=60'],
    ['Black dagger(p)', 'cost=240'],
    ['Steel dagger', 'cost=125'],
  ],
  'skill_herblore/potions.obj': [
    ['Attack potion(3)', 'category=potion'],
    ['Agility potion(4)', 'category=potion'],
    ['Attack potion(4)', 'category=potion'],
  ],
  'skill_cooking/food.obj': [['Shark'], ['Shrimps']],
  'skill_prayer/bones.obj': [
    ['Dragon bones', 'category=bones'],
    ['Bones', 'category=bones'],
  ],
  'skill_mining/picks.obj': [
    ['Iron pickaxe', 'category=weapon_pickaxe'],
    ['Bronze pickaxe', 'category=weapon_pickaxe'],
  ],
  'skill_mining/ores.obj': [
    ['Coal', 'model=ore', 'cost=45'],
    ['Silver ore', 'model=ore', 'cost=75'],
    ['Copper ore', 'model=ore', 'cost=3'],
  ],
  'skill_crafting/gems.obj': [
    ['Ruby', 'category=gem'],
    ['Emerald', 'category=gem'],
    ['Sapphire', 'category=gem'],
    ['Dragonstone', 'model=stone'],
    ...['ruby', 'emerald', 'sapphire', 'dragonstone'].map((gem): [string, string] => [
      `Uncut ${gem}`,
      'model=uncut',
    ]),
    ...['Ruby', 'Sapphire', 'Dragonstone'].map((gem): [string, string] => [
      `${gem} ring`,
      'model=ring',
    ]),
    ['Dragon necklace', 'category=gem'],
    ['Dragon leather', 'model=hide'],
    ['Chisel'],
  ],
  'skill_crafting/amulets.obj': [
    ['Amulet of power', 'cost=3525'],
    ['Amulet of glory', 'cost=17625'],
    ['Amulet of glory(1)', 'cost=17625'],
    ['Amulet of glory(2)', 'cost=17625'],
  ],
  // The first key there is comes long before the spade, but is for something else.
  'quests/quest_ball/ball.obj': [['Key (shed)'], ['Ball']],
  'minigames/game_trail/trail.obj': [['Spade'], ['Key (clue 1)'], ['Chart'], ['Key (clue 2)']],
};

const configs = Object.entries(ITEMS).flatMap(([file, items]) =>
  items.flatMap(([name, ...settings]) =>
    parseConfigs(
      [`[${name.toLowerCase().replace(/\W/g, '_')}]`, `name=${name}`, ...settings].join('\n'),
      file,
    ),
  ),
);
const content: Pick<Content, 'files' | 'configs' | 'pack'> = {
  // Something is done with each of them.
  files: (extension) =>
    extension === 'rs2' ? [{ file: 'all.rs2', text: configs.map((c) => c.name).join('\n') }] : [],
  configs: () => new Map(configs.map((c) => [c.name, c])),
  pack: () => new Map(configs.map((c, id) => [id, c.name])),
};
const recipe = (product: string, skill: string, level: number): Known['recipes'][number] => ({
  ...{ product, skill, level, xp: 5, makes: 1, materials: [], tools: [] },
  ...{ leaves: [], stations: null, chance: null, how: { use: [] } },
});
const worn = (slot: number, bonuses: Record<string, number>, levels = {}) => ({
  ...{ slot, levels, bonuses },
});
const blade = (attack?: number) => worn(3, { stabattack: 5 }, attack ? { attack } : {});
const known: Known = {
  wearables: {
    'Bronze knife': worn(3, { rangebonus: 3 }),
    'Iron knife': worn(3, { rangebonus: 4 }),
    'Bronze dart': worn(3, { rangebonus: 1 }),
    'Bronze helm': worn(0, { stabattack: 1 }, { defence: 1 }),
    'Iron helm': worn(0, { stabattack: 1 }, { defence: 1 }),
    'Rune helm': worn(0, { stabattack: 1 }, { defence: 40 }),
    'Rune dagger': blade(40),
    'Iron dagger': blade(1),
    'Black dagger': blade(),
    'Black dagger(p)': blade(10),
    'Bronze sword': blade(1),
    'Steel dagger': blade(5),
    'Iron pickaxe': blade(1),
    'Bronze pickaxe': blade(),
    'Amulet of power': worn(2, { slashattack: 6 }),
    'Amulet of glory': worn(2, { slashattack: 10 }),
    'Amulet of glory(1)': worn(2, { slashattack: 10 }),
    'Amulet of glory(2)': worn(2, { slashattack: 10 }),
  },
  foods: { Shark: 20, Shrimps: 3 },
  bones: { 'Dragon bones': 72, Bones: 4.5 },
  gathered: [
    { item: 'Coal', skill: 'mining', level: 30 },
    { item: 'Silver ore', skill: 'mining', level: 20 },
    { item: 'Copper ore', skill: 'mining', level: 1 },
  ],
  recipes: [
    ...[recipe('Law rune', 'runecraft', 54), recipe('Earth rune', 'runecraft', 9)],
    ...[recipe('Air rune', 'runecraft', 1), recipe('Iron bar', 'smithing', 15)],
    ...[recipe('Bronze bar', 'smithing', 1), recipe('Agility potion(3)', 'herblore', 34)],
    ...[recipe('Attack potion(3)', 'herblore', 3), recipe('Dragon necklace', 'crafting', 72)],
    recipe('Dragon leather', 'crafting', 1),
    ...Object.entries({ Sapphire: 20, Emerald: 27, Ruby: 34, Dragonstone: 55 }).map(
      ([gem, level]) => ({
        ...recipe(gem, 'crafting', level),
        materials: [{ item: `Uncut ${gem.toLowerCase()}`, count: 1 }],
      }),
    ),
  ],
};

describe('the order within a part of the bank', () => {
  const shelves = readShelves(content, known);
  const on = (shelf: string) =>
    [...shelves].filter(([, s]) => s.shelf === shelf).map(([name]) => name);

  it('has runes by the level that they take, and last what nobody can make', () => {
    expect(on('runes')).toEqual(['Air rune', 'Earth rune', 'Law rune', 'Soul rune']);
  });

  it('has what looks alike together, by level and else by value', () => {
    const ores = ['Copper ore', 'Silver ore', 'Coal'];
    const supplies = on('supplies');
    expect(supplies.slice(0, 5)).toEqual(['Bronze pickaxe', 'Iron pickaxe', ...ores]);
    expect(supplies.filter((name) => / logs$|^Logs$/.test(name))).toEqual([
      ...['Logs', 'Oak logs', 'Yew logs'],
    ]);
    expect(supplies.filter((name) => /bones/i.test(name))).toEqual(['Bones', 'Dragon bones']);
  });

  it('has kinds of supplies that come in the same tiers by tier, then by kind', () => {
    const gems = ['Sapphire', 'Emerald', 'Ruby', 'Dragonstone'];
    const all = gems.flatMap((gem) => [
      ...[gem, `Uncut ${gem.toLowerCase()}`],
      ...(gem === 'Emerald' ? [] : [`${gem} ring`]),
    ]);
    const from = on('supplies').indexOf('Sapphire');
    // The leather has a word in common with the necklace, but is no part of the series.
    expect(on('supplies').slice(from, from + 12)).toEqual([...all, 'Dragon necklace']);
  });

  it('has all ammunition of bronze together, then all of iron, and so on', () => {
    const bronze = ['Bronze arrow', 'Bronze knife', 'Bronze knife(p)', 'Bronze dart'];
    const iron = ['Iron arrow', 'Iron knife', 'Iron knife(p)'];
    expect(on('ammunition')).toEqual([...bronze, ...iron, 'Rune arrow']);
  });

  it('has arms by tier, then by where they are worn, and last what has no tier', () => {
    // A bronze sword costs more than an iron dagger, and both are for level 1.
    const metals = ['Bronze sword', 'Bronze helm', 'Iron dagger', 'Iron helm', 'Steel dagger'];
    // The game does not say what the plain one takes.
    const black = ['Black dagger', 'Black dagger(p)'];
    const glories = ['Amulet of glory(2)', 'Amulet of glory(1)', 'Amulet of glory'];
    const rest = ['Rune dagger', 'Rune helm', 'Amulet of power', ...glories];
    expect(on('melee')).toEqual([...metals, ...black, ...rest]);
  });

  it('has potions by the level for making them, the fullest first, and food by what it heals', () => {
    expect(on('potions')).toEqual(['Attack potion(4)', 'Attack potion(3)', 'Agility potion(4)']);
    expect(on('food')).toEqual(['Shrimps', 'Shark']);
  });

  it('places a kind by the first of it in the same part, not anywhere in the game', () => {
    expect(on('clue')).toEqual(['Spade', 'Key (clue 1)', 'Key (clue 2)', 'Chart']);
  });
});
