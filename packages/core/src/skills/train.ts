import type { Snapshot, World } from '@harness/protocol';
import { findFoe, findMethod, methodsFor, namesOf, fighting } from '../methods.ts';
import { agility } from './agility.ts';
import { cast } from './cast.ts';
import { fight } from './fight.ts';
import { gather } from './gather.ts';
import { make } from './make.ts';
import { pray } from './pray.ts';
import { blocked, done, type Ctx, type Skill, type SkillEnd } from './skill.ts';
import { thieve } from './thieve.ts';

export interface TrainArgs {
  skill: string;
  level: number;
  /** As in METHODS, or who to fight. */
  method: string;
  /** Where, or null for the best place. */
  area?: string | null;
  /** For what hurts: food to get out of the bank. */
  food: string | null;
}

const NO_PACK = 'No method is known yet, because the knowledge pack is being built.';
const jobs = { gather, make, fight, thieve, agility, pray, cast } as Record<string, Skill<never>>;
const MOST_NAMED = 12;

/** The job that carries a method out, or why there is none. */
export function jobFor(
  world: World,
  { skill, level, method, food, area = null }: TrainArgs,
): { tool: string; args: object } | string {
  const until = { count: null, level, minutes: null };
  const when_full = 'bank';
  // "Wind strike on Goblin" names both.
  const [, spell, target] = /^(.+?) on (?:a |the )?(.+)$/i.exec(method) ?? [];
  const isSpell = (name: string) =>
    Object.keys(world.spells).find((s) => s.toLowerCase() === name.toLowerCase());
  const foe = findFoe(world, target && spell && isSpell(spell) ? target : method);
  if (fighting.has(skill) && foe) {
    const style = skill === 'hitpoints' ? 'strength' : skill;
    const more = {
      spell: spell && isSpell(spell) ? isSpell(spell)! : null,
      ...(skill === 'hitpoints' && { trains: skill }),
    };
    return {
      tool: 'fight',
      args: { npc: foe, area, style, food, meals: null, loot: null, flinch: false, until, ...more },
    };
  }
  const m = findMethod(world, skill, spell && !isSpell(spell) ? spell : method);
  if (!m) {
    const all = methodsFor(world, skill).slice(0, MOST_NAMED);
    const fights = fighting.has(skill) ? 'the name of whom to fight, as in FIGHT, or one of ' : '';
    return `"${method}" is no known method for ${skill}. There are: ${fights}${namesOf(all)}.`;
  }
  const { name, tool } = m;
  switch (tool) {
    case 'gather':
      return { tool, args: { resource: name, area, when_full, until } };
    case 'make':
      return { tool, args: { product: name, amount: null, level, area } };
    case 'thieve':
      return { tool, args: { target: name, area, food, when_full, until } };
    case 'agility':
      return { tool, args: { course: name, until } };
    case 'pray':
      return { tool, args: { bones: name, amount: null, level } };
    case 'cast':
      return {
        tool,
        args: { spell: m.spell!, target: target ?? m.on ?? null, amount: null, level, area, food },
      };
  }
}

const levelOf = (s: Snapshot, skill: string) => s.stats[skill]?.level ?? 1;

export const train: Skill<TrainArgs> = {
  check(s, args, world) {
    if (!world) return NO_PACK;
    const job = jobFor(world, args);
    if (typeof job === 'string') return job;
    return jobs[job.tool]!.check?.(s, job.args as never, world) ?? null;
  },
  async run(ctx: Ctx, args: TrainArgs): Promise<SkillEnd> {
    const { player } = ctx;
    const job = jobFor(player.world!, args);
    if (typeof job === 'string') return blocked(job);
    if (levelOf(player.now!, args.skill) >= args.level) {
      return done(`${args.skill} is ${levelOf(player.now!, args.skill)} already.`);
    }
    return jobs[job.tool]!.run(ctx, job.args as never);
  },
};
