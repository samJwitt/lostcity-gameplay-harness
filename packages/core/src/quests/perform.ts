import {
  spotKey,
  type Doing,
  type Entity,
  type Guide,
  type GuideStep,
  type ItemSlot,
  type Lane,
  type NpcSeen,
  type Shop,
  type Snapshot,
  type Spot,
  type Tab,
} from '@harness/protocol';
import { distance, named } from '../facts.ts';
import { wearOption } from '../skills/gear.ts';
import {
  blocked,
  closeWindow,
  couldRun,
  count,
  isFull,
  strikeBack,
  turnRunOn,
  words,
  type Ctx,
  type SkillEnd,
} from '../skills/skill.ts';
import {
  canCast,
  fight,
  retreat,
  freeSlot,
  makeRoom,
  NO_ARROWS,
  NO_FOOD,
  NO_RUNES,
  TALKS,
} from '../skills/fight.ts';
import { make } from '../skills/make.ts';
import { DETOUR, fillUp } from '../skills/prayer.ts';
import { lastMessage, regain } from '../skills/regain.ts';
import { openShop, trade } from '../skills/shop.ts';
import { travelTo } from '../skills/travel.ts';
import { doorTowards } from '../tutorial.ts';
import { DISTURBED, type Player, type Until } from '../player.ts';
import { isStrong } from '../threats.ts';
import { byOpenWays, traveller } from '../whereabouts.ts';
import { drive } from './drive.ts';
import {
  hasDoses,
  hasSaid,
  holds,
  isStillThere,
  willDo,
  type OpenStep,
  type QuestMemory,
} from './guide.ts';
import { solveSliding } from './sliding.ts';
import { Rounds, slipBy } from './rounds.ts';
import { seek } from './seek.ts';

/** So often one goes for those who attack before a talk. */
const MOST_BEATEN = 5;
/** How near to go before looking for something. */
const NEAR = 5;
/** Characters walk about, so they may be this far from where they belong. */
const STROLL = 14;
const MOST_PAGES = 90;
/** A talk may stop for a moment and go on. */
const PAUSE_TICKS = 4;
const TRIES = 4;
/** Things on the ground come back within about a minute. */
const RETURN_TICKS = 150;
const HUNT_MINUTES = 30;
/** Few blows land on whoever is worth it, and there is a pause between them. */
const FLINCH_MINUTES = 60;
/** Sheep get away, and others are quicker. */
const VAIN = 14;
const MOST_TIMES = 60;
/** Characters farther away than this are not in view. */
const IN_VIEW = 15;
/** Whoever is thrown back lands farther away than this. */
const THROWN = 12;
/** Falling, and getting up again, takes about this long. */
const FALL_TICKS = 6;
/** Whoever goes a round is back within this time. */
const WATCH_TICKS = 200;
/** A way past guards takes no longer than this, with all the waiting on it. */
const SLIP_TICKS = 80;
/** So near to a thing, which may be two tiles wide, is as good as at it. */
const BESIDE = 2;
/** So many tiles in one tick. */
const RUN = 2;
const TALK = 'Talk-to';

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z\d]+/g, ' ')
    .trim();

type Unseen = NonNullable<Doing['unseen']>;

/** Returns why it did not work, or null. */
type Problem = string | null;

/** Whoever is attacked does not come to rest after a talk, so its end has to do. */
const isShut = (now: Snapshot) => (!now.dialogue && isFought(now) ? 'Closed.' : null);

/** Follow a talk to its end, with the answers of the guide. */
async function converse(
  ctx: Ctx,
  { choose = [], decide = [] }: Pick<Doing, 'choose' | 'decide'>,
  pause: number,
  answered: () => void = () => {},
  foe?: string,
): Promise<SkillEnd | Problem> {
  const { player } = ctx;
  const wanted = choose.map(plain);
  const theirs = decide.map(plain);
  const said = new Set<string>();
  let silent = 0;
  for (let page = 0; page < MOST_PAGES;) {
    const { dialogue } = player.now!;
    if (!dialogue) {
      // The game waits for a number, which is for the next part of the step.
      if (player.now!.asksAmount) return null;
      if (foe && isAttackedBy(player.now!, foe)) return null;
      if (++silent > pause) {
        // What is still to be asked may wait until the window has been looked at.
        if (!player.now!.window || wanted.every((w) => said.has(w))) return null;
        await closeWindow(player);
        if (player.now!.window) return null;
        silent = 0;
      }
      ctx.patient = true;
      await player.next();
      ctx.patient = false;
      continue;
    }
    silent = 0;
    page++;
    if (dialogue.choices.length > 0) {
      const offered = dialogue.choices.map(plain);
      // The first of the guide's answers that is offered: they are written in the order of the talk.
      // Some talks come back to the same questions, so what was not said yet comes first.
      const open = wanted.filter((w) => offered.includes(w));
      const answer = open.find((w) => !said.has(w)) ?? open[0];
      if (answer === undefined) {
        const list = dialogue.choices.map((c, i) => `${i + 1}. ${c}`).join(' ');
        if (theirs.some((w) => offered.includes(w))) {
          return blocked(
            `The game asks something that is for you to decide: ${list} Give an answer, then ask for quest_step again.`,
          );
        }
        return `The game asks something that the guide has no answer for: ${list}`;
      }
      said.add(answer);
      await player.do({ do: 'choose', option: offered.indexOf(answer) + 1 }, isShut);
      answered();
    } else if (dialogue.canContinue) await player.do({ do: 'continue' }, isShut);
    else await player.next();
  }
  return 'The talk does not end.';
}

const isAttackedBy = (s: Snapshot, npc: string) =>
  s.npcs.some((n) => n.target === 'me' && named(npc)(n));

/** Whether an option is the one that is meant. Ogres have "Talk" where others have "Talk-to". */
const isOption = (wanted: string) => (option: string) =>
  plain(option) === plain(wanted) || (wanted === TALK && plain(option) === 'talk');

const visible = (s: Snapshot): Entity[] => [...s.npcs, ...s.scenery];

/** What a step is about, as it is seen now. */
function target(
  s: Snapshot,
  name: string,
  { at, exact, option }: Doing,
  used?: Map<string, number>,
): Entity | undefined {
  // Once one of them could be got at, those behind doors wait until all others had their turn.
  const turn = (e: Entity) => used?.get(e.id) ?? (used?.size && e.steps === null ? 1 : 0);
  const [found] = visible(s)
    .filter(named(name))
    .filter((e) => !option || e.options.some(isOption(option)))
    .filter((e) => !at || distance(e, at) <= (exact ? 0 : STROLL))
    .sort(
      (a, b) =>
        turn(a) - turn(b) ||
        (at && !exact ? distance(a, at) - distance(b, at) : 0) ||
        (a.steps ?? 999) - (b.steps ?? 999),
    );
  return found;
}

