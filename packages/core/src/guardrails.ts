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
  if (action.do !== 'interact' || !GETS_RID.test(action.option)) return null;
  const slot = [...s.inventory, ...(s.side?.items ?? [])].find((i) => i.id === action.target);
  if (!slot) return null;
  const others = s.inventory.some((i) => i.name === slot.name && i.id !== slot.id);
  const kept =
    slot.name === 'Coins' ||
    (isTool(slot.name) && !others) ||
    (world?.value(slot.name) ?? 0) >= PRECIOUS;
  return kept ? `${slot.name} is kept. It is a tool or worth much, so put it in the bank.` : null;
}
