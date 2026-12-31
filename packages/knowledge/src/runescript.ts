import type { Content } from './content.ts';
import { parseCoord, type Coord } from './script.ts';

/** What scripts work with. Names of items, characters and the like are plain text. */
export type Value = number | string | boolean | null | Coord;

/** How a script waits: for a page of text, an answer, or some ticks. */
export type Wait =
  | { kind: 'page'; who: string; text: string }
  | { kind: 'choice'; title: string; choices: string[] }
  /** Without `free`, the player can do nothing else meanwhile. */
  | { kind: 'ticks'; ticks: number; free?: boolean }
  /** For a number that the player types, or for a button in the open window. */
  | { kind: 'number' }
  | { kind: 'button' };

/** A script that is being run. It gives back control whenever it waits. */
export type Running<T = Value[]> = Generator<Wait, T, number>;

/** The game around the scripts: what they read, and what they change. */
export interface Host {
  /** One that begins with a dot is of the second character that a script has at hand. */
  get(variable: string): Value;
  set(variable: string, value: Value): void;
  /**
   * A command of the game. Undefined if there is none of that name: with arguments it is then
   * passed over, and without it is the name of something. One that begins with a dot is about the
   * second character or thing that a script has at hand.
   */
  command(name: string, args: Value[]): Value | undefined;
  /**
   * Scripts of the game that the host does in its own way, and commands that wait, which go by
   * names such as `command,p_delay`.
   */
  own?(name: string, args: Value[]): Running | undefined;
}

export type Expr =
  | { is: 'value'; value: Value }
  | { is: 'text'; parts: (string | Expr)[] }
  | { is: 'local' | 'variable' | 'constant'; name: string }
  | { is: 'call'; sign: '' | '~' | '@'; name: string; args: Expr[]; bare: boolean }
  | { is: 'two'; sign: string; left: Expr; right: Expr };

export type Statement =
  | { do: 'set'; targets: string[]; value: Expr }
  | { do: 'if'; test: Expr; then: Statement[]; other: Statement[] }
  | { do: 'while'; test: Expr; body: Statement[] }
  | { do: 'switch'; on: Expr; cases: { values: Expr[]; body: Statement[] }[]; other: Statement[] }
  | { do: 'return'; values: Expr[] }
  | { do: 'call'; what: Expr };

interface Script {
  params: string[];
  /** Where it is, such as `quests/quest_cook/scripts/cook.rs2`. */
  file: string;
  source: string;
  body?: Statement[];
}

type Token = { kind: 'text' | 'word' | 'number' | 'coord' | 'sign'; text: string };

/** Of a second character at hand, its own variables are named with a dot, as commands are. */
export const variableOf = (text: string): string | undefined => {
  const [, dot, name] = /^(\.?)%(.+)$/.exec(text) ?? [];
  return name?.startsWith('npc_') ? `${dot}${name}` : name;
};

const isWord = /(?:[~@]\.|\.%|[$^%~@.])?[a-z_\d][\w:+]*/iy;
const COORD = /^\d+_\d+_\d+_\d+_\d+$/;
/** Marks in texts that are for the client, not values to fill in. */
const CLIENT_MARK = /^<(p,\w+|br|\/?\w+=[^<>]*)>/;

/** Where a text ends, given that other texts may be within its `<…>`. */
function endOfText(source: string, from: number): number {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') i++;
    else if (c === '<' && !CLIENT_MARK.test(source.slice(i, i + 40))) depth++;
    else if (c === '>' && depth > 0) depth--;
    else if (c === '"') {
      if (depth === 0) return i;
      i = endOfText(source, i + 1);
    }
  }
  throw new Error('A text has no end.');
}

