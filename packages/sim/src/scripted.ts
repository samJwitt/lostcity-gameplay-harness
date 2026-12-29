import type { QuestFacts, Spot } from '@harness/protocol';
import type { Host, Running, Value, Wait } from '@harness/knowledge';
import type { Land, Part, Thing } from './land.ts';

/** A character as the scripts have it. */
export interface Actor extends Spot {
  /** As the scripts call its type. */
  type: string;
  hp: number;
  most: number;
  /** Its own variables. */
  own?: Map<string, Value>;
  /** Where it was put into the world. */
  home: Spot;
  /** The tick at which a script last had it make a move that everybody sees. */
  stirred?: number;
  /** Its script for passing time runs every so many ticks. */
  timer?: number;
  /** What a script has told it to do, such as `none` for standing still. */
  mode?: string | undefined;
  /** The other character that its mode is about. */
  foe?: Actor | undefined;
  /** How it looks for whom to go for, if a script has set that. */
  hunt?: string | null;
}

/** What a script has at hand: who or what the player has clicked, and what was used. */
export interface About {
  npc?: Actor | null;
  loc?: Thing | null;
  /** Something on the ground. */
  obj?: { key: string; count: number; at: Spot; take: () => void; clear: () => void } | null;
  /** The item that was used on something. */
  used?: string | null;
  /** The item in the bag that was clicked. */
  slot?: string | null;
  /** The number of its slot, or of the button. */
  last?: number;
  /** The slot of the item that was used on something. */
  usedSlot?: number;
}

/** What the scripts do to the simulated game. */
export interface World {
  me(): Spot;
  tick(): number;
  /** Whether the player is just doing something, which is always between two ticks. */
  isBetween(): boolean;
  random(): number;
  /** Items by the names that scripts have for them. */
  count(where: 'inv' | 'bank' | 'worn', item: string): number;
  give(item: string, count: number): void;
  take(item: string, count: number): void;
  /** Puts something into the bank, wherever that is. */
  store(item: string, count: number): void;
  /** All that lies in the bank. */
  banked(): { key: string; count: number }[];
  free(): number;
  /** What all that is carried and worn weighs, in grams. */
  weight(): number;
  worn(slot: number): string | null;
  /** How many slots for what is worn are empty. */
  bare(): number;
  /** Wears what is in a slot of the bag. What was worn there comes into that slot. */
  wear(slot: number): void;
  /** What was worn is used up. */
  unwear(item: string): void;
  level(skill: string, isNow: boolean): number;
  /** Some characters talk differently with men and with women. */
  readonly isWoman: boolean;
  gain(skill: string, xp: number): void;
  heal(points: number): void;
  hurt(points: number): void;
  /** A skill other than hitpoints is worth that much more or less for a while. */
  sway(skill: string, by: number): void;
  /** What all that is worn adds to a setting, such as what makes prayers last. */
  bonus(setting: string): number;
  say(text: string): void;
  move(to: Spot): void;
  /** The character stops what it is doing. */
  halt(): void;
  /** The character is seen to do something. */
  animate(): void;
  /** Puts something on the ground, for so many ticks if that is not the usual time. */
  drop(item: string, count: number, at: Spot, ticks?: number): void;
  /** Whoever is about. With a place, also those there, however far away it is. */
  actors(at?: Spot): Actor[];
  /** Puts a character there, which leaves after so many ticks. */
  add(type: string, at: Spot, ticks: number): Actor | null;
  remove(actor: Actor): void;
  /** It has died. */
  bury(actor: Actor): void;
  /** It turns into another kind for so many ticks, with the health of that one or its own. */
  change(actor: Actor, type: string, ticks: number, isOther: boolean): void;
  attack(actor: Actor): void;
  /**
   * It hits the player with its weapon, or with a spell or an arrow, if it does not miss, and takes
   * so much at most.
   */
  hit(actor: Actor, how: 'blow' | 'range' | 'magic', most?: number): void;
  /** Whether an attack hits the player: by its weapon in three ways, by arrows, or by magic. */
  isHitBy(actor: Actor, style: number): boolean;
  /** How well the player is guarded against a style of fighting, by its number. */
  defends(style: number): number;
  isAngry(actor: Actor): boolean;
  /** It leaves the character alone. */
  calm(actor: Actor): void;
  /** It goes there, over so many ticks or at once. */
  send(actor: Actor, to: Spot, isAtOnce: boolean): void;
  /** Whether nothing stands in the way of looking from one place to the other. */
  sees(from: Spot, to: Spot): boolean;
  /** The player goes on to whom he has turned to, until so near, and then begins again. */
  goNearer(within: number): void;
  /** Where a character is walking to, or where it stands. */
  headsFor(actor: Actor): Spot;
  /** Whether one could walk straight from here to there. */
  leads(from: Spot, to: Spot): boolean;
  /** Whether something stands there, so that nobody can. */
  isBlocked(at: Spot): boolean;
  /** Something that lies there. */
  lying(item: string, at: Spot): About['obj'];
  /** Items in the bag by their slots. */
  slot(n: number): { key: string; count: number } | null;
  putSlot(n: number, item: string | null, count: number): void;
  things(at: Spot, radius: number): Thing[];
  /** Something looks different for so many ticks, or is not there at all. */
  become(thing: Thing, type: string | null, ticks: number): void;
  /** Puts a piece of scenery there, for so many ticks. */
  build(type: string, at: Spot, angle: number, ticks: number): void;
  /** With what the script says of the shop: stock, what it pays and asks, by how much, and title. */
  shop(actor: Actor, own?: string[]): void;
  bank(): void;
}

/** A script that is waiting without keeping the player from anything. */
interface Going {
  script: string;
  run: Running;
  about: About;
  other: About;
  at: number;
}

interface Queued {
  script: string;
  args: Value[];
  at: number;
}

/** Texts are shown in lines of about this length. */
const LINE = 60;
/** The journal shows so many of them, and leaves out the rest. */
const PAGE = 49;
/** About how wide a letter is, for texts that are broken by their width. */
const LETTER = 6;
const wrap = (text: string, most = LINE): string[] => {
  const lines: string[] = [];
  for (const part of text.split('|')) {
    let line = '';
    for (const word of part.split(' ')) {
      if (line && line.length + word.length >= most) {
        lines.push(line);
        line = '';
      }
      line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return lines;
};
const plain = (text: Value | undefined) =>
  String(text ?? '')
    .replace(/@\w{3}@/g, '')
    .replaceAll('\\n', ' ');

const isSpot = (v: Value | undefined): v is Spot => typeof v === 'object' && v !== null;
const far = (a: Spot, b: Spot) =>
  a.level === b.level ? Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z)) : Infinity;

/** How the game's lists write a value: places by the square of the map that they are in. */
const inList = (value: Value | undefined): string =>
  isSpot(value)
    ? [value.level, value.x >> 6, value.z >> 6, value.x & 63, value.z & 63].join('_')
    : String(value);
/** What the character itself holds things in. The scripts have more of their own. */
const ITS_OWN = /^(inv|worn|bank)$/;

/** Some of the slots for what is worn are never used. */
export const WORN_SLOTS = 14;

/** What scripts call a zone of 8 by 8 tiles. */
export const zoneOf = ({ x, z, level }: Spot) => [level, x >> 6, z >> 6, x & 56, z & 56].join('_');

/* eslint-disable require-yield */
function* nothing(...values: Value[]): Running {
  return values;
}
/* eslint-enable require-yield */

/** Conversations, quests and all else that the game's own scripts make of a click. */
/**
 * What a quest leaves behind apart from its own variable, where a later one needs it: the orbs, the
 * badges and all else in the wells of the Underground Pass, and the secret way up Death Plateau.
 */
