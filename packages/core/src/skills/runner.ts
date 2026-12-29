import type { Snapshot } from '@harness/protocol';
import { carried, Died, NotPlaying, STOPPED, type Player } from '../player.ts';
import { together } from '../recipes.ts';
import { agility } from './agility.ts';
import { bank } from './bank.ts';
import { discard } from './tidy.ts';
import { cast } from './cast.ts';
import { clue } from './clue.ts';
import { fight } from './fight.ts';
import { gather } from './gather.ts';
import { wearBest } from './gear.ts';
import { make } from './make.ts';
import { questStep } from './quest-step.ts';
import { reclaim } from './reclaim.ts';
import { pray } from './pray.ts';
import { stopPraying } from './prayer.ts';
import { getFree, isCaught } from './random-events.ts';
import { reflexes } from './reflexes.ts';
import { shop } from './shop.ts';
import { choose, equip, interact, loot, talk, useItem, wait } from './simple.ts';
import {
  closeWindow,
  couldRun,
  Interrupted,
  Stuck,
  strikeBack,
  turnRunOn,
  type Ctx,
  type Met,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { thieve } from './thieve.ts';
import { train } from './train.ts';
import { travel } from './travel.ts';
import { useLamp } from './use-lamp.ts';

/** The skills that exist, by the names of the operator's tools. */
export const skills: Record<string, Skill<never>> = {
  travel,
  talk,
  choose,
  interact,
  use_item: useItem,
  gather,
  make,
  fight,
  cast,
  thieve,
  agility,
  pray,
  train,
  bank,
  shop,
  equip,
  loot,
  quest_step: questStep,
  clue,
  wait,
};

/** Skills that only code starts. */
const own: Record<string, Skill<never>> = { reclaim, use_lamp: useLamp };

export interface SkillReport extends SkillEnd {
  ms: number;
  xp: Record<string, number>;
  /** Items gained and, as negative numbers, lost. */
  items: Record<string, number>;
  /** The same with what lies in the bank, so that a walk there changes nothing. Not always known. */
  stock?: Record<string, number>;
  /** Who has hurt the character. */
  met?: Met[];
}

function changes(from: Record<string, number>, to: Record<string, number>) {
  const keys = new Set([...Object.keys(from), ...Object.keys(to)]);
  return Object.fromEntries(
    [...keys].map((k) => [k, (to[k] ?? 0) - (from[k] ?? 0)] as const).filter(([, n]) => n !== 0),
  );
}

const xpOf = (s: Snapshot) =>
  Object.fromEntries(Object.entries(s.stats).map(([name, stat]) => [name, stat.xp]));

export interface RunOptions {
  progress?: Ctx['progress'];
  /** Asked at every tick. A text ends the skill. */
  interrupt?: () => string | null;
}

/**
 * Run one skill to its end. Bad requests fail at once with a reason. Throws only if the
 * character may no longer be played.
 */
export async function runSkill(
  player: Player,
  name: string,
  args: unknown,
  { progress = () => {}, interrupt = () => null }: RunOptions = {},
): Promise<SkillReport> {
  const at = Date.now();
  const start = await player.state();
  const met: Ctx['met'] = new Map();
  const trapped: Ctx['trapped'] = new Set();
  const discarded: Ctx['discarded'] = new Map();
  const thrown = () => {
    const all = [...discarded].map(([item, n]) => `${n} ${item}`).join(', ');
    return all && `Threw away what is of no use any more: ${all}.`;
  };
  const bankAtFirst = player.bank && { ...player.bank };
  const report = (end: SkillEnd): SkillReport => ({
    ...end,
    reason: [end.reason, thrown(), ...trapped].filter(Boolean).join(' '),
    ...(met.size > 0 && { met: [...met.values()] }),
    ms: Date.now() - at,
    xp: changes(xpOf(start), xpOf(player.now!)),
    items: changes(carried(start), carried(player.now!)),
    ...(bankAtFirst && {
      stock: changes(
        together(carried(start), bankAtFirst),
        together(carried(player.now!), player.bank),
      ),
    }),
  });
  const skill = skills[name] ?? own[name];
  if (!skill) return report({ status: 'blocked', reason: `"${name}" does not exist yet.` });

  for (let attempt = 1; ; attempt++) {
    const ctx: Ctx = {
      player,
      progress: (share, doing) => progress(ctx.within ?? share, doing),
      within: null,
      ownDialogue: false,
      fighting: false,
      prey: null,
      prayers: [],
      potions: false,
      loses: false,
      flinches: false,
      steadfast: false,
      refuge: null,
      comesBack: false,
      cornered: null,
      trapped,
      discarded,
      hurry: false,
      goal: null,
      met,
      fled: new Map(),
      patient: false,
      windows: skill.windows ?? false,
      heard: [],
    };
    const heed = () => {
      const reason = interrupt();
      if (reason) throw new Interrupted(reason);
    };
    try {
      if (isCaught(player.now!)) {
        player.guard = async () => heed();
        await getFree(ctx);
      }
      const problem = skill.check?.(player.now!, args as never, player.world);
      if (problem) return report({ status: 'blocked', reason: problem });
      const reflex = reflexes(ctx);
      player.guard = async (s, news) => {
        heed();
        await reflex(s, news);
      };
      if (!ctx.windows) await closeWindow(player);
      // In the middle of a fight, only the skill knows whether to stay in it.
      const isFought = player.now!.npcs.some((n) => n.target === 'me');
      if (couldRun(player.now!) && !isFought) await turnRunOn(player);
      // They are left from a fight that was broken off.
      if (!isFought) await stopPraying(player);
      if (name !== 'quest_step') await strikeBack(player, true);
      // Before going to the bank too, or it would be put away.
      const busy = player.now!.window ?? player.now!.dialogue;
      if ((!ctx.windows || name === 'bank') && !busy) await wearBest(player);
      if (!ctx.windows && !busy && !isFought) await discard(ctx);
      const end = await skill.run(ctx, args as never);
      // A random event took the character away while it was busy with a reflex.
      if (end.status !== 'done' && attempt === 1 && isCaught(player.now!)) continue;
      return report(end);
    } catch (error) {
      if (error instanceof NotPlaying) {
        error.report = report({ status: 'interrupted', reason: STOPPED });
        throw error;
      }
      if (error instanceof Died) {
        player.guard = null;
        const { x, z, by } = player.death!;
        // The bag is emptied and the character is back in Lumbridge a moment later.
        for (let i = 0; i < 4; i++) await player.next();
        const killer = by ? `, killed by ${by.name}, level ${by.level}` : '';
        return report({
          status: 'interrupted',
          reason: `THE CHARACTER DIED at ${x},${z}${killer}. It is back in Lumbridge.`,
        });
      }
      if (error instanceof Interrupted) {
        return report({ status: 'interrupted', reason: error.message });
      }
      if (!(error instanceof Stuck)) throw error;
      if (attempt > 1) return report({ status: 'stuck', reason: error.message });
      player.guard = null;
      await recover(player);
    } finally {
      player.guard = null;
      player.clearOverlay();
    }
  }
}

/** Close whatever is open and take a few steps. */
async function recover(player: Player): Promise<void> {
  if (player.now!.window) await player.do({ do: 'close' });
  const { x, z } = player.now!.me;
  const offset = () => Math.round(Math.random() * 8) - 4;
  await player.do({ do: 'walk', x: x + offset(), z: z + offset() });
}
