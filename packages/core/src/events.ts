import type { GameEvent, ItemSlot, Snapshot } from '@harness/protocol';
import { isAttacker } from './threats.ts';

function totals(items: ItemSlot[]): Map<string, number> {
  const all = new Map<string, number>();
  for (const { name, count } of items) all.set(name, (all.get(name) ?? 0) + count);
  return all;
}

/** One quest may end and begin another. */
const MOST_QUESTS = 2;

/** What happened between two snapshots. */
export function eventsBetween(before: Snapshot, after: Snapshot): GameEvent[] {
  const events: GameEvent[] = [];

  for (const [skill, now] of Object.entries(after.stats)) {
    const then = before.stats[skill];
    if (!then) continue;
    if (now.xp > then.xp) events.push({ type: 'xp', skill, gained: now.xp - then.xp });
    if (now.level > then.level) events.push({ type: 'level_up', skill, level: now.level });
  }

  // Wearing something moves it from one list to the other, which is neither gain nor loss.
  const had = totals([...before.inventory, ...before.worn]);
  const has = totals([...after.inventory, ...after.worn]);
  for (const item of new Set([...had.keys(), ...has.keys()])) {
    const change = (has.get(item) ?? 0) - (had.get(item) ?? 0);
    if (change > 0) events.push({ type: 'item_gained', item, count: change });
    if (change < 0) events.push({ type: 'item_lost', item, count: -change });
  }

  const from = before.stats['hitpoints']?.now ?? 0;
  const to = after.stats['hitpoints']?.now ?? 0;
  if (from !== to) events.push({ type: 'hp', from, to });

  const news = (['started', 'done'] as const).flatMap((at) =>
    (after.quests?.[at] ?? [])
      .filter((quest) => before.quests && !before.quests[at].includes(quest))
      .map((quest) => ({ type: `quest_${at}` as const, quest })),
  );
  // More at once is the list being filled in after the login.
  if (news.length <= MOST_QUESTS) events.push(...news);

  if (after.dialogue && !before.dialogue) {
    events.push({ type: 'dialogue_opened', text: after.dialogue.text.join(' ') });
  }
  if (after.window && after.window.component !== before.window?.component) {
    events.push({ type: 'window_opened', text: after.window.text.slice(0, 3).join(' ') });
  }
  if (
    after.tutorial &&
    `${after.tutorial.title}${after.tutorial.text}` !==
      `${before.tutorial?.title}${before.tutorial?.text}`
  ) {
    events.push({ type: 'tutorial', title: after.tutorial.title || after.tutorial.text });
  }

  const last = before.messages.at(-1)?.seq ?? 0;
  for (const { seq, text } of after.messages) {
    if (seq <= last) continue;
    events.push({ type: 'message', text });
    if (/^oh dear.*you are dead/i.test(text)) events.push({ type: 'died' });
  }

  const already = new Set(before.npcs.filter((n) => n.target === 'me').map((n) => n.id));
  for (const npc of after.npcs) {
    if (isAttacker(npc) && !already.has(npc.id)) {
      events.push({ type: 'npc_targeting_me', npc: npc.id });
    }
  }
  return events;
}
