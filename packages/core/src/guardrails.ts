import { unnoted } from '@harness/protocol';
import type { Action, Snapshot, World } from '@harness/protocol';
import { isTool } from './facts.ts';

/** In coins. Whatever costs as much is not thrown away. */
const PRECIOUS = 1000;
const GETS_RID = /^(drop|destroy|sell\b.*)$/i;

/**
 * Why something must not be done, whoever asks for it, or null if it may. The last one of a tool
 * is kept, and everything that is worth much.
 */
export function forbidden(action: Action, s: Snapshot, world: World | null): string | null {
  if (action.do === 'cast' && /alchemy/i.test(action.spell)) {
    const { name } = s.inventory.find((i) => i.id === action.target) ?? { name: '' };
    const isLast = s.inventory.filter((i) => i.name === name).length <= 1;
    return isTool(name) && isLast
      ? `${name} is kept, because it is the only one in the bag.`
      : null;
  }
  if (action.do !== 'interact' || !GETS_RID.test(action.option)) return null;
  const slot = [...s.inventory, ...(s.side?.items ?? [])].find((i) => i.id === action.target);
  if (!slot) return null;
  // Shops show the bag again beside their own window, with other IDs.
  const name = unnoted(slot.name);
  const held = s.inventory.reduce((n, i) => n + (unnoted(i.name) === name ? i.count : 0), 0);
  const gone = Number(/\d+$/.exec(action.option)?.[0] ?? 1);
  const kept =
    slot.name === 'Coins' ||
    (isTool(name) && held <= gone) ||
    (world?.value(name) ?? 0) >= PRECIOUS;
  return kept ? `${slot.name} is kept. It is a tool or worth much, so put it in the bank.` : null;
}
