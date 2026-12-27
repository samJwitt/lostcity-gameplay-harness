import type { Snapshot, Spot, World } from '@harness/protocol';
import { distance } from '../facts.ts';
import type { Player } from '../player.ts';
import { traveller } from '../whereabouts.ts';
import { count } from './skill.ts';

export interface Teleport {
  spell: string;
  level: number;
  runes: Record<string, number>;
  /** The middle of where it leads. */
  to: Spot;
  /** The quest that teaches it. */
  quest?: string;
}

/** The spells that take the character to a town, for the pinned revision. */
export const teleports: Teleport[] = [
  {
    spell: 'Varrock teleport',
    level: 25,
    runes: { 'Law rune': 1, 'Air rune': 3, 'Fire rune': 1 },
    to: { x: 3213, z: 3424, level: 0 },
  },
  {
    spell: 'Lumbridge teleport',
    level: 31,
    runes: { 'Law rune': 1, 'Air rune': 3, 'Earth rune': 1 },
    to: { x: 3221, z: 3218, level: 0 },
  },
  {
    spell: 'Falador teleport',
    level: 37,
    runes: { 'Law rune': 1, 'Air rune': 3, 'Water rune': 1 },
    to: { x: 2965, z: 3378, level: 0 },
  },
  {
    spell: 'Camelot teleport',
    level: 45,
    runes: { 'Law rune': 1, 'Air rune': 5 },
    to: { x: 2757, z: 3478, level: 0 },
  },
  {
    spell: 'Ardougne teleport',
    level: 51,
    runes: { 'Law rune': 2, 'Water rune': 2 },
    to: { x: 2661, z: 3301, level: 0 },
    quest: 'Plague City',
  },
  {
    spell: 'Watchtower teleport',
    level: 58,
    runes: { 'Law rune': 2, 'Earth rune': 2 },
    to: { x: 2933, z: 4713, level: 2 },
    quest: 'Watch Tower',
  },
  {
    spell: 'Trollheim teleport',
    level: 61,
    runes: { 'Law rune': 2, 'Fire rune': 2 },
    to: { x: 2890, z: 3679, level: 0 },
    quest: "Eadgar's Ruse",
  },
];

const FAR = 30;
const CAST_TICKS = 8;

/** A staff gives any number of its own runes. */
export const gives = (s: Snapshot, rune: string) =>
  s.worn.some((w) => w.name.toLowerCase() === `staff of ${rune.split(' ')[0]!.toLowerCase()}`);

/** The teleports that the character has the level, the quest and the runes for. */
const ready = (s: Snapshot): Teleport[] =>
  s.openTabs.includes('magic')
    ? teleports.filter(
        ({ level, runes, quest }) =>
          (s.stats['magic']?.now ?? 1) >= level &&
          (!quest || (s.quests?.done.includes(quest) ?? false)) &&
          Object.entries(runes).every(([rune, n]) => gives(s, rune) || count(s, rune) >= n),
      )
    : [];

/** The first teleport that the character has the level and the runes for. */
export const readyTeleport = (s: Snapshot): string | null => ready(s)[0]?.spell ?? null;

/** A teleport has to save this much, in ticks: about a minute. */
const WORTH_IT = 100;

/** The teleport that shortens the way to a place the most, and by how many ticks. */
export function teleportTowards(
  world: World,
  s: Snapshot,
  goal: Spot,
): { spell: string; saves: number } | null {
  const all = ready(s);
  if (all.length === 0) return null;
  const who = traveller(s);
  const cost = (from: Spot) => {
    const route = world.route(from, goal, who);
    return route && route.short === 0 ? route.cost : Infinity;
  };
  const direct = cost(s.me);
  const ways = all
    .map(({ spell, to }) => ({ spell, saves: direct - cost(to) - CAST_TICKS }))
    .filter(({ saves }) => saves >= WORTH_IT)
    .sort((a, b) => b.saves - a.saves);
  return ways[0] ?? null;
}

/** Cast it, and see whether it has worked. */
export async function teleportBy(player: Player, spell: string): Promise<boolean> {
  const s = player.now!;
  await player.do({ do: 'cast', spell, target: null }, (now) => {
    if (distance(now.me, s.me) >= FAR) return 'Gone.';
    return now.tick - s.tick >= CAST_TICKS ? 'It did not work.' : null;
  });
  if (s.tab && player.now!.tab !== s.tab) await player.send({ do: 'tab', tab: s.tab });
  return distance(player.now!.me, s.me) >= FAR;
}

/** Get out of here by magic. False if that is not possible, or did not work. */
export async function teleportAway(player: Player): Promise<boolean> {
  const spell = readyTeleport(player.now!);
  return spell !== null && teleportBy(player, spell);
}