/** Something in the bag. Things of the same name take turns: some only look the same. */
const inBag = (s: Snapshot, name: string, used?: Map<string, number>): ItemSlot | undefined =>
  s.inventory
    .filter((i) => plain(i.name) === plain(name))
    .sort((a, b) => (used?.get(a.id) ?? 0) - (used?.get(b.id) ?? 0))[0] ??
  s.inventory.find((i) => hasDoses(name)(i.name));

/** What a guide calls by the name alone may have something in brackets after it. */
const toUse = (s: Snapshot, name: string): ItemSlot | undefined =>
  inBag(s, name) ?? s.inventory.find((i) => i.name.startsWith(`${name} (`));

/** Go to where a step is done, unless what it is about is in reach already. */
async function approach(ctx: Ctx, name: string | null, doing: Doing): Promise<Problem> {
  const { player } = ctx;
  const s = await player.state();
  // Somebody of the same name may be on another floor.
  const isOnFloor = !doing.at || doing.at.level === s.me.level;
  const seen = name === null || !isOnFloor ? undefined : target(s, name, doing);
  const within = doing.within ?? NEAR;
  if (seen && seen.steps !== null && seen.steps <= within + NEAR && !doing.within) return null;
  let place: (Spot & { name: string }) | null = doing.at
    ? { name: name ?? 'the place', ...doing.at }
    : null;
  if (!place && name && !inBag(s, name)) {
    place = player.world?.find(name, s.me, traveller(s)) ?? null;
    if (!place && !seen) return `Nobody knows where ${name} is.`;
  }
  if (!place) return null;
  const goal = place;
  const isThere = ({ me }: Snapshot) => me.level === goal.level && distance(me, goal) <= within;
  if (isThere(s)) return null;
  let end = await travelTo(ctx, goal, within);
  if (!isThere(player.now!) && player.shut.size > 0) {
    // A ladder that did not work in the middle of a fight may work now.
    player.forgetShut();
    end = await travelTo(ctx, goal, within);
  }
  if (doing.go && !isThere(player.now!) && distance(player.now!.me, goal) <= IN_VIEW) {
    // The map does not know of what was just cut or cleared away, but the game does.
    await player.do({ do: 'walk', x: goal.x, z: goal.z, near: true });
    if (isThere(player.now!)) return null;
  }
  return end.status === 'done' ? null : end.reason;
}

/** Longer than this, nobody waits for energy. It is about what a third of it takes to come back. */
const MOST_REST = 600;

/** Stand still until there is so much run energy, unless something strikes, and then run. */
async function rest(ctx: Ctx, least: number): Promise<void> {
  const { player } = ctx;
  const hp = () => player.now!.stats['hitpoints']?.now ?? 0;
  const [end, start] = [player.now!.tick + MOST_REST, hp()];
  while (player.now!.me.energy < least && player.now!.tick < end && hp() >= start) {
    ctx.progress(null, `Resting until the run energy is ${least}%`);
    ctx.patient = true;
    await player.next();
  }
  ctx.patient = false;
  const { me, window } = player.now!;
  if (!me.running && me.energy > 0 && !window) await turnRunOn(player);
}

/** Whoever makes no move for this long has no beat to wait for. */
const MOST_BEAT = 30;

/** Wait until a character has started to move, and then for so many ticks. */
async function onBeat(ctx: Ctx, { of, after }: NonNullable<Doing['beat']>): Promise<void> {
  const { player } = ctx;
  if (ctx.refuge) await retreat(ctx, ctx.refuge);
  const isMoving = () => player.now!.npcs.some((n) => named(of)(n) && n.animating);
  ctx.patient = true;
  let [was, is] = [true, isMoving()];
  for (let i = 0; i < MOST_BEAT && (was || !is); i++) {
    await player.next();
    [was, is] = [is, isMoving()];
  }
  for (let i = 0; is && i < after; i++) await player.next();
  ctx.patient = false;
}

/** What is worked on no longer offers it, although the character may go on for a while. */
const isSpent = ({ x, z }: Entity, { interact, option }: Doing): Until => {
  const isIt = (e: Entity) => e.x === x && e.z === z && named(interact ?? '')(e);
  const offers = (e: Entity) => e.options.some((o) => plain(o) === plain(option ?? ''));
  return (now) =>
    !interact || !option || now.scenery.some((e) => isIt(e) && offers(e)) ? null : 'It is done.';
};

/** Where to go for something that cannot be got at from here, if the map knows a way. */
function wayRound({ now, world }: Player, name: string, { x, z }: Entity) {
  const to = { name, x, z, level: now!.me.level };
  const way = world?.route(now!.me, to, traveller(now!));
  return way && way.short <= BESIDE ? { to, steps: way.steps.length } : null;
}

