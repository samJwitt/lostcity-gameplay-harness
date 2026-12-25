import type { Collision } from './collision.ts';
import { get, param, type Content } from './content.ts';
import type { Creature } from './creatures.ts';
import type { Link } from './links.ts';
import type { Scenery } from './scenery.ts';
import { parseCoord, type Coord } from './script.ts';

/**
 * Ways that the game's scripts put behind a conversation, reviewed by hand against the pinned
 * content. Left out for now: Entrana (no weapons or armour allowed), the desert behind the
 * Shantay Pass (needs a pass and water), and gliders, carts and spirit trees (need quests).
 */
interface Crew {
  /** The names of the characters in the content. */
  npcs: string[];
  /** Which of them, if the same one does something else elsewhere. */
  where?: (at: Coord) => boolean;
  answers: string[];
  to: Coord;
  coins: number;
  cost: number;
}

const YES = 'Yes please.';
const officer = ['Can I journey on this ship?', 'Search away, I have nothing to hide.', 'Ok.'];
const SAIL = 60;

const crews: Crew[] = [
  {
    // Port Sarim to Karamja.
    npcs: ['captain_tobias', 'seaman_lorris', 'seaman_thresnor'],
    answers: [YES],
    to: { level: 1, x: 2956, z: 3143 },
    coins: 30,
    cost: SAIL,
  },
  {
    // Karamja to Port Sarim.
    npcs: ['customs_officer'],
    where: (at) => at.x >= 2815,
    answers: officer,
    to: { level: 1, x: 3032, z: 3217 },
    coins: 30,
    cost: SAIL,
  },
  {
    // Brimhaven to Ardougne.
    npcs: ['customs_officer'],
    where: (at) => at.x < 2815,
    answers: officer,
    to: { level: 1, x: 2683, z: 3268 },
    coins: 30,
    cost: SAIL,
  },
  {
    // Ardougne to Brimhaven.
    npcs: ['captain_barnaby'],
    answers: [YES],
    to: { level: 1, x: 2775, z: 3234 },
    coins: 30,
    cost: SAIL,
  },
];

/** How far from where a character appears to look for a free tile. */
const NEAR = 2;

export function* crewLinks(
  spawns: (Coord & { creature: Creature })[],
  walls: Collision,
): Generator<Link> {
  for (const { creature, ...at } of spawns) {
    const crew = crews.find((c) => c.npcs.includes(creature.key) && (c.where?.(at) ?? true));
    if (!crew) continue;
    for (let x = at.x - NEAR; x <= at.x + NEAR; x++) {
      for (let z = at.z - NEAR; z <= at.z + NEAR; z++) {
        if (!walls.canStand(at.level, x, z)) continue;
        yield {
          from: { level: at.level, x, z },
          to: crew.to,
          use: { ...at, name: creature.name, option: 'Talk-to', npc: true },
          answers: crew.answers,
          cost: crew.cost,
          levels: {},
          items: { coins: crew.coins },
        };
      }
    }
  }
}

const MAZE_WALL = 'macro_maze_wall_door';
/** Beyond a wall, by the way it faces: west, north, east, south. */
const BEYOND = [
  [-1, 0],
  [0, 1],
  [1, 0],
  [0, -1],
] as const;

/** The walls of the maze that a random event takes the character to. Some open one way only. */
export function* mazeWalls(all: Scenery[], walls: Collision): Generator<Link> {
  for (const { type, level, x, z, angle } of all) {
    if (type.category !== MAZE_WALL || type.opensFrom === null) continue;
    const [dx, dz] = BEYOND[angle]!;
    const own = { level, x, z };
    const other = { level, x: x + dx, z: z + dz };
    // The last one leads into the shrine itself, which is no place to walk to.
    if (!walls.canStand(level, other.x, other.z)) continue;
    const use = { ...own, name: type.name ?? '', option: 'Open', npc: false };
    const rest = { use, answers: [], cost: 3, levels: {}, items: {} };
    if (type.opensFrom !== 2) yield { from: own, to: other, ...rest };
    if (type.opensFrom !== 1) yield { from: other, to: own, ...rest };
  }
}

/** The ways out of the temples where runes are made. */
export function* altarPortals(content: Content, all: Scenery[], walls: Collision): Generator<Link> {
  const rows = [...content.configs('dbrow').values()].filter(
    (r) => get(r, 'table') === 'runecraft_table',
  );
  const data = (row: (typeof rows)[number] | undefined, key: string) =>
    row?.lines.find(([k, v]) => k === 'data' && v.startsWith(`${key},`))?.[1].split(',')[1];
  const locs = content.configs('loc');
  for (const it of all) {
    if (it.type.category !== 'rc_exit_portal') continue;
    const kind = param(locs.get(it.type.key)!, 'rune_type');
    const exit = data(
      rows.find((r) => data(r, 'type') === kind),
      'exit_coord',
    );
    if (!exit) continue;
    const { level, x, z, type } = it;
    for (const at of walls.around(it)) {
      yield {
        from: { level, ...at },
        to: parseCoord(exit),
        use: { level, x, z, name: type.name ?? '', option: type.options[0] ?? 'Use', npc: false },
        ...{ answers: [], cost: 6, levels: {}, items: {} },
      };
    }
  }
}

/** The gate between Lumbridge and Al Kharid. */
export function* tollGate(): Generator<Link> {
  for (const z of [3227, 3228]) {
    for (const [from, to] of [
      [3267, 3268],
      [3268, 3267],
    ] as const) {
      yield {
        from: { level: 0, x: from, z },
        to: { level: 0, x: to, z },
        use: { level: 0, x: 3268, z, name: 'Gate', option: 'Open', npc: false },
        answers: ['Yes, ok.'],
        cost: 12,
        levels: {},
        items: { coins: 10 },
      };
    }
  }
}
