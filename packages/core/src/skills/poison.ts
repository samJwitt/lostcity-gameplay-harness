import type { GameEvent, ItemSlot, Snapshot } from '@harness/protocol';
import type { Player } from '../player.ts';
import { words } from './skill.ts';

/** Poison hurts every 30 ticks, less and less. After two times without, it is over. */
const OVER_TICKS = 70;
const POISONED = /^you have been poisoned/i;

const cures = [/^antipoison\b/i, /^super ?antipoison\b/i, /^strange fruit$/i];
export const cureIn = (s: Snapshot): ItemSlot | undefined =>
  cures.map((name) => s.inventory.find((i) => name.test(i.name))).find((i) => i !== undefined);

/** Take note of poison, and take something against it. Returns true if it did. */
export async function treatPoison(
  player: Player,
  s: Snapshot,
  news: GameEvent[],
): Promise<boolean> {
  const hurt = news.some((e) => e.type === 'hp' && e.to < e.from);
  if (words(news).some((t) => POISONED.test(t)) || (player.poisoned !== null && hurt)) {
    player.poisoned = s.tick;
  }
  if (player.poisoned === null) return false;
  if (s.tick - player.poisoned > OVER_TICKS || s.tick < player.poisoned) player.poisoned = null;
  const cure = cureIn(s);
  if (!cure || s.window || player.poisoned === null) return false;
  const option = cure.options.find((o) => /^(drink|eat)$/i.test(o));
  if (!option) return false;
  player.poisoned = null;
  // Whoever is attacked meanwhile fights on, and would not come to rest.
  const isIt = (i: ItemSlot) => i.id === cure.id && i.name === cure.name;
  await player.do({ do: 'interact', target: cure.id, option }, ({ inventory }) =>
    inventory.some(isIt) ? null : 'Taken.',
  );
  return true;
}
