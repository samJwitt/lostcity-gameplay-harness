import type { Autocast, Spot } from '@harness/protocol';
import { col, get, parseConfigs, type Config, type Content } from './content.ts';
import { xpOf } from './facts.ts';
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
  /** What has to be in the hand for it, or null. */
  held: string | null;
  /** The button that chooses it for being cast by itself, or null if it cannot be. */
  choice: number | null;
}

const nameOf = (objs: ReadonlyMap<string, Config>, key: string | undefined): string | null => {
  const obj = objs.get(key ?? '');
  return obj ? (get(obj, 'name') ?? null) : null;
};

export function runesOf(row: Config, objs: ReadonlyMap<string, Config>): Record<string, number> {
  const parts = (col(row, 'runesrequired') ?? '').split(',');
  const runes = [0, 2, 4].flatMap((i) => {
    const obj = objs.get(parts[i] ?? '');
    return obj ? [[get(obj, 'name') ?? obj.name, Number(parts[i + 1])] as const] : [];
  });
  return Object.fromEntries(runes);
}

const componentsOf = (content: Pick<Content, 'pack'>) =>
  new Map([...content.pack('interface')].map(([id, name]) => [name, id]));

/** The buttons for casting a spell by itself, by what they do in the scripts. */
export function readAutocast(
  content: Content,
): (Autocast & { spells: Map<string, number> }) | null {
  const text =
    content.files('rs2').find((f) => f.text.includes('[label,set_autocast_spell]'))?.text ?? '';
  const all = content.files('rs2').map((f) => f.text);
  const ids = componentsOf(content);
  const find = (pattern: RegExp) =>
    ids.get(all.map((t) => pattern.exec(t)?.[1]).find((key) => key !== undefined) ?? '');
  const choose = find(/^\[if_button,(\w+:\w+)\]\s*@open_autocast_interface/m);
  const cancel = find(/^\[if_button,(staff_spells:cancel\w*)\]/m);
  const toggle = find(/^\[if_button,(\w+:auto_toggle)\]/m);
  if (choose === undefined || cancel === undefined || toggle === undefined) return null;
  const spells = new Map<string, number>();
  for (const [, key, spell] of text.matchAll(
    /^\[if_button,(\w+:\w+)\]\s*@set_autocast_spell\(\^(\w+)\)/gm,
  )) {
    const id = ids.get(key!);
    if (id !== undefined) spells.set(spell!, id);
  }
  return { choose, cancel, toggle, spells };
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
  const choices = readAutocast(content)?.spells;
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
      held: nameOf(objs, col(row, 'wornrequired')),
      choice: choices?.get(button.name) ?? null,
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
