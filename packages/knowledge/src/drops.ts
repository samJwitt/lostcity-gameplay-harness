import { CLUE_SCROLL, type Leaving } from '@harness/protocol';
import { param } from './content.ts';
import { deathDrop, type Creature } from './creatures.ts';
import { pure, two, variableOf, type Expr, type Library, type Statement } from './runescript.ts';
import type { Value } from './runescript.ts';

/**
 * What creatures leave behind, read from the scripts that run when they die. A script is not run
 * with one throw of the dice after another, but once with all of them: wherever it asks what was
 * thrown, both ways are followed, each with its share.
 */

/** Where somebody is killed. Some tables give other things under the ground than above it. */
export type Where = 'above' | 'below';
const PLACES: Record<Where, Value> = {
  above: { x: 3200, z: 3200, level: 0 },
  below: { x: 3200, z: 9600, level: 0 },
};

/** Something that was worked out: a plain value, or one that hangs on a throw of the dice. */
interface Known {
  roll?: number;
  of: (thrown: number) => Value;
  /** It hangs on the player or on the game, so it might as well be something else. */
  unsure?: boolean;
}
/** One way that the script may go. */
interface State {
  share: number;
  /** What each throw can still have been, all equally likely. */
  rolls: ReadonlyMap<number, readonly number[]>;
  locals: ReadonlyMap<string, Known>;
}
type Outcome = [state: State, values: Known[]];
interface After {
  /** Those that go on with what comes next. */
  on: State[];
  returned: Outcome[];
}

const plain = (value: Value, unsure = false): Known => ({ of: () => value, unsure });
const NOTHING = plain(null);
const COMPARES = new Set(['=', '!', '<', '>', '<=', '>=']);
/** Walks and vanishes, which leaves nothing. */
const DEATH = 'proc,npc_death';
/** Clue scrolls come by a procedure that is given how seldom that is. */
const CLUE = /^proc,trail_\w+cluedrop$/;
/** What comes more seldom than this is not worth a word: nobody will ever see it. */
const LEAST = 1 / 20_000;
/** So many ways in which things may be with the player are looked into. */
const MOST_CASES = 40;
/** No script of this kind goes on for longer. */
const MOST_STEPS = 200_000;
const MOST_DEPTH = 12;

const isTrue = (v: Value) => v === true;

/** One look through a script, for a player and a game that are as is assumed. */
class Reading {
  readonly #library: Library;
  readonly #npc: Creature;
  readonly #where: Where;
  readonly #matters: (script: string) => boolean;
  /** Questions about the player or the game that are not answered as they are for a new player. */
  readonly #turned: ReadonlySet<string>;
  /** All such questions that came up. */
  readonly asked = new Set<string>();
  readonly found: Leaving[] = [];
  #rolls = 0;
  #steps = 0;

  constructor(
    library: Library,
    npc: Creature,
    where: Where,
    matters: (script: string) => boolean,
    turned: ReadonlySet<string>,
  ) {
    this.#library = library;
    this.#npc = npc;
    this.#where = where;
    this.#matters = matters;
    this.#turned = turned;
  }

  read(script: string): void {
    this.#script(script, { share: 1, rolls: new Map(), locals: new Map() }, [], 0);
  }

