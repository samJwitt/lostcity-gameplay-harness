import type { Course, Obstacle, Odds, Spell, SpellUse, Spot, Theft } from '@harness/protocol';
import { col, cols, get, param, parseConfigs, type Config, type Content } from './content.ts';
import type { Creature } from './creatures.ts';
import { xpOf } from './facts.ts';
import type { Link } from './links.ts';
import type { Scenery, SceneryType } from './scenery.ts';
import { readTeleports, runesOf, spellName } from './spells.ts';

/** The rare parts of what is stolen are written down out of this many. */
const SHARES = 128;
const LOCKPICK = 'Lockpick';
/** The one chest that is locked, and has no trap. */
const LOCKED = 'chest_steel_arrowtips';
const VIKINGS = 'The Fremennik Trials';
/** Stalls in different lands have the same names, and these are part of what scripts call them. */
const LANDS: Record<string, string> = {
  ...{ viking: 'Rellekka', misc: 'Miscellania', etc: 'Etceteria' },
};
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What one theft gives on average. Of `total` parts, each kind of loot has some. */
function spoils(row: Config, objs: ReadonlyMap<string, Config>, total: number) {
  const gives: Record<string, number> = {};
  for (const loot of cols(row, 'loot')) {
    const [key, least, most, share] = loot.split(',');
    const obj = objs.get(key ?? '');
    const name = obj && get(obj, 'name');
    if (!name) continue;
    const count = ((Number(least) + Number(most)) / 2) * Math.min(1, Number(share) / total);
    gives[name] = Math.round(((gives[name] ?? 0) + count) * 100) / 100;
  }
  return gives;
}

/** All pockets, stalls and chests, from the game's own tables. */
export function readThefts(
  content: Content,
  types: Map<string, SceneryType>,
  npcs: Map<number, Creature>,
): Theft[] {
  const objs = content.configs('obj');
  const byKey = new Map([...npcs.values()].map((n) => [n.key, n]));
  const named = (keys: string[]) => [...new Set(keys.flatMap((k) => byKey.get(k)?.name ?? []))];
  const none = { odds: null, hurts: 0, stun: 0, every: 0, guards: [], owner: null, needs: [] };
  return [...content.configs('dbrow').values()].flatMap((row): Theft[] => {
    const table = get(row, 'table');
    const base = {
      level: Number(col(row, 'level') ?? 1),
      xp: xpOf(col(row, 'experience')),
      ...{ quest: null, carriesOff: false },
    };
    if (table === 'pickpocket') {
      const all = cols(row, 'npc').flatMap((k) => byKey.get(k) ?? []);
      const isViking = row.name.endsWith('_viking');
      return [...Map.groupBy(all, (n) => n.name)].map(([name, same]) => ({
        ...{ ...none, ...base, name, kind: 'pocket', option: 'Pickpocket' },
        kinds: same.map((n) => n.id),
        gives: spoils(row, objs, SHARES),
        odds: (col(row, 'success_chance') ?? '0,0').split(',').map(Number) as Odds,
        hurts: Number(col(row, 'stun_damage') ?? 0),
        stun: Number(col(row, 'stun_ticks') ?? 0),
        ...(isViking && { quest: VIKINGS }),
      }));
    }
    const [key = ''] = cols(row, 'loc');
    const type = types.get(key);
    if (!type || (table !== 'stealing' && table !== 'trapped_chest')) return [];
    const every = Number(col(row, 'respawn_ticks') ?? 0);
    const option = type.options[1] ?? '';
    const thing = { ...none, ...base, option, every, kinds: [type.id] };
    if (table === 'stealing') {
      const land = LANDS[key.split('_')[0]!];
      const name = type.name ?? key;
      return [
        {
          ...{ ...thing, name: land ? `${land} ${name.toLowerCase()}` : name, kind: 'stall' },
          ...(land === 'Rellekka' && { quest: VIKINGS }),
          gives: spoils(row, objs, Number(col(row, 'loot_total') ?? SHARES)),
          guards: named(cols(row, 'guard')),
          owner: named(cols(row, 'owner'))[0] ?? null,
        },
      ];
    }
    return [
      {
        ...{ ...thing, kind: 'chest', gives: spoils(row, objs, SHARES) },
        name: `${capital(key.replace(/^chest_/, '').replaceAll('_', ' '))} chest`,
        needs: key === LOCKED ? [LOCKPICK] : [],
        carriesOff: col(row, 'tele_coord') !== undefined,
      },
    ];
  });
}

