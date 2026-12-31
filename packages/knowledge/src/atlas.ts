import { DatabaseSync } from 'node:sqlite';
import { aboveGround, isNoted, isUnderground, unnoted } from '@harness/protocol';
import type {
  Attack,
  Autocast,
  Clue,
  Course,
  Find,
  FoundPlace,
  Guard,
  Guide,
  Lair,
  QuestFacts,
  Recipe,
  Resource,
  Route,
  Shelf,
  Shelved,
  Shop,
  Spell,
  Spot,
  Station,
  StationKind,
  Theft,
  Traveller,
  Wearable,
  Workplace,
  World,
} from '@harness/protocol';
import { SCHEMA } from './build.ts';
import { Collision, squareOf } from './collision.ts';
import type { Site } from './gathering.ts';
import type { Door, Link } from './links.ts';
import { Router, type Hunter } from './router.ts';
import { snags, wallsOf } from './snags.ts';
import type { ShopType } from './shops.ts';
import type { Prayer } from './prayers.ts';
import type { Aimed } from './spells.ts';

interface SubjectRow {
  id: number;
  kind: string;
  name: string;
  text: string;
  see: string;
}
type PlaceRow = Spot & { name: string; bank: number; town: number; outside: number };
const asFound = ({ name, x, z, level, outside }: PlaceRow): FoundPlace => ({
  name,
  x,
  z,
  level,
  ...(outside === 1 && { outside: true as const }),
});

/** How many steps away something is. */
interface Way {
  way: number;
}

/** Answers are read by a small model, so they stay short. */
const MOST_ANSWERS = 3;
const MOST_TEXT = 420;
const MOST_ALSO = 5;
const MOST_SEEN = 2;
const FAR = Infinity;
const TOWN = 40;
/** What is this near to a place belongs to it. */
const AROUND = 80;

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/'/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const singular = (text: string) => plain(text).replace(/s$/, '');

const compass = ['east', 'north-east', 'north', 'north-west', 'west', 'south-west', 'south'];
function direction(from: Spot, to: Spot): string {
  const turn = Math.round(Math.atan2(to.z - from.z, to.x - from.x) / (Math.PI / 4));
  return compass[(turn + 8) % 8] ?? 'south-east';
}
const far = (a: Spot, b: Spot) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));

export interface KnowledgeInfo {
  schema: number;
  content: string;
}

