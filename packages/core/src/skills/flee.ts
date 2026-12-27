import { inWilderness, type Snapshot, type Tile } from '@harness/protocol';
import { distance } from '../facts.ts';
import type { Player } from '../player.ts';
import { health, isAttacker, isPest, threats, toAvoid } from '../threats.ts';
import { traveller } from '../whereabouts.ts';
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
/** Whoever has got no farther than this in so many looks runs to and fro. */
const LOOKS = 4;
const HEADWAY = 6;
/** Time enough to run right past somebody and on. */
const PAST_TICKS = 2 * TILES;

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
 * Where to run past those from a random event, who do not come far. A blow on the way costs less
 * than to stay. Only where the map knows a way to, if there is a map, because what looks open may
 * be behind water.
 */
function past({ now, world }: Player, goal: Tile | null, tried: Tile[]): Tile | null {
  const s = now!;
  const { level } = s.me;
  const who = traveller(s);
  const all = ways(s, goal)
    .filter((to) => tried.every((t) => distance(t, to) > HEADWAY))
    .filter((to) => !world || world.reaches(s.me, { ...to, level }, who));
  return all[0] ?? null;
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
  let been: Tile[] = [];
  const tried: Tile[] = [];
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
    been = [...been, { x: s.me.x, z: s.me.z }].slice(-LOOKS - 1);
    const isToAndFro = been.length > LOOKS && been.every((at) => distance(at, s.me) < HEADWAY);
    if (isToAndFro && near.every(isPest)) {
      const to = past(player, goal, tried);
      if (to) {
        tried.push(to);
        await player.do({ do: 'walk', ...to, near: true }, (now) =>
          now.tick - s.tick >= PAST_TICKS || !now.npcs.some(isAttacker) ? 'Look again.' : null,
        );
        farthest = Math.max(farthest, distance(from, player.now!.me));
        // Otherwise it was no way out, and another is next.
        if (distance(player.now!.me, s.me) >= HEADWAY) been = [];
        continue;
      }
    }
    const all = ways(s, goal);
    const isShutIn =
      farthest < CORNER_TILES && (s.tick - start >= CORNER_TICKS || failed >= all.length);
    if (attacked && isHurt && isShutIn && !near.every(isPest)) return false;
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