  #script(name: string, from: State, args: Known[], depth: number): Outcome[] {
    const script = this.#library.parsed(name);
    if (!script || depth > MOST_DEPTH) return [[from, []]];
    const locals = new Map(script.params.map((p, i) => [p, args[i] ?? NOTHING]));
    const { on, returned } = this.#all(script.body, { ...from, locals }, depth);
    const back = ({ share, rolls }: State): State => ({ share, rolls, locals: from.locals });
    return [
      ...on.map((s): Outcome => [back(s), []]),
      ...returned.map(([s, values]): Outcome => [back(s), values]),
    ];
  }

  #all(statements: Statement[], from: State, depth: number): After {
    let on = [from];
    const returned: Outcome[] = [];
    for (const statement of statements) {
      const next = on.map((s) => this.#one(statement, s, depth));
      on = next.flatMap((n) => n.on);
      returned.push(...next.flatMap((n) => n.returned));
    }
    return { on, returned };
  }

  #each(outcomes: State[], go: (s: State) => After): After {
    const all = outcomes.map(go);
    return { on: all.flatMap((a) => a.on), returned: all.flatMap((a) => a.returned) };
  }

  #one(s: Statement, from: State, depth: number): After {
    if (++this.#steps > MOST_STEPS) throw new Error(`What ${this.#npc.key} leaves has no end.`);
    const going = (on: State[]): After => ({ on, returned: [] });
    switch (s.do) {
      case 'set':
        return going(
          this.#values(s.value, from, depth).map(([state, values]) => {
            const locals = new Map(state.locals);
            // What is written down about the player is not kept.
            for (const [i, target] of s.targets.entries())
              if (!variableOf(target)) locals.set(target, values[i] ?? NOTHING);
            return { ...state, locals };
          }),
        );
      case 'while':
      case 'if': {
        const key = JSON.stringify(s.test);
        const both = this.#values(s.test, from, depth).flatMap(([state, [test = NOTHING]]) => {
          const sure = test.unsure ? plain(this.#answer(key, isTrue(test.of(0)))) : test;
          return this.#split(state, sure).map(([one, is]) => ({ one, is: isTrue(is) }));
        });
        const of = (is: boolean) => both.filter((b) => b.is === is).map((b) => b.one);
        const body = s.do === 'if' ? s.then : s.body;
        const yes = this.#each(of(true), (state) => this.#all(body, state, depth));
        const other = s.do === 'if' ? s.other : [];
        const no = this.#each(of(false), (state) => this.#all(other, state, depth));
        return { on: [...yes.on, ...no.on], returned: [...yes.returned, ...no.returned] };
      }
      case 'switch': {
        const key = JSON.stringify(s.on);
        const valueOf = (e: Expr) => this.#values(e, from, depth)[0]?.[1][0]?.of(0) ?? null;
        const cases = s.cases.map((c) => ({ body: c.body, values: c.values.map(valueOf) }));
        const states = this.#values(s.on, from, depth).flatMap(([state, [on = NOTHING]]) =>
          this.#split(state, on).map(([one, is]) => {
            const met = cases.find(({ values }) =>
              values.some((v) => {
                const isIt = isTrue(two('=', is, v));
                return on.unsure ? this.#answer(`${key} is ${String(v)}`, isIt) : isIt;
              }),
            );
            return { one, body: met?.body ?? s.other };
          }),
        );
        const all = states.map(({ one, body }) => this.#all(body, one, depth));
        return { on: all.flatMap((a) => a.on), returned: all.flatMap((a) => a.returned) };
      }
      case 'return':
        return { on: [], returned: this.#list(s.values, from, depth) };
      case 'call': {
        const { what } = s;
        // It goes on elsewhere and does not come back.
        const isLeft = what.is === 'call' && (what.sign === '@' || what.name === 'jump');
        const outcomes = this.#values(what, from, depth);
        return isLeft ? { on: [], returned: outcomes } : going(outcomes.map(([state]) => state));
      }
    }
  }

  /** The answer to a question about the player or the game, which could also be the other one. */
  #answer(question: string, usual: boolean): boolean {
    this.asked.add(question);
    return this.#turned.has(question) ? !usual : usual;
  }

  /** The ways that a value parts, by what it may be. */
  #split(state: State, known: Known): [State, Value][] {
    if (known.roll === undefined) return [[state, known.of(0)]];
    const all = state.rolls.get(known.roll)!;
    return [...Map.groupBy(all, known.of)].map(([value, thrown]) => [
      {
        ...state,
        share: (state.share * thrown.length) / all.length,
        rolls: new Map(state.rolls).set(known.roll!, thrown),
      },
      value,
    ]);
  }

  /** Several expressions one after the other, with all their values in one list. */
  #list(all: Expr[], from: State, depth: number): Outcome[] {
    let outcomes: Outcome[] = [[from, []]];
    for (const e of all) {
      outcomes = outcomes.flatMap(([state, before]) =>
        this.#values(e, state, depth).map(([s, values]): Outcome => [s, [...before, ...values]]),
      );
    }
    return outcomes;
  }

  #values(e: Expr, from: State, depth: number): Outcome[] {
    const only = (...values: Known[]): Outcome[] => [[from, values]];
    switch (e.is) {
      case 'value':
        return only(plain(e.value));
      case 'text':
        return only(NOTHING);
      case 'local':
        return only(from.locals.get(e.name) ?? NOTHING);
      case 'variable':
        return only(plain(0, true));
      case 'constant': {
        const usual = { true: 1, false: 0 }[e.name] ?? null;
        return only(plain(this.#library.constant(e.name) ?? usual));
      }
      case 'two': {
        const key = JSON.stringify(e);
        return this.#list([e.left, e.right], from, depth).map(([state, [a, b]]): Outcome => {
          const both = this.#together([a ?? NOTHING, b ?? NOTHING], ([x, y]) =>
            e.sign === '&'
              ? isTrue(x!) && isTrue(y!)
              : e.sign === '|'
                ? isTrue(x!) || isTrue(y!)
                : two(e.sign, x!, y!),
          );
          const isAsked = both.unsure && both.roll === undefined && COMPARES.has(e.sign);
          return [state, [isAsked ? plain(this.#answer(key, isTrue(both.of(0)))) : both]];
        });
      }
      case 'call':
        return this.#list(e.args, from, depth).flatMap(([state, args]) =>
          this.#call(e, state, args, depth),
        );
    }
  }

  /** What follows from several values, as long as not more than one throw is behind them. */
  #together(all: Known[], of: (values: Value[]) => Value): Known {
    const rolls = new Set(all.flatMap((k) => k.roll ?? []));
    const unsure = all.some((k) => k.unsure);
    if (rolls.size > 1) return plain(null, true);
    const [roll] = rolls;
    const work = (thrown: number) => of(all.map((k) => k.of(thrown)));
    if (roll === undefined) return plain(work(0), unsure);
    return { roll, of: work, unsure };
  }

  #call(
    { sign, name, bare }: Extract<Expr, { is: 'call' }>,
    state: State,
    args: Known[],
    depth: number,
  ): Outcome[] {
    const only = (value: Known): Outcome[] => [[state, [value]]];
    const text = (k: Known | undefined) => String(k?.of(0) ?? '');
    const isNamed = name === 'gosub' || name === 'jump';
    if (sign || isNamed) {
      const kind = sign === '@' || name === 'jump' ? 'label' : 'proc';
      const script = `${kind},${isNamed ? text(args[0]) : name}`;
      const given = isNamed ? args.slice(1) : args;
      if (CLUE.test(script)) {
        const seldom = Number(given[0]?.of(0));
        if (seldom > 0) this.#leave(CLUE_SCROLL, 1, state.share / seldom);
        return only(NOTHING);
      }
      return this.#matters(script)
        ? this.#script(script, state, given, depth + 1)
        : only(plain(null, true));
    }
    switch (name) {
      case 'random':
      case 'randominc': {
        const most = Number(args[0]?.of(0)) + (name === 'randominc' ? 1 : 0);
        if (!(most >= 1) || args[0]?.roll !== undefined) return only(plain(0, true));
        const roll = this.#rolls++;
        const thrown = Array.from({ length: most }, (_, i) => i);
        const rolls = new Map(state.rolls).set(roll, thrown);
        return [[{ ...state, rolls }, [{ roll, of: (n) => n }]]];
      }
      case 'obj_add': {
        const [, item = NOTHING, count] = args;
        // How many it is may be thrown as well, which is not told.
        const many = count && count.roll === undefined ? Number(count.of(0)) : 1;
        for (const [one, key] of this.#split(state, item))
          if (typeof key === 'string') this.#leave(key, many || 1, one.share);
        return only(NOTHING);
      }
      case 'npc_findhero':
      case 'map_members':
        return only(plain(1));
      case 'coord':
      case 'npc_coord':
        return only(plain(PLACES[this.#where]));
      case 'npc_type':
        return only(plain(this.#npc.key));
      case 'npc_category':
        return only(plain(this.#npc.category));
      case 'npc_param': {
        const wanted = text(args[0]);
        const value =
          wanted === 'death_drop' ? deathDrop(this.#npc) : param(this.#npc.config, wanted);
        return only(value === undefined ? plain(null, true) : plain(value));
      }
    }
    // A name on its own is that of something, if it is no command.
    const isScript = ['proc', 'label'].some((kind) => this.#library.has(`${kind},${name}`));
    if (bare && (isScript || !COMMANDS.test(name))) return only(plain(name));
    const answer = this.#together(args, (values) => pure(name, values) ?? null);
    const isPure =
      pure(
        name,
        args.map((a) => a.of(0)),
      ) !== undefined;
    return only(isPure ? answer : plain(null, true));
  }

  #leave(item: string, count: number, share: number): void {
    this.found.push({ item, count, share });
  }
}

/** Commands without arguments that say something about the player or the game. */
const COMMANDS = /^(\.?npc_|inv_|map_|loc_|last_|p_|busy|uid|displayname|gender|staffmodlevel)/;

/** One line for each item, with how often it comes in all. */
export function merge(all: Leaving[]): Leaving[] {
  const sums = new Map<string, Leaving>();
  for (const d of all) {
    const known = sums.get(d.item);
    if (known) known.share = Math.min(1, known.share + d.share);
    else sums.set(d.item, { ...d });
  }
  return [...sums.values()].sort((a, b) => b.share - a.share);
}

/**
 * Reads what somebody leaves when killed at such a place, by the names in the content. Null for
 * those without a script of their own, who only leave their bones. What only comes at some time, as in a quest, is there with its share at
 * that time.
 */
export function readDrops(library: Library): (npc: Creature, where: Where) => Leaving[] | null {
  const known = new Map<string, boolean>();
  const matters = (script: string): boolean => {
    if (script === DEATH) return false;
    let does = known.get(script);
    if (does === undefined) {
      const all = library.reach(script, 400, (name) => name === DEATH);
      does = [...all].some((name) => /\b(random|randominc|obj_add)\(/.test(library.source(name)));
      known.set(script, does);
    }
    return does;
  };
  return (npc, where) => {
    const script = [npc.key, `_${npc.category}`].map((who) => `ai_queue3,${who}`).find(library.has);
    if (!script) return null;
    const cases: ReadonlySet<string>[] = [new Set()];
    const seen = new Set<string>();
    const all = new Map<string, Leaving>();
    for (let i = 0; i < Math.min(cases.length, MOST_CASES); i++) {
      const reading = new Reading(library, npc, where, matters, cases[i]!);
      reading.read(script);
      // The first is how it usually is. The others only add what does not come then.
      for (const left of merge(reading.found)) if (!all.has(left.item)) all.set(left.item, left);
      for (const question of reading.asked) {
        if (seen.has(question)) continue;
        seen.add(question);
        cases.push(new Set([...cases[i]!, question]));
      }
    }
    return [...all.values()].filter((d) => d.share >= LEAST).sort((a, b) => b.share - a.share);
  };
}
