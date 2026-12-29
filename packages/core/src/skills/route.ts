import {
  spotKey,
  type Entity,
  type FoundPlace,
  type Passage,
  type Route,
  type RouteStep,
  type Snapshot,
  type Spot,
  type World,
} from '@harness/protocol';
import { distance } from '../facts.ts';
import { DISTURBED } from '../player.ts';
import { traveller } from '../whereabouts.ts';
import { lastMessage, regain } from './regain.ts';
import { blocked, closeWindow, done, warnOnce, type Ctx, type SkillEnd } from './skill.ts';
import { isHeldUp, stride } from './stride.ts';

/** How far ahead to walk at once. The game only knows its way in the area around. */
const HOP = 24;
/** Choose the next stretch before the last one ends, so that the walk does not pause. */
const LEAD = 6;
/** Further than this from the way, it is time for another one. */
const OFF = 5;
/** A door or ladder this near is used right away: the game walks up to it. */
const REACH = 12;
const PASSAGE_TRIES = 3;
/** What may fail is tried more often before another way is taken. */
const RISKY_TRIES = 15;
/** Plans that do not bring the character nearer. */
const MOST_PLANS = 12;
/** After this many of them, keeping away from creatures only leads round in circles. */
const MOST_ROUNDS = 6;
const NEARER = 10;
/** An attacker makes the character turn round, and the way has to be taken again. */
const HELD_UP = 40;
const MOST_PAGES = 40;
/** A ship takes its time. */
const SAIL_TICKS = 40;
const MOVE_TICKS = 6;
/** Nobody walks so far while a spell takes them away. */
const ASTRAY = 100;

const sameSpot = (a: Spot, b: Spot) => a.x === b.x && a.z === b.z && a.level === b.level;
const plain = (text: string) => text.toLowerCase().trim();

/**
 * Follow the best way through the world, using doors, ladders and boats on it. Trusts what is
 * seen in the game over the plan, and plans again when they differ. Returns null if no way is
 * known at all.
 */
export async function followRoute(
  ctx: Ctx,
  world: World,
  goal: FoundPlace,
  within: number,
): Promise<SkillEnd | null> {
  const { player } = ctx;
  await player.state();
  let least = Infinity;
  let vain = 0;
  let first: number | null = null;
  const trouble: Trouble = { last: '', dodges: true };
  while (vain++ < MOST_PLANS) {
    const { me } = player.now!;
    const who = traveller(player.now!);
    let route = world.route(me, goal, who, player.shut);
    // What did not work a while ago may work now, but what has just failed will not.
    if (!route && player.shut.size > 0 && !trouble.last) {
      player.forgetShut();
      route = world.route(me, goal, who);
    }
    if (!route && trouble.last) break;
    if (!route) {
      const missing = world.missing(me, goal, who, player.bank ?? {});
      return missing ? blocked(`The way to ${goal.name} takes ${missing}.`) : null;
    }
    const note = route.steps.find((step) => step.by?.note)?.by?.note;
    const doubt = warnOnce(player, `way ${note}`, note ?? null);
    if (doubt) return doubt;
    if (route.cost < least - NEARER) [least, vain] = [route.cost, 0];
    trouble.dodges = vain < MOST_ROUNDS;
    first ??= Math.max(1, route.steps.length);
    const total = first;
    const arrived = await follow(ctx, route, within, trouble, (left) =>
      ctx.progress(Math.min(0.99, Math.max(0, 1 - left / total)), `Walking to ${goal.name}`),
    );
    if (arrived) {
      const isSpot = /^\d+,\d+/.test(goal.name);
      const isShort = route.short > (isSpot ? 0 : 1);
      return done(
        goal.outside
          ? `Arrived outside ${goal.name}. No way into it is known.`
          : isShort
            ? `Arrived ${route.short} tiles from ${goal.name}, and no known way leads nearer: a wall or a locked door is in between.`
            : `Arrived at ${goal.name}.`,
      );
    }
  }
  const { me } = player.now!;
  return blocked(
    `Did not get from ${me.x},${me.z},${me.level} to ${goal.name}, ${distance(me, goal)} tiles away. ${trouble.last}`.trim(),
  );
}

/** Where on the way the character is, or null if it has left it. */
function whereOn(steps: RouteStep[], me: Spot): number | null {
  let best: number | null = null;
  let least = OFF + 1;
  for (const [i, step] of steps.entries()) {
    if (step.level !== me.level) continue;
    const off = distance(step, me);
    if (off < least) [best, least] = [i, off];
    if (off === 0) return i;
  }
  return best;
}

interface Trouble {
  last: string;
  /** Whether to go round creatures that are dangerous. */
  dodges: boolean;
}

