import type { Means } from '@harness/protocol';
import type { Content } from './content.ts';
import { partVariables, questVariables, type QuestVariable } from './quests.ts';

/** A position as scripts have it. */
export interface Coord {
  level: number;
  x: number;
  z: number;
}

type Value = number | string | boolean | null | Coord | Value[];
type Env = Map<string, Value>;

/** What was met that this cannot work out without a running game, such as a quest's state. */
class Unknown extends Error {}
class Returned extends Error {
  readonly value: Value;
  constructor(value: Value) {
    super('Returned.');
    this.value = value;
  }
}

const TOKEN =
  /\s*(?:"((?:[^"\\]|\\.)*)"|(\d+_\d+_\d+_\d+_\d+)|(0x[\da-f]+|\d+)|([$^%~@.]?[a-z_][\w:+]*)|(.))/giy;

type Token = { kind: 'text' | 'coord' | 'number' | 'word' | 'sign'; text: string };

function tokens(text: string): Token[] {
  const out: Token[] = [];
  TOKEN.lastIndex = 0;
  for (let m; (m = TOKEN.exec(text));) {
    const [, string, coord, number, word, sign] = m;
    if (string !== undefined) out.push({ kind: 'text', text: string });
    else if (coord) out.push({ kind: 'coord', text: coord });
    else if (number) out.push({ kind: 'number', text: number });
    else if (word) out.push({ kind: 'word', text: word });
    else if (sign?.trim()) out.push({ kind: 'sign', text: sign });
  }
  return out;
}

export function parseCoord(text: string): Coord {
  const [level = 0, mx = 0, mz = 0, x = 0, z = 0] = text.split('_').map(Number);
  return { level, x: mx * 64 + x, z: mz * 64 + z };
}

const isCoord = (v: Value): v is Coord => typeof v === 'object' && v !== null && 'level' in v;

export interface Use {
  /** The name of what is used. */
  name: string;
  /** Where the character stands. */
  at: Coord;
  /** What is used. */
  loc: Coord;
  angle: number;
  shape: number;
  /** What it turns into when it is opened or closed. */
  next: string | null;
  /** Whether nobody can stand on a tile. */
  isBlocked?: (at: Coord) => boolean;
}

/** What comes of using something. */
export interface Outcome {
  /** Where the character is taken. */
  to: Coord | null;
  /** The script was followed to its end. */
  complete: boolean;
  /** What was used is gone for a while, such as a door that has been opened. */
  opens: boolean;
  /** What has come in its place. */
  becomes: string | null;
  /** The levels that this takes. */
  levels: Record<string, number>;
  /** How many of an item have to be carried. */
  items: Record<string, number>;
  /** The quests that have to be done. */
  quests: string[];
  /** For those: the stage from which it is the same as when they are done. */
  stages: Record<string, number>;
  /** The stages of a quest on the way that a script has other words for than for everyone else. */
  shut: Record<string, number[]>;
  /** It may fail, more often for whoever is not good at it, or hurts. */
  risky: boolean;
  /** What the game asks at the end of what could be followed: the choices that it offers. */
  asks: string[];
  /** The quests that do instead of the items, and from which stage. */
  instead?: { quests: string[]; stages: Record<string, number> };
}

/** A shop that a script opens. The shares are thousandths of what an item is worth. */
export interface OpenedShop {
  /** Its stock, title and shares, unless they are those of the character. */
  own: { stock: string; title: string; pays: string; asks: string; delta: string } | null;
  /** The quests that have to be done before it opens. */
  quests: string[];
}

const OPENS = /~openshop\((\w+), *(\d+), *(\d+), *(\d+), *"([^"]*)"\)|~openshop_activenpc/;

interface Script {
  params: string[];
  body: string;
  parsed?: Token[];
}

