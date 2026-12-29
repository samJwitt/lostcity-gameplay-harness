import {
  inWilderness,
  type Clue,
  type ClueKind,
  type ClueTier,
  type Doing,
  type Guardian,
  type GuideStep,
  type Spot,
} from '@harness/protocol';
import { cols, get, param, type Config, type Content } from './content.ts';
import { questVariables } from './quests.ts';
import { mostOf, type Creature } from './creatures.ts';
import { readPrayers } from './prayers.ts';
import { type Host, type Library, type Running, type Value } from './runescript.ts';
import type { Scenery, SceneryType } from './scenery.ts';
import { parseCoord } from './script.ts';

/**
 * How every clue is solved. Nothing of it is written down here: the scripts of whoever and whatever
 * might solve a clue are run with its scroll in the bag, and those that hand out the next one do.
 */

const TIERS: readonly ClueTier[] = ['easy', 'medium', 'hard'];
/** Where the game keeps all that belongs to trails. */
const TRAILS = 'minigames/game_trail/';
const SPADE = 'spade';
/** The bit of the variable for trails that says whether the guardian is dead. */
const GUARDIAN_DEAD = 1 << 4;
/** The rings of the Duel Arena, by the lists of their zones. */
const RINGS = /^duel_arena_(obstacle_)?fight_zones$/;
/** What the scripts do for a creature that strikes. */
const CASTS = 'proc,npc_cast_spell';
const STRIKES = 'proc,npc_default_attack';
/** The prayer against each of them, and a cure to have at hand. */
const AGAINST: Record<string, string> = {
  melee: 'Protect from Melee',
  magic: 'Protect from Magic',
};
const CURE = 'Antipoison(3)';
/** The most questions of one talk that are answered, and talks until all instruments are there. */
const MOST_ANSWERS = 3;
const MOST_TALKS = 10;
const BAG = 28;
/** Whoever is this near to where a guide sends somebody is who it means. */
const NEARBY = 14;
/** The most things that a clue takes, one after the other. */
const MOST_ROUNDS = 8;
const PIECES = 'Sliding piece';

/** The clues in play, by the lists that the game draws them from. */
export function cluesInPlay(content: Content): { key: string; tier: ClueTier }[] {
  const lists = content.configs('enum');
  return TIERS.flatMap((tier) =>
    (lists.get(`trail_${tier}_enum`)?.lines ?? [])
      .filter(([k]) => k === 'val')
      .map(([, v]) => ({ key: v.slice(v.indexOf(',') + 1), tier })),
  );
}

type Piece = Omit<Scenery, 'type'> & { type: SceneryType };

/** The world as far as clues are about it. */
export interface Setting {
  scenery: readonly Piece[];
  spawns: readonly (Spot & { creature: Creature })[];
  npcs: ReadonlyMap<number, Creature>;
  types: ReadonlyMap<string, SceneryType>;
}

/** What a script is about, and what the character has when it is run. */
interface Scene {
  script: string;
  bag: readonly string[];
  at: Spot;
  npc?: (Spot & { creature: Creature }) | undefined;
  loc?: Piece | undefined;
  /** How far the trail is, and all that belongs to it. */
  status?: number;
  /** How far a quest is, by its variable. None has been begun otherwise. */
  quest?: { variable: string; at: number };
  /** Which of the answers to give to each question. */
  answers?: readonly number[];
}

/** What has come of it. */
interface Outcome {
  /** The clues that were traded in for the next one. */
  solved: Set<string>;
  /** Things that it has asked for, or handed out. */
  about: Set<string>;
  gave: Set<string>;
  /** Who was called up. */
  called: string | null;
  /** What the scenery has turned into. */
  became: string | null;
  /** How far the trail is now. */
  status: number;
  /** The answers that were given. */
  said: string[];
  /** Those to a question for which there was none any more. */
  asks: string[];
}

// eslint-disable-next-line require-yield
function* nothing(...values: Value[]): Generator<never, Value[], number> {
  return values;
}

/** Runs scripts, only to see what they would do. */
class Stage {
  readonly #library: Library;
  readonly #objs: Map<string, Config>;
  readonly #params: Map<string, Config>;

