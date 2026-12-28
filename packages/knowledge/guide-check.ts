import {
  inWilderness,
  namesakes,
  type Condition,
  type Doing,
  type Guide,
  type QuestFacts,
  type Spot,
  type Traveller,
} from '@harness/protocol';
import { hasDoses } from '../core/src/quests/guide.ts';
import { stagesFor } from '../core/src/quests/stage.ts';
import {
  get,
  judge,
  maxRange,
  parseConfigs,
  readTeleports,
  readUses,
  usesOf,
  type Atlas,
  type Content,
  type Creature,
  type Library,
  type readWorld,
} from './src/index.ts';
import { param } from './src/content.ts';
import { parseCoord } from './src/script.ts';

/** Characters walk about, and big things have a middle of their own. */
const NEARBY = 14;
/** How far spells go, and arrows from any bow. */
const SPELL_RANGE = 10;
const BOW_RANGE = 7;
/** Something is used from beside it. */
const BESIDE = 3;
/** Stands for a name or a number that a script fills in. */
const FILLED = 'filledin';
/** In coins. The harness never throws away what is worth as much, so no guide should say so. */
const PRECIOUS = 1000;
/** What a script does when it opens a door or a chest, or lets somebody through. */
const OPENS = /~open_and_close|~open_chest|loc_change\(\w*(open|door)|p_tele(port|jump)/;
const LUMBRIDGE: Spot = { x: 3222, z: 3218, level: 0 };

const plains = new Map<string, string>();
/** The bare words of a text. The same names are asked for again and again. */
function plain(text: string): string {
  let bare = plains.get(text);
  if (bare === undefined) plains.set(text, (bare = bareWords(text)));
  return bare;
}
const bareWords = (text: string) =>
  text
    .toLowerCase()
    // Not what is less than something.
    .replace(/<(?! )[^<>\n]*>/g, ' ')
    .replace(/@\w{3}@/g, ' ')
    .replace(/[^a-z\d]+/g, ' ')
    .trim();
const far = (a: Spot, b: Spot) =>
  a.level === b.level ? Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z)) : Infinity;

export interface Findings {
  problems: string[];
  /** Stages whose pages in the journal are the same, so that something else has to tell. */
  alike: string[];
}

type Things = ReturnType<typeof readWorld>['types'];
type Thing = Things extends Map<unknown, infer T> ? T : never;

type Piece = Spot & { type: Thing };

/** What the scripts put at places of their own with a command, or near them, and where that is. */
function placed(
  library: Library,
  command: 'loc_add' | 'obj_add' | 'npc_add',
): (Spot & { key: string })[] {
  const near = 'map_findsquare\\((\\^?\\w+),[^()]*\\)';
  const call = new RegExp(`\\b${command}\\((?:${near}|(\\^?\\w+)), *(\\w+)`, 'g');
  return [...library.names()].flatMap((name) =>
    [...library.source(name).matchAll(call)].flatMap((m) => {
      const [place, key] = [m[1] ?? m[2], m[3]];
      const at = place!.startsWith('^') ? library.constant(place!.slice(1)) : place!;
      const spot = typeof at === 'string' && /^\d+(_\d+){4}$/.test(at) ? parseCoord(at) : at;
      return spot && typeof spot === 'object' && 'level' in spot ? [{ ...spot, key: key! }] : [];
    }),
  );
}

