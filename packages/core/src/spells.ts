import {
  blowOn,
  SPELL_RATE,
  type BattleSpell,
  type Guard,
  type Snapshot,
  type World,
} from '@harness/protocol';
import { fighterWith, TICKS_A_MINUTE, WEAPON, wornAt } from './arms.ts';

const carried = ({ inventory }: Snapshot, name: string) =>
  inventory.reduce((n, i) => n + (i.name === name ? i.count : 0), 0);

/** Whether something stands for a rune while it is held, in any number. */
export const standsFor = (world: World | null, name: string, rune: string): boolean =>
  world?.wearables?.[name]?.gives?.includes(rune) ??
  name.toLowerCase() === `staff of ${rune.split(' ')[0]!.toLowerCase()}`;

/** A staff in the hand gives any number of its own runes. */
export const gives = (world: World | null, s: Snapshot, rune: string): boolean =>
  s.worn.some((w) => standsFor(world, w.name, rune));

/** The runes that have to be carried for a spell, beside what a staff gives. */
export const runesToBring = (
  world: World | null,
  s: Snapshot,
  runes: Record<string, number>,
): Record<string, number> =>
  Object.fromEntries(Object.entries(runes).filter(([rune]) => !gives(world, s, rune)));

export const holdsStaff = (world: World | null, s: Snapshot): boolean => {
  const held = wornAt(s, WEAPON)?.name;
  return held !== undefined && world?.wearables?.[held]?.isStaff === true;
};

/** Whether the level, the runes and what has to be in the hand for a spell are there. */
export const canCastNow = (world: World | null, s: Snapshot, spell: BattleSpell): boolean =>
  (s.stats['magic']?.now ?? 1) >= spell.level &&
  (spell.held === undefined || s.worn.some((w) => w.name === spell.held)) &&
  Object.entries(spell.runes).every(([rune, n]) => gives(world, s, rune) || carried(s, rune) >= n);

export interface SpellBlows {
  chance: number;
  /** Hitpoints taken in a minute, on average. */
  perMinute: number;
}

/** What a spell does to whoever has this guard, by what is worn, or by that without some of it. */
export function spellOn(
  world: World,
  s: Snapshot,
  spell: BattleSpell,
  guard: Guard,
  without: (name: string) => boolean = () => false,
): SpellBlows {
  const worn = s.worn.filter((w) => !without(w.name));
  const held = wornAt(s, WEAPON)?.name ?? null;
  const way = { trains: 'attack', hits: 'crush' } as const;
  const { chance } = blowOn(fighterWith(world, { ...s, worn }, held, way), guard, 'magic');
  return { chance, perMinute: ((chance * spell.most) / 2) * (TICKS_A_MINUTE / SPELL_RATE) };
}

/** The strongest spell for which everything is there now. */
export function bestSpell(world: World, s: Snapshot): string | null {
  const [best] = Object.entries(world.spells ?? {})
    .filter(([, spell]) => canCastNow(world, s, spell))
    .sort(([, a], [, b]) => b.most - a.most);
  return best?.[0] ?? null;
}

/** The runes of one cast in words. */
export const describeRunes = (runes: Record<string, number>): string =>
  Object.entries(runes)
    .map(([rune, n]) => `${n} ${rune}`)
    .join(' + ');
