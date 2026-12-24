import type { Snapshot } from '@harness/protocol';
import type { Player } from '../player.ts';
import { bank } from './bank.ts';
import { fight } from './fight.ts';
import { gather } from './gather.ts';
import { reflexes } from './reflexes.ts';
import { choose, equip, interact, loot, talk, useItem, wait } from './simple.ts';
import {
  closeWindow,
  couldRun,
  Interrupted,
  Stuck,
  turnRunOn,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { travel } from './travel.ts';

/** The skills that exist, by the names of the operator's tools. */
export const skills: Record<string, Skill<never>> = {
  travel,
  talk,
  choose,
  interact,
  use_item: useItem,
  gather,
  fight,
  bank,
  equip,
  loot,
  wait,
};

export interface SkillReport extends SkillEnd {
  ms: number;
  xp: Record<string, number>;
  /** Items gained and, as negative numbers, lost. */
  items: Record<string, number>;
}

const itemCounts = (s: Snapshot) => {
  const all: Record<string, number> = {};
  for (const i of [...s.inventory, ...s.worn]) all[i.name] = (all[i.name] ?? 0) + i.count;
  return all;
};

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
  const report = (end: SkillEnd): SkillReport => ({
    ...end,
    ms: Date.now() - at,
    xp: changes(xpOf(start), xpOf(player.now!)),
    items: changes(itemCounts(start), itemCounts(player.now!)),
  });
  const skill = skills[name];
  if (!skill) return report({ status: 'blocked', reason: `"${name}" does not exist yet.` });

  for (let attempt = 1; ; attempt++) {
    const problem = skill.check?.(player.now!, args as never);
    if (problem) return report({ status: 'blocked', reason: problem });
    const ctx: Ctx = {
      player,
      progress: (share, doing) => progress(ctx.within ?? share, doing),
      within: null,
      ownDialogue: false,
      fighting: false,
      patient: false,
      windows: skill.windows ?? false,
      heard: [],
    };
    const reflex = reflexes(ctx);
    player.guard = async (s, news) => {
      const reason = interrupt();
      if (reason) throw new Interrupted(reason);
      await reflex(s, news);
    };
    try {
      if (!ctx.windows) await closeWindow(player);
      if (couldRun(player.now!)) await turnRunOn(player);
      return report(await skill.run(ctx, args as never));
    } catch (error) {
      if (error instanceof Interrupted) {
        return report({ status: 'interrupted', reason: error.message });
      }
      if (!(error instanceof Stuck)) throw error;
      if (attempt > 1) return report({ status: 'stuck', reason: error.message });
      player.guard = null;
      await recover(player);
    } finally {
      player.guard = null;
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
