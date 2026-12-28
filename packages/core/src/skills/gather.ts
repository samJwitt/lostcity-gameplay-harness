import type { Resource, Snapshot, Spot, Tile } from '@harness/protocol';
import {
  comesWith,
  distance,
  findResource,
  isFood,
  isGathered,
  resources,
  serves,
  sources,
} from '../facts.ts';
import { bagOf, together } from '../recipes.ts';
import { DISTURBED, type Player } from '../player.ts';
import { isBroken } from '../random-events.ts';
import { describeThreats, isSafe, isWeak } from '../threats.ts';
import { bankNear, locate, traveller } from '../whereabouts.ts';
import {
  AREA,
  callSpot,
  condition,
  elsewhere,
  look,
  quietWork,
  risk,
  HAUNT,
  isRare,
  workplacesFor,
} from '../workplaces.ts';
import { useBank } from './bank.ts';
import { drop } from './tidy.ts';
import { bestTool } from './gear.ts';
import { findsFor, isMeant, pick } from './pick.ts';
import { whereToBuy } from './shop.ts';
import {
  blocked,
  count,
  done,
  isFull,
  warnOnce,
  words,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { travelTo } from './travel.ts';
import { tally, type UntilArgs } from './until.ts';

export interface GatherArgs {
  resource: string;
  area: string | null;
  when_full: 'bank' | 'drop' | 'stop';
  until: UntilArgs;
}

/** A tree comes back sooner, and a whirlpool is a fishing spot again after 60 ticks. */
const RESPAWN_TICKS = 70;
/** What is no farther away than this has been seen, or is not there now. */
const IN_VIEW = 12;
const FRUITLESS = 8;
/** How long to wait for the knowledge pack, which is built when the app first starts. */
const PACK_TICKS = 200;

/** A bank this near is worth a visit before starting, to be rid of what is not needed. */
const BANK_NEAR = 20;

/** Fewer things than this are not worth a walk to the bank. They go along with the next load. */
const SMALL_LOAD = 14;

/** What the job needs and is neither carried nor worn. */
const lacking = (s: Snapshot, r: Resource) =>
  r.needs.filter((need) => ![...s.inventory, ...s.worn].some((i) => serves(i.name, need)));
const isEquipped = (s: Snapshot, r: Resource) => lacking(s, r).length === 0;

type Base = Spot & { name: string };

/** Where to work, and what the model may not know about the place that it asked for. */
function whereToWork(
  player: Player,
  r: Resource,
  { area, when_full }: GatherArgs,
): { base: Base; site?: Spot; doubt: string | null } | null {
  const { world } = player;
  const s = player.now!;
  const banks = when_full === 'bank';
  if (area) {
    const place = locate(world, s, area)!;
    if (!world) return { base: place, doubt: null };
    const { at, ...found } = look(world, s, r, place, banks);
    return { base: { x: at.x, z: at.z, level: at.level, name: place.name }, ...found };
  }
  const best = world && workplacesFor(world, s, r, banks)[0];
  if (best) {
    const { x, z, level } = best;
    const base = { x, z, level, name: callSpot(world, best) };
    return { base, doubt: risk(world, s, r, best) };
  }
  const near = sources(s, r)[0];
  return near
    ? { base: { name: 'here', x: near.x, z: near.z, level: s.me.level }, doubt: null }
    : null;
}

/** The head of an axe or pickaxe can fly off. Find it and put it back. */
async function repairTool({ player }: Ctx, r: Resource): Promise<boolean> {
  const handle = () => player.now!.inventory.find((i) => /^(pick)?axe handle$/i.test(i.name));
  const head = () => player.now!.inventory.find((i) => /^(pick)?axe head$/i.test(i.name));
  if (!handle()) return false;
  if (!head()) {
    const lying = player.now!.ground.find((g) => /^(pick)?axe head$/i.test(g.name));
    if (!lying) return false;
    await player.do({ do: 'interact', target: lying.id, option: 'Take' });
  }
  const [a, b] = [head(), handle()];
  if (a && b) await player.do({ do: 'use', item: a.id, target: b.id });
  return isEquipped(player.now!, r);
}

/** What this job does not need: anything but its tool, the parts of a broken one, and food. */
function unneeded(s: Snapshot, r: Resource): (i: { name: string }) => boolean {
  const food = new Set(s.inventory.filter(isFood).map((i) => i.name));
  return ({ name }) =>
    !r.needs.some((need) => serves(name, need)) &&
    !/axe (handle|head)$/i.test(name) &&
    !food.has(name);
}

/** Bank all that the job does not need, and take the tool out if it is there. */
function visitBank(ctx: Ctx, r: Resource): Promise<SkillEnd> {
  const s = ctx.player.now!;
  return useBank(ctx, unneeded(s, r), (holds) =>
    lacking(ctx.player.now!, r).flatMap((need) => {
      const item = bestTool(
        holds.filter((name) => serves(name, need)),
        s.stats[r.skill]?.level ?? 1,
      );
      // One tool, but all of the bait.
      return item ? [{ item, amount: need === r.needs[0] ? 1 : null }] : [];
    }),
  );
}

/** Whether the bank may hold what is lacking, as far as is known. */
const bankMayHave = ({ player }: Ctx, r: Resource) => {
  const { bank } = player;
  const all = Object.keys(together(bagOf(player.now!), bank));
  const holds = (need: string) => all.some((name) => serves(name, need));
  return bank === null || lacking(player.now!, r).every(holds);
};

/** Who mends a tool that a random event broke, if there is one. */
function mending({ player }: Ctx, r: Resource): string {
  const { inventory, worn } = player.now!;
  const all = [...inventory, ...worn].map((i) => i.name).concat(Object.keys(player.bank ?? {}));
  const broken = all.find(
    (name) => isBroken(name) && / pickaxe$/i.test(name) === (r.skill === 'mining'),
  );
  if (!broken || r.skill === 'fishing') return '';
  const who = r.skill === 'mining' ? 'Nurmof in the Dwarven Mine' : 'Bob in Lumbridge';
  return ` The ${broken.toLowerCase()} can be mended: talk to ${who}, who takes coins for it.`;
}

/**
 * Whether the character would have to run again here: it had to run twice, or is still weak and
 * whoever it ran from is there most of the time.
 */
const isHaunted = ({ player, fled }: Ctx, r: Resource, at: Tile) =>
  [...fled.values()].some(
    (who) =>
      distance(who, at) <= HAUNT &&
      (who.hits > 1 ||
        (isWeak(player.now!) && !isRare(player.world, player.now!, r, at, who.name))),
  );

/**
 * Where else in the work place there may be some, out of view from where one has `looked`.
 * Fishing spots move, to where there are others.
 */
function lookout(ctx: Ctx, r: Resource, base: Base, looked: Tile[]): Spot | null {
  const { world, now } = ctx.player;
  const s = now!;
  if (!world || base.level !== s.me.level) return null;
  const alike = r.skill === 'fishing' ? resources.filter((q) => q.skill === r.skill) : [r];
  const [next] = alike
    .flatMap(({ item }) => world.sources(item, base, AREA))
    .filter((at) => looked.every((from) => distance(from, at) > IN_VIEW))
    .filter((at) => isSafe(s, at) && !isHaunted(ctx, r, at))
    .sort((a, b) => distance(a, s.me) - distance(b, s.me));
  return next ?? null;
}

/** What to do now is for the model to decide. */
function drivenOff({ player, fled }: Ctx, r: Resource, base: Base): SkillEnd {
  const { world } = player;
  const s = player.now!;
  const who = [...fled.values()].map((w) => `${w.name}, level ${w.level}`).join(' and ');
  const places = world ? quietWork(world, s, r, [base, ...fled.values()]) : '';
  return {
    status: 'interrupted',
    reason: `Ran away from ${who}, who attacks at the ${r.item} near ${base.name} and would do so again. ${condition(s)}${places}`,
  };
}

/** What it takes to get to the only places where something is, if those are shut off by a quest. */
function shutOff({ world, now }: Player, { item }: Resource): string | null {
  if (!world) return null;
  const who = traveller(now!);
  const all = { ...who, quests: world.quests.map((q) => q.name) };
  const place = world.workplaces(now!.me, all).find((w) => w.item === item);
  const what = place && world.missing(now!.me, place, who);
  return what ? `There is no way to ${item} yet: that takes ${what}.` : null;
}

async function run(ctx: Ctx, args: GatherArgs): Promise<SkillEnd> {
  const { player } = ctx;
  for (let i = 0; !player.world && resources.length === 0 && i < PACK_TICKS; i++) {
    ctx.progress(null, 'Waiting for the knowledge pack');
    ctx.patient = true;
    await player.next();
    ctx.patient = false;
  }
  const start = { s: await player.state(), at: Date.now() };
  // Before there was a pack, nothing could be said about it.
  const no = gather.check!(start.s, args, player.world);
  if (no) return blocked(no);
  const r = findResource(args.resource);
  if (!r || isMeant(player.world, args.resource, args.area)) {
    if (findsFor(player.world, args.resource).length > 0) return pick(ctx, args.resource, args);
  }
  if (!r) return blocked('What can be gathered is not known, because there is no knowledge pack.');
  const work = whereToWork(player, r, args);
  if (!work) return blocked(shutOff(player, r) ?? `No place is known for ${r.item}. Name an area.`);
  const how = isWeak(start.s) ? ' while weak' : '';
  // The same place may be asked for again by another name.
  const { x, z } = work.site ?? work.base;
  const doubt = warnOnce(player, `gather ${r.item} at ${x},${z}${how}`, work.doubt);
  if (doubt) return doubt;
  let { base } = work;
  let total = 0;
  let held = count(start.s, r.item);
  /** How many have been gathered. Counts what appears in the bag, however much is dropped. */
  const got = () => {
    const now = count(player.now!, r.item);
    total += Math.max(0, now - held);
    held = now;
    return total;
  };
  const state = () =>
    tally(args.until, r.skill, start, { s: player.now!, at: Date.now(), count: got() });
  const bank = bankNear(player.world, start.s);
  const junk = start.s.inventory
    .filter((i) => !player.unbankable.has(i.name))
    .some(unneeded(start.s, r));
  if (args.when_full === 'bank' && junk && distance(bank, start.s.me) <= BANK_NEAR) {
    const rid = await visitBank(ctx, r);
    if (rid.status !== 'done') return rid;
    held = count(player.now!, r.item);
  }
  const useless = new Set<string>();
  let fruitless = 0;
  let waited = 0;
  /** Where something was gathered last. The middle of the work place may be well beyond it. */
  let last: Base | null = null;
  /** From where there was none in view since then. */
  let looked: Tile[] = [];

  for (;;) {
    const s = player.now!;
    const { share, over } = state();
    ctx.within = share;
    if (over) {
      const reason = `${over} ${got()} ${r.item} in all.`;
      const load = s.inventory.filter(isGathered).length;
      if (args.when_full !== 'bank' || load === 0) return done(reason);
      const near = distance(bankNear(player.world, s), s.me) <= BANK_NEAR;
      if (load < SMALL_LOAD && !near) return done(`${reason} The last ${load} are in the bag.`);
      // Bring in the last load too.
      const banked = await visitBank(ctx, r);
      return banked.status === 'done' ? done(`${reason} ${banked.reason}`) : banked;
    }
    ctx.progress(share, `${r.item}: ${got()} so far`);

    if (!isEquipped(s, r) && !(await repairTool(ctx, r))) {
      if (bankMayHave(ctx, r)) {
        const fetched = await visitBank(ctx, r);
        if (fetched.status !== 'done') return fetched;
      }
      const missing = lacking(player.now!, r);
      if (missing.length === 0) continue;
      const level = s.stats[r.skill]?.level ?? 1;
      const buy = missing.map((need) => `${need}: ${whereToBuy(player, need, level)}`).join(' ');
      return blocked(
        `${r.item} cannot be had without ${missing.join(' and ')}, which is neither in the bag nor in the bank.${mending(ctx, r)} ${buy}`,
      );
    }
    if (isFull(s)) {
      if (args.when_full === 'stop') return done(`The bag is full. ${got()} ${r.item} in all.`);
      if (args.when_full === 'drop') {
        ctx.progress(share, `Dropping ${r.item}`);
        await drop(
          ctx,
          comesWith(r).map((q) => q.item),
        );
        if (isFull(player.now!)) return blocked(`The bag is full of things other than ${r.item}.`);
      } else {
        const banked = await visitBank(ctx, r);
        if (banked.status !== 'done') return banked;
        if (isFull(player.now!)) return blocked(`The bag is full of things other than ${r.item}.`);
        const back = await travelTo(ctx, last ?? base, 10);
        if (back.status !== 'done') return back;
      }
      continue;
    }

    const usable = sources(s, r).filter(
      (t) => !useless.has(t.id) && distance(t, base) <= AREA && isSafe(s, t),
    );
    const target = usable.find((t) => !isHaunted(ctx, r, t));
    // Going back to whoever it ran away from would only make it run again.
    if (!target && (usable.length > 0 || isHaunted(ctx, r, base))) return drivenOff(ctx, r, base);
    if (!target) {
      const isNear = distance(s.me, base) <= AREA;
      if (isNear) looked.push({ x: s.me.x, z: s.me.z });
      const next = isNear && lookout(ctx, r, base, looked);
      if (next) {
        ctx.progress(share, `Looking for ${r.item}`);
        // Whether or not there is a way to it, once is enough.
        looked.push(next);
        await travelTo(ctx, { ...next, name: r.item }, 4);
      } else if (distance(s.me, base) > 6) {
        const there = await travelTo(ctx, base, 6);
        if (there.status !== 'done') return there;
      } else if (waited++ < RESPAWN_TICKS) {
        ctx.progress(share, `Waiting for more ${r.item}`);
        ctx.patient = true;
        await player.next();
        ctx.patient = false;
      } else {
        const why = describeThreats(s).join('; ');
        return blocked(
          `There is no ${r.item} to be had near ${base.name}.${why ? ` In the way: ${why}.` : ''}${player.world ? elsewhere(player.world, s, r, base) : ''}`,
        );
      }
      continue;
    }
    ctx.within = null;
    if (base.name === 'here' && got() === 0) base = { ...base, x: target.x, z: target.z };

    const before = got();
    const xp = () => player.now!.stats[r.skill]?.xp ?? 0;
    const learned = xp();
    const heard: string[] = [];
    const outcome = await player.do(
      { do: 'interact', target: target.id, option: r.option },
      (now, news) => {
        heard.push(...words(news));
        const { share: far, over: enough } = state();
        ctx.progress(far, `${r.item}: ${got()} so far`);
        if (enough) return 'Enough.';
        if (isFull(now)) return 'The bag is full.';
        const still = [...now.scenery, ...now.npcs].some((t) => t.id === target.id);
        return still ? null : 'It ran out.';
      },
    );
    const no = heard.find((t) => /you need an? .*(level|axe|pickaxe)/i.test(t));
    if (no && isEquipped(player.now!, r)) return blocked(no);
    // Another fish than the one that was wanted shows that the place is right.
    if (got() > before || xp() > learned) {
      last = { ...base, x: target.x, z: target.z, level: s.me.level };
      fruitless = 0;
      waited = 0;
      looked = [];
    } else if (outcome.reason !== DISTURBED) {
      if (outcome.status !== 'ok') useless.add(target.id);
      if (++fruitless >= FRUITLESS) {
        return {
          status: 'stuck',
          reason: `${FRUITLESS} tries gave no ${r.item}. ${outcome.reason}`,
        };
      }
    }
  }
}

export const gather: Skill<GatherArgs> = {
  check(s, { resource, area }, world) {
    // It may still be on its way, and is waited for.
    if (!world && resources.length === 0) return null;
    if (area && !locate(world, s, area)) return `Unknown place "${area}".`;
    const r = findResource(resource);
    const isFound = findsFor(world, resource).length > 0;
    if (isFound && (!r || isMeant(world, resource, area))) return null;
    if (!r) return `Unknown resource "${resource}".`;
    const level = s.stats[r.skill]?.level ?? 1;
    if (level < r.level) return `${r.item} needs level ${r.level} ${r.skill}; it is ${level} now.`;
    return null;
  },
  run,
};
