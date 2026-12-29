import type { Clue, ClueTier, TrailReward } from './clues.ts';
import type { Attack, Autocast, BattleSpell, Guard, Wearable } from './combat.ts';
import type { Find } from './finds.ts';
import type { Guide } from './guides.ts';
import type { QuestFacts } from './quests.ts';
import type { Recipe, Station, StationKind } from './recipes.ts';
import type { Shelved } from './shelves.ts';
import type { Tile } from './snapshot.ts';
import type { Course, Spell, Theft } from './training.ts';

/** A tile on one of the four levels. The ground is level 0. */
export interface Spot extends Tile {
  level: number;
}

/** Something that has to be used to go on: a closed door, a ladder, the crew of a boat. */
export interface Passage extends Spot {
  name: string;
  option: string;
  /** A character to talk to, rather than scenery. */
  npc: boolean;
  /** What to answer when asked, whichever of these is offered. */
  answers: string[];
  /** An item to use on it, which is kept, instead of the option. */
  with?: string;
  /** It may fail, and then has to be tried again. */
  risky?: true;
  /** The character is moved by it. A door is only opened, and has to be walked through. */
  moves: boolean;
  /** Items this takes, such as coins. */
  items: Record<string, number>;
  /** The button to press in the window that opens at the end. */
  press?: number;
  /** What to know before going there. */
  note?: string;
  /** It leads to one of many places far away, and nobody knows beforehand to which. */
  astray?: true;
}

export interface RouteStep extends Spot {
  /** What to use at the step before, to get to this one. */
  by?: Passage;
}

export interface Route {
  /** Every tile on the way, without the first. */
  steps: RouteStep[];
  /** How long it takes, as steps, with danger and waiting counted in. */
  cost: number;
  /** How far from the goal it ends, because the goal itself cannot be stood on. */
  short: number;
}

/** What decides which ways are open to a character, and which are dangerous. */
export interface Traveller {
  combat: number;
  levels: Record<string, number>;
  items: Record<string, number>;
  /** The names of the quests that are done. */
  quests?: readonly string[];
  /** How far those that are under way have come, by name. */
  stages?: Readonly<Record<string, number>>;
  /** Leaves out what only opens for a quest that is under way, but not what one shuts. */
  onlyOpen?: true;
}

export interface FoundPlace extends Spot {
  name: string;
  /** This is only beside the place: no way into it is known. */
  outside?: true;
}

export interface Goods {
  item: string;
  /** In coins, while the shop has as many as usual. */
  price: number;
  /** How many it has as a rule. */
  count: number;
  /** In how many ticks it gets one more, if it has less than that. */
  every?: number;
}

/** A shop, at the place of whoever opens it. */
export interface Shop extends FoundPlace {
  /** How many steps away it is. */
  way: number;
  /** The names of the characters to trade with. */
  keepers: string[];
  /** What to choose to have them open it, and what to answer if they ask. */
  option: string;
  answers: string[];
  sells: Goods[];
  /** It buys anything. Other shops only buy what they sell. */
  general: boolean;
  /** The share of what an item is worth that it pays, as long as it has none. */
  pays: number;
  /** By how much that share falls with every one that it gets. */
  delta: number;
}

/** The price of something in a shop that has so many more of it than usual. */
export const shopPrice = (value: number, share: number, delta: number, more: number) =>
  Math.floor(value * Math.max(0.1, share - Math.min(1, Math.max(-5, more * delta))));

/** Something that can be mined, cut or caught. */
export interface Resource {
  /** The item it gives. */
  item: string;
  skill: 'mining' | 'woodcutting' | 'fishing';
  level: number;
  /** Experience for one. */
  xp: number;
  /** The option to click. */
  option: string;
  /** Items that have to be worn or carried: a tool, and bait that is used up. */
  needs: string[];
  /** The game's numbers for the rocks, trees or fishing spots that give it. */
  kinds: number[];
}

/** Somebody who attacks first. */
export interface Attacker {
  name: string;
  level: number;
  /** How much of the time it is near enough to attack, from 0 to 1. */
  often: number;
}

