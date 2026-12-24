import { distance } from '../facts.ts';
import type { Player } from '../player.ts';
import { bankNear } from '../whereabouts.ts';
import { flee } from './flee.ts';
import { runSkill } from './runner.ts';

/** This near to a bank, there is no need to go on. */
const AT_BANK = 12;

/** Go to where the character can be left alone: the nearest bank, or at least away from trouble. */
export async function retreat(player: Player): Promise<void> {
  const s = await player.state();
  // Tutorial Island is safe, and has no way out.
  if (s.tutorial) return;
  const bank = bankNear(player.world, s);
  if (s.me.level !== bank.level || distance(s.me, bank) > AT_BANK) {
    await runSkill(player, 'travel', { place: 'bank' });
  }
  // Logging out is refused for a while after a fight.
  await flee(player, null);
}