/** An obstacle by the name of its scenery, where that is, and where to stand to begin. */
type At = [x: number, z: number, level?: number];
type Written = [key: string, at: At, from: At, Odds?];
interface WrittenCourse extends Omit<Course, 'obstacles' | 'entry'> {
  obstacles: Written[];
  entry?: Written[];
}

/**
 * The courses, by hand, as their scripts say little about where one stands. The chances and the
 * experience are from those scripts too, and the ticks are for a lap at a run.
 */
export const courses: WrittenCourse[] = [
  {
    ...{ name: 'Gnome Stronghold course', level: 1, xp: 86.5, ticks: 65, needs: null, hurts: 0 },
    obstacles: [
      ['gnome_log_balance1', [2474, 3435], [2474, 3436]],
      ['obstical_net2', [2473, 3425], [2474, 3426]],
      ['gnome_tree_branch_1', [2473, 3422, 1], [2473, 3423, 1]],
      ['balancing_rope', [2478, 3420, 2], [2477, 3420, 2]],
      ['climbing_tree', [2486, 3419, 2], [2485, 3419, 2]],
      ['obstical_net3', [2485, 3426], [2486, 3425]],
      ['loc_154', [2484, 3431], [2484, 3430]],
    ],
  },
  {
    ...{ name: 'Barbarian Outpost course', level: 35, xp: 139.5, ticks: 75, hurts: 0.15 },
    needs:
      "Alfred Grimhand's Barcrawl done, for which the guard at the gate gives a card: ten bars sign it, for up to 70 coins each",
    entry: [
      ['barbariangatel', [2545, 3570], [2545, 3570]],
      ['barbarian_obstacle_pipe', [2552, 3559], [2552, 3561]],
    ],
    obstacles: [
      ['barbarian_rope_swing', [2551, 3550], [2551, 3554], [200, 280]],
      ['barbarian_log_balance', [2550, 3546], [2551, 3546], [180, 260]],
      ['barbarian_obstacle_net', [2538, 3545], [2539, 3546]],
      ['balancing_ledge1', [2535, 3547, 1], [2536, 3547, 1], [200, 280]],
      ['castlecrumbly1', [2536, 3553], [2535, 3553]],
      ['castlecrumbly1', [2539, 3553], [2538, 3553]],
      ['castlecrumbly1', [2542, 3553], [2541, 3553]],
    ],
  },
  {
    ...{ name: 'Wilderness course', level: 52, xp: 571.4, ticks: 95, needs: null, hurts: 0.22 },
    entry: [['loc_2309', [2998, 3917], [2998, 3916], [200, 250]]],
    obstacles: [
      ['obstical_pipe2', [3004, 3938], [3004, 3937]],
      ['obstical_ropeswing2', [3005, 3952], [3005, 3953], [200, 250]],
      ['wilderness_stepping_stone', [3001, 3960], [3002, 3960], [180, 250]],
      ['wilderness_log_balance1', [3001, 3945], [3002, 3945], [200, 250]],
      ['wilderness_rocks', [2994, 3936], [2994, 3937]],
    ],
  },
];

/** The names of all scenery that the courses consist of. */
export const obstacleKeys: ReadonlySet<string> = new Set(
  courses.flatMap((c) => [...(c.entry ?? []), ...c.obstacles]).map(([key]) => key),
);

const spot = ([x, z, level = 0]: At): Spot => ({ x, z, level });

/** The courses, as far as the map has them. */
export function readCourses(all: Scenery[]): Course[] {
  const find = ([key, at, from, odds]: Written): Obstacle[] => {
    const it = all.find(
      (s) => s.type.key === key && s.x === at[0] && s.z === at[1] && s.level === spot(at).level,
    );
    if (!it) return [];
    return [
      {
        ...{ name: it.type.name ?? key, option: it.type.options[0] ?? '', kinds: [it.type.id] },
        ...{ at: spot(at), from: spot(from), odds: odds ?? null },
      },
    ];
  };
  return courses.flatMap(({ obstacles, entry = [], ...course }) => {
    const found = { obstacles: obstacles.flatMap(find), entry: entry.flatMap(find) };
    const isWhole = found.obstacles.length === obstacles.length;
    return isWhole ? [{ ...course, ...found }] : [];
  });
}