const LEFT: Record<string, Record<string, number>> = {
  upass: { ibanmulti: 2 ** 22 - 2 },
  death: { death_map: 8 },
  // The guards of the ogre city let the character pass from then on.
  itwatchtower: { itwatchtower_bits: 2 << 10 },
  // Nobody gets to the swamp before Drezel has let him through the barrier.
  druidspirit: { priestperil: 61 },
};
/** Of all that the game does when a character logs in, what a quest waits for. */
const LOGIN = ['proc,start_king_messenger_timer'];

export class Scripted implements Host {
  readonly variables = new Map<string, Value>();
  /** What waits for the player, or null. */
  wait: Wait | null = null;
  /** The large window that a script has opened. */
  window: { name: string; text: string[] } | null = null;
  readonly #hidden = new Map<string, boolean>();
  readonly #pictures = new Map<string, number>();
  /** What goes on by itself: scripts that run every so many ticks. */
  readonly #timers = new Map<string, { every: number; at: number; args: Value[] }>();
  #zone = '';
  /** Runs when the character next walks. */
  #trap: string | null = null;
  readonly #land: Land;
  readonly #world: World;
  #run: Running | null = null;
  #until = 0;
  #about: About = {};
  /** What commands with a dot before their name are about. */
  #other: About = {};
  #queue: Queued[] = [];
  /** What characters are about to do. */
  #later: { script: string; npc: Actor; last: number; at: number }[] = [];
  /** Quests that the list shows as begun, which some do before they count. */
  #begun = new Set<string>();
  /** Scripts that wait without the player. */
  #going: Going[] = [];
  #texts = new Map<string, string>();
  /** What else holds things, such as the frame of a puzzle, by slots. */
  readonly #stores = new Map<string, ({ key: string; count: number } | null)[]>();
  /** Which of them a part of a window shows. */
  readonly #shows = new Map<string, string>();
  #found: (Actor | Thing)[] = [];
  /** A long text in lines, and how many of them go on a page. */
  #lines: string[] = [];
  #perPage = 1;
  /** The rows of a table that were found and not yet asked for. */
  #rows: string[] = [];
  /** Whether a script that looks for players has still to be told of the only one. */
  #isSeen = false;
  readonly #wanted = new Map<string, boolean>();
  readonly #variables: RegExp;
  /** Scripts that could not be run, for whoever writes the simulation. */
  readonly problems = new Set<string>();
  /** Commands that were taken for nothing. */
  readonly unknown = new Set<string>();

  constructor(land: Land, world: World, done: string[]) {
    this.#land = land;
    this.#world = world;
    this.#variables = new RegExp(`%(${land.quests.map((q) => q.variable).join('|')})\\b`);
    for (const quest of land.quests) {
      if (!done.includes(quest.name)) continue;
      this.variables.set(quest.variable, quest.complete);
      for (const [name, value] of Object.entries(LEFT[quest.key] ?? {})) {
        this.variables.set(name, value);
      }
    }
    for (const script of LOGIN.filter(land.library.has)) {
      this.#queue.push({ script, args: [], at: 0 });
    }
  }

  stage = (quest: QuestFacts): number => Number(this.variables.get(quest.variable) ?? 0);

  /** The quests as the colours of the list have them. */
  get quests(): { started: string[]; done: string[] } {
    const all = this.#land.quests.map((q) => ({ name: q.name, at: this.stage(q), q }));
    const isBegun = (at: number, key: string) => at > 0 || this.#begun.has(key);
    return {
      started: all.filter(({ at, q }) => isBegun(at, q.key) && at < q.complete).map((q) => q.name),
      done: all.filter(({ at, q }) => at >= q.complete).map((q) => q.name),
    };
  }

  /** Set by the script for an attack if the fight may begin. */
  fights = false;

  /** Whether something is being said, which the player has to read or to answer first. */
  get isTalking(): boolean {
    return this.wait !== null && this.wait.kind !== 'ticks';
  }

  /** Whether a talk with this one is going on. Others go their own ways meanwhile. */
  talksTo = (npc: Actor): boolean => this.wait !== null && this.#about.npc === npc;

  /** Whether the player can do nothing else now. */
  get isBusy(): boolean {
    return this.wait?.kind === 'ticks' && !this.wait.free;
  }

  /** Whether the player goes on with something by himself, such as fishing. */
  get isGoingOn(): boolean {
    return this.wait?.kind === 'ticks' && this.wait.free === true;
  }

  /** The script for a click, by its own name or that of its category. */
  find(trigger: string, key: string, category?: string | null): string | null {
    const { library } = this.#land;
    const names = [`${trigger},${key}`, ...(category ? [`${trigger},_${category}`] : [])];
    return names.find((n) => library.has(n)) ?? null;
  }

  /**
   * Whether a script is part of a quest, so that nothing else may stand in for it. Some call one of
   * a quest's own, such as a ladder that puts a prisoner at its top.
   */
  isOfQuest(script: string): boolean {
    const known = this.#wanted.get(script);
    if (known !== undefined) return known;
    const { library } = this.#land;
    const is =
      library.file(script).startsWith('quests/') ||
      [...library.source(script).matchAll(/~(\w+)/g)].some(
        ([, name]) =>
          library.has(`proc,${name}`) && library.file(`proc,${name}`).startsWith('quests/'),
      ) ||
      [...library.reach(script, 40)].some(
        (s) => !s.startsWith('proc,') && this.#variables.test(library.source(s)),
      );
    this.#wanted.set(script, is);
    return is;
  }

  start(script: string, about: About, args: Value[] = []): void {
    this.stop();
    this.#closed = false;
    this.#about = about;
    this.#other = {};
    this.#run = this.#land.library.run(script, args, this);
    this.#go(0);
  }

  /** The player has turned to something else. */
  stop(): void {
    this.#run = this.wait = this.window = null;
  }

  /**
   * Run something that belongs to a character and does not wait for the player. When it takes hold
   * of him, or has something to say to him, the rest of it is his own script.
   */
  atOnce(
    script: string,
    about: About,
    args: Value[] = [],
    then: (values: Value[]) => void = () => {},
  ): void {
    this.#drive(
      { script, run: this.#land.library.run(script, args, this), about, other: {} },
      then,
    );
  }

  /** What a character does by itself when something happens to it. It may take its time. */
  react(script: string, npc: Actor, last: number): void {
    this.#begin(script, { npc, last });
  }

  /** Whether a character does not mind being attacked: its script for that does nothing. */
  isPatient(type: string): boolean {
    const script = this.find('ai_queue1', type, this.#land.creatures.get(type)?.category);
    return script !== null && this.#land.library.source(script).trim() === '';
  }

  /** Run what goes on by itself. It may take its time, unless somebody waits for what comes of it. */
  #drive(
    { script, run, about, other }: Omit<Going, 'at'>,
    then: (values: Value[]) => void,
    { takesTime = false, hasPlayer = false } = {},
  ): void {
    const { isTalking } = this;
    const before = [this.#about, this.#run, this.wait, this.#other, this.#grip] as const;
    const grip = { hasPlayer, ends: false };
    this.#about = about;
    this.#other = other;
    this.#grip = grip;
    let isHis = false;
    this.#guard(script, () => {
      let step = run.next(1);
      while (!step.done) {
        const wait = step.value;
        const isFree = wait.kind === 'ticks' && wait.free;
        if (isFree && takesTime) {
          const at = this.#world.tick() + wait.ticks;
          this.#going.push({ script, run, about: this.#about, other: this.#other, at });
          return;
        }
        if (!isFree && grip.hasPlayer) break;
        if (!isTalking && wait.kind !== 'ticks') break;
        step = run.next(1);
      }
      if (step.done) return then(step.value);
      isHis = true;
      this.#run = run;
      this.#pend(step.value);
    });
    this.#grip = before[4];
    if (isHis) return;
    [this.#about, this.#run, this.wait, this.#other] = before;
    if (grip.ends) this.#run = this.wait = null;
  }
  /** Set while a script runs that is not the player's own: whether it has him, or ends his talk. */
  #grip: { hasPlayer: boolean; ends: boolean } | null = null;

