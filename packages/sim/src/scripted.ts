import type { QuestFacts, Spot } from '@harness/protocol';
import type { Host, Running, Value, Wait } from '@harness/knowledge';
import type { Land, Thing } from './land.ts';

/** A character as the scripts have it. */
export interface Actor extends Spot {
  /** As the scripts call its type. */
  type: string;
  hp: number;
  most: number;
}

/** What a script has at hand: who or what the player has clicked, and what was used. */
export interface About {
  npc?: Actor | null;
  loc?: Thing | null;
  /** Something on the ground. */
  obj?: { key: string; count: number; at: Spot; take: () => void } | null;
  /** The item that was used on something. */
  used?: string | null;
  /** The item in the bag that was clicked. */
  slot?: string | null;
  last?: number;
}

/** What the scripts do to the simulated game. */
export interface World {
  me(): Spot;
  tick(): number;
  random(): number;
  /** Items by the names that scripts have for them. */
  count(where: 'inv' | 'bank' | 'worn', item: string): number;
  give(item: string, count: number): void;
  take(item: string, count: number): void;
  free(): number;
  worn(slot: number): string | null;
  level(skill: string, isNow: boolean): number;
  gain(skill: string, xp: number): void;
  heal(points: number): void;
  hurt(points: number): void;
  say(text: string): void;
  move(to: Spot): void;
  drop(item: string, count: number, at: Spot): void;
  actors(): Actor[];
  /** Puts a character there, which leaves after so many ticks. */
  add(type: string, at: Spot, ticks: number): Actor | null;
  remove(actor: Actor): void;
  change(actor: Actor, type: string, ticks: number): void;
  attack(actor: Actor): void;
  things(at: Spot, radius: number): Thing[];
  /** Something looks different for so many ticks, or is not there at all. */
  become(thing: Thing, type: string | null, ticks: number): void;
  /** Puts a piece of scenery there, for so many ticks. */
  build(type: string, at: Spot, angle: number, ticks: number): void;
  shop(actor: Actor): void;
}

interface Queued {
  script: string;
  args: Value[];
  at: number;
}