/** What the game says of something that is behind a wall. */
const OUT_OF_REACH = /can('|no)t reach/i;

/** The other sides of a thing, for one that is right behind a wall from here. The nearest first. */
function otherSides({ now, world }: Player, name: string, { x, z }: Entity) {
  const { level } = now!.me;
  const who = traveller(now!);
  return [
    { x: x - 1, z },
    { x: x + 1, z },
    { x, z: z - 1 },
    { x, z: z + 1 },
  ]
    .map((side) => ({
      to: { name, ...side, level },
      way: world?.route(now!.me, { ...side, level }, who),
    }))
    .filter(({ way }) => way && way.short === 0 && way.steps.length > BESIDE)
    .sort((a, b) => a.way!.cost - b.way!.cost)
    .map(({ to }) => to);
}

/** Do something to a character or a thing, and open the doors on the way to it. */
async function act(
  ctx: Ctx,
  name: string,
  doing: Doing,
  how: (id: string, found: Entity | ItemSlot) => Parameters<Ctx['player']['do']>[0],
  /** When each was used last. The next one is somebody else's turn. */
  used: Map<string, number>,
  /** Whether it has come about, or null if that is not known. */
  came: () => boolean | null,
  /** When to look at it no longer, though the character still goes on. */
  until: Until,
): Promise<Problem> {
  const { player } = ctx;
  let problem = `${name} is not in view.`;
  let shutOff: string | null = null;
  let sides: (Spot & { name: string })[] | null = null;
  for (let i = 0; i < TRIES; i++) {
    const s = player.now!;
    // One thing is used on another in the bag, though there may be the like of it in the room.
    const own = doing.at ? undefined : inBag(s, name, used);
    const found = (doing.use && own) ?? target(s, name, doing, used) ?? own;
    if (!found) {
      await player.next();
      continue;
    }
    // A spell needs a clear view and no way.
    const isShutOff = !doing.cast && 'steps' in found && found.steps === null;
    const door = isShutOff ? doorTowards(s, found) : null;
    // One that did not open may be locked, and what is close by may be behind a wall. The map may
    // know the way round.
    const round = isShutOff && i > 0 ? wayRound(player, name, found) : null;
    // A counter or a fence may be all that is in between, and then to go nearer is no help.
    const way = round && (door || round.steps > BESIDE) ? round.to : null;
    if (door || way) {
      if (way) await travelTo(ctx, way, BESIDE);
      else await player.do(door!.act);
      if (target(player.now!, name, doing, used)?.steps === null) await player.next();
      problem = `There is no way to ${name}.`;
      shutOff = found.id;
      continue;
    }
    if (isShutOff && OUT_OF_REACH.test(problem)) {
      sides ??= otherSides(player, name, found);
      const side = sides.shift();
      if (side) await travelTo(ctx, side, 0);
    }
    shutOff = null;
    used.set(found.id, s.tick);
    const isWork = doing.maybe && doing.times !== undefined && 'steps' in found;
    const spent: Until = isWork ? isSpent(found, doing) : () => null;
    const isDone: Until = 'steps' in found ? () => null : isDoneUnderAttack(s);
    const outcome = await player.do(
      how(found.id, found),
      (now, news) => until(now, news) ?? spent(now, news) ?? isDone(now, news),
    );
    // A fight came in between, and the door is still shut.
    if (outcome.reason === DISTURBED && came() === false) continue;
    if (outcome.status === 'ok' || player.now!.dialogue || player.now!.window) return null;
    // What is used up has done its work, though what the game says of it may sound like a refusal.
    const { use } = doing;
    if (use && outcome.events.some((e) => e.type === 'item_lost' && plain(e.item) === plain(use))) {
      return null;
    }
    // The game may only say something, and that may be all that was to come of it.
    problem = [outcome.reason, ...words(outcome.events)].join(' ').trim();
    if (/nothing interesting/i.test(problem)) return problem;
  }
  // It has had its turn too, or it would be the next one again and again.
  if (shutOff !== null) used.set(shutOff, player.now!.tick);
  return problem;
}

async function take(ctx: Ctx, item: string, doing: Doing, acted: () => void): Promise<Problem> {
  const { player } = ctx;
  const before = count(player.now!, item);
  let failures = 0;
  for (let waited = 0; waited < RETURN_TICKS && failures < TRIES;) {
    const s = player.now!;
    const [found] = s.ground
      .filter((g) => plain(g.name) === plain(item))
      .filter((g) => !doing.at || distance(g, doing.at) <= STROLL)
      .sort((a, b) => (a.steps ?? 999) - (b.steps ?? 999));
    if (!found) {
      ctx.progress(null, `Waiting for ${item} to come back`);
      ctx.patient = true;
      await player.next();
      ctx.patient = false;
      waited++;
      continue;
    }
    // With a full bag of food, nothing else could ever be picked up.
    if (before === 0 || !player.world?.stacks(item)) await freeSlot(player);
    acted();
    await player.do({ do: 'interact', target: found.id, option: 'Take' });
    if (count(player.now!, item) > before) return null;
    // It may lie behind a wall, so go all the way to it.
    if (failures++ === 0) {
      const { level } = player.now!.me;
      await travelTo(ctx, { name: item, x: found.x, z: found.z, level }, 0);
    }
  }
  return `There was no ${item} to pick up.`;
}

/** Whether there is what it takes to fight so, or else it is done by hand. */
const isAble = (player: Player, by: Doing['by']): boolean => {
  if (by === undefined) return false;
  const { worn, inventory } = player.now!;
  const has = (name: string) => [...worn, ...inventory].some((i) => i.name === name);
  if ('bow' in by) return has(by.bow) && has(by.arrows);
  return !('cast' in by) || by.cast.some((spell) => canCast(player, spell));
};

const canFightFrom = (player: Player, { by, from }: Pick<Doing, 'by' | 'from'>) =>
  from !== undefined && isAble(player, by);

/**
 * Fight until what is wanted has been dropped and picked up, or enough are dead, or until the
 * loser has asked something and got its answer. If the step does not say what is wanted, any of
 * the loot is.
 */
async function kill(
  ctx: Ctx,
  npc: string,
  {
    loot,
    at: home,
    by,
    from,
    flinch,
    pray,
    refuge,
    level,
    says,
    times = says ? Infinity : 1,
    choose,
    lose,
  }: Doing,
  wanted: Record<string, number>,
  /** The game has said what the step waits for. */
  isTold: () => boolean,
): Promise<SkillEnd | Problem> {
  const { player } = ctx;
  const looted = () => (loot ?? []).reduce((n, item) => n + count(player.now!, item), 0);
  const before = looted();
  const has = () =>
    Object.keys(wanted).length > 0
      ? Object.entries(wanted).every(([item, n]) => count(player.now!, item) >= n)
      : looted() > before;
  const minutes = flinch ? FLINCH_MINUTES : HUNT_MINUTES;
  const end = Date.now() + minutes * 60_000;
  // What trains the least comes first.
  const styles = ['attack', 'strength', 'defence'] as const;
  const xp = (skill: string) => player.now!.stats[skill]?.xp ?? 0;
  const byHand = [...styles].sort((a, b) => xp(a) - xp(b))[0]!;
  const spells = Array.isArray(by) ? by : null;
  const cast = by && 'cast' in by && isAble(player, by) ? by.cast : null;
  const turns = (cast && by && 'cast' in by && by.turns) || null;
  const isShot = by !== undefined && 'bow' in by && isAble(player, by);
  const style = isShot ? 'ranged' : spells || cast ? 'magic' : byHand;
  // By hand, there is nothing to be had from standing behind something.
  const posts = canFightFrom(player, { by, from }) ? from! : null;
  const at = posts?.[0] ?? home;
  const area = at ? `${at.x},${at.z},${at.level}` : null;
  const until = { count: loot ? 1 : times, level: null, minutes };
  const { ownDialogue } = ctx;
  let isAnswered = false;
  let isOver: boolean;
  ctx.loses = lose === true;
  do {
    ctx.ownDialogue = choose !== undefined;
    try {
      const fought = await fight.run(ctx, {
        ...({ npc, level, area, style, food: null, until } as const),
        ...{
          loot: loot ?? null,
          most: wanted,
          talks: choose !== undefined,
          isOver: isTold,
          ...{ spells, cast, turns, from: posts },
          ...{ flinch: flinch ?? null, pray: pray ?? null, refuge: refuge ?? null },
          forGuide: true,
        },
      } as never);
      ctx.fighting = false;
      if (fought.status !== 'done') return fought;
      // The guide knows where there are more.
      if ([NO_ARROWS, NO_FOOD, NO_RUNES].includes(fought.reason)) return null;
      if (choose) {
        const failed = await converse(ctx, { choose }, PAUSE_TICKS, () => void (isAnswered = true));
        if (failed) return failed;
      }
      // The game may only have told of a new level.
      isOver = isAnswered || fought.reason !== TALKS;
    } finally {
      ctx.ownDialogue = ownDialogue;
      ctx.loses = false;
    }
  } while ((loot ? !has() : !isOver) && !isTold() && Date.now() < end);
  return null;
}

/**
 * Go somewhere past a character who must not come near. It is waited for until it is so far away
 * that it could not get there in time, even if it came straight at the way.
 */
async function slip(ctx: Ctx, goal: Spot, { by, within, past }: Unseen): Promise<Problem> {
  const { player } = ctx;
  const isThere = (s: Snapshot) => s.me.level === goal.level && distance(s.me, goal) === 0;
  const names = by.join(' and ');
  // When each of them was last where the stretch begins that it has to walk first.
  const began = new Map<string, number>();
  const hasPassed = (n: NpcSeen, tick: number) => {
    const { from, to } = past!;
    if (distance(n, from) === 0) began.set(n.id, tick);
    const since = tick - (began.get(n.id) ?? -Infinity);
    return since > 0 && since <= 2 * distance(from, to) && distance(n, to) <= 1;
  };
  // To be told to run would stop it on the way.
  if (couldRun(player.now!)) await turnRunOn(player);
  for (let waited = 0; waited < WATCH_TICKS; waited++) {
    const s = player.now!;
    if (isThere(s)) return null;
    const way = player.world?.route(s.me, goal, traveller(s));
    if (!way || way.short > 0) return `There is no way to ${goal.x},${goal.z},${goal.level}.`;
    const watchers = s.npcs.filter((n) => by.some((name) => named(name)(n)));
    // The last tile is a hiding place.
    const isClear = past
      ? watchers.map((n) => hasPassed(n, s.tick)).includes(true)
      : way.steps.slice(0, -1).every((tile, i) => {
          const ticks = i + 1;
          const away = watchers.map((n) => distance(n, tile));
          const far = away.length > 0 ? Math.min(...away) : IN_VIEW - ticks;
          return far - ticks - 1 > within!;
        });
    if (isClear) {
      const { x, z } = goal;
      for (let i = 0; i < TRIES && !isThere(player.now!); i++) {
        await player.do({ do: 'walk', x, z }, (now) => (isThere(now) ? 'Arrived.' : null));
      }
      return isThere(player.now!) ? null : `${names} may have come in the way.`;
    }
    ctx.progress(null, `Waiting for ${names} to go away`);
    ctx.patient = true;
    await player.next();
    ctx.patient = false;
  }
  return `${names} does not go away.`;
}

/**
 * Go somewhere past guards who only see what is right in front of them. They go rounds, so they are
 * watched until it is known where each will be. Then there is a way, or a moment to wait for.
 */
async function passGuards(ctx: Ctx, goal: Spot, { by, ahead }: Unseen): Promise<Problem> {
  const names = by.join(' and ');
  const { player } = ctx;
  const { world } = player;
  if (!world) return 'The map is not known.';
  if (couldRun(player.now!)) await turnRunOn(player);
  const rounds = new Rounds();
  const steps = new Map<string, Spot[]>();
  const next = ({ x, z }: { x: number; z: number }) => {
    const at = { x, z, level: goal.level };
    const known = steps.get(spotKey(at));
    if (known) return known;
    const who = traveller(player.now!);
    const all = [-1, 0, 1]
      .flatMap((dx) => [-1, 0, 1].map((dz) => ({ ...at, x: x + dx, z: z + dz })))
      .filter((to) => spotKey(to) !== spotKey(at) && world.reaches(at, to, who))
      .filter((to) => {
        const way = world.route(at, to, who);
        return way?.short === 0 && way.steps.length === 1 && !way.steps[0]!.by;
      });
    steps.set(spotKey(at), all);
    return all;
  };
  let last = player.now!.me;
  let isOff = false;
  ctx.patient = true;
  try {
    for (let waited = 0; waited < WATCH_TICKS; waited++) {
      const { me, npcs, tick } = player.now!;
      if (isAt(player.now!, goal)) return null;
      if (me.level !== last.level || distance(me, last) > 2 * RUN) {
        return `${names} saw it, and put it out.`;
      }
      last = me;
      const guards = npcs.filter((n) => by.some((name) => named(name)(n)));
      rounds.see(tick, guards);
      // On the way it is worse to stop than to meet someone new.
      isOff ||= rounds.known().length > 0 && rounds.areKnown();
      if (isOff) {
        // It may arrive a tick later than it thinks.
        const all = rounds.known();
        const seen = Array.from(
          { length: SLIP_TICKS + 2 },
          (_, t) => new Set(all.flatMap((id) => rounds.sees(id, tick + t, ahead!))),
        );
        const isSeen = ({ x, z }: { x: number; z: number }, t: number) =>
          [t, t + 1].some((n) => seen[n]!.has(`${x},${z}`));
        const speed = me.running && me.energy > 0 ? 2 : 1;
        const [to] = slipBy(me, goal, { next, isSeen, speed, ticks: SLIP_TICKS }) ?? [];
        if (to && (to.x !== me.x || to.z !== me.z)) {
          await player.send({ do: 'walk', x: to.x, z: to.z });
        }
      }
      ctx.progress(null, `Slipping past ${names}`);
      await player.next();
    }
  } finally {
    ctx.patient = false;
  }
  return `There is no moment to get past ${names}.`;
}

const isAt = ({ me }: Snapshot, { x, z, level }: Spot) =>
  me.x === x && me.z === z && me.level === level;

/**
 * Get over ground that only holds on one lane of each stretch, by trying them. What has held is
 * taken again, and else the nearest that has not given way. Each failure throws the character
 * back, so it begins anew from wherever that is.
 */
async function feel(ctx: Ctx, stretches: Lane[][], memory: QuestMemory): Promise<Problem> {
  const { player } = ctx;
  const lanes = (memory.lanes ??= {});
  const keyOf = ({ from, to }: Lane) => `${spotKey(from)} - ${spotKey(to)}`;
  const isBack = (from: Spot) => {
    const { me } = player.now!;
    return me.level !== from.level || distance(me, from) > THROWN;
  };
  const walk = async (to: Spot) => {
    for (let i = 0; i < TRIES && !isAt(player.now!, to); i++) {
      const { x, z } = to;
      await player.do({ do: 'walk', x, z }, (now) => (isAt(now, to) ? 'Arrived.' : null));
      // It may only just have given way.
      for (let t = 0; t < FALL_TICKS && !isBack(to) && !isAt(player.now!, to); t++) {
        await player.next();
      }
      if (isBack(to)) return false;
    }
    return isAt(player.now!, to);
  };
  const begun = stretches.findIndex((all) => all.some(({ from }) => isAt(player.now!, from)));
  for (const all of stretches.slice(Math.max(0, begun))) {
    const { me } = player.now!;
    const [lane] = all
      .filter((l) => lanes[keyOf(l)] !== false)
      .sort(
        (a, b) =>
          Number(lanes[keyOf(b)] ?? false) - Number(lanes[keyOf(a)] ?? false) ||
          distance(a.from, me) - distance(b.from, me),
      );
    if (!lane) {
      for (const l of all) delete lanes[keyOf(l)];
      return 'The ground gave way everywhere.';
    }
    const holds = (await walk(lane.from)) && (await walk(lane.to));
    if (holds || isBack(lane.to)) lanes[keyOf(lane)] = holds;
    if (!holds) return `The ground gave way at ${lane.from.x},${lane.from.z}.`;
  }
  return null;
}

/** Buy what is still wanted at the shop nearest to where the guide says. */
async function buy(
  ctx: Ctx,
  item: string,
  at: Spot | undefined,
  wanted: number,
): Promise<SkillEnd | Problem> {
  const { player } = ctx;
  const here = at ?? player.now!.me;
  const has = (p: Shop) => p.sells.some((g) => named(item)({ name: g.item }));
  // One that the step before has opened comes first.
  const open = openShop(player);
  const known = player.world?.shops(here, traveller(player.now!)) ?? [];
  const shop = [...(open ? [open] : []), ...known].find(has);
  if (!shop) return `No shop that can be got to sells ${item}.`;
  const amount = wanted - count(player.now!, item);
  if (amount <= 0) return null;
  const bought = await trade(ctx, shop, { buy: [{ item, amount }], sell: [] });
  return bought.status === 'done' ? null : bought;
}

/** Through all the places where something may be. */
const MOST_ROUNDS = 20;

/** Whether there is a way from here to a tile, as the map has it. */
function isOpenTo({ world }: Player, now: Snapshot, spot: Spot): boolean {
  const { me } = now;
  if (me.level === spot.level && distance(me, spot) === 0) return true;
  return world?.route(me, spot, byOpenWays(now))?.short === 0;
}

/** A door is behind the character. It may be attacked there at once, and never come to rest. */
function isThrough(player: Player, into: Spot): Until {
  let seen = '';
  return (now) => {
    const { x, z, level } = now.me;
    const here = `${x},${z},${level}`;
    if (here === seen) return null;
    seen = here;
    return isOpenTo(player, now, into) ? 'The way is open.' : null;
  };
}

/** What was done with the bag is done. While something attacks, nobody comes to rest. */
function isDoneUnderAttack({ inventory, worn }: Snapshot): Until {
  const before = JSON.stringify([inventory, worn]);
  return (now) => {
    const isAttacked = now.npcs.some((n) => n.target === 'me');
    return isAttacked && JSON.stringify([now.inventory, now.worn]) !== before ? 'Done.' : null;
  };
}

/** Whether what was clicked before a step was broken off has come about. Null if that is not known. */
function cameAbout(player: Player, doing: Doing, open: OpenStep, memory: QuestMemory) {
  const { talk, option, use, on, interact, take, into, says } = doing;
  if (into) return isOpenTo(player, player.now!, into);
  if (open.acted === null) return false;
  const s = player.now!;
  if (take) return count(s, take) > 0;
  const said = s.messages.filter((m) => m.seq > open.acted!);
  if (says) return hasSaid(memory, says, open.acted);
  if (option === 'Pull') return said.some((m) => /you pull/i.test(m.text));
  if (talk || !/\b(door|gate)\b/i.test(interact ?? on ?? '') || !(use || option === 'Open')) {
    return null;
  }
  // Doors that open for nobody without more ado are walls on the map, so there is no way back.
  if (!player.world) return null;
  const back = player.world.route(s.me, open.from, byOpenWays(s));
  return back === null || back.short > 0;
}

/** Put something on. Returns why that did not work, or null. */
async function putOn({ player }: Ctx, name: string): Promise<string | null> {
  const does = willDo(name);
  if (player.now!.worn.some((i) => does(i.name))) return null;
  const slot = inBag(player.now!, name) ?? player.now!.inventory.find((i) => does(i.name));
  const how = slot && wearOption(slot);
  if (!how) return `${name} is not in the bag, or cannot be worn.`;
  player.meant.add(slot.name);
  // Some things cannot be put on right after a fight.
  for (let i = 0; i < TRIES; i++) {
    const isOn = isDoneUnderAttack(player.now!);
    const worn = await player.do({ do: 'interact', target: slot.id, option: how }, isOn);
    if (worn.status === 'ok') return null;
    for (let t = 0; t < PAUSE_TICKS; t++) await player.next();
  }
  return player.now!.worn.some((i) => does(i.name)) ? null : `${name} cannot be put on now.`;
}

/** Whether someone fights the character. */
const isFought = ({ npcs }: Snapshot) =>
  npcs.some((n) => n.target === 'me' && n.level > 0 && n.health !== 0);

/** Fight with a bow, and then with what was in the hands before. */
async function shoot(
  ctx: Ctx,
  { bow, arrows }: { bow: string; arrows: string },
  fight: () => Promise<SkillEnd | Problem>,
): Promise<SkillEnd | Problem> {
  const before = ctx.player.now!.worn.map((i) => i.name);
  const failed = (await putOn(ctx, bow)) ?? (await putOn(ctx, arrows));
  if (failed) return failed;
  try {
    return await fight();
  } finally {
    const s = ctx.player.now!;
    // In a fight broken off the character goes on hitting back, and with other arms maybe in vain.
    const back = isFought(s)
      ? []
      : before.filter((name) => s.inventory.some((i) => i.name === name));
    for (const name of back) await putOn(ctx, name);
  }
}

/**
 * Carry out one step. Returns why it did not work, or null if all went as written. What was broken
 * off goes on where it was: some steps lead through doors that only open one after the other.
 */
export async function perform(
  ctx: Ctx,
  step: GuideStep,
  memory: QuestMemory,
): Promise<SkillEnd | Problem> {
  const { player } = ctx;
  await strikeBack(player, !step.do.some((d) => d.unseen || (d.go && d.wait)));
  const before = memory.open;
  const had = ((memory.held ??= {})[step.id] ??= player.now!.inventory.map((i) => i.name));
  const isThere =
    before?.step === step.id && before.part < step.do.length && isStillThere(player.now!, before);
  const came = isThere ? cameAbout(player, step.do[before.part]!, before, memory) : false;
  const next = isThere ? before.part + (came === true ? 1 : 0) : 0;
  // The shop has closed since then, and this keeper may not be on the map.
  const isShut = step.do[next]?.buy !== undefined && !openShop(player);
  const isOpener = /^trade/i.test(step.do[next - 1]?.option ?? '');
  const start = isShut && isOpener ? next - 1 : next;
  let unsure = came === null;
  let mayRestart = start > 0;
  let rounds = 0;
  let vain = 0;
  for (let part = start; part < step.do.length; part++) {
    const doing = step.do[part]!;
    const looks = Object.entries(doing.shown ?? {});
    if (!looks.every(([part, picture]) => memory.pictures?.[part] === picture)) continue;
    if (doing.rested) await rest(ctx, doing.rested);
    const { x, z, level } = player.now!.me;
    const open: OpenStep = { step: step.id, part, acted: null, from: { x, z, level } };
    memory.open = open;
    // Of several things, each is done once, and the whole is done again if that did not do it.
    const isLast = part === step.do.length - 1;
    const isUntil = (isLast && !step.any) || doing.kill || doing.make || doing.buy;
    const gets = isUntil ? (step.done?.has ?? {}) : {};
    // Someone may have to be asked several times until he says what the step is for, or somebody
    // comes out for it.
    const { until } = doing;
    if (until) {
      memory.heard = memory.heard?.filter((text) => !until.includes(text));
      const after = lastMessage(player.now!);
      memory.anew = { ...memory.anew, ...Object.fromEntries(until.map((text) => [text, after])) };
    }
    const { heard, seen } = step.done ?? {};
    const isTold = () =>
      (isLast && !!(heard ?? seen) && holds({ heard, seen }, [], player.now!, memory)) ||
      (until?.some((text) => memory.heard?.includes(text)) ?? false);
    const { unheard } = step.when;
    // Whoever is to be fought may have been beaten before now, by a character that hits back.
    const isBeaten = unheard && !holds({ unheard }, [], player.now!, memory);
    const isGot = step.done?.has && holds({ has: step.done.has }, [], player.now!, memory);
    if (doing.kill && (isBeaten || isGot)) continue;
    if (part > 0 && isBeaten && step.do.some((d) => d.kill)) continue;
    const click = () => {
      const { x, z, level } = player.now!.me;
      Object.assign(open, { acted: lastMessage(player.now!), from: { x, z, level } });
    };
    const foe = step.do[part + 1]?.kill;
    // Whoever is to be fought next may come before that.
    ctx.prey = foe ?? null;
    const came = () => cameAbout(player, doing, open, memory);
    // Next to those who attack, going on through a door is better than running off from it.
    const { hurry } = ctx;
    ctx.hurry ||= step.danger !== undefined && !doing.kill;
    const isChange = doing.wear || doing.remove || doing.by;
    const worn = isChange ? player.now!.worn.map((i) => i.name) : [];
    const deed = doing.feel
      ? feel(ctx, doing.feel, memory)
      : one(ctx, doing, gets, had, click, isTold, foe, came, memory);
    const problem = await deed.finally(() => {
      ctx.hurry = hurry;
      // Nor is anybody run away from where that is endured.
      ctx.fighting ||= step.danger === 'endure';
    });
    // What had to make room is worn again when the guide says so.
    const off = worn.filter((name) => !player.now!.worn.some((i) => i.name === name));
    if (off.length > 0) memory.laid = [...new Set([...(memory.laid ?? []), ...off])];
    // With luck, it does not matter which part does it, as long as not all of them fail.
    const isPassed = step.any && typeof problem === 'string' && ++vain < step.do.length;
    if (problem === null) vain = 0;
    if (problem === null || isPassed) {
      if (part > start) unsure = false;
      if (step.any && step.done && holds(step.done, [], player.now!, memory)) break;
      // The food may be eaten up, or a fall may have led somewhere else.
      const still = { ...step.when, stage: undefined };
      if (step.any && !holds(still, [], player.now!, memory, player.world ?? undefined)) break;
      if (step.any && isLast && ++rounds < MOST_ROUNDS) part = -1;
      continue;
    }
    // What was called up before the step was broken off may be gone by now.
    const mayCall = mayRestart && typeof problem !== 'string' && problem.status === 'blocked';
    if (typeof problem !== 'string' && !mayCall) return problem;
    // It had been done after all.
    if (unsure && part === start && open.acted !== null) {
      unsure = false;
      continue;
    }
    // Doing it twice has undone it: a door leads back, a lever goes up again.
    if (unsure && part === start + 1) {
      unsure = false;
      part = start - 1;
      continue;
    }
    if (mayRestart) {
      mayRestart = unsure = false;
      part = -1;
      continue;
    }
    // Ways that lead one after the other may have shut behind the character.
    const ahead = part === 0 ? comeTo(player, step) : 0;
    if (ahead > 0) {
      part = ahead - 1;
      continue;
    }
    memory.open = undefined;
    return problem;
  }
  memory.open = undefined;
  return null;
}

/** The first of the ways in a row that a character has yet to take who is in the middle of them. */
function comeTo(player: Player, { do: parts }: GuideStep): number {
  const row = parts.findIndex(({ into }) => !into);
  const ways = parts.slice(0, row < 0 ? parts.length - 1 : row);
  return 1 + ways.findLastIndex(({ into }) => isOpenTo(player, player.now!, into!));
}

/** A blow ends any talk, so whoever hits the character is beaten before a longer one. */
export async function shakeOff(ctx: Ctx): Promise<void> {
  const { player, hurry, ownDialogue, windows } = ctx;
  const isBeatable = (s: Snapshot, n: NpcSeen) =>
    n.level > 0 && n.health !== 0 && n.options.includes('Attack') && !isStrong(s, n);
  // With windows open, nobody hits back.
  ctx.hurry = ctx.ownDialogue = ctx.windows = false;
  try {
    for (let i = 0; i < MOST_BEATEN; i++) {
      const s = player.now!;
      const enemies = s.npcs.filter((n) => n.target === 'me' && distance(n, s.me) <= 2);
      if (!enemies.length || s.dialogue || !enemies.every((n) => isBeatable(s, n))) return;
      // To hit back is a reflex, and takes as long as the fight.
      await player.next();
    }
  } finally {
    Object.assign(ctx, { hurry, ownDialogue, windows });
  }
}

/** Read on whatever a click has led to. A foe that it calls up is not run away from. */
async function talkOn(
  ctx: Ctx,
  answers: Pick<Doing, 'choose' | 'decide'>,
  wait: number,
  foe?: string,
  pause = PAUSE_TICKS,
): Promise<SkillEnd | Problem> {
  const { hurry } = ctx;
  // It is soon over, so nobody has to be fought or fled from for it.
  ctx.ownDialogue = ctx.hurry = true;
  ctx.fighting = foe !== undefined;
  try {
    return await converse(ctx, answers, Math.max(pause, wait), undefined, foe);
  } finally {
    ctx.ownDialogue = false;
    ctx.hurry = hurry;
  }
}

/**
 * Go on with the talk of a step that was broken off in the middle of it. Begun afresh it may cost
 * again what was given away before.
 */
export async function finishTalk(
  ctx: Ctx,
  guide: Guide,
  memory: QuestMemory,
): Promise<SkillEnd | null> {
  const { open } = memory;
  const { dialogue } = await ctx.player.state();
  const doing = guide.steps.find((step) => step.id === open?.step)?.do[open!.part];
  if (!dialogue || !doing || open!.acted === null || !isStillThere(ctx.player.now!, open!)) {
    return null;
  }
  const failed = await talkOn(ctx, doing, doing.wait ?? 0);
  if (failed === null) memory.open = { ...open!, part: open!.part + 1, acted: null };
  return typeof failed === 'string' ? null : failed;
}

/** Press a button in the window that is open, or in a tab. */
async function push(
  ctx: Ctx,
  which: string | number,
  acted: () => void,
  patience = 0,
  tab?: Tab,
): Promise<Problem> {
  const { player } = ctx;
  const before = player.now!.tab;
  if (tab && before !== tab) await player.send({ do: 'tab', tab });
  const open = () => (tab ? player.now!.side : player.now!.window);
  const isIt = (b: { component: number; text: string }) =>
    typeof which === 'number' ? b.component === which : plain(b.text) === plain(which);
  const find = () => open()?.buttons.find(isIt);
  // Some come only after a while, when it is the player's turn.
  for (let i = 0; i < Math.max(PAUSE_TICKS, patience) && !find(); i++) await player.next();
  const buttons = open()?.buttons ?? [];
  const button = find();
  if (!button) {
    const all = buttons.map((b) => b.text || b.component).join(', ');
    return open()
      ? `The window has no button "${which}", only: ${all}.`
      : `No window is open to press "${which}" in.`;
  }
  acted();
  // Its answer may be only a picture that has changed.
  await player.do({ do: 'press', component: button.component }, () => 'Pressed.');
  if (tab && before && before !== tab) await player.send({ do: 'tab', tab: before });
  await player.next();
  return null;
}

/** Put down raw food that came along while something else was wanted: shrimps in the net. */
export async function clear(player: Player, had: string[], wanted: Record<string, number>) {
  const isChaff = ({ name }: ItemSlot) =>
    /^Raw /.test(name) && !had.includes(name) && !(name in wanted);
  let slot: ItemSlot | undefined;
  while ((slot = player.now!.inventory.find(isChaff))) {
    const { id } = slot;
    const isGone = (s: Snapshot) => !s.inventory.some((i) => i.id === id);
    await player.do({ do: 'interact', target: id, option: 'Drop' }, (s) =>
      isGone(s) ? 'Gone.' : null,
    );
    if (!isGone(player.now!)) break;
  }
  if (isFull(player.now!)) await makeRoom(player);
}

/**
 * Put a sliding puzzle in the open window in order. Some windows close when that is done, and the
 * others are closed. Nothing says that it is solved but the order of the tiles.
 */
async function slide(ctx: Ctx, tile: string): Promise<Problem> {
  const { player } = ctx;
  const read = (s: Snapshot) => {
    const at = (id: string) => Number(id.split('_').at(-1));
    // A picture of how it should look has the same tiles, which cannot be moved.
    const tiles = (s.window?.items ?? []).filter(
      (i) => i.name.startsWith(`${tile} (`) && i.options.length > 0,
    );
    const frame = Array.from({ length: tiles.length + 1 }, (_, slot) => {
      const found = tiles.find((i) => at(i.id) === slot);
      return found ? Number(/\((\d+)\)$/.exec(found.name)?.[1]) : null;
    });
    return { tiles, frame, idOf: (slot: number) => tiles.find((i) => at(i.id) === slot)?.id };
  };
  for (let i = 0; i < PAUSE_TICKS && !player.now!.window; i++) await player.next();
  let failures = 0;
  while (failures < TRIES) {
    const { tiles, frame } = read(player.now!);
    if (tiles.length === 0) return `No window with "${tile}" is open.`;
    const clicks = solveSliding(frame, Math.sqrt(frame.length));
    if (!clicks) return 'The puzzle cannot be solved.';
    if (clicks.length === 0) {
      for (let i = 0; i < PAUSE_TICKS && player.now!.window; i++) await player.next();
      await closeWindow(player);
      return player.now!.window ? 'The window with the puzzle does not close.' : null;
    }
    let moved = 0;
    for (const slot of clicks) {
      const id = read(player.now!).idOf(slot);
      const option = tiles[0]!.options[0] ?? '';
      if (!id) break;
      const over = await player.do({ do: 'interact', target: id, option }, (s) =>
        s.window && read(s).idOf(slot) !== undefined ? null : 'Moved.',
      );
      if (!player.now!.window) return null;
      if (over.status !== 'ok') break;
      moved++;
      ctx.progress(moved / clicks.length, 'Solving the puzzle');
    }
    if (moved === 0) failures++;
  }
  return 'The tiles do not move.';
}

async function one(
  ctx: Ctx,
  doing: Doing,
  wanted: Record<string, number>,
  had: string[],
  acted: () => void,
  isTold: () => boolean,
  foe: string | undefined,
  came: () => boolean | null,
  memory: QuestMemory,
): Promise<SkillEnd | Problem> {
  const { player } = ctx;
  const { talk, interact, option, use, on, wear, choose = [], wait = 0 } = doing;
  const { press, cast, remove, into } = doing;
  if (into && isOpenTo(player, player.now!, into)) return null;
  const gets = Object.entries(wanted);
  const isMet = () =>
    isTold() || (gets.length > 0 && gets.every(([item, n]) => count(player.now!, item) >= n));
  const { says } = doing;
  const times = doing.times ?? (gets.length > 0 ? MOST_TIMES : says ? TRIES : 1);
  if (wear) return putOn(ctx, wear);
  if (remove) {
    const isMeant = (i: ItemSlot) => remove === true || plain(i.name) === plain(remove);
    for (const { name } of player.now!.worn.filter(isMeant)) {
      const slot = player.now!.worn.find((i) => i.name === name);
      if (!slot) continue;
      if (!(await freeSlot(player))) return `There is no room in the bag to take off ${name}.`;
      const outcome = await player.do(
        { do: 'interact', target: slot.id, option: 'Remove' },
        (now) => (now.worn.some((i) => i.name === name) ? null : 'Taken off.'),
      );
      if (outcome.status !== 'ok') return `${name} cannot be taken off: ${outcome.reason}`;
    }
    return null;
  }
  if (press !== undefined) {
    for (let i = 0; i < times; i++) {
      const next = player.now!.tick + wait;
      const failed = await push(ctx, press, acted, wait, doing.tab);
      if (failed) return failed;
      // What the window shows goes on by itself, so the beat has to be right.
      while (i < times - 1 && player.now!.tick < next) await player.next();
    }
    return talkOn(ctx, doing, wait);
  }
  if (doing.enter !== undefined) {
    for (let i = 0; i < Math.max(PAUSE_TICKS, wait) && !player.now!.asksAmount; i++) {
      await player.next();
    }
    if (!player.now!.asksAmount) return 'Nothing asks for a number.';
    acted();
    await player.do({ do: 'amount', value: doing.enter }, (now) =>
      now.asksAmount ? null : 'Said.',
    );
    return talkOn(ctx, doing, wait);
  }
  if (doing.slide) return slide(ctx, doing.slide);
  if (doing.unseen && doing.at) {
    const pass = doing.unseen.ahead === undefined ? slip : passGuards;
    return pass(ctx, doing.at, doing.unseen);
  }
  if (doing.drive) return drive(ctx, doing);
  if (doing.seek) return seek(ctx, doing);
  const about = talk ?? interact ?? on ?? null;
  const sought = about ?? doing.kill;
  const isThere = (name: string) =>
    target(player.now!, name, doing) !== undefined || inBag(player.now!, name) !== undefined;
  const isVain = () => doing.maybe && sought && !isThere(sought);
  // What the guide knows no place for is either here or nowhere.
  if (!doing.at && isVain()) return null;
  // Whoever fights from out of reach goes straight there, and not to the enemy.
  const [post] = canFightFrom(player, doing) ? doing.from! : [];
  if (doing.pray) await fillUp(ctx, doing.pray, post ?? doing.at, DETOUR);
  const { fighting } = ctx;
  // Whoever is to stay there whatever attacks, is not driven off on the way either.
  ctx.steadfast = doing.go !== undefined && wait > 0;
  if (ctx.steadfast) ctx.fighting = true;
  const problem = await approach(ctx, about, post ? { ...doing, at: post } : doing);
  ctx.fighting = fighting;
  if (problem) return problem;
  if (isVain()) return null;
  if (doing.make) {
    const [, amount = 1] = gets.find(([item]) => item === doing.make) ?? [];
    const left = amount - count(player.now!, doing.make);
    const args = { product: doing.make, amount: left, level: null, area: null };
    const made = await make.run(ctx, args);
    return made.status === 'done' ? null : made;
  }
  if (doing.buy) return buy(ctx, doing.buy, doing.at, wanted[doing.buy] ?? 1);
  if (doing.kill) {
    const { by } = doing;
    const since = lastMessage(player.now!);
    const isOver = () => (says ? hasSaid(memory, says, since) : isTold());
    const begin = () => kill(ctx, doing.kill!, doing, wanted, isOver);
    const isShot = by && 'bow' in by && isAble(player, by);
    const failed = await (isShot ? shoot(ctx, by, begin) : begin());
    // Whoever comes next is not run away from either.
    ctx.fighting = foe !== undefined;
    // Broken off for want of food: whoever still fights has nothing to say.
    return failed ?? (wait > 0 && !isFought(player.now!) ? talkOn(ctx, doing, wait) : null);
  }
  if (doing.take) {
    let failed: Problem;
    do failed = await take(ctx, doing.take, doing, acted);
    while (!failed && gets.length > 0 && !isMet());
    return failed;
  }
  if (cast && !about) {
    acted();
    const outcome = await player.do({ do: 'cast', spell: cast, target: null });
    if (outcome.status === 'failed') return outcome.reason;
    return talkOn(ctx, doing, wait);
  }
  if (!about) {
    // Nothing to do but to wait there, for something that may be heard.
    const { me } = player.now!;
    const isCarriedOff = (s: Snapshot) => s.me.level !== me.level || distance(s.me, me) > THROWN;
    ctx.patient = ctx.fighting = true;
    for (let i = 0; i < wait * (doing.times ?? 1) && !isMet(); i++) {
      if (isCarriedOff(player.now!)) break;
      await player.next();
    }
    ctx.patient = ctx.steadfast = false;
    ctx.fighting = fighting;
    return null;
  }
  if (ctx.hurry && choose.length > 0) await shakeOff(ctx);
  ctx.ownDialogue = true;
  try {
    let vain = 0;
    const used = new Map<string, number>();
    const isMetAlready = isMet();
    // A door may have stayed shut because of a fight, or because luck decides.
    const isOver = (i: number) =>
      into ? i >= TRIES || isOpenTo(player, player.now!, into) : i >= times || isMet();
    for (let i = 0; i === 0 || !isOver(i); i++) {
      if (doing.maybe && !isThere(about)) break;
      if (i > 0 && gets.length > 0 && isFull(player.now!)) await clear(player, had, wanted);
      if (doing.beat) await onBeat(ctx, doing.beat);
      const before = JSON.stringify(player.now!.inventory);
      const since = lastMessage(player.now!);
      const isSaid = () => says !== undefined && hasSaid(memory, says, since);
      const isEnd = () => doing.until !== undefined && isTold();
      const isDone = () => isSaid() || isEnd() || (!isMetAlready && !doing.times && isMet());
      // Where it hurts so fast, there is no time to wait whether the character still gets there.
      const isStopped: Until = ({ me }, news) =>
        ctx.refuge && !me.moving && news.some((e) => e.type === 'hp' && e.to < e.from)
          ? 'Stopped.'
          : null;
      // Whoever is called up by it attacks at once, so there is no time to wait for its end.
      const known = new Set(player.now!.npcs.map((n) => n.id));
      const isInBag = !use && !cast && player.now!.inventory.some((i) => named(about)(i));
      const isCalledUp = ({ npcs }: Snapshot) =>
        isInBag && npcs.some((n) => n.target === 'me' && n.level > 0 && !known.has(n.id));
      const until: Until = into
        ? isThrough(player, into)
        : (now, news) =>
            isDone() ? 'Done.' : isCalledUp(now) ? 'Somebody attacks.' : isStopped(now, news);
      const failed = await act(
        ctx,
        about,
        talk ? { ...doing, option: TALK } : doing,
        (id, found) => {
          acted();
          if (cast) return { do: 'cast', spell: cast, target: id };
          if (use) return { do: 'use', item: toUse(player.now!, use)?.id ?? '', target: id };
          const name = found.options.find(isOption(talk ? TALK : (option ?? '')));
          return { do: 'interact', target: id, option: name ?? option ?? '' };
        },
        used,
        came,
        until,
      );
      if (failed && (await regain(ctx, since))) {
        i--;
        continue;
      }
      if (failed && (gets.length === 0 || ++vain >= VAIN)) return failed;
      // The same talk follows at once, so its end need not be waited for.
      const isAgain = talk !== undefined && doing.times !== undefined && i < times - 1;
      const stopped = await talkOn(ctx, doing, wait, foe, isAgain ? 1 : undefined);
      ctx.ownDialogue = true;
      if (stopped) return stopped;
      if (isSaid()) return null;
      if (await regain(ctx, since)) i--;
      if (gets.length > 0 && !doing.times) {
        const isRoomy = ([item]: [string, number]) =>
          player.world?.stacks(item) && count(player.now!, item) > 0;
        if (JSON.stringify(player.now!.inventory) !== before) vain = 0;
        // Nothing more fits in, so trying on brings nothing.
        else if (!use && isFull(player.now!) && !gets.some(isRoomy)) return 'The bag is full.';
        else if (++vain >= VAIN) return `It does not bring ${gets.map(([n]) => n).join(', ')}.`;
      }
      if (use && !toUse(player.now!, use)) break;
    }
    return says ? `The game does not say "${says}".` : null;
  } finally {
    ctx.ownDialogue = false;
  }
}
