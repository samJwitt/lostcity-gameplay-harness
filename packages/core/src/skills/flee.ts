import { inWilderness, type Snapshot, type Tile } from '@harness/protocol';
import { distance } from '../facts.ts';
import type { Player } from '../player.ts';
import { health, isAttacker, threats, toAvoid } from '../threats.ts';
import { couldRun, turnRunOn } from './skill.ts';
import { teleportAway } from './teleport.ts';

const TILES = 14;
const DIRECTIONS = 16;
/** Far enough from everyone who might attack. */
const CLEAR = 12;
const LONGEST_TICKS = 60;
/** Choose the way again this often, because everyone moves. */
const LOOK_TICKS = 3;
const EAT_TICKS = 3;
/** Below this and without food, runes are well spent. */
const TELEPORT_BELOW = 0.4;
const TELEPORT_TRIES = 2;
/** Whoever is attacked and is still this near to where it began to run after so long is shut in. */
const CORNER_TICKS = 12;
const CORNER_TILES = 6;

/** How much room a straight run to a tile leaves to those who might attack. */
function room(s: Snapshot, to: Tile): number {
  const { x, z } = s.me;
  const all = threats(s).map((n) => {
    // The start is the same for all ways, so only the later parts count.
    const parts = [0.4, 0.7, 1].map((f) =>
      distance(n, { x: x + (to.x - x) * f, z: z + (to.z - z) * f }),
    );
    return Math.min(...parts);
  });
  return Math.min(CLEAR, ...all);
}

/** Tiles all around, those with the most room first, and of those the ones nearest the goal. */
function ways(s: Snapshot, goal: Tile | null): Tile[] {
  return Array.from({ length: DIRECTIONS }, (_, i) => {
    const angle = (i / DIRECTIONS) * 2 * Math.PI;
    return {
      x: Math.round(s.me.x + Math.cos(angle) * TILES),
      z: Math.round(s.me.z + Math.sin(angle) * TILES),
    };
  })
    .filter((to) => !inWilderness(to) || inWilderness(s.me))
    .map((to) => ({ to, room: room(s, to), left: goal ? distance(to, goal) : 0 }))
    .sort((a, b) => b.room - a.room || a.left - b.left)
    .map(({ to }) => to);
}

/**
 * Get away from everyone who attacks or might, eating on the way. Not into someone else. False if
 * there is no way out: the character runs to and fro, and is hurt all the while.
 */
export async function flee(player: Player, goal: Tile | null): Promise<boolean> {
  const { tick: start, me: from } = player.now!;
  let farthest = 0;
  let isHurt = false;
  let ateAt = -Infinity;
  let failed = 0;
  let casts = 0;
  if (couldRun(player.now!)) await turnRunOn(player);
  while (player.now!.tick - start < LONGEST_TICKS) {
    const s = player.now!;
    // Several weak ones together may be too much, though none of them is a threat by itself.
    const near = [
      ...threats(s).filter((n) => distance(n, s.me) <= 3),
      ...s.npcs.filter(isAttacker),
    ];
    if (near.length === 0) return true;
    const food = s.inventory.find(player.isMeal);
    if (food && health(s) < 0.5 && s.tick - ateAt >= EAT_TICKS) {
      ateAt = s.tick;
      await player.send({ do: 'interact', target: food.id, option: 'Eat' });
    }
    const attacked = near.some((n) => n.target === 'me');
    if (!food && attacked && health(s) < TELEPORT_BELOW && casts++ < TELEPORT_TRIES) {
      if (await teleportAway(player)) return true;
    }
    const all = ways(s, goal);
    const isShutIn =
      farthest < CORNER_TILES && (s.tick - start >= CORNER_TICKS || failed >= all.length);
    if (attacked && isHurt && isShutIn) return false;
    const to = all[failed % all.length]!;
    await player.do({ do: 'walk', ...to, near: true, avoid: toAvoid(threats(s)) }, (now) =>
      now.tick - s.tick >= LOOK_TICKS ? 'Look again.' : null,
    );
    const { me } = player.now!;
    failed = me.x === s.me.x && me.z === s.me.z ? failed + 1 : 0;
    farthest = Math.max(farthest, distance(from, me));
    isHurt ||= health(player.now!) < health(s);
  }
  // Round and round in a wider place is no way out either.
  return farthest >= TILES || !isHurt || !player.now!.npcs.some(isAttacker);
}
