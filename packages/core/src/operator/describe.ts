import type { Entity, Snapshot, World } from '@harness/protocol';
import { distance, findResource, oreIn, places, resources } from '../facts.ts';
import { INVENTORY_SIZE, isFull } from '../skills/skill.ts';
import { describeThreats, isAttacker } from '../threats.ts';
import type { SkillReport } from '../skills/runner.ts';
import { xpForLevel } from '../skills/until.ts';
import { bankNear, placeAt } from '../whereabouts.ts';
import { parts, type ParsedGoal } from './goal.ts';

const MOST_NPCS = 10;
const MOST_THINGS = 12;
const MOST_OUT_OF_REACH = 4;
const MOST_ITEMS = 6;
const MOST_MESSAGES = 4;

const tally = (all: Record<string, number>) =>
  Object.entries(all).map(([name, n]) => `${n > 0 ? '+' : ''}${n} ${name}`);

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

/** One line about what a skill came to. */
export function describeReport(r: SkillReport): string {
  const xp = tally(r.xp).map((t) => `${t} xp`);
  return [`${r.status} after ${duration(r.ms)}: ${r.reason}`, ...xp, ...tally(r.items)].join(', ');
}

/** The nearest of each kind, with how many there are. */
function group<T extends Entity>(all: T[], name: (t: T) => string, most: number): [T, string][] {
  const groups = new Map<string, T[]>();
  for (const t of [...all].sort((a, b) => (a.steps ?? 99) - (b.steps ?? 99))) {
    const key = `${name(t)} [${t.options.join(', ')}]`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return [...groups]
    .slice(0, most)
    .map(([key, [first, ...more]]) => [
      first!,
      more.length > 0 ? `${key} and ${more.length} more` : key,
    ]);
}

const away = (t: Entity) => (t.steps === null ? 'no way there' : `${t.steps} steps`);

/** How much is left to a level. Without this the model guesses, and is far off. */
function toGo(s: Snapshot, skill: string, goal: number): string {
  const stat = s.stats[skill];
  const left = xpForLevel(goal) - (stat?.xp ?? 0);
  if (!stat || stat.level >= goal || left <= 0) return '';
  const ways = resources
    .filter((r) => r.skill === skill && r.level <= stat.level)
    .map((r) => `${Math.ceil(left / r.xp)} ${r.item}`);
  return `: ${left} xp to go${ways.length > 0 ? `, that is ${ways.join(' or ')}` : ''}`;
}

/** The state as compact text (PLAN.md, section 8.5). No player names. */
export function describe(
  s: Snapshot,
  goal: { text: string; parsed: ParsedGoal } | null,
  memory: string[] = [],
  world: World | null = null,
): string {
  const lines: string[] = [];
  const { me } = s;
  if (goal) {
    const levels = parts(s, goal.parsed).map(
      (p) => `${p.label} ${p.now}/${p.goal}${toGo(s, p.label, p.goal)}`,
    );
    lines.push(`OBJECTIVE ${goal.text}${levels.length > 0 ? ` (now ${levels.join('; ')})` : ''}`);
  }
  lines.push(...memory);
  const place = placeAt(world, me);
  const near = place
    ? distance(place, me) <= 15
      ? ` at ${place.name}`
      : ` ${distance(place, me)} tiles from ${place.name}`
    : '';
  const hp = s.stats['hitpoints'];
  const attackers = s.npcs.filter(isAttacker).map((n) => n.name);
  lines.push(
    `YOU (${me.x},${me.z},${me.level})${near} · HP ${hp?.now}/${hp?.level} · run ${me.energy}% · combat level ${me.combatLevel}${attackers.length > 0 ? ` · attacked by ${attackers.join(', ')}` : ''}`,
  );
  const dangers = describeThreats(s);
  if (dangers.length > 0) lines.push(`DANGER ${dangers.join(' · ')}`);
  const trained = Object.entries(s.stats).filter(([, stat]) => stat.level > 1);
  lines.push(`LEVELS ${trained.map(([n, stat]) => `${n} ${stat.level}`).join(', ')}; others 1`);
  const possible = resources.filter((r) => (s.stats[r.skill]?.level ?? 1) >= r.level);
  lines.push(`CAN GATHER ${possible.map((r) => r.item).join(', ')}`);

  const bag = new Map<string, number>();
  for (const i of s.inventory) bag.set(i.name, (bag.get(i.name) ?? 0) + i.count);
  const items = [...bag].map(([name, n]) => (n > 1 ? `${name}×${n}` : name));
  lines.push(
    `BAG ${s.inventory.length}/${INVENTORY_SIZE}: ${items.join(', ') || 'empty'}${isFull(s) ? '. FULL: bank before gathering more' : ''}`,
  );
  if (s.worn.length > 0) lines.push(`WORN ${s.worn.map((i) => i.name).join(', ')}`);

  const seen = [
    ...group(s.npcs, (n) => (n.level > 0 ? `${n.name} lvl${n.level}` : n.name), MOST_NPCS),
    ...group(
      s.scenery.filter((t) => t.name !== 'Rocks' || oreIn(t.kind)),
      (t) => (t.name === 'Rocks' ? `Rocks with ${oreIn(t.kind)!.item}` : t.name),
      MOST_THINGS + MOST_OUT_OF_REACH,
    ).filter(([t], i, all) => {
      const inReach = all.filter(([other]) => other.steps !== null).length;
      return t.steps !== null ? i < MOST_THINGS : i < inReach + MOST_OUT_OF_REACH;
    }),
    ...group(s.ground, (g) => `${g.name} on the ground`, MOST_ITEMS),
  ];
  lines.push(
    `NEAR ${seen.map(([t, text]) => `${t.id} ${text} (${away(t)})`).join(' · ') || 'nothing'}`,
  );

  const screen: string[] = [];
  if (s.dialogue) {
    const choices = s.dialogue.choices.map((c, i) => `${i + 1}. ${c}`);
    screen.push(`dialogue "${s.dialogue.text.join(' ')}" ${choices.join(' ')}`.trim());
  }
  if (s.window) screen.push(`window "${s.window.text.slice(0, 6).join(' ')}"`);
  lines.push(`SCREEN ${screen.join(' · ') || 'no dialogue, no window'}`);

  const bank = bankNear(world, s);
  lines.push(`NOTES nearest bank: ${bank.name}, ${distance(bank, me)} tiles`);
  const said = [...new Set(s.messages.map((m) => m.text))].slice(-MOST_MESSAGES);
  if (said.length > 0) lines.push(`MESSAGES ${said.join(' | ')}`);

  const others = [me.name, ...s.players.map((p) => p.name)].filter((n) => n.length > 2);
  return others.reduce((text, name) => text.replaceAll(name, 'someone'), lines.join('\n'));
}

const withLevel = (item: string) => {
  const level = findResource(item)?.level ?? 1;
  return level > 1 ? `${item} (only from level ${level})` : item;
};
const placeLines = places.map((p) =>
  [
    `- ${p.name} (${p.x},${p.z})`,
    p.bank ? 'has a bank' : `about ${p.toBank} steps from a bank`,
    p.has.length > 0 ? `has ${p.has.map(withLevel).join(', ')}` : '',
    p.note ?? '',
  ]
    .filter(Boolean)
    .join('; '),
);
const resourceLines = resources.map(
  (r) => `${r.item} (needs level ${r.level} ${r.skill}, gives ${r.xp} xp)`,
);

/** Never changes during play, so that the model server can reuse it (PLAN.md, section 8.3). */
export const SYSTEM_PROMPT = `You play a character in a private, self-hosted fantasy role-playing world in the style of 2004. You choose what the character does next; code carries it out and reports back.

Reply with exactly one tool call. Each call starts a skill that runs by itself until it ends, so prefer long skills with a clear end over many small steps.

How to choose:
- Work towards OBJECTIVE. If it names several things, do them one after another.
- For levels, call gather or fight with until.level set to the level wanted. Leave count and minutes null: many short jobs waste time, and low hitpoints are no reason for one.
- gather walks to a place that has the resource and carries on when the bag is full. Set when_full to "bank": the owner wants everything gathered to be kept. A small last load stays in the bag until the next bank trip, and is put away by code once OBJECTIVE is reached, so do not bank it. Use "stop" if something must be done with the items first, and "drop" only if OBJECTIVE asks for it.
- gather takes its tool out of the bank by itself, and banks everything else but food. So never carry tools for later, and bank with deposit "all" unless the next skill needs something. BANK is what the bank holds. If there is no tool at all, gather says who sells one: whether to buy it, which one, and what to sell if coins are short is your choice.
- The harness only carries out what you decide and tells you the facts. If it says NOT STARTED YET or NOT DONE YET, it tells you something you may not have known: ask for something better, or for the same again if you still want it.
- Sell something only if coins are short for what you want to buy, or if the objective is to get coins. Coins in the bank count too.
- shop sells first and then buys, and takes the items and coins it needs out of the bank by itself. General stores buy anything, for less the more they have of it. lookup says who sells something.
- Bank trips take time, so gather near a bank. area null picks a good place.
- Gather only what is listed after CAN GATHER. Of that, prefer more xp and a short walk.
- gather knows the names under PLACES and RESOURCES. travel also goes to any other town, bank, shop, character or thing in the world by its name, over stairs and by boat, and says what is missing if there is no way. IDs such as l7 are only valid in the newest state.
- lookup answers from the game's own data: where something is, who sells or drops it, what a skill, spell or quest needs. Use it before going somewhere new instead of guessing, with a name of one to three words. One lookup is usually enough: then act on it.
- UNFINISHED is work that was begun and stopped, often by danger. The reason for it still holds: finish it first, by another way or at another place if the same one keeps failing. Never drop it just because something attacked.
- REMEMBER is what was learned earlier, here or days ago. Use remember to save a lesson that will still matter tomorrow, such as a better place or method. Do not save what the state already shows.
- DANGER is who attacks or would. Walking goes round them by itself. Do not go to work next to them.
- Hitpoints come back at about one a minute, just as fast while working. Never wait for that.
- LOST is what lies where the character died. Weigh what it is worth to you against the time left and who killed the character. reclaim goes back for it.
- Putting on better gear, eating, running from danger, closing message boxes and opening doors happen by themselves.
- If something was refused or blocked, read the reason and do something different. Do not repeat it.
- "RUNNING" means the last skill is still going on well and ends by itself. Choose what to do after it, never wait for it.
- Call finish_objective only when all of the objective is done.
- why is for the owner: one short, plain sentence.

PLACES
${placeLines.join('\n')}

RESOURCES
${resourceLines.map((r) => `- ${r}`).join('\n')}`;