/** Texts are shown in lines of about this length. */
const LINE = 60;
const wrap = (text: string): string[] => {
  const lines: string[] = [];
  for (const part of text.split('|')) {
    let line = '';
    for (const word of part.split(' ')) {
      if (line && line.length + word.length >= LINE) {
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

/* eslint-disable require-yield */
function* nothing(...values: Value[]): Running {
  return values;
}
/* eslint-enable require-yield */

/** Conversations, quests and all else that the game's own scripts make of a click. */
export class Scripted implements Host {
  readonly variables = new Map<string, Value>();
  /** What waits for the player, or null. */
  wait: Wait | null = null;
  /** The large window that a script has opened. */
  window: { name: string; text: string[] } | null = null;
  readonly #land: Land;
  readonly #world: World;
  #run: Running | null = null;
  #until = 0;
  #about: About = {};
  #queue: Queued[] = [];
  #texts = new Map<string, string>();
  #found: (Actor | Thing)[] = [];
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
      if (done.includes(quest.name)) this.variables.set(quest.variable, quest.complete);
    }
  }

  stage = (quest: QuestFacts): number => Number(this.variables.get(quest.variable) ?? 0);

  /** The quests as the colours of the list have them. */
  get quests(): { started: string[]; done: string[] } {
    const all = this.#land.quests.map((q) => ({ name: q.name, at: this.stage(q), q }));
    return {
      started: all.filter(({ at, q }) => at > 0 && at < q.complete).map((q) => q.name),
      done: all.filter(({ at, q }) => at >= q.complete).map((q) => q.name),
    };
  }

  /** Whether the player can do nothing else now. */
  get isBusy(): boolean {
    return this.wait?.kind === 'ticks';
  }

  /** The script for a click, by its own name or that of its category. */
  find(trigger: string, key: string, category?: string | null): string | null {
    const { library } = this.#land;
    const names = [`${trigger},${key}`, ...(category ? [`${trigger},_${category}`] : [])];
    return names.find((n) => library.has(n)) ?? null;
  }

  /** Whether a script is part of a quest, so that nothing else may stand in for it. */
  isOfQuest(script: string): boolean {
    const known = this.#wanted.get(script);
    if (known !== undefined) return known;
    const { library } = this.#land;
    const is =
      library.file(script).startsWith('quests/') ||
      [...library.reach(script, 40)].some(
        (s) => !s.startsWith('proc,') && this.#variables.test(library.source(s)),
      );
    this.#wanted.set(script, is);
    return is;
  }

  start(script: string, about: About, args: Value[] = []): void {
    this.stop();
    this.#about = about;
    this.#run = this.#land.library.run(script, args, this);
    this.#go(0);
  }

  /** The player has turned to something else. */
  stop(): void {
    this.#run = this.wait = this.window = null;
  }

  /** Run something that belongs to a character and does not wait for the player. */
  atOnce(script: string, about: About): void {
    const before = [this.#about, this.#run, this.wait] as const;
    this.#about = about;
    this.#guard(script, () => {
      const run = this.#land.library.run(script, [], this);
      for (let step = run.next(); !step.done; step = run.next(1));
    });
    [this.#about, this.#run, this.wait] = before;
  }

  step(): void {
    const { tick } = this.#world;
    if (this.wait?.kind === 'ticks' && tick() >= this.#until) this.#go(0);
    if (this.#run || this.window) return;
    const next = this.#queue.findIndex((q) => tick() >= q.at);
    if (next < 0) return;
    const [{ script, args }] = this.#queue.splice(next, 1) as [Queued];
    this.start(script, this.#about, args);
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
      this.wait = step && !step.done ? step.value : null;
      if (!this.wait) this.#run = null;
      if (this.wait?.kind === 'ticks') this.#until = this.#world.tick() + this.wait.ticks;
    });
  }

  get(variable: string): Value {
    if (/^(npc_aggressive_player|npc_attacking_uid)$/.test(variable)) return 'player';
    if (variable === 'qp') {
      const isDone = (q: QuestFacts) => this.stage(q) >= q.complete;
      return this.#land.quests.filter(isDone).reduce((n, q) => n + q.points, 0);
    }
    return this.variables.get(variable) ?? 0;
  }

  set(variable: string, value: Value): void {
    this.variables.set(variable, value);
  }

  own(name: string, args: Value[]): Running | undefined {
    const [a, b, c] = args;
    switch (name) {
      case 'command,p_delay':
        return this.#pause(Number(a) + 1);
      case 'command,p_arrivedelay':
        return this.#pause(1);
      case 'command,p_pausebutton':
        return this.#pause(1);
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
        this.window = { name: 'journal', text: [plain(a), ...wrap(plain(b))] };
        return nothing();
      case 'proc,npc_death':
        if (this.#about.npc) this.#about.npc.hp = 0;
        return nothing();
      case 'proc,openshop_activenpc':
      case 'proc,openshop':
        if (this.#about.npc) this.#world.shop(this.#about.npc);
        return nothing();
      case 'proc,npc_meleeattack':
      case 'proc,npc_retaliate':
      case 'proc,trail_checkmediumdrop':
      case 'proc,trail_checkeasydrop':
        return nothing(false);
      case 'proc,npc_check_notcombat':
      case 'proc,npc_check_notcombat_self':
        return nothing(true);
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

  *#pause(ticks: number): Running {
    yield { kind: 'ticks', ticks };
    return [];
  }

  /** Click on the same thing once more, with another entry of its menu. */
  *#again(kind: string, entry: number): Running {
    const { npc, loc, slot } = this.#about;
    const key = kind === 'oploc' ? loc?.type.key : kind === 'opnpc' ? npc?.type : slot;
    const script = key && this.find(`${kind}${entry}`, key, loc?.type.category);
    return script ? yield* this.#land.library.run(script, [], this) : [];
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
    const { npc = null, loc = null, obj = null } = this.#about;
    const world = this.#world;
    const [a, b, c] = args;
    const key = String(a);
    switch (name) {
      case 'coord':
        return world.me();
      case 'map_clock':
        return world.tick();
      case 'map_members':
      case 'finduid':
      case 'p_finduid':
      case 'lineofsight':
      case 'lineofwalk':
        return true;
      case 'map_blocked':
      case '.loc_findnext':
        return false;
      case 'uid':
        return 'player';
      case 'displayname':
        return 'Bot';
      case 'text_gender':
        return a ?? '';
      case 'random':
        return Math.floor(world.random() * Number(a));
      case 'randominc':
        return Math.floor(world.random() * (Number(a) + 1));
      case 'last_useitem':
        return this.#about.used ?? null;
      case 'last_item':
        return this.#about.slot ?? null;
      case 'last_int':
      case 'last_slot':
      case 'last_useslot':
      case 'last_com':
        return this.#about.last ?? 0;
      case 'mes':
        world.say(plain(a));
        return null;
      case 'if_close':
        this.window = null;
        return null;
      case 'if_settext':
        this.#texts.set(key, plain(b));
        return null;
      case 'if_openmain': {
        const own = [...this.#texts].filter(([part]) => part.startsWith(`${key}:`));
        this.window = { name: key, text: own.map(([, text]) => text).filter(Boolean) };
        return null;
      }
      case 'queue':
      case 'weakqueue':
      case 'strongqueue':
      case 'longqueue':
        this.#queue.push({
          ...{ script: `queue,${key}`, args: args.slice(2) },
          at: world.tick() + Math.max(1, Number(b)),
        });
        return null;

      case 'inv_total':
        return a === 'inv' || a === 'bank' || a === 'worn' ? world.count(a, String(b)) : 0;
      case 'inv_freespace':
        return world.free();
      case 'inv_add':
        if (a === 'inv') world.give(String(b), Number(c));
        return null;
      case 'inv_del':
        if (a === 'inv') world.take(String(b), Number(c));
        return null;
      case 'inv_itemspace':
        return world.free() >= Number(c);
      case 'inv_getobj':
        return a === 'worn' ? world.worn(Number(b)) : null;
      case 'inv_changeslot':
        return null;

      case 'stat':
      case 'stat_base':
        return world.level(key, name === 'stat');
      case 'stat_advance':
        world.gain(key, Number(b) / 10);
        return null;
      case 'stat_heal':
        if (a === 'hitpoints') world.heal(Number(b));
        return null;

      case 'p_teleport':
      case 'p_telejump':
        if (isSpot(a)) world.move(a);
        return null;

      case 'oc_name':
        return this.#land.nameOf(key);
      case 'struct_param':
        return this.#setting(this.#land.struct(key, String(b)), String(b));
      case 'enum':
        return this.#setting(this.#land.lookUp(String(c), String(args[3])), '');
      case 'nc_name':
        return this.#land.creatures.get(key)?.name ?? key;
      case 'oc_param':
        return this.#setting(this.#land.itemParam(key, String(b)), String(b));
      case 'lc_param':
        return this.#setting(
          this.#paramOf(this.#land.types.get(key)?.config, String(b)),
          String(b),
        );

      case 'npc_type':
        return npc?.type ?? null;
      case 'npc_name':
        return npc ? (this.#land.creatures.get(npc.type)?.name ?? '') : '';
      case 'npc_coord':
        return npc && { x: npc.x, z: npc.z, level: npc.level };
      case 'npc_uid':
        return npc ? 'npc' : null;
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
        return a === 'hitpoints' ? (npc?.hp ?? 0) : 1;
      case 'npc_basestat':
        return a === 'hitpoints' ? (npc?.most ?? 0) : 1;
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
        const [found] = this.#near(a).filter((n) => n.type === b && far(n, a as Spot) <= within);
        if (found) this.#about = { ...this.#about, npc: found };
        return found !== undefined;
      }
      case 'npc_findallany':
      case 'npc_findallzone':
        this.#found = this.#near(a).filter((n) => far(n, a as Spot) <= Number(b ?? 8));
        return null;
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
        if (npc) world.change(npc, key, Number(b));
        return null;
      case 'npc_queue':
        if (npc && Number(a) === 4) npc.hp = 0;
        if (npc && Number(a) === 1) world.attack(npc);
        return null;
      case 'npc_setmode':
        if (npc && a === 'opplayer2') world.attack(npc);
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
      case 'loc_change':
        if (loc) world.become(loc, key, Number(b));
        return null;
      case 'loc_add':
        if (isSpot(a) && b !== null) world.build(String(b), a, Number(c), Number(args[4]));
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
      case 'obj_add':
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
      default:
        // A word without anything in brackets is only a name.
        if (args.length > 0) this.unknown.add(name);
        return undefined;
    }
  }

  #near(at: Value | undefined): Actor[] {
    if (!isSpot(at)) return [];
    return this.#world.actors().sort((p, q) => far(p, at) - far(q, at));
  }

  #paramOf(
    config: { lines: [string, string][] } | null | undefined,
    name: string,
  ): string | undefined {
    const line = config?.lines.find(([k, v]) => k === 'param' && v.startsWith(`${name},`));
    return line?.[1].slice(name.length + 1);
  }

  /** The text of a setting as scripts have it. */
  #setting(own: string | undefined, name: string): Value {
    const text = own ?? this.#land.usual(name);
    if (text === undefined || text === 'null') return null;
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
