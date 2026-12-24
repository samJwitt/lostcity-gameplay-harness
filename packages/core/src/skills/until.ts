import type { Snapshot, Stat } from '@harness/protocol';

/** When a long skill ends: at whichever comes first. Null means that it does not matter. */
export interface UntilArgs {
  count: number | null;
  level: number | null;
  minutes: number | null;
}

/** Without any condition, stop after this long, so that something else gets a turn. */
const DEFAULT_MINUTES = 15;

/** Experience needed for a level. */
export function xpForLevel(level: number): number {
  let points = 0;
  for (let l = 1; l < level; l++) points += Math.floor(l + 300 * 2 ** (l / 7));
  return Math.floor(points / 4);
}

const HIGHEST = 99;

/** Experience left to the next level, and how much of the way there is done. */
export function toNextLevel({ level, xp }: Stat): { xp: number; share: number } | null {
  if (level >= HIGHEST) return null;
  const [from, to] = [xpForLevel(level), xpForLevel(level + 1)];
  return {
    xp: Math.max(0, to - xp),
    share: Math.min(1, Math.max(0, (xp - from) / (to - from))),
  };
}

export interface Tally {
  share: number;
  /** Why it is over, or null. */
  over: string | null;
}

export function tally(
  until: UntilArgs,
  skill: string,
  start: { s: Snapshot; at: number },
  now: { s: Snapshot; at: number; count: number },
): Tally {
  const minutes = (now.at - start.at) / 60_000;
  const nothing = until.count === null && until.level === null && until.minutes === null;
  const limit = until.minutes ?? (nothing ? DEFAULT_MINUTES : null);
  const shares = [0];
  if (limit !== null) {
    if (minutes >= limit) return { share: 1, over: `${limit} minutes have passed.` };
    shares.push(minutes / limit);
  }
  if (until.count !== null) {
    if (now.count >= until.count) return { share: 1, over: `Got ${now.count}.` };
    shares.push(now.count / until.count);
  }
  if (until.level !== null) {
    const stat = now.s.stats[skill];
    if (stat && stat.level >= until.level) {
      return { share: 1, over: `Reached level ${stat.level} ${skill}.` };
    }
    const from = start.s.stats[skill]?.xp ?? 0;
    const to = xpForLevel(until.level);
    if (stat && to > from) shares.push((stat.xp - from) / (to - from));
  }
  return { share: Math.min(1, Math.max(...shares)), over: null };
}