/** Rocks, trees or fishing spots of one kind that are close together. */
export interface Workplace extends Spot {
  item: string;
  count: number;
  /** The nearest bank that can be got to without a toll, or null if there is none. */
  bank: { name: string; steps: number } | null;
  /** What the way there costs, in steps, with danger counted in. */
  way: number;
  /** Who attacks this character there. */
  attackers: Attacker[];
}

/** What a creature leaves behind when it is killed. */
export interface Leaving {
  item: string;
  count: number;
  /** How often, from 0 to 1. */
  share: number;
}

/** Where creatures of one kind live close together. */
export interface Lair extends Omit<Workplace, 'item'> {
  name: string;
  /** Combat level. */
  fights: number;
  hitpoints: number;
  /** The most that one attack of it takes. */
  hit: number;
  /** The most frequent first. */
  leaves?: Leaving[];
}

/** Somebody who can be fought. */
export interface Foe {
  hitpoints: number;
  /** The most that one attack takes. */
  hit: number;
  guard: Guard;
  attacks: Attack[];
}

export interface Prayer {
  /** The level that it takes. */
  level: number;
  /** The variable of the game that says whether it is on. */
  variable: number;
  /** What it does, in the game's words: "Increases your defence by 5%". */
  does: string;
  /** How fast it uses up the points: one of them in 60 ticks for each 1, without holy things worn. */
  drain: number;
  /** Those that go off when it is turned on. */
  excludes: string[];
}

