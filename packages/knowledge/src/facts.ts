import { CLUE_SCROLL, withoutNumber, type Leaving } from '@harness/protocol';
import { col, cols, get, param, type Config, type Content } from './content.ts';
import { deathDrop, type Creature } from './creatures.ts';
import { readPrayers } from './prayers.ts';
import { shopOf } from './shops.ts';
import { describeGuard, describeWearable, guardOf, readWearables } from './wearables.ts';

/** Something that can be looked up. */
export interface Subject {
  kind: 'item' | 'npc' | 'scenery' | 'shop' | 'quest' | 'spell' | 'prayer' | 'place';
  name: string;
  text: string;
  /** Other words that should find it. */
  words: string;
  /** Names of other subjects whose places are worth telling, as `kind:name`. */
  see: string[];
}

/** Experience is written down in tenths. */
export const xpOf = (tenths: string | undefined) => Number(tenths ?? 0) / 10;
const xp = (tenths: string | undefined) => (tenths ? `${Number(tenths) / 10} xp` : '');
const list = (parts: (string | false | undefined | null)[]) => parts.filter(Boolean).join(', ');
/** What the ways to attack are called. */
const ATTACKS = {
  melee: 'blows',
  range: 'arrows or the like',
  magic: 'spells, which dragonhide keeps off and metal armour does not',
};
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/**
 * What fishing spots give, by the kind of spot: option, tool, fish, level, and experience. The
 * scripts have it spread out, so this is written down by hand.
 */
export const spots: Record<
  string,
  [how: string, tool: string, fish: string, level: number, xp: number][]
> = {
  saltfish: [
    ['Net', 'small fishing net', 'Raw shrimps', 1, 10],
    ['Net', 'small fishing net', 'Raw anchovies', 15, 40],
    ['Bait', 'fishing rod and bait', 'Raw sardine', 5, 20],
    ['Bait', 'fishing rod and bait', 'Raw herring', 10, 30],
  ],
  freshfish: [
    ['Lure', 'fly fishing rod and feathers', 'Raw trout', 20, 50],
    ['Lure', 'fly fishing rod and feathers', 'Raw salmon', 30, 70],
    ['Bait', 'fishing rod and bait', 'Raw pike', 25, 60],
  ],
  rarefish: [
    ['Cage', 'lobster pot', 'Raw lobster', 40, 90],
    ['Harpoon', 'harpoon', 'Raw tuna', 35, 80],
    ['Harpoon', 'harpoon', 'Raw swordfish', 50, 100],
  ],
  memberfish: [
    ['Net', 'big fishing net', 'Raw mackerel', 16, 20],
    ['Net', 'big fishing net', 'Raw cod', 23, 45],
    ['Net', 'big fishing net', 'Raw bass', 46, 100],
    ['Harpoon', 'harpoon', 'Raw shark', 76, 110],
  ],
};
/** The name to look a creature up by. Fishing spots all have the same one in the game. */
export const shownAs = ({ category, name }: Creature): string => {
  const fish = spots[category ?? '']?.map(([, , f]) => f.replace('Raw ', ''));
  return fish ? `Fishing spot for ${fish.join(', ')}` : name;
};

/** Collects sentences on each subject, from many files. */
export class Notes {
  readonly all = new Map<string, { subject: Subject; says: string[] }>();

  on(kind: Subject['kind'], name: string, words = ''): string[] {
    const key = `${kind}:${name}`;
    let entry = this.all.get(key);
    if (!entry) {
      entry = { subject: { kind, name, text: '', words, see: [] }, says: [] };
      this.all.set(key, entry);
    }
    if (words && !entry.subject.words.includes(words)) entry.subject.words += ` ${words}`;
    return entry.says;
  }

  see(kind: Subject['kind'], name: string, other: string): void {
    this.on(kind, name);
    const { see } = this.all.get(`${kind}:${name}`)!.subject;
    if (!see.includes(other)) see.push(other);
  }

  readonly #sales = new Map<string, { shop: string; price: number }[]>();
  readonly #drops = new Map<string, { npc: Creature; share: number }[]>();

