import {
  isNoted,
  noted,
  unnoted,
  type ItemSlot,
  type Snapshot,
  type Spot,
} from '@harness/protocol';
import { named, staysInBag } from '../facts.ts';
import { bagOf } from '../recipes.ts';
import { bankNear } from '../whereabouts.ts';
import {
  blocked,
  done,
  INVENTORY_SIZE,
  warnOnce,
  words,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { discard, isUnneeded, sortBank } from './tidy.ts';
import { travelTo } from './travel.ts';

const isOpen = (s: Snapshot) => s.window?.text.some((t) => /bank of runescape/i.test(t)) ?? false;
/** Where the bank can be opened. In some places it is a chest, or only a teller. */
const booth = (s: Snapshot) =>
  s.scenery.find(
    (l) =>
      /^(bank (booth|chest)|shantay chest)$/i.test(l.name) &&
      l.steps !== null &&
      l.options.length > 0,
  ) ?? s.npcs.find((n) => n.steps !== null && n.options.includes('Bank'));

async function open(ctx: Ctx, to?: Spot): Promise<SkillEnd | null> {
  const { player } = ctx;
  let s = await player.state();
  if (isOpen(s)) return null;
  if (!booth(s) || booth(s)!.steps! > 15) {
    const there = await travelTo(ctx, bankNear(player.world, s, s.me, to, player.shut), 6);
    if (there.status !== 'done') return there;
    s = player.now!;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const target = booth(s);
    if (!target) return blocked('There is no bank booth in reach here.');
    const quick = target.options.find((o) => /^(use-quickly|bank)$/i.test(o));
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
  const tried = new Set<string>();
  const done = new Set<string>();
  for (;;) {
    const next = bagged(player.now!).find(
      (i) => which(i) && !tried.has(i.name) && !player.unbankable.has(i.name),
    );
    if (!next) return done.size;
    const total = (s: Snapshot) =>
      bagged(s)
        .filter((i) => i.name === next.name)
        .reduce((n, i) => n + i.count, 0);
    const before = total(player.now!);
    await player.do(
      { do: 'interact', target: next.id, option: next.options.find(isDeposit)! },
      (now, news) => {
        if (words(news).some((t) => REFUSED.test(t))) {
          player.unbankable.add(next.name);
          return 'Refused.';
        }
        return total(now) < before ? 'Deposited.' : null;
      },
    );
    if (!isOpen(player.now!)) tried.add(next.name);
    // Things that look alike can be of several kinds, such as herbs. Each goes in by itself.
    else if (total(player.now!) < before) done.add(next.name);
    else tried.add(next.name);
  }
}

/** The game variable that the buttons for "Withdraw as: Item, Note" set. */
const AS_NOTES = 115;

/** Have the open bank give notes, or items. */
async function giveNotes({ player }: Ctx, yes: boolean): Promise<void> {
  const button = player.now!.window?.buttons.find(
    (b) => b.sets?.variable === AS_NOTES && b.sets.value === Number(yes),
  );
  if (!button) return;
  await player.send({ do: 'press', component: button.component });
  await player.next();
}

/** Returns what went wrong, or null. */
async function withdraw(ctx: Ctx, name: string, amount: number | null): Promise<string | null> {
  const { player } = ctx;
  const inBank = (s: Snapshot) => s.window?.items.filter(named(name)) ?? [];
  const sum = (s: Snapshot) => inBank(s).reduce((n, i) => n + i.count, 0);
  const all = sum(player.now!);
  // Things that look alike can be of several kinds, such as herbs. The first may not be enough.
  const [stack] = inBank(player.now!).toSorted((a, b) => b.count - a.count);
  if (!stack) return `There is no ${name} in the bank.`;
  const wanted = Math.min(amount ?? stack.count, stack.count);
  const exact = [1, 5, 10].includes(wanted) ? `Withdraw ${wanted}` : 'Withdraw X';
  const label = wanted === stack.count ? 'Withdraw All' : exact;
  const option = stack.options.find((o) => o.toLowerCase() === label.toLowerCase());
  if (!option) return `${name} cannot be withdrawn.`;
  const took = (now: Snapshot) => (sum(now) < all ? 'Withdrawn.' : null);
  await player.do({ do: 'interact', target: stack.id, option }, took);
  if (player.now!.asksAmount) await player.do({ do: 'amount', value: wanted }, took);
  if (!took(player.now!)) return `${name} could not be withdrawn.`;
  const left = (amount ?? all) - wanted;
  const isRest = left > 0 && all - sum(player.now!) >= wanted && sum(player.now!) > 0;
  if (isRest && isOpen(player.now!)) await withdraw(ctx, name, left);
  return null;
}

/**
 * Take out what lies in the open bank and nobody needs, drop it, and open the bank again. As notes
 * even many of a kind are dropped at once. Returns what went wrong, or whether it was opened again.
 */
async function clearOut(ctx: Ctx): Promise<SkillEnd | boolean> {
  const { player } = ctx;
  const inside = player.now!.window?.items ?? [];
  const names = [...new Set(inside.map((i) => i.name))].filter((name) => isUnneeded(player, name));
  const isFull = () => player.now!.inventory.length >= INVENTORY_SIZE;
  if (names.length === 0 || isFull()) return false;
  await giveNotes(ctx, true);
  for (const name of names) if (!isFull() && isOpen(player.now!)) await withdraw(ctx, name, null);
  await player.do({ do: 'close' }, (s) => (s.window ? null : 'Closed.'));
  await discard(ctx);
  const failed = await open(ctx);
  if (failed) return failed;
  await player.next();
  // What could not be dropped goes back.
  await deposit(ctx, (i) => names.includes(unnoted(i.name)));
  return true;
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
  /** Where to go from there. */
  to?: Spot,
): Promise<SkillEnd> {
  const { windows } = ctx;
  ctx.ownDialogue = ctx.windows = true;
  try {
    let stacks = 0;
    const taken = new Set<string>();
    let isCleared = false;
    const inside = () => ctx.player.now!.window?.items ?? [];
    const { window, dialogue, npcs } = await ctx.player.state();
    if (!window && !dialogue && !npcs.some((n) => n.target === 'me')) await discard(ctx);
    for (let visit = 0; visit < VISITS; visit++) {
      // Every time that the bank opens, it gives items. If it was open, nobody knows.
      let asNotes = isOpen(await ctx.player.state()) ? null : false;
      const failed = await open(ctx, to);
      if (failed) return failed;
      ctx.progress(0.7, 'Using the bank');
      // The contents arrive just after the window.
      await ctx.player.next();
      stacks += await deposit(ctx, which);
      if (!isCleared && isOpen(ctx.player.now!)) {
        isCleared = true;
        const isAgain = await clearOut(ctx);
        if (typeof isAgain === 'object') return isAgain;
        if (isAgain) asNotes = false;
      }
      await sortBank(ctx, isOpen);
      const problems: string[] = [];
      const remarks: string[] = [];
      const wanted = typeof take === 'function' ? take(inside().map((i) => i.name)) : take;
      for (const { item, amount } of wanted) {
        if (taken.has(item)) continue;
        if (asNotes !== isNoted(item)) await giveNotes(ctx, (asNotes = isNoted(item)));
        const name = unnoted(item);
        const held = () =>
          inside()
            .filter(named(name))
            .reduce((n, i) => n + i.count, 0);
        const before = held();
        const problem = await withdraw(ctx, name, amount);
        if (problem) problems.push(problem);
        else taken.add(item);
        const took = before - held();
        const wanted = Math.min(amount ?? Infinity, before);
        if (!problem && took < wanted && isOpen(ctx.player.now!)) {
          remarks.push(
            `Only ${took} of ${wanted} ${name} fitted in the bag.${asNotes ? '' : ` "${noted(name)}" would take one slot.`}`,
          );
        }
        const hasNote = ctx.player.now!.inventory.some(named(noted(name)));
        if (!problem && asNotes && !hasNote && !ctx.player.world?.stacks(name)) {
          remarks.push(`There are no notes for ${name}, so it came as it is.`);
        }
      }
      // Whoever has to run away closes the bank.
      if (!isOpen(ctx.player.now!)) continue;
      ctx.player.bank = bagOf({ ...ctx.player.now!, inventory: inside() });
      await ctx.player.do({ do: 'close' }, (s) => (s.window ? null : 'Closed.'));
      const kept = ctx.player.now!.inventory.filter(
        (i) => which(i) && ctx.player.unbankable.has(i.name),
      );
      const names = [...new Set(kept.map((i) => i.name))].join(', ');
      const summary = `Deposited ${stacks} kinds of items.${names ? ` No bank takes ${names}.` : ''}${remarks.map((r) => ` ${r}`).join('')}`;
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
  async run(ctx, args) {
    const { player } = ctx;
    await player.state();
    // What nobody can carry is said before the way to the bank.
    const loose = args.withdraw.filter(
      ({ item }) => !isNoted(item) && !(player.world?.stacks(item) ?? true),
    );
    const slots = loose.reduce((n, { amount }) => n + (amount ?? 0), 0);
    const names = loose.map(({ item }) => `"${noted(item)}"`).join(' and ');
    const doubt = warnOnce(
      player,
      `withdraw ${JSON.stringify(args.withdraw)}`,
      slots > INVENTORY_SIZE
        ? `${slots} items take ${slots} slots, and the bag has ${INVENTORY_SIZE}. Withdraw ${names} instead and any number takes one slot. Notes can be carried and sold, but not used, eaten or worn.`
        : null,
    );
    if (doubt) return doubt;
    return useBank(
      ctx,
      (i) => args.deposit === 'all' || (args.deposit === 'all_except_tools' && !staysInBag(i.name)),
      args.withdraw,
    );
  },
};
