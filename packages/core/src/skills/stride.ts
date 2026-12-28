import type { Snapshot, Tile } from '@harness/protocol';
import type { Outcome } from '../player.ts';
import { inTheWay, isAttacker, toAvoid } from '../threats.ts';
import type { Ctx } from './skill.ts';

export const LOOK = 'Look again.';
/** With danger in view, choose the way again this often. */
const LOOK_TICKS = 4;

/** Walk towards a tile until `enough`, or until danger makes it worth choosing the way again. */
export function stride(
  { player }: Ctx,
  goal: Tile,
  enough: (s: Snapshot) => boolean,
  dodges = true,
  /** Tiles that nobody gets through, which the map does not show. */
  blocked: Tile[] = [],
): Promise<Outcome> {
  const s = player.now!;
  const watch = (now: Snapshot) => (dodges ? inTheWay(now) : []);
  const before = watch(s);
  const known = new Set(before.map((n) => n.id));
  const avoid = [...toAvoid(before), ...blocked.map(({ x, z }) => ({ x, z, radius: 0 }))];
  return player.do(
    { do: 'walk', x: goal.x, z: goal.z, near: true, ...(avoid.length > 0 && { avoid }) },
    // Go on before standing still, so that the walk does not pause at every stretch.
    (now) => {
      if (enough(now)) return 'Arrived.';
      const seen = watch(now);
      if (seen.some((n) => !known.has(n.id))) return LOOK;
      const ticks = now.tick - s.tick;
      if (seen.length > 0 && ticks >= LOOK_TICKS) return LOOK;
      const attacker = now.npcs.find((n) => isAttacker(n) && n.id === now.me.target);
      return attacker && ticks >= 2 ? LOOK : null;
    },
  );
}

/** An attacker holds the character up, which is no fault of the way. */
export const isHeldUp = (walked: Outcome, s: Snapshot) =>
  walked.reason === LOOK && s.npcs.some((n) => n.target === 'me');
