import type { Doing, Snapshot, Spot, Tile } from '@harness/protocol';
import { distance, named } from '../facts.ts';
import { couldRun, turnRunOn, type Ctx } from '../skills/skill.ts';
import { travelTo } from '../skills/travel.ts';
import { byOpenWays } from '../whereabouts.ts';

/** More than this, and it leads nowhere. */
const MOST_STEPS = 400;
/** From this far behind an animal the way to it leads to the right side of it. */
const BEHIND = 3;
/** From farther away the way may lead around something. */
const CLOSE = 10;
/** It may be busy, or somebody may stand in its way. */
const VAIN = 8;
/** What the game does with it at the end takes a moment. */
const LEAP_TICKS = 6;
const CORNER_TICKS = 30;
/** How near to go to where it lives. */
const AROUND = 5;

const isAt = (a: Tile, b: Tile) => a.x === b.x && a.z === b.z;

/** Whether somebody stands right behind an animal that is to go to a tile beside it. */
function isBehind(me: Tile, animal: Tile, next: Tile): boolean {
  const [dx, dz] = [next.x - animal.x, next.z - animal.z];
  for (let far = 1; far <= BEHIND; far++) {
    if (isAt(me, { x: animal.x - dx * far, z: animal.z - dz * far })) return true;
  }
  return false;
}

/**
 * Drive an animal somewhere: go behind it, choose the option that makes it take a step, and so on.
 * It walks about by itself in between, so the way is worked out anew each time. Returns why it did
 * not work, or null.
 */
export async function drive(ctx: Ctx, doing: Doing): Promise<string | null> {
  const { player } = ctx;
  const { drive: name, option, at, to } = doing;
  if (!name || !option || !at || !to) return 'The guide does not say where to drive it.';
  const spot = (animal: Tile): Spot => ({ x: animal.x, z: animal.z, level: player.now!.me.level });
  const way = (animal: Tile) => player.world?.drive(spot(animal), to, player.now!.me) ?? null;
  /** Whether the game has taken it on from there: to where nobody can just walk. */
  const isTaken = (animal: Tile | undefined) =>
    !animal ||
    (way(animal) === null && !player.world?.reaches(to, spot(animal), byOpenWays(player.now!)));
  const all = () => {
    const { me, npcs } = player.now!;
    return npcs.filter(named(name)).sort((a, b) => distance(me, a) - distance(me, b));
  };
  if (all().some(isTaken)) return null;
  const isFit = (animal: Tile) => way(animal) !== null;
  if (!all().some(isFit)) {
    const end = await travelTo(ctx, { name, ...at }, AROUND);
    if (end.status !== 'done') return end.reason;
  }
  const id = all().find(isFit)?.id;
  if (!id) return `${name} is not in view.`;
  const seen = (s: Snapshot) => s.npcs.find((n) => n.id === id);
  if (couldRun(player.now!)) await turnRunOn(player);
  let vain = 0;
  let waited = 0;
  /** How often it has walked off by itself while somebody went behind it. */
  let off = 0;
  for (let i = 0; i < MOST_STEPS; i++) {
    const s = player.now!;
    const animal = seen(s);
    if (!animal) return `${name} has gone out of view.`;
    const from = spot(animal);
    const isLast = isAt(animal, to);
    const next = way(animal)?.[0];
    if (!next && !isLast) {
      // It does not stay in a corner for ever.
      if (++waited > CORNER_TICKS) return `${name} cannot be driven from ${from.x},${from.z}.`;
      ctx.patient = true;
      await player.next();
      ctx.patient = false;
      continue;
    }
    // Being driven stops it on its own way, whatever side that is from.
    if (next && off < 2 && !isBehind(s.me, animal, next)) {
      const behind = { x: 2 * animal.x - next.x, z: 2 * animal.z - next.z };
      if (distance(s.me, behind) > CLOSE) {
        const end = await travelTo(ctx, { name, ...from }, BEHIND);
        if (end.status !== 'done') return end.reason;
        continue;
      }
      const went = await player.do({ do: 'walk', ...behind }, (now) => {
        const it = seen(now);
        if (!it || !isAt(it, from)) return 'It has moved.';
        return isAt(now.me, behind) ? 'Arrived.' : null;
      });
      const it = seen(player.now!);
      if (it && !isAt(it, from)) off++;
      if (went.status === 'failed' && ++vain >= VAIN) return went.reason;
      continue;
    }
    off = 0;
    // It may walk off by itself before it is reached, and is followed then.
    let last = animal;
    let isReached = distance(s.me, animal) <= 1;
    const outcome = await player.do({ do: 'interact', target: id, option }, (now) => {
      const it = seen(now);
      if (!it || (isReached && !isAt(it, last))) return 'It has moved.';
      isReached = distance(now.me, it) <= 1;
      last = it;
      return null;
    });
    if (player.now!.dialogue) return player.now!.dialogue.text.join(' ');
    const isGone = () => isTaken(seen(player.now!));
    for (let tick = 0; isLast && tick < LEAP_TICKS && !isGone(); tick++) await player.next();
    if (isGone()) return null;
    const now = seen(player.now!);
    vain = now && isAt(now, from) ? vain + 1 : 0;
    if (vain >= VAIN) return outcome.reason || `${name} does not move.`;
    ctx.progress(null, `Driving ${name}`);
  }
  return `${name} does not get there.`;
}