  constructor(content: Content, library: Library) {
    this.#library = library;
    this.#objs = content.configs('obj');
    this.#params = content.configs('param');
  }

  /** A setting as a value. One that is not there has the one that is usual for its kind. */
  #value(text: string | undefined, name: string): Value {
    const usual = this.#params.get(name);
    const said = text ?? (usual && get(usual, 'default')) ?? 'null';
    if (said === 'null') return null;
    if (said.startsWith('^')) return this.#library.constant(said.slice(1)) ?? null;
    if (said === 'yes' || said === 'no') return said === 'yes';
    if (/^\d+(_\d+){4}$/.test(said)) return parseCoord(said);
    return /^-?\d+$/.test(said) ? Number(said) : said;
  }

  setting(item: string, name: string): Value {
    const obj = this.#objs.get(item);
    return this.#value(obj && param(obj, name), name);
  }

  category = (item: string): string | null =>
    get(this.#objs.get(item) ?? { name: item, file: '', lines: [] }, 'category') ?? null;

  run({ script, bag, at, npc, loc, status = 0, quest, answers: replies }: Scene): Outcome {
    const out: Outcome = {
      ...{ solved: new Set(), about: new Set(), gave: new Set() },
      ...{ called: null, became: null, status, said: [], asks: [] },
    };
    /** A question gives the number of the answer, which stands after its text. */
    const ask = (args: Value[], count: number) => {
      const texts = Array.from({ length: count }, (_, i) => String(args[2 * i]));
      const n = replies?.[out.said.length];
      // Without any answers at hand, nobody listens to what comes of it.
      if (replies && n === undefined) {
        out.asks = texts;
        throw new Error('Nobody answers.');
      }
      out.said.push(texts[n ?? 0]!);
      return nothing(args[2 * (n ?? 0) + 1]!);
    };
    const has = (item: Value) => {
      out.about.add(String(item));
      return bag.includes(String(item)) ? 1 : 0;
    };
    const hand = (item: Value) => {
      out.about.add(String(item));
      out.gave.add(String(item));
      return null;
    };
    const answers: Record<string, (...args: Value[]) => Value> = {
      map_members: () => 1,
      coord: () => at,
      last_item: () => SPADE,
      // Whatever is asked for as a number has its answer among the things in the bag.
      last_int: () =>
        bag.map((i) => this.setting(i, 'trail_challenge_answer')).find((n) => !!n) ?? 0,
      // Luck never strikes, so that only what is sure happens.
      random: (most) => Number(most) - 1,
      inv_total: (where, item) => (where === 'inv' ? has(item!) : 0),
      inv_totalcat: (where, kind) =>
        where === 'inv' ? bag.filter((i) => this.category(i) === kind).length : 0,
      inv_size: () => BAG,
      inv_getobj: (where, slot) => (where === 'inv' ? (bag[Number(slot)] ?? null) : null),
      inv_add: (_, item) => hand(item!),
      obj_add: (_, item) => hand(item!),
      oc_category: (item) => this.category(String(item)),
      oc_param: (item, name) => this.setting(String(item), String(name)),
      npc_type: () => npc?.creature.key ?? null,
      npc_name: () => npc?.creature.name ?? '',
      npc_category: () => npc?.creature.category ?? null,
      npc_coord: () => (npc ? { x: npc.x, z: npc.z, level: npc.level } : null),
      npc_findhero: () => 1,
      npc_findnext: () => false,
      npc_param: (name) =>
        this.#value(npc && param(npc.creature.config, String(name)), String(name)),
      npc_add: (_, kind) => ((out.called = String(kind)), null),
      loc_type: () => loc?.type.key ?? null,
      loc_category: () => loc?.type.category ?? null,
      loc_coord: () => (loc ? { x: loc.x, z: loc.z, level: loc.level } : null),
      loc_param: (name) => this.#value(loc && param(loc.type.config, String(name)), String(name)),
      loc_change: (kind) => ((out.became = String(kind)), null),
      inzone: (low, high, spot) => {
        const [a, b, c] = [low, high, spot] as unknown as Spot[];
        if (!a || !b || !c) return false;
        return (['x', 'z', 'level'] as const).every((k) => c[k] >= a[k] && c[k] <= b[k]);
      },
    };
    const host: Host = {
      get: (name) =>
        name === 'trail_status' ? out.status : name === quest?.variable ? quest.at : 0,
      set: (name, value) => {
        if (name === 'trail_status') out.status = Number(value);
      },
      command: (name, args) => answers[name]?.(...args),
      own(name, args): Running | undefined {
        if (/^proc,progress_clue_/.test(name)) {
          out.solved.add(String(args[0]));
          return nothing();
        }
        if (name === 'proc,trail_puzzle_complete') return nothing(true);
        const choice = /^proc,p_choice(\d)/.exec(name);
        if (choice) return ask(args, Number(choice[1]));
        // What is only said or shown.
        if (/^proc,(chat|mesbox|objbox|doubleobjbox|displaymessage|music)/.test(name)) {
          return nothing();
        }
        return undefined;
      },
    };
    try {
      const run = this.#library.run(script, [], host);
      for (let step = run.next(); !step.done; step = run.next(0));
    } catch {
      // It went on into something that has nothing to do with clues.
    }
    return out;
  }
}