/** What is known about the game's world, from the pinned content. */
export interface World {
  /** The best way, or null if there is none. `closed` are spots of doors, ladders and tiles. */
  route(from: Spot, to: Spot, who: Traveller, closed?: ReadonlySet<string>): Route | null;
  /** Whether there is a way to exactly this tile. Quick to ask for many tiles from one place. */
  reaches(from: Spot, to: Spot, who: Traveller): boolean;
  /**
   * The tiles over which an animal can be driven that goes one step away from whoever is `by` it,
   * or null if there are none.
   */
  drive(from: Spot, to: Spot, by: Spot): Spot[] | null;
  /** Whether nothing stands in the way of looking and shooting, with all doors closed. */
  sees(from: Spot, to: Spot): boolean;
  /**
   * Where to stand near a creature so that it gets stuck behind something on its way there, out of
   * reach but within one dash of a blow. The best come first.
   */
  snags(creature: Spot & { size?: number | undefined }): Spot[];
  /** What it would take to get there, if anything is known that would do. */
  missing(
    from: Spot,
    to: Spot,
    who: Traveller,
    /** What is in the bank, so that of several things that would do, one from there is named. */
    stored?: Readonly<Record<string, number>>,
  ): string | null;
  /** A place, shop, character or thing by name: the nearest if there are several. */
  find(text: string, from: Spot, who: Traveller): FoundPlace | null;
  /** All places with a name that can be got to. */
  places(): FoundPlace[];
  /** The nearest town or other named place, as the crow flies. */
  near(at: Spot): FoundPlace | null;
  /** The bank that is reached soonest, or that is the least way round for whoever goes on `to`. */
  nearestBank(from: Spot, who: Traveller, to?: Spot, shut?: ReadonlySet<string>): FoundPlace | null;
  /** Those of some spots that can be got to, the nearest first. */
  nearest<T extends Spot>(from: Spot, spots: readonly T[], who: Traveller): (T & { way: number })[];
  /** The name of an item as the game writes it, or null if there is none. */
  called(item: string): string | null;
  /** All shops that can be got to, the nearest first. */
  shops(from: Spot, who: Traveller): Shop[];
  /**
   * Where an item is gathered or a creature lives: at how many spots near to `at`, and at which
   * one outside of that is nearest to it. Null if nothing is known about it.
   */
  around(
    kind: 'item' | 'npc',
    name: string,
    at: Spot,
    within: number,
    who: Traveller,
  ): { here: number; nearest: FoundPlace | null } | null;
  /** Every rock, tree or fishing spot of an item that is near a place. */
  sources(item: string, at: Spot, within: number): Spot[];
  /** Everything that can be gathered somewhere. */
  readonly resources: Resource[];
  /** All places to work that can be got to, in no order. */
  workplaces(from: Spot, who: Traveller): Workplace[];
  /** Everything that can be made, with what it takes. */
  readonly recipes: Recipe[];
  readonly stationKinds: StationKind[];
  /** All ranges, anvils and the like that can be got to, in no order. */
  stations(from: Spot, who: Traveller): Station[];
  /** Hitpoints that eating or drinking something gives back, by item. */
  readonly foods: Record<string, number>;
  /** What an item is worth in coins, by the game's own list. */
  value(item: string): number | null;
  /** Who leaves an item behind when killed, in words, or null if nobody is known to. */
  leftBy(item: string): string | null;
  /** Whether many of an item take one place in the bag. */
  stacks(item: string): boolean;
  /** Whether it is a weapon or armour, which nobody may bring to some places. */
  isArms(item: string): boolean;
  /** Where an item belongs in a tidy bank, or null if it is not known. */
  shelved(item: string): Shelved | null;
  /** Where there is somebody to fight that can be got to. */
  lairs(from: Spot, who: Traveller): Lair[];
  /** The most that one attack takes, by the name and level of who attacks. */
  readonly hits: Record<string, Record<number, number>>;
  /** What everybody who can be fought has and does, by name and level, wherever they are. */
  readonly foes: Record<string, Record<number, Foe>>;
  /** Everything that can be worn, by its name. */
  readonly wearables: Record<string, Wearable>;
  /** The spells for fighting, by their names in the spell book. */
  readonly spells: Record<string, BattleSpell>;
  readonly autocast: Autocast | null;
  /** All other spells. */
  readonly magic: Spell[];
  /** Everything that can be stolen from. */
  readonly thefts: Theft[];
  /** Where that is, by its name, as far as it can be got to. In no order. */
  marks(from: Spot, who: Traveller): Workplace[];
  readonly courses: Course[];
  /** The experience for burying bones, by item. */
  readonly bones: Record<string, number>;
  /** What can be had without a skill: it lies about, grows, or an animal or a mill gives it. */
  readonly finds: Find[];
  /** The prayers by name, in the order of the levels that they take. */
  readonly prayers: Record<string, Prayer>;
  /** A short answer to a question about the game. */
  lookup(query: string, from: Spot, who: Traveller): string;
  /** All quests in the game's list. */
  readonly quests: readonly QuestFacts[];
  /** How to do them, for those that have been written down. */
  readonly guides: readonly Guide[];
  /** All clues of treasure trails, by the names of their scrolls. */
  readonly clues: Readonly<Record<string, Clue>>;
  /** What the trails bring at their ends. */
  readonly rewards: Readonly<Partial<Record<ClueTier, TrailReward>>>;
  /** What the game's scripts do for a quest when this character or thing is used, or null. */
  script(quest: string, name: string): string | null;
  /**
   * Creatures that attack first, from how many tiles away, and the most that one attack takes,
   * by combat level. `shielded`: from whoever wears the Dragonfire shield, for those with fire.
   */
  readonly hunters: Record<
    string,
    {
      range: number;
      always?: true;
      hits?: Record<number, number>;
      shielded?: Record<number, number>;
    }
  >;
}

/** Where other rules hold and strong creatures are, with its dungeons. */
export const inWilderness = ({ x, z }: Tile) =>
  x >= 2944 && x < 3392 && ((z >= 3520 && z < 3968) || (z >= 9920 && z < 10368));

export const spotKey = ({ x, z, level }: Spot) => `${x},${z},${level}`;

/** On the map, caves and cellars lie this far north of what they are under. */
const UNDER = 6400;
export const isUnderground = ({ z }: { z: number }): boolean => z >= UNDER;

/** The same place, or what is above it. Only for saying where something is, not for walking. */
export const aboveGround = <T extends { z: number }>(at: T): T =>
  isUnderground(at) ? { ...at, z: at.z - UNDER } : at;
