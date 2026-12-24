import type { Tile } from '@harness/protocol';
import { distance, findPlace, roadTo } from '../facts.ts';
import { doorTowards } from '../tutorial.ts';
import { blocked, done, type Ctx, type Skill, type SkillEnd } from './skill.ts';

/** The game variable that the walk and run buttons set. */
const RUN = 173;
const RUN_FROM_ENERGY = 40;
/** Each door is tried this often on one journey. */
const DOOR_TRIES = 2;
/** Points on the road are only passed by. */
const NEAR_ROAD = 8;

/** Turn running on when there is energy for it. Not worth a word if it fails. */
async function run({ player }: Ctx): Promise<void> {
  const s = await player.state();
  if (s.me.running || s.me.energy < RUN_FROM_ENERGY || !s.openTabs.includes('controls')) return;
  await player.send({ do: 'tab', tab: 'controls' });
  await player.next();
  const button = player.now!.side?.buttons.find(
    (b) => b.sets?.variable === RUN && b.sets.value === 1,
  );
  if (button) await player.send({ do: 'press', component: button.component });
  await player.next();
}

/** Walk to a place on the same floor, along the roads if it is far, opening doors on the way. */
export async function travelTo(
  ctx: Ctx,
  goal: Tile & { name: string; level?: number },
  within = 4,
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
  let s = player.now!;
  while (distance(s.me, goal) > within) {
    report(distance(s.me, goal));
    if (distance(s.me, goal) > 20) await run(ctx);
    const before = player.now!.me;
    const walked = await player.do(
      { do: 'walk', x: goal.x, z: goal.z, near: true },
      // Go on before standing still, so that the walk does not pause at every stretch.
      (now) => {
        report(distance(now.me, goal));
        return distance(now.me, goal) <= within ? 'Arrived.' : null;
      },
    );
    s = player.now!;
    if (distance(before, s.me) > 0) {
      failures = 0;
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
