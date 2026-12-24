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

/** Weigh what was lost at a death against the way there and whoever may still be there. */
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
  const route = world.route(s.me, death, traveller(s));
  if (!route) return { fetch: false, why: 'there is no way back there' };
  const ticks = msLeft / TICK_MS;
  const reach = Math.min(ticks, RUN_TICKS) + ticks;
  if (route.steps.length > reach)
    return { fetch: false, why: 'it is too far to get there in time' };

  let worth = 0;
  for (const [name, count] of Object.entries(lost)) {
    worth += (world.value(name) ?? LITTLE) * count;
    if (isTool(name) && !bank?.[name] && !s.inventory.some((i) => i.name === name)) worth += TOOL;
  }
  const risky = death.by !== null && isStrong(s, death.by);
  const least = risky ? RISKY : LITTLE;
  if (worth >= least) return { fetch: true, why: '' };
  const danger = risky
    ? `, and ${death.by!.name}, level ${death.by!.level}, may still be there`
    : '';
  return { fetch: false, why: `it is worth only about ${worth} coins${danger}` };
}
