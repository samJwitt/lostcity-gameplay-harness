import type { Snapshot } from '@harness/protocol';
import { findResource } from '../facts.ts';

export interface Job {
  resource: string;
  area: string;
  /** From this combat level on, those who live there leave the character alone. */
  combat?: number;
}

/** Work at places where next to nothing attacks, the hardest first. */
const jobs: Job[] = [
  { resource: 'Willow logs', area: 'Draynor bank' },
  { resource: 'Oak logs', area: 'Varrock west bank' },
  { resource: 'Logs', area: 'Varrock west bank' },
  { resource: 'Iron ore', area: 'Varrock east mine' },
  { resource: 'Copper ore', area: 'Varrock east mine' },
  // Dark wizards of level 7 walk about there.
  { resource: 'Raw shrimps', area: 'Draynor fishing', combat: 15 },
];
export const jobKey = ({ resource, area }: Job) => `${resource} at ${area}`;

/**
 * Something safe to train while the objective rests: the skill that is lowest, in the best way
 * that its level allows. `no` are jobs that did not work. Null if none is left.
 */
export function safeJob(s: Snapshot, no: ReadonlySet<string>): Job | null {
  const level = (skill: string) => s.stats[skill]?.level ?? 1;
  const best = new Map<string, Job>();
  for (const job of jobs) {
    const r = findResource(job.resource)!;
    if (s.me.combatLevel < (job.combat ?? 0)) continue;
    if (level(r.skill) < r.level || no.has(jobKey(job)) || best.has(r.skill)) continue;
    best.set(r.skill, job);
  }
  const [first] = [...best].sort(([a], [b]) => level(a) - level(b));
  return first?.[1] ?? null;
}
