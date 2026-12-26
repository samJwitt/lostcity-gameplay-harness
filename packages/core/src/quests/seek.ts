import type { Doing, GameEvent, NpcSeen, Spot } from '@harness/protocol';
import { distance, named } from '../facts.ts';
import type { Player } from '../player.ts';
import { words, type Ctx } from '../skills/skill.ts';
import { travelTo } from '../skills/travel.ts';
import { traveller } from '../whereabouts.ts';

/** What is sought may go elsewhere, so this often in all. */
const MOST_ASKED = 80;
/** How far to go as long as nobody knows where it ends. */
const FAR = 48;
/** What is sought may walk about, and be so far on the other side of where it was. */
const DRIFT = 6;
/** How far around the best place to look for one to get to, in steps of so many tiles. */
const ROUND = 24;
const RING = 3;
const MOST_SILENT = 5;
/** Something may stand on the very tile. */
const BESIDE = 2;

/** Which way a text points: east and north are 1, west and south are -1. */
function sidesOf(text: string): { x: number; z: number } {
  const [, z] = /\b(north|south)/i.exec(text) ?? [];
  const [, x] = /\b(?:(?:north|south)-?)?(east|west)\b/i.exec(text) ?? [];
  const sign = (word: string | undefined, plus: string) =>
    word === undefined ? 0 : word.toLowerCase() === plus ? 1 : -1;
  return { x: sign(x, 'east'), z: sign(z, 'north') };
}

/** Between which columns or rows it is, as far as is known. */
interface Range {
  from: number;
  to: number;
}
const anywhere = (): Range => ({ from: -Infinity, to: Infinity });

/** What is known of it when it is on that side of somewhere: 1 for beyond, -1 for before it. */
function narrow({ from, to }: Range, at: number, side: number): Range {
  if (side === 0) return { from: at, to: at };
  if (side > 0) return { from: at + 1, to: to > at ? to : at + DRIFT };
  return { from: from < at ? from : at - DRIFT, to: at - 1 };
}

const middle = ({ from, to }: Range) =>
  from === -Infinity ? to - FAR : to === Infinity ? from + FAR : Math.round((from + to) / 2);

/** The tile nearest to a place that one can get to and has not been at, or null. */
function nearest({ world, now }: Player, x: number, z: number, been: Spot[]): Spot | null {
  const { me } = now!;
  for (let away = 0; away <= ROUND; away += RING) {
    for (const dx of away ? [0, away, -away] : [0]) {
      for (const dz of away ? [0, away, -away] : [0]) {
        const spot = { x: x + dx, z: z + dz, level: me.level };
        if (away > 0 && dx === 0 && dz === 0) continue;
        if (been.some((at) => distance(at, spot) <= BESIDE)) continue;
        const short = world ? world.route(me, spot, traveller(now!))?.short : 0;
        if (short !== undefined && short <= BESIDE) return spot;
      }
    }
  }
  return null;
}

/** Whoever is so called and in view on that side, or null. */
function inView({ now }: Player, name: string | undefined, sides: { x: number; z: number }) {
  if (!name) return null;
  const { x, z } = now!.me;
  // It may have gone on since the answer.
  const isThere = (n: NpcSeen) => (n.x - x) * sides.x >= -BESIDE && (n.z - z) * sides.z >= -BESIDE;
  const all = now!.npcs.filter((n) => named(name)(n) && isThere(n));
  return all.sort((a, b) => distance(a, now!.me) - distance(b, now!.me))[0] ?? null;
}

/**
 * Go where something in the bag says: its `option` names a direction each time, until it names
 * none any more. Each answer halves the ground where it can be. If what it leads to is known, it is
 * followed as soon as it is in view. Returns why it did not work, or null.
 */
export async function seek(
  ctx: Ctx,
  { seek: name, option = '', on }: Doing,
): Promise<string | null> {
  const { player } = ctx;
  let ground = { x: anywhere(), z: anywhere() };
  let been: Spot[] = [];
  let silent = 0;
  for (let i = 0; i < MOST_ASKED; i++) {
    const item = player.now!.inventory.find((slot) => slot.name === name);
    if (!item) return `${name} is not in the bag.`;
    const answer = (news: GameEvent[]) => words(news).join(' ');
    // It may have nothing to say to whoever stands on the very tile, and is asked again.
    ctx.patient = true;
    const { events } = await player
      .do({ do: 'interact', target: item.id, option }, (_, news) =>
        answer(news) ? 'It has answered.' : null,
      )
      .finally(() => void (ctx.patient = false));
    const said = answer(events);
    if (!said) {
      if (++silent > MOST_SILENT) return `${name} says nothing.`;
      continue;
    }
    silent = 0;
    const sides = sidesOf(said);
    if (sides.x === 0 && sides.z === 0) return null;
    if (/elsewhere/i.test(said)) {
      ground = { x: anywhere(), z: anywhere() };
      been = [];
    }
    const { x, z, level } = player.now!.me;
    been.push({ x, z, level });
    ground = { x: narrow(ground.x, x, sides.x), z: narrow(ground.z, z, sides.z) };
    const seen = inView(player, on, sides);
    const spot =
      (seen && nearest(player, seen.x, seen.z, [])) ??
      nearest(player, middle(ground.x), middle(ground.z), been);
    ctx.progress(null, `${name}: ${said}`);
    if (!spot) return `There is no way on to where ${name} points: ${said}`;
    const there = await travelTo(ctx, { name: 'where it points', ...spot }, BESIDE);
    if (there.status !== 'done') return there.reason;
  }
  return `${name} leads nowhere.`;
}
