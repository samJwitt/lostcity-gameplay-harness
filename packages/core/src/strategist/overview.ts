import type { ProgressView, Snapshot, World } from '@harness/protocol';
import type { Store } from '../store.ts';
import { canTrain, measuredRates } from '../methods.ts';
import { hoursTo } from './planner.ts';

const HIGHEST = 99;
const RATES_MS = 7 * 24 * 3_600_000;
/** For a quest without a guide, whose length nobody has guessed. */
const QUEST_MINUTES = 60;

/** How far the character is on the way to all quests and to level 99 in all skills. */
export function overview(store: Store, world: World, s: Snapshot, now: number): ProgressView {
  const rates = measuredRates(store, world, now - RATES_MS);
  const { done = [], started = [] } = s.quests ?? {};
  const waiting = store.ownerSteps().map((o) => o.quest);
  const quests = world.quests.map(({ key, name, points }): ProgressView['quests'][number] => ({
    ...{ name, points },
    state: done.includes(name) ? 'done' : started.includes(name) ? 'begun' : 'open',
    guide: world.guides.some((g) => g.id === key),
    waits: waiting.includes(name),
  }));
  const skills = Object.entries(s.stats).map(([name, { level }]) => ({
    ...{ name, level, xpPerHour: rates.skills[name] ?? null },
    hours:
      level >= HIGHEST
        ? 0
        : canTrain(world, name) || rates.skills[name]
          ? hoursTo(world, s, name, HIGHEST, rates)
          : null,
  }));
  const minutes = world.quests
    .filter((q) => !done.includes(q.name))
    .reduce((n, q) => n + (world.guides.find((g) => g.id === q.key)?.minutes ?? QUEST_MINUTES), 0);
  return {
    ...{ quests, skills, fixes: store.fixes() },
    hoursLeft: skills.reduce((n, skill) => n + (skill.hours ?? 0), minutes / 60),
  };
}
