import type { Snapshot } from '@harness/protocol';
import type { Ctx } from './skill.ts';

const TOO_LOW = /\b([A-Z][a-z]+) level of (?:at least )?(\d+)/;
/** The game gives a point of a skill back this often, or a little later. */
const POINT_TICKS = 110;

export const lastMessage = (s: Snapshot) => s.messages.at(-1)?.seq ?? 0;

/**
 * Wait until a skill is back, when the game has just refused something for want of its points.
 * Returns whether it is worth another try.
 */
export async function regain(ctx: Ctx, since: number): Promise<boolean> {
  const { player, patient } = ctx;
  const [, name = '', needed = 0] =
    player
      .now!.messages.filter((m) => m.seq > since)
      .map((m) => TOO_LOW.exec(m.text))
      .find((found) => found) ?? [];
  const skill = () => player.now!.stats[name.toLowerCase()];
  const lacks = () => Number(needed) - (skill()?.now ?? Infinity);
  // The points for prayers never come back by themselves.
  if (name === 'Prayer' || lacks() <= 0 || skill()!.level < Number(needed)) return false;
  ctx.patient = true;
  try {
    for (let i = lacks() * POINT_TICKS; i > 0 && lacks() > 0; i--) await player.next();
  } finally {
    ctx.patient = patient;
  }
  return true;
}
