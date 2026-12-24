import type { FoundPlace, NpcSeen, Snapshot, World } from '@harness/protocol';
import { distance, isFood, named } from '../facts.ts';
import { locate, traveller } from '../whereabouts.ts';
import { blocked, done, isFull, warnOnce, type Ctx, type Skill, type SkillEnd } from './skill.ts';
import { travelTo } from './travel.ts';
import { tally, type UntilArgs } from './until.ts';

export interface FightArgs {
  npc: string;
  area: string | null;
  style: 'attack' | 'strength' | 'defence' | 'ranged' | 'magic';
  until: UntilArgs;
}

const AREA = 25;
const WAIT_TICKS = 50;
const FRUITLESS = 8;
const LOOT = /^(coins|.* rune|.* arrow|uncut .*)$/i;

/** The button for a way of fighting. Numbers are the game's own: 0 accurate, 1 aggressive. */
async function setStyle({ player }: Ctx, style: FightArgs['style']): Promise<void> {
  if (style === 'ranged' || style === 'magic') return;
  if (!player.now!.openTabs.includes('combat')) return;
  await player.send({ do: 'tab', tab: 'combat' });
  await player.next();
  const buttons = (player.now!.side?.buttons ?? []).filter((b) => b.kind === 'select' && b.sets);
  const last = Math.max(...buttons.map((b) => b.sets!.value));
  const value = { attack: 0, strength: 1, defence: last }[style];
  const button = buttons.find((b) => b.sets!.value === value);
  if (button) await player.send({ do: 'press', component: button.component });
  await player.next();
}

async function loot({ player }: Ctx, at: { x: number; z: number }): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const item = player.now!.ground.find(
      (g) => LOOT.test(g.name) && g.steps !== null && distance(g, at) <= 2,
    );
    if (!item || isFull(player.now!)) return;
    await player.do({ do: 'interact', target: item.id, option: 'Take' });
  }
}

/** What the model may not have known when it chose the place. */
function doubts(world: World | null, s: Snapshot, npc: string, place: FoundPlace): string | null {
  const found = world?.around('npc', npc, place, AREA + 8, traveller(s));
  if (!found || found.here > 0) return null;
  const { nearest } = found;
  const where = nearest
    ? ` The nearest is at ${nearest.x},${nearest.z},${nearest.level}, near ${nearest.name}.`
    : '';
  return `No ${npc} lives within ${AREA + 8} tiles of ${place.name}.${where}`;
}

async function run(ctx: Ctx, args: FightArgs): Promise<SkillEnd> {
  const { player } = ctx;
  ctx.fighting = true;
  const start = { s: await player.state(), at: Date.now() };
  const skill = args.style;
  let kills = 0;
  let waited = 0;
  let fruitless = 0;
  if (args.area) {
    const place = locate(player.world, start.s, args.area)!;
    const doubt = warnOnce(
      player,
      `fight ${args.npc} at ${args.area}`,
      doubts(player.world, start.s, args.npc, place),
    );
    if (doubt) return doubt;
    const there = await travelTo(ctx, place, 8);
    if (there.status !== 'done') return there;
  }
  const { x, z, level } = player.now!.me;
  const base = { name: 'the fighting place', x, z, level };
  await setStyle(ctx, args.style);
  const isPrey = named(args.npc);
  const hits = (s: Snapshot) => Object.values(s.stats).reduce((n, stat) => n + stat.xp, 0);

  for (;;) {
    const s = player.now!;
    const { share, over } = tally(args.until, skill, start, { s, at: Date.now(), count: kills });
    if (over) return done(`${over} ${kills} kills.`);
    ctx.progress(share, `Fighting ${args.npc}: ${kills} kills`);
    const free = (n: NpcSeen) =>
      isPrey(n) && n.options.includes('Attack') && n.target !== 'other' && n.health !== 0;
    const [prey] = s.npcs
      .filter((n) => free(n) && n.steps !== null && distance(n, base) <= AREA)
      .sort((a, b) => Number(b.target === 'me') - Number(a.target === 'me') || a.steps! - b.steps!);
    if (!prey) {
      if (waited++ >= WAIT_TICKS) return blocked(`No ${args.npc} can be reached here.`);
      if (distance(s.me, base) > 6) await travelTo(ctx, base, 4);
      ctx.patient = true;
      await player.next();
      ctx.patient = false;
      continue;
    }
    let last: NpcSeen = prey;
    const before = hits(s);
    const outcome = await player.do(
      { do: 'interact', target: prey.id, option: 'Attack' },
      (now) => {
        const seen = now.npcs.find((n) => n.id === prey.id);
        if (seen) last = seen;
        return !seen || seen.health === 0 ? 'It is dead.' : null;
      },
    );
    if (outcome.reason === 'It is dead.' && hits(player.now!) > before) {
      kills++;
      fruitless = waited = 0;
      await player.next();
      await player.next();
      await loot(ctx, last);
    } else if (hits(player.now!) === before && ++fruitless >= FRUITLESS) {
      return { status: 'stuck', reason: `Attacking ${args.npc} has no effect. ${outcome.reason}` };
    }
  }
}

export const fight: Skill<FightArgs> = {
  check(s, { npc, area }, world) {
    if (area && !locate(world, s, area)) return `Unknown place "${area}".`;
    const seen = s.npcs.find(named(npc));
    if (!seen && !area) return `There is no ${npc} in view. Travel to one first, or give an area.`;
    if (seen && !seen.options.includes('Attack')) return `${npc} cannot be attacked.`;
    if (seen && seen.level > s.me.combatLevel * 2 + 5 && !s.inventory.some(isFood)) {
      return `${npc} is level ${seen.level}, far above ${s.me.combatLevel}, and there is no food.`;
    }
    return null;
  },
  run,
};
