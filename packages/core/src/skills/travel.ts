import type { Tile } from '@harness/protocol';
import { threats, toAvoid } from '../threats.ts';
import { distance, findPlace, roadTo } from '../facts.ts';
import { doorTowards } from '../tutorial.ts';
import { blocked, done, type Ctx, type Skill, type SkillEnd } from './skill.ts';

const LOOK = 'Look again.';
/** Each door is tried this often on one journey. */
const DOOR_TRIES = 2;
/** Points on the road are only passed by. */
const NEAR_ROAD = 8;
/** With danger in view, choose the way again this often. */
const LOOK_TICKS = 4;
/** An attacker makes the character turn round, and the way has to be taken again. */
const HELD_UP = 40;

/** Walk to a place on the same floor, along the roads if it is far, opening doors on the way. */
export async function travelTo(
  ctx: Ctx,
  goal: Tile & { name: string; level?: number },
  within = 4,
): Promise<SkillEnd> {
  const { hurry, goal: before } = ctx;
  ctx.hurry = true;
  ctx.goal = goal;
  try {
    return await go(ctx, goal, within);
  } finally {
    ctx.hurry = hurry;
    ctx.goal = before;
  }
}

async function go(
  ctx: Ctx,
  goal: Tile & { name: string; level?: number },
  within: number,
): Promise<SkillEnd> {
  const { player } = ctx;
  const { me } = await player.state();
  if (me.level !== (goal.level ?? 0)) {
    return blocked(`${goal.name} is on another floor. Use a ladder or stairs first.`);
  }
  const way = [me, ...roadTo(me, goal), goal];
  const lengths = way.slice(1).map((t, i) => distance(way[i]!, t));
  const total = Math.max(
    1,
    lengths.reduce((a, b) => a + b),
  );
  let walked = 0;
  for (const [i, stop] of way.slice(1).entries()) {
    const last = i === lengths.length - 1;
    const report = (left: number) =>
      ctx.progress((walked + Math.max(0, lengths[i]! - left)) / total, `Walking to ${goal.name}`);
    const end = await walkTo(ctx, stop, last ? within : NEAR_ROAD, report);
    // A point on the road that cannot be reached is no reason to give up.
    if (end !== null && last) {
      const at = player.now!.me;
      return blocked(
        `No way found from ${at.x},${at.z} to ${goal.name}, ${distance(at, goal)} tiles away. ${end}`,
      );
    }
    walked += lengths[i]!;
  }
  return done(`Arrived at ${goal.name}.`);
}

/** Returns why it did not get there, or null if it did. */
async function walkTo(
  ctx: Ctx,
  goal: Tile,
  within: number,
  report: (left: number) => void,
): Promise<string | null> {
  const { player } = ctx;
  const doors = new Map<string, number>();
  let failures = 0;
  let heldUp = 0;
  let s = player.now!;
  while (distance(s.me, goal) > within) {
    report(distance(s.me, goal));
    const before = player.now!.me;
    const known = new Set(threats(s).map((n) => n.id));
    const avoid = toAvoid(s);
    const from = s.tick;
    const walked = await player.do(
      { do: 'walk', x: goal.x, z: goal.z, near: true, ...(avoid.length > 0 && { avoid }) },
      // Go on before standing still, so that the walk does not pause at every stretch.
      (now) => {
        report(distance(now.me, goal));
        if (distance(now.me, goal) <= within) return 'Arrived.';
        const seen = threats(now);
        if (seen.some((n) => !known.has(n.id))) return LOOK;
        const ticks = now.tick - from;
        if (seen.length > 0 && ticks >= LOOK_TICKS) return LOOK;
        const attacker = now.npcs.find((n) => n.target === 'me' && n.id === now.me.target);
        return attacker && attacker.level > 0 && ticks >= 2 ? LOOK : null;
      },
    );
    s = player.now!;
    if (distance(before, s.me) > 0) {
      failures = 0;
      continue;
    }
    if (walked.reason === LOOK && s.npcs.some((n) => n.target === 'me') && heldUp++ < HELD_UP) {
      continue;
    }
    const open = {
      ...s,
      scenery: s.scenery.filter((l) => (doors.get(`${l.x},${l.z}`) ?? 0) < DOOR_TRIES),
    };
    const door = doorTowards(open, goal);
    const target =
      door && s.scenery.find((l) => door.act.do === 'interact' && l.id === door.act.target);
    if (door && target) {
      const key = `${target.x},${target.z}`;
      doors.set(key, (doors.get(key) ?? 0) + 1);
      await player.do(door.act);
      s = player.now!;
      continue;
    }
    if (++failures >= 2) return walked.reason || 'The way is blocked.';
  }
  return null;
}

export const travel: Skill<{ place: string }> = {
  check: (s, { place }) => (findPlace(place, s.me) ? null : `Unknown place "${place}".`),
  run: async (ctx, { place }) => travelTo(ctx, findPlace(place, (await ctx.player.state()).me)!),
};
