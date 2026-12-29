import { spotKey } from '@harness/protocol';
import type { Collision } from './collision.ts';
import { get, param, type Content } from './content.ts';
import type { Creature } from './creatures.ts';
import type { Link } from './links.ts';
import type { Scenery } from './scenery.ts';
import { questNames } from './quests.ts';
import { parseCoord, type Coord } from './script.ts';

/**
 * Ways that the game's scripts put behind a conversation, reviewed by hand against the pinned
 * content. Quests go by their keys in the game's list.
 */
interface Crew {
  /** The names of the characters or trees in the content. */
  keys: string[];
  /** Which of them, if the same one does something else elsewhere. */
  where?: (at: Coord) => boolean;
  answers: string[];
  /** A place, or the name that the content has for it. */
  to: Coord | string;
  coins: number;
  cost: number;
  quest?: string;
  unarmed?: true;
  /** The button in the window that opens, by its name in the content. */
  press?: string;
}

const YES = 'Yes please.';
const officer = ['Can I journey on this ship?', 'Search away, I have nothing to hide.', 'Ok.'];
const SAIL = 60;

const ships: Crew[] = [
  {
    // Port Sarim to Karamja.
    keys: ['captain_tobias', 'seaman_lorris', 'seaman_thresnor'],
    answers: [YES],
    to: { level: 1, x: 2956, z: 3143 },
    coins: 30,
    cost: SAIL,
  },
  {
    // Karamja to Port Sarim.
    keys: ['customs_officer'],
    where: (at) => at.x >= 2815,
    answers: officer,
    to: { level: 1, x: 3032, z: 3217 },
    coins: 30,
    cost: SAIL,
  },
  {
    // Brimhaven to Ardougne.
    keys: ['customs_officer'],
    where: (at) => at.x < 2815,
    answers: officer,
    to: { level: 1, x: 2683, z: 3268 },
    coins: 30,
    cost: SAIL,
  },
  {
    // Ardougne to Brimhaven.
    keys: ['captain_barnaby'],
    answers: [YES],
    to: { level: 1, x: 2775, z: 3234 },
    coins: 30,
    cost: SAIL,
  },
  {
    // Port Sarim to Entrana, where nobody may be armed.
    keys: ['shipmonk'],
    answers: ["Yes, okay, I'm ready to go."],
    to: parseCoord('1_44_52_18_3'),
    coins: 0,
    cost: SAIL,
    unarmed: true,
  },
  {
    // Entrana to Port Sarim.
    keys: ['shipmonk2'],
    answers: ["Yes, I'm ready to go."],
    to: parseCoord('1_47_50_40_31'),
    coins: 0,
    cost: SAIL,
  },
  {
    // Rellekka to Miscellania.
    keys: ['viking_sailor'],
    answers: ["Let's go!"],
    to: '^to_miscellania_tele_coord',
    coins: 0,
    cost: SAIL,
    quest: 'viking',
  },
  {
    // Miscellania to Rellekka.
    keys: ['misc_sailor'],
    answers: ["Let's go!"],
    to: '^from_miscellania_tele_coord',
    coins: 0,
    cost: SAIL,
    quest: 'viking',
  },
  // From the ship near Shilo Village. The price of the ticket changes.
  ...(['Port Sarim please.', 'Khazard Port please.'] as const).map((answer): Crew => ({
    keys: ['captain_shanks'],
    answers: ["Yes, I'll buy a ticket for the ship.", answer],
    to: parseCoord(answer.startsWith('Port') ? '0_47_50_39_35' : '0_41_49_56_14'),
    coins: 45,
    cost: SAIL,
    quest: 'zombiequeen',
  })),
];

/** The carts between Brimhaven and Shilo Village take a share of all coins, at least ten. */
const carts: Crew[] = [
  {
    keys: ['brimhavencartdriver'],
    answers: ["Yes please, I'd like to go to Shilo Village."],
    to: parseCoord('0_44_46_18_7'),
    coins: 10,
    cost: SAIL,
    quest: 'zombiequeen',
  },
  {
    keys: ['shilocartdriver'],
    answers: ["Yes please, I'd like to go to Brimhaven."],
    to: parseCoord('0_43_50_24_14'),
    coins: 10,
    cost: SAIL,
    quest: 'zombiequeen',
  },
];

