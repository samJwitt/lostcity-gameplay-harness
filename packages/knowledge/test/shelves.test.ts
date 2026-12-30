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
    ['Iron knife', 'model=knife', 'category=weapon_thrown'],
    ['Bronze knife(p)', 'model=knife_p', 'category=weapon_thrown'],
    ['Iron knife(p)', 'model=knife_p', 'category=weapon_thrown'],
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
const rune = (product: string, level: number): Known['recipes'][number] => ({
  ...{ product, skill: 'runecraft', level, xp: 5, makes: 1, materials: [], tools: [] },
  ...{ leaves: [], stations: null, chance: null, how: { use: [] } },
});
const worn = (slot: number, bonuses: Record<string, number>) => ({
  ...{ slot, levels: {}, bonuses },
});
const known: Known = {
  wearables: {
    'Bronze knife': worn(3, { rangebonus: 3 }),
    'Iron knife': worn(3, { rangebonus: 4 }),
    'Bronze dart': worn(3, { rangebonus: 1 }),
    'Amulet of power': worn(2, { slashattack: 6 }),
    'Amulet of glory': worn(2, { slashattack: 10 }),
    'Amulet of glory(1)': worn(2, { slashattack: 10 }),
    'Amulet of glory(2)': worn(2, { slashattack: 10 }),
  },
  ...{ foods: {}, bones: {}, gathered: [] },
  recipes: [rune('Law rune', 54), rune('Earth rune', 9), rune('Air rune', 1)],
};

describe('the order within a part of the bank', () => {
  const shelves = readShelves(content, known);
  const on = (shelf: string) =>
    [...shelves].filter(([, s]) => s.shelf === shelf).map(([name]) => name);

  it('has runes by the level that they take, and last what nobody can make', () => {
    expect(on('runes')).toEqual(['Air rune', 'Earth rune', 'Law rune', 'Soul rune']);
  });

  it('has what looks alike together, from the simplest to the best', () => {
    expect(on('supplies')).toEqual(['Logs', 'Oak logs', 'Yew logs', 'Tinderbox']);
  });

  it('has the strongest of each kind of ammunition first, the poisoned ones beside it', () => {
    const knives = ['Iron knife', 'Iron knife(p)', 'Bronze knife', 'Bronze knife(p)'];
    expect(on('ammunition')).toEqual([...knives, 'Bronze dart']);
  });

  it('has the dearest arms first, and of those the one with the most charges', () => {
    const glories = ['Amulet of glory(2)', 'Amulet of glory(1)', 'Amulet of glory'];
    expect(on('melee')).toEqual([...glories, 'Amulet of power']);
  });

  it('places a kind by the first of it in the same part, not anywhere in the game', () => {
    expect(on('clue')).toEqual(['Spade', 'Key (clue 1)', 'Key (clue 2)', 'Chart']);
  });
});
