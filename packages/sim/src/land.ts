import {
  isNoted,
  noted,
  spotKey,
  unnoted,
  type Button,
  type QuestFacts,
  type Recipe,
  type Spot,
  type Wearable,
} from '@harness/protocol';
import {
  Collision,
  isScreen,
  get,
  Library,
  param,
  openContent,
  readQuests,
  readFoods,
  readAimed,
  readAutocast,
  readPrayers,
  readWearables,
  readTeleports,
  readUnaimed,
  readWorld,
  squareOf,
  parseConfigs,
  type Aimed,
  type Prayer,
  type Config,
  type Creature,
  type Files,
  type Link,
  type Placed,
  type SceneryType,
  shopAsOpened,
  type ShopType,
  type Teleport,
} from '@harness/knowledge';
import { Tables } from './tables.ts';
import path from 'node:path';
import { SIZE } from '@harness/bridge/paths';

/** A piece of scenery on the map. */
export interface Thing extends Placed {
  key: number;
  /** A door that opens for anyone. */
  door: boolean;
  /** What it looks like once opened, such as an open trapdoor. */
  next: SceneryType | null;
}

export interface ItemType {
  /** As the scripts call it. */
  key: string;
  options: string[];
  stacks: boolean;
  value: number;
}

/** A part of a window, as the game's files have it. */
export interface Part {
  /** What scripts call it, such as `tribal_door2:com_12`. */
  key: string;
  id: number;
  kind: Button['kind'] | null;
  /** What it says until a script changes it. */
  text: string;
  /** What the menu says of a button without a text. */
  action: string;
  hidden: boolean;
  /** Whether the things that lie in it can be used, or are only shown. */
  hasMenus: boolean;
  /** The part that it is in, or null. */
  layer: string | null;
  /** The number of its picture, if it is one, until a script changes it. */
  picture: number | null;
  /** For toggles and choices: the variable that it sets, and to what. */
  sets: { variable: string; value: number } | null;
}
const BUTTONS: Record<string, Button['kind']> = {
  ...{ normal: 'press', close: 'close', toggle: 'toggle', select: 'select', pause: 'continue' },
};

/** Something that lies there, and comes back after it was taken. */
export interface GroundSpawn extends Spot {
  key: string;
  id: string;
}

const zoneOf = (level: number, x: number, z: number) => (level * 4096 + (x >> 3)) * 4096 + (z >> 3);
const linkKey = ({ x, z, level }: Spot, option: string) => `${x},${z},${level},${option}`;

/** What the scripts put before the key of an item for notes of it. */
const NOTE = 'cert_';

const GRAMS: Record<string, number> = { g: 1, oz: 28.3495, lb: 453.592, kg: 1000 };

/** What does not change in the world: the map, who lives where, and what leads where. */
export class Land {
  readonly spawns: readonly (Spot & { creature: Creature })[];
  readonly shops: readonly ShopType[];
  /** A shop that a script opens in its own words. */
  readonly shopAsOpened: (own: Parameters<typeof shopAsOpened>[1]) => ShopType | null;
  readonly recipes: readonly Recipe[];
  /** The names of weapons and armour. */
  readonly arms: ReadonlySet<string>;
  /** Hitpoints that food gives back. */
  readonly foods: Record<string, number>;
  readonly teleports: readonly Teleport[];
  /** The buttons for having a spell cast by itself. */
  readonly autocast: ReturnType<typeof readAutocast>;
  /** The chance to get ore at a swing, of 256, at the lowest and at the highest level, by rock. */
  readonly rocks: ReadonlyMap<string, [low: number, high: number]>;
  /** The spells that are cast on something. */
  readonly aimed: readonly Aimed[];
  /** The buttons of the spells that are cast on nothing, by their names in lower case. */
  readonly unaimed: ReadonlyMap<string, string>;
  readonly prayers: readonly Prayer[];
  /** The windows by their names in the scripts, with all their parts. */
  readonly windows: ReadonlyMap<string, { id: number; parts: Part[] }>;
  /** The game's numbers for its variables. */
  readonly variables: ReadonlyMap<string, number>;
  /** The game's own scripts. */
  readonly library: Library;
  readonly quests: readonly QuestFacts[];
  /** Variables that hold no number, and so are empty at first. */
  readonly vacant: ReadonlySet<string>;
  /** Where several may fight against one, by zones of 8 by 8 tiles as the scripts name them. */
  readonly multi: ReadonlySet<string>;
  /** By the names that the scripts have for them. */
  readonly creatures: ReadonlyMap<string, Creature>;
  readonly types: ReadonlyMap<string, SceneryType>;
  /** How creatures look for whom to go for. */
  readonly hunts: ReadonlyMap<string, Config>;
  /** What can be worn, by its name. */
  readonly wearables: Record<string, Wearable>;
  readonly #objs: ReadonlyMap<string, Config>;
  readonly #params: ReadonlyMap<string, Config>;
  readonly #structs: ReadonlyMap<string, Config>;
  readonly #enums: ReadonlyMap<string, Config>;
  readonly #stores: ReadonlyMap<string, Config>;
  readonly tables: Tables;
  readonly #ground = new Map<number, GroundSpawn[]>();
  readonly #stations = new Map<number, string>();
  readonly #open: Collision;
  readonly #zones = new Map<number, Thing[]>();
  readonly #links = new Map<string, Link[]>();
  readonly #crews = new Map<string, Link[]>();
  readonly #items = new Map<string, ItemType>();

