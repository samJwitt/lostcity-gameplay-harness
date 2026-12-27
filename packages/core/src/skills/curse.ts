import type { NpcSeen, Spell } from '@harness/protocol';
import { distance, isFood, named } from '../facts.ts';
import { health } from '../threats.ts';
import { locate } from '../whereabouts.ts';
import { bestLair } from './fight.ts';
import { blocked, type Ctx, type SkillEnd } from './skill.ts';
import { travelTo } from './travel.ts';

/** How far from where it began it goes after somebody. */
const AREA = 20;
/** Curses do not last long, so whoever took none is tried again so many ticks later. */
const RETRY = 10;
/** So long there may be nobody, or nobody who takes a curse. */
const MOST_IDLE = 300;
const HURT = 0.6;

/**
 * Whom to cast a curse on. One that has worked takes no other for a while, so it goes from one
 * creature to the next, and waits where there is no other.
 */
export class Quarry {
  readonly #ctx: Ctx;
  readonly #npc: string;
  readonly #area: string | null;
  /** Until which tick somebody is left alone. */
  readonly #rests = new Map<string, number>();
  #base: { name: string; x: number; z: number; level: number } | null = null;
  /** Since when nobody has taken a curse. */
  #idle: number | null = null;

  constructor(ctx: Ctx, npc: string, area: string | null) {
    this.#ctx = ctx;
    this.#npc = npc;
    this.#area = area;
  }

  /** The next one, null after waiting for somebody, or why it is no use to go on. */
  async next(): Promise<NpcSeen | SkillEnd | null> {
    const { player } = this.#ctx;
    if (!this.#base) {
      const { world, now } = player;
      const place = this.#area ? locate(world, now!, this.#area) : bestLair(player, this.#npc);
      this.#base = place ?? { ...player.now!.me, name: 'the place' };
    }
    const base = this.#base;
    // A trip to the bank or running away may have led it off.
    if (distance(player.now!.me, base) > AREA || player.now!.me.level !== base.level) {
      this.#ctx.fighting = false;
      const there = await travelTo(this.#ctx, base, 5);
      if (there.status !== 'done') return there;
    }
    this.#ctx.fighting = true;
    this.#ctx.prey = this.#npc;
    const s = player.now!;
    this.#idle ??= s.tick;
    if (s.tick - this.#idle > MOST_IDLE) {
      return blocked(`No ${this.#npc} here has taken the spell for ${MOST_IDLE} ticks.`);
    }
    const [prey] = s.npcs
      .filter((n) => named(this.#npc)(n) && n.options.includes('Attack'))
      .filter((n) => n.steps !== null && n.health !== 0 && n.target !== 'other')
      .filter((n) => distance(n, base) <= AREA && (this.#rests.get(n.id) ?? 0) <= s.tick)
      .sort((a, b) => Number(b.target === 'me') - Number(a.target === 'me') || a.steps! - b.steps!);
    if (prey) return prey;
    this.#ctx.patient = true;
    await player.next();
    this.#ctx.patient = false;
    return null;
  }

  worked({ id }: NpcSeen, { ticks }: Spell): void {
    this.#idle = null;
    // It may have failed, and then it can be cast again at once. The game says so if not.
    this.#rests.set(id, this.#ctx.player.now!.tick + ticks - 1);
  }

  failed({ id }: NpcSeen): void {
    this.#rests.set(id, this.#ctx.player.now!.tick + RETRY);
  }
}

/** Whether to get food out of the bank before going on. */
export const isStarved = ({ player }: Ctx, food: string | null): boolean =>
  food !== null &&
  !player.now!.inventory.some(isFood) &&
  (player.bank?.[food] ?? 0) > 0 &&
  (player.now!.npcs.every((n) => n.target !== 'me') || health(player.now!) < HURT);
