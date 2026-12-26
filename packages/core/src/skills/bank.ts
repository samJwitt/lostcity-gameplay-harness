import type { ItemSlot, Snapshot } from '@harness/protocol';
import { isTool, named } from '../facts.ts';
import { bankNear } from '../whereabouts.ts';
import { blocked, count, done, words, type Ctx, type Skill, type SkillEnd } from './skill.ts';
import { travelTo } from './travel.ts';

const isOpen = (s: Snapshot) => s.window?.text.some((t) => /bank of runescape/i.test(t)) ?? false;
const booth = (s: Snapshot) =>
  s.scenery.find((l) => l.name === 'Bank booth' && l.steps !== null && l.options.length > 0);

async function open(ctx: Ctx): Promise<SkillEnd | null> {
  const { player } = ctx;
  let s = await player.state();
  if (isOpen(s)) return null;
  if (!booth(s) || booth(s)!.steps! > 15) {
    const there = await travelTo(ctx, bankNear(player.world, s), 6);
    if (there.status !== 'done') return there;
    s = player.now!;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const target = booth(s);
    if (!target) return blocked('There is no bank booth in reach here.');
    const quick = target.options.find((o) => /^use-quickly$/i.test(o));
    await player.do({ do: 'interact', target: target.id, option: quick ?? target.options[0]! });
    // The slow way goes through the bank teller.
    for (let i = 0; i < 6 && player.now!.dialogue && !isOpen(player.now!); i++) {
      const { choices } = player.now!.dialogue;
      const access = choices.findIndex((c) => /access|bank account/i.test(c));
      await player.do(
        choices.length > 0 ? { do: 'choose', option: Math.max(0, access) + 1 } : { do: 'continue' },
      );
    }
    s = player.now!;
    if (isOpen(s)) return null;
  }
  return blocked('The bank did not open.');
}

/** What the game says about things that no bank takes, such as a genie's lamp. */
const REFUSED = /prevents you from banking|can('|no)?t bank/i;

const bagged = (s: Snapshot) => (s.side?.items ?? []).filter((i) => i.options.some(isDeposit));
const isDeposit = (o: string) => /^deposit all$/i.test(o);

async function deposit(ctx: Ctx, which: (i: ItemSlot) => boolean): Promise<number> {
  const { player } = ctx;
  let stacks = 0;
  const tried = new Set<string>();
  for (;;) {
    const next = bagged(player.now!).find(
      (i) => which(i) && !tried.has(i.name) && !player.unbankable.has(i.name),
    );
    if (!next) return stacks;
    tried.add(next.name);
    const total = (s: Snapshot) =>
      bagged(s)
        .filter((i) => i.name === next.name)
        .reduce((n, i) => n + i.count, 0);
    await player.do(
      { do: 'interact', target: next.id, option: next.options.find(isDeposit)! },
      (now, news) => {
        if (words(news).some((t) => REFUSED.test(t))) {
          player.unbankable.add(next.name);
          return 'Refused.';
        }
        return total(now) === 0 ? 'Deposited.' : null;
      },
    );
    if (isOpen(player.now!) && total(player.now!) === 0) stacks++;
  }
}

async function withdraw(ctx: Ctx, name: string, amount: number | null): Promise<string | null> {
  const { player } = ctx;
  const inBank = (s: Snapshot) => s.window?.items.find(named(name));
  const stack = inBank(player.now!);
  if (!stack) return `There is no ${name} in the bank.`;
  const wanted = Math.min(amount ?? stack.count, stack.count);
  const exact = [1, 5, 10].includes(wanted) ? `Withdraw ${wanted}` : 'Withdraw X';
  const label = wanted === stack.count ? 'Withdraw All' : exact;
  const option = stack.options.find((o) => o.toLowerCase() === label.toLowerCase());
  if (!option) return `${name} cannot be withdrawn.`;
  const took = (now: Snapshot) => ((inBank(now)?.count ?? 0) < stack.count ? 'Withdrawn.' : null);
  await player.do({ do: 'interact', target: stack.id, option }, took);
  if (player.now!.asksAmount) await player.do({ do: 'amount', value: wanted }, took);
  return took(player.now!) ? null : `${name} could not be withdrawn.`;
}

/** How often to open the bank again if something closes it. */
const VISITS = 3;

interface Take {
  item: string;
  amount: number | null;
}

/** Go to a bank if there is none here, and put things in or take them out. */
export async function useBank(
  ctx: Ctx,
  which: (i: ItemSlot) => boolean,
  take: Take[] | ((holds: string[]) => Take[]) = [],
): Promise<SkillEnd> {
  const { windows } = ctx;
  ctx.ownDialogue = ctx.windows = true;
  try {
    let stacks = 0;
    const taken = new Set<string>();
    const inside = () => ctx.player.now!.window?.items ?? [];
    for (let visit = 0; visit < VISITS; visit++) {
      const failed = await open(ctx);
      if (failed) return failed;
      ctx.progress(0.7, 'Using the bank');
      // The contents arrive just after the window.
      await ctx.player.next();
      stacks += await deposit(ctx, which);
      const problems: string[] = [];
      const wanted = typeof take === 'function' ? take(inside().map((i) => i.name)) : take;
      for (const { item, amount } of wanted) {
        if (taken.has(item)) continue;
        const problem = await withdraw(ctx, item, amount);
        if (problem) problems.push(problem);
        else taken.add(item);
      }
      // Whoever has to run away closes the bank.
      if (!isOpen(ctx.player.now!)) continue;
      ctx.player.bank = Object.fromEntries(inside().map((i) => [i.name, i.count]));
      await ctx.player.do({ do: 'close' }, (s) => (s.window ? null : 'Closed.'));
      const kept = ctx.player.now!.inventory.filter(
        (i) => which(i) && ctx.player.unbankable.has(i.name),
      );
      const names = [...new Set(kept.map((i) => i.name))].join(', ');
      const summary = `Deposited ${stacks} kinds of items.${names ? ` No bank takes ${names}.` : ''}`;
      return problems.length > 0 ? blocked(`${problems.join(' ')} ${summary}`) : done(summary);
    }
    return blocked('The bank closed each time before all was done.');
  } finally {
    ctx.ownDialogue = false;
    ctx.windows = windows;
  }
}

export const bank: Skill<{
  deposit: 'all' | 'all_except_tools' | 'none';
  withdraw: { item: string; amount: number | null }[];
}> = {
  windows: true,
  run: (ctx, args) =>
    useBank(
      ctx,
      (i) => args.deposit === 'all' || (args.deposit === 'all_except_tools' && !isTool(i.name)),
      args.withdraw,
    ),
};

/** Drop every item of these names, two a tick. */
export async function drop({ player }: Ctx, names: string[]): Promise<void> {
  const left = () => names.reduce((n, name) => n + count(player.now!, name), 0);
  for (let round = 0; round < 3 && left() > 0; round++) {
    const slots = player.now!.inventory.filter((i) => names.includes(i.name));
    for (const [index, slot] of slots.entries()) {
      await player.send({ do: 'interact', target: slot.id, option: 'Drop' });
      if (index % 2 === 1) await player.next();
    }
    await player.next();
    await player.next();
  }
}
