import { isNoted, noted, unnoted } from '@harness/protocol';
import type { Snapshot, Spell, World } from '@harness/protocol';
import { isFood, named } from '../facts.ts';
import { DISTURBED, type Player } from '../player.ts';
import { bagOf, together, type Holdings } from '../recipes.ts';
import { findFood } from '../food.ts';
import { barsOf, findFoe, findSpell, namesOf } from '../methods.ts';
import { runesToBring } from '../spells.ts';
import { describeStaff, describeSwap, holdStaff, stavesFor } from '../staves.ts';
import { useBank } from './bank.ts';
import { isStarved, Quarry } from './curse.ts';
import { waysTo } from '../trace.ts';
import { findSeen } from './simple.ts';
import {
  blocked,
  count,
  done,
  INVENTORY_SIZE,
  words,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { teleportBy, teleports } from './teleport.ts';
import { xpForLevel } from './until.ts';

export interface CastArgs {
  spell: string;
  target: string | null;
  amount: number | null;
  level: number | null;
  /** For curses: where, or null for the best place, and what to eat. */
  area?: string | null;
  food?: string | null;
}

const NO_PACK = 'No spell is known yet, because the knowledge pack is being built.';
const FRUITLESS = 4;
/** Food for the way that stays in the bag. */
const MOST_FOOD = 3;
/** Whoever is cursed hits back. */
const MEALS = 10;
const LATE_TICKS = 3;
/** Why somebody takes no curse now. */
const REFUSED =
  /has already been|already held by|currently immune|already under attack|else is fighting/i;

/** Spells that change something in the bag. */
const onItems = (spell: Spell) => ['alchemy', 'enchanting', 'smelting'].includes(spell.use);

/** What one cast uses up besides runes: the item it is cast on first. Null if it cannot be. */
export function materialsOf(
  world: World,
  spell: Spell,
  target: string | null,
): { item: string; count: number; level?: number }[] | null {
  if (spell.use === 'bones') return [{ item: 'Bones', count: 1 }];
  if (!onItems(spell)) return [];
  if (!target) return null;
  const isIt = named(unnoted(target));
  if (spell.use === 'enchanting') {
    const [item] = Object.entries(spell.turns).find(([from, to]) =>
      [from, to].some((name) => isIt({ name })),
    ) ?? [null];
    return item ? [{ item, count: 1 }] : null;
  }
  if (spell.use === 'smelting') {
    const bars = barsOf(world);
    const bar =
      bars.find((r) => isIt({ name: r.product })) ??
      bars.find((r) => isIt({ name: r.materials[0]!.item }));
    return bar ? bar.materials.map((m) => ({ ...m, level: bar.level })) : null;
  }
  return [{ item: unnoted(target), count: 1 }];
}

/** How often all that one cast takes is there. */
const timesWith = (has: Holdings, needs: { item: string; count: number }[]) =>
  Math.min(...needs.map((n) => Math.floor((has[n.item] ?? 0) / n.count)));

/** Go and get what the casts take. Alchemy takes notes just as well, which need less room. */
function fetch(
  ctx: Ctx,
  spell: Spell,
  runes: { item: string; count: number }[],
  things: { item: string; count: number }[],
  wanted: number,
  meal: string | null,
): Promise<SkillEnd> {
  const { player } = ctx;
  const stacks = (item: string) => player.world!.stacks(item);
  const isAlchemy = spell.use === 'alchemy';
  const needs = new Set([...runes, ...things].map((n) => n.item));
  const food = player.now!.inventory.filter(isFood).length;
  return useBank(
    ctx,
    (i) => !needs.has(unnoted(i.name)) && !(isFood(i) && (food <= MOST_FOOD || meal)),
    () => {
      const s = player.now!;
      const bag = together(bagOf(s), null);
      const all = together(bag, bagOf({ ...s, inventory: s.window?.items ?? [] }));
      const loose = isAlchemy ? [] : things.filter((n) => !stacks(n.item));
      const free =
        INVENTORY_SIZE - s.inventory.filter((i) => !loose.some((n) => n.item === i.name)).length;
      const each = loose.reduce((n, m) => n + m.count, 0);
      const newRunes = runes.filter((r) => !bag[r.item]).length;
      const fit = each === 0 ? Infinity : Math.floor((free - newRunes - 1) / each);
      const times = Math.min(wanted, fit, timesWith(all, [...runes, ...things]));
      const meals = meal ? [{ item: meal, amount: MEALS - food }] : [];
      return [...runes, ...things]
        .map((n) => ({
          item: isAlchemy && things.includes(n) && !stacks(n.item) ? noted(n.item) : n.item,
          amount: times * n.count - (bag[n.item] ?? 0),
        }))
        .concat(meals)
        .filter((n) => n.amount > 0);
    },
  );
}

/** What is short of the casts, and where to get it. */
function shortOf(player: Player, spell: Spell, needs: { item: string; count: number }[]): string {
  const has = together(bagOf(player.now!), player.bank);
  const missing = needs.filter((n) => (has[n.item] ?? 0) < n.count);
  const where = missing.map(({ item, count }) => waysTo(player, item, count));
  const each = needs.map((n) => `${n.count} ${n.item}`).join(', ');
  const lacking = missing.map((m) => m.item);
  const staves = stavesFor(player.world!, player.now!, player.bank, lacking).filter(
    (staff) => staff.isAtHand,
  );
  const held =
    staves.length > 0
      ? ` A staff in the hand would do: ${staves.map(describeStaff).join('; ')}.`
      : '';
  return `Each ${spell.name} takes ${each}. Neither in the bag nor in the bank: ${lacking.join(', ')}.${held} ${where.join(' ')}`;
}

async function run(ctx: Ctx, args: CastArgs): Promise<SkillEnd> {
  const { player } = ctx;
  const world = player.world!;
  const spell = findSpell(world, args.spell)!;
  const things = materialsOf(world, spell, args.target)!;
  const isOnce = args.level === null && !onItems(spell);
  const amount = args.amount ?? (isOnce ? 1 : Infinity);
  const xp = () => player.now!.stats['magic']?.xp ?? 0;
  const first = xp();
  const goal = args.level === null ? Infinity : xpForLevel(args.level);
  const coins = count(player.now!, 'Coins');
  let [casts, vain] = [0, 0];
  const quarry = spell.use === 'curse' ? new Quarry(ctx, args.target!, args.area ?? null) : null;
  let meal: string | null = null;
  if (quarry && args.food) {
    if (player.bank === null) {
      const seen = await useBank(ctx, () => false);
      if (seen.status !== 'done') return seen;
    }
    meal = findFood(world, player.bank, args.food);
  }
  // For a single spell nobody changes weapons, unless it cannot be cast without the staff.
  const lacks = timesWith(
    bagOf(player.now!),
    Object.entries(runesToBring(world, player.now!, spell.runes)).map(([item, n]) => ({
      ...{ item, count: n },
    })),
  );
  const before = player.now!;
  if (!isOnce || lacks < 1) await holdStaff(player, spell.runes);
  const swap = describeSwap(before, player.now!);
  const result = () => {
    const paid = count(player.now!, 'Coins') - coins;
    const gave = spell.use === 'alchemy' && paid > 0 ? `, for ${paid} coins` : '';
    return `Cast ${spell.name} ${casts} ${casts === 1 ? 'time' : 'times'}${gave}.${swap}`;
  };
  /** Slots with the item, or notes for it, which alchemy takes too. */
  const slot = (s: Snapshot) =>
    s.inventory.find(
      (i) =>
        i.name === things[0]?.item ||
        (spell.use === 'alchemy' && isNoted(i.name) && unnoted(i.name) === things[0]?.item),
    );

  for (;;) {
    const s = player.now!;
    const trained = goal > first && goal < Infinity ? (xp() - first) / (goal - first) : 0;
    ctx.within = Math.min(1, Math.max(trained, casts / amount));
    ctx.progress(ctx.within, `${spell.name}: ${casts} so far`);
    if (casts >= amount) return done(result());
    if (xp() >= goal) return done(`Reached level ${args.level} magic. ${result()}`);

    const runes = Object.entries(runesToBring(world, s, spell.runes)).map(([item, n]) => ({
      item,
      count: n,
    }));
    const needs = [...runes, ...things];
    const bag = spell.use === 'alchemy' ? together(bagOf(s), null) : bagOf(s);
    const isShort = needs.length > 0 && timesWith(bag, needs) < 1;
    if (isShort || (quarry && isStarved(ctx, meal))) {
      if (player.bank === null) {
        const seen = await useBank(ctx, () => false);
        if (seen.status !== 'done') return seen;
        continue;
      }
      if (timesWith(together(bagOf(s), player.bank), needs) < 1) {
        const text = `${casts > 0 ? `${result()} ` : ''}${shortOf(player, spell, needs)}`;
        return casts > 0 && args.amount === null && args.level === null
          ? done(text)
          : blocked(text);
      }
      ctx.fighting = false;
      const fetched = await fetch(ctx, spell, runes, things, amount - casts, meal);
      if (fetched.status !== 'done') return fetched;
      const now = spell.use === 'alchemy' ? together(bagOf(player.now!), null) : bagOf(player.now!);
      if (timesWith(now, needs) < 1) {
        return blocked(`The bag has no room for what ${spell.name} takes. ${result()}`);
      }
      continue;
    }

    if (spell.use === 'teleport') {
      if (await teleportBy(player, spell.name)) {
        casts++;
        vain = 0;
      } else if (++vain >= FRUITLESS) {
        return blocked(`${spell.name} did not work. ${s.messages.at(-1)?.text ?? ''}`);
      }
      continue;
    }
    const prey = quarry && (await quarry.next());
    if (quarry && !prey) continue;
    if (prey && 'status' in prey) {
      return casts > 0 ? { ...prey, reason: `${prey.reason} ${result()}` } : prey;
    }
    const on =
      prey ?? (onItems(spell) ? slot(s) : args.target ? findSeen(s, args.target) : undefined);
    if (!on && args.target && !onItems(spell)) return blocked(`${args.target} is not in view.`);
    const before = xp();
    const heard: string[] = [];
    let castAt = Infinity;
    const outcome = await player.do(
      { do: 'cast', spell: spell.name, target: on?.id ?? null },
      (now, news) => {
        heard.push(...words(news));
        if (xp() > before) castAt = Math.min(castAt, now.tick);
        if (prey && heard.some((t) => REFUSED.test(t))) return 'It takes none now.';
        return xp() > before ? 'Cast.' : null;
      },
    );
    const isRefused = prey !== null && heard.some((t) => REFUSED.test(t));
    for (let i = 0; i < LATE_TICKS && xp() === before && !isRefused; i++)
      heard.push(...words(await player.next()));
    if (xp() > before) {
      casts++;
      vain = 0;
      castAt = Math.min(castAt, player.now!.tick);
      if (prey) quarry!.worked(prey, spell);
      ctx.patient = true;
      // The next one waits until this one is over.
      while (casts < amount && player.now!.tick < castAt + spell.ticks - 1) await player.next();
      ctx.patient = false;
    } else if (isRefused || (prey && !player.now!.npcs.some((n) => n.id === prey.id))) {
      quarry!.failed(prey!);
    } else if (outcome.reason !== DISTURBED && ++vain >= FRUITLESS) {
      const why = [outcome.reason, ...heard].filter(Boolean).at(-1) ?? 'Nothing happened.';
      return blocked(`${spell.name} does not work: ${why} ${result()}`);
    }
  }
}

export const cast: Skill<CastArgs> = {
  check(s, { spell: name, target }, world) {
    if (!world) return NO_PACK;
    const spell = findSpell(world, name);
    if (!spell) return `Unknown spell "${name}". There are: ${namesOf(world.magic)}.`;
    if (!s.openTabs.includes('magic')) return 'The spell book is not open to the character yet.';
    const level = s.stats['magic']?.level ?? 1;
    if (level < spell.level) {
      return `${spell.name} needs level ${spell.level} magic; it is ${level} now.`;
    }
    const quest = teleports.find((t) => t.spell === spell.name)?.quest;
    if (quest && s.quests && !s.quests.done.includes(quest)) {
      return `${spell.name} can only be cast by those who have done ${quest}.`;
    }
    if (spell.use === 'curse' && !target) {
      return `${spell.name} has to be cast on a creature that can be attacked. Name one as target.`;
    }
    if (spell.use === 'curse' && !findFoe(world, target!) && !s.npcs.some(named(target!))) {
      return `No creature "${target}" that can be attacked is known.`;
    }
    const materials = materialsOf(world, spell, target);
    if (materials) {
      const least = Math.max(1, ...materials.map((m) => m.level ?? 1));
      const smithing = s.stats['smithing']?.level ?? 1;
      return smithing < least ? `That bar needs level ${least} smithing; it is ${smithing}.` : null;
    }
    const known = Object.keys(spell.turns);
    if (known.length > 0) return `${spell.name} is cast on one of: ${known.join(', ')}.`;
    return `${spell.name} has to be cast on something in the bag${target ? `, and ${target} is nothing for it` : ''}.`;
  },
  run,
};
