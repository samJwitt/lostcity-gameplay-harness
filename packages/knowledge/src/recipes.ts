import type { Method, Recipe, StationKind } from '@harness/protocol';
import { col, cols, get, param, type Config, type Content } from './content.ts';
import type { Creature } from './creatures.ts';
import { xpOf } from './facts.ts';
import type { SceneryType } from './scenery.ts';

/** Stations by the category of the scenery. */
const STATIONS: Record<string, string> = {
  cooking_oven: 'range',
  cooking_fire: 'fire',
  smithing_furnace: 'furnace',
  anvil: 'anvil',
  spinning_wheel: 'spinning wheel',
  potters_wheel: "potter's wheel",
  pottery_oven: 'pottery oven',
  watersource: 'water',
  sand_pit: 'sand pit',
  prayer_altar: 'altar',
};
/** These want a quest done first, or are part of one. */
const NOT_FOR_ALL =
  /^(cooksquestrange|viking_|doric_anvil|furnace_legendsquest|furnace_upass|newbie|castlewars|murder|mortton|mm_|regicide_)/;
const TANNER = 'tanner';
/** What the ruins with an altar are called here, by the talisman that opens them. */
export const ruinsOf = (talisman: string) => `ruins for the ${talisman}`;

/** All kinds of places to make things at, with what they look like in the game. */
export function readStations(
  content: Content,
  types: Map<string, SceneryType>,
  npcs: Map<number, Creature>,
): StationKind[] {
  const all = new Map<string, StationKind>();
  const add = (kind: string, npc: boolean, id: number) => {
    const known = all.get(kind);
    if (known) known.ids.push(id);
    else all.set(kind, { kind, npc, ids: [id] });
  };
  const talismans = talismanOfRuins(content);
  for (const type of types.values()) {
    if (NOT_FOR_ALL.test(type.key)) continue;
    const kind = STATIONS[type.category ?? ''] ?? talismans.get(type.key);
    if (kind && type.name) add(kind, false, type.id);
  }
  for (const npc of npcs.values()) if (npc.key === TANNER) add(TANNER, true, npc.id);
  return [...all.values()];
}

/** The mysterious ruins and the talismans share a number for the kind of rune. */
function talismanOfRuins(content: Content): Map<string, string> {
  const items = content.configs('obj');
  const byType = new Map<string, string>();
  for (const row of rowsOf(content)('runecraft_table')) {
    const name = get(items.get(col(row, 'talisman') ?? '') ?? NONE, 'name');
    if (name) byType.set(col(row, 'type') ?? '', ruinsOf(name));
  }
  const found = new Map<string, string>();
  for (const [key, loc] of content.configs('loc')) {
    if (get(loc, 'category') !== 'rc_ruins') continue;
    const kind = byType.get(param(loc, 'rune_type') ?? '');
    if (kind) found.set(key, kind);
  }
  return found;
}

const NONE: Config = { name: '', file: '', lines: [] };
const rowsOf = (content: Content) => {
  const all = Map.groupBy(content.configs('dbrow').values(), (r) => get(r, 'table') ?? '');
  return (table: string): Config[] => all.get(table) ?? [];
};

/**
 * What is mixed by hand. The scripts have it spread out, so this is written down here, by the
 * names in the content. `check.ts` tells when one of them is gone.
 */
