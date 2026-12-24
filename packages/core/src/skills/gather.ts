import type { Snapshot, Spot, Tile, World } from '@harness/protocol';
import {
  distance,
  findResource,
  isFood,
  isGathered,
  places,
  sources,
  type Resource,
} from '../facts.ts';
import { DISTURBED } from '../player.ts';
import { isBroken } from '../random-events.ts';
import { describeThreats, isSafe } from '../threats.ts';
import { bankNear, locate, traveller } from '../whereabouts.ts';
import { drop, useBank } from './bank.ts';
import { bestTool } from './gear.ts';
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

/** Sources further than this from the work place are left alone. */
const AREA = 30;
const RESPAWN_TICKS = 40;
const FRUITLESS = 8;
/** Return trips to expect when choosing a place to work. */
const BANK_TRIPS = 6;

/** A bank this near is worth a visit before starting, to be rid of what is not needed. */
const BANK_NEAR = 20;

/** Work this far from a bank wants a good reason, if there is some nearer to one. */
const BANK_FAR = 40;

/** Other places to name: enough for a choice. */
const MOST_NAMED = 3;

/** Fewer things than this are not worth a walk to the bank. They go along with the next load. */
const SMALL_LOAD = 14;

const hasTool = (s: Snapshot, r: Resource) =>
  [...s.inventory, ...s.worn].some((i) => r.tool.test(i.name));

/** Where to work: the area asked for, or where there is the least walking to do. */
function workplace(
  world: World | null,
  s: Snapshot,
  r: Resource,
  area: string | null,
  banks: boolean,
) {
  if (area) return locate(world, s, area);
  const near = sources(s, r)[0];
  const here = { name: 'here', x: near?.x ?? 0, z: near?.z ?? 0, level: s.me.level };
  const known = places.filter((p) => p.has.includes(r.item)).map((p) => ({ ...p, level: 0 }));
  const all = near && near.steps! <= AREA ? [here, ...known] : known;
  // The way there is walked once, the way to the bank again and again.
  const cost = (p: Spot) =>
    distance(s.me, p) + (banks ? BANK_TRIPS * distance(p, bankNear(world, s, p)) : 0);
  const [best] = all.map((p) => ({ p, cost: cost(p) })).sort((a, b) => a.cost - b.cost);
  return best?.p ?? null;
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
  return hasTool(player.now!, r);
}

/** What this job does not need: anything but its tool, the parts of a broken one, and food. */
function unneeded(s: Snapshot, r: Resource): (i: { name: string }) => boolean {
  const food = new Set(s.inventory.filter(isFood).map((i) => i.name));
  return ({ name }) => !r.tool.test(name) && !/axe (handle|head)$/i.test(name) && !food.has(name);
}

/** Bank all that the job does not need, and take the tool out if it is there. */
function visitBank(ctx: Ctx, r: Resource): Promise<SkillEnd> {
  const s = ctx.player.now!;
  return useBank(ctx, unneeded(s, r), (holds) => {
    if (hasTool(ctx.player.now!, r)) return [];
    const tool = bestTool(
      holds.filter((name) => r.tool.test(name)),
      s.stats[r.skill]?.level ?? 1,
    );
    return tool ? [{ item: tool, amount: 1 }] : [];
  });
}

/** Whether the bank may hold the tool, as far as is known. */
const bankMayHave = ({ player }: Ctx, r: Resource) =>
  player.bank === null || Object.keys(player.bank).some((name) => r.tool.test(name));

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

/** What the model may not have known when it chose the place, or null if nothing speaks against it. */
function doubts(world: World | null, s: Snapshot, r: Resource, args: GatherArgs): string | null {
  const place = args.area ? locate(world, s, args.area) : null;
  if (!place) return null;
  const toBank = (p: Tile) => {
    const spot = { x: p.x, z: p.z, level: 0 };
    return distance(spot, bankNear(world, s, spot));
  };
  const others = places.filter((p) => p.name !== place.name && p.has.includes(r.item));
  const known = places.find((p) => p.name === place.name);
  const found = world?.around('item', r.item, place, AREA, traveller(s));
  const says: string[] = [];
  let better = others;
  if (found?.here === 0) {
    const { nearest } = found;
    says.push(`No ${r.item} can be had within ${AREA} tiles of ${place.name}.`);
    if (nearest && others.length === 0) {
      says.push(
        `The nearest is at ${nearest.x},${nearest.z},${nearest.level}, near ${nearest.name}.`,
      );
    }
  } else if (known && !known.has.includes(r.item) && others.length > 0) {
    const has = known.has.length > 0 ? `, but for ${known.has.join(', ')}` : '';
    says.push(`${place.name} is not known for ${r.item}${has}.`);
    if (found)
      says.push(`The map has some around it all the same: ${found.here} within ${AREA} tiles.`);
  } else better = [];
  if (args.when_full === 'bank' && found?.here !== 0) {
    const far = toBank(place);
    const nearer = others.filter((p) => toBank(p) < far / 2);
    if (far > BANK_FAR && nearer.length > 0) {
      says.push(`${place.name} is ${far} tiles from a bank.`);
      better = nearer;
    }
  }
  if (says.length === 0) return null;
  const list = better
    .map((p) => ({ name: p.name, far: toBank(p) }))
    .sort((a, b) => a.far - b.far)
    .slice(0, MOST_NAMED)
    .map((p) => `${p.name} (${p.far <= 5 ? 'by a bank' : `${p.far} tiles from a bank`})`);
  if (list.length > 0) says.push(`Known for ${r.item}: ${list.join(', ')}.`);
  return says.join(' ');
}