  sale(item: string, shop: string, price: number): void {
    this.#sales.set(item, [...(this.#sales.get(item) ?? []), { shop, price }]);
  }

  drop(item: string, npc: Creature, share: number): void {
    if (npc.level === 0) return;
    this.#drops.set(item, [...(this.#drops.get(item) ?? []), { npc, share }]);
  }

  /** Where to buy an item and who leaves it behind: only the best, or the text gets long. */
  #sources(): void {
    for (const [item, all] of this.#sales) {
      const best = all.sort((a, b) => a.price - b.price).slice(0, MOST_SOURCES);
      this.on('item', item).push(
        `Sold at ${best.map((s) => `${s.shop} (${s.price} coins)`).join(', ')}`,
      );
      for (const { shop } of best) this.see('item', item, `shop:${shop}`);
    }
    for (const [item, all] of this.#drops) {
      const names = new Set<string>();
      const often = all.filter(({ share }) => share >= SELDOM);
      const best = (often.length > 0 ? often : all)
        // Weak creatures first, of those that leave it often enough.
        .sort((a, b) => b.share / (b.npc.level + 5) - a.share / (a.npc.level + 5))
        .filter(({ npc }) => !names.has(npc.name) && names.add(npc.name))
        .slice(0, MOST_SOURCES);
      const text = best.map(({ npc, share }) => {
        const level = npc.level ? ` level ${npc.level}` : '';
        return `${npc.name}${level} (${share < 1 ? `1 in ${Math.round(1 / share)}` : 'always'})`;
      });
      this.on('item', item).push(`Dropped by ${text.join(', ')}`);
      for (const { npc } of best) this.see('item', item, `npc:${npc.name}`);
    }
  }

  subjects(): Subject[] {
    this.#sources();
    return [...this.all.values()].map(({ subject, says }) => ({
      ...subject,
      text: [...new Set(says)]
        .map((t) => t[0]!.toUpperCase() + t.slice(1))
        .map((t) => (/[.!?]$/.test(t) ? t : `${t}.`))
        .join(' '),
    }));
  }
}

const MOST_SOURCES = 4;
/** Whoever leaves something more seldom than this is only named if nobody leaves it more often. */
const SELDOM = 1 / 200;
const NOTHING: Config = { name: '', file: '', lines: [] };
const COLOUR = /@\w{3}@/g;

/**
 * What can be said about everything. `scenery` has the names that players see by the names in
 * the content, and is given better ones here for rocks, which all look the same.
 */