/** What stands there after the scripts have changed something: a mound that has been dug up. */
function changed(library: Library, types: Things, scenery: readonly Piece[]): Piece[] {
  const triggers = new Map<string, string[]>();
  for (const name of library.names()) {
    const [, about] = /^oploc\w,(\w+)$/.exec(name) ?? [];
    if (about) triggers.set(about, [...(triggers.get(about) ?? []), name]);
  }
  const known = new Map<string, Thing[]>();
  const becomes = (first: Thing): Thing[] => {
    const all = known.get(first.key) ?? [first];
    if (known.has(first.key)) return all;
    // It may turn into something that turns into something else.
    for (const { key, category, config } of all) {
      const names = [key, `_${category}`].flatMap((k) => triggers.get(k) ?? []);
      for (const name of new Set(names.flatMap((n) => [...library.reach(n)]))) {
        // Its own script may hand on what it becomes, such as the chest that is open.
        const word = names.includes(name) ? /[(,] *(\w+)/g : /\bloc_change\((\w+)/g;
        const text = library.source(name);
        // Many have it as a setting: every closed chest names the open one that belongs to it.
        const set = names.includes(name) ? [...text.matchAll(/\bloc_param\((\w+)\)/g)] : [];
        const nexts = [
          ...[...text.matchAll(word)].map(([, next]) => next),
          ...set.map(([, setting]) => param(config, setting!)),
        ];
        for (const next of nexts) {
          const type = types.get(next ?? '');
          if (type?.name && !all.includes(type)) all.push(type);
        }
      }
    }
    known.set(first.key, all);
    return all;
  };
  return scenery.flatMap((it) =>
    becomes(it.type)
      .slice(1)
      .map((type) => ({ ...it, type })),
  );
}

/** Compare guides with the game's own scripts and maps (PLAN.md, section 7.2). */
export function checkGuides(
  guides: readonly Guide[],
  {
    atlas,
    library,
    content,
    world,
  }: { atlas: Atlas; library: Library; content: Content; world: ReturnType<typeof readWorld> },
): Findings {
  const problems: string[] = [];
  const alike: string[] = [];
  const objs = content.configs('obj');
  const itemName = (key: string) => {
    const config = objs.get(key);
    return config && get(config, 'name');
  };
  const items = new Set(
    [...objs.keys()]
      .map(itemName)
      .filter((n) => n !== undefined)
      .map(plain),
  );
  // What is in brackets may be left out, if any of them will do.
  for (const { name } of namesakes.values()) items.add(plain(name.replace(/ \(.*$/, '')));
  const itemKeys = (name: string) =>
    [...objs.keys()].filter((k) =>
      [itemName(k), namesakes.get(k)?.name].some((n) => plain(n ?? '') === plain(name)),
    );
  /** What any shop has. A part before it may have opened the shop, which no keeper does alone. */
  const stocked = new Set(
    [...content.configs('inv').values()]
      .flatMap(({ lines }) => lines.filter(([k]) => /^stock\d+$/.test(k)))
      .map(([, v]) => plain(itemName(v.split(',')[0]!) ?? '')),
  );
  const objIds = content.pack('obj');
  const ground = [
    ...world.ground.map((g) => ({ ...g, key: objIds.get(g.id) ?? '' })),
    ...placed(library, 'obj_add'),
  ].map((g) => ({ ...g, name: itemName(g.key) ?? '' }));
  const creatures = [...world.npcs.values()];
  // Some are only there once a script has called them.
  const spawns = [
    ...world.spawns,
    ...placed(library, 'npc_add').flatMap(({ key, ...spot }) => {
      const creature = creatures.find((c) => c.key === key);
      return creature ? [{ ...spot, creature }] : [];
    }),
  ];
  const types = [...world.types.values()];
  const expert: Traveller = {
    ...{ combat: 126, quests: atlas.quests.map((q) => q.name), items: { Coins: 1000 } },
    levels: Object.fromEntries(
      ['agility', 'mining', 'woodcutting', 'strength', 'thieving'].map((s) => [s, 99]),
    ),
  };
  // Some only talk when they are beaten, or nearly.
  const triggers = [...library.names()].filter((n) => /^(op|ap|ai_queue[23],)/.test(n));
  // Such as a ladder that comes only by magic.
  const built = placed(library, 'loc_add').flatMap(({ key, ...spot }) => {
    const type = world.types.get(key);
    return type ? [{ ...spot, type }] : [];
  });
  const fixed: Piece[] = [...world.scenery, ...built];
  const scenery = [...fixed, ...changed(library, world.types, fixed)];

  const components = new Map([...content.pack('interface')].map(([id, name]) => [name, id]));
  // The buttons of teleports have no text.
  const spells = new Set(readTeleports(content).map((t) => plain(t.spell)));
  /** What can be pressed: the numbers of buttons, and their texts. */
  const buttons = new Set<string | number>();
  for (const { file, text } of content.files('if')) {
    const window = file.replace(/^.*\//, '').replace(/\.if$/, '');
    for (const c of parseConfigs(text, file)) {
      if (!get(c, 'buttontype')) continue;
      if (window === 'magic') spells.add(plain(get(c, 'action') ?? ''));
      buttons.add(components.get(`${window}:${c.name}`) ?? -1);
      for (const said of [get(c, 'text'), get(c, 'option')]) if (said) buttons.add(said);
    }
  }
  /**
   * All that the game may ever say, without the colours in it. What is filled in when it is said
   * has a mark for it.
   */
  const allSaid = plain(
    [...library.names()]
      .map((n) =>
        library
          .source(n)
          .replace(/@\w{3}@/g, '')
          .replace(/<[$~][^<>]*>/g, ` ${FILLED} `),
      )
      .join(' '),
  );
  /** Whether somebody may say this, with some name or number where one is filled in. */
  const isSaid = (text: string): boolean => {
    const said = plain(text);
    const around = [...said.matchAll(/[a-z\d]+/g)].map(({ 0: word, index }) =>
      [said.slice(0, index), FILLED, said.slice(index + word.length)].join(''),
    );
    // One word alone could be anything.
    return [said, ...(said.includes(' ') ? around : [])].some((t) => allSaid.includes(t));
  };

  /** All that may be said when these are used. */
  function talk(keys: string[]): string {
    const names = triggers.filter((n) => keys.includes(n.slice(n.indexOf(',') + 1)));
    const all = new Set(names.flatMap((n) => [...library.reach(n)]));
    return plain([...all].map((n) => library.source(n)).join(' '));
  }

  /**
   * `parts` are the parts of the map that the guide itself finds a way into. `laden` carries what
   * the guide needs, which opens some ways and closes others.
   */
  function doing(
    d: Doing,
    isFirst: boolean,
    isDriven: boolean,
    parts: Spot[],
    laden: Traveller,
    /** Those who are talked to in the same step, as one part may call up who talks in another. */
    company: string[],
  ): string[] {
    const wrong: string[] = [];
    const { at, exact, option } = d;
    const isNear = (s: Spot) => !at || far(s, at) <= (exact ? 0 : NEARBY);
    const keys: string[] = [];
    if (at && isFirst) {
      let short = Infinity;
      for (const [who, s] of [expert, laden].flatMap((w) =>
        [LUMBRIDGE, ...parts].map((p) => [w, p] as const),
      )) {
        short = Math.min(short, atlas.route(s, at, who)?.short ?? Infinity);
        // One way is enough, and to look for others takes long.
        if (short <= BESIDE) break;
      }
      if (short === Infinity) wrong.push(`there is no way to ${at.x},${at.z},${at.level}`);
      else if (short > BESIDE) wrong.push(`the way ends ${short} tiles short`);
    }
    const off = d.remove === true ? undefined : d.remove;
    const bow = d.by && 'bow' in d.by ? [d.by.bow, d.by.arrows] : [];
    const handled = [d.use, d.take, d.seek, d.wear, off, d.make, d.buy];
    for (const item of [...handled, ...(d.loot ?? []), ...bow]) {
      if (item && !items.has(plain(item))) wrong.push(`there is no item "${item}"`);
    }
    if (d.take && !ground.some((g) => plain(g.name) === plain(d.take!) && isNear(g))) {
      // Some things lie nowhere on the map, and are only dropped by the scripts.
      const keys = itemKeys(d.take).filter((k) => !ground.some((g) => g.key === k));
      if (keys.length === 0) wrong.push(`no "${d.take}" lies there`);
    }
    if (d.drive && !(d.to && at && atlas.drive(at, d.to, at))) {
      wrong.push(`"${d.drive}" cannot be driven there`);
    }
    const isSold = () =>
      at
        ? atlas
            .shops(at, expert)
            .some((s) => isNear(s) && s.sells.some((g) => plain(g.item) === plain(d.buy!)))
        : stocked.has(plain(d.buy!));
    if (d.buy && !isSold()) wrong.push(`no shop there sells "${d.buy}"`);
    for (const { from, to } of (d.feel ?? []).flat()) {
      for (const s of [from, to]) {
        if (!world.open.canStand(s.level, s.x, s.z))
          wrong.push(`nobody can stand at ${s.x},${s.z}`);
      }
    }
    // Whoever cuts a bush may stand where it was, until it has grown again.
    const isCleared = (spot: Spot) =>
      fixed.some((s) => far(s, spot) === 0 && plain(s.type.name ?? '') === plain(d.interact ?? ''));
    if (d.into && atlas.route(d.into, d.into, expert)?.short !== 0 && !isCleared(d.into)) {
      wrong.push(`nobody can stand at ${d.into.x},${d.into.z},${d.into.level}`);
    }
    if (d.press !== undefined && !buttons.has(d.press)) wrong.push(`no window has "${d.press}"`);
    for (const spell of [d.cast ?? [], Array.isArray(d.by) ? d.by : []].flat()) {
      if (!spells.has(plain(spell))) wrong.push(`there is no spell "${spell}"`);
    }
    if (d.by && 'cast' in d.by) {
      const { cast, turns = {} } = d.by;
      for (const spell of [cast, ...Object.values(turns)].flat()) {
        if (!atlas.spells[spell]) wrong.push(`there is no spell "${spell}" for fighting`);
      }
      for (const text of Object.keys(turns)) {
        if (!isSaid(text)) wrong.push(`nobody ever says "${text}"`);
      }
    }
    for (const prayer of d.pray ?? []) {
      if (!atlas.prayers[prayer]) wrong.push(`there is no prayer "${prayer}"`);
    }
    for (const spot of d.from ?? []) {
      const why = exposed(d, spot);
      if (why) wrong.push(`${spot.x},${spot.z},${spot.level} is no safe place: ${why}`);
    }
    if (d.says && !isSaid(d.says)) wrong.push(`nobody ever says "${d.says}"`);
    for (const by of d.unseen?.by ?? []) {
      if (!creatures.some((c) => plain(c.name) === plain(by))) {
        wrong.push(`there is no "${by}" to hide from`);
      }
    }
    const who = d.talk ?? d.kill;
    const about = who ?? d.interact ?? d.drive ?? d.seek ?? d.on;
    if (about) {
      const name = plain(about);
      const isMeant = (c: Creature) =>
        plain(c.name) === name && (d.level === undefined || c.level === d.level);
      const people = creatures.filter(isMeant);
      const living = spawns.filter((s) => plain(s.creature.name) === name && isNear(s));
      const things = who
        ? []
        : scenery.filter((s) => plain(s.type.name ?? '') === name && isNear(s));
      // Some come only when they are called, or grow by a spell, and are nowhere on the map.
      const isCalled =
        people.some((c) => !world.spawns.some((s) => s.creature.key === c.key)) ||
        (!who &&
          [...world.types.values()].some((t) => plain(t.name ?? '') === name) &&
          !scenery.some((s) => plain(s.type.name ?? '') === name));
      const isItem = !who && items.has(name) && things.length === 0 && living.length === 0;
      if (living.length + things.length === 0 && !isCalled && !isItem && !isDriven) {
        wrong.push(`there is no "${about}" there`);
      }
      if (
        d.level &&
        ![...living.map((s) => s.creature), ...people].some((c) => c.level === d.level)
      ) {
        wrong.push(`there is no "${about}" of level ${d.level}`);
      }
      const wanted = d.talk ? 'Talk-to' : d.kill ? 'Attack' : option;
      const options = [
        ...people.flatMap((c) => c.options),
        ...types.filter((t) => plain(t.name ?? '') === name).flatMap((t) => t.options),
        ...(isItem
          ? [
              'Drop',
              ...itemKeys(about).flatMap((k) =>
                [1, 2, 3, 4, 5].map((n) => get(objs.get(k)!, `iop${n}`)),
              ),
            ]
          : []),
      ];
      // Ogres have "Talk" where others have "Talk-to".
      const isWanted = (o: string) => plain(o) === plain(wanted!) || (!!d.talk && o === 'Talk');
      if (wanted && !options.some((o) => o && isWanted(o))) {
        wrong.push(`"${about}" has no option "${wanted}"`);
      }
      keys.push(
        ...(living.length > 0 ? living.map((s) => s.creature) : people).flatMap((c) => [
          c.key,
          `_${c.category}`,
        ]),
      );
      keys.push(...things.flatMap((t) => [t.type.key, `_${t.type.category}`]));
      if (isItem) keys.push(...itemKeys(about));
    }
    const answers = [...(d.choose ?? []), ...(d.decide ?? [])];
    if (answers.length > 0) {
      const said = talk([...keys, ...company]);
      for (const choice of answers) {
        if (!said.includes(plain(choice))) wrong.push(`nobody offers "${choice}"`);
      }
    }
    return wrong;
  }

  const uses = readUses(content);
  /**
   * What an item opens or lets one through, or undefined. Whether it still does so after the quest
   * is not looked at: to keep something for nothing costs a slot of the bank, no more.
   */
  function opens(keys: string[]): string | undefined {
    const key = `(?:${keys.join('|')})`;
    const asked = new RegExp(
      `last_useitem\\s*=\\s*${key}\\b|\\bcase ${key}\\b|@\\w+\\(${key}\\)|inv_total\\(inv, ${key}\\) > 0`,
    );
    return triggers.find((name) => {
      const body = name.startsWith('oploc') ? library.source(name) : '';
      if (!asked.test(body)) return false;
      const jumps = [...library.reach(name)].filter((n) => body.includes(`@${n.split(',')[1]}`));
      return OPENS.test([body, ...jumps.map((n) => library.source(n))].join('\n'));
    });
  }
  /** Why something is not safe to throw away once a quest is done, or null. */
  function isStillGood(guide: Guide, item: string): string | null {
    const all = [...objs.values()].filter((c) => get(c, 'name') === item && !get(c, 'certlink'));
    if (all.length === 0) return 'there is no such item';
    if (all.some((c) => get(c, 'wearpos'))) return 'it can be worn';
    if (all.some((c) => Number(get(c, 'cost') ?? 1) >= PRECIOUS)) return 'it is worth much';
    const door = opens(all.map((c) => c.name));
    if (door) return `it opens something: ${door}`;
    const own = `quests/quest_${guide.id}/`;
    const used = usesOf(uses, all).filter((file) => !file.startsWith(own));
    if (used.length > 0) return `it is used in ${used.join(' and ')}`;
    const other = guides.find(
      (g) => g !== guide && JSON.stringify(g).includes(JSON.stringify(item)),
    );
    return other ? `the guide ${other.id} has it too` : null;
  }

  for (const guide of guides) {
    const tell = (what: string) => problems.push(`${guide.id}: ${what}`);
    const quest = atlas.quests.find((q) => q.key === guide.id);
    if (!quest) {
      tell('there is no such quest');
      continue;
    }
    if (quest.name !== guide.name) tell(`its name is "${quest.name}"`);
    for (const key of guide.requires.quests) {
      if (!atlas.quests.some((q) => q.key === key)) tell(`there is no quest "${key}" to require`);
    }
    const made = new Set(guide.steps.flatMap((s) => Object.keys(s.done?.has ?? {})));
    const brought = new Set([...guide.items.map((i) => i.item), ...Object.keys(guide.once)]);
    const ids = new Set(guide.steps.map((s) => s.id));
    if (ids.size < guide.steps.length) tell('two steps have the same id');
    const places = ({ reach = [], cut_off = [] }: Condition) => [...reach, ...cut_off];
    // Some ways need what the guide brings, such as shoes to climb in.
    const needed = guide.steps.flatMap(({ needs }) => Object.entries(needs ?? {}));
    const laden = { ...expert, items: { ...Object.fromEntries(needed), Coins: 1000 } };
    const parts = guide.steps.flatMap(({ when, done }) => [...places(when), ...places(done ?? {})]);
    for (const step of guide.steps) {
      const { when, needs, done } = step;
      const named = [when.has, needs, step.wants, done?.has].flatMap((i) => Object.keys(i ?? {}));
      for (const item of [
        ...named,
        ...(when.lacks ?? []),
        ...(done?.any ?? []),
        ...(done?.wears ?? []),
      ]) {
        if (!items.has(plain(item))) tell(`${step.id}: there is no item "${item}"`);
      }
      for (const item of Object.keys(needs ?? {})) {
        const isMade = made.has(item) || [...made].some(hasDoses(item));
        if (!isMade && !brought.has(item) && !given(guide, item)) {
          tell(`${step.id}: nothing says where ${item} comes from`);
        }
      }
      for (const text of [when, done].flatMap((c) => [
        ...(c?.heard ?? []),
        ...(c?.unheard ?? []),
        ...(c?.written ?? []),
        ...(c?.unwritten ?? []),
      ])) {
        if (!isSaid(text)) tell(`${step.id}: nobody ever says "${text}"`);
      }
      for (const spot of [...places(when), ...places(done ?? {})]) {
        if (atlas.reaches(spot, spot, expert)) continue;
        tell(`${step.id}: nobody can stand at ${spot.x},${spot.z},${spot.level}`);
      }
      for (const id of [when, done].flatMap((c) => [...(c?.after ?? []), ...(c?.before ?? [])])) {
        if (!ids.has(id)) tell(`${step.id}: there is no step "${id}"`);
      }
      const company = step.do.flatMap((d) => (d.talk ? keysOf(d.talk) : []));
      step.do.forEach((d, i) => {
        const isFirst = i === 0 && !step.when.near;
        // Whoever has been driven somewhere is there now.
        const isDriven = step.do.slice(0, i).some((p) => p.drive !== undefined && p.drive === d.on);
        doing(d, isFirst, isDriven, parts, laden, company).forEach((w) => tell(`${step.id}: ${w}`));
      });
    }
    const isWild = guide.steps.some((s) => s.do.some(({ at }) => at && inWilderness(at)));
    if (isWild && !/wilderness/i.test(guide.risks)) {
      tell('it leads into the Wilderness, which its risks do not say');
    }
    for (const item of Object.keys(guide.once)) {
      if (!guide.steps.some((s) => s.needs?.[item])) tell(`no step needs ${item}`);
    }
    for (const item of guide.spent) {
      const why = isStillGood(guide, item);
      if (why) tell(`"${item}" is no use any more, it says, but ${why}`);
    }
    for (const { item } of guide.items) {
      if (!items.has(plain(item))) tell(`there is no item "${item}" to bring`);
      if (!guide.steps.some((s) => s.needs?.[item] ?? s.wants?.[item])) {
        tell(`no step needs ${item}`);
      }
    }
    stages(guide, quest, tell);
  }
  // They have the steps of guides. What ways lead to them is looked at elsewhere.
  for (const { key, steps } of Object.values(atlas.clues)) {
    for (const { id, needs, done, do: parts } of steps) {
      const tell = (what: string) => problems.push(`${key}: ${id}: ${what}`);
      for (const item of Object.keys({ ...needs, ...done?.has })) {
        if (!items.has(plain(item))) tell(`there is no item "${item}"`);
      }
      for (const d of parts) doing(d, false, false, [], expert, []).forEach(tell);
    }
  }
  return { problems, alike };

  /** Why a tile is no good for fighting from, or null. */
  function exposed({ kill, by, at, level, pray }: Doing, from: Spot): string | null {
    if (atlas.route(from, from, expert)?.short !== 0) return 'nobody can stand there';
    const isMeant = (c: Creature) =>
      plain(c.name) === plain(kill!) && (level === undefined || c.level === level);
    const living = spawns.filter((s) => isMeant(s.creature) && s.level === from.level);
    // Scripts may put somebody somewhere else than the map does, and then the guide says where.
    // Whoever comes like that goes for the character at once.
    const called = at
      ? creatures.filter(isMeant).map((creature) => ({ ...at, creature, about: 1 }))
      : [];
    // One tile past its range it still strikes back. At the corner it does not, as `judge` knows.
    const homes = [...living, ...called].filter((s) => far(s, from) <= maxRange(s.creature) + 1);
    const isShooter = ({ creature: { key, category } }: { creature: Creature }) =>
      [key, `_${category}`].some((k) => library.has(`ai_applayer2,${k}`));
    // A prayer against that makes the place as good as for the others.
    const isWarded = pray?.some((name) => !name.endsWith('Melee')) ?? false;
    if (!isWarded && homes.some(isShooter)) return `${kill} attacks from afar`;
    const ground = { walls: world.open, screens: world.screens };
    const reach = by && 'bow' in by ? BOW_RANGE : SPELL_RANGE;
    const found = homes.flatMap(
      ({ creature, about, ...home }: (typeof homes)[number] & { about?: number }) =>
        judge(ground, from.level, from, creature, home, reach, about) ?? [],
    );
    if (found.some((spot) => spot.isOpen)) return `${kill} gets there`;
    return found.some((spot) => spot.hits > 0) ? null : `${kill} cannot be hit from there`;
  }

  /** The keys of all that has a name, whether it lives, stands there or is carried. */
  function keysOf(name: string): string[] {
    const isIt = (it: { name?: string | null | undefined }) => plain(it.name ?? '') === plain(name);
    return [...creatures.filter(isIt), ...types.filter(isIt)]
      .map(({ key }) => key)
      .concat(itemKeys(name));
  }

  /** Things that are handed over in a talk, or come of what is used. The simulated run proves it. */
  function given(guide: Guide, item: string): boolean {
    const keys = itemKeys(item);
    return guide.steps
      .flatMap((s) => s.do)
      .map((d) => [d.talk, d.use, d.on, d.interact].flatMap((name) => (name ? keysOf(name) : [])))
      .some((about) => {
        const said = talk(about);
        return keys.some((k) => said.includes(plain(`inv_add(inv, ${k}`)));
      });
  }

  function stages(guide: Guide, quest: QuestFacts, tell: (what: string) => void): void {
    for (const { at, texts } of quest.stages) {
      if (at >= quest.complete) continue;
      const covers = guide.steps.some(
        ({ when }) => when.stage === undefined || [when.stage].flat().includes(at),
      );
      if (!covers && !(String(at) in guide.skips)) tell(`no step is for stage ${at}`);
      // The first stage is known by its colour.
      if (at === 0) continue;
      for (const text of texts) {
        const found = stagesFor(quest, text).filter((n) => n !== 0 && n !== quest.complete);
        if (!found.includes(at))
          tell(`the journal of stage ${at} is taken for ${found.join(' or ')}`);
        else if (found.length > 1) alike.push(`${guide.id} ${found.join(' = ')}`);
      }
    }
  }
}
