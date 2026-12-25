import { inWilderness, type Tile } from '@harness/protocol';
import { distance, roadTo } from '../facts.ts';
import { doorTowards } from '../tutorial.ts';
import { locate } from '../whereabouts.ts';
import { followRoute } from './route.ts';
import { blocked, done, type Ctx, type Skill, type SkillEnd } from './skill.ts';
import { isHeldUp, stride } from './stride.ts';
import { teleportBy, teleportTowards } from './teleport.ts';

/** Each door is tried this often on one journey. */
const DOOR_TRIES = 2;
/** Points on the road are only passed by. */
const NEAR_ROAD = 8;
/** An attacker makes the character turn round, and the way has to be taken again. */
const HELD_UP = 40;

/** A place this near may be tried without a known way. */
const WORTH_TRYING = 40;

/** Go to a place by the best way that is known, whatever is in between. */
export async function travelTo(
  ctx: Ctx,
  goal: Tile & { name: string; level?: number },
  within = 4,
): Promise<SkillEnd> {
  if (inWilderness(goal) && !ctx.player.mayEnterWilderness) {
    return blocked(
      `${goal.name} is in the Wilderness, where only an objective that names it leads.`,
    );
  }
  const { hurry, goal: before } = ctx;
  ctx.hurry = true;
  ctx.goal = goal;
  try {
    const { world } = ctx.player;
    if (!world) return await go(ctx, goal, within);
    const spot = { ...goal, level: goal.level ?? 0 };
    const end = await followRoute(ctx, world, spot, within);
    if (end) return end;
    const { me } = ctx.player.now!;
    if (me.level === spot.level && distance(me, spot) <= WORTH_TRYING) {
      return await go(ctx, goal, within);
    }
    return blocked(`No way is known from ${me.x},${me.z},${me.level} to ${goal.name}.`);
  } finally {
    ctx.hurry = hurry;
    ctx.goal = before;
  }
}

/** Without the knowledge pack: on one floor, along the roads if it is far. */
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
    const walked = await stride(ctx, goal, (now) => {
      report(distance(now.me, goal));
      return distance(now.me, goal) <= within;
    });
    s = player.now!;
    if (distance(before, s.me) > 0) {
      failures = 0;
      continue;
    }
    if (isHeldUp(walked, s) && heldUp++ < HELD_UP) continue;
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

/** How long so many ticks take. */
const minutes = (ticks: number) => `about ${Math.max(1, Math.round((ticks * 0.6) / 60))} min`;

export const travel: Skill<{ place: string; teleport?: boolean }> = {
  check: (s, { place }, world) => (locate(world, s, place) ? null : `Unknown place "${place}".`),
  run: async (ctx, { place, teleport }) => {
    const { player } = ctx;
    const goal = locate(player.world, await player.state(), place)!;
    const spot = { x: goal.x, z: goal.z, level: goal.level ?? 0 };
    const quicker = player.world && teleportTowards(player.world, player.now!, spot);
    let told = '';
    if (quicker && teleport) {
      const worked = await teleportBy(player, quicker.spell);
      told = worked ? ` Used ${quicker.spell}.` : ` ${quicker.spell} did not work.`;
    } else if (quicker) {
      told = ` ${quicker.spell} would have saved ${minutes(quicker.saves)}; there are runes for it.`;
    }
    // A known way ends where someone can stand, so go all the way.
    const end = await travelTo(ctx, goal, player.world ? 1 : 4);
    return { ...end, reason: `${end.reason}${told}` };
  },
};
