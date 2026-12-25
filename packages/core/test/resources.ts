import type { Recipe, Resource } from '@harness/protocol';
import { learnRecipes, learnResources } from '../src/facts.ts';

const ore = (item: string, level: number, xp: number, kinds: number[]): Resource => ({
  ...{ item, skill: 'mining', level, xp, option: 'Mine', needs: ['pickaxe'], kinds },
});
const logs = (item: string, level: number, xp: number, kinds: number[]): Resource => ({
  ...{ item, skill: 'woodcutting', level, xp, option: 'Chop down', needs: ['axe'], kinds },
});

/** Some of what the knowledge pack knows. Things in the tests are of kind 0 if nothing is said. */
learnResources([
  ore('Copper ore', 1, 17.5, [2090, 2091]),
  ore('Tin ore', 1, 17.5, [2094, 2095]),
  ore('Iron ore', 15, 35, [2092, 2093]),
  ore('Coal', 30, 50, [2096, 2097]),
  logs('Logs', 1, 25, [0, 1276]),
  logs('Oak logs', 15, 37.5, [1281]),
  logs('Yew logs', 60, 175, [1309]),
  {
    ...{ item: 'Raw shrimps', skill: 'fishing', level: 1, xp: 10, option: 'Net' },
    ...{ needs: ['Small fishing net'], kinds: [0, 316] },
  },
  {
    ...{ item: 'Raw anchovies', skill: 'fishing', level: 15, xp: 40, option: 'Net' },
    ...{ needs: ['Small fishing net'], kinds: [0, 316] },
  },
  {
    ...{ item: 'Raw trout', skill: 'fishing', level: 20, xp: 50, option: 'Lure' },
    ...{ needs: ['Fly fishing rod', 'Feather'], kinds: [309] },
  },
]);

const cooked = (product: string, raw: string, level: number, xp: number): Recipe => ({
  ...{ product, skill: 'cooking', level, xp, makes: 1, tools: [], leaves: [] },
  ...{ materials: [{ item: raw, count: 1 }], stations: ['range'], chance: null },
  how: { use: [[raw, null]] },
});
/** Some of what can be made. */
export const somethingToMake = [
  cooked('Shrimps', 'Raw shrimps', 1, 30),
  cooked('Trout', 'Raw trout', 15, 70),
];
learnRecipes(somethingToMake);