export function facts(
  content: Content,
  npcs: Map<number, Creature>,
  scenery: Map<string, string>,
): Notes {
  const notes = new Notes();
  const objs = content.configs('obj');
  /** There is one entry for all clue scrolls. */
  const itemName = (key: string) =>
    key === CLUE_SCROLL ? key : withoutNumber(get(objs.get(key) ?? NOTHING, 'name') ?? '');
  const item = (key: string | undefined) => (key && itemName(key)) || key?.replace(/_/g, ' ') || '';
  const wearables = readWearables(content);
  /** Things without a name are not items that anyone sees. */
  const on = (key: string | undefined) => (key && itemName(key) ? notes.on('item', item(key)) : []);

  for (const [key, c] of objs) {
    const name = itemName(key);
    if (!name || get(c, 'certlink')) continue;
    const says = notes.on('item', name);
    if (says.length > 0) continue;
    says.push(
      // What one of them says is not true of the others.
      name === CLUE_SCROLL
        ? 'A step of a treasure trail'
        : `${get(c, 'desc') ?? 'An item'}`.replace(/\.$/, ''),
      list([
        `worth ${get(c, 'cost') ?? 1} coins`,
        get(c, 'stackable') === 'yes' && 'stacks',
        get(c, 'members') === 'yes' && 'members only',
      ]),
    );
    const worn = wearables[name] && describeWearable(wearables[name]);
    if (worn) says.push(worn);
  }
  const rows = [...content.configs('dbrow').values()];
  const table = (name: string) => rows.filter((r) => get(r, 'table') === name);
  for (const r of table('mining_table')) {
    const out = item(col(r, 'rock_output'));
    if (!out) continue;
    const how = `mined at level ${col(r, 'rock_level') ?? 1}, ${xp(col(r, 'rock_exp'))}`;
    notes.on('item', out).push(`Can be ${how}`);
    const name = `${out} rocks`;
    notes.on('scenery', name, `mine rock ${out}`).push(`${out}, ${how}`);
    notes.see('item', out, `scenery:${name}`);
    for (const k of cols(r, 'rock')) scenery.set(k, name);
  }
  for (const r of table('woodcutting_trees')) {
    const out = item(col(r, 'product'));
    if (!out) continue;
    const how = `cut at woodcutting level ${col(r, 'levelrequired') ?? 1}, ${xp(col(r, 'productexp'))}`;
    notes.on('item', out).push(`Can be ${how}`);
    for (const k of cols(r, 'tree')) {
      const name = scenery.get(k);
      if (!name) continue;
      notes.on('scenery', name, `chop ${out}`).push(`Gives ${out}, ${how}`);
      notes.see('item', out, `scenery:${name}`);
    }
  }
  for (const r of table('smithing')) {
    const bar = `${col(r, 'bar_amount')} ${item(col(r, 'bar'))}`;
    on(col(r, 'product')).push(
      `Smithed on an anvil at level ${col(r, 'levelrequired')} from ${bar}, with a hammer`,
    );
  }
  for (const r of table('cooking_generic')) {
    const how = `cooking level ${col(r, 'levelrequired')}, ${xp(col(r, 'experience'))}`;
    on(col(r, 'cooked')).push(`Cooked from ${item(col(r, 'uncooked'))}, ${how}`);
    on(col(r, 'uncooked')).push(`Cooked on a fire or range at ${how}`);
  }
  for (const r of table('fletching_table')) {
    const [product, amount] = (col(r, 'product') ?? '').split(',');
    on(product).push(
      `Fletched${Number(amount) > 1 ? ` ${amount} at a time` : ''} from ${item(col(r, 'item'))} at level ${col(r, 'level')}, ${xp(col(r, 'experience'))}`,
    );
  }
  for (const r of table('fletch_bow_table')) {
    for (const kind of ['shortbow', 'longbow']) {
      const [product, level, gain] = (col(r, kind) ?? '').split(',');
      if (!product) continue;
      on(product).push(
        `Cut from ${item(col(r, 'log'))} with a knife at fletching level ${level}, ${xp(gain)}`,
      );
    }
  }
  for (const r of table('craft_leather_table')) {
    const [leather, amount] = (col(r, 'leather') ?? '').split(',');
    on(col(r, 'product')).push(
      `Crafted from ${amount} ${item(leather)} at level ${col(r, 'levelrequired')}, ${xp(col(r, 'productexp'))}, with needle and thread`,
    );
  }
  for (const r of table('gem_cutting_table')) {
    on(col(r, 'cut_gem')).push(
      `Cut from ${item(col(r, 'uncut_gem'))} with a chisel at crafting level ${col(r, 'level')}, ${xp(col(r, 'experience'))}`,
    );
  }
  for (const r of table('runecraft_table')) {
    const name = `${col(r, 'name')} altar`;
    const how = `Made from rune essence at level ${col(r, 'level')}, ${xp(col(r, 'experience'))}, at the ${name} with a ${item(col(r, 'talisman'))}`;
    on(col(r, 'rune')).push(how);
  }
  for (const r of table('pickpocket')) {
    const names = new Set(
      cols(r, 'npc').flatMap((k) => [...npcs.values()].filter((n) => n.key === k)),
    );
    for (const { name } of names) {
      notes
        .on('npc', name, 'pickpocket')
        .push(`Pickpocketed at thieving level ${col(r, 'level')}, ${xp(col(r, 'experience'))}`);
    }
  }
  for (const r of table('magic_spell_table')) {
    const name = col(r, 'name') ?? get(r, 'name') ?? r.name.replace(/^magic_spell_/, '');
    const held = item(col(r, 'wornrequired'));
    const runes = (col(r, 'runesrequired') ?? '').split(',');
    const needs = [0, 2, 4]
      .filter((i) => runes[i] && runes[i] !== 'null')
      .map((i) => `${runes[i + 1]} ${item(runes[i])}`);
    notes
      .on(
        'spell',
        capital(name.replace(/_/g, ' ').replace(/^teleport (.+)/, '$1 teleport')),
        'magic spell cast',
      )
      .push(
        list([
          `Magic level ${col(r, 'levelrequired')}`,
          needs.length > 0 && `costs ${needs.join(' + ')}`,
          xp(col(r, 'experience')),
          col(r, 'maxhit') && `hits up to ${col(r, 'maxhit')}`,
          held && `only with ${held} in the hand`,
          col(r, 'members') === 'true' && 'members only',
        ]),
      );
  }
  for (const { name, level, does } of readPrayers(content)) {
    notes.on('prayer', name).push(list([`Prayer level ${level}`, does]));
  }
  for (const c of content.configs('struct').values()) {
    const product = param(c, 'product');
    if (!product) continue;
    const level = param(c, 'levelrequired') ?? param(c, 'levelrequire') ?? '1';
    const second = param(c, 'ingredient_secondary');
    const from = list([
      item(param(c, 'ingredient')),
      second && `${param(c, 'ingredient_secondary_count') ?? 1} ${item(second)}`,
      item(param(c, 'gem')),
    ]);
    const skill = /skill_(\w+)/.exec(c.file)?.[1];
    if (!skill) continue;
    on(product).push(
      `Made by ${skill} at level ${level}${from ? ` from ${from}` : ''}, ${xp(param(c, 'productexp'))}`.replace(
        /, $/,
        '',
      ),
    );
  }

  const byKey = new Map([...npcs.values()].map((n) => [n.key, n]));
  const byName = new Map<string, Creature[]>();
  for (const n of npcs.values()) byName.set(shownAs(n), [...(byName.get(shownAs(n)) ?? []), n]);
  for (const [category, all] of Object.entries(spots)) {
    const name = shownAs({ category, name: '' } as Creature);
    for (const [how, tool, fish, level, gain] of all) {
      notes
        .on('npc', name, 'fish fishing')
        .push(`${how} (${tool}): ${fish}, level ${level}, ${gain} xp`);
      notes.on('item', fish).push(`Fished at level ${level}, ${gain} xp, with ${tool}`);
      notes.see('item', fish, `npc:${name}`);
    }
  }
  const stock = content.configs('inv');
  const shops = new Set<string>();
  for (const [name, kinds] of byName) {
    const levels = [...new Set(kinds.filter((k) => k.level > 0).map((k) => k.level))].sort(
      (a, b) => a - b,
    );
    const says = notes.on('npc', name);
    if (levels.length > 0) {
      const hp = [...new Set(kinds.filter((k) => k.level > 0).map((k) => k.hitpoints))];
      const hunts = kinds.find((k) => k.hunts && k.level > 0);
      says.unshift(
        `Combat level ${levels.join(', ')}; ${hp.sort((a, b) => a - b).join(', ')} hitpoints`,
      );
      says.push(describeGuard(guardOf(kinds.find((k) => k.level > 0)!.config)));
      const means = kinds.flatMap((k) => (k.level > 0 ? k.attacks.map(({ how }) => how) : []));
      if (means.some((how) => how !== 'melee')) {
        const all = [...new Set(means)].map((how) => ATTACKS[how]);
        says.push(`Attacks with ${all.join(' and ')}`);
      }
      if (hunts) {
        says.push(
          hunts.hunts!.always
            ? 'Attacks everyone it sees'
            : `Attacks first, unless your combat level is above ${2 * levels.at(-1)!}`,
        );
      }
    } else if (get(kinds[0]!.config, 'desc')) {
      says.unshift(get(kinds[0]!.config, 'desc')!.replace(/\.$/, ''));
    }
    for (const kind of kinds) {
      const { config } = kind;
      const { title, stock: key = '' } = shopOf(kind) ?? {};
      const shop = stock.get(key);
      if (!shop || !title || shops.has(title)) continue;
      shops.add(title);
      const factor = Number(param(config, 'shop_sell_multiplier') ?? 1000) / 1000;
      const goods = shop.lines
        .filter(([k]) => /^stock\d+$/.test(k))
        .map(([, v]) => v.split(','))
        .map(([key = '', count]) => {
          const cost = Number(get(objs.get(key) ?? shop, 'cost') ?? 1);
          return { name: item(key), count: Number(count), price: Math.floor(cost * factor) };
        });
      const sold = goods.filter((g) => g.count > 0);
      notes
        .on('shop', title, `shop store ${sold.map((g) => g.name).join(' ')}`)
        .push(
          `Run by ${name}. Sells ${sold.map((g) => `${g.name} (${g.price})`).join(', ') || 'what others have sold to it'}`,
        );
      if (kinds.length < 4) says.push(`Runs ${title}`);
      for (const g of sold) {
        notes.sale(g.name, title, g.price);
      }
    }
  }

  drops(content, byKey, (npc, sayings) => {
    const says = notes.on('npc', npc.name);
    if (says.some((s) => s.startsWith('Drops'))) return;
    says.push(
      `Drops ${sayings.map((d) => `${item(d.item)}${d.count > 1 ? `×${d.count}` : ''}${d.share < 1 ? ` (1 in ${Math.round(1 / d.share)})` : ''}`).join(', ')}`,
    );
    for (const d of sayings) {
      const name = itemName(d.item);
      if (name) notes.drop(name, npc, d.share);
    }
  });

  for (const { file, text } of content.files('rs2')) {
    if (!/^quests\/.*journal/.test(file)) continue;
    const title =
      /~quest_journal\(\s*"([^"]+)"/.exec(text)?.[1] ?? /\$n\s*=\s*"([^"]+)"/.exec(text)?.[1];
    if (!title) continue;
    // What the journal says before the quest is begun.
    const start = text
      .slice(text.search(/\bif\s*\(/))
      .split(/\}\s*else|return;|~quest_journal/)[0]!;
    const says = [...start.matchAll(/"((?:[^"\\])*)"/g)]
      .map((m) =>
        m[1]!
          .replace(COLOUR, '')
          .replace(/<[^>]*>/g, '')
          .replace(/\|+/g, ' ')
          .trim(),
      )
      .filter((t) => t.length > 12);
    const heard = [...new Set(says)].join(' ').replace(/\s+/g, ' ').slice(0, 500);
    if (heard) notes.on('quest', title, 'quest start').push(heard.replace(/\.$/, ''));
  }
  return notes;
}