/** How a creature strikes somebody who has this prayer on, or none, and how hard at most. */
function blowsOf(
  library: Library,
  spells: ReadonlyMap<Value, number>,
  { key, blow }: Creature,
  prayer: string | null,
) {
  const strikes: Record<string, number> = {};
  let poisons = false;
  // What it does may be a matter of luck.
  for (const luck of [0, 1]) {
    const host: Host = {
      get: (name) => (name === prayer ? 1 : 0),
      set: () => {},
      command(name, args) {
        if (name === 'random') return luck * (Number(args[0]) - 1);
        if (name === 'queue' && args[0] === 'poison_player') poisons = true;
        return undefined;
      },
      own(name, [spell = null]): Running | undefined {
        if (name === CASTS) strikes['magic'] = spells.get(spell) ?? blow;
        else if (name === STRIKES) strikes['melee'] = blow;
        else return undefined;
        return nothing();
      },
    };
    const run = library.run(`ai_opplayer2,${key}`, [], host);
    for (let step = run.next(); !step.done; step = run.next(0));
  }
  return { strikes, poisons };
}

/** Everything that the game hands out clues for, with how each is solved. */
export function readClues(content: Content, library: Library, world: Setting): Clue[] {
  const stage = new Stage(content, library);
  const objs = content.configs('obj');
  const nameOf = (item: string) => get(objs.get(item)!, 'name') ?? item;
  const all = cluesInPlay(content);
  const inPlay = new Set(all.map((c) => c.key));

  /** The scripts of a kind that may come to speak of something, by its key. */
  function speakingOf(kind: RegExp, what: RegExp): Map<string, string[]> {
    const found = new Map<string, string[]>();
    for (const name of library.names()) {
      if (!kind.test(name)) continue;
      // Some call procedures by a command, which is not followed otherwise.
      const own = [...library.source(name).matchAll(/\bgosub\((\w+)\)/g)].map(
        (m) => `proc,${m[1]}`,
      );
      const all = [name, ...own].flatMap((n) => [...library.reach(n)]);
      const words = all.flatMap((n) => library.source(n).match(what) ?? []);
      for (const word of new Set(words)) found.set(word, [...(found.get(word) ?? []), name]);
    }
    return found;
  }
  const scrolls = /\btrail_clue_\w+/g;
  const talks = speakingOf(/^opnpc1,/, scrolls);
  const handled = speakingOf(/^oploc[1-5],/, scrolls);
  const deaths = speakingOf(/^ai_queue3,/, scrolls);

  /** Whether a script is that of somebody or something, by its key or its category. */
  const isOf =
    ({ key, category }: { key: string; category: string | null }) =>
    (script: string) => {
      const about = script.slice(script.indexOf(',') + 1);
      return about === key || about === `_${category}`;
    };
  /** The script that a click runs. That of one kind goes before that of its category. */
  const scriptOf = (on: string, it: { key: string; category: string | null }) =>
    [`${on},${it.key}`, `${on},_${it.category}`].find((name) => library.has(name));

  /** Do something with a clue in the bag, and fetch whatever it takes, until it is solved. */
  function solve(clue: string, scene: Omit<Scene, 'bag'>) {
    const casket = stage.setting(clue, 'trail_casket');
    const takes: string[] = [];
    let guardian: string | null = null;
    for (let i = 0; i < MOST_ROUNDS; i++) {
      const out = stage.run({
        ...scene,
        bag: [clue, ...takes],
        status: guardian ? GUARDIAN_DEAD : 0,
      });
      if (out.solved.has(clue) || out.gave.has(String(casket))) return { takes, guardian };
      if (out.called && !guardian) {
        guardian = out.called;
        continue;
      }
      const next = [...out.about].find(
        (item) =>
          objs.get(item)?.file.startsWith(TRAILS) && !inPlay.has(item) && !takes.includes(item),
      );
      if (!next) return null;
      takes.push(next);
    }
    return null;
  }

  const spotOf = ({ x, z, level }: Spot): Spot => ({ x, z, level });
  const near = (a: Spot, b: Spot) =>
    a.level === b.level && Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z)) <= NEARBY;

  /**
   * Where to find one of these, close to somewhere if that is given. Else null if anybody of that
   * name will do, and they live in several places.
   */
  function whereIs(good: Setting['spawns'][number][], close?: Spot): Spot | null {
    const { name } = good[0]!.creature;
    const others = world.spawns.filter((s) => s.creature.name === name && !good.includes(s));
    const isOnePlace = good.every((s) => near(s, good[0]!));
    if (!close && others.length === 0 && !isOnePlace) return null;
    const away = (s: Spot) => (close ? Math.hypot(s.x - close.x, s.z - close.z) : 0);
    // Where nobody else of that name stands about.
    const alone = good.filter((s) => !others.some((o) => near(o, s)));
    return spotOf([...(alone.length > 0 ? alone : good)].sort((a, b) => away(a) - away(b))[0]!);
  }

  interface Way extends Partial<Pick<Clue, 'guardian' | 'silent'>> {
    kind: ClueKind;
    at: Spot | null;
    steps: GuideStep[];
  }
  const step = (id: string, parts: Doing[], more: Partial<GuideStep> = {}): GuideStep => ({
    ...{ id, when: {}, do: parts },
    ...more,
  });
  const amounts = (items: string[]) => Object.fromEntries(items.map((i) => [nameOf(i), 1]));

  /** All that may come of a talk, by what is answered. */
  function* talksWith(scene: Omit<Scene, 'answers'>, answers: number[] = []): Generator<Outcome> {
    const out = stage.run({ ...scene, answers });
    if (out.asks.length === 0) yield out;
    else if (answers.length < MOST_ANSWERS) {
      for (const i of out.asks.keys()) yield* talksWith(scene, [...answers, i]);
    }
  }

  /**
   * Who hands out the instruments that coordinates take, one after the other, to whoever has such
   * a clue. Nobody can see how far that is, so each talk has the answers for all cases: the first
   * time, and when what was given is lost.
   */
  function round(clue: string, takes: string[]): Pick<Clue, 'steps' | 'silent'> {
    const scripts = [...speakingOf(/^opnpc1,/, new RegExp(`\\b(${takes.join('|')})\\b`, 'g'))];
    const speak = new Set(scripts.flatMap(([, names]) => names));
    const people = world.spawns.flatMap((npc) => {
      const script = scriptOf('opnpc1', npc.creature);
      return script && speak.has(script) ? [{ npc, script }] : [];
    });
    type Person = (typeof people)[number];
    const sceneOf = ({ npc, script }: Person, has: string[], status: number) => ({
      ...{ script, at: npc, npc, bag: [clue, ...has], status },
    });
    /** Whoever gives one of these, or else gets it further. The shortest talk comes first. */
    const ask = (has: string[], wants: string[], status: number) =>
      people
        .flatMap((who) =>
          [...talksWith(sceneOf(who, has, status))].map((out) => ({
            ...{ who, out, gift: wants.find((item) => out.gave.has(item)) },
          })),
        )
        .filter(({ out, gift }) => gift || out.status !== status)
        .sort(
          (a, b) => Number(!a.gift) - Number(!b.gift) || a.out.said.length - b.out.said.length,
        )[0];

    const talks: { who: Person; gift: string | undefined; has: string[]; status: number }[] = [];
    const words = new Map<string, Set<string>>();
    const hear = (who: Person, said: string[]) => {
      const { name } = who.npc.creature;
      words.set(name, new Set([...(words.get(name) ?? []), ...said]));
    };
    const has: string[] = [];
    let status = 0;
    for (let i = 0; i < MOST_TALKS && has.length < takes.length; i++) {
      const wants = takes.filter((item) => !has.includes(item));
      const next = ask(has, wants, status);
      if (!next) return { steps: [], silent: {} };
      const { who, out, gift } = next;
      talks.push({ who, gift, has: [...has], status });
      hear(who, out.said);
      status = out.status;
      if (gift) has.push(gift);
    }
    for (const item of has) {
      const again = ask(
        has.filter((other) => other !== item),
        [item],
        status,
      );
      if (again?.gift) hear(again.who, again.out.said);
    }

    /** A quest that keeps somebody from speaking of it while it is under way. */
    const silent: Record<string, string> = {};
    for (const { who, gift, has, status } of talks) {
      const source = [...library.reach(who.script)].map(library.source).join('\n');
      for (const [variable, { name, complete }] of questVariables(content)) {
        if (!new RegExp(`%${variable}\\b`).test(source)) continue;
        const end = Number(library.constant(complete));
        const isDeaf = Array.from({ length: Math.max(0, end - 1) }, (_, i) => i + 1).some(
          (at) =>
            ![...talksWith({ ...sceneOf(who, has, status), quest: { variable, at } })].some(
              (out) => (gift ? out.gave.has(gift) : out.status !== status),
            ),
        );
        if (isDeaf) silent[who.npc.creature.name] = name;
      }
    }
    const steps = talks.map(({ who, gift }, i) => {
      const { name } = who.npc.creature;
      const at = whereIs(people.filter((p) => p.script === who.script).map((p) => p.npc));
      const choose = [...words.get(name)!];
      const to: Doing = { talk: name, ...(at && { at }), ...(choose.length > 0 && { choose }) };
      const id = `round_${i + 1}`;
      if (!gift) return step(id, [to], { when: { lacks: takes.map(nameOf), before: [id] } });
      const done = { has: { [nameOf(gift)]: 1 } };
      return step(id, [to], { when: { lacks: [nameOf(gift)] }, done });
    });
    return { steps, silent };
  }
  const rounds = new Map<string, ReturnType<typeof round>>();

  const variableOf = new Map(readPrayers(content).map((p) => [p.name, p.key]));
  const spells = new Map(
    [...mostOf(content)].map(([name, most]) => [library.constant(name) ?? null, most]),
  );
  const guardians = new Map<string, { guardian: Guardian; pray: string | undefined }>();
  /** Who guards a place, and the prayer that keeps off the most of what he does, if any does. */
  function guardianOf(creature: Creature) {
    const { key, name, level } = creature;
    const known = guardians.get(key);
    if (known) return known;
    const usual = blowsOf(library, spells, creature, null);
    /** The hardest of what gets through. */
    const harm = ({ strikes }: typeof usual, but?: string) =>
      Math.max(0, ...Object.entries(strikes).flatMap(([how, most]) => (how === but ? [] : [most])));
    const [best] = Object.entries(AGAINST)
      .flatMap(([how, prayer]) => {
        const variable = variableOf.get(prayer);
        return variable
          ? [{ prayer, harm: harm(blowsOf(library, spells, creature, variable), how) }]
          : [];
      })
      .sort((a, b) => a.harm - b.harm);
    const pray = best && best.harm < harm(usual) ? best.prayer : undefined;
    const strikes = Object.keys(usual.strikes).sort();
    const found = { guardian: { name, level, strikes, poisons: usual.poisons }, pray };
    guardians.set(key, found);
    return found;
  }

  function dig(clue: string, at: Spot): Way | null {
    const found = solve(clue, { script: `opheld1,${SPADE}`, at });
    if (!found) return null;
    const creature = [...world.npcs.values()].find((c) => c.key === found.guardian);
    const { guardian = null, pray } = creature ? guardianOf(creature) : {};
    const spade = get(objs.get(SPADE)!, 'iop1')!;
    const { takes } = found;
    const kinds = takes.join(' ');
    if (takes.length > 0 && !rounds.has(kinds)) rounds.set(kinds, round(clue, takes));
    const { steps = [], silent = {} } = rounds.get(kinds) ?? {};
    return {
      kind: takes.length > 0 ? 'coordinates' : 'dig',
      ...{ at, guardian, silent },
      steps: [
        ...(guardian
          ? [
              step(
                'guardian',
                [{ kill: guardian.name, level: guardian.level, ...(pray && { pray: [pray] }) }],
                { when: { seen: { npc: guardian.name, option: 'Attack' } }, danger: true },
              ),
            ]
          : []),
        ...steps,
        step(
          'dig',
          [
            { go: true, at, within: 1 },
            { interact: nameOf(SPADE), option: spade },
          ],
          {
            needs: amounts([SPADE, ...takes]),
            ...(guardian && { danger: true }),
            ...(guardian?.poisons && { wants: { [CURE]: 1 } }),
          },
        ),
      ],
    };
  }

  function talk(clue: string): Way | null {
    const scripts = talks.get(clue) ?? [];
    const good = world.spawns.flatMap((npc) => {
      const script = scriptOf('opnpc1', npc.creature);
      if (!script || !scripts.includes(script)) return [];
      const found = solve(clue, { script, at: npc, npc });
      return found ? [{ npc, ...found }] : [];
    });
    if (good.length === 0) return null;
    const [{ npc, takes }] = good as [(typeof good)[number]];
    const { name } = npc.creature;
    const at = whereIs(good.map((g) => g.npc).filter((s) => s.creature.name === name));
    const ask: Doing = { talk: name, ...(at && { at }) };
    const [gift] = takes;
    if (!gift) return { kind: 'talk', at, steps: [step('talk', [ask])] };
    const [had, once] = [{ [nameOf(gift)]: 1 }, { lacks: [nameOf(gift)] }];
    const first = step('ask', [ask], { when: once, done: { has: had } });
    const answer = stage.setting(gift, 'trail_challenge_answer');
    if (answer) {
      const last = step('answer', [ask, { enter: Number(answer) }], { needs: had });
      return { kind: 'challenge', at, steps: [first, last] };
    }
    const open = { interact: nameOf(gift), option: get(objs.get(gift)!, 'iop1')! };
    const last = step('solve', [open, { slide: PIECES }, ask], { needs: had });
    return { kind: 'puzzle', at, steps: [first, last] };
  }

  /** The option of a piece of scenery that solves a clue, and what else that takes. */
  function clicks(clue: string, loc: Piece) {
    for (const [i, option] of loc.type.options.entries()) {
      const script = option && scriptOf(`oploc${i + 1}`, loc.type);
      const found = script && solve(clue, { script, at: loc, loc });
      if (found) return { loc, option, takes: found.takes };
    }
    return null;
  }
  /** What it turns into when somebody has opened it, and by which option. */
  function opens(loc: Piece): { option: string; open: Piece } | null {
    for (const [i, option] of loc.type.options.entries()) {
      const script = option && scriptOf(`oploc${i + 1}`, loc.type);
      const { became } = script ? stage.run({ script, bag: [], at: loc, loc }) : { became: null };
      const type = world.types.get(became ?? '');
      if (option && type) return { option, open: { ...loc, type } };
    }
    return null;
  }

  function search(clue: string, places: Piece[]): Way | null {
    for (const loc of places) {
      const shut = opens(loc);
      const now = clicks(clue, loc);
      const later = shut && clicks(clue, shut.open);
      const found = now ?? later;
      if (!found) continue;
      const at = spotOf(loc);
      const use = (it: Piece, option: string, isMaybe: boolean): Doing => ({
        ...{ interact: it.type.name!, option, at, exact: true },
        ...(isMaybe && { maybe: true }),
      });
      const [key] = found.takes;
      if (key) {
        const first = fetch(clue, key, at);
        const had = { [nameOf(key)]: 1 };
        if (!first) continue;
        const open = step('open', [use(loc, found.option, false)], { needs: had });
        return { kind: 'locked', at, steps: [first, open] };
      }
      // It may stand open already, as somebody else has been there.
      const parts = [
        ...(shut && later ? [use(loc, shut.option, true)] : []),
        ...(later && now ? [use(later.loc, later.option, true)] : []),
        ...(later && now ? [] : [use(found.loc, found.option, false)]),
      ];
      return { kind: 'search', at, steps: [step('search', parts)] };
    }
    return null;
  }

  /** How to come by the key, which only certain creatures leave, and only to who has the clue. */
  function fetch(clue: string, key: string, to: Spot): GuideStep | null {
    const scripts = deaths.get(clue) ?? [];
    const good = world.spawns.filter((npc) => {
      const script = scriptOf('ai_queue3', npc.creature);
      if (!script || !scripts.includes(script) || !npc.creature.options.includes('Attack')) {
        return false;
      }
      return stage.run({ script, bag: [clue], at: npc, npc }).gave.has(key);
    });
    if (good.length === 0) return null;
    // Of several names, the one with the most of them about.
    const [most] = [...Map.groupBy(good, (s) => s.creature.name).values()].sort(
      (a, b) => b.length - a.length,
    );
    const at = whereIs(most!, to);
    const foe: Doing = { kill: most![0]!.creature.name, loot: [nameOf(key)], ...(at && { at }) };
    const done = { has: { [nameOf(key)]: 1 } };
    return step('key', [foe], { when: { lacks: [nameOf(key)] }, danger: true, done });
  }

  /** Where only two players get who duel with each other. */
  const rings = [...content.configs('dbrow').values()]
    .filter((row) => RINGS.test(row.name))
    .flatMap((row) => cols(row, 'coord_pair').map((pair) => pair.split(',').map(parseCoord)));
  const isInRing = (at: Spot | null) =>
    at !== null &&
    rings.some(
      ([low, high]) =>
        (['x', 'z'] as const).every((k) => at[k] >= low![k] && at[k] <= high![k]) &&
        at.level === low!.level,
    );

  const byPlace = Map.groupBy(world.scenery, ({ x, z, level }) => `${x},${z},${level}`);
  return all.flatMap(({ key, tier }) => {
    const obj = objs.get(key);
    if (!obj) return [];
    const at = stage.setting(key, 'trail_coord') as Spot | null;
    const placed = at ? (byPlace.get(`${at.x},${at.z},${at.level}`) ?? []) : [];
    const scripts = handled.get(key) ?? [];
    const found = !at
      ? (talk(key) ??
        search(
          key,
          world.scenery.filter(({ type }) => scripts.some(isOf(type))),
        ))
      : stage.setting(key, 'trail_casket')
        ? dig(key, at)
        : search(key, placed);
    if (!found) return [];
    const { guardian = null, silent = {}, ...way } = found;
    const text = (param(obj, 'trail_desc') ?? get(obj, 'desc') ?? '')
      .replace(/@\w{3}@/g, '')
      .replace(/\s*\|\s*/g, ' ')
      .trim();
    // Whoever leaves the key may live there too.
    const isWild = way.steps.some(({ do: parts }) => parts.some((d) => d.at && inWilderness(d.at)));
    const never = isInRing(way.at)
      ? 'the place is inside a ring of the Duel Arena, which only two players in a duel get into'
      : null;
    return [{ item: nameOf(key), key, tier, text, ...way, isWild, guardian, never, silent }];
  });
}
