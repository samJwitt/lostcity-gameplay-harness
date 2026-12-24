import type { Snapshot } from '@harness/protocol';
import { distance, isFood } from '../facts.ts';
import type { Guard } from '../player.ts';
import { closeWindow, couldRun, Interrupted, Stuck, turnRunOn, words, type Ctx } from './skill.ts';

/** Friendly random events. They want a word, and get unpleasant when ignored. */
const VISITORS = new Set(['Genie', 'Drunken Dwarf', 'Mysterious Old Man']);
const EAT_BELOW = 0.5;
const FLEE_BELOW = 0.4;
const FLEE_TILES = 15;
/** 20 seconds. */
const STUCK_TICKS = 33;
const EAT_EVERY_TICKS = 3;
const CLOSE_EVERY_TICKS = 10;
const RUN_EVERY_TICKS = 20;
/** An attacker that this many tries have not hurt is left alone. */
const FIGHT_BACK_TRIES = 3;

const health = (s: Snapshot) => {
  const hp = s.stats['hitpoints'];
  return hp && hp.level > 0 ? hp.now / hp.level : 1;
};

/** The page has gone. The character may be busy with a long job, so do not wait for that. */
const turned = (before: Snapshot) => (now: Snapshot) =>
  JSON.stringify(now.dialogue) === JSON.stringify(before.dialogue) ? null : 'Closed.';

/** Someone who is far too strong for this character. */
const dangerous = (s: Snapshot, level: number) => level > s.me.combatLevel * 1.5 + 6;

/**
 * What the character does by itself during any skill: eat, get away, close boxes and answer
 * friendly visitors. The complete set comes with M5.
 */
export function reflexes(ctx: Ctx): Guard {
  const { player } = ctx;
  let ateAt = -Infinity;
  let closedAt = -Infinity;
  let ranAt = -Infinity;
  const vainly = new Map<string, number>();
  let same = 0;
  let before = '';
  const visited = new Set<string>();

  return async (s, news) => {
    ctx.heard = [...ctx.heard, ...words(news)].slice(-12);
    if (news.some((e) => e.type === 'died')) throw new Interrupted('The character died.');

    if (!ctx.ownDialogue && s.dialogue) {
      if (s.dialogue.canContinue) await player.do({ do: 'continue' }, turned(s));
      else if (s.dialogue.choices.length > 0) {
        throw new Interrupted('The game asks a question. Answer it with choose.');
      }
    }

    if (!ctx.windows && s.window && s.tick - closedAt >= CLOSE_EVERY_TICKS) {
      closedAt = s.tick;
      await closeWindow(player);
    }

    const food = s.inventory.find(isFood);
    if (health(s) < EAT_BELOW && food && s.tick - ateAt >= EAT_EVERY_TICKS && !s.window) {
      ateAt = s.tick;
      await player.send({ do: 'interact', target: food.id, option: 'Eat' });
    }

    const enemy = s.npcs
      .filter((n) => n.target === 'me' && n.level > 0 && distance(n, s.me) <= 10)
      .sort((a, b) => b.level - a.level)[0];
    const weak = health(s) < FLEE_BELOW && !food;
    if (enemy && (weak || (!ctx.fighting && dangerous(s, enemy.level)))) {
      await flee(enemy);
      throw new Interrupted(
        `Ran away from ${enemy.name}, level ${enemy.level}, with ${player.now!.stats['hitpoints']?.now} hitpoints left.`,
      );
    }

    // On the move it is better to go on. Standing still, it would only go on biting.
    const biter = s.npcs.find(
      (n) =>
        n.target === 'me' &&
        n.level > 0 &&
        n.health !== 0 &&
        n.steps !== null &&
        n.options.includes('Attack') &&
        (vainly.get(n.id) ?? 0) < FIGHT_BACK_TRIES,
    );
    if (biter && !ctx.fighting && !ctx.windows && !s.me.moving && !s.dialogue) {
      await fightBack(biter.id);
      player.disturbed = true;
    }

    if (s.me.moving && couldRun(s) && s.tick - ranAt >= RUN_EVERY_TICKS) {
      ranAt = s.tick;
      await turnRunOn(player);
      // The game forgets where the character was going when the button is pressed.
      player.disturbed = true;
    }

    const visitor = s.npcs.find(
      (n) =>
        VISITORS.has(n.name) &&
        n.target === 'me' &&
        n.options.includes('Talk-to') &&
        !visited.has(n.id),
    );
    if (visitor && !ctx.ownDialogue && !enemy) {
      visited.add(visitor.id);
      await player.do({ do: 'interact', target: visitor.id, option: 'Talk-to' });
      for (let i = 0; i < 10 && player.now!.dialogue; i++) {
        const { canContinue } = player.now!.dialogue;
        await player.do(
          canContinue ? { do: 'continue' } : { do: 'choose', option: 1 },
          turned(player.now!),
        );
      }
      player.disturbed = true;
    }

    const now = JSON.stringify([
      s.me.x,
      s.me.z,
      s.me.animating,
      Object.values(s.stats).map((stat) => stat.xp),
      s.inventory,
      s.dialogue,
      s.window?.text,
      s.tab,
    ]);
    same = now === before && !ctx.patient && !s.me.animating ? same + 1 : 0;
    before = now;
    if (same >= STUCK_TICKS) {
      same = 0;
      throw new Stuck('Nothing has changed for 20 seconds.');
    }
  };

  /** Returns when it is over, or when there is a need to eat or run first. */
  async function fightBack(id: string): Promise<void> {
    const xp = () => Object.values(player.now!.stats).reduce((n, stat) => n + stat.xp, 0);
    const before = xp();
    await player.do({ do: 'interact', target: id, option: 'Attack' }, (now) => {
      const it = now.npcs.find((n) => n.id === id);
      if (!it || it.health === 0) return 'It is dead.';
      return health(now) < EAT_BELOW ? 'Hurt.' : null;
    });
    if (xp() === before) vainly.set(id, (vainly.get(id) ?? 0) + 1);
  }

  /** Run directly away, or to wherever is open if that way is closed. */
  async function flee(from: { x: number; z: number; id: string }): Promise<void> {
    for (let i = 0; i < 4; i++) {
      const { me, npcs } = player.now!;
      if (!npcs.some((n) => n.target === 'me' && n.level > 0)) return;
      const [dx, dz] = [me.x - from.x || 1, me.z - from.z || 1];
      const far = Math.max(Math.abs(dx), Math.abs(dz));
      const [ax, az] = [(dx / far) * FLEE_TILES, (dz / far) * FLEE_TILES];
      const ways = [
        [ax, az],
        [az, -ax],
        [-az, ax],
      ] as const;
      const [x, z] = ways[i % 3]!;
      await player.do({
        do: 'walk',
        x: Math.round(me.x + x),
        z: Math.round(me.z + z),
        near: true,
      });
    }
  }
}
