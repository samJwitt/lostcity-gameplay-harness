import type { Entity, GameEvent, Snapshot } from '@harness/protocol';
import { distance } from '../facts.ts';
import {
  cubeAnswer,
  inMaze,
  inTheatre,
  isFishingTool,
  isKind,
  isStrangeBox,
  MAZE_END,
  mimicry,
  PLANT_TICKS,
  trapHere,
} from '../random-events.ts';
import { isAttacker } from '../threats.ts';
import { followRoute } from './route.ts';
import { closeWindow, Interrupted, isFull, words, type Ctx } from './skill.ts';

/** Four right answers in a row take 80 seconds. This leaves room for a few wrong ones. */
const MIME_TICKS = 900;
/** The boxes multiply when they are ignored or answered wrongly, but not without end. */
const MOST_BOXES = 40;
const MAZE_TRIES = 4;
/** One to spare. If it is still too early, the plant is asked again. */
const RIPE_TICKS = PLANT_TICKS + 1;
const ASK_AGAIN_TICKS = 10;
const PLANT_NEAR = 8;
/** What a fish throws away lands at most this far off. */
const THROWN = 9;
const THROWN_TICKS = 15;
/** Far enough from gas, and from a tree that hits back. */
const CLEAR = 3;
const AWAY_TICKS = 6;

/** Walk until the character is clear of something. */
async function stepAway({ player }: Ctx, from: Entity): Promise<void> {
  const { me } = player.now!;
  const ways = [
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
      const angle = (i / 8) * 2 * Math.PI;
      return {
        x: from.x + Math.round(Math.cos(angle) * (CLEAR + 1)),
        z: from.z + Math.round(Math.sin(angle) * (CLEAR + 1)),
      };
    }),
  ].sort((a, b) => distance(a, me) - distance(b, me));
  for (const to of ways) {
    const start = player.now!.tick;
    await player.do({ do: 'walk', ...to, near: true }, (s) => {
      if (distance(s.me, from) >= CLEAR) return 'Clear.';
      return s.tick - start >= AWAY_TICKS ? 'Look again.' : null;
    });
    if (distance(player.now!.me, from) >= CLEAR) return;
  }
}

async function solveBox({ player }: Ctx): Promise<void> {
  for (let i = 0; i < MOST_BOXES; i++) {
    const box = player.now!.inventory.find(isStrangeBox);
    if (!box) return;
    if (player.now!.dialogue?.canContinue) await player.do({ do: 'continue' });
    await player.do({ do: 'interact', target: box.id, option: 'Open' }, (s) =>
      s.window ? 'Open.' : null,
    );
    // The pictures come just after the window.
    await player.next();
    const { window } = player.now!;
    if (!window) continue;
    const question = window.text.find((t) => /^(what|which)\b.*\?/i.test(t)) ?? '';
    const answer = cubeAnswer(question, window.models ?? []);
    const buttons = window.buttons.filter((b) => b.kind === 'press');
    // One guess in three is right, and a wrong one only makes another box.
    const button = buttons[answer ?? i % 3];
    if (!button) {
      await closeWindow(player);
      return;
    }
    const before = JSON.stringify(player.now!.inventory);
    await player.do({ do: 'press', component: button.component }, (s) =>
      !s.window && JSON.stringify(s.inventory) !== before ? 'Answered.' : null,
    );
  }
}

/** Copy the mime until the character is back where it came from. */
async function copyMime(ctx: Ctx): Promise<void> {
  const { player } = ctx;
  const start = player.now!.tick;
  let last: number | null = null;
  let shown: number | null = null;
  while (inTheatre(player.now!.me)) {
    const s = player.now!;
    if (s.tick - start > MIME_TICKS) throw new Interrupted('The mime does not let go.');
    ctx.progress(null, 'Copying a mime');
    const move = s.npcs.find((n) => isKind('mime', n))?.animation ?? null;
    if (move !== null && move !== last) {
      const which = (mimicry as readonly number[]).indexOf(move);
      if (which >= 0) shown = which;
    }
    last = move;
    if (s.dialogue && s.dialogue.choices.length === mimicry.length && shown !== null) {
      await player.send({ do: 'choose', option: shown + 1 });
      shown = null;
    } else if (s.dialogue?.canContinue) await player.send({ do: 'continue' });
    await player.next();
  }
}