async function run(ctx: Ctx, args: GatherArgs): Promise<SkillEnd> {
  const { player } = ctx;
  const r = findResource(args.resource)!;
  const start = { s: await player.state(), at: Date.now() };
  const doubt = warnOnce(
    player,
    `gather ${r.item} at ${args.area}`,
    doubts(player.world, start.s, r, args),
  );
  if (doubt) return doubt;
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
  const found = workplace(player.world, start.s, r, args.area, args.when_full === 'bank');
  if (!found) return blocked(`No place is known for ${r.item}. Name an area.`);
  let base: Tile & { name: string; level: number } = found;
  const bank = bankNear(player.world, start.s);
  const junk = start.s.inventory.some(unneeded(start.s, r));
  if (args.when_full === 'bank' && junk && distance(bank, start.s.me) <= BANK_NEAR) {
    const rid = await visitBank(ctx, r);
    if (rid.status !== 'done') return rid;
    held = count(player.now!, r.item);
  }
  const useless = new Set<string>();
  let fruitless = 0;
  let waited = 0;
  /** Where something was gathered last. The middle of the work place may be well beyond it. */
  let last: typeof base | null = null;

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

    if (!hasTool(s, r) && !(await repairTool(ctx, r))) {
      if (bankMayHave(ctx, r)) {
        const fetched = await visitBank(ctx, r);
        if (fetched.status !== 'done') return fetched;
      }
      if (hasTool(player.now!, r)) continue;
      const buy = whereToBuy(player, r.tool, s.stats[r.skill]?.level ?? 1);
      return blocked(
        `There is no tool for ${r.item}, neither in the bag nor in the bank.${mending(ctx, r)} ${buy}`,
      );
    }
    if (isFull(s)) {
      if (args.when_full === 'stop') return done(`The bag is full. ${got()} ${r.item} in all.`);
      if (args.when_full === 'drop') {
        ctx.progress(share, `Dropping ${r.item}`);
        await drop(ctx, [r.item]);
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

    const [target] = sources(s, r).filter(
      (t) => !useless.has(t.id) && distance(t, base) <= AREA && isSafe(s, t),
    );
    if (!target) {
      if (distance(s.me, base) > 6) {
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
          `There is no ${r.item} to be had near ${base.name}.${why ? ` In the way: ${why}.` : ''}`,
        );
      }
      continue;
    }
    ctx.within = null;
    if (base.name === 'here' && got() === 0) base = { ...base, x: target.x, z: target.z };

    const before = got();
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
    if (no && hasTool(player.now!, r)) return blocked(no);
    if (got() > before) {
      last = { ...base, x: target.x, z: target.z, level: s.me.level };
      fruitless = 0;
      waited = 0;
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
    const r = findResource(resource);
    if (!r) return `Unknown resource "${resource}".`;
    const level = s.stats[r.skill]?.level ?? 1;
    if (level < r.level) return `${r.item} needs level ${r.level} ${r.skill}; it is ${level} now.`;
    if (area) {
      const place = locate(world, s, area);
      if (!place) return `Unknown place "${area}".`;
      // With the map at hand, `doubts` knows better.
      const known = world ? null : places.find((p) => p.name === place.name);
      // The rocks of the known places are all listed. Trees are not.
      if (known && 'kinds' in r.source && !known.has.includes(r.item)) {
        const names = places.filter((p) => p.has.includes(r.item)).map((p) => p.name);
        return `${known.name} has no ${r.item}. It is at: ${names.join(', ') || 'no known place'}.`;
      }
    }
    return null;
  },
  run,
};
