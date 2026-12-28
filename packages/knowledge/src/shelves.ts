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

/** What is known about items from elsewhere. */
export interface Known {
  wearables: Record<string, Wearable>;
  foods: Record<string, number>;
  recipes: Recipe[];
  /** What is gathered. */
  gathered: { item: string; skill: string }[];
}

/** Where everything belongs in a tidy bank, by name. */
export function readShelves(
  content: Pick<Content, 'files' | 'configs' | 'pack'>,
  { wearables, foods, recipes, gathered }: Known,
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

  const sorted: { name: string; shelf: Shelf; order: (number | string)[] }[] = [];
  for (const [name, items] of byName(content)) {
    const [first] = items as [Config];
    const id = Math.min(...items.map((c) => ids.get(c.name) ?? Infinity));
    const value = Math.max(...items.map((c) => Number(get(c, 'cost') ?? 1)));
    const category = get(first, 'category') ?? '';
    const isIn = (folder: string) => items.every((c) => c.file.startsWith(folder));
    const worn = wearables[name];
    const ammunition = AMMUNITION.indexOf(category);
    const put = (shelf: Shelf, ...order: (number | string)[]) =>
      sorted.push({ name, shelf, order: [...order, id] });

    const isKnown = tools.has(name) || materials.has(name) || foods[name] !== undefined;
    if (name === 'Coins') put('coins');
    else if (!isKnown && isUseless(items, uses)) put('useless');
    else if (first.file.startsWith('minigames/game_trail/') || dug.has(first.name)) put('clue');
    else if (first.file.endsWith('/runes.obj')) put('runes');
    else if (ammunition >= 0 || worn?.slot === QUIVER) {
      put('ammunition', ammunition < 0 ? AMMUNITION.length : ammunition);
    } else if (category === 'potion' && DOSES.test(name)) {
      const [, kind, doses] = DOSES.exec(name)!;
      put('potions', kind!, -Number(doses));
    } else if (foods[name] !== undefined) put('food', -foods[name]);
    else {
      const style = worn && styleOf(worn, category);
      const skill =
        items.flatMap((c) => /^skill_([a-z]+)\//.exec(c.file)?.[1] ?? [])[0] ?? skills.get(name);
      const used = usesOf(uses, items);
      const isOfQuest =
        isIn('quests/') || (used.length > 0 && used.every((f) => f.startsWith('quests/')));
      if (tools.has(name) || (worn && FOR_WORK.test(first.file))) put('supplies', 0);
      else if (style) put(style, WORN.indexOf(worn!.slot), -value);
      else if (skills.has(name) || (skill !== undefined && !worn)) {
        const at = SKILLS.indexOf(skill ?? '');
        put('supplies', 1 + (at < 0 ? SKILLS.length : at));
      } else if (isOfQuest) put('quest', first.file.startsWith('quests/') ? first.file : '');
      else if (worn) put('clothes', WORN.indexOf(worn.slot));
      // What something is done with, though no skill has to do with it, such as a rope.
      else if (used.length > 0) put('supplies', 2 + SKILLS.length);
      else put('other');
    }
  }
  const compare = (a: number | string, b: number | string) =>
    typeof a === 'number' && typeof b === 'number'
      ? a - b
      : String(a) < String(b)
        ? -1
        : Number(String(a) > String(b));
  sorted.sort((a, b) => {
    const shelves = SHELVES.indexOf(a.shelf) - SHELVES.indexOf(b.shelf);
    if (shelves !== 0) return shelves;
    for (const [i, one] of a.order.entries()) {
      const by = b.order[i] === undefined ? 0 : compare(one, b.order[i]);
      if (by !== 0) return by;
    }
    return 0;
  });
  return new Map(sorted.map(({ name, shelf }, place) => [name, { shelf, place }]));
}