  constructor(files: Files) {
    const content = openContent(files);
    const { data, scenery, doors, types, open, spawns, shops, npcs, ...made } = readWorld(content);
    this.library = new Library(content);
    this.quests = readQuests(content, this.library);
    const variables = [...content.configs('varp').values(), ...content.configs('varn').values()];
    this.vacant = new Set(
      variables
        .filter((c) => !/^(int|boolean|string)$/.test(get(c, 'type') ?? 'int'))
        .map((c) => c.name),
    );
    this.multi = new Set(content.mapFile('multiway.csv'));
    this.creatures = new Map([...npcs.values()].map((c) => [c.key, c]));
    this.types = types;
    this.hunts = content.configs('hunt');
    this.#objs = content.configs('obj');
    this.wearables = readWearables(content);
    this.#params = content.configs('param');
    this.#structs = content.configs('struct');
    this.#enums = content.configs('enum');
    this.#stores = content.configs('inv');
    this.tables = new Tables(content, this.library);
    const objIds = content.pack('obj');
    for (const [i, { id, ...at }] of made.ground.entries()) {
      const zone = zoneOf(at.level, at.x, at.z);
      const spawn = { ...at, id: `gs${i}`, key: objIds.get(id) ?? '' };
      this.#ground.set(zone, [...(this.#ground.get(zone) ?? []), spawn]);
    }
    this.#open = open;
    this.spawns = spawns;
    this.shops = shops;
    const stocks = content.configs('inv');
    this.shopAsOpened = (own) =>
      shops.find((p) => p.name === own.title.replace(/[.:]+$/, '')) ??
      shopAsOpened({ stocks, objs: this.#objs }, own);
    this.recipes = made.recipes;
    this.arms = data.arms;
    this.foods = readFoods(content);
    this.teleports = readTeleports(content);
    this.aimed = readAimed(content);
    this.autocast = readAutocast(content);
    this.unaimed = readUnaimed(content);
    this.prayers = readPrayers(content);
    const ores = [...content.configs('dbrow').values()].map((c) => {
      const data = c.lines.filter(([k]) => k === 'data').map(([, v]) => v.split(','));
      const [, low, high] = data.find(([name]) => name === 'rock_successchance') ?? [];
      const keys = data.filter(([name]) => name === 'rock').map(([, key]) => key!);
      return low && high ? keys.map((key) => [key, [Number(low), Number(high)]] as const) : [];
    });
    this.rocks = new Map(ores.flat().map(([key, [low = 0, high = 0]]) => [key, [low, high]]));
    this.variables = new Map([...content.pack('varp')].map(([id, name]) => [name, id]));
    const ids = new Map([...content.pack('interface')].map(([id, name]) => [name, id]));
    const models = new Map([...content.pack('model')].map(([id, name]) => [name, id]));
    this.windows = new Map(
      content.files('if').map(({ file, text }) => {
        const name = path.basename(file, '.if');
        const parts = parseConfigs(text, file)
          .filter((c) => ids.has(`${name}:${c.name}`))
          .map((c): Part => {
            const variable = /^pushvar,(\w+)/.exec(get(c, 'script1op1') ?? '')?.[1];
            const value = /^\w+,(-?\d+)/.exec(get(c, 'script1') ?? '')?.[1];
            return {
              key: `${name}:${c.name}`,
              id: ids.get(`${name}:${c.name}`)!,
              kind: BUTTONS[get(c, 'buttontype') ?? ''] ?? null,
              text: get(c, 'text') ?? '',
              action: get(c, 'option') ?? get(c, 'buttontext') ?? '',
              hidden: get(c, 'hide') === 'yes',
              hasMenus: get(c, 'interactable') === 'yes',
              picture: models.get(get(c, 'model') ?? '') ?? null,
              layer: get(c, 'layer') ? `${name}:${get(c, 'layer')}` : null,
              sets: variable && value ? { variable, value: Number(value) } : null,
            };
          });
        return [name, { id: ids.get(name) ?? -1, parts }] as const;
      }),
    );
    for (const { kind, npc, ids } of made.stationKinds) {
      if (!npc) for (const id of ids) this.#stations.set(id, kind);
    }
    for (const [key, it] of scenery.entries()) {
      const next = it.type.next ? (types.get(it.type.next) ?? null) : null;
      const zone = zoneOf(it.level, it.x, it.z);
      const thing = { ...it, key, door: doors.has(it), next };
      this.#zones.set(zone, [...(this.#zones.get(zone) ?? []), thing]);
    }
    for (const link of data.links) {
      const key = linkKey(link.use, link.use.option);
      const all = link.use.npc ? this.#crews : this.#links;
      all.set(key, [...(all.get(key) ?? []), link]);
    }
    for (const { name: key, lines } of this.#objs.values()) {
      const get = (key: string) => lines.find(([k]) => k === key)?.[1];
      const name = get('name');
      // Of several that have the same name, the plain one has it as its key.
      const isPlain = key === name?.toLowerCase().replaceAll(' ', '_');
      if (!name || (this.#items.has(name) && !isPlain)) continue;
      const options = [1, 2, 3, 4, 5].map((n) => get(`iop${n}`)).filter((o) => o !== undefined);
      this.#items.set(name, {
        key,
        options: options.includes('Drop') ? options : [...options, 'Drop'],
        stacks: get('stackable') === 'yes',
        value: Number(get('cost') ?? 1),
      });
    }
  }

  item(name: string): ItemType {
    if (isNoted(name))
      return { key: '', options: ['Drop'], stacks: true, value: this.item(unnoted(name)).value };
    return this.#items.get(name) ?? { key: '', options: ['Drop'], stacks: false, value: 1 };
  }

  /** The name that players see of an item in the scripts. Notes for it go by a name of their own. */
  nameOf = (key: string): string => {
    const config = this.#objs.get(key);
    if (!config && key.startsWith(NOTE)) return noted(this.nameOf(key.slice(NOTE.length)));
    return (config && get(config, 'name')) ?? key;
  };

  /** A setting of an item that its scripts look up. */
  itemParam = (key: string, name: string): string | undefined => {
    const config = this.#objs.get(key);
    return config && (param(config, name) ?? get(config, name));
  };

  /** What an item weighs, in grams. Some are lighter while they are worn. */
  weightOf(name: string, isWorn = false): number {
    const { key } = this.item(name);
    const text =
      (isWorn && this.itemParam(`${key}worn`, 'weight')) || this.itemParam(key, 'weight');
    const [, n = '0', unit = 'g'] = /^(-?[\d.]+)(g|oz|lb|kg)$/.exec(text ?? '') ?? [];
    return Math.trunc(Number(n) * GRAMS[unit]!);
  }

  /** A setting of one of the groups of settings that scripts keep. */
  struct(key: string, name: string): string | undefined {
    const config = this.#structs.get(key);
    return config && param(config, name);
  }

  /** How many slots something has that holds things. */
  slotsOf = (store: string): number => {
    const config = this.#stores.get(store);
    return Number((config && get(config, 'size')) ?? 28);
  };

  /** Whether something holds any number of a kind in one slot, also of what does not stack. */
  stacksAll = (store: string): boolean => {
    const config = this.#stores.get(store);
    return config !== undefined && get(config, 'stackall') === 'yes';
  };

  /** What a table of the scripts has for a key. */
  lookUp(table: string, key: string): string | undefined {
    const lines = this.#enums.get(table)?.lines ?? [];
    // Some name their numbers.
    const named = (text: string) =>
      text.startsWith('^') ? String(this.library.constant(text.slice(1)) ?? text) : text;
    const isIt = (v: string) => v.startsWith(`${key},`) || named(v.split(',')[0]!) === key;
    // Of two with the same key, the last one counts.
    const found = lines.findLast(([k, v]) => k === 'val' && isIt(v));
    return found?.[1].slice(found[1].indexOf(',') + 1) ?? lines.find(([k]) => k === 'default')?.[1];
  }

  /** How many values a table of the scripts has. */
  sizeOf = (table: string): number =>
    (this.#enums.get(table)?.lines ?? []).filter(([k]) => k === 'val').length;

  /** What a setting is where nothing else is said. */
  usual(name: string): string | undefined {
    const config = this.#params.get(name);
    return config && get(config, 'default');
  }

  /** Whether a setting is either true or false, which its configuration writes as yes and no. */
  isYesOrNo(name: string): boolean {
    const config = this.#params.get(name);
    return !!config && get(config, 'type') === 'boolean';
  }

  /** What lies there by itself. */
  ground({ x, z, level }: Spot, radius: number): GroundSpawn[] {
    const found: GroundSpawn[] = [];
    for (let zx = (x - radius) >> 3; zx <= (x + radius) >> 3; zx++) {
      for (let zz = (z - radius) >> 3; zz <= (z + radius) >> 3; zz++) {
        found.push(...(this.#ground.get(zoneOf(level, zx * 8, zz * 8)) ?? []));
      }
    }
    return found;
  }

  /** The number that an entry of a menu has in the scripts. */
  entry(config: Config, option: string, kind: 'op' | 'iop'): number | null {
    return [1, 2, 3, 4, 5].find((n) => get(config, `${kind}${n}`) === option) ?? null;
  }

  /** What the menu of an item offers, as its own configuration has it. */
  heldOptions(key: string): string[] {
    const config = this.#objs.get(key);
    return [1, 2, 3, 4, 5].flatMap((n) => (config && get(config, `iop${n}`)) ?? []);
  }

  heldEntry(key: string, option: string): number | null {
    const config = this.#objs.get(key);
    return config ? this.entry(config, option, 'iop') : null;
  }

  /** What can be made at it, such as at a range. */
  station(thing: Thing): string | undefined {
    return this.#stations.get(thing.type.id);
  }

  /** Scenery at most about this far away. */
  near({ x, z, level }: Spot, radius: number): Thing[] {
    const found: Thing[] = [];
    for (let zx = (x - radius) >> 3; zx <= (x + radius) >> 3; zx++) {
      for (let zz = (z - radius) >> 3; zz <= (z + radius) >> 3; zz++) {
        found.push(...(this.#zones.get(zoneOf(level, zx * 8, zz * 8)) ?? []));
      }
    }
    return found;
  }

  /** Where using something leads from this tile. A tree may know several ways. */
  links(use: Spot, option: string, from: Spot): Link[] {
    const all = this.#links.get(linkKey(use, option)) ?? [];
    return all.filter(
      (l) => l.from.x === from.x && l.from.z === from.z && l.from.level === from.level,
    );
  }

  /** Where a character takes those who ask, once for every place. */
  crew(home: Spot): Link[] {
    const all = this.#crews.get(linkKey(home, 'Talk-to')) ?? [];
    return [...new Map(all.map((l) => [spotKey(l.to), l])).values()];
  }

  /** What stops looking in the loaded area, with these doors open. */
  screens({ x, z, level }: Spot, isOpen: (door: Thing) => boolean): Collision {
    const screens = new Collision();
    for (let sx = x >> 6; sx <= (x + SIZE) >> 6; sx++) {
      for (let sz = z >> 6; sz <= (z + SIZE) >> 6; sz++) screens.open(level, sx * 64, sz * 64);
    }
    const middle = { x: x + SIZE / 2, z: z + SIZE / 2, level };
    for (const thing of this.near(middle, SIZE / 2)) {
      if (isScreen(thing.type) && !isOpen(thing)) screens.place(thing);
    }
    return screens;
  }

  /** What stops walking in the loaded area, with these doors open. */
  walls(
    { x, z, level }: Spot,
    isOpen: (door: Thing) => boolean,
    isGone: (thing: Thing) => boolean = () => false,
  ): Collision {
    const walls = new Collision();
    for (let sx = x >> 6; sx <= (x + SIZE) >> 6; sx++) {
      for (let sz = z >> 6; sz <= (z + SIZE) >> 6; sz++) {
        const id = squareOf(level, sx * 64, sz * 64);
        const square = this.#open.squares.get(id);
        if (square) walls.squares.set(id, square.slice());
      }
    }
    const middle = { x: x + SIZE / 2, z: z + SIZE / 2, level };
    const stays = (thing: Thing) => !isGone(thing) && !(thing.door && isOpen(thing));
    const all = this.near(middle, SIZE / 2);
    for (const thing of all) if (thing.door && stays(thing)) walls.place(thing);
    for (const thing of all) {
      if (!thing.door && isGone(thing)) walls.lift(thing, this.near(thing, 8).filter(stays));
    }
    return walls;
  }
}
