import type { Snapshot } from '@harness/protocol';
import { distance } from '../facts.ts';
import type { Player } from '../player.ts';
import { count } from './skill.ts';

interface Teleport {
  spell: string;
  level: number;
  runes: Record<string, number>;
}

const teleport = (city: string, level: number, runes: Record<string, number>): Teleport => ({
  spell: `${city} teleport`,
  level,
  runes: { 'Law rune': 1, ...runes },
});
/** The spells that take the character to a town, for the pinned revision. */
const teleports: Teleport[] = [
  teleport('Varrock', 25, { 'Air rune': 3, 'Fire rune': 1 }),
  teleport('Lumbridge', 31, { 'Air rune': 3, 'Earth rune': 1 }),
  teleport('Falador', 37, { 'Air rune': 3, 'Water rune': 1 }),
  teleport('Camelot', 45, { 'Air rune': 5 }),
];

const FAR = 30;
const CAST_TICKS = 8;

/** A staff gives any number of its own runes. */
const gives = (s: Snapshot, rune: string) =>
  s.worn.some((w) => w.name.toLowerCase() === `staff of ${rune.split(' ')[0]!.toLowerCase()}`);

/** The first teleport that the character has the level and the runes for. */
export const readyTeleport = (s: Snapshot): string | null =>
  teleports.find(
    ({ level, runes }) =>
      s.openTabs.includes('magic') &&
      (s.stats['magic']?.now ?? 1) >= level &&
      Object.entries(runes).every(([rune, n]) => gives(s, rune) || count(s, rune) >= n),
  )?.spell ?? null;

/** Get out of here by magic. False if that is not possible, or did not work. */
export async function teleportAway(player: Player): Promise<boolean> {
  const s = player.now!;
  const spell = readyTeleport(s);
  if (!spell) return false;
  await player.do({ do: 'cast', spell, target: null }, (now) => {
    if (distance(now.me, s.me) >= FAR) return 'Gone.';
    return now.tick - s.tick >= CAST_TICKS ? 'It did not work.' : null;
  });
  if (s.tab && player.now!.tab !== s.tab) await player.send({ do: 'tab', tab: s.tab });
  return distance(player.now!.me, s.me) >= FAR;
}
