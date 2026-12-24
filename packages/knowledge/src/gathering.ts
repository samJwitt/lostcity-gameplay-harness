import type { Resource, Spot, Traveller, Workplace } from '@harness/protocol';
import type { Content } from './content.ts';
import type { Creature } from './creatures.ts';
import { col, cols, spots, xpOf } from './facts.ts';
import type { Hunter, Router } from './router.ts';
import type { Scenery, SceneryType } from './scenery.ts';

/** A place to work as it is in the database. What depends on the character comes later. */
export type Site = Omit<Workplace, 'way' | 'attackers'>;
export type Source = Spot & { item: string };

/** Sources this near to each other are one place to work. */
const TOGETHER = 12;
/** How far from a source someone may have to stand: the largest trees are three tiles wide. */
const REACH = 3;
/** Fewer than this are no place to work, unless there are not many in the whole world. */
const FEW: Record<Resource['skill'], number> = { mining: 2, woodcutting: 3, fishing: 1 };
const RARE = 150;
/** Pays no toll, and does not have to go round anything. */
const WALKER: Traveller = { combat: 126, levels: {}, items: {} };

/** What each kind of fishing needs, by what is said about it. */
const tackle: Record<string, string[]> = {
  'small fishing net': ['Small fishing net'],
  'big fishing net': ['Big fishing net'],
  'fishing rod and bait': ['Fishing rod', 'Fishing bait'],
  'fly fishing rod and feathers': ['Fly fishing rod', 'Feather'],
  'lobster pot': ['Lobster pot'],
  harpoon: ['Harpoon'],
};

/** All that can be mined, cut or caught, from the game's own tables. */
export function readResources(
  content: Content,
  types: Map<string, SceneryType>,
  npcs: Map<number, Creature>,
): Resource[] {
  const objs = content.configs('obj');
  const itemName = (key: string | undefined) =>
    objs.get(key ?? '')?.lines.find(([k]) => k === 'name')?.[1];
  const all = new Map<string, Resource>();
  const add = (r: Resource) => {
    // The jungle has trees of its own that give common logs. The first is the usual way.
    if (r.kinds.length > 0 && !all.has(r.item)) all.set(r.item, r);
  };
  const withOption = (keys: string[], option: string) =>
    keys.flatMap((k) => {
      const type = types.get(k);
      return type?.options.includes(option) ? [type.id] : [];
    });
  for (const row of content.configs('dbrow').values()) {
    const table = row.lines.find(([k]) => k === 'table')?.[1];
    if (table === 'mining_table') {
      const item = itemName(col(row, 'rock_output'));
      if (!item) continue;
      add({
        ...{ item, skill: 'mining', option: 'Mine', needs: ['pickaxe'] },
        level: Math.max(1, Number(col(row, 'rock_level') ?? 1)),
        xp: xpOf(col(row, 'rock_exp')),
        kinds: withOption(cols(row, 'rock'), 'Mine'),
      });
    } else if (table === 'woodcutting_trees') {
      const item = itemName(col(row, 'product'));
      if (!item) continue;
      add({
        ...{ item, skill: 'woodcutting', option: 'Chop down', needs: ['axe'] },
        level: Math.max(1, Number(col(row, 'levelrequired') ?? 1)),
        xp: xpOf(col(row, 'productexp')),
        kinds: withOption(cols(row, 'tree'), 'Chop down'),
      });
    }
  }
  for (const [category, ways] of Object.entries(spots)) {
    const kinds = [...npcs.values()].filter((n) => n.category === category).map((n) => n.id);
    for (const [option, tool, item, level, xp] of ways) {
      add({ item, skill: 'fishing', option, needs: tackle[tool]!, level, xp, kinds });
    }
  }
  return [...all.values()];
}

const far = (a: Spot, b: Spot) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));

/** Put what lies together into one place, the densest first. */
function gatherTogether<T extends Spot>(all: T[]): { middle: T; count: number }[] {
  const cell = (p: Spot, dx = 0, dz = 0) =>
    `${Math.floor(p.x / TOGETHER) + dx},${Math.floor(p.z / TOGETHER) + dz},${p.level}`;
  const cells = Map.groupBy(all, (p) => cell(p));
  const beside = new Map(
    all.map((p) => {
      const near: T[] = [];
      for (const dx of [-1, 0, 1]) {
        for (const dz of [-1, 0, 1]) {
          for (const q of cells.get(cell(p, dx, dz)) ?? []) if (far(p, q) <= TOGETHER) near.push(q);
        }
      }
      return [p, near] as const;
    }),
  );
  const left = new Set(all);
  const count = new Map(all.map((p) => [p, beside.get(p)!.length]));
  const found: { middle: T; count: number }[] = [];
  while (left.size > 0) {
    let middle: T | null = null;
    for (const p of left) if (!middle || count.get(p)! > count.get(middle)!) middle = p;
    const members = beside.get(middle!)!.filter((p) => left.has(p));
    found.push({ middle: middle!, count: members.length });
    for (const p of members) {
      left.delete(p);
      for (const q of beside.get(p)!) count.set(q, count.get(q)! - 1);
    }
  }
  return found;
}

/**
 * Where everything can be gathered. The router has to have measured the ways already: what
 * cannot be got to is left out.
 */
export function findSources(
  resources: Resource[],
  scenery: Scenery[],
  spawns: (Spot & { creature: Creature })[],
  router: Router,
): Source[] {
  const things = Map.groupBy(scenery, (it) => it.type.id);
  const fish = Map.groupBy(spawns, (it) => it.creature.id);
  return resources.flatMap(({ item, skill, kinds }) => {
    const all = kinds.flatMap((k): Spot[] => (skill === 'fishing' ? fish : things).get(k) ?? []);
    return all
      .filter((at) => router.nearReached(at, REACH) !== null)
      .map(({ x, z, level }) => ({ item, x, z, level }));
  });
}

export function findSites(
  resources: Resource[],
  sources: Source[],
  banks: (Spot & { name: string })[],
  router: Router,
): Site[] {
  const sites = resources.flatMap(({ item, skill }) => {
    const all = sources.filter((s) => s.item === item);
    const least = all.length < RARE ? 1 : FEW[skill];
    const good = gatherTogether(all).filter((s) => s.count >= least);
    return good.map(({ middle: { x, z, level }, count }): Site => {
      return { item, x, z, level, count, bank: null };
    });
  });
  for (const bank of banks) {
    const cost = router.measure(bank, WALKER);
    for (const site of sites) {
      const steps = cost(site, REACH);
      if (steps !== null && steps < (site.bank?.steps ?? Infinity)) {
        site.bank = { name: bank.name, steps };
      }
    }
  }
  return sites;
}

/** Who attacks a character of this level where it works. */
export function attackersAt(site: Spot, hunters: Hunter[], combat: number): Workplace['attackers'] {
  const all = hunters.filter(
    (h) =>
      h.level === site.level &&
      (h.always || combat <= h.fights * 2) &&
      far(h, site) <= h.range + Math.min(h.wander, 4) + TOGETHER / 2,
  );
  const kinds = new Map(all.map((h) => [`${h.name} ${h.fights}`, h]));
  return [...kinds.values()].map(({ name, fights }) => ({ name, level: fights }));
}