export const mixes: {
  skill: string | null;
  level: number;
  /** In tenths. */
  xp?: number;
  product: string;
  from: string[];
  tools?: string[];
  leaves?: string[];
  at?: string;
  choice?: string;
}[] = [
  ...(
    [
      ['bread_dough', 'Bread dough.'],
      ['pastry_dough', 'Pastry dough.'],
      ['pizza_base', 'Pizza dough.'],
      ['uncooked_pitta_bread', 'Pitta dough.'],
    ] as const
  ).flatMap(([product, choice]) =>
    (
      [
        ['bucket_water', 'bucket_empty'],
        ['jug_water', 'jug_empty'],
      ] as const
    ).map(([water, empty]) => ({
      ...{ skill: 'cooking', level: 1, product, choice },
      ...{ from: ['pot_flour', water], leaves: ['pot_empty', empty] },
    })),
  ),
  { skill: 'cooking', level: 1, product: 'pie_shell', from: ['pastry_dough', 'piedish'] },
  { skill: 'cooking', level: 35, product: 'incomplete_pizza', from: ['tomato', 'pizza_base'] },
  { skill: 'cooking', level: 35, product: 'uncooked_pizza', from: ['cheese', 'incomplete_pizza'] },
  {
    ...{ skill: 'cooking', level: 40, product: 'uncooked_cake' },
    from: ['egg', 'cake_tin', 'pot_flour', 'bucket_milk'],
    leaves: ['pot_empty', 'bucket_empty'],
  },
  {
    ...{ skill: 'cooking', level: 50, xp: 300, product: 'chocolate_cake' },
    from: ['chocolate_bar', 'cake'],
  },
  { skill: 'cooking', level: 25, product: 'stew1', from: ['potato', 'bowl_water'] },
  { skill: 'cooking', level: 25, product: 'uncooked_stew', from: ['cooked_meat', 'stew1'] },
  { skill: 'cooking', level: 60, product: 'uncooked_curry', from: ['spicespot', 'uncooked_stew'] },
  {
    ...{ skill: 'cooking', level: 35, product: 'jug_unfermented_wine' },
    from: ['grapes', 'jug_water'],
  },
  {
    ...{ skill: 'crafting', level: 1, product: 'softclay' },
    from: ['clay', 'bucket_water'],
    leaves: ['bucket_empty'],
  },
  {
    ...{ skill: 'crafting', level: 1, product: 'softclay' },
    from: ['clay', 'jug_water'],
    leaves: ['jug_empty'],
  },
  {
    ...{ skill: 'crafting', level: 1, xp: 200, product: 'molten_glass', at: 'furnace' },
    from: ['bucket_sand', 'soda_ash'],
    leaves: ['bucket_empty'],
  },
  ...['bucket', 'jug', 'vial', 'bowl'].map((c) => ({
    ...{ skill: null, level: 1, product: `${c}_water`, from: [`${c}_empty`], at: 'water' },
  })),
  { skill: null, level: 1, product: 'bucket_sand', from: ['bucket_empty'], at: 'sand pit' },
];

/** Studs are used on armour that is finished otherwise. */
const STUDS = 'studs';
/** Tips that become something only for those who have done a quest. */
const NEEDS_QUEST = /_dart(_tip)?$|_claws$|^elemental/;
const FIVE_USES = 0.2;
const POTTERY = ['pot', 'piedish', 'bowl'] as const;

