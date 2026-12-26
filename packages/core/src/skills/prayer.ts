import type { Snapshot, Spot } from '@harness/protocol';
import { distance, ENOUGH_POINTS } from '../facts.ts';
import type { Player } from '../player.ts';
import { traveller } from '../whereabouts.ts';
import type { Ctx } from './skill.ts';
import { travelTo } from './travel.ts';

/** The game answers this soon to a button that was pressed. */
const ANSWER_TICKS = 2;
/** Nor does it take longer until a drink helps. */
const DRINK_TICKS = 3;
/** So many tiles farther to walk, at most. */
const DETOUR = 60;
const ALTAR = 'altar';
/** With so few points left it is time to drink: they last half a minute, and a dose is no waste. */
const DRINK_AT = 5;
const POTION = /^Prayer potion ?\(\d\)$/;

const pointsOf = (s: Snapshot) => s.stats['prayer']?.now ?? 0;

/** Whether the level is high enough for a prayer. */
const knows = ({ world, now }: Player, prayer: string): boolean =>
  (now!.stats['prayer']?.level ?? 1) >= (world?.prayers[prayer]?.level ?? Infinity);

/** Whether a prayer can be used now: with the level, some points, and the tab for it. */
export const canPray = (player: Player, prayer: string): boolean =>
  knows(player, prayer) && pointsOf(player.now!) > 0 && player.now!.openTabs.includes('prayer');

/** By the game's own variables, and not by what was pressed. */
export function isPraying({ world, now }: Player, prayer: string): boolean {
  const known = world?.prayers[prayer];
  return known !== undefined && (now!.prayers ?? []).includes(known.variable);
}

/** Press the buttons for these variables, each of which turns a prayer on or off. */
async function toggle(player: Player, variables: number[]): Promise<void> {
  const { tab } = player.now!;
  await player.send({ do: 'tab', tab: 'prayer' });
  await player.next();
  for (const variable of variables) {
    const button = player.now!.side?.buttons.find((b) => b.sets?.variable === variable);
    if (button) await player.send({ do: 'press', component: button.component });
  }
  await player.send({ do: 'tab', tab });
  // The client shows it at once, and the game may take it back.
  for (let i = 0; i < ANSWER_TICKS; i++) await player.next();
}

/** Turn a prayer on, if it can be and is not. It ends those that do not go with it by itself. */
export async function pray(player: Player, prayer: string): Promise<void> {
  if (!canPray(player, prayer) || isPraying(player, prayer)) return;
  await toggle(player, [player.world!.prayers[prayer]!.variable]);
}

/** Turn off all prayers, which would use up the points. */
export async function stopPraying(player: Player): Promise<void> {
  const on = player.now!.prayers ?? [];
  if (on.length > 0) await toggle(player, on);
}

/** Whether one of these could be used, if there were points left. */
export const isDrained = (player: Player, prayers: string[]): boolean =>
  pointsOf(player.now!) === 0 && prayers.some((p) => knows(player, p));

/** Whether the points are nearly gone, and there is a potion against that in the bag. */
export const couldDrink = (player: Player, prayers: string[]): boolean =>
  pointsOf(player.now!) <= DRINK_AT &&
  prayers.some((p) => knows(player, p)) &&
  player.now!.inventory.some((i) => POTION.test(i.name));

/**
 * Drink a dose of a prayer potion, from the one with the fewest. False if that gave no points: it
 * does not wait for them, as there may be a need to eat.
 */
export async function drink(player: Player): Promise<boolean> {
  const s = player.now!;
  const [potion] = s.inventory
    .filter((i) => POTION.test(i.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!potion) return false;
  const isBetter = () => pointsOf(player.now!) > pointsOf(s);
  await player.do({ do: 'interact', target: potion.id, option: 'Drink' }, (now) =>
    isBetter() ? 'Drunk.' : now.tick >= s.tick + DRINK_TICKS ? 'It gave no points.' : null,
  );
  return isBetter();
}

/**
 * Before a fight with one of these prayers: go by an altar if there are few points left and one is
 * near the way. Without that, the fight goes on all the same.
 */
export async function fillUp(ctx: Ctx, prayers: string[], goal: Spot | undefined): Promise<void> {
  const { player } = ctx;
  const { world } = player;
  const s = player.now!;
  const { level = 1 } = s.stats['prayer'] ?? {};
  if (!world || !prayers.some((p) => knows(player, p)) || pointsOf(s) >= level * ENOUGH_POINTS)
    return;
  const to = goal ?? s.me;
  const [altar] = world
    .stations(s.me, traveller(s))
    .filter((it) => it.kind === ALTAR)
    .map((it) => ({ ...it, more: it.way + distance(it, to) - distance(s.me, to) }))
    .filter((it) => it.more <= DETOUR)
    .sort((a, b) => a.more - b.more);
  if (!altar) return;
  const { x, z, level: floor } = altar;
  const there = await travelTo(ctx, { name: 'the altar', x, z, level: floor }, 2);
  if (there.status !== 'done') return;
  const kinds = world.stationKinds.find((k) => k.kind === ALTAR)?.ids ?? [];
  const seen = player
    .now!.scenery.filter((l) => kinds.includes(l.kind) && l.options.includes('Pray-at'))
    .sort((a, b) => distance(a, altar) - distance(b, altar))[0];
  if (!seen) return;
  await player.do({ do: 'interact', target: seen.id, option: 'Pray-at' }, (now) =>
    pointsOf(now) >= level ? 'Recharged.' : null,
  );
}
