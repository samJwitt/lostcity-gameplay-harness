import type { Spot } from '@harness/protocol';
import { get, type Content } from './content.ts';
import { col, xpOf } from './facts.ts';
import { parseCoord } from './script.ts';

/** A spell that takes the character to a place. */
export interface Teleport {
  spell: string;
  level: number;
  /** How many of each rune one cast takes. */
  runes: Record<string, number>;
  xp: number;
  to: Spot;
}

/** The teleports of the game, by their names in the spell book. */
export function readTeleports(content: Content): Teleport[] {
  const objs = content.configs('obj');
  return [...content.configs('dbrow').values()].flatMap((row) => {
    const town = /^magic_spell_teleport_(\w+)$/.exec(row.name)?.[1];
    const to = col(row, 'tele_coord');
    if (!town || !to) return [];
    const parts = (col(row, 'runesrequired') ?? '').split(',');
    const runes = [0, 2, 4].flatMap((i) => {
      const obj = objs.get(parts[i] ?? '');
      return obj ? [[get(obj, 'name') ?? obj.name, Number(parts[i + 1])] as const] : [];
    });
    return {
      spell: `${town[0]!.toUpperCase()}${town.slice(1)} teleport`,
      level: Number(col(row, 'levelrequired')),
      runes: Object.fromEntries(runes),
      xp: xpOf(col(row, 'experience')),
      to: parseCoord(to),
    };
  });
}