/** Elkoy leads friends of the gnomes through their maze, Mosol Rei into Shilo Village. */
const guides: Crew[] = [
  ...(['elkoy', 'elkoy_village'] as const).map((key) => ({
    keys: [key],
    answers: [YES],
    to: key === 'elkoy' ? '^elkoy_maze_coord' : '^elkoy_entrance_coord',
    coins: 0,
    cost: 30,
    quest: 'tree',
  })),
  {
    keys: ['mosol_rei'],
    answers: ["Yes, I'll give it a go!"],
    to: parseCoord('0_44_46_50_8'),
    coins: 0,
    cost: 10,
    quest: 'zombiequeen',
  },
];

const talk = 'Where can I go?';
const grown: [key: string, quest: string, ways: Record<string, string>][] = [
  [
    'ent',
    'grandtree',
    {
      'Tree Gnome Village.': '^village_tree',
      'Forest north of Varrock.': '^varrock_tree',
      'Battlefield of Khazard.': '^khazard_tree',
    },
  ],
  [
    'stronghold_ent',
    'tree',
    {
      'Battlefield of Khazard.': '^khazard_tree',
      'Forest north of Varrock.': '^varrock_tree',
      'Gnome stronghold.': '^stronghold_tree',
    },
  ],
];
const trees: Crew[] = [
  ...grown.flatMap(([key, quest, ways]) =>
    Object.entries(ways).map(([answer, to]): Crew => ({
      ...{ keys: [key], answers: [talk, answer], to, quest },
      ...{ coins: 0, cost: 30 },
    })),
  ),
  // The young ones only know the way home.
  {
    ...{ keys: ['loc_1317'], answers: [YES], to: '^village_tree', quest: 'tree' },
    ...{ coins: 0, cost: 30 },
  },
];

/** The gliders all fly to and from the Grand Tree. The one near Varrock is broken. */
const HUB = '^ta_quir_priw';
const fields: Record<string, string> = {
  '^gandius': 'com_21',
  [HUB]: 'com_22',
  '^sindarpos': 'com_23',
  '^lemanto_andra': 'com_24',
  '^kar_hewo': 'com_25',
};

/** How far from where a character appears to look for a free tile. */
const NEAR = 2;
const around = ({ level, x, z }: Coord, walls: Collision): Coord[] => {
  const all: Coord[] = [];
  for (let dx = -NEAR; dx <= NEAR; dx++) {
    for (let dz = -NEAR; dz <= NEAR; dz++) {
      const at = { level, x: x + dx, z: z + dz };
      if (walls.canStand(level, at.x, at.z)) all.push(at);
    }
  }
  return all.sort(
    (a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z) || a.x - b.x,
  );
};