  #pend(wait: Wait | null): void {
    this.wait = wait;
    if (!wait) this.#run = null;
    // What the player does counts for the tick that comes next, so a pause begins with that one.
    const now = this.#world.tick() + Number(this.#world.isBetween());
    if (wait?.kind === 'ticks') this.#until = now + wait.ticks;
  }

  /** The parts of the open window that can be seen. What is in a hidden part is not there either. */
  get #seen(): Part[] {
    const all = (this.window && this.#land.windows.get(this.window.name)?.parts) ?? [];
    const isHidden = (p: Part): boolean => {
      const around = all.find((q) => q.key === p.layer);
      return (this.#hidden.get(p.key) ?? p.hidden) || (around !== undefined && isHidden(around));
    };
    return all.filter((p) => !isHidden(p));
  }

  /** What the open window shows, or null if it is none of the game's own. */
  get parts(): {
    id: number;
    text: string[];
    buttons: Part[];
    pictures?: Record<number, number>;
  } | null {
    const all = this.window && this.#land.windows.get(this.window.name);
    if (!all) return null;
    const parts = this.#seen.map((p) => ({ ...p, text: this.#texts.get(p.key) ?? p.text }));
    const pictures = parts.flatMap(({ key, id, picture }): [number, number][] => {
      const now = this.#pictures.get(key) ?? picture;
      return now === null ? [] : [[id, now]];
    });
    return {
      id: all.id,
      text: parts.map((p) => p.text).filter(Boolean),
      buttons: parts.filter((p) => p.kind !== null),
      ...(pictures.length > 0 && { pictures: Object.fromEntries(pictures) }),
    };
  }

  /** Things that lie in the open window, by the number of its part and the slot. */
  get lying(): { part: number; slot: number; key: string; count: number; hasMenu: boolean }[] {
    return this.#seen.flatMap(({ key, id: part, hasMenus: hasMenu }) =>
      (this.#stores.get(this.#shows.get(key) ?? '') ?? []).flatMap((it, slot) =>
        it ? [{ part, slot, hasMenu, ...it }] : [],
      ),
    );
  }

  /** The player chooses an entry of the menu of one of them. The window stays open meanwhile. */
  touch(part: number, slot: number, entry: number): boolean {
    const it = this.lying.find((l) => l.hasMenu && l.part === part && l.slot === slot);
    const script =
      it && this.find(`opheld${entry}`, it.key, this.#land.itemParam(it.key, 'category'));
    if (!script) return false;
    const { window } = this;
    this.start(script, { slot: it.key, last: slot });
    if (this.window === null && !this.#closed) this.window = window;
    return true;
  }

  #store(name: Value | undefined): ({ key: string; count: number } | null)[] {
    const known = this.#stores.get(String(name));
    if (known) return known;
    const size = this.#land.slotsOf(String(name));
    const made = Array.from({ length: size }, () => null);
    this.#stores.set(String(name), made);
    return made;
  }

  /** Put things into a store that is none of the character's own, as far as there is room. */
  #put(name: string, item: string, count: number): void {
    const slots = this.#store(name);
    const { stacks } = this.#land.item(this.#land.nameOf(item));
    if (stacks || this.#land.stacksAll(name)) {
      const pile = slots.find((it) => it?.key === item);
      if (pile) pile.count += count;
      else if (slots.includes(null)) slots[slots.indexOf(null)] = { key: item, count };
      return;
    }
    for (let i = 0; i < count && slots.includes(null); i++) {
      slots[slots.indexOf(null)] = { key: item, count: 1 };
    }
  }

  /** The player presses a button in the open window. */
  press(component: number): boolean {
    const part = this.parts?.buttons.find((p) => p.id === component);
    if (!part) return false;
    if (part.kind === 'close') this.close();
    else if (part.kind === 'continue' && this.wait) this.#go(1);
    else {
      if (part.sets) this.variables.set(part.sets.variable, part.sets.value);
      const script = `if_button,${part.key}`;
      const { window } = this;
      if (this.#land.library.has(script)) this.start(script, { ...this.#about, last: component });
      // Unless the script has closed it or opened another, the window stays.
      if (this.window === null && !this.#closed) this.window = window;
    }
    return true;
  }
  #closed = false;

  close(): void {
    const name = this.window?.name;
    this.window = null;
    if (name && this.#land.library.has(`if_close,${name}`)) this.start(`if_close,${name}`, {});
  }

  /** The character is at another place than before. */
  arrive(at: Spot, isWalk: boolean): void {
    if (isWalk && this.#trap) {
      const script = `walktrigger,${this.#trap}`;
      this.#trap = null;
      this.#queue.push({ script, args: [], at: this.#world.tick() });
    }
    const zone = zoneOf(at);
    if (zone === this.#zone) return;
    const square = (z: string) => z.split('_').slice(0, 3).join('_');
    const leaves = [`zoneexit,${this.#zone}`];
    const enters = [`zone,${zone}`];
    if (square(zone) !== square(this.#zone)) {
      leaves.push(`mapzoneexit,${square(this.#zone).replace(/^\d+/, '0')}`);
      enters.push(`mapzone,${square(zone).replace(/^\d+/, '0')}`);
    }
    this.#zone = zone;
    for (const script of [...leaves, ...enters]) {
      const { library } = this.#land;
      // Most only choose the music.
      if (
        !library.has(script) ||
        /^\s*@music_playbyregion\(coord\);\s*$/.test(library.source(script))
      )
        continue;
      this.#queue.push({ script, args: [], at: this.#world.tick() });
    }
  }

  /**
   * Some creatures look for others, and tell their own script of it. What they look for in the
   * player is known by the world.
   */
  #look(npc: Actor): void {
    const mode = npc.hunt && this.#land.hunts.get(npc.hunt)?.lines;
    if (!mode || this.#world.isAngry(npc)) return;
    const { type, rate = 1, check_npc, check_vis, find_newmode = '' } = Object.fromEntries(mode);
    const [, queue] = /^queue(\d+)$/.exec(find_newmode) ?? [];
    if (type !== 'npc' || !queue || this.#world.tick() % Number(rate) !== 0) return;
    const range = Number(this.#configOf(npc.type, 'huntrange') ?? 5);
    const isFound = this.#near(npc)
      .filter((n) => n.type === check_npc && far(n, npc) <= range)
      .some((n) => (check_vis ?? 'off') === 'off' || this.#world.sees(npc, n));
    const script = isFound && this.find(`ai_queue${queue}`, npc.type);
    if (script) this.#begin(script, { npc });
  }

  /** What characters nearby do as time passes. */
  live(actors: Actor[]): void {
    const tick = this.#world.tick();
    for (const npc of actors) {
      const { type } = npc;
      if (!npc.own) {
        npc.own = new Map();
        const begins = this.find('ai_spawn', type, this.#land.creatures.get(type)?.category);
        if (begins) this.#begin(begins, { npc });
      }
      this.#look(npc);
      const every = npc.timer ?? Number(this.#configOf(type, 'timer') ?? 0);
      if (every <= 0 || tick % every !== 0) continue;
      const script = this.find('ai_timer', type, this.#land.creatures.get(type)?.category);
      if (script) this.#begin(script, { npc });
    }
    const goesOn = this.#going.filter((g) => g.at <= tick);
    this.#going = this.#going.filter((g) => g.at > tick);
    for (const going of goesOn) this.#drive(going, () => {}, { takesTime: true });
    const due = this.#later.filter((l) => l.at <= tick);
    this.#later = this.#later.filter((l) => l.at > tick);
    for (const { script, npc, last } of due) this.#begin(script, { npc, last });
    for (const [name, timer] of this.#timers) {
      if (tick < timer.at) continue;
      const script = ['timer', 'softtimer'].map((k) => `${k},${name}`).find(this.#land.library.has);
      // The hard ones wait until the player has nothing else to do, and are then his own.
      const isHard = script?.startsWith('timer,') ?? false;
      if (isHard && (this.wait || this.window)) continue;
      timer.at = tick + timer.every;
      if (script) this.#begin(script, {}, timer.args, isHard);
    }
  }

  #begin(script: string, about: About, args: Value[] = [], hasPlayer = false): void {
    const run = this.#land.library.run(script, args, this);
    const how = { takesTime: true, hasPlayer };
    this.#drive({ script, run, about, other: {} }, () => {}, how);
  }

  /** The number of a character, by which scripts find it again. */
  #numberOf(npc: Actor): number {
    const known = this.#numbers.get(npc) ?? this.#numbers.size + 1;
    this.#numbers.set(npc, known);
    return known;
  }
  readonly #numbers = new Map<Actor, number>();

  readonly #configOf = (type: string, key: string) =>
    this.#land.creatures.get(type)?.config.lines.find(([k]) => k === key)?.[1];

  /** Whether the scripts let a creature be fought now, with a spell or without. They say why not. */
  mayAttack(npc: Actor, withSpell = false): boolean {
    const script = `proc,npc_is_attackable${withSpell ? '_opt' : ''}`;
    if (!this.#land.library.has(script)) return true;
    let may = true;
    this.atOnce(script, { npc }, [], ([is]) => void (may = is !== false));
    return may;
  }

  /** What a hit on a character comes to, by the game's own rules for special ones. */
  damage(npc: Actor, kind: 'melee' | 'ranged' | 'magic', most: number, spell = 0): number {
    if (!this.#land.library.has(`proc,pvm_${kind}_damage`)) {
      return Math.floor(this.#world.random() * (most + 1));
    }
    let all = 0;
    const args = kind === 'magic' ? [spell, most] : [most];
    this.atOnce(`proc,pvm_${kind}_damage`, { ...this.#about, npc }, args, ([n]) => {
      all = Number(n ?? 0);
    });
    return all;
  }

  step(): void {
    const { tick } = this.#world;
    if (this.wait?.kind === 'ticks' && tick() >= this.#until) this.#go(0);
    // All that is due is run at once. It does not end work that goes on by itself.
    while ((!this.#run || this.isGoingOn) && !this.window) {
      const next = this.#queue.findIndex((q) => tick() >= q.at);
      if (next < 0) return;
      const [{ script, args }] = this.#queue.splice(next, 1) as [Queued];
      if (this.isGoingOn) this.atOnce(script, this.#about, args);
      else this.start(script, this.#about, args);
    }
  }

  /** The player has read a page, or answered: with the number of the choice, from 1. */
  answer(choice: number): void {
    if (this.wait && this.wait.kind !== 'ticks') this.#go(choice);
  }

  #guard(script: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.problems.add(`${script}: ${error instanceof Error ? error.message : 'unknown'}`);
      this.stop();
    }
  }

  #go(answer: number): void {
    this.#guard('script', () => {
      const step = this.#run?.next(answer);
      this.#pend(step && !step.done ? step.value : null);
    });
  }

  get(variable: string): Value {
    if (/^(npc_aggressive_player|npc_attacking_uid)$/.test(variable)) {
      const { npc } = this.#about;
      // The first is whoever has attacked it, and the second is whom it attacks.
      const isAfter = npc && variable === 'npc_attacking_uid' && this.#world.isAngry(npc);
      const fights = isAfter || (npc && npc.hp < npc.most);
      return npc?.own?.get(variable) ?? (fights ? 'player' : null);
    }
    if (variable === 'qp') {
      const isDone = (q: QuestFacts) => this.stage(q) >= q.complete;
      return this.#land.quests.filter(isDone).reduce((n, q) => n + q.points, 0);
    }
    if (variable.startsWith('.'))
      return this.#other.npc?.own?.get(variable.slice(1)) ?? this.#start(variable.slice(1));
    if (variable.startsWith('npc_')) {
      const { npc } = this.#about;
      const own = npc?.own?.get(variable);
      if (own !== undefined) return own;
      // The script of its birth notes that place.
      return variable === 'npc_start_coord' && npc ? { ...npc.home } : this.#start(variable);
    }
    // As equip.rs2 has it.
    if (variable === 'prayer_drain_resistance') return 60 + 2 * this.#world.bonus('prayerbonus');
    return this.variables.get(variable) ?? this.#start(variable);
  }

  #start = (variable: string): Value => (this.#land.vacant.has(variable) ? null : 0);

  set(variable: string, value: Value): void {
    if (/^\.?npc_/.test(variable)) {
      const { npc } = variable.startsWith('.') ? this.#other : this.#about;
      if (npc) (npc.own ??= new Map()).set(variable.replace('.', ''), value);
      return;
    }
    this.variables.set(variable, value);
  }

  own(name: string, args: Value[]): Running | undefined {
    const [a, b, c] = args;
    switch (name) {
      case 'command,p_delay':
        return this.#pause(Number(a) + 1);
      // One entry of a table may be several values.
      case 'command,db_getfield':
        return nothing(...(this.#land.tables.entries(String(a), String(b))[Number(c)] ?? [null]));
      case 'command,p_arrivedelay':
        return this.#pause(1);
      case 'command,p_pausebutton':
        return this.#hold();
      case 'command,p_countdialog':
        return this.#count();
      case 'command,world_delay':
      case 'command,npc_delay':
        return this.#pause(Number(a ?? 0) + 1, true);
      case 'command,p_oploc':
      case 'command,p_opnpc':
      case 'command,p_opheld':
        return this.#again(name.slice('command,p_'.length), Number(a));
      case 'proc,chatplayer':
        return this.#page('player', a);
      case 'proc,chatnpc':
      case 'proc,chatnpcnoturn':
      case 'proc,chatnpcrange':
        return this.#page('npc', a);
      case 'proc,chatnpc_specific':
        return this.#page(plain(a), c);
      case 'proc,mesbox':
        return this.#page('', a);
      case 'proc,objbox':
        return this.#page('', b);
      case 'proc,doubleobjbox':
        return this.#page('', c);
      case 'proc,quest_journal':
        this.window = { name: 'journal', text: [plain(a), ...wrap(plain(b)).slice(0, PAGE)] };
        return nothing();
      case 'proc,npc_death':
        if (this.#about.npc) this.#world.bury(this.#about.npc);
        return nothing();
      case 'proc,openshop_activenpc':
      case 'proc,openshop':
        if (this.#about.npc) this.#world.shop(this.#about.npc, args.map(String));
        return nothing();
      case 'label,openbank':
        this.#world.bank();
        return nothing();
      case 'proc,npc_default_damage':
        if (this.#about.npc) this.#about.npc.hp -= Number(a);
        return nothing();
      case 'label,player_combat_start':
      case 'label,player_combat_start_ap':
      case 'label,player_combat_start_nomulti':
      case 'label,player_combat_start_ap_nomulti':
      case 'proc,player_combat_chompybird':
        this.fights = true;
        return nothing();
      case 'proc,npc_meleeattack':
        return this.#hitting('blow');
      case 'proc,npc_rangeattack':
        return this.#hitting('range');
      case 'proc,npc_cast_spell':
      case 'proc,npc_cast_spell_with_forced_max_hit':
        return this.#hitting('magic', Number(b), Number(args[2] ?? this.#mostOf(a)));
      case 'proc,npc_player_hit_roll':
        return nothing(this.#about.npc ? this.#world.isHitBy(this.#about.npc, Number(a)) : false);
      case 'proc,pvm_defence_roll':
        return nothing(this.#world.defends(Number(a)));
      // How strong the player is in a fight is reckoned elsewhere, and pictures are not shown.
      case 'proc,player_combat_stat':
      case 'proc,headicon_add':
      case 'proc,headicon_del':
        return nothing();
      // Whether somebody else fights there is looked at before each blow.
      case 'proc,npc_check_notcombat':
      case 'proc,npc_check_notcombat_self':
      case 'proc,player_in_combat_check':
        return nothing(true);
      // The arrow is there at once.
      case 'proc,playerhit_n_ranged':
        this.#world.hurt(Number(b));
        return nothing();
      case 'proc,equip':
        this.#world.wear(Number(a));
        return nothing();
      case 'proc,damage_self':
        this.#world.hurt(Number(a));
        return nothing();
    }
    const choice = /^proc,p_choice(\d)(_header)?$/.exec(name);
    if (choice) return this.#ask(args, Number(choice[1]), choice[2] !== undefined);
    const jump = /^label,multi(\d)$/.exec(name);
    if (jump) return this.#lead(args);
    return undefined;
  }

  /**
   * Some tile where one can stand, so far from here, or this one if chance finds none. One could
   * walk straight there with 0, and look there with 1.
   */
  #freeAround(at: Spot, least: number, most: number, how: number): Spot {
    const some = () => Math.floor(this.#world.random() * (2 * most + 1)) - most;
    for (let i = 0; i < 50; i++) {
      const to = { ...at, x: at.x + some(), z: at.z + some() };
      if (far(to, at) < least || this.#world.isBlocked(to)) continue;
      const isOpen = [this.#world.leads, this.#world.sees][how];
      if (!isOpen || isOpen(at, to)) return to;
    }
    return at;
  }

  /** A character attacks in a usual way, and has to wait for the next time. */
  #hitting(how: 'blow' | 'range' | 'magic', every?: number, most?: number): Running {
    const { npc } = this.#about;
    if (!npc) return nothing();
    // Spells and arrows are not let off before their time, whatever the creature's own script does.
    const next = Number(npc.own?.get('npc_action_delay') ?? 0);
    if (how !== 'blow' && next > this.#world.tick()) return nothing();
    const rate = every ?? Number(this.command('npc_param', ['attackrate']) ?? 4);
    this.set('npc_action_delay', this.#world.tick() + rate);
    this.#world.hit(npc, how, most);
    return nothing();
  }

  /** The most that a spell takes. */
  #mostOf(spell: Value | undefined): number {
    const { tables } = this.#land;
    const [row] = tables.rowsWith('magic_spell_table:spell', spell ?? null);
    return Number(row && tables.entries(row, 'magic_spell_table:maxhit')[0]?.[0]) || 0;
  }

  /** A character attacks as its own script says. False if it did not get to it. */
  fight(npc: Actor, script: string): boolean {
    const next = () => Number(npc.own?.get('npc_action_delay') ?? 0);
    const before = next();
    this.atOnce(script, { npc });
    return next() > before;
  }

  /** A character does to another what its mode says. */
  meet(npc: Actor, script: string, foe: Actor): void {
    const run = this.#land.library.run(script, [], this);
    this.#drive({ script, run, about: { npc }, other: { npc: foe } }, () => {});
  }

  *#pause(ticks: number, free = false): Running {
    yield { kind: 'ticks', ticks, free };
    return [];
  }

  /** Wait for the button to go on with in the open window, if it has one. */
  *#hold(): Running {
    const isThere = this.parts?.buttons.some((b) => b.kind === 'continue');
    yield isThere ? { kind: 'button' } : { kind: 'ticks', ticks: 1 };
    return [];
  }

  *#count(): Running {
    const last = yield { kind: 'number' };
    this.#about = { ...this.#about, last };
    return [];
  }

  /** Click on the same thing once more, maybe with another entry of its menu, in the next tick. */
  *#again(kind: string, entry: number): Running {
    const { npc, loc, slot } = this.#about;
    const key = kind === 'oploc' ? loc?.type.key : kind === 'opnpc' ? npc?.type : slot;
    const category = npc ? this.#land.creatures.get(npc.type)?.category : loc?.type.category;
    const script = key && this.find(`${kind}${entry}`, key, category);
    if (!script) return [];
    yield { kind: 'ticks', ticks: 1, free: true };
    return yield* this.#land.library.run(script, [], this);
  }

  *#page(who: string, text: Value | undefined): Running {
    this.window = null;
    yield { kind: 'page', who, text: plain(text).replaceAll('|', ' ') };
    return [];
  }

  *#ask(args: Value[], count: number, hasTitle: boolean): Running {
    const pairs = Array.from({ length: count }, (_, i) => [args[2 * i], args[2 * i + 1]] as const);
    const title = hasTitle ? plain(args[2 * count]) : 'Select an Option';
    const choices = pairs.map(([text]) => plain(text));
    const chosen = yield { kind: 'choice', title, choices };
    return [pairs[chosen - 1]?.[1] ?? null];
  }

  *#lead(args: Value[]): Running {
    const count = args.length / 2;
    const [label] = yield* this.#ask(args, count, false);
    return yield* this.#land.library.run(`label,${String(label)}`, [], this);
  }

  command(name: string, args: Value[]): Value | undefined {
    if (name.startsWith('.')) {
      [this.#about, this.#other] = [this.#other, this.#about];
      const answer = this.command(name.slice(1), args);
      [this.#about, this.#other] = [this.#other, this.#about];
      return answer;
    }
    const { npc = null, loc = null, obj = null } = this.#about;
    const world = this.#world;
    const [a, b, c] = args;
    const key = String(a);
    switch (name) {
      case 'coord':
        return world.me();
      case 'db_find':
      case 'db_find_with_count':
        this.#rows = this.#land.tables.rowsWith(key, b ?? null);
        return this.#rows.length;
      case 'db_find_refine':
      case 'db_find_refine_with_count': {
        const also = this.#land.tables.rowsWith(key, b ?? null);
        this.#rows = this.#rows.filter((row) => also.includes(row));
        return this.#rows.length;
      }
      case 'db_listall':
      case 'db_listall_with_count':
        this.#rows = this.#land.tables.rows(key);
        return this.#rows.length;
      case 'db_findnext':
        return this.#rows.shift() ?? null;
      case 'db_getfieldcount':
        return this.#land.tables.entries(key, String(b)).length;
      case 'map_clock':
        return world.tick();
      case 'map_members':
      case 'playercount':
        return 1;
      case 'busy':
        return this.wait !== null || this.window !== null;
      case 'distance':
        return isSpot(a) && isSpot(b) ? far(a, b) : null;
      case 'finduid':
        return true;
      case 'lineofwalk':
        return isSpot(a) && isSpot(b) && world.leads(a, b);
      case 'lineofsight':
        return isSpot(a) && isSpot(b) && world.sees(a, b);
      case 'map_blocked':
        return isSpot(a) && world.isBlocked(a);
      case 'p_finduid':
        // Nobody gets hold of the player while he is busy with something else.
        if (this.#grip && !this.#grip.hasPlayer) this.#grip.hasPlayer = !this.#run && !this.window;
        return this.#grip?.hasPlayer ?? true;
      case 'uid':
        return 'player';
      case 'displayname':
        return 'Bot';
      case 'gender':
        return Number(world.isWoman);
      case 'text_gender':
        return (world.isWoman ? b : a) ?? '';
      case 'random':
        return Math.floor(world.random() * Number(a));
      case 'randominc':
        return Math.floor(world.random() * (Number(a) + 1));
      case 'last_useitem':
        return this.#about.used ?? null;
      case 'last_item':
        return this.#about.slot ?? null;
      case 'last_useslot':
        return this.#about.usedSlot ?? 0;
      case 'last_int':
      case 'last_slot':
      case 'last_com':
        return this.#about.last ?? 0;
      case 'mes':
        world.say(plain(a));
        return null;
      case 'if_close':
        this.window = null;
        this.#closed = true;
        if (this.#grip && this.wait && this.wait.kind !== 'ticks') {
          this.#run = this.wait = null;
          this.#grip.ends = true;
        }
        return null;
      case 'if_sethide':
        this.#hidden.set(key, b === true);
        return null;
      case 'if_setmodel':
        if (typeof b === 'number') this.#pictures.set(key, b);
        return null;
      case 'if_settext':
        this.#texts.set(key, plain(b));
        return null;
      case 'split_init':
        this.#lines = wrap(plain(a), Number(b) / LETTER);
        this.#perPage = Number(c);
        return null;
      case 'split_pagecount':
        return Math.ceil(this.#lines.length / this.#perPage);
      case 'split_get':
        return this.#lines[Number(a) * this.#perPage + Number(b)] ?? '';
      case 'if_openmain': {
        const own = [...this.#texts].filter(([part]) => part.startsWith(`${key}:`));
        this.window = { name: key, text: own.map(([, text]) => text).filter(Boolean) };
        this.#closed = true;
        return null;
      }
      case 'queue':
      case 'weakqueue':
      case 'strongqueue':
      case 'longqueue':
        // The simulated game sees to it that the player hits back.
        if (key === 'playerhit_n_retaliate') return null;
        this.#queue.push({
          ...{ script: `queue,${key}`, args: args.slice(2) },
          at: world.tick() + Math.max(1, Number(b)),
        });
        return null;

      case 'inv_transmit':
        this.#shows.set(String(b), key);
        return null;
      case 'inv_clear':
        if (!ITS_OWN.test(key)) this.#store(a).fill(null);
        return null;
      case 'inv_movetoslot': {
        if (ITS_OWN.test(key) || ITS_OWN.test(String(b))) return null;
        // The two change places.
        const [from, to, i, j] = [this.#store(a), this.#store(b), Number(c), Number(args[3])];
        [from[i], to[j]] = [to[j] ?? null, from[i] ?? null];
        return null;
      }
      case 'inv_total':
        return a === 'inv' || a === 'bank' || a === 'worn'
          ? world.count(a, String(b))
          : this.#store(a).reduce((n, it) => n + (it && it.key === b ? it.count : 0), 0);
      case 'inv_freespace':
        if (!ITS_OWN.test(key)) return this.#store(a).filter((it) => it === null).length;
        return a === 'worn' ? world.bare() : world.free();
      case 'weight':
        return world.weight();
      case 'inv_add':
        if (a === 'inv') world.give(String(b), Number(c));
        else if (!ITS_OWN.test(key)) this.#put(key, String(b), Number(c));
        return null;
      case 'inv_del':
        if (a === 'inv') world.take(String(b), Number(c));
        if (a === 'worn') world.unwear(String(b));
        return null;
      // Notes are the thing itself here.
      case 'oc_uncert':
        return a ?? null;
      case 'inv_moveitem_uncert':
      case 'inv_moveitem': {
        // Only what is there goes over.
        const isOwn = a === 'inv' || a === 'worn';
        const n = Math.min(Number(args[3]), isOwn ? world.count(a, String(c)) : Infinity);
        if (n <= 0) return null;
        if (a === 'inv') world.take(String(c), n);
        if (a === 'worn') world.unwear(String(c));
        if (b === 'inv') world.give(String(c), n);
        if (b === 'bank') world.store(String(c), n);
        return null;
      }
      case 'inv_itemspace':
        return this.#overflow(String(b), Number(c)) === 0;
      case 'inv_itemspace2':
        // The bank here has room for all of it.
        return a === 'bank' ? 0 : this.#overflow(String(b), Number(c));
      case 'inv_getobj':
        if (!ITS_OWN.test(key)) return this.#store(a)[Number(b)]?.key ?? null;
        return a === 'worn'
          ? world.worn(Number(b))
          : a === 'inv'
            ? (world.slot(Number(b))?.key ?? null)
            : null;
      case 'inv_changeslot':
        return null;
      case 'inv_size':
        if (!ITS_OWN.test(key)) return this.#store(a).length;
        return a === 'worn' ? WORN_SLOTS : 28;
      // Whatever does not fit into the bag falls to the ground.
      case 'inv_movefromslot': {
        if (ITS_OWN.test(key)) return this.#unknown(name);
        const it = this.#store(a)[Number(c)];
        if (!it) return null;
        this.#store(a)[Number(c)] = null;
        if (b === 'inv') world.give(it.key, it.count);
        else if (b === 'bank') world.store(it.key, it.count);
        else this.#put(String(b), it.key, it.count);
        return null;
      }
      case 'inv_getnum':
        if (!ITS_OWN.test(key)) return this.#store(a)[Number(b)]?.count ?? 0;
        if (a === 'worn') {
          const item = world.worn(Number(b));
          return item === null ? 0 : world.count('worn', item);
        }
        return a === 'inv' ? (world.slot(Number(b))?.count ?? 0) : 0;
      case 'inv_delslot':
        if (a === 'inv') world.putSlot(Number(b), null, 0);
        return null;
      case 'inv_setslot':
        if (!ITS_OWN.test(key)) {
          this.#store(a)[Number(b)] = c ? { key: String(c), count: Number(args[3]) } : null;
        }
        if (a === 'inv') world.putSlot(Number(b), c === null ? null : String(c), Number(args[3]));
        return null;
      case 'inv_dropslot': {
        const it = a === 'inv' ? world.slot(Number(c)) : null;
        if (!it || !isSpot(b)) return null;
        world.putSlot(Number(c), null, 0);
        world.drop(it.key, it.count, b);
        return null;
      }
      case 'inv_totalcat': {
        const isOfKind = (item: string | null | undefined) =>
          item && this.#land.itemParam(item, 'category') === b;
        const slots = Array.from({ length: 28 }, (_, i) => i);
        if (a === 'worn') return slots.filter((i) => isOfKind(world.worn(i))).length;
        const all =
          a === 'inv'
            ? slots.map((i) => world.slot(i))
            : a === 'bank'
              ? world.banked()
              : this.#store(a);
        return all.reduce((n, s) => n + (s && isOfKind(s.key) ? s.count : 0), 0);
      }
      case 'oc_category':
        return this.#land.itemParam(key, 'category') ?? null;
      case 'lc_category':
        return this.#land.types.get(key)?.category ?? null;
      case 'oc_cost':
        return this.#land.item(this.#land.nameOf(key)).value;
      case 'oc_debugname':
        return key;
      case 'oc_tradeable':
        return this.#land.itemParam(key, 'tradeable') !== 'no';
      case 'oc_members':
        return this.#land.itemParam(key, 'members') === 'yes';

      case 'stat':
      case 'stat_base':
        return world.level(key, name === 'stat');
      case 'stat_advance':
        world.gain(key, Number(b) / 10);
        return null;
      case 'stat_heal':
      case 'stat_add':
      case 'stat_boost':
      case 'stat_sub':
      case 'stat_drain':
        this.#sway(name, key, Number(b), Number(c ?? 0));
        return null;
      case 'damage':
        if (a === 'player') world.hurt(Number(c));
        return null;
      case 'stat_random': {
        // The chance goes up with the level, from one number of 256 to the other.
        const [now, low, high] = [world.level(key, true), Number(b), Number(c)];
        const points = Math.floor((low * (99 - now)) / 98) + Math.floor((high * (now - 1)) / 98);
        return points >= Math.floor(world.random() * 256);
      }
      case 'bitcount':
        return (Number(a) >>> 0).toString(2).replaceAll('0', '').length;
      case 'scale':
        return Math.trunc((Number(a) * Number(c)) / Number(b));
      case 'abs':
        return Math.abs(Number(a));
      case 'pow':
        return Number(a) ** Number(b);

      case 'settimer':
      case 'softtimer':
        this.#timers.set(key, {
          ...{ every: Math.max(1, Number(b)), args: args.slice(2) },
          at: world.tick() + Math.max(1, Number(b)),
        });
        return null;
      case 'cleartimer':
      case 'clearsofttimer':
        this.#timers.delete(key);
        return null;
      case 'gettimer':
        return this.#timers.get(key)?.every ?? -1;
      case 'getqueue':
        return this.#queue.filter((q) => q.script === `queue,${key}`).length;
      case 'clearqueue':
        this.#queue = this.#queue.filter((q) => q.script !== `queue,${key}`);
        return null;
      case 'walktrigger':
        this.#trap = key;
        return null;
      case 'map_findsquare':
        return isSpot(a) ? this.#freeAround(a, Number(b), Number(c), Number(args[3])) : null;

      case 'p_teleport':
      case 'p_telejump':
      case 'p_walk':
        if (isSpot(a)) world.move(a);
        return null;
      case 'p_stopaction':
      case 'p_clearpendingaction':
        world.halt();
        return null;
      case 'p_exactmove':
        if (isSpot(b)) world.move(b);
        return null;

      case 'oc_name':
        return this.#land.nameOf(key);
      case 'struct_param':
        return this.#setting(this.#land.struct(key, String(b)), String(b));
      case 'enum':
        return this.#setting(this.#land.lookUp(String(c), inList(args[3])), '');
      case 'enum_getoutputcount':
        return this.#land.sizeOf(key);
      case 'nc_param':
        return this.#setting(
          this.#paramOf(this.#land.creatures.get(key)?.config, String(b)),
          String(b),
        );
      case 'nc_name':
        return this.#land.creatures.get(key)?.name ?? key;
      case 'nc_category':
        return this.#land.creatures.get(key)?.category ?? null;
      case 'oc_param':
        return this.#setting(this.#land.itemParam(key, String(b)), String(b));
      case 'lc_param':
        return this.#setting(
          this.#paramOf(this.#land.types.get(key)?.config, String(b)),
          String(b),
        );

      case 'npc_hasop':
        return Boolean(npc && this.#configOf(npc.type, `op${Number(a)}`));
      case 'npc_type':
        return npc?.type ?? null;
      case 'npc_name':
        return npc ? (this.#land.creatures.get(npc.type)?.name ?? '') : '';
      case 'npc_coord':
        return npc && { x: npc.x, z: npc.z, level: npc.level };
      case 'npc_category':
        return npc ? (this.#land.creatures.get(npc.type)?.category ?? null) : null;
      case 'map_multiway':
        return isSpot(a) && this.#land.multi.has(zoneOf(a));
      case 'npc_uid':
        return npc && this.#numberOf(npc);
      case 'npc_range':
        return npc && isSpot(a) ? far(npc, a) : null;
      case 'npc_findhero':
        return 1;
      case 'npc_param':
        return this.#setting(
          this.#paramOf(npc && this.#land.creatures.get(npc.type)?.config, key),
          key,
        );
      case 'npc_stat':
        return a === 'hitpoints' ? (npc?.hp ?? 0) : this.#statOf(npc, String(a));
      case 'npc_basestat':
        return a === 'hitpoints' ? (npc?.most ?? 0) : this.#statOf(npc, String(a));
      case 'npc_damage':
        if (npc) npc.hp = Math.max(0, npc.hp - Number(b));
        return null;
      case 'npc_statheal':
        if (npc && a === 'hitpoints') {
          const more = Number(b) + (npc.most * Number(c)) / 100;
          npc.hp = Math.min(npc.most, npc.hp + Math.floor(more));
        }
        return null;
      case 'npc_statsub':
        if (npc && a === 'hitpoints') {
          npc.hp = Math.max(1, npc.hp - Number(b) - Math.floor((npc.most * Number(c)) / 100));
        }
        return null;
      case 'npc_find':
      case 'npc_findexact': {
        const within = name === 'npc_find' ? Number(c) : 0;
        // The last number asks for a clear view.
        const [found] = this.#near(a)
          .filter((n) => n.type === b && far(n, a as Spot) <= within)
          .filter((n) => name !== 'npc_find' || !Number(args[3]) || world.sees(a as Spot, n));
        if (found) this.#about = { ...this.#about, npc: found };
        return found !== undefined;
      }
      case 'npc_findall':
        this.#found = this.#near(a).filter((n) => n.type === b && far(n, a as Spot) <= Number(c));
        return null;
      case 'npc_getmode':
        return npc && world.isAngry(npc) ? 'opplayer2' : (npc?.mode ?? 'wander');
      case 'npc_findallany':
      case 'npc_findallzone':
        this.#found = this.#near(a).filter((n) => far(n, a as Spot) <= Number(b ?? 8));
        return null;
      case 'npc_huntnext':
      case 'npc_findnext': {
        const next = this.#found.shift() as Actor | undefined;
        if (next) this.#about = { ...this.#about, npc: next };
        return next !== undefined;
      }
      case 'npc_add': {
        const added = isSpot(a) ? world.add(String(b), a, Number(c)) : null;
        if (added) this.#about = { ...this.#about, npc: added };
        return null;
      }
      case 'npc_del':
        if (npc) world.remove(npc);
        return null;
      case 'npc_changetype':
      case 'npc_changetype_keepall':
        if (npc) world.change(npc, key, Number(b), name === 'npc_changetype');
        return null;
      case 'npc_queue':
        if (npc && Number(a) === 1) world.attack(npc);
        else if (npc) {
          const { category } = this.#land.creatures.get(npc.type) ?? {};
          const script = this.find(`ai_queue${Number(a)}`, npc.type, category);
          if (script)
            this.#later.push({ script, npc, last: Number(b), at: world.tick() + Number(c) });
          // Four is its end, whether or not a script takes the body away.
          else if (Number(a) === 4) npc.hp = 0;
        }
        return null;
      case 'npc_setmode':
        if (!npc) return null;
        npc.mode = a === null ? undefined : key;
        npc.foe = /^[ao]pnpc\d$/.test(key) ? (this.#other.npc ?? undefined) : undefined;
        if (a === 'opplayer2' || a === 'applayer2') world.attack(npc);
        else world.calm(npc);
        return null;
      case 'npc_walk':
        if (npc && isSpot(a)) world.send(npc, a, false);
        return null;
      case 'npc_tele':
        if (npc && isSpot(a)) world.send(npc, a, true);
        return null;
      case 'npc_settimer':
        if (npc) npc.timer = Number(a);
        return null;
      case 'npc_finduid': {
        const found = world.actors().find((n) => this.#numbers.get(n) === a);
        if (found) this.#about = { ...this.#about, npc: found };
        return found !== undefined;
      }
      case 'npc_destination':
        return npc ? world.headsFor(npc) : null;
      case 'huntall': {
        const me = world.me();
        // The last number asks for a clear view.
        const isClear = Number(c) === 0 || (isSpot(a) && world.sees(a, me));
        this.#isSeen = isSpot(a) && far(a, me) <= Number(b) && isClear;
        return null;
      }
      case 'huntnext': {
        const isNext = this.#isSeen;
        this.#isSeen = false;
        return isNext;
      }
      case 'npc_huntall':
        this.#found = this.#near(a)
          .filter((n) => far(n, a as Spot) <= Number(b))
          .filter((n) => Number(c) === 0 || world.sees(a as Spot, n));
        return null;
      case 'npc_sethunt':
        if (npc) world.attack(npc);
        return null;

      case 'loc_type':
        return loc?.type.key ?? null;
      case 'loc_name':
        return loc?.type.name ?? '';
      case 'loc_category':
        return loc?.type.category ?? null;
      case 'loc_coord':
        return loc && { x: loc.x, z: loc.z, level: loc.level };
      case 'loc_angle':
        return loc?.angle ?? 0;
      case 'loc_shape':
        return loc?.shape === 9 ? 'wall_diagonal' : 'wall_straight';
      case 'loc_param':
        return this.#setting(this.#paramOf(loc?.type.config, key), key);
      case 'loc_change': {
        if (loc) world.become(loc, key, Number(b));
        const type = this.#land.types.get(key);
        // From here on the script has to do with what it has become.
        if (loc && type) this.#about = { ...this.#about, loc: { ...loc, type } };
        return null;
      }
      case 'loc_add':
        if (isSpot(a) && b !== null) {
          const type = this.#land.types.get(String(b));
          const angle = Number(c);
          world.build(String(b), a, angle, Number(args[4]));
          // The scripts go on with what they have added.
          const shape = args[3] === 'wall_diagonal' ? 9 : args[3] === 'wall_straight' ? 0 : 10;
          const added = { ...a, key: -1, shape, angle, door: false, next: null };
          if (type) this.#about = { ...this.#about, loc: { ...added, type } };
        }
        return null;
      case 'loc_del':
        if (loc) world.become(loc, null, Number(a));
        return null;
      case 'loc_find': {
        const found = isSpot(a)
          ? world.things(a, 0).find((t) => t.type.key === b && far(t, a) === 0)
          : undefined;
        if (found) this.#about = { ...this.#about, loc: found };
        return found !== undefined;
      }
      case 'loc_findallzone':
        this.#found = isSpot(a) ? world.things(a, 8) : [];
        return null;
      case 'loc_findnext': {
        const next = this.#found.shift() as Thing | undefined;
        if (next) this.#about = { ...this.#about, loc: next };
        return next !== undefined;
      }

      case 'obj_type':
        return obj?.key ?? null;
      case 'obj_count':
        return obj?.count ?? 0;
      case 'obj_coord':
        return obj?.at ?? null;
      case 'obj_takeitem':
        obj?.take();
        return null;
      case 'obj_find': {
        const found = isSpot(a) ? world.lying(String(b), a) : null;
        if (found) this.#about = { ...this.#about, obj: found };
        return found !== null;
      }
      case 'obj_del':
        obj?.clear();
        return null;
      case 'inv_dropitem':
        if (a === 'inv' && isSpot(b)) {
          const n = Math.min(Number(args[3]), world.count('inv', String(c)));
          world.take(String(c), n);
          if (n > 0) world.drop(String(c), n, b, Number(args[4]));
        }
        return null;
      case 'obj_add':
      case 'obj_addall':
        // What a character has not got is written as nothing.
        if (isSpot(a) && b !== null) world.drop(String(b), Number(c), a);
        return null;
      case 'inzone': {
        if (!isSpot(a) || !isSpot(b) || !isSpot(c)) return false;
        const between = (n: number, p: number, q: number) => n >= p && n <= q;
        return (
          between(c.level, a.level, b.level) && between(c.x, a.x, b.x) && between(c.z, a.z, b.z)
        );
      }
      case 'if_setcolour': {
        const [, key] = /^questlist:(\w+)$/.exec(String(a)) ?? [];
        if (key && b === this.#land.library.constant('yellow_rgb')) this.#begun.add(key);
        return null;
      }
      case 'anim':
        if (a !== null) world.animate();
        return null;
      case 'npc_anim':
        if (npc && a !== null) npc.stirred = world.tick();
        return null;
      // Pictures, sounds and what characters say over their heads.
      case 'session_log':
      case 'sound_synth':
      case 'say':
      case 'npc_say':
      case 'loc_anim':
      case 'spotanim_map':
      case 'spotanim_pl':
      case 'spotanim_npc':
      case 'projanim_pl':
      case 'npc_facesquare':
      case 'facesquare':
      case 'cam_lookat':
      case 'cam_moveto':
      case 'cam_shake':
      case 'cam_reset':
      case 'if_setobject':
      case 'if_setanim':
      case 'if_openoverlay':
      case 'midi_song':
      case 'midi_jingle':
      case 'midi_length':
      case 'if_settab':
      case 'if_settabactive':
      case 'wealth_event':
      case 'readyanim':
      case 'turnanim':
      case 'walkanim':
      case 'walkanim_b':
      case 'walkanim_l':
      case 'walkanim_r':
      case 'runanim':
      case 'buildappearance':
      case 'p_locmerge':
      case 'hint_coord':
      case 'hint_npc':
        return null;
      case 'npc_sethuntmode':
        if (npc) npc.hunt = a === null ? null : key;
        return null;
      case 'p_aprange':
        world.goNearer(Number(a));
        return null;
      default:
        // A word without anything in brackets is only a name.
        return args.length > 0 ? this.#unknown(name) : undefined;
    }
  }

  /** So many points of a skill and so many percent, of what it is now or of what it is as a rule. */
  #sway(how: string, skill: string, points: number, percent: number): void {
    const world = this.#world;
    const [now, usual] = [world.level(skill, true), world.level(skill, false)];
    const of = how === 'stat_add' || how === 'stat_sub' ? now : usual;
    const by = points + Math.floor((of * percent) / 100);
    if (how === 'stat_sub' || how === 'stat_drain') {
      const less = Math.min(by, now);
      if (skill === 'hitpoints') world.hurt(less);
      else world.sway(skill, -less);
    } else if (skill === 'hitpoints') world.heal(by);
    else {
      const most = { stat_heal: usual, stat_boost: usual + by }[how] ?? Infinity;
      world.sway(skill, Math.max(0, Math.min(by, most - now)));
    }
  }

  #unknown(name: string): undefined {
    this.unknown.add(name);
    return undefined;
  }

  #near(at: Value | undefined): Actor[] {
    if (!isSpot(at)) return [];
    return this.#world.actors(at).sort((p, q) => far(p, at) - far(q, at));
  }

  #paramOf(
    config: { lines: [string, string][] } | null | undefined,
    name: string,
  ): string | undefined {
    const line = config?.lines.find(([k, v]) => k === 'param' && v.startsWith(`${name},`));
    return line?.[1].slice(name.length + 1);
  }

  /** How many of them do not fit into the bag. */
  #overflow(item: string, count: number): number {
    const free = this.#world.free();
    if (!this.#land.item(this.#land.nameOf(item)).stacks) return Math.max(0, count - free);
    return free > 0 || this.#world.count('inv', item) > 0 ? 0 : count;
  }

  /** A skill of a creature. Spells that weaken it change nothing. */
  #statOf(npc: Actor | null | undefined, skill: string): number {
    const lines = npc && this.#land.creatures.get(npc.type)?.config.lines;
    return Number(lines?.find(([key]) => key === skill)?.[1] ?? 1);
  }

  /** The text of a setting as scripts have it. */
  #setting(own: string | undefined, name: string): Value {
    const text = own ?? this.#land.usual(name);
    if (text === undefined || text === 'null') return null;
    if (this.#land.isYesOrNo(name)) return text === 'yes' || text === 'true';
    if (text.startsWith('^')) return this.#land.library.constant(text.slice(1)) ?? null;
    if (/^-?\d+$/.test(text)) return Number(text);
    const spot = /^(\d+)_(\d+)_(\d+)_(\d+)_(\d+)$/.exec(text);
    if (!spot) return text;
    const [level, mx, mz, x, z] = spot.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
      number,
    ];
    return { level, x: mx * 64 + x, z: mz * 64 + z };
  }
}
