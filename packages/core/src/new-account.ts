import { randomInt } from 'node:crypto';

const starts = ['al', 'bar', 'cor', 'dun', 'el', 'far', 'gor', 'hal', 'kar', 'mor', 'tor', 'wil'];
const ends = ['dan', 'dric', 'fred', 'gan', 'lin', 'mir', 'ric', 'rin', 'ton', 'vin', 'win', 'wyn'];
const pick = (list: string[]) => list[randomInt(list.length)]!;

/** Names have 1 to 12 letters, digits or spaces. Returns null for one the game cannot use. */
export function cleanName(name: string): string | null {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, ' ');
  return /^[a-z0-9]([a-z0-9 ]{0,10}[a-z0-9])?$/.test(clean) ? clean : null;
}

export function randomName(): string {
  return `${pick(starts)}${pick(ends)}${randomInt(10, 1000)}`;
}

/** 20 characters, the longest password the game accepts. */
export function randomPassword(): string {
  const letters = 'abcdefghijkmnpqrstuvwxyz23456789';
  return Array.from({ length: 20 }, () => letters[randomInt(letters.length)]).join('');
}
