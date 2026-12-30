import { SHELVES, type Recipe, type Shelf, type Shelved, type Wearable } from '@harness/protocol';
import { get, type Config, type Content } from './content.ts';

/** Whatever the scripts hand out, and do nothing else with. */
const HANDS =
  /\b(?:inv_add|obj_add)\([^,()]+(?:\([^()]*\))?, ?([a-z\d_]+)(?=,)|\binv_setslot\([^,()]+, ?[^,()]+, ?([a-z\d_]+)(?=,)|~objbox\(([a-z\d_]+)(?=,)/g;
/** Files in which something may say what an item is for. */
const CONFIGS =
  'enum dbrow inv npc loc param struct varp varbit varn constant if obj dbtable'.split(' ');
/** Lines of configs that only say what something is or looks like, or what becomes of burnt food. */
const LOOKS = /^(?:\[|data=burnt,|(?:name|desc|category|model|recol|iop|op)\w*=)/;
/** What the tools of the content have written about things that no script knows. */
const UNKNOWN = /^_unpack\//;
/** Of those, what this names is known all the same. */
const BURNT = /^Burnt /;

/** The text of a script without remarks and spoken words, but with what is filled in there. */
const code = (text: string) =>
  text
    .replace(/\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:[^"\\]|\\.)*"/g, (said) => (said.match(/<[^>]*>/g) ?? []).join(' '));
const wordsOf = (text: string) => text.match(/[a-z\d_]+/g) ?? [];

/** The items of each name, without the notes for them. */
function byName(content: Pick<Content, 'configs'>): Map<string, Config[]> {
  const all = new Map<string, Config[]>();
  for (const [key, config] of content.configs('obj')) {
    const name = get(config, 'name');
    if (!name || key.startsWith('cert_') || get(config, 'certlink')) continue;
    all.set(name, [...(all.get(name) ?? []), config]);
  }
  return all;
}

/** The files that do something with a word, such as the key of an item or its category. */
export function readUses(content: Pick<Content, 'files'>): Map<string, Set<string>> {
  const uses = new Map<string, Set<string>>();
  const add = (word: string, file: string) => {
    const files = uses.get(word);
    if (files) files.add(file);
    else uses.set(word, new Set([file]));
  };
  for (const { file, text } of content.files('rs2')) {
    // A script for a whole category has it with a line before it.
    for (const word of wordsOf(code(text).replace(HANDS, ' '))) add(word.replace(/^_/, ''), file);
  }
  for (const extension of CONFIGS) {
    for (const { file, text } of content.files(extension)) {
      for (const line of code(text)
        .split('\n')
        .map((l) => l.trim())) {
        if (LOOKS.test(line)) continue;
        for (const word of wordsOf(line.slice(line.indexOf('=') + 1))) add(word, file);
      }
    }
  }
  return uses;
}

/** The files that do something with an item, or with its category. */
export const usesOf = (uses: Map<string, Set<string>>, items: Config[]): string[] => [
  ...new Set(
    items.flatMap((c) =>
      [c.name, get(c, 'category')].flatMap((word) => (word ? [...(uses.get(word) ?? [])] : [])),
    ),
  ),
];

/**
 * What is good for nothing at all: no script and no table does anything with it but hand it out,
 * and it can only be dropped. Things that are not fully known are left out, to be on the safe side.
 */
function isUseless(items: Config[], uses: Map<string, Set<string>>): boolean {
  const isUnknown = (c: Config) => UNKNOWN.test(c.file) && !BURNT.test(get(c, 'name')!);
  const hasUse = (c: Config) =>
    get(c, 'wearpos') !== undefined || c.lines.some(([k]) => /^iop[1-4]$/.test(k));
  return !items.some((c) => isUnknown(c) || hasUse(c)) && usesOf(uses, items).length === 0;
}

/** The order of what is worn: weapon, shield, head, body, legs, hands, feet, neck, ring, cape. */
const WORN = [3, 5, 0, 4, 7, 9, 10, 2, 12, 1];
const QUIVER = 13;
/** Kinds of ammunition by category, in their order. */
const AMMUNITION = ['arrows', 'ogre_arrows', 'bolts', 'weapon_thrown', 'weapon_javelin'];
/** A potion that is ready to drink says how much is in it. */
const DOSES = /^(.*?)\s*\((\d)\)$/;
/** What a name has behind it: poison, trimming, a dose, a number. */
const VARIANT = /\s*\([^()]*\)$/;
/** Axes and pickaxes can be fought with, but are for work. */
const FOR_WORK = /^skill_(?:woodcutting|mining)\//;
/** Supplies by the skill that they belong to, in their order. What has none comes last. */
const SKILLS = [
  ...['mining', 'smithing', 'woodcutting', 'firemaking', 'fletching', 'crafting', 'herblore'],
  ...['fishing', 'cooking', 'prayer', 'runecraft', 'magic', 'agility', 'thieving'],
];

/** The style of fighting that something worn is for, or null if it does nothing in a fight. */
function styleOf({ bonuses, isStaff, ways }: Wearable, category: string): Shelf | null {
  const of = (name: string) => bonuses[name] ?? 0;
  if (isStaff) return 'magic';
  if (/^weapon_(cross)?bow$/.test(category)) return 'ranged';
  if (ways?.length) return ways.some((w) => w.hits === 'range') ? 'ranged' : 'melee';
  if (Object.values(bonuses).every((n) => n === 0)) return null;
  const melee = Math.max(
    ...['stabattack', 'slashattack', 'crushattack', 'strengthbonus'].map((name) => of(name)),
  );
  const ranged = Math.max(of('rangeattack'), of('rangebonus'));
  if (of('magicattack') > Math.max(melee, ranged, 0)) return 'magic';
  return ranged > Math.max(melee, 0) ? 'ranged' : 'melee';
}

/** Something to sort by. Things of a kind come together, where the first of them would be. */
type Order = number | string | { kind: string };

/** So many tiers two kinds have in common, if they are for the same things: guam, irit and so on. */
const IN_COMMON = 3;

/** One of the supplies of a skill, with what sort of thing it is and the level that it takes. */
interface Supply {
  name: string;
  kind: string;
  level: number;
}

/**
 * What to sort the supplies of a skill by. Kinds that come in the same tiers, such as uncut gems,
 * cut gems and rings, are one series: all of sapphire comes together, then all of emerald. A kind
 * with tiers of its own, such as ores, stays together.
 */
function readSeries(supplies: Supply[]): Map<string, Order[]> {
  const kinds = new Map<string, Supply[]>();
  for (const one of supplies) kinds.set(one.kind, [...(kinds.get(one.kind) ?? []), one]);
  /** What tells an item from the others of its kind: "guam" for "Unfinished potion (guam)". */
  const tiers = new Map<string, string>();
  /** The lowest level of each, to tell those that take one. */
  const levels = new Map<string, number>();
  for (const all of kinds.values()) {
    const words = all.map(({ name }) => name.toLowerCase().match(/[a-z]+/g) ?? []);
    const isShared = (word: string) =>
      all.length > 1 &&
      words.filter((own) => own.some((one) => one === word)).length * 2 > all.length;
    for (const [i, { name, level }] of all.entries()) {
      const tier = words[i]!.find((word) => !isShared(word)) ?? '';
      tiers.set(name, tier);
      levels.set(tier, Math.min(levels.get(tier) ?? Infinity, level));
    }
  }
  const tiersOf = (kind: string) => new Set(kinds.get(kind)!.map(({ name }) => tiers.get(name)!));
  /** The series of each kind that has one, by the name of its first kind. */
  const series = new Map<string, string>();
  for (const a of kinds.keys()) {
    for (const b of kinds.keys()) {
      if (a === b) continue;
      const both = [...tiersOf(a)].filter((t) => tiersOf(b).has(t) && levels.get(t)! < Infinity);
      if (both.length < IN_COMMON) continue;
      const [from, to] = [series.get(b) ?? b, series.get(a) ?? a];
      for (const kind of [a, b, ...series.keys()]) {
        if (kind === a || kind === b || series.get(kind) === from) series.set(kind, to);
      }
    }
  }
  // A thing that is the only one of its kind, such as dragonstone, belongs to a series if several
  // kinds there have its tier. One could be by chance: dragon leather and a dragon necklace.
  const inSeries = [...series];
  for (const [kind, [one, ...others]] of kinds) {
    if (series.has(kind) || others.length > 0) continue;
    const tier = tiers.get(one!.name)!;
    const alike = inSeries.filter(([other]) => tiersOf(other).has(tier)).map(([, own]) => own);
    const own = alike.find((one, i) => alike.indexOf(one) < i);
    if (own && levels.get(tier)! < Infinity) series.set(kind, own);
  }
  return new Map(
    supplies.map(({ name, kind, level }) => {
      const [own, tier] = [series.get(kind), tiers.get(name)!];
      if (!own) return [name, [{ kind }, level, '']];
      // Of the series only: dragon leather says nothing about a dragon necklace.
      const alike = supplies.filter(
        (s) => series.get(s.kind) === own && tiers.get(s.name) === tier,
      );
      return [name, [{ kind: own }, Math.min(...alike.map((s) => s.level)), tier]];
    }),
  );
}

/** What is known about items from elsewhere. */
export interface Known {
  wearables: Record<string, Wearable>;
  foods: Record<string, number>;
  /** The experience for burying each kind of bones. */
  bones: Record<string, number>;
  recipes: Recipe[];
  /** What is gathered. */
  gathered: { item: string; skill: string; level: number }[];
}

/**
 * Where everything belongs in a tidy bank, by name. Each shelf has an order of its own, mostly by
 * level from the lowest up, then by value. The number of the item in the game only decides between
 * those that are alike in everything else.
 */
export function readShelves(
  content: Pick<Content, 'files' | 'configs' | 'pack'>,
  { wearables, foods, bones, recipes, gathered }: Known,
): Map<string, Shelved> {
  const ids = new Map([...content.pack('obj')].map(([id, key]) => [key, id]));
  const uses = readUses(content);
  // Digging is what most clues want, and the script of the spade says so.
  const dug = new Set(
    content
      .files('rs2')
      .flatMap(({ text }) =>
        [...code(text).matchAll(/^\[opheld1,(\w+)\]([\s\S]*?)(?=^\[|$(?![\s\S]))/gm)]
          .filter(([, , body]) => body!.includes('~trail_'))
          .map(([, key]) => key!),
      ),
  );
  const tools = new Set(recipes.flatMap((r) => r.tools));
  const materials = new Set(recipes.flatMap((r) => r.materials.map((m) => m.item)));
  const skills = new Map<string, string>();
  // Of those that something is for, the skill that gives it says most, then the first that takes it.
  for (const { item, skill } of gathered) if (!skills.has(item)) skills.set(item, skill);
  for (const { product, skill, materials: from, tools: held } of recipes) {
    for (const item of [...from.map((m) => m.item), ...held, product]) {
      if (!skills.has(item)) skills.set(item, skill ?? '');
    }
  }

  /** The level that it takes to get or make something, or else to do anything with it. */
  const levels = new Map<string, number>();
  const sources: [items: string[], level: number][][] = [
    gathered.map((g) => [[g.item], g.level]),
    // Not what is only done to something that has the name already, such as an amulet's string.
    recipes
      .filter((r) => !r.materials.some((m) => m.item === r.product))
      .map((r) => [[r.product], r.level]),
    recipes.map((r) => [r.materials.map((m) => m.item), r.level]),
    recipes.map((r) => [r.tools, r.level]),
  ];
  for (const ways of sources) {
    const lowest = new Map<string, number>();
    for (const [made, level] of ways) {
      for (const item of made) lowest.set(item, Math.min(lowest.get(item) ?? Infinity, level));
    }
    for (const [item, level] of lowest) if (!levels.has(item)) levels.set(item, level);
  }
  /** The level for the bars of each metal, which tells bronze from iron: both are worn at level 1. */
  const metals = new Map<string, number>();
  for (const { product, level } of recipes) {
    const metal = /^(\w+) bar$/.exec(product)?.[1];
    if (metal) metals.set(metal, level);
  }

  const all = byName(content);
  const idOf = (name: string) =>
    Math.min(...all.get(name)!.map((c) => ids.get(c.name) ?? Infinity));
  const valueOf = (name: string) =>
    Math.max(...all.get(name)!.map((c) => Number(get(c, 'cost') ?? 1)));
  const titleOf = (name: string) => name.replace(VARIANT, '');
  // The game leaves the level out for some variants, so what one of them takes, all do.
  const wornAt = new Map<string, number>();
  for (const [name, { levels: takes }] of Object.entries(wearables)) {
    const level = Math.max(wornAt.get(titleOf(name)) ?? 0, ...Object.values(takes));
    if (level > 0) wornAt.set(titleOf(name), level);
  }
  const firstWord = (name: string) => name.split(' ')[0]!;
  const metalOf = (name: string) => metals.get(firstWord(name)) ?? Infinity;
  // Arrows say nothing of a level, but all else that is called "Rune" takes the same.
  const byWord = new Map<string, Set<number>>();
  for (const [name, level] of wornAt) {
    byWord.set(firstWord(name), (byWord.get(firstWord(name)) ?? new Set()).add(level));
  }
  /** The level for wearing something. What has none, such as an amulet, comes after all tiers. */
  const tierOf = (name: string) => {
    const alike = [...(byWord.get(firstWord(name)) ?? [])];
    return wornAt.get(titleOf(name)) ?? (alike.length === 1 ? alike[0]! : Infinity);
  };
  /** What something is a variant of, such as the dagger without the poison, or else itself. */
  const plainOf = (name: string) => (all.has(titleOf(name)) ? titleOf(name) : name);
  /** Things that look the same but for their colours, such as all bars, have one model. */
  const lookOf = (name: string) => get(all.get(plainOf(name))![0]!, 'model') ?? name;
  /** The game has categories for some of what belongs together, such as all raw fish. */
  const kindOf = (name: string) => get(all.get(name)![0]!, 'category') ?? lookOf(name);

  /** The supplies of each skill, which are sorted once all of them are known. */
  const bySkill = new Map<number, Supply[]>();
  const lookAt = new Map<string, number>();
  for (const name of all.keys()) {
    lookAt.set(lookOf(name), Math.min(lookAt.get(lookOf(name)) ?? Infinity, idOf(name)));
  }

  const sorted: { name: string; shelf: Shelf; order: Order[] }[] = [];
  for (const [name, items] of all) {
    const [first] = items as [Config];
    const plain = plainOf(name);
    /** All bronze things come together, then all iron ones, and so on. */
    const tier = [tierOf(name), metalOf(name)];
    const category = get(first, 'category') ?? '';
    const isIn = (folder: string) => items.every((c) => c.file.startsWith(folder));
    const worn = wearables[name];
    const ammunition = AMMUNITION.indexOf(category);
    const put = (shelf: Shelf, ...order: Order[]) =>
      sorted.push({ name, shelf, order: [...order, idOf(name)] });
    // Bones take no level, but give more or less. What is worn without one is for beginners.
    const level = bones[name] ?? levels.get(name) ?? (worn ? 1 : Infinity);
    const rising = [{ kind: kindOf(name) }, level, metalOf(name), valueOf(name)];

    const isKnown = tools.has(name) || materials.has(name) || foods[name] !== undefined;
    if (name === 'Coins') put('coins');
    else if (!isKnown && isUseless(items, uses)) put('useless', titleOf(name));
    else if (first.file.startsWith('minigames/game_trail/') || dug.has(first.name))
      put('clue', { kind: titleOf(name) });
    else if (first.file.endsWith('/runes.obj'))
      put('runes', levels.get(name) ?? Infinity, valueOf(name));
    else if (ammunition >= 0 || worn?.slot === QUIVER) {
      const kind = ammunition < 0 ? AMMUNITION.length : ammunition;
      const strength = wearables[plain]?.bonuses.rangebonus ?? 0;
      const type = [kind, lookAt.get(lookOf(name))!];
      put('ammunition', ...tier, ...type, strength, valueOf(plain), idOf(plain));
    } else if (category === 'potion' && DOSES.test(name)) {
      const [, kind, doses] = DOSES.exec(name)!;
      const brewed = [1, 2, 3, 4].map((n) => levels.get(`${kind}(${n})`) ?? Infinity);
      put('potions', Math.min(...brewed), kind!, -Number(doses));
    } else if (foods[name] !== undefined) put('food', foods[name]);
    else {
      const style = worn && styleOf(worn, category);
      const skill =
        items.flatMap((c) => /^skill_([a-z]+)\//.exec(c.file)?.[1] ?? [])[0] ?? skills.get(name);
      const used = usesOf(uses, items);
      const isOfQuest =
        isIn('quests/') || (used.length > 0 && used.every((f) => f.startsWith('quests/')));
      const at = SKILLS.indexOf(skill ?? '');
      const trade = at < 0 ? SKILLS.length : at;
      if (worn && FOR_WORK.test(first.file)) put('supplies', 0, ...tier, trade, valueOf(name));
      else if (tools.has(name)) {
        put('supplies', 1, trade, ...rising);
      } else if (style) {
        // The one with the most charges first, as with potions.
        const charges = Number(DOSES.exec(name)?.[2] ?? 0);
        put(style, ...tier, WORN.indexOf(worn!.slot), valueOf(plain), idOf(plain), -charges);
      } else if (skills.has(name) || (skill !== undefined && !worn)) {
        bySkill.set(trade, [...(bySkill.get(trade) ?? []), { name, kind: kindOf(name), level }]);
      } else if (isOfQuest) {
        const [quest] = [first.file, ...used.toSorted()].filter((f) => f.startsWith('quests/'));
        put('quest', quest?.split('/')[1] ?? '', titleOf(name));
      } else if (worn) put('clothes', WORN.indexOf(worn.slot), { kind: lookOf(name) });
      // What something is done with, though no skill has to do with it, such as a rope.
      else if (used.length > 0) put('supplies', 3, 0, ...rising);
      else put('other', titleOf(name));
    }
  }
  for (const [trade, supplies] of bySkill) {
    const kindAt = new Map<string, number>();
    for (const { name, kind } of supplies) {
      kindAt.set(kind, Math.min(kindAt.get(kind) ?? Infinity, idOf(name)));
    }
    const series = readSeries(supplies);
    for (const { name, kind, level } of supplies) {
      const order = [...series.get(name)!, kindAt.get(kind)!, level, metalOf(name), valueOf(name)];
      sorted.push({ name, shelf: 'supplies', order: [2, trade, ...order, idOf(name)] });
    }
  }
  /** The lowest number of each kind, among what is equal in all that comes before it. */
  const firsts = new Map<string, number>();
  const among = (shelf: Shelf, order: Order[], i: number) =>
    JSON.stringify([shelf, ...order.slice(0, i + 1)]);
  for (const { name, shelf, order } of sorted) {
    for (const [i, one] of order.entries()) {
      if (typeof one !== 'object') continue;
      const key = among(shelf, order, i);
      firsts.set(key, Math.min(firsts.get(key) ?? Infinity, idOf(name)));
    }
  }
  const ranked = sorted.map(({ name, shelf, order }) => ({
    ...{ name, shelf },
    order: [
      SHELVES.indexOf(shelf),
      ...order.map((one, i) =>
        typeof one === 'object' ? firsts.get(among(shelf, order, i))! : one,
      ),
    ],
  }));
  ranked.sort((a, b) => {
    const at = a.order.findIndex((one, i) => one !== b.order[i]);
    return at < 0 ? 0 : a.order[at]! < b.order[at]! ? -1 : 1;
  });
  return new Map(ranked.map(({ name, shelf }, place) => [name, { shelf, place }]));
}