/** Returns true on arrival, and false when another plan is needed. */
async function follow(
  ctx: Ctx,
  route: Route,
  within: number,
  trouble: Trouble,
  report: (left: number) => void,
): Promise<boolean> {
  const { player } = ctx;
  const { x, z, level } = player.now!.me;
  const steps: RouteStep[] = [{ x, z, level }, ...route.steps];
  const last = steps.length - 1;
  const enough = Math.max(0, within - route.short);
  const tries = new Map<string, number>();
  const tried = (key: string) => {
    const n = (tries.get(key) ?? 0) + 1;
    tries.set(key, n);
    return n;
  };
  let hop = HOP;
  let furthest = 0;
  let failures = 0;
  let heldUp = 0;
  /** The game did not move the character, though the client knew a way. */
  let isStopped = false;

  for (;;) {
    const s = player.now!;
    const at = whereOn(steps, s.me);
    if (at === null) return false;
    player.route = steps.slice(at).filter((step) => step.level === s.me.level);
    report(last - at);
    const ahead = steps.findIndex((step, i) => i > at && step.by !== undefined);
    if (ahead < 0 && last - at <= enough) return true;

    const step = steps[ahead];
    let barrier = ahead;
    if (step?.by && ahead - at <= REACH) {
      const { by } = step;
      const thing = passageIn(s, by);
      // A door that is not closed is just another step.
      if (!thing && !by.moves) barrier = steps.findIndex((o, i) => i > ahead && o.by !== undefined);
      // Stairs may lead elsewhere from another side, so go to the right one first. Doors and
      // characters are walked up to by the game.
      const beside = sameSpot(steps[ahead - 1]!, s.me) || failures > 0;
      const ready =
        by.moves && !by.npc
          ? ahead - at === 1 && beside
          : ahead - at === 1 || (thing !== undefined && thing.steps !== null);
      if (ready && (thing || by.moves)) {
        const since = lastMessage(player.now!);
        const problem = await use(ctx, by, thing, steps[ahead - 1]!, step);
        if (problem === null || (await regain(ctx, since))) continue;
        trouble.last = problem;
        // Whoever fell may be close by and still have no way back to it.
        if (by.risky && !steps.some((o) => sameSpot(o, player.now!.me))) return false;
        // From where it fell, the same stretch is new ground again.
        if (by.risky) [furthest, failures] = [whereOn(steps, player.now!.me) ?? 0, 0];
        if (tried(spotKey(by)) < (by.risky ? RISKY_TRIES : PASSAGE_TRIES)) continue;
        player.markShut(spotKey(by));
        return false;
      }
    }

    const end = barrier > 0 ? barrier - 1 : last;
    const to = Math.min(at + hop, end);
    const target = steps[to]!;
    const lead = to === end || hop < HOP ? 0 : LEAD;
    const isThere = (now: Snapshot) => {
      const reached = whereOn(steps, now.me);
      if (reached !== null) report(last - reached);
      if (end === last && reached !== null && last - reached <= enough) {
        return sameSpot(steps[reached]!, now.me);
      }
      // By steps, not by distance: the way may wind back past here.
      if (reached === null || to - reached > lead) return false;
      return lead > 0 || sameSpot(target, now.me);
    };
    // A few characters stand in the way for good, such as crates that can be searched.
    const beside = isStopped ? s.npcs.filter((n) => distance(n, s.me) === 1) : [];
    const walked = await stride(ctx, target, isThere, trouble.dodges, beside);
    const now = player.now!;
    isStopped = walked.status === 'timeout' && sameSpot(now.me, s.me);
    const reached = whereOn(steps, now.me);
    if (reached !== null && reached > furthest) {
      furthest = reached;
      failures = 0;
      hop = Math.min(HOP, hop * 2);
      continue;
    }
    if ((walked.reason === DISTURBED || isHeldUp(walked, now)) && heldUp++ < HELD_UP) continue;
    if (++failures < 2) continue;
    failures = 0;
    trouble.last = walked.reason || 'The way is blocked.';
    if (reached === null || !sameSpot(steps[reached]!, now.me)) return false;
    if (hop > 1) {
      hop = Math.max(1, Math.floor(hop / 5));
      continue;
    }
    // Here the plan is wrong. It may be a door that the plan takes for open.
    const wall = steps[Math.min(reached + 1, last)]!;
    const door = now.scenery.find(
      (l) => l.options.includes('Open') && l.steps !== null && distance(l, wall) <= 1,
    );
    if (door && tried(door.id) < PASSAGE_TRIES) {
      await player.do({ do: 'interact', target: door.id, option: 'Open' });
      continue;
    }
    // The leaf of an open door is a wall too, on the side to which it has swung.
    const leaf = now.scenery.find(
      (l) =>
        /door|gate/i.test(l.name) &&
        l.options.includes('Close') &&
        l.steps !== null &&
        [now.me, wall].some((at) => l.x === at.x && l.z === at.z),
    );
    if (leaf && tried(`close ${leaf.x},${leaf.z}`) === 1) {
      const { id } = leaf;
      await player.do({ do: 'interact', target: id, option: 'Close' }, ({ scenery }) =>
        scenery.some((l) => l.id === id && l.options.includes('Close')) ? null : 'Closed.',
      );
      continue;
    }
    player.markShut(spotKey(wall));
    return false;
  }
}

