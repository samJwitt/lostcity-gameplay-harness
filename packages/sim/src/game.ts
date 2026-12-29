import {
  chanceOf,
  isClueScroll,
  isNoted,
  noted,
  shopPrice,
  spotKey,
  defenceOf,
  STYLES,
  UNARMED,
  unnoted,
} from '@harness/protocol';
import type {
  Action,
  ActResult,
  Button,
  ClientStatus,
  Dialogue,
  Entity,
  Fighter,
  GameBridge,
  GroundItem,
  ItemSlot,
  NpcSeen,
  OpenWindow,
  Recipe,
  Resource,
  Scenery,
  Snapshot,
  Spot,
  Stat,
  Style,
  Tab,
  Tile,
  Way,
} from '@harness/protocol';
import { detour, distances, nearestTile, SIZE } from '@harness/bridge/paths';
import {
  cubeParts,
  gives,
  inMaze,
  kinds,
  mimicry,
  PLANT_TICKS,
  resources,
  serves,
  teleports,
  xpForLevel,
} from '@harness/core';
import {
  attackRange,
  usualStyle,
  chase,
  covers,
  gap,
  get,
  maxRange,
  nearestOf,
  param,
  obstacleKeys,
  sizeOf,
  STEPS,
  stepTo,
  touches,
  wander,
  type Creature,
  type Aimed,
  type Collision,
  type Link,
  type SceneryType,
  type ShopType,
} from '@harness/knowledge';
import type { Land, Thing } from './land.ts';
import { blow, chanceOfBeast, combatLevel, rate } from './blows.ts';
import { Scripted, WORN_SLOTS, zoneOf, type About, type Actor } from './scripted.ts';

const UNREACHED = 0x7fffffff;
const LUMBRIDGE: Spot = { x: 3221, z: 3218, level: 0 };
const BAG = 28;
const RUN = { variable: 173, component: 153 };
/** The buttons for striking back, and for not doing so. */
const PASSIVE = { variable: 172, components: [150, 151] };
/** The buttons for the ways of fighting: the first of them, for as many as the weapon has. */
const STYLE = { variable: 43, first: 2423 };
/** The window for choosing the spell that is cast by itself. */
const CHOICE_WINDOW = 1829;
const NO_AUTOCAST = { spell: null, isOn: false, isChoosing: false };
/** The prayers for a skill, from the weakest up, and what each makes of a level, in percent. */
const RAISED_BY: Record<string, string[]> = {
  attack: ['prayer2', 'prayer5', 'prayer11'],
  defence: ['prayer0', 'prayer3', 'prayer9'],
  strength: ['prayer1', 'prayer4', 'prayer10'],
};
const RAISES = [105, 110, 115];
/** So often a point of a skill comes back, and twice as often with the prayers for that. */
const MEND_TICKS = 100;
/** Of what is learned from a blow, a way of fighting that trains three skills gives each a third. */
const SHARED = ['attack', 'strength', 'defence'];
/** Rocks without ore. */
const EMPTY_ROCK = 450;
const SAIL_TICKS = 12;
/** So many of the arrows can be picked up again. */
const ARROWS_KEPT = 0.8;
/** So often a creature gets a hitpoint back, unless its settings say otherwise. */
const HEAL_TICKS = 100;
/** Things on the ground are gone after two minutes. */
const LOOT_TICKS = 200;

/** What new characters have when they leave Tutorial Island, or near enough. */
export const STARTER = [
  ...['Bronze axe', 'Tinderbox', 'Small fishing net', 'Shrimps', 'Bucket', 'Pot', 'Bread'],
  ...['Bronze pickaxe', 'Bronze dagger', 'Bronze sword', 'Wooden shield', 'Shortbow'],
];

export interface GameOptions {
  start: Spot;
  items?: string[];
  coins?: number;
  /** The names of the quests that are done. */
  quests?: string[];
  /** The character is a man by default. */
  isWoman?: boolean;
  /** Skills that are above what new characters have. */
  levels?: Record<string, number>;
  /** What is in the bank, besides 25 coins. */
  bank?: Record<string, number>;
  /** Creatures attack. True by default. */
  danger?: boolean;
  /** Random events. They come far more often than in the real game. */
  mishaps?: boolean;
  /** The share of doors that stand open at first. */
  openDoors?: number;
  /** How many times faster than normal experience comes. */
  xpRate?: number;
  /** How long a tick takes. By default as short as possible. */
  tickMs?: number | (() => number);
  /** Numbers from 0 to 1. Give the same ones to get the same game. */
  random?: () => number;
}

/** Whoever is not spoken to calls every ten ticks, and after this long does harm. */
const VISIT_TICKS = 40;

export const mishaps = [
  ...(['Genie', 'Swarm', 'Guardian', 'Strange plant', 'Strange box', 'Mime', 'Maze'] as const),
  ...(['Lost head', 'Gas', 'Ent', 'Whirlpool', 'Big fish'] as const),
] as const;
export type Mishap = (typeof mishaps)[number];

/** Combat levels of the guardians. They are chosen to be too much for the character. */
const GUARDIANS = [14, 29, 49, 79, 120, 159];
const TRAP_TICKS = 60;
/** How far a strange plant gets that nobody has picked, and strikes from there. */
const PLANT_REACH = 4;
/** So many goes at a trap end badly. */
const TRAP_ROLLS = 5;
const BOX_TICKS = 150;
const MIME = { x: 31 * 64 + 24, z: 74 * 64 + 26, level: 0 };
const MAZE_STARTS = [
  [11, 53],
  [53, 53],
  [53, 11],
  [11, 11],
].map(([x, z]) => ({ x: 45 * 64 + x!, z: 71 * 64 + z!, level: 0 }));
const MIMED = ['Cry', 'Think', 'Laugh', 'Dance', 'Climb Rope', 'Lean on air', 'Glass Wall'].concat(
  'Glass Box',
);
const COLOURS = ['Red', 'Blue', 'Yellow'];
/** What the bank gives: items or notes. */
const NOTES = { variable: 115, components: [5387, 5386] };
/** What a drag in the bank does: swap two items, or put one in between. */
const ARRANGE = { variable: 304, components: [8130, 8131] };
const BOX_BUTTONS = [6560, 6561, 6562];
/** The window of a genie's lamp. The buttons for the skills follow the first. */
const LAMP = { window: 2808, first: 2812, confirm: 2831 };

/** A slot of the bag. Some things of the same name are not the same to the scripts. */
interface Slot {
  name: string;
  count: number;
  key?: string;
}

/** The list of quests, with a button for each. */
const QUESTS = { first: 20_000, journal: 8134, page: 8135 };
/** Things that lie somewhere by themselves are back after so long. */
const RETURN_TICKS = 100;
/** Some things are used from anywhere within so many tiles, if they are in sight. */
const IN_SIGHT = 10;
/** The numbers that scripts have for what is worn where. */
const WORN_AT: Record<number, string> = {
  ...{ 0: 'hat', 1: 'back', 2: 'front', 3: 'righthand', 4: 'torso', 5: 'lefthand', 7: 'legs' },
  ...{ 9: 'hands', 10: 'feet', 12: 'ring', 13: 'quiver' },
};

interface Being extends Spot {
  key: number;
  /** The name of its type in the scripts. Empty for random events. */
  type: string;
  /** The game's number for its type. */
  kind: number;
  animation: number | null;
  /** The tick at which a script last had it make a move that everybody sees. */
  stirred?: number;
  /** Not there for good: gone at this tick, and from a random event as soon as it is left. */
  until: number;
  since: number;
  rolls: number;
  name: string;
  options: string[];
  /** Combat level. */
  fights: number;
  /** The most that one attack takes. */
  hit: number;
  /** The most that its weapon does, if it has spells or arrows as well. */
  blow?: number;
  /** How badly it poisons. */
  poison: number;
  most: number;
  hp: number;
  hunts: Creature['hunts'];
  wander: number;
  /** How many tiles wide it is. It stands on the one in the south west. */
  size: number;
  /** How far from its home it goes after somebody. */
  follows: number;
  /** It runs away from the character, and for so many ticks it did not get any farther. */
  flees?: { stuck: number } | null;
  home: Spot;
  crew: Link[];
  angry: boolean;
  /** The last blow has done nothing yet. */
  isStruck?: boolean;
  /** Until when a curse has lowered each of its skills, and until when it is held. */
  cursed?: Map<string, number>;
  held?: number;
  mode?: string | undefined;
  /** The other character that its mode is about. */
  foe?: Actor | undefined;
  /** Its own variables, which it loses when it dies. */
  own?: NonNullable<Actor['own']>;
  /** Where a script has sent it. */
  goal?: Tile | null;
  /** The places that it walks to one after the other, how long it stays at each, and the next. */
  rounds: { stops: (Tile & { wait: number })[]; next: number; at: number } | null;
  /** Where it strolls to by itself. */
  aim?: Tile | null;
  /** For so many ticks it has not moved. */
  still?: number;
  /** It is away until this tick. */
  back: number;
  nextHit: number;
  calmUntil: number;
}

/** `within` is how near a script wants the character to come. */
type Job = { option: string; within?: number } & (
  | { thing: Thing; item?: string }
  | { being: Being; item?: string; spell?: Aimed }
  | { loot: string }
);

/** Something that is being made, so many more times. */
interface Making {
  recipe: Recipe;
  at: string | null;
  left: number;
  next: number;
}
/**
 * What is made with one click each and asks nothing. The game's own scripts do that, so that it
 * takes as long as in the real game, with the pauses in which nobody listens to the player.
 */
const isOneByOne = ({ how, skill }: Recipe) =>
  !how.buttons && !how.choice && how.own === undefined && skill !== 'firemaking';
/** Whoever is stuck somewhere for so long is put back home. */
const STILL_TICKS = 500;
/** The windows and boxes that ask what to make. */
const ANVIL_WINDOW = 994;
const JEWELLERY_WINDOW = 4161;
const MAP_WINDOW = 802;
const MAKE_TICKS = 4;
const POISON_TICKS = 30;
const BOW_RANGE = 7;
/** What the ways of shooting help: aiming, being fast and keeping away. */
/** Where the scripts of mining give another kind of gold. */
const PERFECT_GOLD = {
  ore: 'perfect_gold_ore',
  from: { x: 2736, z: 9684 },
  to: { x: 2740, z: 9693 },
};
const TELEPORT_TICKS = 3;
/** Peaceful characters farther away than this do not walk about, which nobody could see. */
const SIGHT = 15;
/** Some heed what goes on farther away: Razmire counts what is done at the temple of Mort'ton. */
const HEED = 32;
/** Nobody goes farther from home than this, unless something else is known. */
const FOLLOWS = 14;
/** Whoever runs away stops when it is so far off, or has not got on for so many ticks. */
const ESCAPED = 25;
const STUCK_TICKS = 5;
/** From this far off, some can be spoken to. */
const HAIL = 10;
const SPELL_RANGE = 10;
const SPELL_TICKS = 5;
const REGAIN_TICKS = 100;
/** A blow puts off that of somebody whose own is overdue by this. */
const CALM_TICKS = 8;
/** How long a movement lasts that a script shows. They differ, but this is usual. */
const ANIMATION_TICKS = 3;
/** For how many times 30 ticks each of them keeps poison away. */
const CURES: [RegExp, number][] = [
  [/^Antipoison\b/, 5],
  [/^Superantipoison\b/, 20],
  [/^Strange fruit$/, 1],
];

interface Talk {
  text: string;
  choices: string[];
  /** The ways that the conversation may be about, and how many answers have been given. */
  links?: Link[];
  given?: number;
  /** What can be chosen, by pictures with buttons or by the name of it. */
  makes?: { recipes: Recipe[]; at: string | null };
}

/** What things can be used on without having any options: as they say, or if they fill a tile. */
const isSolid = ({ type, shape }: Thing) => {
  const active = type.config.lines.findLast(([key]) => key === 'active')?.[1];
  return active === undefined ? shape === 10 || shape === 11 : active === 'yes';
};
/** Doors and gates, but no chests and trapdoors. */
const isWall = ({ shape }: Thing) => shape <= 3 || shape === 9;
const roomOf = (c: Creature) => ({ wander: wander(c), size: sizeOf(c), follows: maxRange(c) });
const far = (a: Tile, b: Tile) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));
/** Whoever is moved by one tile keeps his way, as the server clears it for nobody. */
const isPush = (from: Spot, to: Spot) => from.level === to.level && far(from, to) === 1;
const ok: ActResult = { ok: true };
const refuse = (
  reason: 'stale' | 'no_path' | 'no_option' | 'not_open',
  detail: string,
): ActResult => ({
  ok: false,
  reason,
  detail,
});

/**
 * A stand-in for the game, client and server, on the real map. It knows walking, doors, ladders,
 * ships, tolls, banks, shops, mining, woodcutting, net fishing, making things, creatures that
 * attack and poison, teleports, and dying. For quests, and for all else that it does not know, it
 * runs the game's own scripts. Blows follow the game's own rules, see blows.ts. Other numbers
 * for luck are rough guesses.
 */