/** Everything that players can make, from the game's own tables and scripts. */
export function readRecipes(content: Content): Recipe[] {
  const objs = content.configs('obj');
  const structs = content.configs('struct');
  const name = (key: string | undefined) => get(objs.get(key ?? '') ?? NONE, 'name');
  const table = rowsOf(content);
  const { chooser, window } = readButtons(content);
  const all: Recipe[] = [];

  /** Writes down one recipe, with names in place of keys. Leaves out what does not exist. */
  const add = (r: {
    skill: string | null;
    level: string | number | undefined;
    /** In tenths. */
    xp: string | number | undefined;
    product: string | undefined;
    makes?: number;
    from: [key: string | undefined, count: number][];
    tools?: string[];
    leaves?: (string | undefined)[];
    stations?: string[];
    chance?: Recipe['chance'];
    share?: number;
    how: Method;
  }) => {
    const product = name(r.product);
    const materials = r.from.map(([key, count]) => ({ item: name(key), count }));
    if (!product || materials.some((m) => !m.item)) return;
    all.push({
      ...{ product, skill: r.skill, level: Math.max(1, Number(r.level ?? 1)) },
      ...{ xp: xpOf(String(r.xp ?? 0)), makes: r.makes ?? 1 },
      materials: materials.map(({ item, count }) => ({ item: item!, count })),
      tools: (r.tools ?? []).flatMap((t) => name(t) ?? []),
      leaves: (r.leaves ?? []).flatMap((t) => name(t) ?? []),
      ...{ stations: r.stations ?? null, chance: r.chance ?? null, how: r.how },
      ...(r.share !== undefined && { share: r.share }),
    });
  };
  const on = (a: string | undefined, b: string | null | undefined): Method => ({
    use: [[name(a) ?? '', b === null ? null : (name(b) ?? '')]],
  });

  const cooked = new Set(table('cooking_generic').map((r) => col(r, 'cooked')));
  for (const row of table('cooking_generic')) {
    const raw = col(row, 'uncooked');
    const pair = (column: string): [number, number] | null => {
      const [low, high] = (col(row, column) ?? '').split(',').map(Number);
      return low !== undefined && high !== undefined && high > 0 ? [low, high] : null;
    };
    const fire = pair('successchance');
    const range = pair('successchance_range') ?? fire;
    // Some things only ever burn, on purpose.
    if (!fire && !range) continue;
    // What is burnt on purpose starts from something that is cooked already. It always works.
    const isSure = fire?.every((n) => n === 1) ?? false;
    if (cooked.has(raw) && !isSure) continue;
    const noFire = col(row, 'cantcookmessage_fire') !== undefined;
    const chance = { ...(range && { range }), ...(fire && !noFire && { fire }) };
    add({
      ...{ skill: 'cooking', level: col(row, 'levelrequired'), xp: col(row, 'experience') },
      ...{ product: col(row, 'cooked'), from: [[raw, 1]] },
      leaves: [col(row, 'additional')],
      ...{ stations: Object.keys(chance), chance: isSure ? null : chance, how: on(raw, null) },
    });
  }

  for (const s of structs.values()) {
    const read = (key: string) => param(s, key);
    const product = read('product');
    const common = { level: read('levelrequired'), xp: read('productexp'), product };
    // The windows only have ordinary gold in them, which stands for the 'perfect' kind too.
    const usual = product?.replace(/^perfect_/, '') ?? '';
    const isPerfect = usual !== product;
    if (s.name.startsWith('smelting_') && product) {
      const ore = read('ingredient');
      const second = read('ingredient_secondary');
      const buttons = window('smelting', usual);
      add({
        ...{ skill: 'smithing', ...common, stations: ['furnace'] },
        from: [
          [ore, 1],
          ...(second
            ? [[second, Number(read('ingredient_secondary_count') ?? 1)] as [string, number]]
            : []),
        ],
        // Half of the iron is lost.
        chance: product === 'iron_bar' ? { furnace: [127, 127] } : null,
        how: { ...on(ore, null), option: 'Smelt', ...(buttons && { buttons }) },
      });
    } else if (s.file.endsWith('jewellery.struct') && product) {
      const mould = read('mould') ?? mouldFor(product);
      if (read('mould')) {
        const letter = { nostringsnake: 'a', nostringstar: 'b' }[product];
        // The sickle is only in the choice for those who carry its mould.
        const buttons = letter ? chooser('skill_multi2', letter) : chooser('skill_multi3', 'c');
        add({
          ...{ skill: 'crafting', ...common, from: [['silver_bar', 1]], tools: [mould!] },
          ...{ stations: ['furnace'], how: { ...on('silver_bar', null), buttons } },
        });
      } else if (mould) {
        const gem = read('gem');
        const bar = isPerfect ? 'perfect_gold_bar' : 'gold_bar';
        const shown = isPerfect ? name(usual) : undefined;
        add({
          ...{ skill: 'crafting', ...common, tools: [mould] },
          from: [[bar, 1], ...(gem ? [[gem, 1] as [string, number]] : [])],
          ...{ stations: ['furnace'], how: { ...on(bar, null), ...(shown && { shown }) } },
        });
      }
      const strung = read('strung');
      if (strung) {
        add({
          ...{ skill: 'crafting', level: 1, xp: 40, product: strung },
          ...{ from: [[product, 1] as [string, number], ['ball_of_wool', 1]] },
          how: on('ball_of_wool', product),
        });
      }
    } else if (s.file.endsWith('studded.struct')) {
      const armour = read('ingredient');
      const from: [string | undefined, number][] = [
        [armour, 1],
        [STUDS, 1],
      ];
      add({ skill: 'crafting', ...common, from, how: on(STUDS, armour) });
    } else if (s.file.endsWith('spinning.struct')) {
      const wool = read('ingredient');
      add({
        ...{ skill: 'crafting', ...common, level: read('levelrequire'), from: [[wool, 1]] },
        stations: ['spinning wheel'],
        how: {
          ...on(wool, null),
          option: 'Spin',
          buttons: chooser('skill_multi2', wool === 'wool' ? 'a' : 'b'),
        },
      });
    } else if (s.file.endsWith('battlestaves.struct')) {
      const orb = read('ingredient');
      add({
        ...{ skill: 'crafting', ...common, level: read('levelrequire') },
        from: [
          [orb, 1],
          ['battlestaff', 1],
        ],
        how: on(orb, 'battlestaff'),
      });
    } else if (s.file.endsWith('glass.struct')) {
      const letter = { beer_glass: 'a', vial_empty: 'b', stafforb: 'c' }[product ?? ''];
      if (!letter) continue;
      add({
        ...{ skill: 'crafting', ...common, level: read('levelrequire') },
        ...{ from: [['molten_glass', 1]], tools: ['glassblowingpipe'] },
        how: {
          ...on('glassblowingpipe', 'molten_glass'),
          buttons: chooser('skill_multi3', letter),
        },
      });
    }
  }

  for (const [i, kind] of POTTERY.entries()) {
    const s = structs.get(`unfired_${kind}`);
    if (!s) continue;
    const buttons = chooser('skill_multi3', 'abc'[i]!);
    const [raw, level] = [`${kind}_unfired`, param(s, 'levelrequire')];
    add({
      ...{ skill: 'crafting', level, xp: param(s, 'processexp'), product: raw },
      ...{ from: [['softclay', 1]], stations: ["potter's wheel"] },
      how: { ...on('softclay', null), buttons },
    });
    add({
      ...{ skill: 'crafting', level: 1, xp: param(s, 'productexp'), product: param(s, 'product') },
      ...{ from: [[raw, 1]], stations: ['pottery oven'] },
      chance: { 'pottery oven': [180, 800] },
      how: { ...on(raw, null), option: 'Fire', buttons },
    });
  }

  const dhide = table('dhide_interface_table');
  for (const row of table('craft_leather_table')) {
    const [leather, count] = (col(row, 'leather') ?? '').split(',');
    const product = col(row, 'product');
    const choice = dhide.find((r) => col(r, 'leather') === leather);
    const at =
      choice &&
      col(choice, 'interface_items')
        ?.split(',')
        .indexOf(product ?? '');
    const buttons =
      at === undefined || at < 0
        ? window('leather_crafting', product ?? '')
        : chooser('skill_multi3', 'abc'[at]!);
    add({
      ...{ skill: 'crafting', level: col(row, 'levelrequired'), xp: col(row, 'productexp') },
      ...{ product, tools: ['needle'] },
      from: [
        [leather, Number(count ?? 1)],
        ['thread', FIVE_USES],
      ],
      how: { ...on('needle', leather), ...(buttons && { buttons }) },
    });
  }

  for (const row of table('gem_cutting_table')) {
    const gem = col(row, 'uncut_gem');
    add({
      ...{ skill: 'crafting', level: col(row, 'level'), xp: col(row, 'experience') },
      ...{ product: col(row, 'cut_gem'), from: [[gem, 1]], tools: ['chisel'] },
      how: on('chisel', gem),
    });
  }

  for (const row of table('smithing')) {
    const [product, bar] = [col(row, 'product'), col(row, 'bar')];
    const metal = structs.get(`smithing_${bar}`);
    if (!metal || !product || NEEDS_QUEST.test(product)) continue;
    const bars = Number(col(row, 'bar_amount') ?? 1);
    add({
      ...{ skill: 'smithing', level: col(row, 'levelrequired'), product },
      xp: bars * Number(param(metal, 'xpperbar') ?? 0),
      makes: Number(col(row, 'product_amount') ?? 1),
      ...{ from: [[bar, bars]], tools: ['hammer'], stations: ['anvil'], how: on(bar, null) },
    });
  }

  for (const row of table('fletch_bow_table')) {
    const log = col(row, 'log');
    const shafts = Number(col(row, 'shafts') ?? 0);
    const cut = {
      ...{ skill: 'fletching', from: [[log, 1]] as [string | undefined, number][] },
      tools: ['knife'],
    };
    const how = (letter: string): Method => ({
      ...on('knife', log),
      buttons: chooser(shafts > 0 ? 'skill_multi3' : 'skill_multi2', letter),
    });
    if (shafts > 0) {
      add({ ...cut, level: 1, xp: 50, product: 'arrow_shaft', makes: shafts, how: how('a') });
    }
    for (const [i, bow] of ['shortbow', 'longbow'].entries()) {
      const [product, level, xp] = (col(row, bow) ?? '').split(',');
      add({ ...cut, level, xp, product, how: how('abc'[i + (shafts > 0 ? 1 : 0)]!) });
    }
  }
  /** What the parts from the fletching table are put on. */
  const partner = (item: string) =>
    item.endsWith('_bolttips')
      ? 'bolt'
      : item.endsWith('arrowheads')
        ? 'headless_arrow'
        : item.startsWith('unstrung_')
          ? 'bow_string'
          : null;
  for (const row of table('fletching_table')) {
    const item = col(row, 'item') ?? '';
    const [product, count] = (col(row, 'product') ?? '').split(',');
    const other = partner(item);
    const common = { skill: 'fletching', level: col(row, 'level'), xp: col(row, 'experience') };
    if (other) {
      const from: [string, number][] = [
        [item, 1],
        [other, 1],
      ];
      add({ ...common, product, from, how: on(other, item) });
    } else if (product?.endsWith('_bolttips')) {
      const from: [string, number][] = [[item, 1]];
      const makes = Number(count);
      add({ ...common, product, makes, from, tools: ['chisel'], how: on('chisel', item) });
    }
  }
  add({
    ...{ skill: 'fletching', level: 1, xp: 10, product: 'headless_arrow' },
    from: [
      ['arrow_shaft', 1],
      ['feather', 1],
    ],
    how: on('feather', 'arrow_shaft'),
  });

  // Creatures leave herbs that all have the same name, until somebody takes a closer look.
  const scripts = content.files('rs2').map((f) => f.text);
  const herbs = scripts.find((t) => t.includes('[proc,randomherb]'))?.split('[proc,randomherb]')[1];
  const sides = Number(/random\((\d+)\)/.exec(herbs ?? '')?.[1]);
  let before = 0;
  for (const [, below, key] of (herbs ?? '')
    .split(/^\[/m)[0]!
    .matchAll(/<\s*(\d+)\)\s*\{\s*return\s*\((\w+),/g)) {
    const share = (Number(below) - before) / sides;
    before = Number(below);
    const look = new RegExp(`\\[opheld1,${key}\\]\\s*~attempt_identify_herb\\((\\w+)`);
    const product = scripts.map((t) => look.exec(t)?.[1]).find(Boolean);
    const herb = objs.get(product ?? '');
    if (!herb) continue;
    const read = (what: string) => param(herb, `identified_herb_${what}`);
    add({
      ...{ skill: 'herblore', level: read('level') ?? 3, xp: read('exp'), product, share },
      from: [[key, 1]],
      how: { use: [], own: get(objs.get(key!) ?? NONE, 'iop1') ?? 'Identify' },
    });
  }

  const brews = [...structs.values()].filter((s) => param(s, 'brew_potion_mixture'));
  for (const s of brews) {
    const read = (key: string) => param(s, `brew_potion_${key}`);
    const [ingredient, solvent, mixture] = [read('ingredient'), read('solvent'), read('mixture')];
    // An unfinished potion is made and used up in one go.
    const base = brews.find((b) => param(b, 'brew_potion_mixture') === solvent);
    if (!base || param(base, 'brew_potion_solvent') !== 'vial_water') continue;
    const herb = param(base, 'brew_potion_ingredient');
    const levels = [s, base].map((b) => Number(param(b, 'brew_potion_level') ?? 3));
    add({
      ...{ skill: 'herblore', level: Math.max(...levels), xp: read('exp'), product: mixture },
      from: [
        [herb, 1],
        ['vial_water', 1],
        [ingredient, 1],
      ],
      how: {
        use: [
          [name(herb) ?? '', name('vial_water') ?? ''],
          [name(ingredient) ?? '', name(solvent) ?? ''],
        ],
      },
    });
  }
  for (const [key, obj] of objs) {
    const ground = param(obj, 'grindable_ingredient_refined');
    const tool = 'pestle_and_mortar';
    if (ground && !/snail/.test(key)) {
      const how = on(tool, key);
      const from: [string, number][] = [[key, 1]];
      add({ skill: null, level: 1, xp: 0, product: ground, from, tools: [tool], how });
    }
    const pie = structs.get(param(obj, 'uncooked_pie_struct') ?? '');
    if (pie) {
      add({
        ...{ skill: 'cooking', level: param(pie, 'levelrequired'), xp: 0 },
        product: param(pie, 'product'),
        from: [
          [key, 1],
          ['pie_shell', 1],
        ],
        how: on(key, 'pie_shell'),
      });
    }
    const pizza = structs.get(param(obj, 'pizza_topping_struct') ?? '');
    if (pizza) {
      add({
        ...{ skill: 'cooking', level: param(pizza, 'levelrequired') },
        ...{ xp: param(pizza, 'productexp'), product: param(pizza, 'product') },
        from: [
          [key, 1],
          ['plain_pizza', 1],
        ],
        how: on(key, 'plain_pizza'),
      });
    }
    // Every kind of log that the tinderbox lights.
    if (get(obj, 'category') === 'category_22' && param(obj, 'productexp')) {
      const logs = name(key);
      if (!logs || !/logs$/i.test(logs) || !/firemaking/.test(obj.file)) continue;
      all.push({
        ...{ product: fireOf(logs), skill: 'firemaking', makes: 1 },
        level: Number(param(obj, 'levelrequire') ?? 1),
        xp: xpOf(param(obj, 'productexp')),
        ...{ materials: [{ item: logs, count: 1 }], tools: [name('tinderbox') ?? ''] },
        ...{ leaves: [], stations: null, chance: null, how: on('tinderbox', key) },
      });
    }
  }

  for (const row of table('runecraft_table')) {
    const talisman = name(col(row, 'talisman'));
    if (!talisman) continue;
    add({
      ...{ skill: 'runecraft', level: col(row, 'level'), xp: col(row, 'experience') },
      ...{ product: col(row, 'rune'), from: [['blankrune', 1]] },
      ...{ tools: [col(row, 'talisman')!], stations: [ruinsOf(talisman)] },
      how: { use: [[talisman, null]], option: ALTAR },
    });
  }

  const leathers: [string, string, string][] = [
    ['leather', 'cow_hide', '^tanner_soft_leather_cost'],
    ['hard_leather', 'cow_hide', '^tanner_hard_leather_cost'],
    ...['', '_blue', '_red', '_black'].map(
      (c): [string, string, string] =>
        [...[`dragon_leather${c}`, `dragonhide${c || '_green'}`, '^tanner_dragonhide_cost']] as [
          string,
          string,
          string,
        ],
    ),
  ];
  const costs = content
    .files('constant')
    .map((f) => f.text)
    .join('\n');
  for (const [product, hide, constant] of leathers) {
    const cost = costs.split('\n').find((l) => l.startsWith(`${constant} `));
    const buttons = window(TANNER, product);
    if (!cost || !buttons) continue;
    add({
      ...{ skill: null, level: 1, xp: 0, product, stations: [TANNER] },
      from: [
        [hide, 1],
        ['coins', Number(cost.split('=')[1])],
      ],
      how: { use: [], option: 'Trade', buttons },
    });
  }

  for (const m of mixes) {
    const [first, second] = m.from;
    add({
      ...{ skill: m.skill, level: m.level, xp: m.xp ?? 0, product: m.product },
      from: m.from.map((key) => [key, 1]),
      ...{ tools: m.tools ?? [], leaves: m.leaves ?? [] },
      ...(m.at && { stations: [m.at] }),
      how: { ...on(first, m.at ? null : second), ...(m.choice && { choice: m.choice }) },
    });
  }
  return all;
}

/** What the altar in the ruins offers. */
export const ALTAR = 'Craft-rune';

/** What is lit with the tinderbox gets a name of its own, because a fire is no item. */
export const fireOf = (logs: string) => `Fire of ${logs.toLowerCase()}`;

const mouldFor = (product: string) =>
  product.endsWith('_ring')
    ? 'ring_mould'
    : product.endsWith('_necklace')
      ? 'necklace_mould'
      : product.endsWith('_amulet')
        ? 'amulet_mould'
        : undefined;

/** `[if_button,window:button] @make(product, 5);`, where hides are named before their leather. */
const BUTTON = /^\[if_button,(\w+):(\w+)\]\s*@(\w+)\(([^)]*(?:\([^)]*\))?[^)]*)\)/gm;
const SOFT_OR_HARD: Record<string, string> = {
  tan_soft_leather: 'leather',
  tan_hard_leather: 'hard_leather',
};
const COUNTS = [1, 5, 10] as const;