/** The door, ladder or character to use, if it is there and offers what is wanted. */
function passageIn(s: Snapshot, by: Passage): Entity | undefined {
  const offers = (option: string) => (t: Entity) =>
    t.options.some((o) => plain(o) === plain(option));
  if (by.npc) {
    return s.npcs
      .filter((n) => plain(n.name) === plain(by.name) && offers(by.option)(n))
      .sort((a, b) => (a.steps ?? 999) - (b.steps ?? 999))[0];
  }
  const there = s.scenery.filter((l) => l.x === by.x && l.z === by.z);
  // A trapdoor has to be opened before it can be climbed down.
  return there.find(offers(by.option)) ?? (by.moves ? there.find(offers('Open')) : undefined);
}

/** Use it and wait until the character is on the other side. Returns what went wrong, if so. */
async function use(
  ctx: Ctx,
  by: Passage,
  thing: Entity | undefined,
  side: Spot,
  to: Spot,
): Promise<string | null> {
  const { player } = ctx;
  if (!thing) {
    await player.next();
    return `There is no ${by.name} at ${by.x},${by.z} with "${by.option}".`;
  }
  const option =
    thing.options.find((o) => plain(o) === plain(by.option)) ??
    thing.options.find((o) => plain(o) === 'open')!;
  const isFar = side.level !== to.level || distance(side, to) > 3;
  const across = ({ me }: Snapshot) =>
    me.level === to.level &&
    (by.astray && distance(me, side) > ASTRAY
      ? true
      : isFar
        ? distance(me, to) <= 3
        : distance(me, to) < distance(me, side) || sameSpot(me, to));
  const opened = (s: Snapshot) =>
    (!by.moves || plain(option) !== plain(by.option)) &&
    !s.scenery.some((l) => l.id === thing.id && l.options.includes(option));
  const over = (s: Snapshot) => across(s) || opened(s);

  const { ownDialogue, windows, patient } = ctx;
  ctx.ownDialogue = ctx.windows = ctx.patient = true;
  try {
    const item = by.with && player.now!.inventory.find((i) => i.name === by.with)?.id;
    const used = await player.do(
      item ? { do: 'use', item, target: thing.id } : { do: 'interact', target: thing.id, option },
      (s) => (over(s) ? 'Through.' : null),
    );
    let quiet = 0;
    for (let page = 0; page < MOST_PAGES; page++) {
      const s = player.now!;
      if (s.dialogue && s.dialogue.choices.length > 0) {
        const choices = s.dialogue.choices.map(plain);
        const answer = by.answers.map(plain).find((a) => choices.includes(a));
        if (!answer) return `${by.name} asks: ${s.dialogue.choices.join(' / ')}`;
        await player.do({ do: 'choose', option: choices.indexOf(answer) + 1 });
      } else if (by.press && s.window?.buttons.some((b) => b.component === by.press)) {
        await player.do({ do: 'press', component: by.press }, (n) => (over(n) ? 'Through.' : null));
      } else if (s.dialogue?.canContinue) {
        await player.do({ do: 'continue' });
      } else if (over(s)) {
        await closeWindow(player);
        return null;
      } else {
        if (used.status !== 'ok' && !s.dialogue && !s.window) break;
        const patience = by.npc ? SAIL_TICKS : MOVE_TICKS;
        while (quiet++ < patience && !over(player.now!) && !player.now!.dialogue) {
          await player.next();
        }
        if (quiet >= patience) break;
      }
    }
    return used.status !== 'ok' && used.reason
      ? used.reason
      : `"${option}" on the ${by.name} at ${by.x},${by.z} did not work.${ctx.heard.length > 0 ? ` Last heard: "${ctx.heard.at(-1)}"` : ''}`;
  } finally {
    ctx.ownDialogue = ownDialogue;
    ctx.windows = windows;
    ctx.patient = patient;
  }
}
