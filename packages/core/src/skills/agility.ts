import { inWilderness } from '@harness/protocol';
import type { Course, Obstacle, Scenery, Snapshot, Spot } from '@harness/protocol';
import { distance } from '../facts.ts';
import { describeFood } from '../food.ts';
import { DISTURBED, type Player } from '../player.ts';
import { findCourse, namesOf } from '../methods.ts';
import { recover } from './fight.ts';
import { blocked, done, words, type Ctx, type Skill, type SkillEnd } from './skill.ts';
import { travelTo } from './travel.ts';
import { tally, type UntilArgs } from './until.ts';

export interface AgilityArgs {
  course: string;
  /** Counts laps. */
  until: UntilArgs;
}

const NO_PACK = 'No course is known yet, because the knowledge pack is being built.';
/** An obstacle is where it should be, or at most so far from there, if it is a wide one. */
const WIDE = 4;
/** Falls and other failures at one obstacle in a row. Some fail every third time. */
const MOST_FAILURES = 12;
/** The experience comes when the character is on the other side, a moment after it has stopped. */
const LATE_TICKS = 12;
/** Another fall must leave the character alive. */
const SPARE = 1.5;

/** An obstacle that can be used from where the character stands. */
const inReach = (s: Snapshot, o: Obstacle): Scenery | undefined =>
  s.me.level === o.from.level
    ? s.scenery
        .filter((e) => o.kinds.includes(e.kind) && e.steps !== null && distance(e, o.at) <= WIDE)
        .sort((a, b) => distance(a, o.from) - distance(b, o.from))[0]
    : undefined;

const xpOf = (player: Player) => player.now!.stats['agility']?.xp ?? 0;

/** Use an obstacle once. Returns what was said, and whether it is behind the character now. */
async function pass(
  { player }: Ctx,
  o: Obstacle,
  it: Scenery,
  isOver: () => boolean,
): Promise<{ ok: boolean; disturbed: boolean; said: string }> {
  const heard: string[] = [];
  const outcome = await player.do(
    { do: 'interact', target: it.id, option: o.option },
    (_, news) => {
      heard.push(...words(news));
      return isOver() ? 'Over.' : null;
    },
  );
  for (let i = 0; i < LATE_TICKS && !isOver(); i++) heard.push(...words(await player.next()));
  const said = [...heard, outcome.reason].filter(Boolean).join(' ');
  return { ok: isOver(), disturbed: outcome.reason === DISTURBED, said };
}

/** Get in by the gate or pipe that leads to the course. Returns why not, or null. */
async function enter(ctx: Ctx, course: Course): Promise<SkillEnd | null> {
  const { player } = ctx;
  const { world } = player;
  const isIn = (to: Obstacle) => {
    const way = world!.route(player.now!.me, to.from, {
      ...{ combat: 126, items: {}, levels: Object.fromEntries(agile(player.now!)) },
    });
    return way !== null && way.short === 0;
  };
  const [first] = course.obstacles;
  for (const [i, o] of course.entry.entries()) {
    const next = course.entry[i + 1] ?? first!;
    if (inReach(player.now!, first!) || isIn(next)) continue;
    let said = '';
    for (let tries = 0; tries < MOST_FAILURES; tries++) {
      if (!inReach(player.now!, o) || distance(player.now!.me, o.from) > 2) {
        const there = await travelTo(ctx, { ...o.from, name: `the ${o.name}` }, 1);
        if (there.status !== 'done') return there;
      }
      const it = inReach(player.now!, o);
      if (!it) return blocked(`There is no ${o.name} at ${o.at.x},${o.at.z}.`);
      ({ said } = await pass(ctx, o, it, () => isIn(next)));
      for (let n = 0; n < LATE_TICKS && player.now!.dialogue?.canContinue; n++) {
        said += ` ${player.now!.dialogue.text.join(' ')}`;
        await player.do({ do: 'continue' });
      }
      if (isIn(next)) break;
      if (course.needs && tries >= 1) break;
    }
    if (!isIn(next)) {
      const needs = course.needs ? ` It takes ${course.needs}.` : '';
      return blocked(`There is no way in to the ${course.name}: ${said.trim()}${needs}`);
    }
  }
  return null;
}
const agile = (s: Snapshot) => Object.entries(s.stats).map(([k, v]) => [k, v.now] as const);