export class Game implements GameBridge {
  tick = 0;
  me: Spot;
  hp: number;
  deaths = 0;
  /** What a test may want to know. */
  readonly counts = { doors: 0, links: 0, ships: 0, steps: 0, kills: 0 };
  /** Random events that have come, that were solved, and that did harm. */
  readonly events = { came: {}, solved: {}, harmed: {} } as Record<
    'came' | 'solved' | 'harmed',
    Partial<Record<Mishap, number>>
  >;
  readonly damage: Record<string, number> = {};
  bag: Slot[];
  worn: string[] = [];
  readonly bank = new Map<string, number>([['Coins', 25]]);
  /** What of the bank looks like something else, such as herbs of several kinds. */
  readonly #lookalikes: Slot[] = [];
  /** What lies in which slot of the bank. A slot stays empty until the bank is opened again. */
  #shelf: (string | null)[] = [];
  readonly loot: (Spot & Slot & { id: string; until: number })[] = [];
  /** The game's own scripts, for quests. */
  readonly scripted: Scripted;
  /** What was taken from where it lies by itself, until it is back. */
  readonly #gone = new Map<string, number>();
  /** Scenery that looks different for some time, or is not there. */
  readonly #changed = new Map<number, { type: SceneryType | null; until: number }>();
  /** When something that a script took out of the way is back. */
  readonly #standsAgain = new Set<number>();
  /** Characters that are of another type for some time, such as sheep that were shorn. */
  readonly #turned = new Map<Being, { type: string; until: number; isOther: boolean }>();
  #built: (Thing & { until: number })[] = [];
  readonly #land: Land;
  readonly #o: Required<GameOptions>;
  readonly #xp: Record<string, number> = {
    ...{ attack: 0, strength: 0, defence: 0, hitpoints: 1154 },
    ...{ mining: 0, woodcutting: 0, fishing: 0, cooking: 0, smithing: 0, crafting: 0 },
    ...{ fletching: 0, herblore: 0, firemaking: 0, magic: 0 },
    ...{ ranged: 0, prayer: 0, runecraft: 0, thieving: 0, agility: 0 },
  };
  readonly #opened = new Set<number>();
  /** Trees and rocks that are used up, until this tick. */
  readonly #empty = new Map<number, number>();
  #beings: Being[] = [];
  readonly #all: Being[];
  #keys = 0;
  #base = { x: -SIZE, z: -SIZE };
  #walls!: Collision;
  /** What stops looking. Worked out when somebody looks. */
  #screens: { level: number; all: Collision } | null = null;
  #flags = new Int32Array(SIZE * SIZE);
  #steps: Int32Array | null = null;
  #path: Tile[] = [];
  /** When the character was pushed last. */
  #pushedAt = -1;
  #job: Job | null = null;
  /** What the script that has just begun came from. */
  #meant: Job | null = null;
  #talk: Talk | null = null;
  #window: 'bank' | 'map' | 'ship' | 'box' | 'shop' | 'anvil' | 'furnace' | 'lamp' | null = null;
  /** The skill that is picked for a lamp. */
  #wish: string | null = null;
  /** Whether the bank gives notes. */
  #asNotes = false;
  /** Whether a drag in the bank puts something in between. */
  #inserts = false;
  #making: Making | null = null;
  /** What the anvil shows. */
  #smithy: Recipe[] = [];
  #fires = 0;
  /** The shop that was opened last, and what each one has by now. */
  #shop: ShopType | null = null;
  readonly #stocks = new Map<string, Map<string, number>>();
  /** When each was looked at last. */
  readonly #stocked = new Map<string, number>();
  /** What a strange box asks, and which answer is right. */
  #question = { text: '', models: [] as number[], right: 0 };
  #boxAt = 0;
  /** Where a random event has taken the character from. */
  #taken: { by: 'Mime' | 'Maze'; from: Spot; right: number } | null = null;
  /** Rocks that hiss, until when, and how often they have been mined. */
  readonly #gas = new Map<number, { until: number; rolls: number }>();
  #asks: Slot | { makes: Recipe; at: string | null } | null = null;
  /** Where the map of the gliders can take the character. */
  #flights: Link[] = [];
  #sails: { link: Link; at: number } | null = null;
  #tab: Tab = 'inventory';
  #running = false;
  #strikesBack = true;
  /** The number of the button for the way of fighting that is pressed. */
  #style = 1;
  #nextBlow = 0;
  /** The spell that is cast by itself with a staff in the hand, and whether that is on. */
  #auto: { spell: Aimed | null; isOn: boolean; isChoosing: boolean } = NO_AUTOCAST;
  /** The kind of weapon that is held. Another kind makes the game forget the spell. */
  #hand: string | null = null;
  /** Slots of the bag that the script that runs has emptied. */
  #emptied = new Set<number>();
  /** How many there are of what is worn, if they are more than one: arrows. */
  #quiver = new Map<string, number>();
  #energy = 100;
  #busy = false;
  #isActing = false;
  /** What a script shows of the character ends then. */
  #animates = 0;
  #hitUntil = 0;
  /** Who has hit the character last, and when. */
  #hitBy: { being: Being; at: number } | null = null;
  /** How bad the poison is. Below nothing it cannot take hold, for so long. */
  #poison = 0;
  #poisonAt = 0;
  #teleport: { to: Spot; at: number } | null = null;
  #wasAt: Spot | null = null;
  #mishapAt = 0;
  #messages: { seq: number; text: string }[] = [];
  #heard = 0;

  constructor(land: Land, options: GameOptions) {
    this.#land = land;
    this.#o = {
      ...{ items: [], coins: 0, quests: [], danger: true, mishaps: false, openDoors: 0.3 },
      isWoman: false,
      ...{ xpRate: 1, tickMs: 0, random: Math.random, levels: {}, bank: {} },
      ...options,
    };
    this.me = { ...options.start };
    for (const [skill, level] of Object.entries(this.#o.levels))
      this.#xp[skill] = xpForLevel(level);
    for (const [item, n] of Object.entries(this.#o.bank)) this.bank.set(item, n);
    this.hp = this.level('hitpoints');
    this.bag = this.#o.items.map((name) => ({ name, count: 1 }));
    if (this.#o.coins > 0) this.give('Coins', this.#o.coins);
    this.scripted = new Scripted(land, this.#world(), this.#o.quests);
    this.#all = land.spawns.map(({ creature: c, x, z, level }) =>
      this.#being({
        ...{ x, z, level, type: c.key, kind: c.id, name: c.name, options: c.options },
        ...{ fights: c.level, hit: c.hit, hp: c.hitpoints, hunts: this.#o.danger ? c.hunts : null },
        ...{ poison: c.poison, blow: c.blow, ...roomOf(c) },
        crew: land.crew({ x, z, level }),
      }),
    );
    this.#load();
  }

  #being(b: Partial<Being> & Spot & { name: string; options: string[]; hp: number }): Being {
    return {
      ...{ hit: Math.ceil((b.fights ?? 0) / 9) },
      ...{ key: ++this.#keys, fights: 0, most: b.hp, hunts: null, wander: 5, crew: [] },
      ...{ size: 1, follows: FOLLOWS },
      ...{ angry: false, back: 0, nextHit: 0, calmUntil: 0 },
      ...{
        type: '',
        poison: 0,
        kind: 0,
        animation: null,
        until: Infinity,
        since: this.tick,
        rolls: 0,
      },
      home: { x: b.x, z: b.z, level: b.level },
      rounds: this.#roundsOf(b.type ?? ''),
      ...b,
    };
  }

  /** Some do not walk about, but go the same round again and again. */
  #roundsOf(type: string): Being['rounds'] {
    const lines = this.#land.creatures.get(type)?.config.lines ?? [];
    if (!lines.some((l) => l.join() === 'defaultmode,patrol')) return null;
    const stops = lines
      .filter(([k]) => /^patrol\d+$/.test(k))
      .map(([, v]) => {
        const [spot = '', wait] = v.split(',');
        const [, mx, mz, x, z] = spot.split('_').map(Number);
        return { x: mx! * 64 + x!, z: mz! * 64 + z!, wait: Number(wait ?? 0) };
      });
    return stops.length > 0 ? { stops, next: 0, at: 0 } : null;
  }

  // The character

  level(skill: string): number {
    let level = 1;
    while (level < 99 && xpForLevel(level + 1) <= this.#xp[skill]!) level++;
    return level;
  }

  /** What it is worth now: points are lost in a fight or in prayer, and drinks add some. */
  levelNow(skill: string): number {
    return skill === 'hitpoints' ? this.hp : this.level(skill) + (this.#swayed.get(skill) ?? 0);
  }
  readonly #swayed = new Map<string, number>();

  get combatLevel(): number {
    return combatLevel((skill) => this.level(skill));
  }

  gain(skill: string, xp: number): void {
    const before = this.level(skill);
    this.#xp[skill]! += xp * this.#o.xpRate;
    const now = this.level(skill);
    if (now === before) return;
    this.#talk = { text: `You just advanced a ${skill} level! It is now ${now}.`, choices: [] };
    this.#job = this.#making = null;
  }

  /** False if the bag is full. */
  give(name: string, count = 1, key?: string): boolean {
    const isSame = (b: Slot) =>
      b.name === name && (key === undefined || this.#keyOf(b) === key || !this.#isOdd(name, key));
    const stack = this.#land.item(name).stacks && this.bag.find(isSame);
    if (stack) stack.count += count;
    else if (this.bag.length >= BAG) return false;
    else this.bag.push({ name, count, ...(key !== undefined && { key }) });
    return true;
  }

  has = (name: string) => this.bag.filter((b) => b.name === name).reduce((n, b) => n + b.count, 0);

  /** Things of a kind that does not stack are in several slots. */
  #take(name: string, count: number, key?: string): void {
    const isOne = (q: Slot) => q.name === name && (key === undefined || this.#keyOf(q) === key);
    for (const b of this.bag.filter(isOne)) {
      const part = Math.min(count, b.count);
      b.count -= part;
      count -= part;
    }
    this.bag = this.bag.filter((b) => b.count > 0);
  }

  #say(text: string): void {
    this.#messages = [...this.#messages, { seq: ++this.#heard, text }].slice(-10);
  }

  #jump(to: Spot): void {
    this.me = { x: to.x, z: to.z, level: to.level };
    this.#path = [];
    this.#job = this.#making = null;
    this.#base = { x: -SIZE, z: -SIZE };
    for (const b of this.#beings) b.angry = false;
    this.#load();
  }

  /** Pushed a step aside, the character loses a tick, and then goes on to where it was going. */
  #push({ x, z }: Spot): void {
    // A push along its way takes it on, and not back to where that came from.
    const ahead = this.#path.findIndex((t) => t.x === x && t.z === z);
    if (ahead >= 0) this.#path.splice(0, ahead + 1);
    else this.#path.unshift({ x: this.me.x, z: this.me.z });
    this.me = { ...this.me, x, z };
    this.#pushedAt = this.tick;
    this.#steps = null;
  }

  /** The character dies, and wakes up in Lumbridge with the few things that are worth most. */
  die(keeps = this.scripted.get('prayer8') === 1 ? 4 : 3): void {
    this.deaths++;
    this.#say('Oh dear you are dead!');
    const worn = this.worn.map((name) => ({ name, count: this.#wornCount(name) }));
    const worth = ({ name }: Slot) => this.#land.item(name).value;
    const all: Slot[] = [...this.bag, ...worn].sort((a, b) => worth(b) - worth(a));
    this.scripted.stop();
    this.#swayed.clear();
    for (const { key } of this.#land.prayers) this.scripted.set(key, 0);
    this.scripted.set('prayer_drain_effect', 0);
    const kept: Slot[] = [];
    for (const it of all) {
      // Of a pile, only so many are kept.
      const n = Math.min(it.count, keeps - kept.reduce((sum, k) => sum + k.count, 0));
      if (n > 0) kept.push({ ...it, count: n });
      if (it.count > n) this.drop(it.name, it.count - n, this.me, it.key);
    }
    this.bag = kept;
    this.worn = [];
    this.#arm();
    this.#quiver.clear();
    this.#poison = 0;
    this.hp = this.level('hitpoints');
    this.#energy = 100;
    this.#jump(LUMBRIDGE);
  }

  /** Put something on the ground, here unless told otherwise. What stacks lies in one pile. */
  drop(name: string, count = 1, at: Spot = this.me, key?: string, ticks = LOOT_TICKS): void {
    const { x, z, level } = at;
    const isSame = (g: Slot & Spot) => g.name === name && g.key === key && far(g, at) === 0;
    const pile = this.#land.item(name).stacks && this.loot.find((g) => isSame(g));
    if (pile && pile.level === level) return void (pile.count += count);
    const id = `g${++this.#keys}`;
    const until = this.tick + ticks;
    this.loot.push({ id, name, count, x, z, level, until, ...(key !== undefined && { key }) });
  }

  // The scripts

  /** The name that scripts have for what is in a slot. */
  #keyOf = ({ key, name }: Slot): string => key ?? this.#land.item(name).key;

  #isKind = (key: string) => {
    const name = this.#land.nameOf(key);
    return (slot: Slot) => (slot.key ? slot.key === key : slot.name === name);
  };

  /** Whether something is not what its name alone stands for. */
  #isOdd = (name: string, key: string) => key !== this.#land.item(unnoted(name)).key;

  /** What lies in the slots of the bank, each kind by itself. */
  #vault(): (Slot | null)[] {
    const all = new Map<string, Slot>();
    for (const [name, total] of this.bank) {
      const odd = this.#lookalikes.filter((s) => s.name === name && s.count > 0);
      const rest = total - odd.reduce((n, s) => n + s.count, 0);
      if (rest > 0) all.set(name, { name, count: rest });
      for (const slot of odd) all.set(`${name}/${slot.key}`, slot);
    }
    this.#shelf = this.#shelf.map((id) => (id !== null && all.has(id) ? id : null));
    // The game closes the gaps when the bank is opened, and when it is closed.
    if (this.#window !== 'bank') this.#shelf = this.#shelf.filter((id) => id !== null);
    const known = new Set(this.#shelf);
    for (const id of all.keys()) {
      if (known.has(id)) continue;
      const free = this.#shelf.indexOf(null);
      this.#shelf[free < 0 ? this.#shelf.length : free] = id;
    }
    return this.#shelf.map((id) => (id === null ? null : all.get(id)!));
  }

  /** Drag something in the bank from one slot to another, as the game's own script does it. */
  #drag(item: string, onto: string): ActResult {
    if (this.#window !== 'bank') return refuse('not_open', 'The bank is not open.');
    const all = this.#vault();
    const [from, to] = [item, onto].map((id) => Number(/^b(\d+)$/.exec(id)?.[1] ?? -1)) as [
      number,
      number,
    ];
    if (!all[from] || !all[to]) return refuse('stale', 'It is gone.');
    const swap = (a: number, b: number) =>
      ([this.#shelf[a], this.#shelf[b]] = [this.#shelf[b]!, this.#shelf[a]!]);
    if (!this.#inserts) swap(from, to);
    else for (let at = from; at !== to; at += Math.sign(to - at)) swap(at, at + Math.sign(to - at));
    return ok;
  }

  #store(name: string, count: number, key: string): void {
    this.bank.set(name, (this.bank.get(name) ?? 0) + count);
    if (!this.#isOdd(name, key)) return;
    const known = this.#lookalikes.find((s) => s.key === key);
    if (known) known.count += count;
    else this.#lookalikes.push({ name, count, key });
  }

  /** What the scripts do to this game. */
  #world(): ConstructorParameters<typeof Scripted>[1] {
    const land = this.#land;
    const beingOf = (actor: Actor) => actor as Being;
    const sum = (slots: Slot[]) => slots.reduce((n, b) => n + b.count, 0);
    return {
      me: () => ({ ...this.me }),
      tick: () => this.tick,
      isBetween: () => this.#isActing,
      random: () => this.#o.random(),
      count: (where, item) => {
        const name = land.nameOf(item);
        if (where === 'bank') return this.bank.get(name) ?? 0;
        if (where === 'worn') return this.worn.includes(name) ? this.#wornCount(name) : 0;
        return sum(this.bag.filter(this.#isKind(item)));
      },
      give: (item, count) => {
        const name = land.nameOf(item);
        // Notes have no key: their name says all.
        const key = isNoted(name) ? undefined : item;
        const { stacks } = land.item(name);
        const [piles, size] = stacks ? [1, count] : [count, 1];
        for (let i = 0; i < piles; i++)
          if (!this.give(name, size, key)) this.drop(name, size, this.me, key);
      },
      take: (item, count) => {
        for (const b of this.bag.filter(this.#isKind(item))) {
          const part = Math.min(count, b.count);
          b.count -= part;
          count -= part;
        }
        this.bag = this.bag.filter((b) => b.count > 0);
      },
      store: (item, count) => {
        this.#store(land.nameOf(item), count, item);
      },
      banked: () =>
        this.#vault().flatMap((it) => (it ? [{ key: this.#keyOf(it), count: it.count }] : [])),
      free: () => BAG - this.bag.length,
      weight: () => this.#weight,
      worn: (slot) => {
        const isThere = (name: string) =>
          land.itemParam(land.item(name).key, 'wearpos') === WORN_AT[slot];
        const name = this.worn.find(isThere);
        return name === undefined ? null : land.item(name).key;
      },
      bare: () => WORN_SLOTS - this.worn.length,
      wear: (slot) => this.#wear(slot),
      unwear: (item) => {
        const i = this.worn.indexOf(land.nameOf(item));
        if (i >= 0) this.#quiver.delete(this.worn.splice(i, 1)[0]!);
        this.#arm();
      },
      isWoman: this.#o.isWoman,
      level: (skill, isNow) =>
        !(skill in this.#xp) ? 1 : isNow ? this.levelNow(skill) : this.level(skill),
      gain: (skill, xp) => {
        if (skill in this.#xp) this.gain(skill, xp);
      },
      heal: (points) => {
        this.hp = Math.min(this.level('hitpoints'), this.hp + points);
      },
      sway: (skill, by) => {
        if (skill in this.#xp)
          this.#swayed.set(skill, this.levelNow(skill) + by - this.level(skill));
      },
      bonus: (setting) => this.#fighter.bonus(setting),
      hurt: (points) => {
        this.hp -= points;
        if (this.hp <= 0) this.die();
      },
      say: (text) => this.#say(text),
      move: (to) =>
        this.#path.length > 0 && isPush(this.me, to) ? this.#push(to) : this.#jump(to),
      halt: () => {
        this.#job = null;
        this.#path = [];
      },
      animate: () => {
        this.#animates = this.tick + ANIMATION_TICKS;
      },
      drop: (item, count, at, ticks) => {
        const name = land.nameOf(item);
        this.drop(name, count, at, isNoted(name) ? undefined : item, ticks);
      },
      actors: (at) => {
        const isAway = at !== undefined && far(at, this.me) > SIZE / 2;
        const all = isAway ? this.#all.filter((b) => far(b, at) <= SIGHT) : this.#beings;
        return all.filter((b) => b.back <= this.tick && b.type !== '');
      },
      add: (type, { x, z, level }, ticks) => {
        const c = land.creatures.get(type);
        if (!c) return null;
        const being = this.#being({
          ...{ x, z, level, type, kind: c.id, name: c.name, options: c.options, fights: c.level },
          ...{ hit: c.hit, hp: c.hitpoints, hunts: this.#o.danger ? c.hunts : null },
          ...{ poison: c.poison, blow: c.blow, ...roomOf(c), until: this.tick + ticks },
        });
        this.#beings.push(being);
        return being;
      },
      remove: (actor) => {
        const being = beingOf(actor);
        being.back = this.#backOf(being);
      },
      bury: (actor) => this.#bury(beingOf(actor)),
      change: (actor, type, ticks, isOther) => {
        const being = beingOf(actor);
        const was = this.#turned.get(being)?.type ?? being.type;
        const until = this.tick + ticks;
        this.#turn(being, type, isOther);
        // Whoever was put there by a script is gone after that time.
        if (being.until !== Infinity) being.until = until;
        else if (type === was) this.#turned.delete(being);
        else this.#turned.set(being, { type: was, until, isOther });
      },
      attack: (actor) => {
        beingOf(actor).angry = this.#o.danger;
      },
      hit: (actor, how, most) => {
        const being = beingOf(actor);
        const usual = how === 'blow' ? (being.blow ?? being.hit) : being.hit;
        if (most === 0) return;
        this.#hurt(being, most ?? usual, how === 'blow' ? undefined : how);
      },
      isHitBy: (actor, style) => this.#isHitBy(beingOf(actor), STYLES[style]),
      defends: (style) => defenceOf(this.#fighter, STYLES[style] ?? 'crush'),
      isAngry: (actor) => beingOf(actor).angry,
      calm: (actor) => {
        beingOf(actor).angry = false;
      },
      send: (actor, to, isAtOnce) => {
        const being = beingOf(actor);
        if (isAtOnce) Object.assign(being, { x: to.x, z: to.z, level: to.level, goal: null });
        else Object.assign(being, { goal: { x: to.x, z: to.z }, aim: null });
      },
      isBlocked: (at) => at.level === this.me.level && !this.#walls.canStand(at.level, at.x, at.z),
      lying: (item, at) => {
        const found = this.#lying().find((g) => this.#keyOf(g) === item && far(g, at) === 0);
        return found ? this.#onGround(found) : null;
      },
      slot: (n) => {
        const it = this.bag[n];
        return it && it.count > 0 ? { key: this.#keyOf(it), count: it.count } : null;
      },
      putSlot: (n, item, count) => {
        const it = this.bag[n];
        // The bag has closed up over a slot that the same script emptied before.
        const isClosed = item !== null && this.#emptied.delete(n) && it?.count !== 0;
        if (item === null) this.#emptied.add(n);
        if (isClosed) {
          const slot = { name: land.nameOf(item), key: item, count: Math.max(1, count) };
          this.bag.splice(n, 0, slot);
        } else if (it && item !== null)
          Object.assign(it, { name: land.nameOf(item), key: item, count: Math.max(1, count) });
        else if (it) it.count = 0;
        else if (item !== null) this.give(land.nameOf(item), Math.max(1, count), item);
      },
      sees: (from, to) => this.#sees(from, to),
      goNearer: (within) => {
        if (this.#meant && 'being' in this.#meant) this.#job = { ...this.#meant, within };
      },
      headsFor: (actor) => {
        const being = beingOf(actor);
        const { rounds, goal, level } = being;
        const { stops = [], next = 0 } = rounds ?? {};
        // At a corner it only turns once it moves on.
        const isTurning = stops.some(
          (s, i) => (i + 1) % stops.length === next && far(s, being) === 0,
        );
        const { x, z } = goal ?? (isTurning ? being : (stops[next] ?? being));
        return { x, z, level };
      },
      leads: (from, to) => from.level === to.level && this.#walls.leads(from.level, from, to),
      things: (at, radius) => this.#things(at, radius),
      become: (thing, type, ticks) => {
        // Doors that open for a moment let only this character through.
        if (type === 'inviswall') return;
        const next = type === null ? null : (land.types.get(type) ?? null);
        this.#changed.set(thing.key, { type: next, until: this.tick + ticks });
        if (!thing.type.blocks || next?.blocks) return;
        this.#standsAgain.add(this.tick + ticks);
        this.#build();
      },
      build: (key, { x, z, level }, angle, ticks) => {
        const type = land.types.get(key);
        // An open door is not worth looking at.
        if (!type || type.category?.includes('door') || /door|gate|wall/.test(key)) return;
        const until = this.tick + ticks;
        const spot = { x, z, level, shape: 10, angle };
        const rest = { key: -++this.#keys, door: false, next: null, until };
        this.#built.push({ type, ...spot, ...rest } as Thing & { until: number });
      },
      shop: (actor, own) => this.#visitShop(beingOf(actor), own),
      bank: () => this.#openBank(),
    };
  }

  #openBank(): void {
    this.#window = 'bank';
    this.#asNotes = false;
  }

  /** Whether nothing stands in the way of looking. Known only for the character's own level. */
  #sees(from: Spot, to: Spot): boolean {
    const { level } = this.me;
    if (from.level !== to.level) return false;
    if (from.level !== level) return true;
    if (this.#screens?.level !== level) {
      const all = this.#land.screens({ ...this.#base, level }, this.#isOpen);
      this.#screens = { level, all };
    }
    return this.#screens.all.sees(level, from, to);
  }

  /** Somebody turns into another kind, maybe with its health. What has been lost of it stays lost. */
  #turn(being: Being, type: string, isOther: boolean): void {
    const c = this.#land.creatures.get(type);
    if (!c) return;
    const { id: kind, name, options, level: fights } = c;
    // The game goes by the kind as well, and forgets whoever is another one now.
    const isSought = this.#job && 'being' in this.#job && this.#job.being === being;
    if (isSought && kind !== being.kind) this.#job = null;
    const hunts = this.#o.danger ? c.hunts : null;
    const { size, follows } = roomOf(c);
    Object.assign(being, { type, kind, name, options, fights, hit: c.hit, blow: c.blow, hunts });
    Object.assign(being, { size, follows });
    if (!isOther) return;
    being.hp = Math.max(0, c.hitpoints - (being.most - being.hp));
    being.most = c.hitpoints;
  }

  /** From where something is used: next to it, or for some things from anywhere in sight of it. */
  #placeFor(thing: Thing, script: string | null): { at: Tile; steps: number } | null {
    if (!/^aploc/.test(script ?? '')) return this.#nearest(this.#walls.around(thing, this.me));
    const { level } = this.me;
    const wide = Array.from({ length: 2 * IN_SIGHT + 1 }, (_, i) => i - IN_SIGHT);
    const tiles = wide.flatMap((dx) => wide.map((dz) => ({ x: thing.x + dx, z: thing.z + dz })));
    const fits = tiles.filter((t) => this.#stepsTo(t) !== null);
    return this.#nearest(fits.filter((t) => this.#sees({ ...t, level }, thing)));
  }

  /** The script for using something on scenery, or null. */
  #usedOn = ({ key, category }: SceneryType): string | null =>
    this.scripted.find('oplocu', key, category) ?? this.scripted.find('aplocu', key, category);

  /** Scenery as it looks now. */
  #things(at: Spot, radius: number): Thing[] {
    const { tick } = this;
    const now = (t: Thing): Thing | null => {
      const change = this.#changed.get(t.key);
      if (!change || change.until <= tick) return t;
      return change.type && { ...t, type: change.type, next: null };
    };
    const near = this.#land
      .near(at, radius)
      .map(now)
      .filter((t) => t !== null);
    const built = this.#built.filter((t) => t.until > tick && t.level === at.level);
    return built.length === 0 ? near : [...near, ...built.filter((t) => far(t, at) <= radius)];
  }

  /** The script for a click, or null. */
  #scriptFor(kind: 'npc' | 'loc' | 'held', key: string, option: string): string | null {
    const { creatures, types } = this.#land;
    if (kind === 'held') {
      const n = this.#land.heldEntry(key, option);
      return n === null
        ? null
        : this.scripted.find(`opheld${n}`, key, this.#land.itemParam(key, 'category'));
    }
    const type = kind === 'npc' ? creatures.get(key) : types.get(key);
    const n = type && this.#land.entry(type.config, option, 'op');
    if (!n) return null;
    return (
      this.scripted.find(`op${kind}${n}`, key, type.category) ??
      this.scripted.find(`ap${kind}${n}`, key, type.category)
    );
  }

  /** Let the game's own script do it, if it has one that is about a quest, or if it must. */
  #scripts(script: string | null, about: About, isLast = false): boolean {
    if (!script || !(isLast || this.scripted.isOfQuest(script))) return false;
    this.#meant = this.#job;
    this.#job = null;
    this.scripted.start(script, about);
    this.#meant = null;
    return true;
  }

  /** What lies on the ground and has not been taken. */
  #lying(): (Spot & Slot & { id: string })[] {
    const { tick, me } = this;
    const own = this.#land
      .ground(me, 20)
      .filter((g) => (this.#gone.get(g.id) ?? 0) <= tick && far(g, me) < 20)
      .map((g) => ({ ...g, name: this.#land.nameOf(g.key), count: 1 }));
    const dropped = this.loot.filter(
      (g) => g.until > tick && g.level === me.level && far(g, me) < 20,
    );
    return [...dropped, ...own];
  }

  // The area around

  readonly #isOpen = (t: Thing) => this.#opened.has(t.key);
  /** Whether a script has taken away what stood in the way there. */
  readonly #isGone = (t: Thing) => {
    const change = this.#changed.get(t.key);
    return change !== undefined && change.until > this.tick && !change.type?.blocks;
  };

  /** Load the area again when the character nears its edge, as the client does. */
  #load(): void {
    const { x, z, level } = this.me;
    const [lx, lz] = [x - this.#base.x, z - this.#base.z];
    if (lx >= 16 && lz >= 16 && lx < SIZE - 16 && lz < SIZE - 16) return;
    this.#base = { x: ((x >> 3) - 6) * 8, z: ((z >> 3) - 6) * 8 };
    const isHere = (b: Being) => b.level === level && far(b.home, this.me) <= SIZE;
    // Those that a script has put there stay for their time.
    const guests = this.#beings.filter((b) => b.until !== Infinity && b.back !== Infinity);
    this.#beings = [...this.#all, ...guests].filter(isHere);
    // With other scenery there would be too many to look at in each tick.
    for (const t of this.#land.near(this.me, SIZE)) {
      if (!t.door || this.#seen.has(t.key)) continue;
      this.#seen.add(t.key);
      if (this.#o.random() < this.#o.openDoors) this.#opened.add(t.key);
    }
    this.#build();
  }
  readonly #seen = new Set<number>();

  #build(): void {
    const { level } = this.me;
    this.#walls = this.#land.walls({ ...this.#base, level }, this.#isOpen, this.#isGone);
    this.#screens = null;
    for (let x = 0; x < SIZE; x++) {
      for (let z = 0; z < SIZE; z++) {
        this.#flags[x * SIZE + z] = this.#walls.at(level, x + this.#base.x, z + this.#base.z);
      }
    }
    this.#steps = null;
  }

  #local = ({ x, z }: Tile): Tile => ({ x: x - this.#base.x, z: z - this.#base.z });

  /** Walking distance from the character, or null if there is no way. */
  #stepsTo(at: Tile): number | null {
    const here = this.#local(this.me);
    this.#steps ??= distances({ flags: this.#flags }, here.x, here.z);
    const { x, z } = this.#local(at);
    if (x < 0 || z < 0 || x >= SIZE || z >= SIZE) return null;
    const steps = this.#steps[x * SIZE + z]!;
    return steps === UNREACHED ? null : steps;
  }

  #nearest(tiles: Iterable<Tile>): { at: Tile; steps: number } | null {
    let best: { at: Tile; steps: number } | null = null;
    for (const at of tiles) {
      const steps = this.#stepsTo(at);
      if (steps !== null && (!best || steps < best.steps)) best = { at, steps };
    }
    return best;
  }

  #beside = ({ x, z }: Tile) => {
    const around = STEPS.filter((s) => s.dx === 0 || s.dz === 0);
    return this.#nearest(around.map(({ dx, dz }) => ({ x: x + dx, z: z + dz })));
  };

  /**
   * Beside a character, and across a counter only if there is no other place. Whoever can be fought
   * cannot be got at through a wall.
   */
  #besideBeing(b: Being): { at: Tile; steps: number } | null {
    const along = Array.from({ length: b.size }, (_, i) => i);
    const around = along
      .flatMap((i) => [
        { x: b.x - 1, z: b.z + i },
        { x: b.x + b.size, z: b.z + i },
        { x: b.x + i, z: b.z - 1 },
        { x: b.x + i, z: b.z + b.size },
      ])
      .filter((t) => touches(this.#walls, b.level, b, t));
    return this.#nearest(around) ?? (b.fights > 0 ? null : this.#beside(b));
  }

  /** The bow or crossbow in hand. */
  get #bow(): string | undefined {
    return this.worn.find((name) =>
      /^weapon_(cross)?bow$/.test(this.#settingOfItem(name, 'category') ?? ''),
    );
  }

  get #arrows(): string | undefined {
    return this.worn.find((name) => this.#wearpos(name) === 'quiver');
  }

  #wornCount = (name: string): number => this.#quiver.get(name) ?? 1;

  /** Whether it answers from where the character is, such as through the bars of a cell. */
  #isWithinHail(b: Being, option: string): boolean {
    const type = this.#land.creatures.get(b.type);
    const n = type && option !== 'Attack' && this.#land.entry(type.config, option, 'op');
    const script = n && this.scripted.find(`apnpc${n}`, b.type, type.category);
    if (!script || !this.scripted.isOfQuest(script)) return false;
    return far(b, this.me) <= (this.#job?.within ?? HAIL) && this.#sees(this.me, b);
  }

  /** Set out for a tile. False if there is no way. */
  #walkTo(goal: Tile): boolean {
    let steps = this.#stepsTo(goal);
    if (steps === null) return false;
    const path: Tile[] = [];
    // Back along falling distance.
    for (let at = goal; steps > 0; steps--) {
      path.push(at);
      const before = STEPS.map(({ dx, dz }, i) => ({ x: at.x - dx, z: at.z - dz, i })).find(
        (t) =>
          this.#stepsTo(t) === steps! - 1 &&
          (this.#walls.exits(this.me.level, t.x, t.z) >> t.i) & 1,
      );
      if (!before) return false;
      at = { x: before.x, z: before.z };
    }
    this.#path = path.reverse();
    return true;
  }

  #optionsOf(t: Thing): string[] {
    if (this.#isOpen(t))
      return t.door ? ['Close'] : [...(t.next?.options ?? [])].filter((o) => o !== null);
    return t.type.options.filter((o) => o !== null);
  }

  // Time

  async snapshot(): Promise<Snapshot> {
    const { tickMs: pace } = this.#o;
    const tickMs = typeof pace === 'number' ? pace : pace();
    await new Promise<void>((done) => (tickMs > 0 ? setTimeout(done, tickMs) : setImmediate(done)));
    this.step();
    return this.look();
  }

  /** One game tick. */
  step(): void {
    this.tick++;
    this.bag = this.bag.filter((b) => b.count > 0);
    if (!this.scripted.isBusy) this.#emptied.clear();
    this.#busy = false;
    // Characters have their turn before players, so whoever comes near is not hit at once.
    this.#fight();
    if (this.#job && this.#isInReach(this.#job)) this.#path = [];
    this.#walk();
    this.#swingDoors();
    if (this.#standsAgain.delete(this.tick)) this.#build();
    if (this.#o.mishaps) this.#mishap();
    this.#events();
    this.#ail();
    if (this.#teleport && this.tick >= this.#teleport.at) {
      this.#jump(this.#teleport.to);
      this.#teleport = null;
    }
    const isWalk = this.#wasAt !== null && far(this.#wasAt, this.me) <= 2;
    if (!this.#wasAt || spotKey(this.#wasAt) !== spotKey(this.me))
      this.scripted.arrive(this.me, isWalk);
    this.#wasAt = { ...this.me };
    this.scripted.live(this.#beings.filter((b) => b.back <= this.tick && far(b, this.me) <= HEED));
    this.scripted.step();
    for (const [being, was] of this.#turned) {
      if (this.tick < was.until) continue;
      this.#turn(being, was.type, was.isOther);
      if (was.isOther) Object.assign(being, being.home, { hp: being.most, angry: false });
      this.#turned.delete(being);
    }
    if (this.tick % (MEND_TICKS / 2) === 0) this.#mend(this.tick % MEND_TICKS === 0);
    if (this.#sails) {
      if (this.tick < this.#sails.at) return;
      this.#window = null;
      this.#jump(this.#sails.link.to);
      this.#sails = null;
      this.counts.ships++;
      this.#talk = { text: 'The ship arrives.', choices: [] };
      return;
    }
    if (this.#job && this.#path.length === 0 && !this.scripted.isTalking) this.#work(this.#job);
    if (this.#making) this.#make(this.#making);
  }

  /** Put something to use: ask what to make of it, or make the only thing that it is for. */
  #offer(item: string, on: string | null, at: string | null): void {
    const fits = this.#land.recipes.filter((r) => {
      if (at !== null && !r.stations?.includes(at)) return false;
      return r.how.use.some(
        ([a, b]) =>
          (a === item && (b === on || (b === null && at !== null))) || (on === a && b === item),
      );
    });
    const [first] = fits;
    if (!first) return this.#say('Nothing interesting happens.');
    if (at === 'anvil') {
      if (this.has('Hammer') === 0) {
        this.#talk = { text: 'You need a hammer to work the metal with.', choices: [] };
        return;
      }
      this.#smithy = fits;
      this.#window = 'anvil';
    } else if (at === 'furnace' && !first.how.buttons) {
      // Shown is what the moulds and gems in the bag are for.
      const has = (name: string) => this.has(name) > 0;
      const possible = fits.filter(
        (r) => r.tools.every(has) && r.materials.every((m) => has(m.item)),
      );
      this.#smithy = possible;
      this.#window = 'furnace';
    } else if (first.how.buttons || first.how.choice) {
      const choices = fits.flatMap((r) => r.how.choice ?? []);
      this.#talk = { text: 'What would you like to make?', choices, makes: { recipes: fits, at } };
    } else this.#start(first, at, 1);
  }

  #start(recipe: Recipe, at: string | null, left: number): void {
    this.#talk = this.#window = null;
    if (recipe.skill && this.level(recipe.skill) < recipe.level) {
      const text = `You need a ${recipe.skill} level of ${recipe.level} to make this.`;
      this.#talk = { text, choices: [] };
      return;
    }
    this.#making = { recipe, at, left, next: this.tick + 2 };
  }

  #make(making: Making): void {
    const { recipe: r, at } = making;
    this.#busy = true;
    if (this.tick < making.next) return;
    const lacks = r.materials.some((m) => this.has(m.item) < Math.max(1, m.count));
    if (lacks || r.tools.some((t) => this.has(t) === 0)) {
      this.#making = null;
      this.#say('You have run out of materials.');
      return;
    }
    making.next = this.tick + MAKE_TICKS;
    if (r.skill === 'firemaking') {
      if (this.#land.near(this.me, 1).some((t) => far(t, this.me) === 0)) {
        this.#making = null;
        this.#say("You can't light a fire here.");
        return;
      }
      if (this.#o.random() < 0.4) return;
      this.#fires++;
    }
    for (const m of r.materials) {
      // Thread lasts for some time.
      if (m.count >= 1 || this.#o.random() < m.count) this.#take(m.item, Math.ceil(m.count));
    }
    for (const item of r.leaves) this.give(item);
    const good = this.#o.random() < chanceOf(r, at, r.skill ? this.level(r.skill) : 99);
    if (!good) this.give(`Burnt ${r.product.toLowerCase().replace(/^cooked /, '')}`);
    else if (r.skill !== 'firemaking') {
      for (let i = 0; i < r.makes; i++) this.give(r.product);
    }
    this.#say(good ? `You make: ${r.product}.` : `You accidentally burn the ${r.product}.`);
    if (--making.left <= 0) this.#making = null;
    if (good && r.skill) this.gain(r.skill, r.xp);
  }

  /** How many fires were lit. */
  get fires(): number {
    return this.#fires;
  }

  /** Whoever the character has set out for may have gone on meanwhile. */
  #follow(): void {
    const { being = null } = this.#job && 'being' in this.#job ? this.#job : {};
    if (!being || being.back > this.tick) return;
    if (this.#isInReach(this.#job!) || this.#isWithinHail(being, this.#job!.option)) {
      this.#path = [];
      return;
    }
    // Nobody hits through a wall, but goes around it.
    const isBeside = (at: Tile) =>
      this.#job!.option === 'Attack'
        ? touches(this.#walls, being.level, being, at)
        : gap(being, at) <= 1;
    if (isBeside(this.#path.at(-1) ?? this.me)) return;
    const to = this.#besideBeing(being);
    if (to && isBeside(to.at) && this.#walkTo(to.at)) return;
    this.#say("I can't reach that!");
    this.#job = null;
    this.#path = [];
  }

  #walk(): void {
    this.#follow();
    if (this.#pushedAt === this.tick - 1) return;
    if (this.#path.length === 0) {
      this.#energy = Math.min(100, this.#energy + 0.15);
      return;
    }
    const runs = this.#running && this.#energy >= 1;
    for (const next of this.#path.splice(0, runs ? 2 : 1)) {
      this.me = { ...next, level: this.me.level };
      this.counts.steps++;
    }
    if (runs) this.#energy -= 0.7;
    else this.#running = false;
    this.#steps = null;
    this.#load();
  }

  /** Someone else opens or closes a door now and then. */
  #swingDoors(): void {
    if (this.#o.random() >= 0.01) return;
    for (const t of this.#land.near(this.me, 10)) {
      if (!t.door || this.#o.random() >= 0.3) continue;
      if (!this.#opened.delete(t.key)) this.#opened.add(t.key);
    }
    this.#build();
  }

  /** Every minute, each skill is one point nearer to what it is as a rule. Not so the prayers. */
  #mend(isMinute: boolean): void {
    const isOn = (prayer: string) => this.scripted.get(prayer) === 1;
    if (isMinute || isOn('prayer7')) this.hp = Math.min(this.level('hitpoints'), this.hp + 1);
    if (!isMinute && !isOn('prayer6')) return;
    for (const [skill, by] of this.#swayed) {
      if (skill !== 'prayer') this.#swayed.set(skill, by - Math.sign(by));
    }
  }

  #fight(): void {
    this.#beings = this.#beings.filter((b) => b.back !== Infinity);
    for (const b of this.#beings) {
      if (b.back > this.tick) continue;
      // Its own script has taken its time before the blow did its harm.
      if (b.isStruck && b.hp <= 0) {
        b.isStruck = false;
        this.#fall(b);
        continue;
      }
      const config = this.#land.creatures.get(b.type)?.config;
      const heals = Number((config && get(config, 'regenrate')) ?? HEAL_TICKS);
      if (b.hp < b.most && this.tick % heals === 0) b.hp++;
      if (b.back > 0)
        Object.assign(b, b.home, {
          back: 0,
          hp: b.most,
          angry: false,
          mode: undefined,
          own: undefined,
        });
      const away = far(b, this.me);
      if (b.goal && !b.angry) {
        // It does not find a way around anything either.
        const isOnTheWay = this.#stepTo(b, b.goal);
        if (!isOnTheWay || (b.x === b.goal.x && b.z === b.goal.z)) b.goal = null;
        continue;
      }
      if (b.foe && this.#meets(b, b.foe)) continue;
      if (/^(none|playerface)$/.test(b.mode ?? '') && !b.angry) continue;
      if (b.mode === 'playerescape' && !b.angry) {
        const to = { x: 2 * b.x - this.me.x, z: 2 * b.z - this.me.z };
        const aim = { x: b.x + Math.sign(to.x - b.x), z: b.z + Math.sign(to.z - b.z) };
        if (away <= SIGHT && far(aim, b.home) <= b.wander + 5) this.#stepTo(b, to);
        continue;
      }
      if (b.rounds && !b.angry) {
        const { rounds } = b;
        const isWanted = this.#job && 'being' in this.#job && this.#job.being === b;
        const to = rounds.stops[rounds.next]!;
        if (isWanted || rounds.at > this.tick) continue;
        b.x += Math.sign(to.x - b.x);
        b.z += Math.sign(to.z - b.z);
        if (b.x !== to.x || b.z !== to.z) continue;
        rounds.next = (rounds.next + 1) % rounds.stops.length;
        rounds.at = this.tick + to.wait;
        continue;
      }
      if (b.fights === 0 && !b.hunts && !b.angry) {
        // Who is talked to, or about to be, stands still.
        const isFree =
          !this.scripted.talksTo(b) &&
          !this.#talk &&
          !this.#window &&
          !(this.#job && 'being' in this.#job && this.#job.being === b);
        if (away <= SIGHT && isFree) this.#stroll(b);
        continue;
      }
      if (b.flees) {
        if (this.#flee(b)) Object.assign(b, { flees: null, angry: false });
        continue;
      }
      if (b.angry && this.#isLost(b)) {
        b.angry = false;
        b.calmUntil = this.tick + 10;
        // Swarms do not follow for long, and do not come back. Whom a script put there stays.
        if (b.until !== Infinity && !b.type) b.back = Infinity;
      }
      const wants =
        b.hunts &&
        away <= b.hunts.range &&
        !this.#isSpared(b.hunts.spares) &&
        this.tick > Math.max(b.calmUntil, b.hunts.joins ? 0 : this.#hitUntil);
      if (wants && !b.angry && (b.hunts!.always || this.combatLevel <= b.fights * 2)) {
        b.angry = true;
        b.mode = b.hunts!.afar ? 'applayer2' : 'opplayer2';
      }
      if (!b.angry) {
        this.#stroll(b);
        continue;
      }
      // It strikes, or else takes a step and then strikes if it can.
      if (!this.#isAt(b)) {
        const next = covers(b, this.me) ? this.#aside(b) : this.#after(b);
        if (next) Object.assign(b, next);
        if (!this.#isAt(b)) continue;
      }
      if (this.#isTaken(b)) b.angry = false;
      else if (this.#assails(b)) return;
    }
  }

  /** The script that it fights with, which may be the usual one, and whether that is from afar. */
  #wayOf(b: Being): { script: string | null; isAfar: boolean } {
    const { near, afar } = this.#ownWays(b);
    const isAfar = afar !== null && (b.mode === 'applayer2' || (!near && b.mode !== 'opplayer2'));
    return { script: isAfar ? afar : near, isAfar };
  }

  /** Whether it can attack from where it is. */
  #isAt(b: Being): boolean {
    if (!this.#wayOf(b).isAfar) return touches(this.#walls, b.level, b, this.me);
    const away = gap(b, this.me);
    return away > 0 && away <= this.#reachOf(b) && this.#seesBeing(b);
  }

  /** It attacks if it is time. True if that was the end of the player. */
  #assails(b: Being): boolean {
    const { script } = this.#wayOf(b);
    if (script) return this.#fightsBy(script, b);
    if (this.tick < b.nextHit) return false;
    b.nextHit = this.tick + (b.type === '' ? 5 : rate(this.#settingOf(b, 'attackrate')));
    this.#hitUntil = this.tick + 8;
    return this.#hurt(b);
  }

  /** Its next step after the character. */
  #after = (b: Being, at: Tile = this.me) =>
    this.#isFixed(b) ? null : chase(this.#walls, b.level, b, at);

  /** Whoever stands on somebody steps to any side. */
  #aside(b: Being) {
    const way = Math.floor(this.#o.random() * 4);
    const { dx, dz } = STEPS[way]!;
    return stepTo(this.#walls, b.level, b, { x: b.x + dx, z: b.z + dz });
  }

  /** Whether the character has got too far from its home for it. */
  #isLost(b: Being): boolean {
    if (b.level !== this.me.level) return true;
    const [dx, dz] = [Math.abs(this.me.x - b.home.x), Math.abs(this.me.z - b.home.z)];
    const most = b.follows + (this.#wayOf(b).isAfar ? this.#reachOf(b) : 1);
    return Math.max(dx, dz) > most || (dx === most && dz === most);
  }

  /** Whoever is attacked fights back, or runs away if that is too far off for it. */
  #provoke(b: Being): void {
    if (b.fights === 0 || !this.#o.danger || b.flees || this.scripted.isPatient(b.type)) return;
    if (!b.angry) {
      // It takes half its time before it hits for the first time.
      const next = this.tick + Math.floor(rate(this.#settingOf(b, 'attackrate')) / 2);
      if (b.type !== '') b.nextHit = Math.max(b.nextHit, next);
      const usual = this.scripted.find('ai_queue1', b.type, null);
      const isShy = usual && this.#land.library.source(usual).includes('retaliate_ap');
      b.mode = isShy ? 'applayer2' : 'opplayer2';
    } else if (b.type !== '' && b.nextHit + CALM_TICKS <= this.tick) {
      // Whoever has not come to a blow for long is put off by one like the first time.
      b.nextHit = this.tick + Math.floor(rate(this.#settingOf(b, 'attackrate')) / 2);
    }
    b.angry = true;
    (b.own ??= new Map()).set('npc_aggressive_player', 'player');
    const retreat = Number(this.#settingOf(b, 'retreat') ?? -1);
    if (b.hp <= retreat || this.#isLost(b)) b.flees = { stuck: 0 };
  }

  /** One step away from the character. True if it has done with that. */
  #flee(b: Being): boolean {
    if (far(b, this.me) > ESCAPED || b.level !== this.me.level) return true;
    const isFar = (at: Tile) => far(at, b.home) > b.follows;
    if (isFar(b) && isFar(this.me)) return true;
    const [dx, dz] = [this.me.x >= b.x ? -1 : 1, this.me.z >= b.z ? -1 : 1];
    const to = [[dx, dz] as const, [dx, 0] as const, [0, dz] as const]
      .map(([sx, sz]) => ({ x: b.x + sx, z: b.z + sz }))
      .find((t) => !isFar(t) && stepTo(this.#walls, b.level, b, t));
    const next = to && stepTo(this.#walls, b.level, b, to);
    if (next) Object.assign(b, next);
    return !next && ++b.flees!.stuck >= STUCK_TICKS;
  }

  /** Whether nothing hides a creature from the character. The game looks from the player. */
  #seesBeing(b: Being): boolean {
    return this.#sees(this.me, { ...nearestOf(b, this.me), level: b.level });
  }

  /** Characters fight one another as well. False if it has nothing to do with the other one. */
  #meets(b: Being, foe: Actor): boolean {
    const other = this.#beings.find((o) => o === foe);
    const script = this.scripted.find(
      `ai_${b.mode}`,
      b.type,
      this.#land.creatures.get(b.type)?.category,
    );
    if (!other || other.back > this.tick || other.hp <= 0 || !script) {
      Object.assign(b, { mode: undefined, foe: undefined });
      return false;
    }
    const at = { ...nearestOf(other, b), level: b.level };
    const away = gap(b, at);
    const isThere = b.mode!.startsWith('ap')
      ? away > 0 &&
        away <= this.#reachOf(b) &&
        this.#sees(at, { ...nearestOf(b, at), level: b.level })
      : touches(this.#walls, b.level, b, at);
    if (isThere) this.scripted.meet(b, script, other);
    else {
      const next = away === 0 ? this.#aside(b) : this.#after(b, at);
      if (next) Object.assign(b, next);
    }
    return true;
  }

  /** Its own scripts for a fight, side by side and from afar. */
  #ownWays({ type }: Being): { near: string | null; afar: string | null } {
    const find = (on: string) =>
      type ? this.scripted.find(on, type, this.#land.creatures.get(type)?.category) : null;
    return { near: find('ai_opplayer2'), afar: find('ai_applayer2') };
  }

  /** How far away it can fight. */
  #reachOf({ type }: Being): number {
    const creature = this.#land.creatures.get(type);
    return creature ? attackRange(creature) : 1;
  }

  /** It attacks as its own script says. True if that was the end of the player. */
  #fightsBy(script: string, b: Being): boolean {
    const { deaths } = this;
    if (this.scripted.fight(b, script)) {
      this.#hitBy = { being: b, at: this.tick };
      this.#hitUntil = this.tick + 8;
      if (deaths === this.deaths) this.#turnOn(b);
    }
    return deaths < this.deaths;
  }

  /** Whether something of this kind is worn, for which some leave the character alone. */
  #isSpared = (kind: string | null): boolean =>
    kind !== null &&
    this.worn.some((name) => this.#land.itemParam(this.#land.item(name).key, 'category') === kind);

  /** Whether somebody else is at the character, where only one may be. */
  #isTaken(b: Being): boolean {
    // Whoever only comes to talk does not wait for the end of a fight.
    if (b.fights === 0) return false;
    const { being, at } = this.#hitBy ?? {};
    const isOther = being && being !== b && being.back <= this.tick;
    return Boolean(isOther && at! + 8 > this.tick && !this.#land.multi.has(zoneOf(b)));
  }

  /** Some, such as archers at their posts, never leave their tile. */
  #isFixed = ({ type }: Being): boolean => {
    const config = this.#land.creatures.get(type)?.config;
    return config !== undefined && get(config, 'moverestrict') === 'nomove';
  };

  /** One step towards a place, which does not lead around anything. False if there is none. */
  #stepTo(b: Being, goal: Tile): boolean {
    if (this.#isFixed(b) || (b.held ?? 0) > this.tick) return false;
    const to = stepTo(this.#walls, b.level, b, goal, (next) => covers(next, this.me));
    if (to) Object.assign(b, { x: to.x, z: to.z });
    return to !== null;
  }

  /** When it is there again: those that belong on the map come back. */
  #backOf(b: Being): number {
    if (b.until !== Infinity) return Infinity;
    const config = this.#land.creatures.get(b.type)?.config;
    return this.tick + Number((config && get(config, 'respawnrate')) ?? 100);
  }

  /** Somebody else makes a creature go somewhere, if it is near and not busy. */
  call(name: string, to: Spot): void {
    const being = this.#beings.find((b) => b.name === name && b.back <= this.tick && !b.angry);
    if (being) being.goal = to;
  }

  /**
   * Now and then it sets out for a place around its home, and goes as far as it gets. If it has
   * not come from the spot for long, it is put back home.
   */
  #stroll(b: Being): void {
    const { random } = this.#o;
    const some = () => Math.round(random() * 2 * b.wander) - b.wander;
    if (random() < 1 / 8) b.aim = { x: b.home.x + some(), z: b.home.z + some() };
    b.still = (b.still ?? 0) + 1;
    if (b.aim && this.#stepTo(b, b.aim)) b.still = 0;
    else b.aim = null;
    if (b.still > STILL_TICKS) Object.assign(b, b.home, { still: 0 });
  }

  /** Poison hurts every 30 ticks, less and less, as in the game's own script. */
  poison(severity: number): void {
    if (severity === 0 || this.#poison < 0) return;
    if (this.#poison === 0) {
      this.#say('You have been poisoned!');
      this.#poisonAt = this.tick + POISON_TICKS;
    }
    this.#poison = Math.max(this.#poison, severity);
  }

  #ail(): void {
    if (this.#poison === 0 || this.tick < this.#poisonAt) return;
    this.#poisonAt = this.tick + POISON_TICKS;
    if (this.#poison < 0) {
      this.#poison++;
      return;
    }
    const hit = Math.floor((this.#poison + 4) / 5);
    this.#poison--;
    this.hp -= hit;
    this.damage['Poison'] = (this.damage['Poison'] ?? 0) + hit;
    if (this.hp <= 0) this.die();
  }

  /** What a level counts for in a fight with the prayer that raises it, as `player_combat_stat`. */
  #prayedFor(skill: string, level: number): number {
    const i = RAISED_BY[skill]?.findIndex((key) => this.scripted.get(key) === 1) ?? -1;
    return i < 0 ? level : Math.floor((level * RAISES[i]!) / 100);
  }

  /** What the levels and the things worn are worth in a fight. */
  get #fighter(): Fighter {
    return {
      level: (skill) => this.#prayedFor(skill, this.levelNow(skill)),
      bonus: (name) =>
        this.worn.reduce((sum, item) => sum + Number(this.#settingOfItem(item, name) ?? 0), 0),
      way: this.#way,
    };
  }

  /** The ways of fighting with what is in hand, by their buttons. */
  get #ways(): readonly Way[] {
    const held = this.worn.find((name) => this.#wearpos(name) === 'righthand');
    return (held && this.#land.wearables[held]?.ways) || UNARMED;
  }

  get #way(): Way {
    return this.#ways[this.#style]!;
  }

  get #holdsStaff(): boolean {
    return this.worn.some((name) => this.#land.wearables[name]?.isStaff);
  }

  /** What is cast at whoever is only attacked, if anything is. */
  get #autocast(): Aimed | undefined {
    return (this.#holdsStaff && this.#auto.isOn && this.#auto.spell) || undefined;
  }

  /** The buttons for casting by itself, as auto_cast.rs2 has them. False if it is none of them. */
  #setsAutocast(component: number): boolean {
    const { autocast, aimed } = this.#land;
    if (!autocast || !this.#holdsStaff) return false;
    if (this.#auto.isChoosing) {
      const spell = aimed.find((a) => a.choice === component);
      if (component === autocast.cancel) this.#auto = NO_AUTOCAST;
      else if (!spell) return false;
      else if (this.level('magic') < spell.level) {
        this.#say('Your Magic level is not high enough for this spell.');
      } else if (this.#hasRunes(spell)) {
        this.#auto = { spell, isOn: false, isChoosing: false };
      }
      return true;
    }
    if (component === autocast.choose) this.#auto = { ...NO_AUTOCAST, isChoosing: true };
    else if (component !== autocast.toggle) return false;
    else if (!this.#auto.spell) this.#say('You need to choose a spell first.');
    else {
      this.#leave();
      this.#auto = { ...this.#auto, isOn: !this.#auto.isOn };
    }
    return true;
  }

  /** What the tab for fighting shows. */
  #combatTab(styles: Button[]): Pick<OpenWindow, 'component' | 'buttons' | 'text'> {
    const { autocast, aimed } = this.#land;
    if (!autocast || !this.#holdsStaff) return { component: 5855, buttons: styles, text: [] };
    const press = (component: number, text = ''): Button => {
      return { component, kind: 'press', text, sets: null };
    };
    if (this.#auto.isChoosing) {
      const all = aimed.flatMap(({ choice }) => (choice === null ? [] : [press(choice)]));
      const buttons = [...all, press(autocast.cancel, 'cancel')];
      return { component: CHOICE_WINDOW, buttons, text: ['cancel'] };
    }
    const { isOn, spell } = this.#auto;
    const toggle: Button = {
      ...{ component: autocast.toggle, kind: 'select', text: '', sets: null },
      ...(isOn && { on: true }),
    };
    const text = [spell?.spell ?? '(none set)'];
    return { component: 328, buttons: [...styles, toggle, press(autocast.choose)], text };
  }

  /** Ticks from one blow of the character to the next. */
  get #rate(): number {
    const rates = this.worn.map((name) => this.#settingOfItem(name, 'attackrate'));
    return rate(rates.find((each) => each !== undefined));
  }

  #settingOfItem = (name: string, setting: string) =>
    this.#land.itemParam(this.#land.item(name).key, setting);

  #settingOf(b: Being, setting: string): string | undefined {
    const config = this.#land.creatures.get(b.type)?.config;
    return config && param(config, setting);
  }

  /** Whether an attack of a creature hits, by its usual way of fighting or by another. */
  #isHitBy(b: Being, style?: Style): boolean {
    const config = this.#land.creatures.get(b.type)?.config;
    return this.#o.random() < (config ? chanceOfBeast(config, this.#fighter, style) : 0.5);
  }

  /** A prayer keeps off all that is done in one way of fighting, as `check_protect_prayer` has it. */
  #isWardedOff(b: Being, style?: Style): boolean {
    const config = this.#land.creatures.get(b.type)?.config;
    const by = style ?? (config && usualStyle(config));
    const against = by === 'magic' ? 'prayer12' : by === 'range' ? 'prayer13' : 'prayer14';
    return config !== undefined && this.scripted.get(against) === 1;
  }

  /** A creature attacks, and may miss. True if it was the end. */
  #hurt(b: Being, most = b.hit, style?: Style): boolean {
    this.#hitBy = { being: b, at: this.tick };
    const isHit = this.#isHitBy(b, style) && !this.#isWardedOff(b, style);
    // Little is known of those from random events.
    const least = b.type === '' ? 1 : 0;
    const hit = isHit ? least + Math.floor(this.#o.random() * (most + 1 - least)) : 0;
    this.hp -= hit;
    this.damage[b.name] = (this.damage[b.name] ?? 0) + hit;
    if (this.hp <= 0) {
      this.die();
      return true;
    }
    if (isHit) this.poison(b.poison);
    // To be hit puts it off its own blow.
    if (this.#nextBlow < this.tick) this.#nextBlow = this.tick + Math.floor(this.#rate / 2);
    this.#turnOn(b);
    return false;
  }

  /** The character turns on whoever hits it, unless it walks or has set out to do something. */
  #turnOn(b: Being): void {
    if (!this.#strikesBack || this.#path.length > 0 || this.#job || this.scripted.isGoingOn) return;
    this.#job = { being: b, option: 'Attack' };
  }

  #mishap(): void {
    const { random } = this.#o;
    if (this.tick - this.#mishapAt < 300 || random() > 0.01 || this.#window) return;
    // Not all of them can happen at any time, so try a few.
    for (let i = 0; i < 4; i++) {
      if (this.befall(mishaps[Math.floor(random() * mishaps.length)]!)) return;
    }
  }

  #count(what: keyof Game['events'], mishap: Mishap): void {
    this.events[what][mishap] = (this.events[what][mishap] ?? 0) + 1;
  }

  /** Let a random event happen. False if it cannot, here and now. */
  befall(mishap: Mishap): boolean {
    if (this.#taken || this.#sails || !this.#begin(mishap)) return false;
    this.#mishapAt = this.tick;
    this.#count('came', mishap);
    return true;
  }

  #begin(mishap: Mishap): boolean {
    const { x, z, level } = this.me;
    const until = this.tick + 1000;
    const add = (b: { name: string; options: string[] } & Partial<Being>) => {
      const near = { x: x + 1, z, level, hp: 255, wander: 3, until };
      this.#beings.push(this.#being({ ...near, angry: true, ...b }));
    };
    const job = this.#job;
    const doing = job && this.#path.length === 0 ? job : null;
    const holds = (name: RegExp) => this.bag.find((b) => name.test(b.name));
    switch (mishap) {
      case 'Genie':
        add({ name: mishap, options: ['Talk-to'], nextHit: Infinity });
        return true;
      case 'Swarm':
        add({ name: mishap, options: ['Attack'], follows: 3 });
        return true;
      case 'Guardian': {
        const tier = GUARDIANS.findIndex(
          (_, i) => this.combatLevel <= [10, 20, 40, 60, 90, 126][i]!,
        );
        const fights = GUARDIANS[tier]!;
        const follows = 5;
        add({
          ...{ name: 'Rock Golem', options: ['Attack'], kind: 413 + tier },
          ...{ fights, hp: fights * 3, follows },
        });
        return true;
      }
      case 'Strange plant': {
        const [kind] = kinds.plant.ids;
        add({ name: mishap, options: ['Pick'], kind, poison: 10, angry: false, wander: 0 });
        return true;
      }
      case 'Strange box':
        if (this.has(mishap) > 0 || !this.give(mishap)) return false;
        this.#boxAt = this.tick;
        this.#leave();
        this.#talk = { text: 'You have been given a Mysterious box!', choices: [] };
        return true;
      case 'Mime':
      case 'Maze': {
        const from = { ...this.me };
        this.#leave();
        this.#jump(mishap === 'Mime' ? MIME : MAZE_STARTS[Math.floor(this.#o.random() * 4)]!);
        this.#taken = { by: mishap, from, right: 0 };
        this.#talk = { text: "Then you'll be returned to where you were.", choices: [] };
        if (mishap === 'Mime') {
          const at = { x: MIME.x + 3, z: MIME.z, level: 0 };
          const [kind] = kinds.mime.ids;
          add({ ...at, name: mishap, options: [], kind, angry: false, wander: 0, until: Infinity });
        }
        return true;
      }
      case 'Lost head': {
        // It comes off while the tool is in use.
        if (!doing || !['Mine', 'Chop down'].includes(doing.option)) return false;
        const tool = holds(doing.option === 'Mine' ? /^Bronze pickaxe$/ : /^Bronze axe$/);
        if (!tool) return false;
        const part = tool.name === 'Bronze axe' ? 'Axe' : 'Pickaxe';
        tool.name = `${part} handle`;
        this.drop(`${part} head`);
        this.#job = null;
        return true;
      }
      case 'Gas':
        if (!doing || !('thing' in doing) || doing.option !== 'Mine') return false;
        this.#gas.set(doing.thing.key, { until: this.tick + TRAP_TICKS, rolls: 0 });
        return true;
      case 'Ent': {
        if (!doing || !('thing' in doing) || doing.option !== 'Chop down') return false;
        const { thing } = doing;
        this.#empty.set(thing.key, this.tick + TRAP_TICKS);
        add({
          ...{ x: thing.x, z: thing.z, name: thing.type.name!, options: ['Chop down'] },
          ...{ kind: kinds.ent.ids[0]!, angry: false, wander: 0, until: this.tick + TRAP_TICKS },
        });
        // The character chops on by itself.
        this.#job = { being: this.#beings.at(-1)!, option: 'Chop down' };
        return true;
      }
      case 'Whirlpool': {
        if (!doing || !('being' in doing) || doing.option !== 'Net') return false;
        const spot = doing.being;
        spot.back = this.tick + TRAP_TICKS;
        const { name, options } = spot;
        const kind = kinds.whirlpool.ids[1]!;
        add({
          ...{ x: spot.x, z: spot.z, name, options, kind, angry: false, wander: 0 },
          until: this.tick + TRAP_TICKS,
        });
        this.#job = null;
        return true;
      }
      case 'Big fish': {
        const net = holds(/fishing net$/i);
        const lands = [2, 3, 1].flatMap((n) => [
          { x: x + n, z },
          { x: x - n, z },
          { x, z: z + n },
          { x, z: z - n },
        ]);
        const to = lands.find((t) => this.#stepsTo(t) !== null);
        if (!net || !to || !doing || doing.option !== 'Net') return false;
        this.#take(net.name, 1);
        this.drop(net.name, 1, { ...to, level });
        return true;
      }
    }
  }

  /** What random events do as time goes by. */
  #events(): void {
    for (const b of this.#beings) {
      if (this.tick > b.until) b.back = Infinity;
      if (b.name === 'Genie' && b.back <= this.tick && this.tick - b.since >= VISIT_TICKS) {
        b.back = Infinity;
        this.#count('harmed', 'Genie');
      }
      if (b.kind !== kinds.plant.ids[0] || this.tick - b.since < 2 * PLANT_TICKS) continue;
      Object.assign(b, { kind: b.kind + 1, options: ['Attack'], angry: true, wander: 3 });
      // It gets no farther than three tiles, and dies if nobody is there.
      if (far(b, this.me) <= PLANT_REACH) this.#count('harmed', 'Strange plant');
      else b.back = Infinity;
    }
    if (this.has('Strange box') > 0 && this.tick - this.#boxAt >= BOX_TICKS) {
      this.#boxAt = this.tick;
      this.give('Strange box');
      this.#count('harmed', 'Strange box');
    }
    if (this.#taken?.by !== 'Mime') return;
    const mime = this.#beings.find((b) => b.kind === kinds.mime.ids[0]);
    if (!mime) return;
    const now = this.tick % 32;
    if (now === 0 && this.#talk?.choices.length) this.#talk = null;
    if (now === 2) mime.animation = mimicry[Math.floor(this.#o.random() * mimicry.length)]!;
    if (now === 5) [mime.rolls, mime.animation] = [mime.animation!, null];
    if (now === 8) {
      mime.animation = 858;
      this.#talk = { text: '', choices: MIMED };
    }
    if (now === 10) mime.animation = null;
  }

  #mimic(option: number): void {
    const taken = this.#taken!;
    const mime = this.#beings.find((b) => b.kind === kinds.mime.ids[0])!;
    if (mimicry[option - 1] === mime.rolls) taken.right++;
    else {
      taken.right = 0;
      this.#count('harmed', 'Mime');
    }
    if (taken.right === 4) this.#return();
  }

  /** The random event lets go of the character. */
  #return(): void {
    const { by, from } = this.#taken!;
    this.#taken = null;
    this.#count('solved', by);
    this.#jump(from);
  }

  #ask(): void {
    const { random } = this.#o;
    const some = <T>(all: T[]) =>
      all.map((v) => [random(), v] as const).sort((a, b) => a[0] - b[0]);
    const shapes = some(Object.keys(cubeParts)).map(([, v]) => v);
    const colours = some(COLOURS).map(([, v]) => v);
    const right = Math.floor(random() * 3);
    this.#question = {
      text:
        random() < 0.5
          ? `What colour is the ${shapes[right]}?`
          : `Which shape is ${colours[right]}?`,
      models: colours.map((c, i) => cubeParts[shapes[i]!]![COLOURS.indexOf(c)]!),
      right,
    };
    this.#window = 'box';
  }

  #answer(button: number): void {
    this.#window = null;
    if (button === this.#question.right) {
      this.#take('Strange box', 1);
      if (this.has('Strange box') > 0) return;
      this.give('Coins', 80);
      this.#count('solved', 'Strange box');
    } else {
      this.give('Strange box');
      this.#count('harmed', 'Strange box');
    }
  }

  /** One more go at a trap. True if it was one too many. */
  #sprung(mishap: Mishap, trap: { rolls: number }): boolean {
    this.#busy = true;
    if (this.tick % 4 !== 0 || ++trap.rolls < TRAP_ROLLS) return false;
    this.#job = null;
    trap.rolls = 0;
    this.#count('harmed', mishap);
    return true;
  }

  #break(tool: RegExp, broken: string | null): void {
    const it = this.bag.find((b) => tool.test(b.name));
    if (it && broken) it.name = broken;
    else if (it) this.#take(it.name, 1);
  }

  // What the character is busy with

  #pickUp(it: Slot & { id: string }): void {
    if (this.give(it.name, it.count, it.key)) this.#clear(it);
  }

  /** What lies there is gone, for a while if it belongs there. */
  #clear(it: { id: string }): void {
    const i = this.loot.findIndex((g) => g.id === it.id);
    if (i >= 0) this.loot.splice(i, 1);
    else this.#gone.set(it.id, this.tick + RETURN_TICKS);
  }

  /** Something on the ground, as the scripts have it. */
  #onGround(it: Spot & Slot & { id: string }): NonNullable<About['obj']> {
    const [take, clear] = [() => this.#pickUp(it), () => this.#clear(it)];
    return { key: this.#keyOf(it), count: it.count, at: it, take, clear };
  }

  #work(job: Job): void {
    if ('loot' in job) {
      this.#job = null;
      const it = this.#lying().find((g) => g.id === job.loot);
      if (!it) return;
      const obj = this.#onGround(it);
      if (!this.#scripts(this.scripted.find('opobj3', obj.key), { obj })) obj.take();
      return;
    }
    if ('being' in job) this.#meet(job);
    else if (job.item !== undefined) {
      this.#job = null;
      const { type } = job.thing;
      const used = this.bag.find((b) => b.name === job.item);
      if (!used) return;
      const script = this.#usedOn(type);
      const usedSlot = this.bag.indexOf(used);
      const about = { loc: job.thing, used: this.#keyOf(used), usedSlot };
      const at = this.#land.station(job.thing);
      // Cooking is cooking, although quests know some of what is cooked. The scripts have to say what
      // comes of it if it could be one thing or another, unless a window asks which it is to be.
      const uses = (r: Recipe) => r.how.use.some(([a, b]) => a === job.item && b === null);
      const made = this.#land.recipes.filter((r) => at && r.stations?.includes(at) && uses(r));
      const products = new Set(made.map((r) => r.product)).size;
      const isAsked =
        products > 1 &&
        (/^(anvil|furnace)$/.test(at ?? '') || made.every(({ how }) => how.buttons ?? how.choice));
      if (products !== 1 && !isAsked && this.#scripts(script, about, products > 1)) return;
      const isSimple = !isAsked && made.length > 0 && made.every(isOneByOne);
      if (isSimple && this.#scripts(script, about, true)) return;
      if (at === undefined && this.#scripts(script, about, true)) return;
      this.#offer(job.item, null, at ?? '');
    } else this.#use(job.thing, job.option);
  }

  #visitShop(b: Being, [stock, pays, asks, delta, title]: string[] = []): void {
    const at = (s: Spot) => spotKey(s) === spotKey(b.home);
    const own =
      stock && pays && asks && delta && title ? { stock, pays, asks, delta, title } : null;
    this.#shop =
      (own && this.#land.shopAsOpened(own)) ??
      this.#land.shops.find((p) => p.spots.some(at)) ??
      null;
    if (this.#shop) this.#window = 'shop';
  }

  /** What the scripts make of the end of a creature. It is there until they take it away. */
  #fall(b: Being): void {
    const category = this.#land.creatures.get(b.type)?.category;
    const usual = this.#land.library.has('ai_queue3,_') ? 'ai_queue3,_' : null;
    const script = b.type && (this.scripted.find('ai_queue3', b.type, category) ?? usual);
    b.hp = 0;
    if (script) return this.scripted.atOnce(script, { npc: b });
    this.drop('Bones', 1, b);
    this.#bury(b);
  }

  #bury(b: Being): void {
    if (b.back > this.tick) return;
    b.hp = 0;
    delete b.cursed;
    delete b.held;
    b.back = b.fights > 0 ? this.#backOf(b) : Infinity;
    if (this.#job && 'being' in this.#job && this.#job.being === b) this.#job = null;
    this.counts.kills++;
  }

  /** How likely the character is to hit a creature, and how hard. */
  #blowAt(b: Being, how?: 'melee' | 'range' | 'magic'): { chance: number; most: number } {
    const nothing = { name: b.type, file: '', lines: [] };
    return blow(this.#fighter, this.#land.creatures.get(b.type)?.config ?? nothing, how);
  }

  /** What an attack of the character comes to, which may miss. */
  #damage(b: Being, how: 'melee' | 'range' | 'magic', spell?: Aimed): number {
    const { chance, most } = this.#blowAt(b, how);
    if (this.#o.random() >= chance) return 0;
    const kind = how === 'range' ? 'ranged' : how;
    return this.scripted.damage(b, kind, spell?.most ?? most, spell?.number);
  }

  /** Hurt a creature. Returns by how much. */
  #strike(b: Being, damage: number): number {
    const before = b.hp;
    if (before <= 0) return 0;
    const own = b.type && this.scripted.find('ai_queue2', b.type);
    if (own) this.scripted.react(own, b, damage);
    else b.hp -= damage;
    b.isStruck = b.hp === before;
    if (b.hp <= 0) this.#fall(b);
    return Math.max(0, before - Math.max(0, b.hp));
  }

  /** From how far something can be done to a character. */
  #reach(job: Job): number {
    if (!('being' in job) || job.option !== 'Attack') return 1;
    if (job.spell ?? this.#autocast) return SPELL_RANGE;
    return this.#bow ? Number(this.#settingOfItem(this.#bow, 'attackrange') ?? BOW_RANGE) : 1;
  }

  /** Whether a job that is done from afar can be done from here, or else it takes another step. */
  #isInReach(job: Job): boolean {
    if (!('being' in job)) return false;
    const [away, reach] = [gap(job.being, this.me), this.#reach(job)];
    return reach > 1 && away > 0 && away <= reach && this.#seesBeing(job.being);
  }

  /** An arrow flies at a creature, and mostly lies under it afterwards. */
  #shoot(b: Being): void {
    const arrow = this.#arrows;
    const level = (name: string) => Number(this.#settingOfItem(name, 'levelrequire') ?? 0);
    const refusal = !arrow
      ? 'There is no ammo left in your quiver.'
      : level(arrow) > level(this.#bow!)
        ? "Your bow isn't powerful enough for those arrows."
        : null;
    if (!arrow || refusal) {
      this.#say(refusal!);
      this.#job = null;
      return;
    }
    // Rapid shooting saves a tick.
    this.#nextBlow = this.tick + this.#rate - Number(this.#way.trains === 'speed');
    const left = this.#wornCount(arrow) - 1;
    if (left > 0) this.#quiver.set(arrow, left);
    else this.worn.splice(this.worn.indexOf(arrow), 1);
    if (this.#o.random() < ARROWS_KEPT) this.drop(arrow, 1, b);
    const hit = this.#strike(b, this.#damage(b, 'range'));
    // Shooting from further off teaches defence with half of it.
    const isLong = this.#way.trains === 'defence';
    this.gain('ranged', (isLong ? 2 : 4) * hit);
    if (isLong) this.gain('defence', 2 * hit);
    this.gain('hitpoints', 1.33 * hit);
  }

  /** Why a creature takes no curse now, as player_magic.rs2 has it. */
  #isImmune(b: Being, { lowers, holds, spell }: Aimed): string | null {
    const held = b.held ?? -Infinity;
    if (holds > 0 && held > this.tick) return 'Your target is already held by a magical force.';
    if (holds > 0 && held + 5 > this.tick) return 'Your target is currently immune to that spell.';
    if (!lowers || (b.cursed?.get(lowers.skill) ?? 0) <= this.tick) return null;
    const how = /confuse|weaken/i.test(spell) ? 'lowered' : 'weakened';
    return `Your foe's ${lowers.skill} has already been ${how}.`;
  }

  /** What a spell does to a creature besides hurting it. */
  #curse(b: Being, { lowers, holds }: Aimed): void {
    if (holds > 0) b.held = this.tick + holds + 1;
    if (!lowers) return;
    const config = this.#land.creatures.get(b.type)?.config;
    const level = Number((config && get(config, lowers.skill)) ?? 1);
    const points = Math.min(level, 1 + Math.floor((level * lowers.percent) / 100));
    // Every creature gets a point back at each hundredth tick.
    const whole = (Math.floor(this.tick / REGAIN_TICKS) + points) * REGAIN_TICKS;
    (b.cursed ??= new Map()).set(lowers.skill, whole);
  }

  /** Cast a spell at a character: once, or again and again if the game does that by itself. */
  #bewitch(b: Being, spell: Aimed): void {
    this.#job = null;
    const immune = this.#isImmune(b, spell);
    if (immune) return this.#say(immune);
    if (!this.#pay(spell)) {
      if (this.#auto.spell === spell) this.#auto = NO_AUTOCAST;
      return;
    }
    // Curses do not go on by themselves, nor does what cannot be chosen for that.
    if (this.#autocast && spell.choice !== null) this.#job = { being: b, option: 'Attack' };
    this.#nextBlow = this.tick + SPELL_TICKS;
    this.gain('magic', spell.xp);
    if (spell.most === null) {
      if (this.#o.random() < this.#blowAt(b, 'magic').chance) this.#curse(b, spell);
      return;
    }
    const hit = this.#strike(b, this.#damage(b, 'magic', spell));
    const isDefensive = this.#way.trains === 'defence';
    this.gain('magic', (isDefensive ? 1.33 : 2) * hit);
    if (isDefensive) this.gain('defence', hit);
    this.gain('hitpoints', 1.33 * hit);
  }

  #meet(job: Extract<Job, { being: Being }>): void {
    const { being: b, option, item } = job;
    const spell = job.spell ?? (option === 'Attack' ? this.#autocast : undefined);
    if (b.back > this.tick) this.#job = null;
    if (b.back > this.tick) return;
    const isFight = option === 'Attack' && item === undefined;
    const isBeside = isFight ? touches(this.#walls, b.level, b, this.me) : gap(b, this.me) <= 1;
    const isNear = isBeside || this.#isInReach(job) || this.#isWithinHail(b, option);
    if (!isNear) return;
    if (item !== undefined) {
      this.#job = null;
      const used = this.bag.find((q) => q.name === item);
      const category = this.#land.creatures.get(b.type)?.category;
      const script = this.scripted.find('opnpcu', b.type, category);
      const usedSlot = this.bag.findIndex((q) => q === used);
      const about = { npc: b, used: used ? this.#keyOf(used) : null, usedSlot };
      if (!this.#scripts(script, about, true)) this.#say('Nothing interesting happens.');
      return;
    }
    if (isFight) {
      this.#busy = true;
      // Some have a fight of their own under another number, in which they do not hit back.
      const config = this.#land.creatures.get(b.type)?.config;
      const n = (config && this.#land.entry(config, 'Attack', 'op')) ?? 2;
      const own = this.scripted.find(`opnpc${n}`, b.type);
      if (own && !job.spell) {
        // Some may only be fought at the right time.
        this.scripted.fights = false;
        this.scripted.atOnce(own, { npc: b });
        if (!this.scripted.fights) {
          this.#job = null;
          return;
        }
      }
      const isUsual = b.type !== '' && n === 2;
      const stops = isUsual && !this.scripted.mayAttack(b, spell !== undefined);
      if (stops || this.#isTaken(b)) {
        if (!stops) this.#say("I'm already under attack!");
        this.#job = null;
        return;
      }
      if (this.tick < this.#nextBlow) return;
      if (n === 2) this.#provoke(b);
      if (spell) return this.#bewitch(b, spell);
      if (this.#bow) return this.#shoot(b);
      this.#nextBlow = this.tick + this.#rate;
      const hit = this.#strike(b, this.#damage(b, 'melee'));
      const { trains } = this.#way;
      if (trains === 'shared') for (const skill of SHARED) this.gain(skill, 1.33 * hit);
      else this.gain(trains, 4 * hit);
      this.gain('hitpoints', 1.33 * hit);
      return;
    }
    if ((kinds.ent.ids as readonly number[]).includes(b.kind)) {
      if (this.#sprung('Ent', b)) this.#break(/^Bronze axe$/, 'Broken axe');
      return;
    }
    if ((kinds.whirlpool.ids as readonly number[]).includes(b.kind)) {
      if (this.#sprung('Whirlpool', b)) this.#break(/fishing net$/i, null);
      return;
    }
    if (option === 'Pick' && b.name === 'Strange plant') {
      this.#job = null;
      if (this.tick - b.since < PLANT_TICKS) {
        this.#say("The fruit isn't ready to be picked yet...");
      } else if (this.give('Strange fruit')) {
        b.back = Infinity;
        this.#count('solved', 'Strange plant');
      }
      return;
    }
    if (/^(Trade|Buy)$/.test(option)) {
      this.#job = null;
      this.#visitShop(b);
      return;
    }
    if (option === 'Bank') {
      this.#job = null;
      this.#window = 'bank';
      this.#asNotes = false;
      return;
    }
    const links = b.crew.filter((l) => this.#mayUse(l));
    const script = b.type ? this.#scriptFor('npc', b.type, option) : null;
    // The talk about a trip below only stands in for the script, in which a clue comes first.
    const isAsked = links.length === 0 || this.bag.some((it) => isClueScroll(it.name));
    if (isAsked && this.#scripts(script, { npc: b })) return;
    const caught = this.#resource({ ...b, id: '', steps: 0 }, option);
    if (caught) return this.#gather(caught, null);
    this.#job = null;
    if (b.name === 'Genie') {
      b.back = Infinity;
      this.give('Lamp');
      this.#count('solved', 'Genie');
    }
    if (links.length === 0 && this.#scripts(script, { npc: b }, true)) return;
    const text = links.length > 0 ? 'Do you want to go on a trip?' : 'Good day to you.';
    this.#talk = { text, choices: [], ...(links.length > 0 && { links, given: 0 }) };
  }

  /** Whether the quests are done for it, and no arms are carried where that is forbidden. */
  #mayUse({ quests, unarmed }: Link): boolean {
    const has = [...this.bag.map((b) => b.name), ...this.worn];
    return (
      (quests?.every((q) => this.scripted.quests.done.includes(q)) ?? true) &&
      !(unarmed && has.some((name) => this.#land.arms.has(name)))
    );
  }

  /** What a click gives. A net brings up any fish that the level allows. */
  #resource(seen: Entity & { kind?: number }, option: string): Resource | undefined {
    const [first, ...others] = resources
      .filter((r) => r.option === option && gives(r, seen as Scenery))
      .sort((a, b) => a.level - b.level);
    const possible = others.filter((r) => this.level(r.skill) >= r.level);
    return possible.length === 0 || this.#o.random() < 0.5
      ? first
      : possible[Math.floor(this.#o.random() * possible.length)];
  }

  #use(t: Thing, option: string): void {
    const gas = this.#gas.get(t.key);
    if (gas && gas.until > this.tick) {
      if (!this.#sprung('Gas', gas)) return;
      this.#break(/^Bronze pickaxe$/, 'Broken pickaxe');
      this.hp -= 10;
      if (this.hp <= 0) this.die();
      return;
    }
    if (this.#taken?.by === 'Maze' && option === 'Touch') return this.#return();
    if (option === 'Mine' && (this.#empty.get(t.key) ?? 0) > this.tick) {
      this.#job = null;
      return this.#say('There is no ore currently available in this rock.');
    }
    const key = this.#isOpen(t) && t.next ? t.next.key : t.type.key;
    const script = this.#scriptFor('loc', key, option);
    const at = this.#land.station(t);
    const makes = this.#land.recipes.filter(
      (r) => at !== undefined && r.stations?.includes(at) && r.how.option === option,
    );
    const resource = this.#resource(this.#seenThing(t), option);
    // Rocks and trees that some quest knows are still only rocks and trees.
    if (resource && ['Mine', 'Chop down'].includes(option)) return this.#gather(resource, t);
    if (makes.length === 0 && this.#scripts(script, { loc: t })) return;
    if (resource) return this.#gather(resource, t);
    this.#job = null;
    if (makes.length > 0) {
      this.#talk = {
        ...{ text: 'What would you like to make?', choices: [] },
        makes: { recipes: makes, at: at! },
      };
      return;
    }
    // On a course the script says who gets across, and counts the lap.
    if (obstacleKeys.has(t.type.key) && this.#scripts(script, { loc: t }, true)) return;
    const links = this.#land.links(t, option, this.me).filter((l) => this.#mayUse(l));
    const [link] = links;
    if (link && link.answers.length > 0) {
      this.#talk = { text: 'Can I come through this gate?', choices: [], links, given: 0 };
    } else if (link?.risky && this.#scripts(script, { loc: t }, true)) {
      // It may fail, so the game's own script says what comes of it.
    } else if (link) {
      this.counts.links++;
      this.#jump(link.to);
    } else if (inMaze(this.me) && option === 'Open') {
      // The last wall lets the character in to the shrine, which it then stands inside of.
      this.me = { ...this.me, x: this.me.x + 1 };
      this.#steps = null;
    } else if (/^bank/i.test(t.type.name ?? '')) {
      this.#openBank();
    } else if (script && !t.door && isWall(t)) {
      // Not everyone is let through, so its own script has the say.
      this.#scripts(script, { loc: t }, true);
    } else if (option === 'Open' && (t.door || t.next)) {
      this.#opened.add(t.key);
      if (t.door) this.counts.doors++;
      this.#build();
    } else if (!this.#scripts(script, { loc: t }, true)) {
      this.#say(option === 'Open' ? 'The door is locked.' : 'Nothing interesting happens.');
    }
  }

  /** Whether this tick brings the ore, which takes long with a bad pickaxe or a low level. */
  #isMined({ type }: Thing): boolean | null {
    const chance = this.#land.rocks.get(type.key);
    const level = this.level('mining');
    const rates = [...this.bag.map((b) => b.name), ...this.worn].flatMap((name) => {
      const { key } = this.#land.item(name);
      const rate = this.#land.itemParam(key, 'mining_rate');
      const least = Number(this.#land.itemParam(key, 'levelrequire') ?? 0);
      return rate !== undefined && least <= level ? [Number(rate)] : [];
    });
    if (!chance || rates.length === 0) return null;
    if (this.tick % (Math.min(...rates) + 1) !== 0) return false;
    const [low, high] = chance;
    const points = Math.floor((low * (99 - level)) / 98) + Math.floor((high * (level - 1)) / 98);
    return points >= Math.floor(this.#o.random() * 256);
  }

  #gather(r: Resource, from: Thing | null): void {
    const stop = (why: string) => {
      this.#job = null;
      this.#talk = { text: why, choices: [] };
    };
    if (from && (this.#empty.get(from.key) ?? 0) > this.tick) {
      this.#job = null;
      return;
    }
    if (this.level(r.skill) < r.level) return stop(`You need a ${r.skill} level of ${r.level}.`);
    const has = [...this.bag.map((b) => b.name), ...this.worn];
    if (!r.needs.every((need) => has.some((name) => serves(name, need)))) {
      return stop('You do not have the tool for this.');
    }
    if (this.bag.length >= BAG) return stop('Your inventory is too full to hold any more.');
    this.#busy = true;
    const isMined = r.skill === 'mining' && from ? this.#isMined(from) : null;
    if (!(isMined ?? (this.tick % 4 === 0 && this.#o.random() <= 0.35))) return;
    const { from: a, to: z } = PERFECT_GOLD;
    const { me } = this;
    const isPerfect = me.x >= a.x && me.x <= z.x && me.z >= a.z && me.z <= z.z;
    const isGold = r.item === 'Gold ore' && isPerfect;
    this.give(isGold ? this.#land.nameOf(PERFECT_GOLD.ore) : r.item);
    // Bait and feathers are used up.
    const [, bait] = r.needs;
    if (bait) this.#take(bait, 1);
    this.#say(`You get some ${r.item.toLowerCase()}.`);
    if (from) {
      this.#empty.set(from.key, this.tick + (r.skill === 'mining' ? 5 + r.level : 60));
      this.#job = null;
    }
    this.gain(r.skill, r.xp);
  }

  // What the harness sees

  #seenThing(t: Thing): Entity & { kind: number } {
    const empty = (this.#empty.get(t.key) ?? 0) > this.tick;
    const gas = (this.#gas.get(t.key)?.until ?? 0) > this.tick;
    const kind = empty ? EMPTY_ROCK : gas ? kinds.gasRock.ids[0]! : t.type.id;
    return {
      id: `l${t.key}${empty ? 'e' : gas ? 'g' : ''}${this.#lookOf(t)}`,
      name: t.type.name ?? '',
      options: this.#optionsOf(t),
      ...{ kind, x: t.x, z: t.z, steps: null },
    };
  }

  /** Something that looks different is something else. */
  #lookOf = (t: Thing) =>
    (this.#changed.get(t.key)?.until ?? 0) > this.tick ? `x${t.type.id}` : '';

  #scenery(): Scenery[] {
    const all: Scenery[] = [];
    for (const t of this.#things(this.me, 40)) {
      if (!t.type.name || far(t, this.me) > 40) continue;
      const seen = this.#seenThing(t);
      if (seen.options.length === 0 && !isSolid(t) && !this.#land.station(t)) continue;
      // Of a tree only a stump is left.
      if (seen.kind === EMPTY_ROCK && t.type.name !== 'Rocks') continue;
      all.push({ ...seen, steps: this.#nearest(this.#walls.around(t, this.me))?.steps ?? null });
    }
    return all.sort((a, b) => (a.steps ?? 999) - (b.steps ?? 999));
  }

  #npcs(): NpcSeen[] {
    return this.#beings
      .filter((b) => b.back <= this.tick && far(b, this.me) < 15)
      .map((b) => ({
        ...{ id: `n${b.key}`, name: b.name, options: b.options, x: b.x, z: b.z, level: b.fights },
        ...{ kind: b.kind, animation: b.animation },
        steps: this.#stepsTo(b) ?? this.#besideBeing(b)?.steps ?? null,
        health: b.hp < b.most ? Math.max(0, b.hp / b.most) : null,
        animating: b.animation !== null || this.tick - (b.stirred ?? -Infinity) < ANIMATION_TICKS,
        target: b.angry && !b.flees ? 'me' : null,
        ...(b.size > 1 && { size: b.size }),
      }));
  }

  /** What a shop has. It gets new goods from time to time, and loses what others sold to it. */
  #stock(shop: ShopType): Map<string, number> {
    let stock = this.#stocks.get(shop.name);
    if (!stock) {
      stock = new Map(shop.sells.map((g) => [g.item, g.count]));
      this.#stocks.set(shop.name, stock);
    }
    const seen = this.#stocked.get(shop.name) ?? this.tick;
    this.#stocked.set(shop.name, this.tick);
    for (const [name, has] of stock) {
      const { count = 0, every = 100 } = shop.sells.find((g) => g.item === name) ?? {};
      const times = Math.floor(this.tick / every) - Math.floor(seen / every);
      if (has < count) stock.set(name, Math.min(count, has + times));
      else if (has > count) stock.set(name, Math.max(count, has - times));
    }
    return stock;
  }

  #trade(shop: ShopType, slot: string, option: string): void {
    const name = unnoted(slot);
    const stock = this.#stock(shop);
    const usual = shop.sells.find((g) => g.item === name)?.count;
    const buys = option.startsWith('Buy');
    const { value } = this.#land.item(name);
    if (!buys && (name === 'Coins' || (!shop.general && usual === undefined))) {
      return this.#say("You can't sell this item to this shop.");
    }
    for (let i = 0; i < Number(option.split(' ')[1]); i++) {
      const has = stock.get(name) ?? 0;
      const share = buys ? shop.asks : shop.pays;
      const price = shopPrice(value, share, shop.delta, has - (usual ?? 0));
      if (buys) {
        const cost = Math.max(1, price);
        if (this.has('Coins') < cost) return this.#say("You don't have enough coins.");
        if (has === 0) return this.#say('The shop has run out of stock.');
        if (!this.give(name)) return this.#say("You don't have enough inventory space.");
        this.#take('Coins', cost);
        stock.set(name, has - 1);
      } else {
        if (this.has(slot) === 0) return;
        this.#take(slot, 1);
        stock.set(name, has + 1);
        if (price > 0) this.give('Coins', price);
      }
    }
  }

  #slots(kind: 'i' | 's'): ItemSlot[] {
    const amounts =
      this.#window === 'shop'
        ? ['Value', 'Sell 1', 'Sell 5', 'Sell 10']
        : ['1', '5', '10', 'All', 'X'].map((n) => `Deposit ${n}`);
    return this.bag.map(({ name, count }, i) => ({
      ...{ id: `${kind}${i}`, name, count },
      options: kind === 's' ? amounts : this.#land.item(name).options,
    }));
  }

  /** A window that a script has opened. */
  #page(text: string[]): OpenWindow {
    const parts = this.scripted.parts;
    const buttons = (parts?.buttons ?? []).map(({ id, kind, text, action }) => ({
      ...{ component: id, kind: kind!, text: text || action, sets: null },
    }));
    return {
      ...{ component: parts?.id ?? QUESTS.journal, text: parts?.text ?? text, buttons },
      items: this.scripted.lying.map(({ part, slot, key, count, hasMenu }) => {
        const name = this.#land.nameOf(key);
        const options = hasMenu ? this.#land.heldOptions(key) : [];
        return { id: `c${part}_${slot}`, name, count, options };
      }),
      design: false,
      ...(parts?.pictures && { pictures: parts.pictures }),
    };
  }

  look(): Snapshot {
    const window = (component: number, change: Partial<OpenWindow> = {}): OpenWindow => ({
      ...{ component, text: [], buttons: [], items: [], design: false },
      ...change,
    });
    const inBank = this.#vault().flatMap((slot, i) =>
      slot
        ? {
            ...{ id: `b${i}`, name: slot.name, count: slot.count },
            options: ['1', '5', '10', 'All', 'X'].map((n) => `Withdraw ${n}`),
          }
        : [],
    );
    const stats = Object.keys(this.#xp).map((name): [string, Stat] => {
      const level = this.level(name);
      const now = this.levelNow(name);
      return [name, { level, now, xp: Math.floor(this.#xp[name]!) }];
    });
    const { wait, window: page } = this.scripted;
    const talk =
      wait?.kind === 'page'
        ? { text: wait.text, choices: [], makes: undefined }
        : wait?.kind === 'choice'
          ? { text: wait.title, choices: wait.choices, makes: undefined }
          : wait
            ? null
            : this.#talk;
    const quests = this.scripted.quests;
    const dialogue: Dialogue | null = talk && {
      text: [talk.text],
      choices: talk.choices,
      canContinue: talk.choices.length === 0 && !talk.makes,
    };
    const runButton = {
      ...{ component: RUN.component, kind: 'select' as const, text: 'Run' },
      sets: { variable: RUN.variable, value: 1 },
    };
    const passiveButtons = PASSIVE.components.map((component, value) => ({
      ...{ component, kind: 'select' as const, text: '' },
      sets: { variable: PASSIVE.variable, value },
    }));
    const styleButtons = this.#ways.map(({ trains, hits }, value) => ({
      ...{ component: STYLE.first + value, kind: 'select' as const, text: `${hits}, ${trains}` },
      sets: { variable: STYLE.variable, value },
      ...(value === this.#style && { on: true as const }),
    }));
    const target = this.#job && 'being' in this.#job ? `n${this.#job.being.key}` : null;
    const ground: GroundItem[] = this.#lying().map(({ id, name, count, x, z }) => ({
      ...{ id, name, count, x, z, options: ['Take'] },
      // Things on a table are taken from beside it.
      steps: this.#stepsTo({ x, z }) ?? this.#beside({ x, z })?.steps ?? null,
    }));
    return structuredClone({
      settled: true,
      tick: this.tick,
      me: {
        ...{ name: 'Bot', ...this.me, combatLevel: this.combatLevel, target },
        ...{
          moving: this.#path.length > 0,
          animating: this.#busy || this.scripted.isGoingOn || this.tick < this.#animates,
          running: this.#running,
        },
        weight: Math.ceil(this.#weight / 1000),
        energy: Math.floor(this.#energy),
      },
      stats: Object.fromEntries(stats),
      quests,
      npcs: this.#npcs(),
      players: [],
      scenery: this.#scenery(),
      ground,
      inventory: this.#slots('i'),
      worn: this.worn.map((name) => ({
        ...{
          id: `w${this.#slotOf(name)}`,
          name,
          count: this.#wornCount(name),
          options: ['Remove'],
        },
      })),
      dialogue,
      window: page
        ? this.#page(page.text)
        : this.#window === 'bank'
          ? window(5292, {
              text: ['The Bank of RuneScape'],
              items: inBank,
              buttons: [
                { ...NOTES, now: this.#asNotes },
                { ...ARRANGE, now: this.#inserts },
              ].flatMap(({ variable, components, now }) =>
                components.map((component, value) => ({
                  ...{ component, kind: 'select' as const, text: '' },
                  sets: { variable, value },
                  ...(value === Number(now) && { on: true as const }),
                })),
              ),
            })
          : this.#window === 'box'
            ? window(6554, {
                text: [this.#question.text],
                models: this.#question.models,
                buttons: BOX_BUTTONS.map((component) => ({
                  ...{ component, kind: 'press' as const, text: '', sets: null },
                })),
              })
            : this.#window === 'lamp'
              ? window(LAMP.window, {
                  text: ['Choose the stat you wish to be advanced!', 'Confirm'],
                  buttons: [
                    ...Object.keys(this.#xp).map((name, i) => ({
                      ...{ component: LAMP.first + i, kind: 'press' as const },
                      ...{ text: `Advance ${name}`, sets: null },
                    })),
                    { component: LAMP.confirm, kind: 'press', text: 'Confirm', sets: null },
                  ],
                })
              : this.#window === 'shop' && this.#shop
                ? window(3824, {
                    text: [this.#shop.name],
                    items: [...this.#stock(this.#shop)].map(([name, count], i) => ({
                      ...{ id: `b${i}`, name, count },
                      options: ['Value', 'Buy 1', 'Buy 5', 'Buy 10'],
                    })),
                  })
                : this.#window === 'map'
                  ? window(MAP_WINDOW, {
                      buttons: this.#flights.map(({ press }) => ({
                        ...{ component: press!, kind: 'press' as const, text: '', sets: null },
                      })),
                    })
                  : this.#window === 'anvil' || this.#window === 'furnace'
                    ? window(this.#window === 'anvil' ? ANVIL_WINDOW : JEWELLERY_WINDOW, {
                        items: this.#smithy.map(({ product, how, makes: count }, i) => ({
                          ...{ id: `b${i}`, name: how.shown ?? product, count },
                          options: ['Make', 'Make 5', 'Make 10'],
                        })),
                      })
                    : this.#window && window(3281),
      side:
        this.#window === 'bank' || this.#window === 'shop'
          ? window(5063, { items: this.#slots('s') })
          : this.#tab === 'controls'
            ? window(147, { buttons: [...passiveButtons, runButton, ...this.#emotes()] })
            : this.#tab === 'combat'
              ? ((tab) => window(tab.component, tab))(this.#combatTab(styleButtons))
              : this.#tab === 'prayer'
                ? window(5608, {
                    buttons: this.#land.prayers.map(({ component, variable }) => ({
                      ...{ component, kind: 'toggle' as const, text: '' },
                      sets: { variable, value: 1 },
                    })),
                  })
                : this.#tab === 'quests'
                  ? window(638, {
                      buttons: this.#land.quests.map(({ name }, i) => ({
                        ...{ component: QUESTS.first + i, kind: 'press' as const },
                        ...{ text: name, sets: null },
                      })),
                    })
                  : null,
      ...{
        tab: this.#tab,
        openTabs: ['inventory', 'controls', 'combat', 'magic', 'quests', 'prayer'],
        prayers: this.#land.prayers
          .filter(({ key }) => this.scripted.get(key) === 1)
          .map(({ variable }) => variable),
        flashingTab: null,
      },
      ...{ tutorial: null, hint: null, asksAmount: this.#asks !== null || wait?.kind === 'number' },
      messages: this.#messages,
    } satisfies Snapshot);
  }

  /** Whether the character only stands there, and would hear what it is asked to do. */
  get isIdle(): boolean {
    const isAtIt = this.#busy || this.#job !== null || this.#making !== null;
    const isAsked = this.#window !== null || this.#talk !== null || this.scripted.wait !== null;
    return !isAtIt && !isAsked && this.#path.length === 0;
  }

  // What the harness does

  async act(a: Action): Promise<ActResult> {
    this.#isActing = true;
    try {
      return this.#act(a);
    } finally {
      this.#isActing = false;
    }
  }

  #act(a: Action): ActResult {
    // Nobody hears what is asked of a character that a script holds, and nobody is told.
    const isHeld =
      this.scripted.isBusy || (this.#making !== null && isOneByOne(this.#making.recipe));
    if (this.#sails || (isHeld && a.do !== 'tab')) return ok;
    switch (a.do) {
      case 'continue':
        return this.#continue();
      case 'choose':
        return this.#choose(a.option);
      case 'tab':
        this.#tab = a.tab;
        return ok;
      case 'press':
        if (this.scripted.window && this.scripted.press(a.component)) return ok;
        if (this.#tab === 'prayer' && this.#prays(a.component)) return ok;
        if (this.#tab === 'combat' && this.#setsAutocast(a.component)) return ok;
        if (a.component >= QUESTS.first) {
          const quest = this.#land.quests[a.component - QUESTS.first];
          if (quest) this.scripted.start(`if_button,questlist:${quest.key}`, {});
        } else if (this.#emotes().some((b) => b.component === a.component)) {
          const { parts } = this.#land.windows.get('controls')!;
          this.#leave();
          this.scripted.start(`if_button,${parts.find((p) => p.id === a.component)!.key}`, {});
        } else if (a.component === RUN.component) this.#running = this.#energy >= 1;
        else if (PASSIVE.components.includes(a.component)) {
          this.#strikesBack = a.component === PASSIVE.components[0];
          this.#path = [];
          this.#job = null;
        } else if (this.#ways[a.component - STYLE.first]) {
          this.#style = a.component - STYLE.first;
          this.#arm();
        } else if (this.#window === 'bank') {
          if (NOTES.components.includes(a.component)) {
            this.#asNotes = a.component === NOTES.components[1];
          }
          if (ARRANGE.components.includes(a.component)) {
            this.#inserts = a.component === ARRANGE.components[1];
          }
        } else if (this.#window === 'box') this.#answer(BOX_BUTTONS.indexOf(a.component));
        else if (this.#window === 'lamp') {
          if (a.component !== LAMP.confirm) {
            this.#wish = Object.keys(this.#xp)[a.component - LAMP.first] ?? null;
          } else if (!this.#wish) {
            this.#say('You need to choose which skill you wish to be advanced.');
          } else {
            this.#window = null;
            this.#take('Lamp', 1);
            this.gain(this.#wish, this.level(this.#wish) * 10);
            this.#talk = { text: 'Your wish has been granted!', choices: [] };
          }
        } else if (this.#window === 'map') {
          const link = this.#flights.find((l) => l.press === a.component);
          if (link) return this.#goBy(link);
        } else if (this.#talk?.makes) this.#pick(this.#talk.makes, a.component);
        return ok;
      case 'amount':
        if (this.scripted.wait?.kind === 'number') {
          this.scripted.answer(a.value);
          return ok;
        }
        if (this.#asks === null) return refuse('not_open', 'Nothing asks for an amount.');
        if ('name' in this.#asks) this.#withdraw(this.#asks, a.value);
        else this.#start(this.#asks.makes, this.#asks.at, a.value);
        this.#asks = null;
        return ok;
      case 'close':
        this.#window = null;
        this.scripted.close();
        return ok;
      case 'walk':
        this.#leave();
        return this.#set(a);
      case 'use':
        return this.#useItem(a.item, a.target);
      case 'move':
        return this.#drag(a.item, a.onto);
      case 'interact':
        return this.#interact(a.target, a.option);
      case 'cast':
        return a.target === null ? this.#cast(a.spell) : this.#aim(a.spell, a.target);
    }
  }

  /** What the character can show, such as a dance. */
  #emotes(): Button[] {
    const parts = this.#land.windows.get('controls')?.parts ?? [];
    return parts
      .filter((p) => p.kind === 'press' && this.#land.library.has(`if_button,${p.key}`))
      .filter((p) => this.#land.library.source(`if_button,${p.key}`).includes('emote'))
      .map((p) => ({ component: p.id, kind: 'press', text: p.text || p.action, sets: null }));
  }

  /** Turn a prayer on or off, as the game's own scripts do it. False if it is no button for one. */
  #prays(component: number): boolean {
    const prayer = this.#land.prayers.find((p) => p.component === component);
    if (prayer) this.scripted.start(`if_button,${prayer.button}`, {});
    return prayer !== undefined;
  }

  /** The runes that a spell takes out of the bag. A staff gives any number of its own. */
  #cost({ runes }: Pick<Aimed, 'runes'>): [string, number][] {
    const gives = (rune: string) =>
      this.worn.some((name) => this.#land.wearables[name]?.gives?.includes(rune));
    return Object.entries(runes).filter(([rune]) => !gives(rune));
  }

  /** Whether there is all that a spell takes. The game says what is missing. */
  #hasRunes(spell: Pick<Aimed, 'runes' | 'held'>): boolean {
    const [short] = this.#cost(spell).find(([rune, n]) => this.has(rune) < n) ?? [];
    if (short) {
      this.#say(`You do not have enough ${short.replace(/rune$/, 'Runes')} to cast this spell.`);
    } else if (spell.held !== null && !this.worn.includes(spell.held)) {
      this.#say(`You must be wielding the ${spell.held} to cast this spell.`);
    } else return true;
    return false;
  }

  /** Take the runes for a spell. False if there are too few. */
  #pay(spell: Pick<Aimed, 'runes' | 'held'>): boolean {
    if (!this.#hasRunes(spell)) return false;
    for (const [rune, n] of this.#cost(spell)) this.#take(rune, n);
    return true;
  }

  /** Cast a spell on something. */
  #aim(name: string, target: string): ActResult {
    const spell = this.#land.aimed.find((t) => t.spell.toLowerCase() === name.toLowerCase());
    if (!spell) return refuse('no_option', `There is no spell "${name}" to cast on something.`);
    this.#tab = 'magic';
    this.#leave();
    if (this.level('magic') < spell.level) {
      this.#say('Your Magic level is not high enough for this spell.');
      return ok;
    }
    const number = Number(target.slice(1));
    if (target.startsWith('n')) {
      const being = this.#beings.find((b) => b.key === number && b.back <= this.tick);
      if (!being) return refuse('stale', 'It is gone.');
      if (spell.most === null && !spell.lowers && spell.holds === 0) return ok;
      return this.#go(this.#besideBeing(being), { being, option: 'Attack', spell });
    }
    // The game's scripts take the runes by themselves.
    const { scripted } = this;
    const begin = (kind: string, about: About) => {
      const script = [`ap${kind}t`, `op${kind}t`]
        .map((k) => `${k},${spell.button}`)
        .find((s) => this.#land.library.has(s));
      if (script) scripted.start(script, about);
      else this.#say('Nothing interesting happens.');
      return ok;
    };
    if (target.startsWith('i')) {
      const it = this.bag[number];
      if (!it) return refuse('stale', 'It is gone.');
      return begin('held', { slot: this.#keyOf(it), last: number });
    }
    if (target.startsWith('g')) {
      const it = this.#lying().find((g) => g.id === target);
      if (!it) return refuse('stale', 'It is gone.');
      return begin('obj', { obj: this.#onGround(it) });
    }
    const thing = this.#thing(target);
    return thing ? begin('loc', { loc: thing }) : refuse('stale', 'It is gone.');
  }

  /** Cast a spell that needs nothing to aim at. */
  #cast(name: string): ActResult {
    const wanted = name.toLowerCase();
    const spell = this.#land.teleports.find((t) => t.spell.toLowerCase() === wanted);
    const button = spell ? undefined : this.#land.unaimed.get(wanted);
    if (button) {
      this.#tab = 'magic';
      this.#leave();
      this.scripted.start(`if_button,${button}`, {});
      return ok;
    }
    if (!spell) return refuse('no_option', `There is no spell "${name}".`);
    this.#tab = 'magic';
    this.#leave();
    if (this.level('magic') < spell.level) {
      this.#say('Your Magic level is not high enough for this spell.');
      return ok;
    }
    const quest = teleports.find((t) => t.spell.toLowerCase() === wanted)?.quest;
    if (quest && !this.scripted.quests.done.includes(quest)) {
      this.#say(`You must have completed ${quest} to use this spell.`);
      return ok;
    }
    if (!this.#pay({ runes: spell.runes, held: null })) return ok;
    this.gain('magic', spell.xp);
    this.#path = [];
    this.#teleport = { to: spell.to, at: this.tick + TELEPORT_TICKS };
    return ok;
  }

  /** Whatever was open closes when the character does something else. */
  #leave(): void {
    this.#talk = this.#job = this.#window = this.#asks = this.#making = null;
    this.scripted.stop();
  }

  /** A button under one of the pictures of what can be made. */
  #pick({ recipes, at }: NonNullable<Talk['makes']>, component: number): void {
    const fits = recipes.flatMap((r) => {
      const [number] = Object.entries(r.how.buttons ?? {}).find(([, id]) => id === component) ?? [];
      return number === undefined ? [] : [{ r, number }];
    });
    // One button may stand for two kinds of the same, and makes what there is the ore for.
    const isAtHand = ({ r }: { r: Recipe }) => r.materials.every((m) => this.has(m.item) > 0);
    const chosen = fits.find(isAtHand) ?? fits[0];
    if (!chosen) return;
    if (chosen.number === 'x') this.#asks = { makes: chosen.r, at };
    else this.#start(chosen.r, at, Number(chosen.number));
  }

  #set(a: Extract<Action, { do: 'walk' }>): ActResult {
    const from = this.#local(this.me);
    let goal: Tile = this.#local(a);
    if (a.near) {
      this.#stepsTo(this.me);
      const near = nearestTile(this.#steps!, from, goal);
      if (!near) return refuse('no_path', 'No open way gets closer.');
      goal = near;
    }
    if (a.avoid?.length) {
      const places = a.avoid.map((v) => ({ ...this.#local(v), radius: v.radius }));
      goal = detour({ flags: this.#flags }, from, goal, places);
    }
    const there = { x: goal.x + this.#base.x, z: goal.z + this.#base.z };
    return this.#walkTo(there) ? ok : refuse('no_path', 'There is no open way.');
  }

  #continue(): ActResult {
    if (this.scripted.wait) {
      this.scripted.answer(1);
      return ok;
    }
    const { links = [], given = 0 } = this.#talk ?? {};
    const answers = [...new Set(links.flatMap((l) => l.answers[given] ?? []))];
    this.#talk =
      answers.length > 0
        ? { text: 'Well?', choices: ['No, thank you.', ...answers], links, given }
        : null;
    return ok;
  }

  #choose(option: number): ActResult {
    if (this.scripted.wait) {
      this.scripted.answer(option);
      return ok;
    }
    const { links = [], given = 0, choices = [], makes } = this.#talk ?? {};
    this.#talk = null;
    if (choices === MIMED) this.#mimic(option);
    const made = makes?.recipes.find((r) => r.how.choice === choices[option - 1]);
    if (made) this.#start(made, makes!.at, 1);
    const left = links.filter((l) => l.answers[given] === choices[option - 1]);
    const [link] = left;
    if (!link) return ok;
    if (given + 1 < link.answers.length) {
      this.#talk = { text: 'And?', choices: [], links: left, given: given + 1 };
      return ok;
    }
    if (link.press !== undefined) {
      this.#window = 'map';
      this.#flights = left;
      return ok;
    }
    return this.#goBy(link);
  }

  #goBy(link: Link): ActResult {
    const price = Object.entries(link.items);
    if (price.some(([name, n]) => this.has(name) < n)) {
      this.#say('You cannot afford that.');
      return ok;
    }
    for (const [name, n] of price) this.#take(name, n);
    if (link.use.npc) {
      this.#window = 'ship';
      this.#sails = { link, at: this.tick + SAIL_TICKS };
    } else {
      this.counts.links++;
      this.#jump(link.to);
    }
    return ok;
  }

  #withdraw(stack: Slot, wanted: number): void {
    const { name, key } = stack;
    let left = Math.min(wanted, stack.count);
    if (this.#asNotes && this.#land.item(name).stacks) {
      this.#say('This item can not be withdrawn as a note.');
    }
    const gives = this.#asNotes && !this.#land.item(name).stacks ? noted(name) : name;
    const { stacks } = this.#land.item(gives);
    while (left > 0 && this.give(gives, stacks ? left : 1, key)) {
      const part = stacks ? left : 1;
      if (key !== undefined) stack.count -= part;
      left -= part;
      this.bank.set(name, this.bank.get(name)! - part);
    }
    if (this.bank.get(name) === 0) this.bank.delete(name);
  }

  #useItem(item: string, target: string): ActResult {
    const a = this.bag[Number(item.slice(1))];
    if (!a) return refuse('stale', 'It is gone.');
    this.#leave();
    if (target.startsWith('l')) {
      const thing = this.#thing(target);
      if (!thing) return refuse('stale', 'It is gone.');
      const free = this.#placeFor(thing, this.#usedOn(thing.type));
      return this.#go(free, { thing, option: '', item: a.name });
    }
    if (target.startsWith('n')) {
      const being = this.#beings.find((q) => `n${q.key}` === target && q.back <= this.tick);
      if (!being) return refuse('stale', 'It is gone.');
      return this.#go(this.#besideBeing(being), { being, option: '', item: a.name });
    }
    const b = this.bag[Number(target.slice(1))];
    if (!b) return refuse('stale', 'It is gone.');
    const part = /^(Axe|Pickaxe) (?:head|handle)$/.exec(a.name)?.[1];
    if (part && b.name.startsWith(`${part} `) && a.name !== b.name) {
      this.bag = this.bag.filter((q) => q !== a);
      b.name = `Bronze ${part.toLowerCase()}`;
      return ok;
    }
    const [used, on] = [this.#keyOf(a), this.#keyOf(b)];
    const [i, j] = [item, target].map((id) => Number(id.slice(1))) as [number, number];
    const asClicked = { used, usedSlot: i, slot: on, last: j };
    const turned = { used: on, usedSlot: j, slot: used, last: i };
    const ofKind = (key: string) => {
      const category = this.#land.itemParam(key, 'category');
      return category ? this.scripted.find('opheldu', `_${category}`) : null;
    };
    // For scripts of a whole category, the engine has the two items the other way round.
    const [script, about] = [
      [this.scripted.find('opheldu', on), asClicked] as const,
      [this.scripted.find('opheldu', used), turned] as const,
      [ofKind(on), turned] as const,
      [ofKind(used), asClicked] as const,
    ].find(([found]) => found !== null) ?? [null, asClicked];
    // What takes several steps is left to the scripts, which know what each of them gives. So are
    // potions, since some of them count for a quest.
    const known = this.#land.recipes.filter(
      ({ how, skill }) =>
        how.use.length === 1 &&
        skill !== 'herblore' &&
        how.use.some((pair) => pair.includes(a.name) && pair.includes(b.name)),
    );
    // By name alone, some are taken for others that only a script of their whole category knows.
    const isExact = this.scripted.find('opheldu', on) ?? this.scripted.find('opheldu', used);
    const isShort = known.length > 0 && !(isExact && known.every(isOneByOne));
    if (isShort || !this.#scripts(script, about, true)) this.#offer(a.name, b.name, null);
    return ok;
  }

  #thing(id: string): Thing | undefined {
    return this.#things(this.me, 41).find((t) => this.#seenThing(t).id === id);
  }

  #interact(target: string, option: string): ActResult {
    const kind = target[0];
    const index = Number(target.slice(1));
    if (this.#window === 'bank' && (kind === 's' || kind === 'b')) {
      const stack = kind === 's' ? this.bag[index] : this.#vault()[index];
      if (!stack) return refuse('stale', 'It is gone.');
      const { name } = stack;
      const key = this.#keyOf(stack);
      const alike = this.bag.filter((b) => b.name === name && this.#keyOf(b) === key);
      const most = kind === 's' ? alike.reduce((n, b) => n + b.count, 0) : stack.count;
      const amount = option.split(' ')[1]!;
      if (amount === 'X') {
        this.#asks = stack;
        return ok;
      }
      const count = amount === 'All' ? most : Math.min(most, Number(amount));
      if (kind === 'b') this.#withdraw(stack, count);
      else if (name === 'Lamp') this.#say('A magical force prevents you from banking this item!');
      else {
        const item = unnoted(name);
        const kindOf = stack.key ?? this.#land.item(item).key;
        this.#take(name, count, key);
        this.#store(item, count, kindOf);
      }
      return ok;
    }
    if (this.#window === 'shop' && this.#shop && (kind === 's' || kind === 'b')) {
      const names =
        kind === 's' ? this.bag.map((b) => b.name) : [...this.#stock(this.#shop).keys()];
      const name = names[index];
      if (!name) return refuse('stale', 'It is gone.');
      this.#trade(this.#shop, name, option);
      return ok;
    }
    if ((this.#window === 'anvil' || this.#window === 'furnace') && kind === 'b') {
      const recipe = this.#smithy[index];
      if (!recipe) return refuse('stale', 'It is gone.');
      this.#start(recipe, this.#window, Number(option.split(' ')[1] ?? 1));
      return ok;
    }
    if (kind === 'c') {
      const [part, slot] = target.slice(1).split('_').map(Number);
      const it = this.scripted.lying.find((l) => l.part === part && l.slot === slot);
      if (!it) return refuse('stale', 'It is gone.');
      const entry = it.hasMenu ? this.#land.heldEntry(it.key, option) : null;
      if (entry === null) return refuse('no_option', `No "${option}".`);
      this.scripted.touch(part!, slot!, entry);
      return ok;
    }
    if (kind === 'i') return this.#handle(index, option);
    if (kind === 'w') return this.#takeOff(index);

    this.#leave();
    if (kind === 'g') {
      const it = this.#lying().find((g) => g.id === target);
      if (!it) return refuse('stale', 'It is gone.');
      const at = this.#stepsTo(it) === null ? this.#beside(it) : { at: it };
      return this.#go(at, { loot: it.id, option });
    }
    if (kind === 'n') {
      const being = this.#beings.find((b) => b.key === index && b.back <= this.tick);
      if (!being) return refuse('stale', 'It is gone.');
      const here = this.#isWithinHail(being, option) ? { at: this.me } : null;
      return this.#go(here ?? this.#besideBeing(being), { being, option });
    }
    const thing = this.#thing(target);
    if (!thing) return refuse('stale', 'It is gone.');
    if (!this.#optionsOf(thing).includes(option)) return refuse('no_option', `No "${option}".`);
    // Inside of the shrine in the maze, nobody can stand, but the last wall leads there.
    const within = far(thing, this.me) === 0 || (inMaze(this.me) && option === 'Touch');
    const free = this.#placeFor(thing, this.#scriptFor('loc', thing.type.key, option));
    return this.#go(within ? { at: this.me } : free, { thing, option });
  }

  /** Walk up to something and then use it. */
  #go(to: { at: Tile } | null, job: Job): ActResult {
    if (this.#isInReach(job)) {
      this.#path = [];
      this.#job = job;
    } else if (to && this.#walkTo(to.at)) this.#job = job;
    else this.#say("I can't reach that!");
    return ok;
  }

  #handle(index: number, option: string): ActResult {
    const it = this.bag[index];
    if (!it?.count) return refuse('stale', 'It is gone.');
    const key = this.#keyOf(it);
    const about = { slot: key, last: index };
    const script = this.#scriptFor('held', key, option);
    // Some things do more than fall to the ground. Few have that at another place in the menu.
    const n = this.#land.heldEntry(key, 'Drop') ?? 5;
    const dropped = this.scripted.find(`opheld${n}`, key, this.#land.itemParam(key, 'category'));
    if (option === 'Drop' && this.#scripts(dropped, { slot: key, last: index }, true)) return ok;
    if (option !== 'Drop' && this.#scripts(script, about)) return ok;
    const cure = /^(Eat|Drink)$/.test(option) && CURES.find(([name]) => name.test(it.name));
    if (cure) this.#poison = Math.min(this.#poison, -cure[1]);
    if (option === 'Drop') this.drop(it.name, it.count, this.me, it.key);
    else if (option === 'Eat')
      this.hp = Math.min(this.level('hitpoints'), this.hp + (this.#land.foods[it.name] ?? 3));
    else if (option === 'Open' && it.name === 'Strange box') {
      this.#ask();
      return ok;
    } else if (option === 'Rub' && it.name === 'Lamp') {
      this.#window = 'lamp';
      this.#wish = null;
      return ok;
    } else if (option === 'Drink' && this.#scripts(script, about, true)) {
      return ok;
    } else if (option === 'Drink') {
      const doses = Number(/\((\d)\)$/.exec(it.name)?.[1] ?? 1);
      // The same slot holds what is left.
      it.name = doses > 1 ? it.name.replace(/\d\)$/, `${doses - 1})`) : 'Vial';
      return ok;
    } else if (/^(Wield|Wear|Equip|Hold)$/.test(option)) {
      this.#wear(index);
      return ok;
    } else {
      this.#scripts(script, about, true);
      return ok;
    }
    // The slot stays until the next tick, so that the others keep their numbers.
    it.count = 0;
    return ok;
  }

  #wearpos = (name: string) => this.#land.itemParam(this.#land.item(name).key, 'wearpos');

  /** In grams. What stacks weighs nothing, as in the game. */
  get #weight(): number {
    const bag = this.bag.filter(({ name }) => !this.#land.item(name).stacks);
    const carried = bag.reduce((n, { name, count }) => n + count * this.#land.weightOf(name), 0);
    return this.worn.reduce((n, name) => n + this.#land.weightOf(name, true), carried);
  }

  /** Tell the scripts how the character fights now. */
  #arm(): void {
    const held = this.worn.find((name) => this.#wearpos(name) === 'righthand');
    const hand =
      held === undefined
        ? null
        : (this.#land.itemParam(this.#land.item(held).key, 'category') ?? '');
    if (hand !== this.#hand) [this.#hand, this.#auto] = [hand, NO_AUTOCAST];
    // Some weapons have fewer buttons than others.
    this.#style = Math.min(this.#style, this.#ways.length - 1);
    const { hits } = this.#way;
    const number = this.#land.library.constant(`${hits === 'range' ? 'ranged' : hits}_style`);
    if (number !== undefined) this.scripted.variables.set('damagetype', number);
  }

  /** Put on what is in a slot of the bag. */
  #wear(index: number): void {
    const it = this.bag[index];
    if (!it?.count) return;
    const place = this.#land.itemParam(this.#keyOf(it), 'wearpos');
    const i = this.worn.findIndex((w) => this.#wearpos(w) === place);
    const [before] = i >= 0 ? this.worn.splice(i, 1, it.name) : [];
    const had = before === undefined ? 0 : this.#wornCount(before);
    if (before !== undefined) this.#quiver.delete(before);
    const isMore = before === it.name && this.#land.item(it.name).stacks;
    if (it.count > 1 || isMore) this.#quiver.set(it.name, it.count + (isMore ? had : 0));
    if (before === undefined) this.worn.push(it.name);
    this.#arm();
    // What was in its place goes where it was. An empty slot stays until the next tick.
    if (before === undefined || isMore) it.count = 0;
    else Object.assign(it, { name: before, count: had, key: undefined });
  }

  /** The number of the place where something is worn. */
  #slotOf(name: string): number {
    const place = this.#wearpos(name);
    return Number(Object.keys(WORN_AT).find((slot) => WORN_AT[Number(slot)] === place) ?? -1);
  }

  #takeOff(slot: number): ActResult {
    const index = this.worn.findIndex((name) => this.#slotOf(name) === slot);
    const name = this.worn[index];
    if (!name) return refuse('stale', 'It is gone.');
    if (!this.give(name, this.#wornCount(name))) return ok;
    this.worn.splice(index, 1);
    this.#quiver.delete(name);
    this.#arm();
    return ok;
  }

  // The rest of the bridge

  async status(): Promise<ClientStatus> {
    const { stats, me } = this.look();
    return {
      ...{ ready: true, fault: null, downloading: null, loopCycle: this.tick, loopHz: 50 },
      ...{ drawHz: 50, ingame: true, sceneReady: true, loginBusy: false, reconnecting: false },
      ...{ loginMessage: '', stats: { combatLevel: me.combatLevel, skills: stats } },
    };
  }
  async login(): Promise<void> {}
  async logout(): Promise<void> {}
  async setOwnerControl(): Promise<void> {}
  async screenshot(): Promise<Uint8Array> {
    return new Uint8Array();
  }
  /** There is nothing to see here. */
  async picture(): Promise<null> {
    return null;
  }
  async reload(): Promise<void> {}
}
