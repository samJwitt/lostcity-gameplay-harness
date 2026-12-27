import type { Snapshot } from '@harness/protocol';
import { carried } from '../player.ts';
import { together, type Holdings } from '../recipes.ts';
import { xpForLevel } from '../skills/until.ts';
import { callText, methodOf, type PastRun } from '../store.ts';
import { missing, type AmountGoal, type ParsedGoal } from './goal.ts';

/**
 * How things stand with the goal, reckoned from what the jobs before have really brought and used
 * up: how much is left, how long that takes, and what it takes of what there is. It is the same for
 * every skill and every way to train it, because it asks only what went in and what came out
 * (PLAN.md, section 8.5).
 */
export interface Account {
  /** For the model to read. */
  lines: string[];
  /** What the rest of the goal still takes. */
  needs: Holdings;
}

/** The latest runs of one way tell enough, and older ones were at another level. */
const MOST_RUNS = 6;
/** So many jobs without anything for the goal are worth a word. */
const MANY_IDLE = 3;
const MOST_GOALS = 3;
const MOST_ITEMS = 6;

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
const time = (ms: number) =>
  ms < 5_400_000 ? `${minutes(ms)} min` : `${Math.round(ms / 360_000) / 10} h`;

interface Part {
  name: string;
  left: number;
  unit: string;
  /** What a job brought for it. */
  gain: (run: PastRun) => number;
}

function partsOf(s: Snapshot, goal: ParsedGoal, amounts: (AmountGoal & { now: number })[]): Part[] {
  const levels = missing(s, goal).map(({ skill, level }): Part => ({
    name: `${skill} ${level}`,
    left: xpForLevel(level) - (s.stats[skill]?.xp ?? 0),
    unit: 'xp',
    gain: (run) => run.report.xp[skill] ?? 0,
  }));
  const items = amounts
    .filter((a) => a.now < a.count)
    .map((a): Part => ({
      name: `${a.count} ${a.item}`,
      left: a.count - a.now,
      unit: a.item,
      gain: (run) => Math.max(0, run.report.stock?.[a.item] ?? 0),
    }));
  return [...levels, ...items].filter((p) => p.left > 0).slice(0, MOST_GOALS);
}

/** What the last jobs of the same kind took and brought, added up. */
function rateOf(part: Part, runs: PastRun[]) {
  const good = runs.filter((r) => part.gain(r) > 0 && !r.report.reason.startsWith('THE CHARACTER'));
  const last = good.at(-1);
  if (!last) return null;
  const same = good.filter((r) => methodOf(r) === methodOf(last)).slice(-MOST_RUNS);
  const used: Holdings = {};
  let [gained, ms] = [0, 0];
  for (const run of same) {
    gained += part.gain(run);
    ms += run.report.ms;
    for (const [item, n] of Object.entries(run.report.stock ?? {})) {
      if (n < 0) used[item] = (used[item] ?? 0) - n;
    }
  }
  return { last, gained, ms, used };
}

/** `runs` are the latest jobs, the oldest first, those for other goals among them. */
export function accountOf(
  s: Snapshot,
  bank: Holdings | null,
  goal: ParsedGoal,
  amounts: (AmountGoal & { now: number })[],
  runs: PastRun[],
  objectiveId: number,
): Account {
  const has = together(carried(s), bank);
  const needs: Holdings = {};
  const parts = partsOf(s, goal, amounts);
  const lines = parts.flatMap((part) => {
    const rate = rateOf(part, runs);
    if (!rate) return [];
    const share = part.left / rate.gained;
    const takes = Object.entries(rate.used)
      .map(([item, n]) => ({ item, n: Math.ceil(n * share), has: has[item] ?? 0 }))
      .sort((a, b) => b.n / (b.has + 1) - a.n / (a.has + 1))
      .slice(0, MOST_ITEMS);
    for (const { item, n } of takes) needs[item] = (needs[item] ?? 0) + n;
    const short = takes.filter((t) => t.has < t.n);
    const list = takes.map(
      ({ item, n, has }) =>
        `${n} ${item} (${has} in BAG and BANK, ${has < n ? `${n - has} TOO FEW` : 'ENOUGH'})`,
    );
    const verdict =
      short.length > 0 ? '' : ' There is ENOUGH of everything, so nothing has to be got for it.';
    const way = callText(rate.last.tool, {
      ...(JSON.parse(rate.last.args) as object),
      until: null,
    });
    return [
      `STILL TO GO for ${part.name}: ${Math.round(part.left)} ${part.unit}. Going on as in "${way}", which brought ${Math.round(rate.gained)} in ${time(rate.ms)}, that is about ${time(rate.ms * share)} of work${list.length > 0 ? ` and takes about ${list.join(', ')}.${verdict}` : '.'}`,
    ];
  });
  const own = runs.filter((r) => r.objectiveId === objectiveId);
  const isGood = (r: PastRun) => parts.some((p) => p.gain(r) > 0);
  const idle = own.slice(own.findLastIndex(isGood) + 1);
  if (parts.length > 0 && idle.length >= MANY_IDLE) {
    const ms = idle.reduce((n, r) => n + r.report.ms, 0);
    lines.push(
      `The last ${idle.length} jobs, ${time(ms)}, have brought nothing of what OBJECTIVE counts.`,
    );
  }
  return { lines, needs };
}