/** Where in the lap to begin: with what is in reach, if the character is above the ground. */
function startOf(s: Snapshot, { obstacles }: Course): number {
  if (s.me.level === 0) return 0;
  return Math.max(
    0,
    obstacles.findIndex((o) => inReach(s, o)),
  );
}

async function run(ctx: Ctx, { course: name, until }: AgilityArgs): Promise<SkillEnd> {
  const { player } = ctx;
  const world = player.world!;
  const course = findCourse(world, name)!;
  const start = { s: await player.state(), at: Date.now() };
  const { obstacles } = course;
  const isNear = (at: Spot) => distance(start.s.me, at) <= 60 && start.s.me.level > 0;
  if (!isNear(obstacles[0]!.from)) {
    const [door] = course.entry;
    if (door && !inReach(start.s, door) && !inReach(start.s, obstacles[0]!)) {
      const there = await travelTo(ctx, { ...door.from, name: `the ${course.name}` }, 2);
      if (there.status !== 'done') return there;
    }
    const failed = await enter(ctx, course);
    if (failed) return failed;
  }

  let [laps, falls, failures] = [0, 0, 0];
  const first = xpOf(player);
  const result = () =>
    `${laps} laps of the ${course.name}, ${falls} falls, ${Math.round(xpOf(player) - first)} xp.`;
  for (let i = startOf(player.now!, course); ;) {
    const s = player.now!;
    const o = obstacles[i]!;
    const { share, over } = tally(until, 'agility', start, { s, at: Date.now(), count: laps });
    ctx.within = share;
    // A lap gives most of its experience at the end.
    if (over && (i === 0 || until.level !== null)) return done(`${over} ${result()}`);
    ctx.progress(share, `${course.name}: ${laps} laps so far`);

    const { now = 0, level = 1 } = s.stats['hitpoints'] ?? {};
    if (course.hurts > 0 && now <= Math.ceil(SPARE * course.hurts * level) + 1) {
      if (!(await recover(player))) {
        return {
          status: 'interrupted',
          reason: `${now} hitpoints left and nothing to eat, and a fall takes up to ${Math.ceil(course.hurts * level)}. ${result()} ${describeFood(world, s, player.bank)}.`,
        };
      }
      continue;
    }

    let it = inReach(s, o);
    if (!it || distance(s.me, o.from) > WIDE + 2) {
      const there = await travelTo(ctx, { ...o.from, name: `the ${o.name}` }, 1);
      if (there.status !== 'done' && course.entry.length > 0) {
        const failed = await enter(ctx, course);
        if (failed) return failed;
      } else if (there.status !== 'done') return there;
      it = inReach(player.now!, o);
    }
    if (!it) {
      if (++failures >= MOST_FAILURES) {
        return blocked(`The ${o.name} at ${o.at.x},${o.at.z} cannot be got at. ${result()}`);
      }
      await player.next();
      continue;
    }
    const before = xpOf(player);
    const { ok, disturbed, said } = await pass(ctx, o, it, () => xpOf(player) > before);
    // What only gives something for the whole lap has no experience of its own.
    const isBehind = ok || (i === obstacles.length - 1 && !inReach(player.now!, o));
    if (isBehind) {
      failures = 0;
      i = (i + 1) % obstacles.length;
      if (i === 0) laps++;
    } else if (!disturbed) {
      if (o.odds) falls++;
      if (++failures >= MOST_FAILURES) {
        return {
          status: 'stuck',
          reason: `${MOST_FAILURES} tries at the ${o.name} failed: ${said} ${result()}`,
        };
      }
    }
  }
}

export const agility: Skill<AgilityArgs> = {
  check(s, { course }, world) {
    if (!world) return NO_PACK;
    const c = findCourse(world, course);
    if (!c) return `Unknown course "${course}". There are: ${namesOf(world.courses)}.`;
    const level = s.stats['agility']?.level ?? 1;
    if (level < c.level) return `${c.name} needs level ${c.level} agility; it is ${level} now.`;
    return null;
  },
  run: (ctx, args) => {
    const c = findCourse(ctx.player.world!, args.course)!;
    if (inWilderness(c.obstacles[0]!.from) && !ctx.player.mayEnterWilderness) {
      return Promise.resolve(
        blocked(`${c.name} is in the Wilderness, where only an objective that names it leads.`),
      );
    }
    return run(ctx, args);
  },
};