/** Walk to the shrine in the middle, through the walls that open. */
async function solveMaze(ctx: Ctx): Promise<void> {
  const { player } = ctx;
  const { ownDialogue, windows } = ctx;
  ctx.ownDialogue = ctx.windows = true;
  try {
    for (let i = 0; i < MAZE_TRIES && inMaze(player.now!.me); i++) {
      if (player.now!.dialogue?.canContinue) await player.do({ do: 'continue' });
      if (player.world) {
        await followRoute(ctx, player.world, { ...MAZE_END, name: 'the centre of the maze' }, 0);
      }
      const { x, z } = MAZE_END;
      const wall = player.now!.scenery.find(
        (l) => l.x === x && l.z === z && l.options.includes('Open'),
      );
      if (wall && distance(player.now!.me, wall) === 0) {
        await player.do({ do: 'interact', target: wall.id, option: 'Open' }, (s) =>
          s.me.x > x ? 'Through.' : null,
        );
      }
      const shrine = player.now!.scenery.find((l) => isKind('mazeShrine', l));
      if (!shrine) continue;
      await player.do({ do: 'interact', target: shrine.id, option: 'Touch' }, (s) =>
        inMaze(s.me) ? null : 'Out.',
      );
    }
  } finally {
    ctx.ownDialogue = ownDialogue;
    ctx.windows = windows;
  }
  if (inMaze(player.now!.me)) {
    throw new Interrupted('The character is in the maze of a random event, and finds no way out.');
  }
}

/** Whether the character is somewhere that only a random event takes it. */
export const isCaught = (s: Snapshot) => inTheatre(s.me) || inMaze(s.me);

/** Finish whatever took the character away. */
export async function getFree(ctx: Ctx): Promise<void> {
  if (inTheatre(ctx.player.now!.me)) await copyMime(ctx);
  if (inMaze(ctx.player.now!.me)) await solveMaze(ctx);
}

/**
 * Deal with random events that want more than a word. Returns true if anything was done, so that
 * whatever the character was busy with has to be begun again.
 */
export function randomEvents(ctx: Ctx) {
  const { player } = ctx;
  const { plants } = player;
  let thrown: { name: string; at: number } | null = null;

  return async (s: Snapshot, news: GameEvent[]): Promise<boolean> => {
    for (const id of plants.keys()) if (!s.npcs.some((n) => n.id === id)) plants.delete(id);
    for (const n of s.npcs) {
      if (isKind('plant', n) && !plants.has(n.id)) {
        plants.set(n.id, { since: s.tick, asked: -Infinity });
      }
    }

    if (isCaught(s)) {
      await getFree(ctx);
      return true;
    }

    const trap = trapHere(s);
    if (trap) {
      await stepAway(ctx, trap);
      return true;
    }

    const lost = news.find((e) => e.type === 'item_lost' && isFishingTool(e.item));
    if (lost?.type === 'item_lost' && !s.window) thrown = { name: lost.item, at: s.tick };
    if (thrown && s.tick - thrown.at > THROWN_TICKS) thrown = null;
    // What the character drops itself lies right under it.
    const tool = s.ground.find(
      (g) => g.name === thrown?.name && g.steps !== null && g.steps > 0 && g.steps <= THROWN,
    );
    if (tool && !isFull(s)) {
      thrown = null;
      await player.do({ do: 'interact', target: tool.id, option: 'Take' });
      return true;
    }

    const quiet = !s.window && !ctx.ownDialogue && !s.npcs.some(isAttacker) && !s.asksAmount;
    if (!quiet || s.dialogue?.choices.length) return false;
    if (s.inventory.some(isStrangeBox)) {
      await solveBox(ctx);
      return true;
    }

    const plant = s.npcs.find((n) => isKind('plant', n) && n.options.includes('Pick'));
    if (!plant) return false;
    const seen = plants.get(plant.id)!;
    const ripe = s.tick - seen.since >= RIPE_TICKS && s.tick - seen.asked >= ASK_AGAIN_TICKS;
    // It is left behind by those who are on their way.
    if (!ripe || s.me.moving || isFull(s) || distance(plant, s.me) > PLANT_NEAR) return false;
    seen.asked = s.tick;
    let notMine = false;
    await player.do({ do: 'interact', target: plant.id, option: 'Pick' }, (_, heard) => {
      notMine ||= words(heard).some((t) => /not here for you/i.test(t));
      return heard.some((e) => e.type === 'item_gained') ? 'Picked.' : null;
    });
    if (notMine) seen.asked = Infinity;
    return true;
  };
}
