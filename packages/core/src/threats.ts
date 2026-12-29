import type { NpcSeen, Snapshot, World } from '@harness/protocol';
import { describeBlows, describeMeans } from './arms.ts';
import { distance } from './facts.ts';
import { isKind } from './random-events.ts';

/**
 * Creatures that attack first, and from how many tiles away, taken from the pinned content for
 * the area that the known places cover. Any other leaves the character alone until it is hit.
 * `always`: also attacks characters of more than twice its level.
 */
const hunters: World['hunters'] = {
  'Jail guard': { range: 5, always: true },
  Bear: { range: 1 },
  'Dark wizard': { range: 5 },
  Skeleton: { range: 1 },
  Scorpion: { range: 2 },
  Mugger: { range: 5 },
  Highwayman: { range: 5 },
  'Giant rat': { range: 1 },
  'Giant spider': { range: 1 },
};
/** Take over what the knowledge pack knows about the whole world. */
export function learnHunters(known: World['hunters']): void {
  Object.assign(hunters, known);
}
/** The hardest that anyone hits, by name and level. */
const blows: World['hits'] = {};
export function learnHits(known: World['hits']): void {
  Object.assign(blows, known);
}
const hitOf = (s: Snapshot, { name, level }: NpcSeen): number | undefined => {
  const isShielded = s.worn.some((w) => w.name === 'Dragonfire shield');
  const shielded = isShielded ? hunters[name]?.shielded?.[level] : undefined;
  return shielded ?? blows[name]?.[level] ?? hunters[name]?.hits?.[level];
};

/** What it would have taken to beat somebody, for whoever had to give up. Empty if it is not known. */
export function describeFoe(
  world: World | null,
  s: Snapshot,
  { name, level, health: left }: NpcSeen,
): string {
  const foe = world?.foes[name]?.[level];
  if (!foe) return '';
  const { hitpoints, hit } = foe;
  const blows = describeBlows(world, s, name, level);
  const rest = left === null ? '' : `, of which about ${Math.ceil(left * hitpoints)} were left`;
  return ` ${name} has ${hitpoints} hitpoints${rest}, and hits up to ${hit}${describeMeans(world, name, level)}${blows && `; ${blows}`}.`;
}

/** What all who attack right now could take with their next blows, as far as is known. */
export const nextBlows = (s: Snapshot) =>
  s.npcs.filter(isAttacker).reduce((sum, n) => sum + (hitOf(s, n) ?? 0), 0);

/** Whoever is walked past gets to attack about this often before they are left behind. */
const PASSING_HITS = 3;
/** They wander about while the character walks past. */
const ROOM = 2;
/** Below this many hitpoints left, even a spider can kill. */
const FEW = 2;

export const health = (s: Snapshot) => {
  const hp = s.stats['hitpoints'];
  return hp && hp.level > 0 ? hp.now / hp.level : 1;
};
/** Too weak to work next to something that attacks. Food would be eaten by now. */
export const isWeak = (s: Snapshot) => health(s) < 0.5;
/** The next blows could be the end. */
export const nearlyDead = (s: Snapshot) =>
  (s.stats['hitpoints']?.now ?? 10) <= Math.max(FEW, nextBlows(s));

/** Attacks this character right now. Some have no level to show, but visitors cannot be fought. */
export const isAttacker = (n: NpcSeen) =>
  n.target === 'me' && n.health !== 0 && (n.level > 0 || n.options.includes('Attack'));

/** From a random event, such as a swarm or a rock golem. Hard to kill, but soon left behind. */
export const isPest = (n: NpcSeen) => isAttacker(n) && (n.level === 0 || isKind('guardian', n));

/** Far too strong for this character. */
export const isStrong = (s: Snapshot, { level }: { level: number }) =>
  level > s.me.combatLevel * 1.5 + 6;

const range = (n: NpcSeen) => (hunters[n.name]?.range ?? 1) + ROOM;

const attacks = (s: Snapshot, n: NpcSeen) => {
  if (isAttacker(n)) return true;
  if (n.level === 0 || n.health === 0) return false;
  const hunter = hunters[n.name];
  return hunter !== undefined && (hunter.always === true || s.me.combatLevel <= n.level * 2);
};

/** Whoever attacks this character or would, and is better kept away from. Nearest first. */
export const threats = (s: Snapshot): NpcSeen[] =>
  s.npcs
    .filter((n) => attacks(s, n) && (isPest(n) || isStrong(s, n) || isWeak(s)))
    .sort((a, b) => distance(a, s.me) - distance(b, s.me));

/**
 * Whether the character can walk right past, as even the hardest hits on the way would not
 * matter. Goes by what a creature can do, not by its level. To stay near it is another thing.
 */
export const isPassable = (s: Snapshot, n: NpcSeen): boolean => {
  const hit = hitOf(s, n);
  return hit !== undefined && !isPest(n) && (s.stats['hitpoints']?.now ?? 0) > PASSING_HITS * hit;
};

/** Whom to keep away from on the way somewhere. */
export const inTheWay = (s: Snapshot) => threats(s).filter((n) => !isPassable(s, n));

/** The places to walk round. */
export const toAvoid = (all: NpcSeen[]) => all.map((n) => ({ x: n.x, z: n.z, radius: range(n) }));

export const isSafe = (s: Snapshot, at: { x: number; z: number }) =>
  threats(s).every((n) => distance(n, at) > range(n));

const compass = ['east', 'north-east', 'north', 'north-west', 'west', 'south-west', 'south'];
export function direction(from: { x: number; z: number }, to: { x: number; z: number }): string {
  const turn = Math.round(Math.atan2(to.z - from.z, to.x - from.x) / (Math.PI / 4));
  return compass[(turn + 8) % 8] ?? 'south-east';
}

/** One line on each danger in view, such as "Bear lvl21, 6 tiles west". */
export const describeThreats = (s: Snapshot): string[] =>
  threats(s).map(
    (n) =>
      `${n.name}${n.level > 0 ? ` lvl${n.level}` : ''}, ${distance(n, s.me)} tiles ${direction(s.me, n)}${n.target === 'me' ? ', attacking' : ''}`,
  );
