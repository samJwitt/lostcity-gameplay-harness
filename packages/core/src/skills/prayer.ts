import type { Snapshot, Spot } from '@harness/protocol';
import { distance } from '../facts.ts';
import type { Player } from '../player.ts';
import { ALTAR, altarOnWay, isLow } from '../prayers.ts';
import type { Ctx } from './skill.ts';
import { travelTo } from './travel.ts';

/** The game answers this soon to a button that was pressed. */
const ANSWER_TICKS = 2;
/** Nor does it take longer until a drink helps. */
const DRINK_TICKS = 3;
/** So many steps farther to walk are always worth it, */
export const DETOUR = 60;
/** and so many with no points left: some minutes, which a potion takes longer to make. */
const FARTHEST = 500;
/** With so few points left it is time to drink: they last half a minute, and a dose is no waste. */
const DRINK_AT = 5;
const POTION = /^Prayer potion ?\((\d)\)$/;

export const isPrayerPotion = (i: { name: string }) => POTION.test(i.name);
/** How many doses are in it. */
export const dosesOf = (i: { name: string }) => Number(POTION.exec(i.name)?.[1] ?? 0);
export const dosesIn = (s: Snapshot) => s.inventory.reduce((n, i) => n + dosesOf(i) * i.count, 0);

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

/**
 * Have these prayers on, as far as they can be and are not, and none of those in `off`. Each ends
 * those that do not go with it by itself.
 */
export async function pray(player: Player, on: string[], off: string[] = []): Promise<void> {
  const pressed = [
    ...off.filter((name) => isPraying(player, name)),
    ...on.filter((name) => canPray(player, name) && !isPraying(player, name)),
  ];
  if (pressed.length === 0) return;
  await toggle(
    player,
    pressed.map((name) => player.world!.prayers[name]!.variable),
  );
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
  player.now!.inventory.some(isPrayerPotion);

/**
 * Drink a dose of a prayer potion, from the one with the fewest. False if that gave no points: it
 * does not wait for them, as there may be a need to eat.
 */
export async function drink(player: Player): Promise<boolean> {
  const s = player.now!;
  const [potion] = s.inventory.filter(isPrayerPotion).sort((a, b) => a.name.localeCompare(b.name));
  if (!potion) return false;
  const isBetter = () => pointsOf(player.now!) > pointsOf(s);
  await player.do({ do: 'interact', target: potion.id, option: 'Drink' }, (now) =>
    isBetter() ? 'Drunk.' : now.tick >= s.tick + DRINK_TICKS ? 'It gave no points.' : null,
  );
  return isBetter();
}

/**
 * Before a fight with one of these prayers: go by an altar if there are few points left. The fewer
 * there are, the farther it may be. Without one in reach, the fight goes on all the same.
 */
export async function fillUp(
  ctx: Ctx,
  prayers: string[],
  goal: Spot | undefined,
  most?: number,
): Promise<boolean> {
  const { player, fighting } = ctx;
  const { world, mayEnterWilderness } = player;
  const s = player.now!;
  const { level = 1 } = s.stats['prayer'] ?? {};
  if (!world || !prayers.some((p) => knows(player, p)) || !isLow(s)) return false;
  const lacking = 1 - pointsOf(s) / level;
  const reach = most ?? Math.max(DETOUR, Math.round(FARTHEST * lacking));
  const altar = altarOnWay(world, s, goal ?? s.me, reach, mayEnterWilderness);
  if (!altar) return false;
  // Not everybody on the way there is worth a fight.
  ctx.fighting = false;
  try {
    const { x, z, level: floor } = altar;
    const there = await travelTo(ctx, { name: 'the altar', x, z, level: floor }, 2);
    if (there.status !== 'done') return false;
    const kinds = world.stationKinds.find((k) => k.kind === ALTAR)?.ids ?? [];
    const seen = player
      .now!.scenery.filter((l) => kinds.includes(l.kind) && l.options.includes('Pray-at'))
      .sort((a, b) => distance(a, altar) - distance(b, altar))[0];
    if (!seen) return false;
    await player.do({ do: 'interact', target: seen.id, option: 'Pray-at' }, (now) =>
      pointsOf(now) >= level ? 'Recharged.' : null,
    );
    return pointsOf(player.now!) >= level;
  } finally {
    ctx.fighting = fighting;
  }
}