function tokens(source: string): Token[] {
  const all: Token[] = [];
  for (let i = 0; i < source.length;) {
    const c = source[i]!;
    if (/\s/.test(c)) i++;
    else if (c === '"') {
      const end = endOfText(source, i + 1);
      all.push({ kind: 'text', text: source.slice(i + 1, end) });
      i = end + 1;
    } else if (c === "'" && source[i + 2] === "'") {
      all.push({ kind: 'text', text: source[i + 1]! });
      i += 3;
    } else {
      isWord.lastIndex = i;
      // The colon after a case is no part of what it is for.
      const word = isWord.exec(source)?.[0].replace(/:$/, '');
      if (word) {
        const kind = COORD.test(word)
          ? 'coord'
          : /^(0x[\da-f]+|\d+)$/i.test(word)
            ? 'number'
            : 'word';
        all.push({ kind, text: word });
      } else all.push({ kind: 'sign', text: c });
      i += word?.length ?? 1;
    }
  }
  return all;
}

const PRECEDENCE: Record<string, number> = {
  ...{ '|': 1, '&': 2, '=': 3, '!': 3, '<': 3, '>': 3, '<=': 3, '>=': 3 },
  ...{ '+': 4, '-': 4, '*': 5, '/': 5, '%': 5 },
};

/** Turns the text of one script into statements. */
class Parser {
  readonly #tokens: Token[];
  #at = 0;

  constructor(source: string) {
    this.#tokens = tokens(source);
  }

