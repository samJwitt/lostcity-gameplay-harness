import type { Snapshot, World } from '@harness/protocol';
import { isTool } from '../facts.ts';
import type { Death } from '../player.ts';
import { isStrong } from '../threats.ts';
import { traveller } from '../whereabouts.ts';

/** A tool is worth more than its price to whoever needs it for work and has no other. */
const TOOL = 200;
/** Less than this in coins is not worth the walk. */
const LITTLE = 20;
/** Whoever killed the character may do it again, so this has to be worth more. */
const RISKY = 300;
const TICK_MS = 600;
/** Full energy lasts for about this many ticks of running. */
const RUN_TICKS = 140;

export interface Verdict {
  fetch: boolean;
  why: string;
}

export interface Appraisal {
  /** In coins, by the game's own list. */
  coins: number;
  /** Tools of which there is no other in the bag or the bank. */
  onlyTools: string[];
  /** Whoever killed the character may do it again. */
  risky: boolean;
  /** How long the way there takes, or null if there is none or it is not known. */
  wayMs: number | null;
}

/** What was lost at a death, and what it takes to get it back. */
export function appraise(
  s: Snapshot,
  death: Death,
  lost: Record<string, number>,
  bank: Record<string, number> | null,
  world: World | null,
): Appraisal {
  const steps = world?.route(s.me, death, traveller(s))?.steps.length;
  const ticks = steps === undefined ? 0 : Math.max(steps / 2, steps - RUN_TICKS);
  const names = Object.entries(lost);
  return {
    coins: names.reduce((n, [name, count]) => n + (world?.value(name) ?? LITTLE) * count, 0),
    onlyTools: names
      .map(([name]) => name)
      .filter((n) => isTool(n) && !bank?.[n] && !s.inventory.some((i) => i.name === n)),
    risky: death.by !== null && isStrong(s, death.by),
    wayMs: steps === undefined ? null : ticks * TICK_MS,
  };
}

/**
 * Weigh what was lost at a death against the way there and whoever may still be there. Only for
 * when there is no model to decide it: what was lost does not wait.
 */
export function weigh(
  s: Snapshot,
  death: Death,
  lost: Record<string, number>,
  bank: Record<string, number> | null,
  world: World | null,
  msLeft: number,
): Verdict {
  if (msLeft <= 0) return { fetch: false, why: 'it is too late' };
  // Without knowing what things are worth, or where the way goes, trying is better.
  if (!world) return { fetch: true, why: '' };
  const { coins, onlyTools, risky, wayMs } = appraise(s, death, lost, bank, world);
  if (wayMs === null) return { fetch: false, why: 'there is no way back there' };
  if (wayMs > msLeft) return { fetch: false, why: 'it is too far to get there in time' };
  const worth = coins + TOOL * onlyTools.length;
  const least = risky ? RISKY : LITTLE;
  if (worth >= least) return { fetch: true, why: '' };
  const danger = risky
    ? `, and ${death.by!.name}, level ${death.by!.level}, may still be there`
    : '';
  return { fetch: false, why: `it is worth only about ${worth} coins${danger}` };
}
