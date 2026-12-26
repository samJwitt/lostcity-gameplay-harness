import type { Snapshot, Spot } from '@harness/protocol';
import { distance } from '../facts.ts';
import type { Player } from '../player.ts';
import { traveller } from '../whereabouts.ts';
import type { Ctx } from './skill.ts';
import { travelTo } from './travel.ts';

/** The game answers this soon to a button that was pressed. */
const ANSWER_TICKS = 2;
/** With less than this share of the points, an altar is worth going to before a fight. */
const LOW = 0.7;
/** So many tiles farther to walk, at most. */
const DETOUR = 60;
const ALTAR = 'altar';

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

/**
 * Before a fight with one of these prayers: go by an altar if there are few points left and one is
 * near the way. Without that, the fight goes on all the same.
 */
export async function fillUp(ctx: Ctx, prayers: string[], goal: Spot | undefined): Promise<void> {
  const { player } = ctx;
  const { world } = player;
  const s = player.now!;
  const { level = 1 } = s.stats['prayer'] ?? {};
  if (!world || !prayers.some((p) => knows(player, p)) || pointsOf(s) >= level * LOW) return;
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