  all(): Statement[] {
    const found: Statement[] = [];
    while (this.#at < this.#tokens.length) found.push(...this.#statement());
    return found;
  }

  expression(): Expr {
    return this.#expression(1);
  }

  #peek(offset = 0): string {
    const t = this.#tokens[this.#at + offset];
    return t && t.kind !== 'text' ? t.text : '';
  }
  #next(): Token {
    const t = this.#tokens[this.#at++];
    if (!t) throw new Error('The script ends too early.');
    return t;
  }
  #take(text: string): boolean {
    if (this.#peek() !== text) return false;
    this.#at++;
    return true;
  }
  /** The end of a statement. The compiler of the game lets some go without. */
  #end(): void {
    this.#take(';');
  }
  #need(text: string): void {
    if (!this.#take(text)) throw new Error(`"${text}" expected, not "${this.#peek()}".`);
  }

  #body(): Statement[] {
    if (!this.#take('{')) return this.#statement();
    const found: Statement[] = [];
    while (!this.#take('}')) found.push(...this.#statement());
    return found;
  }

  #statement(): Statement[] {
    const word = this.#peek();
    if (this.#take(';')) return [];
    if (word === '{') return this.#body();
    if (word === 'if' || word === 'while') {
      this.#at++;
      this.#need('(');
      const test = this.expression();
      this.#need(')');
      const body = this.#body();
      if (word === 'while') return [{ do: 'while', test, body }];
      return [{ do: 'if', test, then: body, other: this.#take('else') ? this.#body() : [] }];
    }
    if (word === 'return') {
      this.#at++;
      const values = this.#peek() === '(' ? this.#args() : [];
      this.#end();
      return [{ do: 'return', values }];
    }
    if (word.startsWith('switch_')) return [this.#switch()];
    if (word.startsWith('def_') || (/^([$%]|\.%)/.test(word) && this.#assigns())) {
      const targets: string[] = [];
      const first = { int: 0, string: '', boolean: false }[word.slice(4)] ?? null;
      do {
        if (this.#peek().startsWith('def_')) this.#at++;
        targets.push(this.#next().text);
        // The size of a list, or a place in it.
        if (this.#peek() === '(') this.#args();
      } while (this.#take(','));
      const value: Expr = this.#take('=') ? this.expression() : { is: 'value', value: first };
      this.#end();
      return [{ do: 'set', targets, value }];
    }
    const what = this.expression();
    this.#end();
    return [{ do: 'call', what }];
  }

  /** Whether this begins `$a = …` or `$a, $b = …`. */
  #assigns(): boolean {
    return /^[,=(]$/.test(this.#peek(1));
  }

  #switch(): Statement {
    this.#at++;
    this.#need('(');
    const on = this.expression();
    this.#need(')');
    this.#need('{');
    const cases: { values: Expr[]; body: Statement[] }[] = [];
    let other: Statement[] = [];
    while (!this.#take('}')) {
      this.#need('case');
      const values: Expr[] = [];
      let isOther = false;
      do {
        if (this.#take('default')) isOther = true;
        else values.push(this.expression());
      } while (this.#take(','));
      this.#need(':');
      const body: Statement[] = [];
      while (this.#peek() !== 'case' && this.#peek() !== '}') body.push(...this.#statement());
      if (isOther) other = body;
      cases.push({ values, body });
    }
    return { do: 'switch', on, cases, other };
  }

  #expression(least: number): Expr {
    let left = this.#value();
    for (;;) {
      let sign = this.#peek();
      if (/^[<>]$/.test(sign) && this.#peek(1) === '=') sign += '=';
      const rank = PRECEDENCE[sign];
      if (rank === undefined || rank < least) return left;
      this.#at += sign.length;
      left = { is: 'two', sign, left, right: this.#expression(rank + 1) };
    }
  }

  #args(): Expr[] {
    const all: Expr[] = [];
    this.#need('(');
    while (!this.#take(')')) {
      all.push(this.expression());
      this.#take(',');
    }
    return all;
  }

  #value(): Expr {
    if (this.#take('(')) {
      const inner = this.expression();
      this.#need(')');
      return inner;
    }
    if (this.#take('-')) {
      const zero: Expr = { is: 'value', value: 0 };
      return { is: 'two', sign: '-', left: zero, right: this.#value() };
    }
    const { kind, text } = this.#next();
    if (kind === 'text') return { is: 'text', parts: pieces(text) };
    if (kind === 'coord') return { is: 'value', value: parseCoord(text) };
    if (kind === 'number') return { is: 'value', value: Number(text) };
    if (kind !== 'word') throw new Error(`"${text}" is not expected here.`);
    if (text === 'true' || text === 'false') return { is: 'value', value: text === 'true' };
    if (text === 'null') return { is: 'value', value: null };
    if (text.startsWith('$')) {
      if (this.#peek() === '(') this.#args();
      return { is: 'local', name: text };
    }
    const variable = variableOf(text);
    if (variable) return { is: 'variable', name: variable };
    if (text.startsWith('^')) return { is: 'constant', name: text.slice(1) };
    const sign = /^[~@]/.test(text) ? (text[0] as '~' | '@') : '';
    const name = text.replace(/^[~@]\.?/, '');
    // Written `queue*(script, delay)(arguments)`.
    if (this.#peek() === '*' && this.#peek(1) === '(') this.#at++;
    const bare = this.#peek() !== '(';
    const args = bare ? [] : this.#args();
    if (!bare && this.#peek() === '(') args.push(...this.#args());
    return { is: 'call', sign, name, args, bare };
  }
}

/** A text with values to fill in, as `<$name>` or `<displayname()>`. */
function pieces(text: string): (string | Expr)[] {
  const all: (string | Expr)[] = [];
  let plain = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c !== '<') {
      plain += c;
      continue;
    }
    const mark = CLIENT_MARK.exec(text.slice(i))?.[0];
    if (mark) {
      i += mark.length - 1;
      continue;
    }
    let end = i + 1;
    while (end < text.length && text[end] !== '>') {
      end = text[end] === '"' ? endOfText(text, end + 1) + 1 : end + 1;
    }
    all.push(plain, new Parser(text.slice(i + 1, end)).expression());
    plain = '';
    i = end;
  }
  return [...all, plain].filter((p) => p !== '');
}

/** The script goes on in another one and does not come back. */
class Jump extends Error {
  readonly script: string;
  readonly args: Value[];
  constructor(script: string, args: Value[]) {
    super(`Goes on in ${script}.`);
    this.script = script;
    this.args = args;
  }
}
class Returned extends Error {
  readonly values: Value[];
  constructor(values: Value[]) {
    super('Returned.');
    this.values = values;
  }
}

/** No script goes on for this long by itself. */
const MOST_STEPS = 100_000;

const isCoord = (v: Value): v is Coord => typeof v === 'object' && v !== null;
export const same = (a: Value, b: Value): boolean =>
  isCoord(a) && isCoord(b) ? a.x === b.x && a.z === b.z && a.level === b.level : a === b;

export function two(sign: string, a: Value, b: Value): Value {
  switch (sign) {
    case '=':
      return same(a, b);
    case '!':
      return !same(a, b);
    case '<':
      return Number(a) < Number(b);
    case '>':
      return Number(a) > Number(b);
    case '<=':
      return Number(a) <= Number(b);
    case '>=':
      return Number(a) >= Number(b);
    case '+':
      return Number(a) + Number(b);
    case '-':
      return Number(a) - Number(b);
    case '*':
      return Number(a) * Number(b);
    case '/':
      return Math.trunc(Number(a) / Number(b));
    default:
      return Number(a) % Number(b);
  }
}

const bits = (from: number, to: number) => ((1 << (to - from + 1)) - 1) << from;

/** The commands that only work something out. */
export function pure(name: string, args: Value[]): Value | undefined {
  const [a, b, c, d] = args;
  const n = Number;
  switch (name) {
    case 'calc':
      return a ?? 0;
    case 'add':
      return n(a) + n(b);
    case 'sub':
      return n(a) - n(b);
    case 'multiply':
      return n(a) * n(b);
    case 'divide':
      return Math.trunc(n(a) / n(b));
    case 'modulo':
      return n(a) % n(b);
    case 'min':
      return Math.min(n(a), n(b));
    case 'max':
      return Math.max(n(a), n(b));
    case 'testbit':
      return (n(a) >> n(b)) & 1;
    case 'setbit':
      return n(a) | (1 << n(b));
    case 'clearbit':
      return n(a) & ~(1 << n(b));
    case 'togglebit':
      return n(a) ^ (1 << n(b));
    case 'clearbit_range':
      return n(a) & ~bits(n(b), n(c));
    case 'getbit_range':
      return (n(a) & bits(n(b), n(c))) >> n(b);
    case 'setbit_range_toint':
      return (n(a) & ~bits(n(c), n(d))) | (n(b) << n(c));
    case 'append':
      return `${String(a ?? '')}${String(b ?? '')}`;
    case 'tostring':
      return String(a ?? '');
    case 'lowercase':
      return String(a ?? '').toLowerCase();
    case 'string_length':
      return String(a ?? '').length;
    case 'compare':
      return a === b ? 0 : String(a) < String(b) ? -1 : 1;
    case 'string_indexof_char':
      return String(a ?? '').indexOf(String(b ?? ''));
    case 'string_indexof_string':
      return String(b ?? '').indexOf(String(a ?? ''));
    case 'substring':
      return String(a ?? '').slice(n(b), n(c));
    case 'movecoord':
      return a && isCoord(a) ? { level: a.level + n(c), x: a.x + n(b), z: a.z + n(d) } : null;
    case 'coordx':
      return a && isCoord(a) ? a.x : null;
    case 'coordy':
      return a && isCoord(a) ? a.level : null;
    case 'coordz':
      return a && isCoord(a) ? a.z : null;
    case 'distance':
      return a && b && isCoord(a) && isCoord(b)
        ? Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z))
        : null;
    default:
      return undefined;
  }
}

/**
 * The game's own scripts, run as the game runs them. What they do to the game is up to the host,
 * so this serves for reading a quest's journal as well as for playing the quest in a simulation.
 */
export class Library {
  readonly #scripts = new Map<string, Script>();
  readonly #constants = new Map<string, Value>();

  constructor(content: Pick<Content, 'files'>) {
    for (const { file, text } of content.files('rs2')) this.add(text, file);
    for (const { text } of content.files('constant')) {
      for (const [, name, value] of text.matchAll(/^\^(\w+)\s*=\s*(.+?)\s*(?:\/\/.*)?$/gm)) {
        const parsed = /^-?\d+$/.test(value!)
          ? Number(value)
          : COORD.test(value!)
            ? parseCoord(value!)
            : value === 'null'
              ? null
              : value!.replace(/^"(.*)"$/, '$1');
        this.#constants.set(name!, parsed);
      }
    }
  }

  add(text: string, file = ''): void {
    const source = text.replace(/\/\*[^]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const heads = [...source.matchAll(/^\[(\w+),([^\]]+)\][ \t]*(?:\(([^)]*)\))?(?:\([^)]*\))?/gm)];
    for (const [i, head] of heads.entries()) {
      const params = [...(head[3] ?? '').matchAll(/\$\w+/g)].map((m) => m[0]);
      const body = source.slice(head.index + head[0].length, heads[i + 1]?.index);
      this.#scripts.set(`${head[1]},${head[2]}`, { params, file, source: body });
    }
  }

  has = (script: string): boolean => this.#scripts.has(script);
  names = (): Iterable<string> => this.#scripts.keys();
  source = (script: string): string => this.#scripts.get(script)?.source ?? '';
  file = (script: string): string => this.#scripts.get(script)?.file ?? '';
  constant = (name: string): Value | undefined => this.#constants.get(name);

  /** What a script does, statement by statement, for whoever does not want to run it. */
  parsed(name: string): { params: string[]; body: Statement[] } | null {
    const script = this.#scripts.get(name);
    return script ? { params: script.params, body: this.#bodyOf(name, script) } : null;
  }

  #bodyOf(name: string, script: Script): Statement[] {
    try {
      return (script.body ??= new Parser(script.source).all());
    } catch (error) {
      throw new Error(`${name}: ${error instanceof Error ? error.message : 'cannot be read'}`, {
        cause: error,
      });
    }
  }

  /** This script and all that it can lead to, by name. */
  reach(script: string, most = 400, skip: (name: string) => boolean = () => false): Set<string> {
    const found = new Set<string>();
    const open = [script];
    while (open.length > 0 && found.size < most) {
      const name = open.pop()!;
      if (found.has(name) || !this.has(name) || skip(name)) continue;
      found.add(name);
      const source = this.source(name);
      for (const [, proc] of source.matchAll(/~(\w+)/g)) open.push(`proc,${proc}`);
      for (const [, label] of source.matchAll(/@(\w+)/g)) open.push(`label,${label}`);
      for (const [, queue] of source.matchAll(/queue\w*\((\w+)/g)) open.push(`queue,${queue}`);
      // The answers of a choice lead to labels that are named without a sign.
      for (const [, args] of source.matchAll(/@multi\d\(((?:"(?:[^"\\]|\\.)*"|[^)"])*)\)/g)) {
        const rest = args!.replace(/"(?:[^"\\]|\\.)*"/g, '');
        for (const [label] of rest.matchAll(/\w+/g)) open.push(`label,${label}`);
      }
    }
    return found;
  }

  /** Run a script from its beginning to its end, wherever it goes on. */
  *run(script: string, args: Value[], host: Host): Running {
    const count = { steps: 0 };
    let [name, given] = [script, args];
    for (;;) {
      try {
        return yield* this.#call(name, given, host, count);
      } catch (error) {
        if (!(error instanceof Jump)) throw error;
        [name, given] = [error.script, error.args];
      }
    }
  }

  *#call(name: string, args: Value[], host: Host, count: { steps: number }): Running {
    const own = host.own?.(name, args);
    if (own) return yield* own;
    const script = this.#scripts.get(name);
    if (!script) return [];
    const body = this.#bodyOf(name, script);
    const locals = new Map(script.params.map((p, i) => [p, args[i] ?? null]));
    const run = new Run(this, host, locals, count, (n, a) => this.#call(n, a, host, count));
    try {
      yield* run.all(body);
    } catch (error) {
      if (error instanceof Returned) return error.values;
      throw error;
    }
    return [];
  }
}

class Run {
  readonly #library: Library;
  readonly #host: Host;
  readonly #locals: Map<string, Value>;
  readonly #count: { steps: number };
  readonly #call: (name: string, args: Value[]) => Running;

  constructor(
    library: Library,
    host: Host,
    locals: Map<string, Value>,
    count: { steps: number },
    call: (name: string, args: Value[]) => Running,
  ) {
    this.#library = library;
    this.#host = host;
    this.#locals = locals;
    this.#count = count;
    this.#call = call;
  }

  *all(statements: Statement[]): Running<void> {
    for (const s of statements) yield* this.#one(s);
  }

  *#one(s: Statement): Running<void> {
    if (++this.#count.steps > MOST_STEPS) throw new Error('The script does not end.');
    switch (s.do) {
      case 'set': {
        const values = yield* this.#values(s.value);
        for (const [i, target] of s.targets.entries()) {
          const variable = variableOf(target);
          if (variable) this.#host.set(variable, values[i] ?? null);
          else this.#locals.set(target, values[i] ?? null);
        }
        return;
      }
      case 'if':
        return yield* this.all((yield* this.#value(s.test)) === true ? s.then : s.other);
      case 'while':
        while ((yield* this.#value(s.test)) === true) {
          if (++this.#count.steps > MOST_STEPS) throw new Error('The script does not end.');
          yield* this.all(s.body);
        }
        return;
      case 'switch': {
        const on = yield* this.#value(s.on);
        for (const { values, body } of s.cases) {
          for (const v of values) {
            if (same(on, yield* this.#value(v))) return yield* this.all(body);
          }
        }
        return yield* this.all(s.other);
      }
      case 'return': {
        const values: Value[] = [];
        for (const v of s.values) values.push(...(yield* this.#values(v)));
        throw new Returned(values);
      }
      case 'call':
        yield* this.#values(s.what);
    }
  }

  *#value(e: Expr): Running<Value> {
    return (yield* this.#values(e))[0] ?? null;
  }

  *#values(e: Expr): Running {
    switch (e.is) {
      case 'value':
        return [e.value];
      case 'text': {
        let text = '';
        for (const p of e.parts) {
          text += typeof p === 'string' ? p : String((yield* this.#value(p)) ?? '');
        }
        return [text];
      }
      case 'local':
        return [this.#locals.get(e.name) ?? null];
      case 'variable':
        return [this.#host.get(e.name)];
      case 'constant':
        return [this.#library.constant(e.name) ?? null];
      case 'two': {
        const left = yield* this.#value(e.left);
        // What comes after a sure answer is not looked at.
        if (e.sign === '&' && left !== true) return [false];
        if (e.sign === '|' && left === true) return [true];
        const right = yield* this.#value(e.right);
        if (e.sign === '&' || e.sign === '|') return [right === true];
        return [two(e.sign, left, right)];
      }
      case 'call': {
        const args: Value[] = [];
        for (const a of e.args) args.push(...(yield* this.#values(a)));
        if (e.sign === '~') return yield* this.#call(`proc,${e.name}`, args);
        if (e.sign === '@') throw new Jump(`label,${e.name}`, args);
        if (e.name === 'gosub') return yield* this.#call(`proc,${String(args[0])}`, args.slice(1));
        if (e.name === 'jump') throw new Jump(`label,${String(args[0])}`, args.slice(1));
        const own = this.#host.own?.(`command,${e.name}`, args);
        if (own) return yield* own;
        const answer = pure(e.name, args) ?? this.#host.command(e.name, args);
        if (answer !== undefined) return [answer];
        return [e.bare ? e.name : null];
      }
    }
  }
}