/** What does harm besides the blow of a creature: spells, arrows, and numbers of a script's own. */
const OTHER_HARM =
  /~(npc_\w*spell\w*|npc_magic\w*|npc_range\w*|player_projectile|playerhit_n_(magic|ranged?)|damage_self)|queue\w*\(damage_player|randominc\(\d/;

const ROLL = /~npc_player_hit_roll\b/g;
/** What tells with what somebody attacks. */
const MEANS: Record<Means, RegExp> = {
  melee: /~npc_(default_attack|meleeattack|melee_attack_roll|melee_maxhit)\b/,
  range: /~npc_(ranged_attack_roll|ranged_maxhit|rangeattack)\b|_prayer\(\^ranged_style\)/,
  magic: /~npc_cast_spell|~npc_player_hit_roll\(\^magic_style\)|_prayer\(\^magic_style\)/,
};

const MOST_STEPS = 400;
/** How the scripts work out what fire takes, with and without the shield. */
const FIRE =
  /\$maxhit = (\d+);\s*if \(inv_total\(worn, antidragonbreathshield\) > 0\) \{[^}]*?\$maxhit = (?:(\d+)|sub\(\$maxhit, (\d+)\));/;
/** The usual ways to strike, for as much as its strength allows. */
const STRIKES = /~npc_(default_attack|meleeattack)\b/g;
const SPELL = /~npc_cast_spell\(\^(\w+), *\d+\)/g;
const USUAL = new RegExp(`${STRIKES.source}|${SPELL.source}`, 'g');
/** What may hurt the player, or lead to something that does. */
const HURTS =
  /~\w*(hit|damage|spell|cast|attack|ranged|magic|breath)\w*|\bqueue\(|npc_queue|projanim/;
const SHAPES: Record<number, string> = {
  0: 'wall_straight',
  1: 'wall_diagonalcorner',
  2: 'wall_l',
  3: 'wall_squarecorner',
  9: 'wall_diagonal',
};

/**
 * Runs the game's own scripts just far enough to learn where using a piece of scenery takes
 * the character. Gives up on anything that depends on more than where it stands.
 */
export class Scripts {
  readonly #scripts = new Map<string, Script>();
  readonly #constants = new Map<string, string>();
  readonly #quests: Map<string, QuestVariable>;

  constructor(content: Pick<Content, 'files'>) {
    this.#quests = new Map([...questVariables(content), ...partVariables(content)]);
    for (const { text } of content.files('rs2')) this.add(text);
    for (const { text } of content.files('constant')) {
      for (const [, name, value] of text.matchAll(/^\^(\w+)\s*=\s*(.+?)\s*$/gm)) {
        this.#constants.set(name!, value!);
      }
    }
  }

  add(source: string): void {
    const text = source.replace(/\/\/.*$/gm, '').replace(/\/\*[^]*?\*\//g, '');
    const heads = [...text.matchAll(/^\[(\w+),([^\]]+)\](?:\(([^)]*)\))?(?:\([^)]*\))?/gm)];
    for (const [i, head] of heads.entries()) {
      const params = [...(head[3] ?? '').matchAll(/\$\w+/g)].map((m) => m[0]);
      const body = text.slice(head.index + head[0].length, heads[i + 1]?.index);
      this.#scripts.set(`${head[1]},${head[2]}`, { params, body });
    }
  }

  /** The shop that an option of a character leads to, at once or after a talk. */
  shop(option: number, key: string): OpenedShop | null {
    let body = this.#scripts.get(`opnpc${option},${key}`)?.body ?? '';
    for (const [, sign, name] of body.matchAll(/([~@])(\w+)/g)) {
      if (OPENS.test(body)) break;
      body += this.#scripts.get(`${sign === '~' ? 'proc' : 'label'},${name}`)?.body ?? '';
    }
    const found = OPENS.exec(body);
    if (!found) return null;
    const [, stock, pays = '', asks = '', delta = '', title = ''] = found;
    const before = body.slice(0, found.index);
    const quests = [...before.matchAll(/%(\w+) < \^(\w+)/g)].flatMap(([, variable, value]) => {
      const quest = this.#quests.get(variable!);
      return quest?.complete === value ? [quest!.name] : [];
    });
    return { own: stock ? { stock, title, pays, asks, delta } : null, quests };
  }

  /** The script for an option of a thing: its own, or that of its category. */
  trigger(option: number, name: string, category: string | null): string | null {
    const own = `oploc${option},${name}`;
    if (this.#scripts.has(own)) return own;
    const shared = `oploc${option},_${category}`;
    return category !== null && this.#scripts.has(shared) ? shared : null;
  }

  /** Whether a creature fights in a way of its own, such as with spells, and not just hits. */
  fightsOwnWay(name: string, category: string | null): boolean {
    return ['ai_opplayer2', 'ai_applayer2'].some(
      (on) =>
        this.#scripts.has(`${on},${name}`) ||
        (category !== null && this.#scripts.has(`${on},_${category}`)),
    );
  }

  /**
   * The most that the fire of a dragon takes, and what the shield against it leaves of that. Null
   * for creatures without any.
   */
  fire(name: string, category: string | null): { bare: number; shielded: number } | null {
    const [bare, shielded]: number[][] = [[], []];
    for (const body of this.#attacks(name, category)) {
      const [, all, set, less] = FIRE.exec(body) ?? [];
      if (!all) continue;
      bare!.push(Number(all));
      shielded!.push(set ? Number(set) : Number(all) - Number(less));
    }
    if (bare!.length === 0) return null;
    return { bare: Math.max(...bare!), shielded: Math.max(...shielded!) };
  }

  /** With what a creature attacks. Blows, if its scripts do not say. */
  means(name: string, category: string | null): Means[] {
    if (!this.fightsOwnWay(name, category)) return ['melee'];
    // How a roll is made leads to all ways there are, so that is not followed.
    const all = [...this.#attacks(name, category, { without: ROLL })].join('\n');
    const found = (['melee', 'range', 'magic'] as const).filter((how) => MEANS[how].test(all));
    return found.length > 0 ? found : ['melee'];
  }

  /** Whether a creature shoots or throws, without any spells. */
  shoots(name: string, category: string | null): boolean {
    const all = [...this.#attacks(name, category)].join('\n');
    return /~npc_ranged_maxhit/.test(all) && !/~(npc_\w*spell\w*|playerhit_n_magic)/.test(all);
  }

  /** Whether it only gives blows as hard as its strength makes them, whatever else its script does. */
  onlyHits(name: string, category: string | null): boolean {
    const all = [...this.#attacks(name, category)].join('\n');
    return /~npc_melee_maxhit\b/.test(all) && !OTHER_HARM.test(all);
  }

  /**
   * The most that a creature takes which strikes by its own clock, without ever coming near. Null
   * for those that do not.
   */
  strikes(name: string, category: string | null): number | null {
    const all = [...this.#attacks(name, category, { when: ['ai_timer'] })].join('\n');
    const most = /\$damage = randominc\(/.test(all)
      ? [...all.matchAll(/randominc\((\d+)\)|\$max = (\d+)/g)].map(([, a, b]) => Number(a ?? b))
      : [];
    return most.length > 0 ? Math.max(...most) : null;
  }

  /**
   * What the spells and tricks of a creature take at most, if all of them are plain to see in its
   * scripts: none for one that only strikes. Null if its scripts hurt in some way not known here.
   */
  tricks(name: string, category: string | null, spells: Map<string, number>): number | null {
    const all: (number | undefined)[] = [];
    for (const body of this.#attacks(name, category, { without: USUAL })) {
      // Whatever is known is cut out, so that nothing that hurts may be left. Its own scripts are
      // looked at in turn.
      const rest = body
        .replace(STRIKES, '')
        .replace(new RegExp(`[~@]${name}\\w*`, 'g'), '')
        .replace(SPELL, (_, spell: string) => {
          all.push(spells.get(spell));
          return '';
        })
        .replace(/queue\(damage_player, *\d+, *random\((\d+)\)\)/g, (_, n: string) => {
          all.push(Number(n) - 1);
          return '';
        });
      if (HURTS.test(rest)) return null;
    }
    return all.includes(undefined) ? null : Math.max(0, ...(all as number[]));
  }

  /** All that a creature may run to attack, but for what is left out. */
  *#attacks(
    name: string,
    category: string | null,
    {
      when = ['ai_opplayer2', 'ai_applayer2'],
      without,
    }: { when?: string[]; without?: RegExp } = {},
  ): Generator<string> {
    const seen = new Set(when.flatMap((on) => [`${on},${name}`, `${on},_${category}`]));
    // What is added in the loop is looked at as well.
    for (const script of seen) {
      const body = this.text(script);
      for (const [, sign, next] of (without ? body.replace(without, '') : body).matchAll(
        /([~@])(\w+)/g,
      )) {
        seen.add(`${sign === '~' ? 'proc' : 'label'},${next}`);
      }
      yield body;
    }
  }

  text(name: string): string {
    return this.#scripts.get(name)?.body ?? '';
  }

  /** What a script does with these answers, as far as it can be told without a running game. */
  outcome(name: string, use: Use, answers: string[] = []): Outcome {
    const result = this.#try(name, use, answers, false);
    if (Object.keys(result.items).length === 0) return result;
    // Some doors want a key only from those who are not that far in the quest yet, and some things
    // are only taken away or put out on the way.
    const bare = this.#try(name, use, answers, true);
    const isSame =
      JSON.stringify([bare.to, bare.opens]) === JSON.stringify([result.to, result.opens]);
    if (!isSame || (bare.risky && !result.risky)) return result;
    const { quests, stages } = bare;
    if (quests.every((q) => result.quests.includes(q))) return { ...result, items: {} };
    return { ...result, instead: { quests, stages } };
  }

  #try(name: string, use: Use, answers: string[], isBare: boolean): Outcome {
    const run = new Run(this.#scripts, this.#constants, this.#quests, use, answers, isBare);
    try {
      run.call(name, []);
    } catch (error) {
      if (!(error instanceof Unknown) && !(error instanceof Returned)) throw error;
      run.outcome.complete = !(error instanceof Unknown);
    }
    return run.outcome;
  }
}

class Run {
  readonly #scripts: Map<string, Script>;
  readonly #constants: Map<string, string>;
  readonly #quests: Map<string, QuestVariable>;
  readonly #use: Use;
  readonly #answers: string[];
  /** Nothing is carried. */
  readonly #isBare: boolean;
  readonly outcome: Outcome = {
    to: null,
    complete: true,
    opens: false,
    becomes: null,
    levels: {},
    items: {},
    quests: [],
    stages: {},
    shut: {},
    risky: false,
    asks: [],
  };
  #steps = 0;
  #isAnew = false;

  constructor(
    scripts: Map<string, Script>,
    constants: Map<string, string>,
    quests: Map<string, QuestVariable>,
    use: Use,
    answers: string[],
    isBare: boolean,
  ) {
    this.#scripts = scripts;
    this.#constants = constants;
    this.#quests = quests;
    this.#use = use;
    this.#answers = [...answers];
    this.#isBare = isBare;
  }

  /** Whether something unknown stands for something, and not for nothing. */
  isThere = (name: string): boolean =>
    name === 'loc_param' || (/^\w+$/.test(name) && !this.#scripts.has(`command,${name}`));

  /** What comes of the next answer, given all choices with what they stand for. */
  choose(args: Value[]): Value {
    const answer = this.#answers.shift();
    if (answer === undefined) {
      this.outcome.asks = args.filter((a, i) => i % 2 === 0 && typeof a === 'string') as string[];
      throw new Unknown('a choice');
    }
    return args[args.indexOf(answer) + 1] ?? null;
  }

  call(name: string, args: Value[]): Value {
    const script = this.#scripts.get(name);
    if (!script) throw new Unknown(name);
    script.parsed ??= tokens(script.body);
    const env: Env = new Map(script.params.map((p, i) => [p, args[i] ?? null]));
    try {
      new Block(this, script.parsed, env).run();
    } catch (error) {
      if (error instanceof Returned) return error.value;
      throw error;
    }
    return null;
  }

  step(): void {
    if (++this.#steps > MOST_STEPS) throw new Unknown('too long');
  }

  constant(name: string): Value {
    const text = this.#constants.get(name);
    if (text === undefined) throw new Unknown(name);
    if (/^-?\d+$/.test(text)) return Number(text);
    return /^\d+_\d+_\d+_\d+_\d+$/.test(text) ? parseCoord(text) : text;
  }

  /** A variable that is known only if it says how far a quest is. */
  variable(name: string): Value {
    const quest = this.#quests.get(name.slice(1));
    const complete = quest && this.constant(quest.complete);
    if (typeof complete !== 'number') return new Missing(name) as unknown as Value;
    return new Progress(quest!.name, complete, quest!.isPart) as unknown as Value;
  }

  /** What something comes to for a character that has not begun any quest. Null if unknown. */
  anew(ask: () => boolean): boolean | null {
    const now = structuredClone(this.outcome);
    this.#isAnew = true;
    try {
      return ask();
    } catch (error) {
      if (error instanceof Unknown) return null;
      throw error;
    } finally {
      this.#isAnew = false;
      const { quests, stages } = this.outcome;
      Object.assign(this.outcome, now, { quests, stages });
    }
  }

  /** Whether a comparison holds for a character that has done the quest. */
  done(
    { quest, complete, isPart }: Progress,
    sign: string,
    orSame: boolean,
    than: number,
  ): boolean {
    const holds = (at: number) =>
      sign === '='
        ? at === than
        : sign === '!'
          ? at !== than
          : (sign === '<' ? at < than : at > than) || (orSame && at === than);
    if (this.#isAnew) return holds(0);
    // If it is the same before the quest, it need not be done.
    if (holds(0) !== holds(complete)) {
      if (!this.outcome.quests.includes(quest)) this.outcome.quests.push(quest);
      // What only a part of it tells is never known on the way.
      let from = isPart ? Number.MAX_SAFE_INTEGER : complete;
      while (!isPart && holds(from - 1) === holds(complete)) from--;
      this.outcome.stages[quest] = Math.max(this.outcome.stages[quest] ?? 0, from);
    }
    return holds(complete);
  }

  /** Whether a comparison holds for a character that has what it takes. */
  assume({ what, name }: Need, sign: string, orSame: boolean, than: number): Value {
    const least = sign === '<' ? than + (orSame ? 1 : 0) : sign === '=' && than === 0 ? 1 : null;
    const enough = sign === '>' && what === 'levels' ? than + (orSame ? 0 : 1) : null;
    const need = least ?? enough;
    // It may not matter, if the condition holds without it.
    if (need === null || !name) return new Missing(name) as unknown as Value;
    if (this.#isBare && what === 'items') return least !== null;
    this.outcome[what][name] = Math.max(this.outcome[what][name] ?? 0, need);
    return least === null;
  }

  /** The commands that matter here. */
  command(name: string, args: Value[]): Value {
    const { at, loc, angle, shape } = this.#use;
    const [a, b, c, d] = args;
    const place = (v: Value | undefined): Coord => {
      if (v === undefined || !isCoord(v)) throw new Unknown(`${name} without a position`);
      return v;
    };
    switch (name) {
      case 'coord':
        return this.outcome.to ?? at;
      case 'map_members':
        return true;
      case 'loc_type':
        return this.#use.name;
      case 'string_length':
        return a === undefined || a instanceof Missing ? 0 : String(a).length;
      case 'loc_coord':
        return loc;
      case 'loc_angle':
        return angle;
      case 'loc_shape':
        return SHAPES[shape] ?? '';
      case 'movecoord': {
        const from = place(a);
        return { level: from.level + Number(c), x: from.x + Number(b), z: from.z + Number(d) };
      }
      case 'coordx':
        return place(a).x;
      case 'coordy':
        return place(a).level;
      case 'coordz':
        return place(a).z;
      case 'calc':
        return a ?? 0;
      case 'add':
        return Number(a) + Number(b);
      case 'sub':
        return Number(a) - Number(b);
      case 'modulo':
        return Number(a) % Number(b);
      case 'multiply':
        return Number(a) * Number(b);
      case 'divide':
        return Math.trunc(Number(a) / Number(b));
      case 'distance':
        return Math.max(Math.abs(place(a).x - place(b).x), Math.abs(place(a).z - place(b).z));
      case 'inzone': {
        const [low, high, it] = [place(a), place(b), place(c)];
        const between = (axis: 'level' | 'x' | 'z') =>
          it[axis] >= low[axis] && it[axis] <= high[axis];
        return between('level') && between('x') && between('z');
      }
      case 'map_blocked':
        return this.#use.isBlocked?.(place(a)) ?? (new Missing(name) as unknown as Value);
      case 'p_teleport':
      case 'p_telejump':
      case 'p_walk':
        this.outcome.to = place(a);
        return null;
      case 'p_exactmove':
        this.outcome.to = place(b);
        return null;
      case 'loc_change':
        this.outcome.becomes = typeof a === 'string' ? a : word(a) || null;
        this.outcome.opens = true;
        return null;
      case 'loc_del':
        this.outcome.opens = true;
        return null;
      case 'loc_param':
        if (word(a) === 'next_loc_stage' && this.#use.next) return this.#use.next;
        return new Missing(name) as unknown as Value;
      // The part of a variable that has it all.
      case 'getbit_range':
        return a ?? null;
      case 'stat':
      case 'stat_base':
        return new Need('levels', word(a)) as unknown as Value;
      case 'inv_total':
        return new Need('items', word(b)) as unknown as Value;
      case 'stat_random':
        this.outcome.risky = true;
        return true;
      default:
        return new Missing(name) as unknown as Value;
    }
  }
}

/** What only shows something: a text, or how the character stands and walks. */
const PAGE = /^~(mesbox|objbox|doubleobjbox|chatplayer|chatnpc\w*|(\w+_)?bas(_\w+)?)$/;
/** Commands for pictures and sounds. */
const SHOWS =
  /^(%\w+|mes|say|anim|loc_anim|npc_anim|npc_say|spotanim_\w+|sound_synth|facesquare|if_close)$/;
const CHOICE = /^~p_choice(\d)(_header)?$/;
const LEADS = /^@multi(\d)$/;

/** The result of a command that is not known here. Fine as long as nothing hangs on it. */
class Missing {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
}
/** How far a quest is: done, it is assumed. */
class Progress {
  readonly quest: string;
  readonly complete: number;
  readonly isPart: boolean;
  constructor(quest: string, complete: number, isPart = false) {
    this.quest = quest;
    this.complete = complete;
    this.isPart = isPart;
  }
}
/** How high a level is, or how many of an item are carried: enough, it is assumed. */
class Need {
  readonly what: 'levels' | 'items';
  readonly name: string;
  constructor(what: Need['what'], name: string) {
    this.what = what;
    this.name = name;
  }
}

const known = (v: Value): Value => {
  if (v instanceof Progress) throw new Unknown((v as Progress).quest);
  if (v instanceof Missing || v instanceof Need) throw new Unknown((v as Missing).name);
  return v;
};
/** Names of levels and items look like commands that are not known. */
const word = (v: Value | undefined): string => (v instanceof Missing ? (v as Missing).name : '');

/** Variables hold a time when they are compared with the clock. */
const isTimer = (v: Value) => word(v).startsWith('%');
const isClock = (v: Value) => word(v) === 'map_clock';

class Block {
  readonly #run: Run;
  readonly #tokens: Token[];
  readonly #env: Env;
  #at = 0;

  constructor(run: Run, all: Token[], env: Env) {
    this.#run = run;
    this.#tokens = all;
    this.#env = env;
  }

  run(): void {
    while (this.#at < this.#tokens.length) this.#statement(true);
  }

  #peek(offset = 0): string {
    const t = this.#tokens[this.#at + offset];
    return t && t.kind !== 'text' ? t.text : '';
  }
  #next(): Token {
    const t = this.#tokens[this.#at++];
    if (!t) throw new Unknown('end of script');
    return t;
  }
  #take(text: string): boolean {
    if (this.#peek() !== text) return false;
    this.#at++;
    return true;
  }
  #need(text: string): void {
    if (!this.#take(text)) throw new Unknown(`"${text}" expected, not "${this.#peek()}"`);
  }

  /** Jump over one statement or block. */
  #skip(): void {
    let depth = 0;
    const word = this.#peek();
    for (;;) {
      const { kind, text } = this.#next();
      if (kind !== 'sign') continue;
      if (text === '(' || text === '{') depth++;
      if (text === ')' || text === '}') depth--;
      if (depth > 0) continue;
      if (text === '}' || (text === ';' && depth === 0)) break;
      if (depth < 0) throw new Unknown('unbalanced');
      // The condition has been read: what it leads to is still to come.
      if (text === ')' && /^(if|while)$/.test(word) && this.#peek() !== '{') {
        this.#skip();
        break;
      }
    }
    if (word === 'if' && this.#take('else')) this.#skip();
  }

  #body(live: boolean): void {
    if (!live) return this.#skip();
    if (!this.#take('{')) return this.#statement(true);
    while (!this.#take('}')) this.#statement(true);
  }

  #statement(live: boolean): void {
    this.#run.step();
    if (!live) return this.#skip();
    const word = this.#peek();
    if (word === '{') return this.#body(true);
    if (word === ';') return void this.#at++;
    if (word === 'if') {
      this.#at++;
      this.#need('(');
      const yes = this.#isIdle() ? false : this.#condition();
      this.#need(')');
      this.#body(yes);
      if (this.#take('else')) this.#body(!yes);
      return;
    }
    if (word === 'while') {
      // Looking for the other half of a door. It does not matter which is found.
      if (!/^\.?loc_findnext$/.test(this.#peek(2))) throw new Unknown('while');
      return this.#skip();
    }
    if (word === 'return') {
      this.#at++;
      const values: Value[] = [];
      if (this.#take('(')) {
        while (!this.#take(')')) {
          values.push(this.#expression());
          this.#take(',');
        }
      }
      throw new Returned(values.length > 1 ? values : (values[0] ?? null));
    }
    if (word.startsWith('switch_')) return this.#switch();
    if (word.startsWith('def_') || (word.startsWith('$') && /^[,=]$/.test(this.#peek(1)))) {
      if (word.startsWith('def_')) this.#at++;
      const names = [this.#next().text];
      while (this.#take(',')) {
        if (this.#peek().startsWith('def_')) this.#at++;
        names.push(this.#next().text);
      }
      if (this.#take('=')) {
        const value = this.#expression();
        if (names.length > 1 && !Array.isArray(value)) throw new Unknown(names.join());
        for (const [i, name] of names.entries()) {
          this.#env.set(name, Array.isArray(value) ? (value[i] ?? null) : value);
        }
      }
      this.#need(';');
      return;
    }
    if (/^[%]/.test(word)) return this.#skip();
    this.#expression();
    this.#need(';');
  }

  /**
   * Whether an `if` only shows, says or sounds something, or keeps something in mind. Then its
   * condition is jumped over.
   */
  #isIdle(): boolean {
    const start = this.#at;
    // What is looked for is something else than what is used.
    const isOther = this.#peek() === 'loc_find';
    for (let depth = 0; depth > 0 || this.#peek() !== ')'; this.#at++) {
      if (this.#at >= this.#tokens.length) throw new Unknown('unbalanced');
      if (this.#peek() === '(') depth++;
      if (this.#peek() === ')') depth--;
    }
    const end = this.#at++;
    const isBlock = this.#take('{');
    let is = true;
    do {
      const next = this.#peek();
      is &&= SHOWS.test(next) || PAGE.test(next) || (isOther && /^loc_(change|add)$/.test(next));
      if (is) this.#skip();
    } while (is && isBlock && this.#peek() !== '}');
    if (isBlock) this.#at++;
    is &&= this.#peek() !== 'else';
    this.#at = is ? end : start;
    return is;
  }

  /** A quest is only needed if the whole comes out otherwise without it. */
  #condition(): boolean {
    const start = this.#at;
    const { quests, stages } = this.#run.outcome;
    const before = quests.length;
    const earlier = { ...stages };
    const yes = known(this.#expression()) === true;
    if (quests.length === before) return yes;
    const end = this.#at;
    this.#at = start;
    if (this.#run.anew(() => known(this.#expression()) === true) === yes) {
      quests.length = before;
      this.#run.outcome.stages = earlier;
    }
    this.#at = end;
    return yes;
  }

  #switch(): void {
    this.#at++;
    this.#need('(');
    const value = this.#expression();
    // How far a quest is: as for one who has done it.
    const isIt = (v: Value) =>
      value instanceof Progress
        ? this.#run.done(value as Progress, '=', false, Number(v))
        : same(value, v);
    if (!(value instanceof Progress)) known(value);
    this.#need(')');
    this.#need('{');
    let found = false;
    let other: number | null = null;
    const named: number[] = [];
    while (!this.#take('}')) {
      this.#need('case');
      let hit = false;
      do {
        if (this.#take('default')) other = this.#at;
        else {
          const each = this.#expression();
          named.push(Number(each));
          if (isIt(each)) hit = true;
        }
      } while (this.#take(','));
      if (other === this.#at) other = this.#at + 1;
      this.#need(':');
      while (this.#peek() !== 'case' && this.#peek() !== '}') {
        this.#statement(hit && !found);
      }
      found ||= hit;
    }
    if (found || other === null) return;
    if (value instanceof Progress) {
      const { shut } = this.#run.outcome;
      const { quest } = value as Progress;
      shut[quest] = [...(shut[quest] ?? []), ...named];
    }
    const end = this.#at;
    this.#at = other;
    while (this.#peek() !== 'case' && this.#peek() !== '}') this.#statement(true);
    this.#at = end;
  }

  #expression(): Value {
    let left = this.#compare();
    for (;;) {
      if (this.#take('&')) left = this.#join(left, false);
      else if (this.#take('|')) left = this.#join(left, true);
      else return left;
    }
  }

  /**
   * The other side of "and" or "or". Beside something that is settled or unknown, nobody is assumed
   * to bring something for it.
   */
  #join(left: Value, settles: boolean): Value {
    const { outcome } = this.#run;
    const [levels, items] = [{ ...outcome.levels }, { ...outcome.items }];
    const needs = () => JSON.stringify([outcome.levels, outcome.items]);
    const before = needs();
    const right = this.#compare();
    const isOpen = left !== settles && !(left instanceof Missing);
    if (isOpen || needs() === before) return decide(left, right, settles);
    Object.assign(outcome, { levels, items });
    return left;
  }

  #compare(): Value {
    const isPassed = this.#peek().startsWith('$');
    const left = this.#sum();
    const sign = this.#peek();
    if (!/^[=!<>]$/.test(sign)) return left;
    this.#at++;
    const orSame = sign !== '=' && this.#take('=');
    const other = this.#sum();
    // Whether someone else is on it right now, or it was used just before: assume not.
    if (isTimer(left) && isClock(other)) return sign === '<' || sign === '!';
    if (isClock(left) && isTimer(other)) return sign === '>' || sign === '!';
    // The name of a kind of thing or of a shape. A script may have been given one.
    const isName = (v: Value) => word(v) !== 'loc_param' && this.#run.isThere(word(v));
    if (isPassed && isName(left) && isName(other)) {
      return (word(left) === word(other)) === (sign === '=');
    }
    const right = typeof left === 'string' && other instanceof Missing ? word(other) : other;
    if (right instanceof Missing) return right;
    known(right);
    // Sounds and the like: whatever is asked for or named is there.
    if (left instanceof Missing && right === null && this.#run.isThere(word(left))) {
      return sign === '!';
    }
    if (left instanceof Missing) return left;
    if (left instanceof Progress) {
      return this.#run.done(left as Progress, sign, orSame, Number(right));
    }
    if (left instanceof Need) return this.#run.assume(left as Need, sign, orSame, Number(right));
    if (sign === '=') return same(known(left), right);
    if (sign === '!') return !same(known(left), right);
    const [a, b] = [Number(known(left)), Number(right)];
    return (sign === '<' ? a < b : a > b) || (orSame && a === b);
  }

  #sum(): Value {
    let left = this.#value();
    while (/^[+\-*%/]$/.test(this.#peek())) {
      const sign = this.#next().text;
      const [a, b] = [Number(known(left)), Number(known(this.#value()))];
      if (sign === '+') left = a + b;
      else if (sign === '-') left = a - b;
      else if (sign === '*') left = a * b;
      else if (sign === '%') left = a % b;
      else left = Math.trunc(a / b);
    }
    return left;
  }

  #args(): Value[] {
    const all: Value[] = [];
    if (!this.#take('(')) return all;
    while (!this.#take(')')) {
      const v = this.#expression();
      all.push(...(Array.isArray(v) ? v : [v]));
      this.#take(',');
    }
    return all;
  }

  #value(): Value {
    if (this.#take('(')) {
      const v = this.#expression();
      this.#need(')');
      return v;
    }
    if (this.#take('-')) return -Number(known(this.#value()));
    const { kind, text } = this.#next();
    if (kind === 'text') return text;
    if (kind === 'coord') return parseCoord(text);
    if (kind === 'number') return Number(text);
    if (kind !== 'word') throw new Unknown(text);
    if (text === 'true') return true;
    if (text === 'false') return false;
    if (text === 'null') return null;
    if (text.startsWith('$')) return this.#env.get(text) ?? null;
    if (text.startsWith('^')) return this.#run.constant(text.slice(1));
    if (text.startsWith('%')) return this.#run.variable(text);
    if (PAGE.test(text)) {
      this.#args();
      return null;
    }
    if (text === '~damage_self') this.#run.outcome.risky = true;
    const [, count] = CHOICE.exec(text) ?? [];
    if (count) return this.#run.choose(this.#args().slice(0, 2 * Number(count)));
    if (LEADS.test(text)) {
      this.#run.call(`label,${word(this.#run.choose(this.#args()))}`, []);
      throw new Returned(null);
    }
    if (text.startsWith('~')) return this.#run.call(`proc,${text.slice(1)}`, this.#args());
    if (text.startsWith('@')) {
      this.#run.call(`label,${text.slice(1)}`, this.#args());
      throw new Returned(null);
    }
    return this.#run.command(text, this.#args());
  }
}

/** "And" and "or": what is not known does not matter if the other side settles it. */
function decide(a: Value, b: Value, settles: boolean): Value {
  if (a === settles || b === settles) return settles;
  return [a, b].find((v) => v instanceof Missing) ?? !settles;
}

function same(a: Value, b: Value): boolean {
  if (a !== null && b !== null && isCoord(a) && isCoord(b)) {
    return a.level === b.level && a.x === b.x && a.z === b.z;
  }
  return a === b;
}
