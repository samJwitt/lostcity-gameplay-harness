import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import type { FoundPlace, Traveller, World } from '@harness/protocol';
import { distance } from './facts.ts';
import type { Player } from './player.ts';
import { runSkill } from './skills/runner.ts';
import { closeWindow } from './skills/skill.ts';
import { traveller } from './whereabouts.ts';

export interface Journey {
  from: string;
  to: string;
  ok: boolean;
  steps: number;
  seconds: number;
  reason: string;
}

/** Shorter ones prove little. */
const FEWEST_STEPS = 40;
/** Danger adds to the cost of a way. The test is about routes, not about survival. */
const MOST_DANGER = 60;
const CHOICES = 200;
/** How far from the place still counts as there. */
const THERE = 8;
const RETRY_MS = 5_000;

/** A random place that can be got to from here, without much danger. */
export function nextJourney(
  world: World,
  from: { x: number; z: number; level: number },
  who: Traveller,
  random: () => number,
): { to: FoundPlace; steps: number } | null {
  // The test spends none of the character's money.
  const poor = { ...who, items: { ...who.items, Coins: 0 } };
  const all = world.places().filter((p) => !p.outside);
  for (let i = 0; i < CHOICES && all.length > 0; i++) {
    const to = all[Math.floor(random() * all.length)]!;
    const route = world.route(from, to, poor);
    if (!route || route.steps.length < FEWEST_STEPS) continue;
    if (route.cost - route.steps.length <= MOST_DANGER) return { to, steps: route.steps.length };
  }
  return null;
}

/**
 * The test of milestone M4: travel between random places of the world, one after another. What
 * came of each is kept in a file, so the test goes on where it was after a break.
 */
export class Journeys {
  readonly #file: string;
  readonly #count: number;
  readonly #random: () => number;
  #done: Journey[];
  /** Under way. It goes on after a loading screen or a turn of the owner, which end play. */
  #current: { to: FoundPlace; steps: number; from: string; ms: number } | null = null;
  activity: string | null = null;

  constructor(file: string, count: number, random: () => number = Math.random) {
    this.#file = file;
    this.#count = count;
    this.#random = random;
    this.#done = existsSync(file)
      ? readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Journey)
      : [];
  }

  get finished(): boolean {
    return this.#done.length >= this.#count;
  }

  get summary(): string {
    const good = this.#done.filter((j) => j.ok).length;
    return `${good} of ${this.#done.length} journeys arrived, ${this.#count} planned`;
  }

  /** An arrival only counts if it was at the place itself, by what is known of it now. */
  #recheck(world: World): void {
    const places = world.places();
    this.#done = this.#done.filter((j) => {
      const [, x, z] = /^Arrived at (\d+),(\d+)/.exec(j.reason) ?? [];
      if (!j.ok || !x || !z) return true;
      const good = places.some(
        (p) => p.name === j.to && !p.outside && distance({ x: +x, z: +z }, p) <= THERE,
      );
      if (!good) console.log(`The journey to ${j.to} ended outside it, so it is not counted.`);
      return good;
    });
  }

  async play(player: Player, sleep: (ms: number) => Promise<void>): Promise<void> {
    let checked = false;
    while (!this.finished || !checked) {
      const s = await player.state();
      const { world } = player;
      if (world && !checked) {
        checked = true;
        this.#recheck(world);
        continue;
      }
      if (!this.#current && world) {
        const next = nextJourney(world, s.me, traveller(s), this.#random);
        const { x, z, level } = s.me;
        this.#current = next && { ...next, from: `${x},${z},${level}`, ms: 0 };
      }
      const current = this.#current;
      if (!current) {
        this.activity = world ? 'No place to travel to' : 'Waiting for the knowledge pack';
        await sleep(RETRY_MS);
        await player.next();
        continue;
      }
      await closeWindow(player);
      const { to, steps, from } = current;
      this.activity = `Journey ${this.#done.length + 1} of ${this.#count}: to ${to.name}. ${this.summary}`;
      const start = Date.now();
      let report;
      try {
        report = await runSkill(player, 'travel', { place: `${to.x},${to.z},${to.level}` });
      } finally {
        current.ms += Date.now() - start;
      }
      this.#current = null;
      const { me } = player.now!;
      const ok = report.status === 'done' && me.level === to.level && distance(me, to) <= THERE;
      const seconds = Math.round(current.ms / 1000);
      const journey = { from, to: to.name, ok, steps, seconds, reason: report.reason };
      this.#done.push(journey);
      appendFileSync(this.#file, `${JSON.stringify(journey)}\n`);
      console.log(`Journey ${this.#done.length}, ${from} to ${to.name}: ${report.reason}`);
      console.log(this.summary);
      // Things lost at a death are fetched, as in normal play.
      const { death } = player;
      player.death = null;
      if (death) {
        const { x, z, level, had } = death;
        await runSkill(player, 'reclaim', { x, z, level, items: Object.keys(had) });
        player.death = null;
      }
    }
    this.activity = null;
  }
}
