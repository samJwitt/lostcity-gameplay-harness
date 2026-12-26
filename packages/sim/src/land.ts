import { isNoted, spotKey, unnoted, type Recipe, type Spot } from '@harness/protocol';
import {
  Collision,
  openContent,
  readFoods,
  readTeleports,
  readWorld,
  squareOf,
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
  options: string[];
  stacks: boolean;
  value: number;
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
  readonly #stations = new Map<number, string>();
  readonly #open: Collision;
  readonly #zones = new Map<number, Thing[]>();
  readonly #links = new Map<string, Link[]>();
  readonly #crews = new Map<string, Link[]>();
  readonly #items = new Map<string, ItemType>();

  constructor(files: Files) {
    const content = openContent(files);
    const { data, scenery, doors, types, open, spawns, shops, ...made } = readWorld(content);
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
    for (const { lines } of content.configs('obj').values()) {
      const get = (key: string) => lines.find(([k]) => k === key)?.[1];
      const name = get('name');
      if (!name || this.#items.has(name)) continue;
      const options = [1, 2, 3, 4, 5].map((n) => get(`iop${n}`)).filter((o) => o !== undefined);
      this.#items.set(name, {
        options: options.includes('Drop') ? options : [...options, 'Drop'],
        stacks: get('stackable') === 'yes',
        value: Number(get('cost') ?? 1),
      });
    }
  }

  item(name: string): ItemType {
    if (isNoted(name))
      return { options: ['Drop'], stacks: true, value: this.item(unnoted(name)).value };
    return this.#items.get(name) ?? { options: ['Drop'], stacks: false, value: 1 };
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
