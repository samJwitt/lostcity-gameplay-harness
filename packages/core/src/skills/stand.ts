import type { Snapshot } from '@harness/protocol';
import { distance } from '../facts.ts';
import type { Player } from '../player.ts';
import { health, isAttacker } from '../threats.ts';
import { canPray, isPraying, pray, stopPraying } from './prayer.ts';

/** Nobody who is farther away than this is fought back. */
const AROUND = 10;
const EAT_BELOW = 0.5;
const EAT_TICKS = 3;
/** After so many attacks without effect there is no use in going on. */
const VAIN_TRIES = 3;
/** Then whoever wants the skill to stop has a say, before it goes on. */
const ROUND_TICKS = 50;

/** The prayers that may help, the likeliest first: whoever is next to the character strikes it. */
export function protections(s: Snapshot): string[] {
  const all = ['Missiles', 'Magic'].map((kind) => `Protect from ${kind}`);
  const melee = 'Protect from Melee';
  const isNear = attackers(s).some((n) => distance(n, s.me) <= 1);
  return isNear ? [melee, ...all] : [...all, melee];
}

const attackers = (s: Snapshot) =>
  s.npcs
    .filter((n) => isAttacker(n) && distance(n, s.me) <= AROUND)
    .sort((a, b) => distance(a, s.me) - distance(b, s.me));

/**
 * Fight back for a while where there is no way out, with food and a prayer if there are any, or
 * until nobody attacks any more. False if the character cannot get at them, or does not hurt them.
 */
export async function stand(player: Player): Promise<boolean> {
  const learned = () => Object.values(player.now!.stats).reduce((n, stat) => n + stat.xp, 0);
  const hitpoints = (s: Snapshot) => s.stats['hitpoints']?.now ?? 0;
  const prayers = protections(player.now!);
  const start = player.now!.tick;
  let ateAt = -Infinity;
  let vain = 0;
  for (;;) {
    const s = player.now!;
    const all = attackers(s);
    if (all.length === 0) {
      await stopPraying(player);
      return true;
    }
    if (s.tick - start >= ROUND_TICKS) return true;
    const ward = prayers.find((name) => canPray(player, name));
    if (ward) await pray(player, [ward]);
    const foe = all.find((n) => n.options.includes('Attack') && n.steps !== null);
    if (!foe || vain >= VAIN_TRIES) return false;
    const isHungry = (now: Snapshot) =>
      health(now) < EAT_BELOW && now.tick - ateAt >= EAT_TICKS && now.inventory.some(player.isMeal);
    const food = player.now!.inventory.find(player.isMeal);
    if (food && isHungry(player.now!)) {
      ateAt = player.now!.tick;
      await player.send({ do: 'interact', target: food.id, option: 'Eat' });
    }
    const before = learned();
    let left = hitpoints(player.now!);
    let isEating = false;
    await player.do({ do: 'interact', target: foe.id, option: 'Attack' }, (now) => {
      const it = now.npcs.find((n) => n.id === foe.id);
      if (!it || it.health === 0) return 'It is dead.';
      const isHurt = hitpoints(now) < left;
      left = hitpoints(now);
      if (isHurt && ward && isPraying(player, ward)) {
        prayers.splice(prayers.indexOf(ward), 1);
        return 'That prayer does not help.';
      }
      isEating = isHungry(now);
      if (isEating) return 'Hurt.';
      return now.tick - start >= ROUND_TICKS ? 'Look again.' : null;
    });
    if (learned() > before) vain = 0;
    else if (!isEating) vain++;
  }
}
