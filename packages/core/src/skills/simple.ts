import type { Button, Entity, ItemSlot, Snapshot, World } from '@harness/protocol';
import { named } from '../facts.ts';
import { doorTowards } from '../tutorial.ts';
import { WEAR_TICKS, wearBest, wearOption } from './gear.ts';
import {
  blocked,
  confirmation,
  count,
  done,
  isFull,
  listChoices,
  windowChoices,
  words,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';

const MAX_PAGES = 60;
const TAKE_TRIES = 3;

/** Read on until there is a choice to make or the talk is over. */
async function readOn(ctx: Ctx): Promise<SkillEnd> {
  const { player } = ctx;
  const said: string[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { dialogue } = player.now!;
    if (!dialogue) {
      // The next page can take a moment.
      await player.next();
      await player.next();
      if (player.now!.dialogue) continue;
      return done(`The talk is over. Last heard: "${said.slice(-3).join(' ')}"`);
    }
    const text = dialogue.text.join(' ');
    if (text && text !== said.at(-1)) said.push(text);
    if (dialogue.choices.length > 0) {
      const choices = dialogue.choices.map((c, i) => `${i + 1}. ${c}`).join(' ');
      return done(`Heard: "${said.slice(-4).join(' ')}" Now choose: ${choices}`);
    }
    if (dialogue.canContinue) await player.do({ do: 'continue' });
    else await player.next();
  }
  return blocked('The talk does not end.');
}

/** Something in view by its number or its name, the nearest first. */
export const findSeen = (s: Snapshot, target: string): Entity | undefined =>
  [...s.npcs, ...s.scenery, ...s.ground].find((e) => e.id === target) ??
  [...s.npcs, ...s.scenery, ...s.ground]
    .filter(named(target))
    .sort((a, b) => (a.steps ?? 999) - (b.steps ?? 999))[0];
const findItem = (s: Snapshot, item: string): ItemSlot | undefined =>
  s.inventory.find((i) => i.id === item) ?? s.inventory.find(named(item));

export const talk: Skill<{ npc: string }> = {
  windows: true,
  check: (s, { npc }) => {
    const found = findSeen(s, npc);
    if (!found) return `There is no ${npc} in view.`;
    return found.options.includes('Talk-to') ? null : `${found.name} does not talk.`;
  },
  async run(ctx, { npc }) {
    const { player } = ctx;
    ctx.ownDialogue = true;
    for (let attempt = 0; attempt < 4; attempt++) {
      const target = findSeen(player.now!, npc);
      if (!target) return blocked(`${npc} has gone out of view.`);
      const door = target.steps === null ? doorTowards(player.now!, target) : null;
      if (door) await player.do(door.act);
      else await player.do({ do: 'interact', target: target.id, option: 'Talk-to' });
      if (player.now!.dialogue) return readOn(ctx);
    }
    return blocked(`${npc} does not answer.`);
  },
};

/** Pick something in a window, and confirm it if the window asks for that. */
export async function pick(ctx: Ctx, button: Button): Promise<SkillEnd> {
  const { player } = ctx;
  const heard: string[] = [];
  const press = ({ component }: Button) =>
    player.do({ do: 'press', component }, (s, news) => {
      heard.push(...words(news));
      return !s.window ? 'Closed.' : words(news).length > 0 ? 'Answered.' : null;
    });
  await press(button);
  const confirm = confirmation(player.now!);
  // If it was refused, there is nothing to confirm.
  if (confirm && heard.length === 0) await press(confirm);
  if (player.now!.window) {
    return blocked(`${button.text}: ${heard.join(' ') || 'nothing came of it.'}`);
  }
  // What came of it is said just after.
  if (!player.now!.dialogue) await player.next();
  if (player.now!.dialogue) return readOn(ctx);
  return done(`Chosen: ${button.text}. ${heard.join(' ')}`.trim());
}

export const choose: Skill<{ option: number }> = {
  windows: true,
  check: (s, { option }) =>
    (s.dialogue?.choices ?? windowChoices(s))[option - 1]
      ? null
      : `There is no choice ${option} open.`,
  async run(ctx, { option }) {
    ctx.ownDialogue = true;
    const s = ctx.player.now!;
    if (!s.dialogue) return pick(ctx, windowChoices(s)[option - 1]!);
    await ctx.player.do({ do: 'choose', option });
    return readOn(ctx);
  },
};

/** What visibly came of one action. */
async function act(
  ctx: Ctx,
  action: Parameters<Ctx['player']['do']>[0],
  isOver: (now: Snapshot) => string | null = () => null,
): Promise<SkillEnd> {
  const { player } = ctx;
  const heard: string[] = [];
  const outcome = await player.do(action, (now, news) => {
    heard.push(...words(news));
    return isOver(now);
  });
  const text = [outcome.reason, ...heard].filter(Boolean).join(' ');
  if (outcome.status !== 'ok') return blocked(text);
  const choices = listChoices(player.now!);
  if (choices) return done(`${player.now!.window!.text.join(' ')} Now choose: ${choices}`);
  return done(text || 'Done.');
}

export const interact: Skill<{ target: string; option: string }> = {
  windows: true,
  check(s, { target, option }) {
    const found = findSeen(s, target) ?? findItem(s, target);
    if (!found) return `${target} is not in view.`;
    const has = found.options.some((o) => o.toLowerCase() === option.toLowerCase());
    return has ? null : `${found.name} has no "${option}". It has: ${found.options.join(', ')}.`;
  },
  run(ctx, { target, option }) {
    const s = ctx.player.now!;
    const { id } = (findSeen(s, target) ?? findItem(s, target))!;
    return act(ctx, { do: 'interact', target: id, option });
  },
};

export const useItem: Skill<{ item: string; target: string }> = {
  windows: true,
  check(s, { item, target }) {
    if (!findItem(s, item)) return `There is no ${item} in the bag.`;
    return (findSeen(s, target) ?? findItem(s, target)) ? null : `${target} is not in view.`;
  },
  run(ctx, { item, target }) {
    const s = ctx.player.now!;
    const on = (findSeen(s, target) ?? findItem(s, target))!;
    return act(ctx, { do: 'use', item: findItem(s, item)!.id, target: on.id });
  },
};

/** Take something off. It stays off until somebody asks for it again. Null if that has worked. */
async function takeOff(ctx: Ctx, name: string): Promise<SkillEnd | null> {
  const { player } = ctx;
  const slot = player.now!.worn.find(named(name));
  if (!slot) return null;
  if (isFull(player.now!)) return blocked(`The bag has no room for ${slot.name}.`);
  player.passed.add(slot.name);
  const isOn = (now: Snapshot) => now.worn.some((i) => i.id === slot.id && i.name === slot.name);
  const { tick } = player.now!;
  const result = await act(ctx, { do: 'interact', target: slot.id, option: 'Remove' }, (now) =>
    !isOn(now) ? 'Off.' : now.tick >= tick + WEAR_TICKS ? 'It is still worn.' : null,
  );
  return isOn(player.now!) ? blocked(result.reason) : null;
}

/** Things that were asked for together, though only one of them can be worn at a time. */
function rivals(s: Snapshot, items: string[], world: World | null): string[] {
  const bySlot = new Map<number, Set<string>>();
  for (const item of items) {
    const name = (findItem(s, item) ?? s.worn.find(named(item)))?.name;
    const slot = name === undefined ? undefined : world?.wearables?.[name]?.slot;
    if (slot !== undefined) bySlot.set(slot, (bySlot.get(slot) ?? new Set()).add(name!));
  }
  return [...([...bySlot.values()].find((names) => names.size > 1) ?? [])];
}

export const equip: Skill<{ items: string[]; take_off?: string[] | null }> = {
  check: (s, { items, take_off: off }, world) => {
    if (items.length === 0 && !off?.length) return 'Name what to put on or to take off.';
    const bare = (off ?? []).filter((i) => !s.worn.some(named(i)));
    if (bare.length > 0) return `Not worn: ${bare.join(', ')}.`;
    const missing = items.filter(
      (i) => !/\bbest\b/i.test(i) && !findItem(s, i) && !s.worn.some(named(i)),
    );
    if (missing.length > 0) return `Not in the bag: ${missing.join(', ')}.`;
    const all = rivals(s, items, world);
    return all.length > 0
      ? `Only one of these can be worn at a time, so name one: ${all.join(', ')}.`
      : null;
  },
  async run(ctx, { items, take_off: off }) {
    const isBest = items.some((i) => /\bbest\b/i.test(i));
    if (isBest) ctx.player.passed.clear();
    for (const name of off ?? []) {
      const failed = await takeOff(ctx, name);
      if (failed) return failed;
    }
    if (isBest) await wearBest(ctx.player);
    for (const name of items) {
      const slot = findItem(ctx.player.now!, name);
      if (!slot) continue;
      const option = wearOption(slot);
      if (!option) return blocked(`${slot.name} cannot be worn.`);
      const { tick } = ctx.player.now!;
      const isStillThere = (now: Snapshot) => findItem(now, slot.name)?.id === slot.id;
      // Whoever is attacked does not come to rest, so it does not wait for that.
      const result = await act(ctx, { do: 'interact', target: slot.id, option }, (now) =>
        !isStillThere(now) ? 'Worn.' : now.tick >= tick + WEAR_TICKS ? 'It is not worn.' : null,
      );
      if (isStillThere(ctx.player.now!)) return blocked(result.reason);
      // Whoever asks for this one does not want a better one put on right after.
      const place = ctx.player.world?.wearables?.[slot.name]?.slot;
      for (const { name: other } of place === undefined ? [] : ctx.player.now!.inventory) {
        if (ctx.player.world!.wearables[other]?.slot === place) ctx.player.passed.add(other);
      }
      ctx.player.passed.delete(slot.name);
    }
    return done(`Wearing: ${ctx.player.now!.worn.map((i) => i.name).join(', ') || 'nothing'}.`);
  },
};

export const loot: Skill<{ items: string[]; radius: number }> = {
  async run(ctx, { items, radius }) {
    const { player } = ctx;
    const start = player.now!;
    // An attack can get in between, so one failure means little.
    const failed = new Map<string, number>();
    for (let i = 0; i < 40; i++) {
      const s = player.now!;
      if (isFull(s)) break;
      const next = s.ground.find(
        (g) =>
          (failed.get(g.id) ?? 0) < TAKE_TRIES &&
          g.steps !== null &&
          Math.max(Math.abs(g.x - start.me.x), Math.abs(g.z - start.me.z)) <= radius &&
          items.some((name) => named(name)(g)),
      );
      if (!next) break;
      const before = count(s, next.name);
      await player.do({ do: 'interact', target: next.id, option: 'Take' });
      if (count(player.now!, next.name) <= before) {
        failed.set(next.id, (failed.get(next.id) ?? 0) + 1);
      }
    }
    const names = [...new Set(player.now!.inventory.map((i) => i.name))];
    const gained = names
      .map((name) => [name, count(player.now!, name) - count(start, name)] as const)
      .filter(([, n]) => n > 0);
    if (gained.length === 0) return blocked('Nothing was picked up.');
    return done(`Picked up ${gained.map(([name, n]) => `${name}×${n}`).join(', ')}.`);
  },
};

export const wait: Skill<{ condition: string; limit_seconds: number }> = {
  check: (_, { condition }) =>
    /hit ?points?|\bhp\b|heal|recover|regen/i.test(condition)
      ? 'Hitpoints come back at one a minute, just as fast while working. Go on somewhere without DANGER.'
      : null,
  async run(ctx, { limit_seconds }) {
    ctx.patient = true;
    const end = Date.now() + limit_seconds * 1000;
    while (Date.now() < end) {
      ctx.progress(1 - (end - Date.now()) / (limit_seconds * 1000), 'Waiting');
      await ctx.player.next();
      if (ctx.player.now!.dialogue?.choices.length) return done('A choice is open.');
    }
    return done('Waited.');
  },
};