/** What leads off the courses, for whoever stops in the middle of a lap or falls. */
const waysOff: [key: string, from: At, to: At, levels?: Link['levels']][] = [
  ['gnome_tree_branch_1', [2473, 3423, 1], [2473, 3420, 2]],
  ['climbing_tree', [2485, 3419, 2], [2487, 3420]],
  ['climbing_tree2', [2486, 3420, 2], [2487, 3420]],
  ['balancing_rope', [2477, 3420, 2], [2483, 3420, 2]],
  ['barbarian_obstacle_pipe', [2552, 3558], [2552, 3561]],
  ['barbariangatel', [2546, 3570], [2545, 3570]],
  ['loc_2307', [2998, 3932], [2998, 3916]],
];

export function* courseLinks(all: Scenery[]): Generator<Link> {
  for (const [key, from, to, levels = {}] of waysOff) {
    const it = all.find((s) => s.type.key === key && Math.hypot(s.x - from[0], s.z - from[1]) <= 3);
    if (!it) continue;
    const { type, level, x, z } = it;
    const use = { level, x, z, name: type.name ?? '', option: type.options[0] ?? '', npc: false };
    yield { from: spot(from), to: spot(to), use, answers: [], cost: 12, items: {}, levels };
  }
}

/** The experience for burying bones, by item. Of those with the same name, the least. */
export function readBones(content: Content): Record<string, number> {
  const bones: Record<string, number> = {};
  for (const obj of content.configs('obj').values()) {
    const name = get(obj, 'name');
    if (!name || get(obj, 'category') !== 'bones') continue;
    const xp = xpOf(param(obj, 'bone_exp') ?? '45');
    bones[name] = Math.min(bones[name] ?? Infinity, xp);
  }
  return bones;
}

/** How long each kind takes from cast to cast, from the scripts. */
const TICKS: Record<SpellUse, number> = {
  ...{ alchemy: 5, enchanting: 3, smelting: 3, teleport: 5, bones: 4, curse: 5, other: 5 },
};
/**
 * Creatures get back a point of a level at every hundredth tick, and most lose just one to a curse.
 * So it takes half of that on average. Whoever is held is immune for a while afterwards.
 */
const LOWERED = 50;
const IMMUNE = 6;
const useOf = (key: string): SpellUse =>
  key.endsWith('_alchemy')
    ? 'alchemy'
    : key.startsWith('enchant_')
      ? 'enchanting'
      : key === 'superheat_item'
        ? 'smelting'
        : key === 'bones_to_bananas'
          ? 'bones'
          : 'other';
/** The shares of what an item is worth, from the scripts. */
const PAYS: Record<string, number> = { highlvl_alchemy: 0.6, lowlvl_alchemy: 0.4 };

/** All spells that are not for fighting. */
export function readMagic(content: Content): Spell[] {
  const objs = content.configs('obj');
  const itemName = (key: string | undefined) => {
    const obj = objs.get(key ?? '');
    return obj && get(obj, 'name');
  };
  const book = content.files('if').find(({ file }) => file.endsWith('/magic.if'));
  const rows = new Map(
    [...content.configs('dbrow').values()].map((row) => [col(row, 'spell')?.slice(1) ?? '', row]),
  );
  const others = parseConfigs(book?.text ?? '', 'magic.if').flatMap((button): Spell[] => {
    const row = rows.get(button.name);
    if (!row || col(row, 'maxhit') !== undefined || col(row, 'tele_coord')) return [];
    const holds = Number(col(row, 'freeze_time') ?? 0);
    const isCurse = holds > 0 || col(row, 'stat_change') !== undefined;
    const use = isCurse ? 'curse' : useOf(button.name);
    const turns = cols(row, 'convertobj').flatMap((line) => {
      const [from, to] = line.split(',').map(itemName);
      return from && to ? [[from, to] as const] : [];
    });
    return [
      {
        name: spellName(button),
        level: Number(col(row, 'levelrequired')),
        ...{ runes: runesOf(row, objs), xp: xpOf(col(row, 'experience')), use },
        turns: Object.fromEntries(turns),
        pays: PAYS[button.name] ?? 0,
        ticks: button.name === 'lowlvl_alchemy' ? 3 : TICKS[use],
        ...(isCurse && { rests: holds > 0 ? holds + IMMUNE : LOWERED }),
      },
    ];
  });
  const teleports = readTeleports(content).map(({ spell, level, runes, xp }) => ({
    ...{ name: spell, level, runes, xp, turns: {}, pays: 0 },
    ...{ use: 'teleport' as const, ticks: TICKS.teleport },
  }));
  return [...others, ...teleports];
}
