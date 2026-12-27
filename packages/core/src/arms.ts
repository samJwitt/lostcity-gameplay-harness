import {
  blowOn,
  guardAgainst,
  UNARMED,
  USUAL_RATE,
  worth,
  type Fighter,
  type Guard,
  type ItemSlot,
  type Snapshot,
  type Style,
  type Way,
  type World,
} from '@harness/protocol';
import { named } from './facts.ts';
import { bestSpell, spellOn } from './spells.ts';

/** The numbers that the game gives these places, as in the id of a worn thing. */
export const WEAPON = 3;
export const SHIELD = 5;

/** The skills that fighting hand to hand trains. */
export type Training = 'attack' | 'strength' | 'defence';

export const TICKS_A_MINUTE = 100;

export const wornAt = (s: Snapshot, slot: number): ItemSlot | undefined =>
  s.worn.find((i) => i.id === `w${slot}`);

/** What is held to fight from afar is held on purpose, whatever blade is in the bag. */
export const isFromAfar = (name: string) =>
  /bow$|staff$|^staff of |(dart|knife|javelin|thrownaxe)( ?\(p\))?$/i.test(name);

/** The character as it fights with a weapon, or with none, in place of what it holds. */
export function fighterWith(world: World, s: Snapshot, weapon: string | null, way: Way): Fighter {
  const arm = weapon === null ? undefined : world.wearables?.[weapon];
  const others = s.worn.filter(
    (i) => i.id !== `w${WEAPON}` && !(arm?.isTwoHanded && i.id === `w${SHIELD}`),
  );
  const worn = [arm, ...others.map((i) => world.wearables?.[i.name])];
  return {
    way,
    level: (skill) => s.stats[skill]?.level ?? 1,
    bonus: (name) => worn.reduce((n, one) => n + (one?.bonuses[name] ?? 0), 0),
  };
}

/** The buttons for a weapon that train a skill. Some weapons only train all three at once. */
function waysFor(ways: readonly Way[], trains?: Training): { way: Way; button: number }[] {
  const all = ways.map((way, button) => ({ way, button }));
  if (!trains) return all;
  const byHand = all.filter(({ way }) => way.hits !== 'range');
  const just = byHand.filter(({ way }) => way.trains === trains);
  return just.length > 0 ? just : byHand.filter(({ way }) => way.trains === 'shared');
}

export interface Blows {
  /** Hitpoints taken in a minute, on average. */
  perMinute: number;
  /** The same without rounding, to compare weapons by at a level where the best blow is a 1. */
  worth: number;
  /** The number that the button for it sets. */
  button: number;
  hits: Style;
}

/** What a weapon does best to whoever has this guard. Null if it is not known. */
export function blowsWith(
  world: World,
  s: Snapshot,
  weapon: string | null,
  guard: Guard,
  trains?: Training,
): Blows | null {
  const arm = weapon === null ? undefined : world.wearables?.[weapon];
  if (weapon !== null && !arm) return null;
  const [best] = waysFor(arm?.ways ?? UNARMED, trains)
    .map(({ way, button }): Blows => {
      const who = fighterWith(world, s, weapon, way);
      const isShot = way.hits === 'range';
      const { chance, most } = blowOn(who, guard, isShot ? 'range' : 'melee');
      // Rapid shooting saves a tick.
      const rate = TICKS_A_MINUTE / ((arm?.rate ?? USUAL_RATE) - Number(way.trains === 'speed'));
      const force = isShot
        ? worth(who, 'ranged', 'rangebonus')
        : worth(who, 'strength', 'strengthbonus');
      return {
        ...{ button, hits: way.hits, perMinute: ((chance * most) / 2) * rate },
        worth: chance * force * rate,
      };
    })
    .sort((a, b) => b.perMinute - a.perMinute || b.worth - a.worth);
  return best ?? null;
}

/** Somebody of the character's own strength who is as easy to hit in every way. */
export const usualFoe = (s: Snapshot): Guard => ({
  ...{ defence: s.stats['attack']?.level ?? 1, wits: 1 },
  ...{ stab: 0, slash: 0, crush: 0, range: 0, magic: 0 },
});

/** What keeps blows off somebody, by name, and by level if several have that. */
export function guardOf(world: World | null, npc: string, level?: number): Guard | null {
  const foes = world?.foes ?? {};
  const isCalled = named(npc);
  const kinds = foes[npc] ?? foes[Object.keys(foes).find((name) => isCalled({ name })) ?? ''];
  if (!kinds) return null;
  return (kinds[level ?? -1] ?? Object.values(kinds)[0])?.guard ?? null;
}

/** It is only worth telling if it makes a difference. */
const TELLING = 1.1;

/** What to hit somebody with, of the three ways hand to hand. Null if it hardly matters. */
export function weakestTo(guard: Guard): string | null {
  const ways = (['stab', 'slash', 'crush'] as const)
    .map((style) => ({ style, bonus: guard[style] + 64 }))
    .sort((a, b) => a.bonus - b.bonus);
  const [least, , most] = ways as [(typeof ways)[0], unknown, (typeof ways)[0]];
  if (most.bonus < least.bonus * TELLING) return null;
  return ways
    .filter((w) => w.bonus <= least.bonus * 1.03)
    .map((w) => w.style)
    .join(' or ');
}

/** A guard so much better or worse than against blows is worth a word. */
const APART = 2;

/** What else is worth knowing of a guard: whether spells and arrows do better or worse than blows. */
function otherwise(guard: Guard): string[] {
  const byHand = Math.min(
    ...(['stab', 'slash', 'crush'] as const).map((w) => guardAgainst(guard, w)),
  );
  return (['magic', 'range'] as const).flatMap((style) => {
    const share = guardAgainst(guard, style) / byHand;
    const what = style === 'magic' ? 'spells' : 'arrows';
    return share >= APART
      ? [`hard to hit with ${what}`]
      : share <= 1 / APART
        ? [`easy to hit with ${what}`]
        : [];
  });
}

/** How much the character does to somebody with what it holds now, and what would do better. */
export function describeBlows(world: World, s: Snapshot, npc: string, level: number): string {
  const guard = guardOf(world, npc, level);
  if (!guard) return '';
  const held = wornAt(s, WEAPON)?.name ?? null;
  const now = blowsWith(world, s, held, guard);
  // A spell counts if there is all that it takes, whatever is in the hand.
  const spell = bestSpell(world, s);
  const cast = spell && spellOn(world, s, world.spells[spell]!, guard);
  const weak = weakestTo(guard);
  return [
    now && `takes about ${Math.round(now.perMinute)} damage a minute from ${held ?? 'bare hands'}`,
    cast && `about ${Math.round(cast.perMinute)} from ${spell}`,
    weak && `weakest to ${weak}`,
    ...otherwise(guard),
  ]
    .filter(Boolean)
    .join(', ');
}
