import type { FoundPlace, Snapshot, World } from '@harness/protocol';
import { distance } from './facts.ts';
import type { Player } from './player.ts';
import { runSkill } from './skills/runner.ts';
import { bankNear, traveller } from './whereabouts.ts';

export interface Checked {
  step: string;
  ok: boolean;
  detail: string;
}

/** Far enough to see that it walks, and near enough to be over soon. */
const WALK = { from: 15, to: 200 };
const MOST_DANGER = 40;
/** Not everyone who can be talked to can be got to. */
const MOST_TALKS = 4;
const MOST_MS = 15 * 60_000;
const RETRY_MS = 2_000;

/** The nearest place that is some way off, but not far, and that costs nothing to get to. */
export function walkTo(world: World, s: Snapshot): FoundPlace | null {
  const who = traveller(s);
  const poor = { ...who, items: { ...who.items, Coins: 0 } };
  const near = world
    .places()
    .filter((p) => !p.outside && p.level === s.me.level && distance(p, s.me) <= WALK.to)
    .sort((a, b) => distance(a, s.me) - distance(b, s.me));
  for (const place of near) {
    const route = world.route(s.me, place, poor);
    if (!route || route.short > 0) continue;
    const steps = route.steps.length;
    if (steps >= WALK.from && steps <= WALK.to && route.cost - steps <= MOST_DANGER) return place;
  }
  return null;
}

/**
 * A short test on a real server: log in, walk, bank, talk, log out. The pilot has it played
 * instead of the operator, so it needs no model.
 */
export class LiveCheck {
  activity: string | null = null;
  readonly results: Checked[] = [];
  readonly #now: () => number;
  readonly #since: number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
    this.#since = now();
  }

  get ok(): boolean {
    return this.results.length === 5 && this.results.every((r) => r.ok);
  }

  #has = (step: string) => this.results.some((r) => r.step === step);
  #add(step: string, ok: boolean, detail: string): void {
    this.results.push({ step, ok, detail });
    console.log(`${ok ? 'ok    ' : 'FAILED'} ${step}: ${detail}`);
  }

  /** Called again after a loading screen, so it only does what is still to be done. */
  async play(player: Player, sleep: (ms: number) => Promise<void>): Promise<void> {
    const { x, z } = (await player.state()).me;
    if (!this.#has('log in')) this.#add('log in', true, `The character is at ${x},${z}`);
    while (!player.world) {
      this.activity = 'Waiting for the knowledge pack';
      await sleep(RETRY_MS);
      await player.next();
    }
    for (const step of ['walk', 'bank', 'talk'] as const) {
      if (this.#has(step)) continue;
      this.activity = `Live check: ${step}`;
      const { ok, detail } = await this[step](player, player.world);
      this.#add(step, ok, detail);
    }
    this.activity = null;
  }

  private async walk(player: Player, world: World) {
    const s = player.now!;
    const place = walkTo(world, s) ?? bankNear(world, s);
    const goal = `${place.x},${place.z},${place.level}`;
    const { status, reason } = await runSkill(player, 'travel', { place: goal, teleport: false });
    return { ok: status === 'done', detail: `to ${place.name}. ${reason}` };
  }

  /** Only opens it: nothing is put in or taken out. */
  private async bank(player: Player) {
    player.bank = null;
    const { status, reason } = await runSkill(player, 'bank', { deposit: 'none', withdraw: [] });
    const kinds = Object.keys(player.bank ?? {}).length;
    const ok = status === 'done' && player.bank !== null;
    return { ok, detail: ok ? `It holds ${kinds} kinds of items.` : reason };
  }

  private async talk(player: Player) {
    const failed: string[] = [];
    const tried = new Set<string>();
    while (tried.size < MOST_TALKS) {
      // They walk about, so look again each time.
      const [next] = (await player.state()).npcs
        .filter((n) => n.options.includes('Talk-to') && !tried.has(n.id))
        .sort((a, b) => (a.steps ?? 999) - (b.steps ?? 999));
      if (!next) break;
      tried.add(next.id);
      const { status, reason } = await runSkill(player, 'talk', { npc: next.id, purpose: '' });
      if (status === 'done') return { ok: true, detail: `${next.name}: ${reason}` };
      failed.push(`${next.name}: ${reason}`);
    }
    return { ok: false, detail: failed.join(' ') || 'Nobody to talk to is in view.' };
  }

  /** Call about once a second. Says when to log out, and when it is all over. */
  tick(state: { ingame: boolean; detail: string }): 'go on' | 'log out' | 'over' {
    if (this.#has('log out') || this.#has('time')) return 'over';
    if (this.#now() - this.#since > MOST_MS) {
      this.#add('time', false, `Not over after 15 minutes. ${state.detail}`);
      return 'over';
    }
    if (!this.#has('talk')) return 'go on';
    if (state.ingame) return 'log out';
    this.#add('log out', true, 'The character is out of the game.');
    return 'over';
  }
}