/** Everyone who takes the character somewhere: crews, cart drivers, trees and pilots. */
export function* crewLinks(
  content: Content,
  spawns: (Coord & { creature: Creature })[],
  scenery: Scenery[],
  walls: Collision,
): Generator<Link> {
  const constants = new Map(
    content
      .files('constant')
      .flatMap(({ text }) => [...text.matchAll(/^(\^\w+)\s*=\s*([\d_]+)\s*$/gm)])
      .map(([, name, value]) => [name!, value!]),
  );
  const place = (to: Coord | string): Coord | undefined => {
    if (typeof to !== 'string') return to;
    const value = constants.get(to);
    return value === undefined ? undefined : around(parseCoord(value), walls)[0];
  };
  const quests = questNames(content);
  // The part of the script of all teleports that looks into the bag.
  const checks = content
    .files('rs2')
    .map(({ text }) => /\[proc,post_tele_checks\]([^]*?)(?=\n\[|$)/.exec(text)?.[1])
    .find((body) => body !== undefined);
  const breaks = [...(checks ?? '').matchAll(/inv_del\(inv, (\w+)/g)].map(([, item]) => item!);
  const components = new Map([...content.pack('interface')].map(([id, name]) => [name, id]));
  const flights = Object.keys(fields).flatMap((from): Crew[] => {
    const home = place(from);
    if (!home || from === '^lemanto_andra') return [];
    return Object.entries(fields)
      .filter(([to]) => to !== from && (from === HUB || to === HUB))
      .map(([to, button]) => ({
        keys: ['gnomepilot'],
        where: (at) => Math.max(Math.abs(at.x - home.x), Math.abs(at.z - home.z)) <= 8,
        answers: ['Can you take me on the glider?'],
        ...{ to, coins: 0, cost: 30, quest: 'grandtree', press: `glidermap:${button}` },
      }));
  });
  const crews = [...ships, ...carts, ...guides, ...flights];

  function* links(crew: Crew, use: Link['use'], from: Coord[]): Generator<Link> {
    const to = place(crew.to);
    const quest = crew.quest && quests.get(crew.quest);
    const press = crew.press ? components.get(crew.press) : undefined;
    // Better no way than one that nobody checks for what it takes.
    if (!to || (crew.quest && !quest) || (crew.press && press === undefined)) return;
    const { answers, cost, coins } = crew;
    for (const at of from) {
      yield {
        from: at,
        ...{ to, use, answers, cost, levels: {}, items: coins > 0 ? { coins } : {} },
        ...(quest && { quests: [quest] }),
        ...(crew.unarmed && { unarmed: true }),
        ...(press !== undefined && { press }),
      };
    }
  }
  for (const { creature, ...at } of spawns) {
    for (const crew of crews) {
      if (!crew.keys.includes(creature.key) || !(crew.where?.(at) ?? true)) continue;
      const use = { ...at, name: creature.name, option: 'Talk-to', npc: true };
      yield* links(crew, use, around(at, walls));
    }
  }
  for (const it of scenery) {
    for (const crew of trees) {
      if (!crew.keys.includes(it.type.key)) continue;
      const { level, x, z, type } = it;
      const use = { level, x, z, name: type.name ?? '', option: 'Talk-to', npc: false };
      const beside = [...walls.around(it)].map((at) => ({ level, ...at }));
      for (const link of links(crew, use, beside)) yield { ...link, breaks };
    }
  }
}

/**
 * Shortcuts whose scripts depend on more than where the character stands: from where, how far
 * east and north they lead, and the agility level. Reviewed by hand.
 */
const shortcuts: Record<string, [from: string, east: number, north: number, level: number][]> = {
  // The log to the coal trucks, from both sides.
  mine_log_balance1: [
    ['0_40_54_38_21', 5, 0, 20],
    ['0_40_54_43_21', -5, 0, 20],
  ],
  // The log over the river in the east of Karamja. Who falls in comes ashore on the other side.
  zq_logbalance: [
    ['0_45_47_26_41', 4, 0, 1],
    ['0_45_47_30_41', -4, 0, 1],
  ],
  // In the dungeon of Brimhaven.
  karam_dungeon_bamboo_logbalance1: [['0_41_148_58_34', 5, 0, 30]],
  karam_dungeon_bamboo_logbalance3: [['0_41_148_63_34', -5, 0, 1]],
  karam_dungeon_pipe: [
    ['0_42_148_10_20', 0, 8, 1],
    ['0_42_148_10_28', 0, -8, 34],
  ],
  karam_dungeon_pipe2: [
    ['0_41_149_31_30', 0, 7, 22],
    ['0_41_149_31_37', 0, -7, 1],
  ],
  // In the dungeon of Yanille.
  balancing_ledge3: [
    ['0_40_148_20_40', 0, 8, 40],
    ['0_40_148_20_48', 0, -8, 40],
  ],
  // The ropes to and from Moss Giant Island, and to the ogres' island.
  tree_ropeswing1: [['0_42_50_21_9', -5, 0, 10]],
  tree_ropeswing2: [['0_42_50_17_5', 4, 0, 1]],
  tree_ropeswing3: [['0_39_48_15_19', 0, 5, 10]],
  // The bars in the dungeons of Edgeville and Yanille. The level is only asked for on one side.
  loc_2320: [
    ['0_48_155_48_44', 0, 5, 15],
    ['0_48_155_49_49', 0, -5, 1],
  ],
  monkeybars_end2: [
    ['0_40_148_38_17', 0, 5, 1],
    ['0_40_148_39_22', 0, -5, 57],
  ],
  // The mine cart on the way up to the back of the haunted mine.
  hauntedmine_obstacle_cart: [
    ['0_53_50_54_36', -2, 0, 1],
    ['0_53_50_52_36', 2, 0, 1],
  ],
  // The lift out of the flooded part of that mine, which is called from out of the water.
  lift_flooded: [['0_42_69_37_36', 82, 41, 1]],
};
/** Ropes, bars and the lift are used from this near. */
const AT_HAND = 5;

export function* agilityShortcuts(all: Scenery[], walls: Collision): Generator<Link> {
  for (const [key, ways] of Object.entries(shortcuts)) {
    for (const [start, east, north, agility] of ways) {
      const from = parseCoord(start);
      const off = (it: Scenery) => Math.max(Math.abs(it.x - from.x), Math.abs(it.z - from.z));
      const [it] = all
        .filter((s) => s.type.key === key && s.level === from.level && off(s) <= AT_HAND)
        .sort((a, b) => off(a) - off(b));
      const to = { ...from, x: from.x + east, z: from.z + north };
      if (!it || !walls.canStand(to.level, to.x, to.z)) continue;
      const { level, x, z, type } = it;
      yield {
        ...{ from, to, answers: [], cost: 12, items: {} },
        use: { level, x, z, name: type.name ?? '', option: type.options[0] ?? '', npc: false },
        levels: agility > 1 ? { agility } : {},
      };
    }
  }
}

/**
 * The gate of the gnomes' stronghold, which has everyone walk to its middle. The first time, Femi
 * asks for help with some boxes, and then the gate has to be opened again.
 */
export function* gnomeGate(all: Scenery[]): Generator<Link> {
  for (const { type, level, x, z } of all) {
    if (type.key !== 'gnome_areagate') continue;
    const use = { level, x, z, name: type.name ?? '', option: type.options[0] ?? '', npc: false };
    const [south, north] = [-1, 2].map((dz) => ({ level, x: x + 2, z: z + dz }));
    const both = { use, answers: ['OK then.'], cost: 8, levels: {}, items: {} };
    yield { ...both, from: south!, to: north! };
    yield { ...both, from: north!, to: south! };
  }
}

/** The barrier below the temple on the Salve: out of it to Morytania, once Drezel allows it. */
export function* holyBarrier(content: Content, all: Scenery[], walls: Collision): Generator<Link> {
  const quest = questNames(content).get('priestperil');
  for (const it of all) {
    if (it.type.key !== 'pip_underground_wall_side_withportal' || !quest) continue;
    const { level, x, z, type } = it;
    const use = { level, x, z, name: type.name ?? '', option: type.options[0] ?? '', npc: false };
    for (const at of walls.around(it)) {
      yield {
        ...{ from: { level, ...at }, to: parseCoord('0_53_54_31_29'), use, cost: 6 },
        ...{ answers: [], levels: {}, items: {}, quests: [quest] },
      };
    }
  }
}

/**
 * To the Hollows in Mort Myre: the boat from Mort'ton, and the bridge that the quest has repaired
 * by the time that its far end is reached.
 */
export function* hollows(content: Content, all: Scenery[], walls: Collision): Generator<Link> {
  const quest = questNames(content).get('routequest');
  if (!quest) return;
  const free = { answers: [], levels: {}, items: {}, quests: [quest] };
  for (const { level, x, z, type, ...it } of all) {
    const use = { level, x, z, name: type.name ?? '', option: type.options[0] ?? '', npc: false };
    if (type.key === 'route_rowboat') {
      const isBack = z > 3328;
      const to = parseCoord(isBack ? '0_55_51_2_20' : '0_54_52_42_52');
      const fare = { answers: ["Yes, I'll pay ten gold."], items: { Coins: 10 } };
      const boat = { ...free, ...(!isBack && fare), stages: { [quest]: isBack ? 25 : 20 } };
      for (const at of walls.around({ level, x, z, type, ...it }))
        yield { from: { level, ...at }, to, use, cost: 20, ...boat };
      continue;
    }
    const over = { ...free, stages: { [quest]: 52 } };
    if (type.key === 'swamp_bridge1') {
      for (const dz of [-1, 1]) {
        const from = { level, x, z: z + dz };
        const isBoard = all.some((o) => o.type.key === type.key && spotKey(o) === spotKey(from));
        if (isBoard) yield { from, to: { level, x, z }, use, cost: 3, ...over };
      }
    } else if (type.key === 'harmless_dead_palm_mid') {
      // The trees at both ends.
      const isFar = it.angle === 1;
      const end = { level, x, z: isFar ? z - 1 : z + 1 };
      const foot = { level, x: isFar ? x + 1 : x, z: isFar ? z + 1 : z - 1 };
      for (const at of walls.around({ level, x, z, type, ...it }))
        yield { from: { level, ...at }, to: end, use, cost: 3, ...over };
      yield {
        from: end,
        to: foot,
        use: { ...use, option: type.options[1] ?? '' },
        cost: 3,
        ...over,
      };
    }
  }
}

/**
 * Out of the lighthouse of Horror from the Deep while it is without light. Whoever reads the
 * scripts takes the quest as done, when both lead somewhere else.
 */
export function* darkLighthouse(all: Scenery[]): Generator<Link> {
  const ways = [
    { key: 'horror_ladder_base', at: '1_39_72_23_10', from: '1_39_72_22_10', to: '0_38_71_14_60' },
    {
      ...{ key: 'horror_lighthouse_doorway', at: '0_38_71_13_52' },
      ...{ from: '0_38_71_13_52', to: '0_39_56_13_51' },
    },
  ];
  for (const { key, at, from, to } of ways) {
    const { level, x, z } = parseCoord(at);
    const it = all.find((s) => s.type.key === key && s.level === level && s.x === x && s.z === z);
    if (!it) continue;
    const { name, options } = it.type;
    const use = { level, x, z, name: name ?? '', option: options[0] ?? '', npc: false };
    const rest = { use, answers: [], cost: 6, levels: {}, items: {} };
    yield { from: parseCoord(from), to: parseCoord(to), ...rest };
  }
}

const HOT =
  'It leads into the desert. Without a full waterskin the heat takes hitpoints every one or two minutes, more so in armour. Shantay sells waterskins, which are filled at a fountain or sink.';

/** The gate to the desert: out of it for anyone, into it with a pass, which is used up. */
export function* shantayPass(all: Scenery[], walls: Collision): Generator<Link> {
  for (const it of all) {
    if (it.type.key !== 'shantay_pass_henge_doorway') continue;
    const { level, x, z, type } = it;
    const use = { level, x, z, name: type.name ?? '', option: type.options[0] ?? '', npc: false };
    for (const at of walls.around(it)) {
      const from = { level, ...at };
      const isInside = at.z <= z;
      const to = isInside ? { level, x: at.x, z: at.z + 3 } : { level, x: 3304, z: 3115 };
      if (!walls.canStand(level, to.x, to.z)) continue;
      yield {
        ...{ from, to, use, cost: 12, levels: {} },
        answers: isInside ? [] : ["Yeah, that poster doesn't scare me!"],
        items: isInside ? {} : { shantay_pass: 1 },
        ...(!isInside && { note: HOT }),
      };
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

const AUBURY = '^essence_mine_to_aubury';

/**
 * Into the mine of the rune essence, which Aubury sends everyone to who has done Rune Mysteries,
 * and out through its portals. These lead back to whoever sent the character there; he is the only
 * one whom this knows, as he is next to a bank. Nobody knows beforehand where in the mine one ends
 * up, so the way is planned again from there.
 */
export function* essenceMine(
  content: Content,
  spawns: (Coord & { creature: Creature })[],
  all: Scenery[],
  walls: Collision,
): Generator<Link> {
  const quest = questNames(content).get('runemysteries');
  const texts = content.files('constant').map(({ text }) => text);
  const home = texts
    .map((t) => new RegExp(`\\${AUBURY}\\s*=\\s*([\\d_]+)`).exec(t)?.[1])
    .find(Boolean);
  const middle = [...content.configs('enum').values()]
    .find((e) => e.name === 'essence_mine_teleports')
    ?.lines.find(([k]) => k === 'val')?.[1]
    .split(',')[1];
  if (!quest || !home || !middle) return;
  const rest = { answers: [], levels: {}, items: {} };
  const [to] = around(parseCoord(middle), walls);
  const [back] = around(parseCoord(home), walls);
  for (const { creature, ...at } of spawns) {
    if (creature.key !== 'aubury' || !to) continue;
    const use = { ...at, name: creature.name, option: 'Teleport', npc: true };
    for (const from of around(at, walls)) {
      yield { from, to, use, cost: 12, ...rest, quests: [quest], astray: true };
    }
  }
  for (const it of all) {
    if (it.type.key !== 'blankrunestone_exit_portal' || !back) continue;
    const { level, x, z, type } = it;
    const use = { level, x, z, name: type.name ?? '', option: type.options[0] ?? '', npc: false };
    for (const at of walls.around(it))
      yield { from: { level, ...at }, to: back, use, cost: 8, ...rest };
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

/**
 * Flat rocks in the Underground Pass, which spring up under everyone who walks over them. With a
 * plank across them they do nothing, so that is always better than to walk.
 */
export function* plankBridges(all: Scenery[], walls: Collision): Generator<Link> {
  const plank = 'woodplank';
  for (const { type, level, x, z } of all) {
    if (type.key !== 'upass_double_springtrap_trigger') continue;
    const use = { level, x, z, name: type.name ?? '', option: type.options[0] ?? '', npc: false };
    for (const [dx, dz] of BEYOND) {
      const from = { level, x: x - dx, z: z - dz };
      const to = { level, x: x + dx, z: z + dz };
      if (![from, to].every((s) => walls.canStand(level, s.x, s.z))) continue;
      yield { from, to, use, with: plank, answers: [], cost: 1, levels: {}, items: { [plank]: 1 } };
    }
  }
}

const useOf = ({ level, x, z, type }: Scenery): Link['use'] => ({
  ...{ level, x, z, name: type.name ?? '', option: type.options[0] ?? '', npc: false },
});

/** Longer than the way round on foot, so that nobody lets the river carry him as a shortcut. */
const RAPIDS = 100;

/**
 * Over the river at Baxtorian Falls, from the small island where the raft ends: with a rope to the
 * rock before the falls and from its tree down to the ledge, whence a barrel leads out, or swimming,
 * which the current ends at the shore below. The rope is kept.
 */
export function* baxtorianFalls(all: Scenery[], walls: Collision): Generator<Link> {
  const rope = { with: 'rope', answers: [], levels: {}, items: { rope: 1 } };
  const find = (key: string) => all.find((it) => it.type.key === key);
  const rock = find('crossing_rock_waterfall_quest');
  const tree = find('overhanging_tree1_waterfall_quest');
  if (!rock || !tree) return;
  const { level } = rock;
  // The script asks for one of these, from which it is not too far.
  const [low, high] = [parseCoord('0_39_54_14_20'), parseCoord('0_39_54_18_25')];
  const shore = parseCoord('0_39_53_31_21');
  const beside = { level, x: rock.x + 1, z: rock.z };
  for (let { x } = low; x <= high.x; x++) {
    for (let { z } = low; z <= high.z; z++) {
      const from = { level, x, z };
      if (!walls.canStand(level, x, z)) continue;
      yield { from, to: beside, use: useOf(rock), cost: RAPIDS, ...rope };
      const swim = { answers: [], levels: {}, items: {} };
      yield { from, to: shore, use: useOf(rock), cost: RAPIDS, ...swim };
    }
  }
  const ledge = parseCoord('0_39_54_15_7');
  for (const at of walls.around(tree)) {
    yield { from: { level, ...at }, to: ledge, use: useOf(tree), cost: 6, ...rope };
  }
}

/**
 * The wall between the volcanoes of Karamja and Crandor. From Crandor it opens for anyone, and the
 * other way for whoever has gone through it before, which only the quest tells for sure.
 */
export function* crandorWall(content: Content, all: Scenery[]): Generator<Link> {
  const quest = questNames(content).get('dragon');
  const wall = all.find((it) => it.type.key === 'dragonsecretdoor');
  if (!quest || !wall) return;
  const { level, x, z, type } = wall;
  const use = { level, x, z, name: type.name ?? '', option: type.options[0] ?? '', npc: false };
  const [crandor, karamja] = [
    { level, x, z },
    { level, x, z: z - 1 },
  ];
  const rest = { use, answers: [], cost: 6, levels: {}, items: {} };
  yield { from: crandor, to: karamja, ...rest };
  yield { from: karamja, to: crandor, ...rest, quests: [quest] };
}

/**
 * Webs across a way, which whatever slashes cuts at the second try on average: the weapon in the
 * hand by itself, and one from the bag, or a knife, if it is used on them.
 */
export function* webs(content: Content, all: Scenery[], walls: Collision): Generator<Link> {
  const name = (key: string) => get(content.configs('obj').get(key)!, 'name');
  const blades = [...content.configs('obj').values()].filter((c) => param(c, 'slashattack_anim'));
  const oneOf = [...new Set(['knife', ...blades.map((c) => c.name)].filter(name))];
  for (const it of all) {
    if (it.type.key !== 'bigweb_slashable') continue;
    const { level, x, z } = it;
    for (const at of walls.around(it)) {
      yield {
        ...{ from: { level, ...at }, to: { level, x, z }, use: useOf(it), cost: 12 },
        ...{ answers: [], levels: {}, items: {}, oneOf, applied: true, opens: true, risky: true },
      };
    }
  }
}

const JUNGLE = /^kharazi_jungle_(plant|tree)\d$/;
/** Each cut takes some swings. */
const HACK = 25;

/**
 * The thicket around the Kharazi Jungle. Whoever cuts a bush or a tree in it comes to the tile
 * behind that, which may be in the thicket too. Without the notes of the Legends Quest nobody
 * finds the way before that is complete.
 */
export function* jungle(content: Content, all: Scenery[], walls: Collision): Generator<Link> {
  const quest = questNames(content).get('legends');
  const axes = ['bronze', 'iron', 'steel', 'black', 'mithril', 'adamant', 'rune', 'dragon'];
  const items = content.configs('obj');
  const oneOf = axes.map((metal) => `${metal}_axe`).filter((key) => items.has(key));
  if (!quest || oneOf.length === 0) return;
  const plants = all.filter((it) => JUNGLE.test(it.type.key));
  const thick = new Set(plants.map(spotKey));
  const isOpen = (at: Coord) => walls.canStand(at.level, at.x, at.z);
  for (const it of plants) {
    const { level, x, z } = it;
    for (const [dx, dz] of BEYOND) {
      const [from, to] = [-1, 1].map((n) => ({ level, x: x + n * dx, z: z + n * dz })) as [
        Coord,
        Coord,
      ];
      if (![from, to].every((at) => isOpen(at) || thick.has(spotKey(at)))) continue;
      yield {
        ...{ from, to, use: useOf(it), cost: HACK, answers: [], levels: {} },
        ...{ items: { machette: 1 }, keeps: true, oneOf, quests: [quest] },
      };
    }
  }
}

/** The gate of the shipyard on Karamja, whose guard asks for the password of The Grand Tree. */
export function* shipyardGate(content: Content, all: Scenery[]): Generator<Link> {
  const [quest, next] = ['grandtree', 'mm'].map((key) => questNames(content).get(key));
  if (!quest || !next) return;
  for (const it of all) {
    if (!/^grandtree_fencegate_[lr]$/.test(it.type.key)) continue;
    const { level, x, z } = it;
    yield {
      ...{ from: { level, x: x - 1, z }, to: { level, x, z }, use: useOf(it), cost: 20 },
      answers: ['Glough sent me.', 'Ka.', 'Lu.', 'Min.'],
      ...{ levels: {}, items: {}, quests: [quest] },
      // Then he wants to see a seal.
      shut: { [next]: [1] },
    };
  }
}

/** Into Gu'Tanoth once its guards know the character: over the battlement, and over the chasm. */
export function* ogreCity(content: Content, all: Scenery[], walls: Collision): Generator<Link> {
  const quest = questNames(content).get('itwatchtower');
  if (!quest) return;
  const quests = [quest];
  for (const it of all) {
    const { level, x, z } = it;
    if (it.type.key === 'ganothbattlement') {
      const [west, east] = [-1, 1].map((dx) => ({ level, x: x + dx, z })) as [Coord, Coord];
      const rest = { use: useOf(it), answers: [], cost: 6, levels: {}, items: {}, quests };
      yield { from: west, to: east, ...rest };
      yield { from: east, to: west, ...rest };
    }
    if (it.type.key !== 'tanothjump1') continue;
    for (const at of walls.around(it)) {
      yield {
        ...{ from: { level, ...at }, to: parseCoord('0_39_47_34_21'), use: useOf(it), cost: 20 },
        ...{ answers: ["Okay, I'll pay it."], levels: { agility: 25 }, items: { coins: 20 } },
        quests,
      };
    }
  }
}
