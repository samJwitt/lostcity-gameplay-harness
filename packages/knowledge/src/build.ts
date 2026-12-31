import { existsSync, renameSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { isUnderground, withoutNumber, type Spot, type Traveller } from '@harness/protocol';
import { Collision, TILES, STEPS } from './collision.ts';
import { readClues } from './clues.ts';
import { openContent, type Content, type Files } from './content.ts';
import { creatures, wander, type Creature } from './creatures.ts';
import type { Where } from './drops.ts';
import { facts, leavings, shared, shownAs } from './facts.ts';
import { readFinds } from './finds.ts';
import { readArms } from './arms.ts';
import { readWearables } from './wearables.ts';
import { findSites, findSources, readResources, type Source } from './gathering.ts';
import { readExcerpts } from './excerpts.ts';
import { readQuests } from './journals.ts';
import { Library } from './runescript.ts';
import { findDoors, findLinks, type Link } from './links.ts';
import { parseMap } from './map-square.ts';
import {
  altarPortals,
  baxtorianFalls,
  crandorWall,
  crewLinks,
  essenceMine,
  mazeWalls,
  plankBridges,
  agilityShortcuts,
  gnomeGate,
  darkLighthouse,
  holyBarrier,
  hollows,
  jungle,
  ogreCity,
  shantayPass,
  shipyardGate,
  tollGate,
  webs,
} from './passages.ts';
import { readFoods, readRecipes, readStations } from './recipes.ts';
import { readRewards } from './rewards.ts';
import { Router, type Hunter, type RouterData } from './router.ts';
import { isScreen, sceneryTypes, type Scenery } from './scenery.ts';
import { Scripts } from './script.ts';
import { readShelves } from './shelves.ts';
import { readShops, shopOf } from './shops.ts';
import { readAimed, readAutocast } from './spells.ts';
import { readPrayers } from './prayers.ts';
import { courseLinks, readBones, readCourses, readMagic, readThefts } from './training.ts';

/** Goes up whenever a database that was built before has to be built again. */
export const SCHEMA = 39;

const ISLANDS = /^(Entrana|Crandor)$/;

const TABLES = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE square (id INTEGER PRIMARY KEY, closed BLOB NOT NULL, open BLOB NOT NULL, screens BLOB NOT NULL) STRICT;
  CREATE TABLE door (x INTEGER, z INTEGER, level INTEGER, id INTEGER, name TEXT, option TEXT) STRICT;
  CREATE TABLE link (json TEXT NOT NULL) STRICT;
  CREATE TABLE hunter (json TEXT NOT NULL) STRICT;
  CREATE TABLE shop (json TEXT NOT NULL) STRICT;
  CREATE TABLE resource (json TEXT NOT NULL) STRICT;
  CREATE TABLE source (item TEXT, x INTEGER, z INTEGER, level INTEGER) STRICT;
  CREATE INDEX source_item ON source (item);
  CREATE TABLE site (json TEXT NOT NULL) STRICT;
  CREATE TABLE recipe (json TEXT NOT NULL) STRICT;
  CREATE TABLE quest (json TEXT NOT NULL) STRICT;
  CREATE TABLE clue (json TEXT NOT NULL) STRICT;
  CREATE TABLE excerpt (quest TEXT, name TEXT, text TEXT) STRICT;
  CREATE TABLE station_kind (json TEXT NOT NULL) STRICT;
  CREATE TABLE station (json TEXT NOT NULL) STRICT;
  CREATE TABLE lair (json TEXT NOT NULL) STRICT;
  CREATE TABLE foe (name TEXT, level INTEGER, hitpoints INTEGER, hit INTEGER, guard TEXT, attacks TEXT) STRICT;
  CREATE TABLE wearable (name TEXT PRIMARY KEY, json TEXT NOT NULL) STRICT;
  CREATE TABLE spell (json TEXT NOT NULL) STRICT;
  CREATE TABLE prayer (json TEXT NOT NULL) STRICT;
  CREATE TABLE magic (json TEXT NOT NULL) STRICT;
  CREATE TABLE theft (json TEXT NOT NULL) STRICT;
  CREATE TABLE mark (json TEXT NOT NULL) STRICT;
  CREATE TABLE course (json TEXT NOT NULL) STRICT;
  CREATE TABLE bone (name TEXT PRIMARY KEY, xp REAL NOT NULL) STRICT;
  CREATE TABLE food (name TEXT PRIMARY KEY, heals INTEGER NOT NULL) STRICT;
  CREATE TABLE place (name TEXT, x INTEGER, z INTEGER, level INTEGER, bank INTEGER, town INTEGER, outside INTEGER) STRICT;
  CREATE TABLE item (name TEXT PRIMARY KEY, value INTEGER NOT NULL, stacks INTEGER NOT NULL, arms INTEGER NOT NULL, shelf TEXT, place INTEGER) STRICT;
  CREATE TABLE subject (id INTEGER PRIMARY KEY, kind TEXT, name TEXT, text TEXT, see TEXT) STRICT;
  CREATE TABLE find (json TEXT NOT NULL) STRICT;
  CREATE TABLE spawn (subject INTEGER, x INTEGER, z INTEGER, level INTEGER) STRICT;
  CREATE INDEX spawn_subject ON spawn (subject);
  CREATE VIRTUAL TABLE search USING fts5 (name, words, text, tokenize = 'porter unicode61');
`;

/** Somewhere every character can go. */
const LUMBRIDGE: Spot = { x: 3222, z: 3222, level: 0 };
const RICH = { combat: 126, items: { Coins: 1000, 'Shantay pass': 1 } };
/** Everything that a way can ask for, so that places are known before they can be got to. */
const able = (links: Link[]): Traveller => ({
  ...RICH,
  levels: Object.fromEntries(links.flatMap((l) => Object.keys(l.levels)).map((s) => [s, 99])),
  quests: links.flatMap((l) => l.quests ?? []),
});
/** A bank belongs to a town rather than to a building that is this much nearer. */
const TOWN = 45;
/** Banks this near each other are one. */
const ONE_BANK = 14;
/** Items are used on these, so they need not have an option. */
const WORKSHOP =
  /^(anvil|furnace|(cooking )?range|altar|spinning wheel|sink|well|fountain|hopper)$/i;
/** Scenery that is everywhere, and that nobody looks for. */
const DULL = /^(door|gate|large door|ladder|staircase|wall|bookcase|drawers|stairs|null)$/i;

export interface Built {
  squares: number;
  doors: number;
  links: number;
  subjects: number;
  places: number;
}

/** What a folder with the pinned content comes to, before it is written down. */
export function readWorld(content: Content) {
  const types = sceneryTypes(content);
  const scripts = new Scripts(content);
  const npcs = creatures(content, scripts);
  const closed = new Collision();
  const open = new Collision();
  /** What stops looking and shooting. */
  const screens = new Collision();
  const scenery: Scenery[] = [];
  const spawns: (Spot & { creature: Creature })[] = [];
  const ground: (Spot & { id: number })[] = [];
  for (const { x: mx, z: mz, text } of content.maps()) {
    const square = parseMap(text);
    const [x0, z0] = [mx * 64, mz * 64];
    for (let level = 0; level < 4; level++) {
      closed.open(level, x0, z0);
      open.open(level, x0, z0);
      screens.open(level, x0, z0);
    }
    for (const tile of square.blocked) {
      const [level, x, z] = [tile >> 12, x0 + ((tile >> 6) & 63), z0 + (tile & 63)];
      closed.block(level, x, z);
      open.block(level, x, z);
    }
    for (const { id, level, x, z, shape, angle } of square.scenery) {
      const type = types.get(id);
      if (type) scenery.push({ type, level, x: x0 + x, z: z0 + z, shape, angle });
    }
    for (const { id, level, x, z } of square.npcs) {
      const creature = npcs.get(id);
      if (!creature) continue;
      spawns.push({ creature, level, x: x0 + x, z: z0 + z });
      for (let i = 0; i < creature.bars ** 2; i++) {
        const [dx, dz] = [i % creature.bars, Math.floor(i / creature.bars)];
        closed.block(level, x0 + x + dx, z0 + z + dz);
        open.block(level, x0 + x + dx, z0 + z + dz);
      }
    }
    for (const { id, level, x, z } of square.items) {
      ground.push({ id, level, x: x0 + x, z: z0 + z });
    }
  }
  const doors = findDoors(scenery, scripts);
  const byKey = new Map([...types.values()].map((t) => [t.key, t]));
  for (const it of scenery) {
    closed.place(it);
    if (isScreen(it.type)) screens.place(it);
    if (!doors.has(it)) open.place(it);
  }
  const objs = content.configs('obj');
  const itemName = (key: string) => objs.get(key)?.lines.find(([k]) => k === 'name')?.[1] ?? key;
  const links: Link[] = [
    ...findLinks(scenery, scripts, closed, doors, byKey),
    ...crewLinks(content, spawns, scenery, closed),
    ...shantayPass(scenery, closed),
    ...gnomeGate(scenery),
    ...holyBarrier(content, scenery, closed),
    ...hollows(content, scenery, closed),
    ...darkLighthouse(scenery),
    ...agilityShortcuts(scenery, closed),
    ...courseLinks(scenery),
    ...tollGate(),
    ...altarPortals(content, scenery, closed),
    ...essenceMine(content, spawns, scenery, closed),
    ...mazeWalls(scenery, closed),
    ...plankBridges(scenery, closed),
    ...baxtorianFalls(scenery, closed),
    ...crandorWall(content, scenery),
    ...webs(content, scenery, closed),
    ...jungle(content, scenery, closed),
    ...shipyardGate(content, scenery),
    ...ogreCity(content, scenery, closed),
  ].map((l) => ({
    ...l,
    ...(l.with && { with: itemName(l.with) }),
    ...(l.breaks && { breaks: l.breaks.map(itemName) }),
    ...(l.oneOf && { oneOf: [...new Set(l.oneOf.map(itemName))] }),
    items: Object.fromEntries(Object.entries(l.items).map(([k, n]) => [itemName(k), n])),
  }));
  const hunters: Hunter[] = spawns
    .filter(({ creature }) => creature.hunts && creature.level > 0)
    .map(({ creature, x, z, level }) => ({
      x,
      z,
      level,
      name: creature.name,
      fights: creature.level,
      hit: creature.hit,
      ...(creature.shielded !== null && { shielded: creature.shielded }),
      ...creature.hunts!,
      wander: wander(creature),
    }));
  const stationKinds = readStations(content, byKey, npcs);
  const kinds = new Set(stationKinds.map((k) => k.kind));
  return {
    data: {
      squares: ways(closed, open, snares(scenery)),
      doors: [...doors.values()],
      links,
      hunters,
      arms: readArms(content),
    },
    scenery,
    spawns,
    shops: readShops(content, spawns),
    ground,
    npcs,
    resources: readResources(content, byKey, npcs),
    // The place for some is not in the game yet, such as the altar for death runes.
    recipes: readRecipes(content).filter((r) => r.stations?.some((k) => kinds.has(k)) ?? true),
    stationKinds,
    thefts: readThefts(content, byKey, npcs),
    closed,
    screens,
    /** Without the doors that anyone can open, which are these. */
    open,
    doors,
    types: byKey,
  };
}

/**
 * Floors that give way under whoever does not know where they hold, which is nothing that the map
 * shows. No way leads onto them. This one is in the Underground Pass.
 */
const PITFALLS = [{ level: 0, x: [2467, 2476], z: [9673, 9682] }] as const;

/**
 * Traps on the ground, by their keys: the tiles, seen from where they lie, on which they go off
 * under whoever walks there. They are passed by their options.
 */
const SNARES: Record<string, (angle: number) => [dx: number, dz: number][]> = {
  regicide_pitfall_side: () => [[0, 0]],
  regicide_pitfall_corner: () => [[0, 0]],
  regicide_pitfall_mid: () => [[0, 0]],
  // West, north, east, south: the scripts name the tiles one by one.
  regicide_trap_woodspring: (angle) => {
    const from = angle === 0 || angle === 3 ? 1 : 0;
    return [from, from + 1].map((n) => (angle % 2 === 0 ? [n, 0] : [0, n]));
  },
  regicide_trap_tripwire: () => [
    [0, 0],
    [0, 1],
    [1, 0],
  ],
};

const tileKey = (level: number, x: number, z: number) => `${x},${z},${level}`;

/** The tiles of all such traps. */
export const snares = (all: Scenery[]): Set<string> =>
  new Set(
    all.flatMap(({ type, level, x, z, angle }) =>
      (SNARES[type.key]?.(angle) ?? []).map(([dx, dz]) => tileKey(level, x + dx, z + dz)),
    ),
  );

/** Which of the ways off this tile lead onto such a floor, or into a trap. */
function pitfalls(level: number, x: number, z: number, traps: ReadonlySet<string>): number {
  let bits = 0;
  const isIn = (at: number, [low, high]: readonly [number, number]) => at >= low && at <= high;
  for (const [i, { dx, dz }] of STEPS.entries()) {
    const [tx, tz] = [x + dx, z + dz];
    const gives = PITFALLS.some((pit) => pit.level === level && isIn(tx, pit.x) && isIn(tz, pit.z));
    if (gives || traps.has(tileKey(level, tx, tz))) bits |= 1 << i;
  }
  return bits;
}

/** The ways off every tile, for the squares that have any. */
function ways(
  closed: Collision,
  open: Collision,
  traps: ReadonlySet<string>,
): RouterData['squares'] {
  const squares: RouterData['squares'] = new Map();
  for (const id of closed.squares.keys()) {
    const [level, x0, z0] = [id & 3, (id >> 10) * 64, ((id >> 2) & 255) * 64];
    const both = { closed: new Uint8Array(TILES), open: new Uint8Array(TILES) };
    let any = false;
    for (let tile = 0; tile < TILES; tile++) {
      const [x, z] = [x0 + (tile >> 6), z0 + (tile & 63)];
      // Upper floors are open everywhere, even where there is nothing: nobody gets there.
      const pits = pitfalls(level, x, z, traps);
      both.closed[tile] = closed.exits(level, x, z) & ~pits;
      both.open[tile] = open.exits(level, x, z) & ~pits;
      any ||= both.open[tile] !== 0;
    }
    if (any) squares.set(id, both);
  }
  return squares;
}

const whereIs = (at: Spot): Where => (isUnderground(at) ? 'below' : 'above');

/** Build the database from the files of the pinned content. */
export function buildKnowledge(files: Files, to: string, commit: string): Built {
  const content = openContent(files);
  const { data, scenery, spawns, shops, ground, npcs, resources, closed, screens, ...made } =
    readWorld(content);
  const router = new Router(data);

  const names = new Map<string, string>();
  for (const { type } of scenery) {
    const { name, options, key } = type;
    if (!name || DULL.test(name)) continue;
    if (options.some(Boolean) || WORKSHOP.test(name)) names.set(key, name);
  }
  const plainNames = new Map(names);
  const library = new Library(content);
  const homesOf = Map.groupBy(spawns, (s) => s.creature.key);
  const lives = new Map(
    [...homesOf].map(([key, all]) => [key, new Set(all.map((s) => whereIs(s)))] as const),
  );
  const notes = facts(content, npcs, names, library, lives);
  const where = new Map<string, Spot[]>();
  const add = (subject: string, { x, z, level }: Spot) => {
    const all = where.get(subject);
    if (all) all.push({ x, z, level });
    else where.set(subject, [{ x, z, level }]);
  };
  const options = new Map<string, Set<string>>();
  for (const it of scenery) {
    const name = names.get(it.type.key);
    if (!name) continue;
    if (plainNames.get(it.type.key) === name) {
      if (!options.has(name)) options.set(name, new Set());
      for (const o of it.type.options) if (o) options.get(name)!.add(o);
    }
    notes.on('scenery', name);
    add(`scenery:${name}`, it);
  }
  for (const [name, all] of options) {
    if (all.size > 0) notes.on('scenery', name).push(`Options: ${[...all].join(', ')}`);
  }
  for (const it of spawns) {
    add(`npc:${shownAs(it.creature)}`, it);
    const shop = shopOf(it.creature);
    if (shop) add(`shop:${shop.title}`, it);
  }
  const objs = content.configs('obj');
  const itemName = (key: string) => objs.get(key)?.lines.find(([k]) => k === 'name')?.[1];
  const itemIds = content.pack('obj');
  for (const it of ground) {
    const name = objs.get(itemIds.get(it.id) ?? '')?.lines.find(([k]) => k === 'name')?.[1];
    if (name) add(`item:${name}`, it);
  }

  const part = `${to}.part`;
  rmSync(part, { force: true });
  const db = new DatabaseSync(part);
  db.exec(TABLES);
  db.exec('BEGIN');
  const put = (table: string, ...values: (string | number | Uint8Array | null)[]) =>
    statement(db, `INSERT INTO ${table} VALUES (${values.map(() => '?').join(', ')})`).run(
      ...values,
    );
  for (const [id, { closed: shut, open }] of data.squares) {
    put('square', id, shut, open, screens.packed(id));
  }
  for (const d of data.doors) put('door', d.x, d.z, d.level, d.id, d.name, d.option);
  for (const link of data.links) put('link', JSON.stringify(link));
  for (const hunter of data.hunters) put('hunter', JSON.stringify(hunter));
  for (const shop of shops) put('shop', JSON.stringify(shop));

  const places = findPlaces(content, scenery, spawns, closed, router, able(data.links));
  for (const p of places)
    put('place', p.name, p.x, p.z, p.level, p.bank ? 1 : 0, p.town ? 1 : 0, p.outside ? 1 : 0);

  // The router still knows the ways that it measured for the places.
  const sources = findSources(resources, scenery, spawns, router);
  for (const { item, x, z, level } of sources) put('source', item, x, z, level);
  const some = new Set(sources.map((s) => s.item));
  for (const r of resources) if (some.has(r.item)) put('resource', JSON.stringify(r));
  const stations: Source[] = made.stationKinds.flatMap(({ kind, npc, ids }) =>
    npc
      ? spawns
          .filter((s) => ids.includes(s.creature.id) && router.nearReached(s, 1))
          .map(({ x, z, level }) => ({ item: kind, x, z, level }))
      : scenery
          .filter((s) => ids.includes(s.type.id))
          .flatMap((s) => {
            // Where to stand, because a range may be used from one side only.
            const at = [...closed.around(s)]
              .map((t) => ({ item: kind, ...t, level: s.level }))
              .find((t) => router.isReached(t));
            return at ?? [];
          }),
  );
  const marks: Source[] = made.thefts.flatMap(({ name, kind, kinds }) =>
    (kind === 'pocket'
      ? spawns.filter((s) => kinds.includes(s.creature.id))
      : scenery.filter((s) => kinds.includes(s.type.id))
    )
      .filter((s) => router.nearReached(s, 2) !== null)
      .map(({ x, z, level }) => ({ item: name, x, z, level })),
  );
  // Those with the same name and level are the same to fight.
  const foes = spawns.filter(
    ({ creature: c }) => c.level > 0 && c.options.includes('Attack') && c.hitpoints > 0,
  );
  const foeKey = (c: Creature) => `${c.name} ${c.level}`;
  const byFoe = Map.groupBy(foes, ({ creature }) => foeKey(creature));
  const homes = foes
    .filter((s) => router.nearReached(s, 2) !== null)
    .map(({ creature, x, z, level }) => ({ item: foeKey(creature), x, z, level }));

  for (const find of readFinds(content, { scenery, spawns, ground, types: made.types }, router)) {
    put('find', JSON.stringify(find));
  }

  // From here on, the ways from each bank are measured.
  const banks = places.filter((p) => p.bank);
  for (const site of findSites(resources, sources, banks, data.hunters, router))
    put('site', JSON.stringify(site));
  const prey = [...byFoe.keys()].map((item) => ({ item }));
  const left = {
    above: leavings(content, npcs.values(), library, 'above'),
    below: leavings(content, npcs.values(), library, 'below'),
  };
  for (const { item, ...site } of findSites(prey, homes, banks, data.hunters, router, 2)) {
    const all = byFoe.get(item)!.map((s) => s.creature);
    const [{ name, level: fights }] = all as [Creature];
    const [hitpoints, hit] = (['hitpoints', 'hit'] as const).map((k) =>
      Math.max(...all.map((c) => c[k])),
    );
    const leaves = shared(all.map((c) => left[whereIs(site)].get(c.key) ?? []));
    put('lair', JSON.stringify({ name, fights, hitpoints, hit, leaves, ...site }));
  }

  // Those of quests too, who are called up or cannot be got to without more ado.
  for (const c of npcs.values()) {
    if (c.level > 0 && c.options.includes('Attack')) {
      put(
        'foe',
        c.name,
        c.level,
        c.hitpoints,
        c.hit,
        ...[c.guard, c.attacks].map((x) => JSON.stringify(x)),
      );
    }
  }

  const kinds = made.stationKinds.map(({ kind }) => ({ item: kind }));
  for (const theft of made.thefts) put('theft', JSON.stringify(theft));
  const targets = made.thefts.map(({ name }) => ({ item: name }));
  for (const site of findSites(targets, marks, banks, data.hunters, router))
    put('mark', JSON.stringify(site));
  for (const course of readCourses(scenery)) put('course', JSON.stringify(course));
  const bones = readBones(content);
  for (const [bone, xp] of Object.entries(bones)) put('bone', bone, xp);
  for (const spell of readMagic(content)) put('magic', JSON.stringify(spell));
  for (const { item: kind, ...site } of findSites(kinds, stations, banks, data.hunters, router, 1))
    put('station', JSON.stringify({ kind, ...site }));
  for (const kind of made.stationKinds) put('station_kind', JSON.stringify(kind));
  for (const recipe of made.recipes) put('recipe', JSON.stringify(recipe));
  const foods = readFoods(content);
  for (const [food, heals] of Object.entries(foods)) put('food', food, heals);
  for (const spell of readAimed(content)) if (spell.most) put('spell', JSON.stringify(spell));
  for (const prayer of readPrayers(content)) put('prayer', JSON.stringify(prayer));

  const quests = readQuests(content, library);
  for (const quest of quests) put('quest', JSON.stringify(quest));
  const setting = { scenery, spawns, npcs, types: made.types };
  for (const clue of readClues(content, library, setting)) put('clue', JSON.stringify(clue));
  const called = new Map([
    ...[...made.types.values()].map((t) => [t.key, t.name] as const),
    ...[...npcs.values()].map((c) => [c.key, c.name] as const),
    ...[...objs].map(([key]) => [key, itemName(key)] as const),
  ]);
  for (const { quest, name, text } of readExcerpts(
    library,
    quests,
    (key) => called.get(key) ?? undefined,
  )) {
    put('excerpt', quest, name, text);
  }

  const values = new Map<string, number>();
  const stacks = new Set<string>();
  for (const { lines } of objs.values()) {
    const read = (key: string) => lines.find(([k]) => k === key)?.[1];
    const name = read('name');
    // Of things with the same name, the cheapest: it is better not to die for a mistake.
    for (const own of name ? new Set([name, withoutNumber(name)]) : []) {
      values.set(own, Math.min(values.get(own) ?? Infinity, Number(read('cost') ?? 1)));
    }
    if (name && read('stackable') === 'yes') stacks.add(name);
  }
  const wearables = readWearables(content);
  const { recipes } = made;
  const known = { wearables, foods, bones, recipes, gathered: resources };
  const shelves = readShelves(content, known);
  for (const [name, value] of values) {
    const { shelf = null, place = null } = shelves.get(name) ?? {};
    const [isStack, isArms] = [stacks, data.arms].map((all) => (all.has(name) ? 1 : 0));
    put('item', name, value, isStack!, isArms!, shelf, place);
  }

  for (const [name, one] of Object.entries(wearables)) {
    put('wearable', name, JSON.stringify(one));
  }

  const subjects = notes.subjects();
  const search = db.prepare('INSERT INTO search (rowid, name, words, text) VALUES (?, ?, ?, ?)');
  for (const [i, s] of subjects.entries()) {
    put('subject', i, s.kind, s.name, s.text, JSON.stringify(s.see));
    search.run(i, s.name, s.words, s.text);
    for (const at of where.get(`${s.kind}:${s.name}`) ?? []) {
      put('spawn', i, at.x, at.z, at.level);
    }
  }
  put('meta', 'schema', String(SCHEMA));
  put('meta', 'content', commit);
  put('meta', 'rewards', JSON.stringify(readRewards(content, library)));
  const autocast = readAutocast(content);
  if (autocast) {
    const { choose, cancel, toggle } = autocast;
    put('meta', 'autocast', JSON.stringify({ choose, cancel, toggle }));
  }
  db.exec('COMMIT');
  db.close();
  if (existsSync(to)) rmSync(to);
  renameSync(part, to);
  return {
    squares: data.squares.size,
    doors: data.doors.length,
    links: data.links.length,
    subjects: subjects.length,
    places: places.length,
  };
}

const prepared = new WeakMap<DatabaseSync, Map<string, ReturnType<DatabaseSync['prepare']>>>();
function statement(db: DatabaseSync, sql: string) {
  let all = prepared.get(db);
  if (!all) prepared.set(db, (all = new Map()));
  let one = all.get(sql);
  if (!one) all.set(sql, (one = db.prepare(sql)));
  return one;
}

/** A place on the map is this near to its name. */
const NEAR_LABEL = 12;
/** Tiles that make a place of their own. */
const ROOM = 12;

type NamedPlace = Spot & {
  name: string;
  bank: boolean;
  town: boolean;
  /** This is only near the place: no way into it is known. */
  outside: boolean;
};

/** Whether a place has room to stand that is nearer to its name than what can be got to. */
function isShutIn(label: Spot, reached: Spot, walls: Collision, router: Router): boolean {
  const { level } = label;
  const seen = new Set<string>();
  for (let x = label.x - NEAR_LABEL; x <= label.x + NEAR_LABEL; x++) {
    for (let z = label.z - NEAR_LABEL; z <= label.z + NEAR_LABEL; z++) {
      if (far({ x, z }, label) >= far(reached, label) || !walls.canStand(level, x, z)) continue;
      if (seen.has(`${x},${z}`) || router.isReached({ x, z, level })) continue;
      // Gaps between trees and the like are no places.
      const room = [{ x, z }];
      seen.add(`${x},${z}`);
      for (const t of room) {
        const ways = walls.exits(level, t.x, t.z);
        for (const [i, { dx, dz }] of STEPS.entries()) {
          const next = { x: t.x + dx, z: t.z + dz };
          if (!((ways >> i) & 1) || seen.has(`${next.x},${next.z}`)) continue;
          seen.add(`${next.x},${next.z}`);
          room.push(next);
        }
        if (room.length >= ROOM) return true;
      }
    }
  }
  return false;
}

/** The names on the world map, and the banks. */
function findPlaces(
  content: Content,
  scenery: Scenery[],
  spawns: (Spot & { creature: Creature })[],
  walls: Collision,
  router: Router,
  who: Traveller,
): NamedPlace[] {
  const labels = content
    .mapFile('labels.txt')
    .map((line) => /^=(.+),(\d+),(\d+),([012])$/.exec(line))
    .filter((m) => m !== null)
    .map(([, name, x, z, size]) => ({
      name: name!.replace(/\//g, ' '),
      x: +x!,
      z: +z!,
      level: 0,
      size: +size!,
    }));
  const places: NamedPlace[] = [];
  router.measure(LUMBRIDGE, who);
  for (const label of labels) {
    // The largest are whole kingdoms, but for two islands.
    if (label.size > 1 && !ISLANDS.test(label.name)) continue;
    const at = router.nearReached(label, NEAR_LABEL);
    if (!at) continue;
    // A town is more than the building that its name is written on.
    const outside = label.size === 0 && isShutIn(label, at, walls, router);
    places.push({ ...at, name: label.name, bank: false, town: label.size === 1, outside });
  }
  const banks: Spot[] = [];
  const isKnown = (it: Spot) => banks.some((b) => b.level === it.level && far(b, it) < ONE_BANK);
  for (const it of scenery) {
    if (!/^(bank (booth|chest)|shantay chest)$/i.test(it.type.name ?? '')) continue;
    if (!it.type.options.some((o) => o && /^(use|bank|open)/i.test(o))) continue;
    if (isKnown(it)) continue;
    const at = [...walls.around(it)]
      .map((t) => ({ ...t, level: it.level }))
      .find((t) => router.isReached(t));
    // It is not in a town, so it goes by the name of its owner.
    const [owner] = /^shantay/i.exec(it.type.name!) ?? [];
    if (at && owner) places.push({ ...at, name: `${owner} bank`, ...OF_A_BANK });
    else if (at) banks.push(at);
  }
  // In some places there are only tellers, who stand about like anybody.
  for (const it of spawns.filter(({ creature }) => creature.options.includes('Bank'))) {
    const at = !isKnown(it) && router.nearReached(it, 1);
    if (at) banks.push(at);
  }
  const near = banks.map((b) => {
    const [label] = labels
      .filter((l) => l.size < 2 && !/mountain/i.test(l.name))
      .map((l) => ({ ...l, away: far(l, b) - (l.size === 1 ? TOWN : 0) }))
      .sort((p, q) => p.away - q.away);
    return { ...b, label: label! };
  });
  for (const { label, x, z, level } of near) {
    const shares = near.filter((o) => o.label.name === label.name).length > 1;
    const side =
      Math.abs(x - label.x) > Math.abs(z - label.z)
        ? x > label.x
          ? ' east'
          : ' west'
        : z > label.z
          ? ' north'
          : ' south';
    const name = `${label.name}${shares ? side : ''} bank`;
    places.push({ x, z, level, name, ...OF_A_BANK });
  }
  return places;
}

const OF_A_BANK = { bank: true, town: false, outside: false };

const far = (a: { x: number; z: number }, b: { x: number; z: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));