/** What each creature leaves behind, by the names that players see. */
export function leavings(content: Content, npcs: Map<string, Creature>): Map<string, Leaving[]> {
  const objs = content.configs('obj');
  const all = new Map<string, Leaving[]>();
  const add = (npc: Creature, left: Leaving[]) => {
    if (all.has(npc.key)) return;
    const named = left.flatMap(({ item, ...how }) => {
      const obj = objs.get(item);
      const name = item === CLUE_SCROLL ? item : obj && get(obj, 'name');
      return name ? [{ item: name, ...how }] : [];
    });
    all.set(npc.key, named);
  };
  drops(content, npcs, add);
  // Those without a script of their own only leave their bones.
  for (const npc of npcs.values()) add(npc, [{ item: deathDrop(npc), count: 1, share: 1 }]);
  return all;
}

/** What is left on average by several who look alike but do not all leave the same. */
export function shared(all: Leaving[][]): Leaving[] {
  const sums = new Map<string, Leaving>();
  for (const { item, count, share } of all.flat()) {
    const known = sums.get(item);
    const part = share / all.length;
    if (known) known.share += part;
    else sums.set(item, { item, count, share: part });
  }
  return [...sums.values()].sort((a, b) => b.share - a.share);
}

/** Clue scrolls come on top of all else, by a procedure that is given how seldom that is. */
const CLUE = /~trail_\w+cluedrop\(\s*(\d+)/;
/**
 * A roll of its own for something rare, beside the one that decides about all else. It may end the
 * script, which makes the rest more seldom by so little that it is not reckoned with.
 */
const RARE = /if\s*\(random\((\d+)\) = 0\)\s*\{([^{}]*)\}/g;
const DROP =
  /random\((\d+)\)|<\s*(\d+)\)|obj_add\([^,]+,\s*(npc_param\(death_drop\)|~randomherb|\w+),\s*(\d+|[^,]+)/g;

/** What creatures leave behind, read from the scripts that run when they die. */
function drops(
  content: Content,
  npcs: Map<string, Creature>,
  use: (npc: Creature, drops: Leaving[]) => void,
): void {
  const all = content.files('rs2');
  const labels = new Map<string, string>();
  const heads = /^\[(\w+),([^\]]+)\]/gm;
  const deaths: [string, string][] = [];
  for (const { text: raw } of all) {
    if (!raw.includes('obj_add(') && !raw.includes('ai_queue3')) continue;
    const text = raw.replace(/\/\/.*$/gm, '');
    const found = [...text.matchAll(heads)];
    for (const [i, head] of found.entries()) {
      const body = text.slice(head.index + head[0].length, found[i + 1]?.index);
      if (head[1] === 'label' || head[1] === 'proc') labels.set(head[2]!, body);
      if (head[1] === 'ai_queue3') deaths.push([head[2]!, body]);
    }
  }
  // The script of one creature goes before that of its whole category.
  deaths.sort(([a], [b]) => Number(a.startsWith('_')) - Number(b.startsWith('_')));
  for (const [who, body] of deaths) {
    const [label] = [...body.matchAll(/[@~](\w*drop\w*)/g)]
      .map(([, name]) => name!)
      .filter((name) => !name.startsWith('trail_'));
    // Some leave the usual things first, and hand on for the rest.
    const text = [body, labels.get(label ?? '') ?? '']
      .filter((t) => t.includes('obj_add('))
      .join('\n');
    const kinds = who.startsWith('_')
      ? [...npcs.values()].filter((n) => `_${n.category}` === who)
      : [npcs.get(who)].filter((n) => n !== undefined);
    const rolls = [...text.matchAll(RARE)].map(([, sides, block]) => ({
      text: block!,
      share: 1 / Number(sides),
    }));
    for (const npc of kinds) {
      const found: Leaving[] = [];
      const add = (key: string, amount: string | undefined, share: number) =>
        found.push({
          // All herbs look alike until they are identified, so any of them will do.
          item: key.startsWith('npc_param')
            ? deathDrop(npc)
            : key === '~randomherb'
              ? 'unidentified_guam'
              : key,
          count: Number(amount) || 1,
          share,
        });
      for (const roll of rolls) {
        for (const [, , , key, amount] of roll.text.matchAll(DROP)) {
          if (key) add(key, amount, roll.share);
        }
      }
      let of = 0;
      let before = 0;
      /** The share that the latest comparison gives to what follows it. */
      let next = 1;
      for (const [, sides, below, key, amount] of text.replace(RARE, '').matchAll(DROP)) {
        if (sides) [of, before] = [Number(sides), 0];
        if (below) {
          next = (Number(below) - before) / (of || 1);
          before = Number(below);
          continue;
        }
        if (key) add(key, amount, of > 0 ? next : 1);
      }
      const [, seldom] = CLUE.exec(text) ?? [];
      if (seldom) found.push({ item: CLUE_SCROLL, count: 1, share: 1 / Number(seldom) });
      if (found.length > 0) use(npc, merge(found));
    }
  }
}
/** One line for each item, with how often it comes in all. */
function merge(all: Leaving[]): Leaving[] {
  const sums = new Map<string, Leaving>();
  for (const d of all) {
    const known = sums.get(d.item);
    if (known) known.share = Math.min(1, known.share + d.share);
    else sums.set(d.item, { ...d });
  }
  return [...sums.values()].sort((a, b) => b.share - a.share);
}
