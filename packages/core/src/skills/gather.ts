import type { Snapshot, Tile } from '@harness/protocol';
import {
  distance,
  findPlace,
  findResource,
  isGathered,
  nearestPlace,
  places,
  sources,
  type Resource,
} from '../facts.ts';
import { DISTURBED } from '../player.ts';
import { describeThreats, isSafe } from '../threats.ts';
import { drop, useBank } from './bank.ts';
import {
  blocked,
  count,
  done,
  isFull,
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

const hasTool = (s: Snapshot, r: Resource) =>
  [...s.inventory, ...s.worn].some((i) => r.tool.test(i.name));

/** Where to work: the area asked for, or where there is the least walking to do. */
function workplace(s: Snapshot, r: Resource, area: string | null, banks: boolean) {
  if (area) return findPlace(area, s.me);
  const near = sources(s, r)[0];
  const here = { name: 'here', x: near?.x ?? 0, z: near?.z ?? 0, level: s.me.level };
  const known = places.filter((p) => p.has.includes(r.item)).map((p) => ({ ...p, level: 0 }));
  const all = near && near.steps! <= AREA ? [here, ...known] : known;
  // The way there is walked once, the way to the bank again and again.
  const cost = (p: Tile) => {
    const bank = nearestPlace(p, (b) => b.bank === true)!;
    return distance(s.me, p) + (banks ? BANK_TRIPS * distance(p, bank) : 0);
  };
  return all.sort((a, b) => cost(a) - cost(b))[0] ?? null;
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

async function run(ctx: Ctx, args: GatherArgs): Promise<SkillEnd> {
  const { player } = ctx;
  const r = findResource(args.resource)!;
  const start = { s: await player.state(), at: Date.now() };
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
  const found = workplace(start.s, r, args.area, args.when_full === 'bank');
  if (!found) return blocked(`No place is known for ${r.item}. Name an area.`);
  let base: Tile & { name: string; level: number } = found;
  const useless = new Set<string>();
  let fruitless = 0;
  let waited = 0;

  for (;;) {
    const s = player.now!;
    const { share, over } = state();
    ctx.within = share;
    if (over) {
      const reason = `${over} ${got()} ${r.item} in all.`;
      if (args.when_full !== 'bank' || !s.inventory.some(isGathered)) return done(reason);
      // Bring in the last load too.
      const banked = await useBank(ctx, isGathered);
      return banked.status === 'done' ? done(`${reason} ${banked.reason}`) : banked;
    }
    ctx.progress(share, `${r.item}: ${got()} so far`);

    if (!hasTool(s, r) && !(await repairTool(ctx, r))) {
      return blocked(`The tool for ${r.item} is missing.`);
    }
    if (isFull(s)) {
      if (args.when_full === 'stop') return done(`The bag is full. ${got()} ${r.item} in all.`);
      if (args.when_full === 'drop') {
        ctx.progress(share, `Dropping ${r.item}`);
        await drop(ctx, [r.item]);
        if (isFull(player.now!)) return blocked(`The bag is full of things other than ${r.item}.`);
      } else {
        const banked = await useBank(ctx, isGathered);
        if (banked.status !== 'done') return banked;
        if (isFull(player.now!)) return blocked(`The bag is full of things other than ${r.item}.`);
        const back = await travelTo(ctx, base, 10);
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
  check(s, { resource, area }) {
    const r = findResource(resource);
    if (!r) return `Unknown resource "${resource}".`;
    const level = s.stats[r.skill]?.level ?? 1;
    if (level < r.level) return `${r.item} needs level ${r.level} ${r.skill}; it is ${level} now.`;
    if (!hasTool(s, r) && !s.inventory.some((i) => /axe handle$/i.test(i.name))) {
      return `There is no tool for ${r.item} in the bag.`;
    }
    if (area && !findPlace(area, s.me)) return `Unknown place "${area}".`;
    return null;
  },
  run,
};