/** Which buttons make what, by the numbers that the client knows them by. */
function readButtons(content: Content) {
  const ids = new Map([...content.pack('interface')].map(([id, key]) => [key, id]));
  const windows = new Map<string, NonNullable<Method['buttons']>>();
  for (const { text } of content.files('rs2')) {
    for (const [, where, button, label, args] of text.matchAll(BUTTON)) {
      const id = ids.get(`${where}:${button}`);
      if (id === undefined) continue;
      const parts = args!.split(',').map((a) => a.trim());
      const product = SOFT_OR_HARD[label!] ?? parts[label === 'tan_dragonhide' ? 1 : 0]!;
      const count = COUNTS.find((n) => String(n) === parts.at(-1));
      const key = `${where} ${product}`;
      const known = windows.get(key) ?? {};
      if (count) known[count] = id;
      else if (label!.endsWith('_makex')) known.x = id;
      else continue;
      windows.set(key, known);
    }
  }
  return {
    window: (where: string, product: string) => windows.get(`${where} ${product}`),
    chooser(where: string, letter: string): NonNullable<Method['buttons']> {
      const at = (n: string) => ids.get(`${where}:make${n}_${letter}`);
      const buttons: NonNullable<Method['buttons']> = {};
      for (const n of COUNTS) if (at(String(n)) !== undefined) buttons[n] = at(String(n))!;
      if (at('x') !== undefined) buttons.x = at('x')!;
      return buttons;
    },
  };
}

/** Hitpoints that food gives back, by the name of the item. */
export function readFoods(content: Content): Record<string, number> {
  const objs = content.configs('obj');
  const foods: Record<string, number> = {};
  for (const row of rowsOf(content)('consume_table')) {
    const heal = cols(row, 'stat_heal').find((v) => v.startsWith('hitpoints,'));
    const points = Number(heal?.split(',')[1] ?? 0);
    if (points <= 0) continue;
    for (const key of cols(row, 'consumable')) {
      const name = get(objs.get(key) ?? NONE, 'name');
      // Of things with the same name, the least: it is better not to count on too much.
      if (name) foods[name] = Math.min(foods[name] ?? Infinity, points);
    }
  }
  return foods;
}
