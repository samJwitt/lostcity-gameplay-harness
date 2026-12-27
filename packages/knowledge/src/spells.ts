import type { Spot } from '@harness/protocol';
import { get, parseConfigs, type Config, type Content } from './content.ts';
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

/** A spell that is cast on something. */
export interface Aimed {
  /** Its name in the spell book. */
  spell: string;
  /** What scripts call its button, such as `magic:wind_strike`. */
  button: string;
  /** What it can be cast on: `npc`, `loc`, `obj`, `heldobj`. */
  on: string[];
  level: number;
  runes: Record<string, number>;
  xp: number;
  /** The most damage that it does, or null if it is not for fighting. */
  most: number | null;
  /** The number that scripts have for it. */
  number: number;
  /** The skill of a creature that it lowers, by one point and so many of a hundred. */
  lowers: { skill: string; percent: number } | null;
  /** For so many ticks it holds a creature where it is. */
  holds: number;
}

export function runesOf(row: Config, objs: ReadonlyMap<string, Config>): Record<string, number> {
  const parts = (col(row, 'runesrequired') ?? '').split(',');
  const runes = [0, 2, 4].flatMap((i) => {
    const obj = objs.get(parts[i] ?? '');
    return obj ? [[get(obj, 'name') ?? obj.name, Number(parts[i + 1])] as const] : [];
  });
  return Object.fromEntries(runes);
}

/** The spells that are cast on something, by their buttons in the spell book. */
export function readAimed(content: Content): Aimed[] {
  const objs = content.configs('obj');
  const book = content.files('if').find(({ file }) => file.endsWith('/magic.if'));
  const numbers = new Map(
    content
      .files('constant')
      .flatMap(({ text }) =>
        [...text.matchAll(/^\^(\w+)\s*=\s*(\d+)/gm)].map((m) => [m[1]!, Number(m[2])] as const),
      ),
  );
  const rows = new Map(
    [...content.configs('dbrow').values()].map((row) => [col(row, 'spell')?.slice(1) ?? '', row]),
  );
  return parseConfigs(book?.text ?? '', 'magic.if').flatMap((button) => {
    const row = rows.get(button.name);
    if (get(button, 'buttontype') !== 'target' || !row) return [];
    const most = col(row, 'maxhit');
    const [skill, , percent] = col(row, 'stat_change')?.split(',') ?? [];
    return {
      spell: get(button, 'action') ?? button.name,
      button: `magic:${button.name}`,
      on: (get(button, 'actiontarget') ?? '').split(','),
      level: Number(col(row, 'levelrequired')),
      runes: runesOf(row, objs),
      xp: xpOf(col(row, 'experience')),
      most: most === undefined ? null : Number(most),
      number: numbers.get(button.name) ?? -1,
      lowers: skill ? { skill, percent: Math.abs(Number(percent)) } : null,
      holds: Number(col(row, 'freeze_time') ?? 0),
    };
  });
}

/** The teleports of the game, by their names in the spell book. */
export function readTeleports(content: Content): Teleport[] {
  const objs = content.configs('obj');
  return [...content.configs('dbrow').values()].flatMap((row) => {
    const town = /^magic_spell_teleport_(\w+)$/.exec(row.name)?.[1];
    const to = col(row, 'tele_coord');
    if (!town || !to) return [];
    return {
      spell: `${town[0]!.toUpperCase()}${town.slice(1)} teleport`,
      level: Number(col(row, 'levelrequired')),
      runes: runesOf(row, objs),
      xp: xpOf(col(row, 'experience')),
      to: parseCoord(to),
    };
  });
}

/** What stands before the names of the spells that are cast on nothing. */
const COLOUR = /^Cast @\w+@/;
export const spellName = (button: Config): string =>
  get(button, 'action') ?? (get(button, 'option') ?? button.name).replace(COLOUR, '');

/** The buttons of the spells that are cast on nothing, by their names in lower case. */
export function readUnaimed(content: Content): Map<string, string> {
  const book = content.files('if').find(({ file }) => file.endsWith('/magic.if'));
  return new Map(
    parseConfigs(book?.text ?? '', 'magic.if')
      .filter((b) => get(b, 'buttontype') === 'normal' && COLOUR.test(get(b, 'option') ?? ''))
      .map((b) => [spellName(b).toLowerCase(), `magic:${b.name}`]),
  );
}
