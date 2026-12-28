import type { ItemSlot, Snapshot, World } from '@harness/protocol';
import { isFood, named } from '../facts.ts';
import { DISTURBED } from '../player.ts';
import { originOf } from '../recipes.ts';
import { useBank } from './bank.ts';
import {
  blocked,
  count,
  done,
  INVENTORY_SIZE,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { xpForLevel } from './until.ts';

export interface PrayArgs {
  /** The name of the bones, or "all". */
  bones: string;
  amount: number | null;
  level: number | null;
}

const NO_PACK = 'What bones give is not known yet, because the knowledge pack is being built.';
const FRUITLESS = 5;
/** Food for the way that stays in the bag. */
const MOST_FOOD = 3;

const isAll = (bones: string) => /^(all|any)( bones)?$/i.test(bones.trim());
/** The names of the bones that are meant, those with the most experience first. */
export const kindsOfBones = ({ bones }: World, text: string): string[] =>
  Object.keys(bones)
    .filter((name) => isAll(text) || named(text)({ name }))
    .sort((a, b) => bones[b]! - bones[a]!);

/** Bury one of these out of the bag. Returns whether it is gone, and else why it is not. */
export async function buryOne(ctx: Ctx, { id, name }: ItemSlot): Promise<true | string> {
  const { player } = ctx;
  const before = count(player.now!, name);
  const isGone = (s: Snapshot) => count(s, name) < before;
  const outcome = await player.do({ do: 'interact', target: id, option: 'Bury' }, (s) =>
    isGone(s) ? 'Buried.' : null,
  );
  if (!isGone(player.now!)) return outcome.reason;
  // The next click counts only when the character has got up again.
  const { patient } = ctx;
  ctx.patient = true;
  await player.next();
  ctx.patient = patient;
  return true;
}

async function run(ctx: Ctx, { bones, amount, level }: PrayArgs): Promise<SkillEnd> {
  const { player } = ctx;
  const world = player.world!;
  const kinds = kindsOfBones(world, bones);
  const held = (s: Snapshot) => kinds.reduce((n, name) => n + count(s, name), 0);
  const stored = () => kinds.reduce((n, name) => n + (player.bank?.[name] ?? 0), 0);
  const xp = () => player.now!.stats['prayer']?.xp ?? 0;
  const first = xp();
  const goal = level === null ? Infinity : xpForLevel(level);
  if (held(player.now!) === 0 && player.bank === null) {
    const seen = await useBank(ctx, () => false);
    if (seen.status !== 'done') return seen;
  }
  const total = Math.min(amount ?? Infinity, held(player.now!) + stored());
  let [buried, vain] = [0, 0];
  const result = () => `Buried ${buried}, for ${Math.round(xp() - first)} prayer xp.`;
  for (;;) {
    const s = player.now!;
    const trained = goal > first && goal < Infinity ? (xp() - first) / (goal - first) : 0;
    ctx.within = Math.min(1, Math.max(buried / Math.max(1, total), trained));
    ctx.progress(ctx.within, `Burying bones: ${buried} so far`);
    if (buried >= (amount ?? Infinity)) return done(result());
    if (xp() >= goal) return done(`Reached level ${level} prayer. ${result()}`);
    const next = kinds.flatMap((name) => s.inventory.filter((i) => i.name === name))[0];
    if (!next) {
      if (stored() === 0) {
        if (buried > 0 && level === null) return done(`No bones are left. ${result()}`);
        const [name] = kinds;
        const from = isAll(bones) ? null : originOf(world, name!);
        return blocked(
          `There are no ${isAll(bones) ? 'bones' : name} in the bag or the bank.${from ? ` ${from}.` : ''}${buried > 0 ? ` ${result()}` : ''}`,
        );
      }
      const food = s.inventory.filter(isFood).length;
      const fetched = await useBank(
        ctx,
        (i) => !(isFood(i) && food <= MOST_FOOD),
        (holds) => {
          let room = INVENTORY_SIZE - player.now!.inventory.length;
          return kinds
            .filter((name) => holds.includes(name))
            .flatMap((item) => {
              const n = Math.min(room, player.bank?.[item] ?? room, (amount ?? Infinity) - buried);
              room -= n;
              return n > 0 ? [{ item, amount: n }] : [];
            });
        },
      );
      if (fetched.status !== 'done') return fetched;
      if (held(player.now!) === 0) return blocked(`No bones came out of the bank. ${result()}`);
      continue;
    }
    const isBuried = await buryOne(ctx, next);
    if (isBuried === true) {
      buried++;
      vain = 0;
    } else if (isBuried !== DISTURBED && ++vain >= FRUITLESS) {
      return { status: 'stuck', reason: `${next.name} cannot be buried: ${isBuried}` };
    }
  }
}

export const pray: Skill<PrayArgs> = {
  check(_, { bones }, world) {
    if (!world) return NO_PACK;
    if (kindsOfBones(world, bones).length > 0) return null;
    return `"${bones}" cannot be buried. What can: ${Object.keys(world.bones).join(', ')}.`;
  },
  run,
};
