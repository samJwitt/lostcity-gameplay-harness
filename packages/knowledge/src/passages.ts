import type { Collision } from './collision.ts';
import type { Creature } from './creatures.ts';
import type { Link } from './links.ts';
import type { Coord } from './script.ts';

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