/** What a database was built from, or null if it is not one or is broken. */
export function knowledgeInfo(file: string): KnowledgeInfo | null {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const read = db.prepare('SELECT value FROM meta WHERE key = ?');
    const value = (key: string) => (read.get(key) as { value: string } | undefined)?.value ?? '';
    return { schema: Number(value('schema')), content: value('content') };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export const isCurrent = (file: string, content: string) => {
  const info = knowledgeInfo(file);
  return info?.schema === SCHEMA && info.content === content;
};

/** The knowledge database, open for questions. */
export class Atlas implements World {
  readonly hunters: World['hunters'];
  readonly #db: DatabaseSync;
  readonly #router: Router;
  readonly #screens = new Collision();
  /** Those squares of it that nobody has looked at yet. */
  readonly #packed: Map<number, Uint8Array>;
  readonly #links: Link[];
  readonly #arms: ReadonlySet<string>;
  readonly #places: PlaceRow[];
  readonly #shops: ShopType[];
  readonly resources: Resource[];
  readonly recipes: Recipe[];
  readonly stationKinds: StationKind[];
  readonly foods: Record<string, number>;
  readonly quests: QuestFacts[];
  readonly guides: readonly Guide[];
  readonly clues: World['clues'];
  readonly rewards: World['rewards'];
  readonly #sites: Site[];
  readonly #stations: (Omit<Site, 'item'> & { kind: string })[];
  readonly #lairs: (Omit<Lair, 'way' | 'attackers'> & Pick<Site, 'hunters'>)[];
  readonly hits: World['hits'] = {};
  readonly foes: World['foes'] = {};
  readonly wearables: World['wearables'];
  readonly spells: World['spells'];
  readonly autocast: World['autocast'];
  readonly prayers: World['prayers'];
  readonly magic: Spell[];
  readonly thefts: Theft[];
  readonly courses: Course[];
  readonly bones: Record<string, number>;
  readonly finds: Find[];
  readonly #marks: Site[];

  constructor(file: string, guides: readonly Guide[] = []) {
    this.guides = guides;
    this.#db = new DatabaseSync(file, { readOnly: true });
    const all = <T>(sql: string) => this.#db.prepare(sql).all() as T[];
    const json = <T>(table: string) =>
      all<{ json: string }>(`SELECT json FROM ${table}`).map((r) => JSON.parse(r.json) as T);
    type Square = { id: number; closed: Uint8Array; open: Uint8Array; screens: Uint8Array };
    const squares = all<Square>('SELECT * FROM square');
    this.#packed = new Map(squares.map((s) => [s.id, s.screens]));
    this.#links = json<Link>('link');
    this.#shops = json<ShopType>('shop');
    this.resources = json<Resource>('resource');
    this.#sites = json<Site>('site');
    this.recipes = json<Recipe>('recipe');
    this.quests = json<QuestFacts>('quest');
    this.clues = Object.fromEntries(json<Clue>('clue').map((c) => [c.item, c]));
    this.stationKinds = json<StationKind>('station_kind');
    this.#stations = json('station');
    this.#lairs = json('lair');
    type Row = Record<'name' | 'guard' | 'attacks', string> &
      Record<'level' | 'hitpoints' | 'hit', number>;
    for (const { name, level, hitpoints, hit, guard, attacks } of all<Row>('SELECT * FROM foe')) {
      const of = (this.foes[name] ??= {});
      const its = JSON.parse(attacks) as Attack[];
      const known = of[level] ?? {
        hitpoints,
        hit,
        guard: JSON.parse(guard) as Guard,
        attacks: its,
      };
      of[level] = {
        hitpoints: Math.max(known.hitpoints, hitpoints),
        hit: Math.max(known.hit, hit),
        guard: known.guard,
        // Some of the same name and level cast spells, and others do not.
        attacks: [
          ...known.attacks,
          ...its.filter(({ how }) => !known.attacks.some((a) => a.how === how)),
        ],
      };
    }
    this.wearables = Object.fromEntries(
      all<{ name: string; json: string }>('SELECT * FROM wearable').map((w) => [
        w.name,
        JSON.parse(w.json) as Wearable,
      ]),
    );
    for (const { name, fights, hit } of this.#lairs) (this.hits[name] ??= {})[fights] = hit;
    this.spells = Object.fromEntries(
      json<Aimed>('spell').map(({ spell, level, runes, most, xp, held, choice }) => [
        spell,
        {
          ...{ level, runes, most: most ?? 0, xp },
          ...(held !== null && { held }),
          ...(choice !== null && { button: choice }),
        },
      ]),
    );
    const autocast = all<{ value: string }>("SELECT value FROM meta WHERE key = 'autocast'")[0];
    this.autocast = autocast ? (JSON.parse(autocast.value) as Autocast) : null;
    const rewards = all<{ value: string }>("SELECT value FROM meta WHERE key = 'rewards'")[0];
    this.rewards = rewards ? (JSON.parse(rewards.value) as World['rewards']) : {};
    this.prayers = Object.fromEntries(
      json<Prayer>('prayer').map(({ name, level, variable, does, drain, excludes }) => [
        name,
        { level, variable, does, drain, excludes },
      ]),
    );
    this.magic = json<Spell>('magic');
    this.thefts = json<Theft>('theft');
    this.courses = json<Course>('course');
    this.finds = json<Find>('find');
    this.#marks = json<Site>('mark');
    this.bones = Object.fromEntries(
      all<{ name: string; xp: number }>('SELECT * FROM bone').map((b) => [b.name, b.xp]),
    );
    this.foods = Object.fromEntries(
      all<{ name: string; heals: number }>('SELECT * FROM food').map((f) => [f.name, f.heals]),
    );
    const hunters = json<Hunter>('hunter');
    this.#arms = new Set(
      all<{ name: string }>('SELECT name FROM item WHERE arms = 1').map((i) => i.name),
    );
    this.#router = new Router({
      squares: new Map(squares.map((s) => [s.id, s])),
      doors: all<Door>('SELECT * FROM door'),
      links: this.#links,
      hunters,
      arms: this.#arms,
    });
    this.#places = all<PlaceRow>('SELECT * FROM place').map((p) => ({ ...p }));
    const known: World['hunters'] = {};
    for (const { name, range, always, fights, hit, shielded } of hunters) {
      const before = known[name];
      known[name] = {
        range: Math.max(range, before?.range ?? 1),
        ...((always || before?.always) && { always: true }),
        hits: { ...before?.hits, [fights]: Math.max(hit, before?.hits?.[fights] ?? 0) },
        ...(shielded !== undefined && {
          shielded: { ...before?.shielded, [fights]: shielded },
        }),
      };
    }
    this.hunters = known;
  }

  close(): void {
    this.#db.close();
  }

  route(from: Spot, to: Spot, who: Traveller, closed?: ReadonlySet<string>): Route | null {
    return this.#router.route(from, to, who, closed);
  }

  reaches(from: Spot, to: Spot, who: Traveller): boolean {
    return this.#router.measure(from, who)(to, 0) !== null;
  }

  drive(from: Spot, to: Spot, by: Spot): Spot[] | null {
    return this.#router.drive(from, to, by);
  }

  snags({ x, z, level, size = 1 }: Spot & { size?: number | undefined }): Spot[] {
    const [closed, open] = (['closed', 'open'] as const).map((doors) =>
      wallsOf((l, tx, tz) => this.#router.exits({ x: tx, z: tz, level: l }, doors)),
    );
    return snags({ closed: closed!, open: open! }, level, { x, z, size }).map((at) => ({
      x: at.x,
      z: at.z,
      level,
    }));
  }

  sees(from: Spot, to: Spot): boolean {
    for (const x of [from.x, to.x]) {
      for (const z of [from.z, to.z]) {
        const id = squareOf(from.level, x, z);
        const packed = this.#packed.get(id);
        if (packed) this.#screens.unpack(id, packed);
        this.#packed.delete(id);
      }
    }
    return from.level === to.level && this.#screens.sees(from.level, from, to);
  }

  missing(
    from: Spot,
    to: Spot,
    who: Traveller,
    stored: Readonly<Record<string, number>> = {},
  ): string | null {
    const levels: Record<string, number> = {};
    const items: Record<string, number> = {};
    // Some ways are only open to who has a blade, and some only to who has none.
    const armed: Record<string, number> = {};
    for (const link of this.#links) {
      for (const skill of Object.keys(link.levels)) levels[skill] = 99;
      for (const item of [...Object.keys(link.items), ...(link.oneOf ?? [])]) {
        armed[item] = 100_000;
        if (!this.#arms.has(item)) items[item] = 100_000;
      }
    }
    const quests = this.#links.flatMap((l) => l.quests ?? []);
    // What can be bought is easier to get than a level, and that is easier than a quest is done.
    let route: Route | null = null;
    for (const more of [{ items }, { items: armed }]) {
      route ??= this.#router.route(from, to, { ...who, ...more });
    }
    for (const more of [{ items }, { items: armed }]) {
      route ??= this.#router.route(from, to, { ...who, levels, ...more });
    }
    for (const more of [{ items }, { items: armed }]) {
      route ??= this.#router.route(from, to, { ...who, levels, quests, ...more });
    }
    if (!route) return null;
    const needs = new Map<string, number>();
    const lay = new Set<string>();
    let before = from;
    for (const step of route.steps) {
      const link = step.by
        ? this.#links.find(
            (l) => far(l.from, before) === 0 && far(l.to, step) === 0 && l.to.level === step.level,
          )
        : undefined;
      const { oneOf = [] } = link ?? {};
      if (oneOf.length > 0 && !oneOf.some((item) => (who.items[item] ?? 0) > 0)) {
        const one = oneOf.find((item) => (stored[item] ?? 0) > 0) ?? oneOf[0]!;
        needs.set(`1 ${one} (or another that does it)`, 0);
      }
      for (const [skill, level] of Object.entries(link?.levels ?? {})) {
        if ((who.levels[skill] ?? 1) < level) needs.set(`${skill} level ${level}`, 0);
      }
      for (const quest of link?.quests ?? []) {
        if (!who.quests?.includes(quest)) needs.set(`the quest "${quest}" done`, 0);
      }
      if (link?.unarmed) {
        for (const item of Object.keys(who.items)) if (this.#arms.has(item)) lay.add(item);
      }
      for (const [item, count] of Object.entries(link?.items ?? {})) {
        const had = needs.get(item) ?? 0;
        needs.set(item, link!.keeps ? Math.max(had, count) : had + count);
      }
      before = step;
    }
    const text = [...needs]
      .filter(([item, count]) => count === 0 || (who.items[item] ?? 0) < count)
      .map(([what, count]) => (count > 0 ? `${count} ${what}` : what));
    if (lay.size > 0) {
      text.push(`no weapons or armour, so ${[...lay].join(', ')} would have to stay in the bank`);
    }
    return text.length > 0 ? text.join(' and ') : null;
  }

  nearest<T extends Spot>(from: Spot, spots: readonly T[], who: Traveller): (T & Way)[] {
    const cost = this.#router.measure(from, who);
    return spots
      .flatMap((at) => {
        const way = cost(at, 2);
        return way === null ? [] : [{ ...at, way }];
      })
      .sort((a, b) => a.way - b.way);
  }

  called(item: string): string | null {
    const find = (name: string) =>
      this.#db.prepare('SELECT name FROM item WHERE name = ? COLLATE NOCASE').get(name) as
        { name: string } | undefined;
    const text = item.trim();
    const found = find(text) ?? find(text.replace(/s$/i, '')) ?? find(`${text}s`);
    return found?.name ?? this.#dosed(text);
  }

  /** A potion or a charged jewel by its bare name: as it is sold, or made, or else the fullest. */
  #dosed(text: string): string | null {
    const all = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `${text}(${n})`.toLowerCase());
    const rows = this.#db
      .prepare(`SELECT name FROM item WHERE lower(name) IN (${all.map(() => '?').join(', ')})`)
      .all(...all) as { name: string }[];
    const names = rows.map((r) => r.name).sort((a, b) => b.localeCompare(a));
    const isSold = (name: string) => this.#shops.some((s) => s.sells.some((g) => g.item === name));
    const isMade = (name: string) => this.recipes.some((r) => r.product === name);
    return names.find(isSold) ?? names.find(isMade) ?? names[0] ?? null;
  }

  shops(from: Spot, who: Traveller): Shop[] {
    const cost = this.#router.measure(from, who);
    return this.#shops
      .filter(({ quests }) => quests.every((q) => who.quests?.includes(q)))
      .flatMap(({ name, keepers, option, answers, spots, sells, general, pays, delta }) => {
        const ways = spots.flatMap((at) => {
          const c = cost(at, 2);
          return c === null ? [] : [{ at, c }];
        });
        const [best] = ways.sort((a, b) => a.c - b.c);
        return best
          ? [
              {
                c: best.c,
                shop: {
                  name,
                  ...best.at,
                  way: best.c,
                  keepers,
                  option,
                  answers,
                  sells,
                  general,
                  pays,
                  delta,
                },
              },
            ]
          : [];
      })
      .sort((a, b) => a.c - b.c)
      .map(({ shop }) => shop);
  }

  around(
    kind: 'item' | 'npc',
    name: string,
    at: Spot,
    within: number,
    who: Traveller,
  ): { here: number; nearest: FoundPlace | null } | null {
    const all = kind === 'item' ? this.#sources(name) : this.#homes(name);
    if (all.length === 0) return null;
    const isHere = (p: Spot) => p.level === at.level && far(p, at) <= within;
    const others = all.filter((p) => !isHere(p));
    const here = all.length - others.length;
    // Looking for the nearest takes a while, and only matters if there is none here.
    const next = here === 0 ? this.#nearest(others, at, who) : null;
    return {
      here,
      nearest: next && { ...next, name: this.near(next)?.name ?? 'nowhere in particular' },
    };
  }

  sources(item: string, at: Spot, within: number): Spot[] {
    return this.#sources(item).filter((p) => p.level === at.level && far(p, at) <= within);
  }

  #sources(item: string): Spot[] {
    return this.#db
      .prepare('SELECT x, z, level FROM source WHERE item = ? COLLATE NOCASE')
      .all(item) as unknown as Spot[];
  }

  #homes(npc: string): Spot[] {
    const subject = this.#subject(`npc:${npc}`) ?? this.#subject(`npc:${singular(npc)}`);
    return subject ? this.#spawns(subject.id) : [];
  }

  workplaces(from: Spot, who: Traveller): Workplace[] {
    return this.#ranked(this.#sites, 3, from, who);
  }

  stations(from: Spot, who: Traveller): Station[] {
    return this.#ranked(this.#stations, 1, from, who);
  }

  marks(from: Spot, who: Traveller): Workplace[] {
    return this.#ranked(this.#marks, 2, from, who);
  }

  isArms(item: string): boolean {
    return this.#arms.has(item);
  }

  shelved(item: string): Shelved | null {
    const row = this.#db
      .prepare('SELECT shelf, place FROM item WHERE name = ?')
      .get(unnoted(item)) as { shelf: Shelf | null; place: number | null } | undefined;
    return row?.shelf ? { shelf: row.shelf, place: row.place! } : null;
  }

  lairs(from: Spot, who: Traveller): Lair[] {
    return this.#ranked(this.#lairs, 2, from, who);
  }

  #ranked<T extends Spot & Pick<Site, 'hunters'>>(
    sites: T[],
    reach: number,
    from: Spot,
    who: Traveller,
  ) {
    const cost = this.#router.measure(from, who);
    return sites.flatMap(({ hunters, ...site }) => {
      const way = cost(site, reach);
      if (way === null) return [];
      const attackers = hunters
        .filter((h) => h.always || who.combat <= h.level * 2)
        .map(({ name, level, often }) => ({ name, level, often }));
      return [{ ...site, way, attackers }];
    });
  }

  script(quest: string, name: string): string | null {
    const row = this.#db
      .prepare('SELECT text FROM excerpt WHERE quest = ? AND name = ? COLLATE NOCASE')
      .get(quest, name) as { text: string } | undefined;
    return row?.text ?? null;
  }

  value(item: string): number | null {
    const row = this.#db.prepare('SELECT value FROM item WHERE name = ?').get(unnoted(item)) as
      { value: number } | undefined;
    return row?.value ?? null;
  }

  leftBy(item: string): string | null {
    return /Dropped by ([^.]+)/.exec(this.#subject(`item:${item}`)?.text ?? '')?.[1] ?? null;
  }

  stacks(item: string): boolean {
    if (isNoted(item)) return true;
    const row = this.#db.prepare('SELECT stacks FROM item WHERE name = ?').get(item) as
      { stacks: number } | undefined;
    return row?.stacks === 1;
  }

  places(): FoundPlace[] {
    return this.#places.map(asFound);
  }

  near(spot: Spot): FoundPlace | null {
    const at = aboveGround(spot);
    // A town says more than a pond that happens to be nearer.
    const away = (p: PlaceRow) => far(p, at) - (p.town === 1 ? TOWN : 0);
    const [town] = this.#places
      .filter((p) => p.bank === 0 && p.level === 0)
      .sort((a, b) => away(a) - away(b));
    return town ? { name: town.name, x: town.x, z: town.z, level: town.level } : null;
  }

  nearestBank(
    from: Spot,
    who: Traveller,
    to?: Spot,
    shut?: ReadonlySet<string>,
  ): FoundPlace | null {
    const banks = this.#places.filter((p) => p.bank === 1);
    const back = to && this.#router.measure(to, who);
    // Most ways are as long there as they are back.
    const onward = new Map(back && banks.map((at) => [at, back(at, 2)]));
    const isKnown = [...onward.values()].some((cost) => cost !== null);
    const extra = (at: PlaceRow) => (isKnown ? (onward.get(at) ?? Infinity) : 0);
    const bank = this.#nearest(banks, from, who, extra, shut);
    return bank && asFound(bank);
  }

  #nearest<T extends Spot>(
    all: T[],
    from: Spot,
    who: Traveller,
    extra: (at: T) => number = () => 0,
    shut?: ReadonlySet<string>,
  ): T | null {
    if (all.length === 0) return null;
    const cost = this.#router.measure(from, who, shut);
    let best: T | null = null;
    let least = Infinity;
    for (const at of all) {
      const c = cost(at, 2);
      if (c !== null && c + extra(at) < least) [best, least] = [at, c + extra(at)];
    }
    return best;
  }

  find(text: string, from: Spot, who: Traveller): FoundPlace | null {
    const wanted = plain(text);
    if (!wanted) return null;
    const exact = this.#places.filter((p) => plain(p.name) === wanted);
    const words = new Set(wanted.split(' '));
    const loose = this.#places.filter((p) => {
      const name = new Set(plain(p.name).split(' '));
      return [...words].every((w) => name.has(w));
    });
    const place =
      this.#nearest(exact, from, who) ?? exact[0] ?? this.#nearest(loose, from, who) ?? loose[0];
    if (place) return asFound(place);
    // A shop, a character or a thing. Things only by their exact name.
    const found = this.#search(text);
    const has = (s: SubjectRow) => [...words].every((w) => plain(s.name).includes(w));
    const subject =
      found.find((s) => singular(s.name) === singular(text)) ??
      found.find((s) => /^(shop|npc)$/.test(s.kind) && has(s));
    const at = subject && this.#whereIs(subject, from, who);
    if (at) return { name: subject.name, x: at.x, z: at.z, level: at.level };
    // "Al Kharid furnace": the furnace that is nearest to Al Kharid.
    const given = wanted.split(' ').filter((w) => !COMMON.has(w));
    for (const p of this.#places) {
      const name = plain(p.name).split(' ');
      const rest = given.filter((w) => !name.includes(w));
      if (rest.length === 0 || rest.length + name.length !== given.length) continue;
      const there = this.find(rest.join(' '), p, who);
      if (there && far(there, p) <= AROUND) return there;
    }
    return null;
  }

  /** The best matches first: the exact name, then names with the words, then texts with them. */
  #search(query: string): SubjectRow[] {
    const words = plain(query)
      .split(' ')
      .filter((w) => w && !COMMON.has(w));
    if (words.length === 0) return [];
    const ask = (join: string) =>
      this.#db
        .prepare(
          `SELECT s.* FROM search JOIN subject s ON s.id = search.rowid
           WHERE search MATCH ? ORDER BY bm25(search, 10, 3, 1) LIMIT 40`,
        )
        .all(words.map((w) => `"${w}"`).join(join)) as unknown as SubjectRow[];
    let found = ask(' ');
    const isLoose = found.length === 0;
    if (isLoose) found = ask(' OR ');
    const wanted = singular(words.join(' '));
    const buying = /\b(buy|sell|shop|store)\b/i.test(query);
    // "Hill giant" is only called "Giant" here.
    const asked = new Set(words.map(singular));
    const isPart = (s: SubjectRow) =>
      isLoose &&
      plain(s.name)
        .split(' ')
        .every((w) => asked.has(singular(w)));
    const rank = (s: SubjectRow) =>
      (buying && s.kind === 'shop' ? -1 : 0) +
      (singular(s.name) === wanted ? 0 : plain(s.name).startsWith(wanted) || isPart(s) ? 1 : 2) +
      // Some characters only ever appear for a moment, in a quest or an event.
      (s.kind === 'npc' && this.#spawns(s.id).length === 0 ? 3 : 0);
    return found
      .map((s, i) => [s, rank(s), i] as const)
      .sort((a, b) => a[1] - b[1] || a[2] - b[2])
      .map(([s]) => s);
  }

  #whereIs(subject: SubjectRow, from: Spot, who: Traveller): Spot | null {
    return this.#nearest(this.#spawns(subject.id), from, who);
  }

  #place(at: Spot, from: Spot): string {
    const steps = far(at, from);
    const floor = at.level === from.level ? '' : `, floor ${at.level}`;
    const town = this.near(at);
    const near = town && far(town, aboveGround(at)) < 80 ? `, near ${town.name}` : '';
    // Between a cave and the world above it, tiles and directions say nothing.
    if (isUnderground(at) !== isUnderground(from)) {
      const where = isUnderground(at) ? 'underground' : 'above ground';
      return `${where} at ${at.x},${at.z},${at.level}${near}`;
    }
    const way = steps < 3 ? 'right here' : `${steps} tiles ${direction(from, at)}`;
    return `${way} at ${at.x},${at.z},${at.level}${floor}${near}`;
  }

  lookup(query: string, from: Spot, who: Traveller): string {
    const cost = this.#router.measure(from, who);
    const nearest = (id: number): { at: Spot; cost: number } | null => {
      const all = this.#spawns(id).map((at) => ({ at, cost: cost(at, 2) ?? FAR }));
      return all.sort((a, b) => a.cost - b.cost || far(a.at, from) - far(b.at, from))[0] ?? null;
    };
    const told = ({ at, cost: c }: { at: Spot; cost: number }) =>
      `${this.#place(at, from)}${c === FAR ? ' (no way there is known)' : ''}`;

    const place = this.#places.find((p) => plain(p.name) === plain(query));
    const found = this.#search(query);
    const words = plain(query)
      .split(' ')
      .filter((w) => !COMMON.has(w))
      .map(singular);
    // Besides the best match, only what has all the words in its name is worth the room.
    const named = found.filter((s, i) => i === 0 || words.every((w) => plain(s.name).includes(w)));
    const answers: string[] = [];
    if (place) answers.push(`${place.name} (place): ${this.#place(place, from)}.`);
    for (const s of named.slice(0, MOST_ANSWERS)) {
      const parts = [`${s.name} (${s.kind})${s.text ? `: ${shorten(s.text)}` : '.'}`];
      const here = nearest(s.id);
      if (here) parts.push(`Nearest: ${told(here)}.`);
      const others = (JSON.parse(s.see) as string[])
        .map((key) => ({ key, where: nearest(this.#subject(key)?.id ?? -1) }))
        .filter((o) => o.where !== null)
        .sort((a, b) => a.where!.cost - b.where!.cost);
      for (const { key, where } of others.slice(0, MOST_SEEN)) {
        parts.push(`Nearest ${key.slice(key.indexOf(':') + 1)}: ${told(where!)}.`);
      }
      answers.push(parts.join(' '));
    }
    if (answers.length === 0) return `Nothing is known about "${query}".`;
    const rest = found.filter((s) => !named.slice(0, MOST_ANSWERS).includes(s));
    const also = [...new Set(rest.map((s) => s.name))].slice(0, MOST_ALSO);
    if (also.length > 0) answers.push(`Also: ${also.join(', ')}.`);
    return answers.join('\n');
  }

  #subject(key: string): SubjectRow | undefined {
    const at = key.indexOf(':');
    return this.#db
      .prepare('SELECT * FROM subject WHERE kind = ? AND name = ? COLLATE NOCASE')
      .get(key.slice(0, at), key.slice(at + 1)) as unknown as SubjectRow | undefined;
  }

  #spawns(id: number): Spot[] {
    return this.#db
      .prepare('SELECT x, z, level FROM spawn WHERE subject = ?')
      .all(id) as unknown as Spot[];
  }
}

/** Words that say nothing about what is wanted. */
const COMMON = new Set(
  'a an and are at buy can do does find for from get how i in is it me my near nearest of on or sell the to what where which who with'.split(
    ' ',
  ),
);

function shorten(text: string): string {
  if (text.length <= MOST_TEXT) return text;
  const cut = text.slice(0, MOST_TEXT);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(', '), cut.lastIndexOf('. ') + 1))} …`;
}
