import type { Entity, NpcSeen, Scenery, Snapshot, Spot } from '@harness/protocol';

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** A strange plant bears fruit after so many ticks, and attacks after as many again. */
export const PLANT_TICKS = 45;

/**
 * The game's numbers for what belongs to random events, for the pinned revision. Most of it
 * looks like something ordinary. `pnpm knowledge` compares the numbers with the pinned content,
 * where these names begin the names of the things.
 */
export const kinds = {
  /** Rocks that hiss. Mining on makes them explode. */
  gasRock: { pack: 'loc', key: /^macro_\w+rock\d?$/, ids: range(2119, 2140) },
  /** A chest that gives off poison. */
  gasChest: { pack: 'loc', key: /^chest_macro_gas$/, ids: [2141] },
  mazeShrine: { pack: 'loc', key: /^macro_maze_complete$/, ids: [3634] },
  /** Fishing spots that swallow the tool. */
  whirlpool: { pack: 'npc', key: /^macro_whirlpool_/, ids: range(403, 406) },
  /** Trees that have come alive, and break the axe. */
  ent: { pack: 'npc', key: /^macro_ent_/, ids: range(444, 452) },
  plant: { pack: 'npc', key: /^macro_triffidseed$/, ids: [407] },
  mime: { pack: 'npc', key: /^macro_mime$/, ids: [1056] },
  /** They fight at a level chosen to be too much, and give up after a few tiles. */
  guardian: {
    pack: 'npc',
    key: /^macro_(\w+guardian_|zombie|shade|watchman)\d$/,
    ids: [...range(391, 396), ...range(413, 436), ...range(438, 443)],
  },
} as const;
export type EventKind = keyof typeof kinds;

export const isKind = (kind: EventKind, thing: { kind: number }): boolean =>
  (kinds[kind].ids as readonly number[]).includes(thing.kind);

/** Working at one of these costs a tool, or hitpoints. */
export const isTrap = (thing: Scenery | NpcSeen): boolean =>
  'level' in thing
    ? isKind('whirlpool', thing) || isKind('ent', thing)
    : isKind('gasRock', thing) || isKind('gasChest', thing);

/** The parts that a strange box shows, by the numbers of the items: red, blue, yellow. */
export const cubeParts: Record<string, readonly [number, number, number]> = {
  Triangle: [3063, 3065, 3067],
  Square: [3069, 3071, 3073],
  Circle: [3075, 3077, 3079],
  Star: [3081, 3083, 3085],
  Halfmoon: [3087, 3089, 3091],
};
const colours = ['Red', 'Blue', 'Yellow'];

/** Which of the three answers to a strange box is right, counted from 0, or null if unclear. */
export function cubeAnswer(question: string, models: readonly number[]): number | null {
  const parts = models.flatMap((id) =>
    Object.entries(cubeParts).flatMap(([shape, ids]) => {
      const colour = colours[ids.indexOf(id)];
      return colour ? [{ shape, colour }] : [];
    }),
  );
  if (parts.length !== 3) return null;
  const asked = question.toLowerCase();
  const wanted = parts.findIndex(({ shape, colour }) =>
    /what colou?r/.test(asked)
      ? asked.includes(shape.toLowerCase())
      : asked.includes(colour.toLowerCase()),
  );
  return wanted < 0 ? null : wanted;
}

/** How the mime moves, in the order of the answers to choose from. */
export const mimicry = [860, 857, 861, 866, 1130, 1129, 1128, 1131] as const;
export const mimicryKeys = [
  ...['emote_cry', 'emote_think', 'emote_laugh', 'emote_dance'],
  ...['emote_climbing_rope', 'emote_mime_lean', 'emote_glass_wall', 'emote_glass_box'],
] as const;

const inSquare = (x: number, z: number) => (at: Spot | Snapshot['me']) =>
  at.x >> 6 === x && at.z >> 6 === z;
/** The theatre of the mime, and the maze. The Mysterious Old Man takes people there. */
export const inTheatre = inSquare(31, 74);
export const inMaze = inSquare(45, 71);
/** Where the last wall of the maze is opened. The shrine stands right behind it. */
export const MAZE_END: Spot = { x: 2910, z: 4576, level: 0 };

/** Friendly random events. They want a word, and get unpleasant when ignored. */
/** What a genie gives. */
const LAMP = 'Lamp';
const LAMP_XP = 10;

/** Says what the lamp in the bag is good for, because nothing else in the game does. */
export function describeLamp(s: Snapshot): string | null {
  const lamp = s.inventory.find((i) => i.name === LAMP && i.options.includes('Rub'));
  if (!lamp) return null;
  return `LAMP Rubbing the ${LAMP} in the bag gives ${LAMP_XP} xp for each level that a skill has, in one skill of your choice. It is used up by that. interact with target "${LAMP}" and option "Rub" asks for the skill. No bank takes it.`;
}

export const visitors = new Set(['Genie', 'Drunken Dwarf', 'Mysterious Old Man']);

/** Whether a random event is going on, which gives things and takes the character places. */
export const inEvent = (s: Snapshot): boolean =>
  inTheatre(s.me) ||
  inMaze(s.me) ||
  s.inventory.some(isStrangeBox) ||
  s.npcs.some((n) => (visitors.has(n.name) && n.target === 'me') || isKind('plant', n));

export const isStrangeBox = (i: { name: string }) => i.name === 'Strange box';
export const isFishingTool = (name: string) =>
  /(fishing net|fishing rod|harpoon|lobster pot)$/i.test(name);
export const isBroken = (name: string) => /^broken (pick)?axe$/i.test(name);

/** The nearest trap that the character stands at, or null. */
export function trapHere(s: Snapshot): Entity | null {
  const near = (t: Entity) => Math.max(Math.abs(t.x - s.me.x), Math.abs(t.z - s.me.z));
  const chest = s.scenery.find((l) => isKind('gasChest', l) && near(l) <= 1);
  if (chest) return chest;
  // The others do harm only to those who work at them.
  if (!s.me.animating) return null;
  const at = (t: Entity) => t.steps === 0 || near(t) <= 1;
  const rock = s.scenery.find((l) => isKind('gasRock', l) && at(l));
  return rock ?? s.npcs.find((n) => isTrap(n) && (n.id === s.me.target || at(n))) ?? null;
}

/** A random event that has come for this character, by its name, or null. */
export function eventNow(s: Snapshot): string | null {
  if (inTheatre(s.me)) return 'Mime';
  if (inMaze(s.me)) return 'Maze';
  if (s.inventory.some(isStrangeBox)) return 'Strange box';
  if (s.inventory.some((i) => /^(pick)?axe handle$/i.test(i.name))) return 'Lost tool head';
  const near = (t: Entity) => Math.max(Math.abs(t.x - s.me.x), Math.abs(t.z - s.me.z)) <= 2;
  const one = s.npcs.find(
    (n) =>
      (n.target === 'me' &&
        (visitors.has(n.name) || n.name === 'Swarm' || isKind('guardian', n))) ||
      (isKind('plant', n) && near(n)),
  );
  return one?.name ?? trapHere(s)?.name ?? null;
}
