import {
  isNoted,
  spotKey,
  unnoted,
  type QuestFacts,
  type Recipe,
  type Spot,
} from '@harness/protocol';
import {
  Collision,
  get,
  Library,
  param,
  openContent,
  readQuests,
  readFoods,
  readTeleports,
  readWorld,
  squareOf,
  type Config,
  type Creature,
  type Files,
  type Link,
  type Placed,
  type SceneryType,
  type ShopType,
  type Teleport,
} from '@harness/knowledge';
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

/** Something that lies there, and comes back after it was taken. */
export interface GroundSpawn extends Spot {
  key: string;
  id: string;
}

const zoneOf = (level: number, x: number, z: number) => (level * 4096 + (x >> 3)) * 4096 + (z >> 3);
const linkKey = ({ x, z, level }: Spot, option: string) => `${x},${z},${level},${option}`;

/** What does not change in the world: the map, who lives where, and what leads where. */
export class Land {
  readonly spawns: readonly (Spot & { creature: Creature })[];
  readonly shops: readonly ShopType[];
  readonly recipes: readonly Recipe[];
  /** The names of weapons and armour. */
  readonly arms: ReadonlySet<string>;
  /** Hitpoints that food gives back. */
  readonly foods: Record<string, number>;
  readonly teleports: readonly Teleport[];
  /** The game's own scripts. */
  readonly library: Library;
  readonly quests: readonly QuestFacts[];
  /** By the names that the scripts have for them. */
  readonly creatures: ReadonlyMap<string, Creature>;
  readonly types: ReadonlyMap<string, SceneryType>;
  readonly #objs: ReadonlyMap<string, Config>;
  readonly #params: ReadonlyMap<string, Config>;
  readonly #structs: ReadonlyMap<string, Config>;
  readonly #enums: ReadonlyMap<string, Config>;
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
    this.creatures = new Map([...npcs.values()].map((c) => [c.key, c]));
    this.types = types;
    this.#objs = content.configs('obj');
    this.#params = content.configs('param');
    this.#structs = content.configs('struct');
    this.#enums = content.configs('enum');
    const objIds = content.pack('obj');
    for (const [i, { id, ...at }] of made.ground.entries()) {
      const zone = zoneOf(at.level, at.x, at.z);
      const spawn = { ...at, id: `gs${i}`, key: objIds.get(id) ?? '' };
      this.#ground.set(zone, [...(this.#ground.get(zone) ?? []), spawn]);
    }
    this.#open = open;
    this.spawns = spawns;
    this.shops = shops;
    this.recipes = made.recipes;
    this.arms = data.arms;
    this.foods = readFoods(content);
    this.teleports = readTeleports(content);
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
      if (!name || this.#items.has(name)) continue;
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

  /** The name that players see of an item in the scripts. */
  nameOf = (key: string): string => {
    const config = this.#objs.get(key);
    return (config && get(config, 'name')) ?? key;
  };

  /** A setting of an item that its scripts look up. */
  itemParam = (key: string, name: string): string | undefined => {
    const config = this.#objs.get(key);
    return config && (param(config, name) ?? get(config, name));
  };

  /** A setting of one of the groups of settings that scripts keep. */
  struct(key: string, name: string): string | undefined {
    const config = this.#structs.get(key);
    return config && param(config, name);
  }

  /** What a table of the scripts has for a key. */
  lookUp(table: string, key: string): string | undefined {
    const lines = this.#enums.get(table)?.lines ?? [];
    const found = lines.find(([k, v]) => k === 'val' && v.startsWith(`${key},`));
    return found?.[1].slice(key.length + 1) ?? lines.find(([k]) => k === 'default')?.[1];
  }

  /** What a setting is where nothing else is said. */
  usual(name: string): string | undefined {
    const config = this.#params.get(name);
    return config && get(config, 'default');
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

  /** What stops walking in the loaded area, with these doors open. */
  walls({ x, z, level }: Spot, isOpen: (door: Thing) => boolean): Collision {
    const walls = new Collision();
    for (let sx = x >> 6; sx <= (x + SIZE) >> 6; sx++) {
      for (let sz = z >> 6; sz <= (z + SIZE) >> 6; sz++) {
        const id = squareOf(level, sx * 64, sz * 64);
        const square = this.#open.squares.get(id);
        if (square) walls.squares.set(id, square.slice());
      }
    }
    const middle = { x: x + SIZE / 2, z: z + SIZE / 2, level };
    for (const thing of this.near(middle, SIZE / 2)) {
      if (thing.door && !isOpen(thing)) walls.place(thing);
    }
    return walls;
  }
}
