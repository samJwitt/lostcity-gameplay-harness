import { aboveGround, isUnderground } from '@harness/protocol';
import type { Entity, Snapshot, World } from '@harness/protocol';
import { distance, isFood, oreIn, recipes, resources } from '../facts.ts';
import { bagOf, describeMake, together, timesWith, type Holdings } from '../recipes.ts';
import { describeFood } from '../food.ts';
import { INVENTORY_SIZE, isFull } from '../skills/skill.ts';
import { describeThreats, isAttacker, isWeak } from '../threats.ts';
import type { SkillReport } from '../skills/runner.ts';
import { xpForLevel } from '../skills/until.ts';
import { bankNear, placeAt, traveller } from '../whereabouts.ts';
import { safeWork } from '../workplaces.ts';
import { missing, parts, type AmountGoal, type ParsedGoal } from './goal.ts';

const MOST_NPCS = 10;
const MOST_THINGS = 12;
const MOST_OUT_OF_REACH = 4;
const MOST_ITEMS = 6;
const MOST_MESSAGES = 4;
const MOST_WAYS = 4;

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
function toGo(s: Snapshot, skill: string, goal: number, bank: Holdings | null): string {
  const stat = s.stats[skill];
  const left = xpForLevel(goal) - (stat?.xp ?? 0);
  if (!stat || stat.level >= goal || left <= 0) return '';
  const possible = (r: { skill: string | null; level: number; xp: number }) =>
    r.skill === skill && r.level <= stat.level && r.xp > 0;
  const has = together(bagOf(s), bank);
  // What there is something for comes first.
  const made = recipes
    .filter(possible)
    .map((r) => ({ item: r.product, xp: r.xp / r.makes, ready: timesWith(r, has) > 0 }))
    .sort((a, b) => Number(b.ready) - Number(a.ready));
  const gathered = resources.filter(possible).sort((a, b) => b.xp - a.xp);
  const ways = [...new Map([...gathered, ...made].map((r) => [r.item, r.xp]))]
    .slice(0, MOST_WAYS)
    .map(([item, xp]) => `${Math.ceil(left / xp)} ${item}`);
  return `: ${left} xp to go${ways.length > 0 ? `, that is ${ways.join(' or ')}` : ''}`;
}

export const fighting = new Set(['attack', 'strength', 'defence', 'ranged', 'magic', 'hitpoints']);

/** What else the goal asks for that can go on while the character is too weak to fight. */
function whileHealing(s: Snapshot, goal: ParsedGoal, world: World | null): string | null {
  const hp = s.stats['hitpoints'];
  if (!world || !hp || !isWeak(s) || s.inventory.some(isFood)) return null;
  const left = missing(s, goal).map((l) => l.skill);
  if (!left.some((skill) => fighting.has(skill))) return null;
  const work = safeWork(world, s, left);
  const rest = `WHILE HEALING hitpoints are full again in about ${hp.level - hp.now} minutes, also while working.`;
  return work ? `${rest} OBJECTIVE also asks for this, which needs no fight: ${work}` : rest;
}

/** The state as compact text (PLAN.md, section 8.5). No player names. */
export function describe(
  s: Snapshot,
  goal: {
    text: string;
    parsed: ParsedGoal;
    amounts?: (AmountGoal & { now: number })[];
  } | null,
  memory: string[] = [],
  world: World | null = null,
  bank: Holdings | null = null,
): string {
  const lines: string[] = [];
  const { me } = s;
  if (goal) {
    const levels = parts(s, goal.parsed).map(
      (p) => `${p.label} ${p.now}/${p.goal}${toGo(s, p.label, p.goal, bank)}`,
    );
    const amounts = (goal.amounts ?? []).map((a) => {
      const left = a.count - a.now;
      return `${a.now}/${a.count} ${a.item} ${a.made ? 'made' : 'gathered'} since it was given${left > 0 ? `: ${left} to go` : ''}`;
    });
    const all = [...levels, ...amounts];
    lines.push(`OBJECTIVE ${goal.text}${all.length > 0 ? ` (now ${all.join('; ')})` : ''}`);
  }
  lines.push(...memory);
  const meanwhile = goal && whileHealing(s, goal.parsed, world);
  if (meanwhile) lines.push(meanwhile);
  const place = placeAt(world, me);
  const under = isUnderground(me) ? 'underground, ' : '';
  const tiles = place ? distance(place, aboveGround(me)) : 0;
  const near = place
    ? tiles <= 15
      ? ` ${under}at ${place.name}`
      : ` ${under}${tiles} tiles from ${place.name}`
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
  const { started = [], done = [] } = s.quests ?? {};
  if (started.length + done.length > 0) {
    const begun = started.length > 0 ? `begun ${started.join(', ')}; ` : '';
    lines.push(`QUESTS ${begun}${done.length} done`);
  }
  const possible = resources.filter((r) => (s.stats[r.skill]?.level ?? 1) >= r.level);
  lines.push(`CAN GATHER ${possible.map((r) => r.item).join(', ')}`);

  const fights = goal && missing(s, goal.parsed).some((l) => fighting.has(l.skill));
  if (world && (fights || isWeak(s))) lines.push(describeFood(world, s, bank));
  const makes = world && describeMake(world, s, bank);
  if (makes) lines.push(makes);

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

  const nearest = bankNear(world, s);
  // From a cave, only the way out says how far it is.
  const wayOut = isUnderground(me) !== isUnderground(nearest);
  const steps = wayOut ? world?.route(me, nearest, traveller(s))?.steps.length : undefined;
  const far = !wayOut
    ? `, ${distance(nearest, me)} tiles`
    : steps === undefined
      ? ''
      : `, ${steps} steps from here`;
  lines.push(`NOTES nearest bank: ${nearest.name}${far}`);
  const said = [...new Set(s.messages.map((m) => m.text))].slice(-MOST_MESSAGES);
  if (said.length > 0) lines.push(`MESSAGES ${said.join(' | ')}`);

  const others = [me.name, ...s.players.map((p) => p.name)].filter((n) => n.length > 2);
  return others.reduce((text, name) => text.replaceAll(name, 'someone'), lines.join('\n'));
}

/** Never changes during play, so that the model server can reuse it (PLAN.md, section 8.3). */
/**
 * The last line before every answer. Said this late, it is what keeps the model from waiting for
 * a running job, or from going to the bank or looking things up first when nothing needs it.
 */
export const closing = (isAhead: boolean) =>
  (isAhead
    ? 'NOW choose the job that comes after the running one, to get on with OBJECTIVE. It starts by itself when that ends, so do not wait.'
    : 'NOW choose what gets on with OBJECTIVE.') +
  ' gather, make, fight and shop walk there, bank and fetch tools and materials by themselves, so nothing has to come before them.';

export const SYSTEM_PROMPT = `You play a character in a private, self-hosted fantasy role-playing world in the style of 2004. You choose what the character does next; code carries it out and reports back.

Reply with exactly one tool call. Each call starts a skill that runs by itself until it ends, so prefer long skills with a clear end over many small steps.

How to choose:
- Work towards OBJECTIVE. If it names several things, the order is your choice unless it gives one, and you may go back and forth between levels where one helps the others. If one has to wait, as fighting does with few hitpoints, do another part of OBJECTIVE meanwhile, not something else, then go back to it.
- For levels, call gather or fight with until.level, or make with level. Set it to the level wanted, or to a lower one if something else is worth training in between. Leave count and minutes null: many short jobs waste time, and low hitpoints are no reason for one. Set minutes only for work that fills the time until an earlier part of OBJECTIVE can go on.
- For an amount, set until.count, or amount for make, to how many are to go, not to a part of it.
- gather walks to a place that has the resource and carries on when the bag is full. Set when_full to "bank": the owner wants everything gathered to be kept. A small last load stays in the bag until the next bank trip, and is put away by code once OBJECTIVE is reached, so do not bank it. Use "stop" if something must be done with the items first, and "drop" only if OBJECTIVE asks for it.
- gather takes its tool out of the bank by itself, and banks everything else but food. So never carry tools for later, and bank with deposit "all" unless the next skill needs something. BANK is what the bank holds. If there is no tool at all, gather says who sells one: whether to buy it, which one, and what to sell if coins are short is your choice.
- The harness only carries out what you decide and tells you the facts. If it says NOT STARTED YET, it tells you something you may not have known: ask for something better, or for the same again if you still want it.
- Sell something only if coins are short for what you want to buy, or if the objective is to get coins. Coins in the bank count too.
- shop sells first and then buys, and takes the items and coins it needs out of the bank by itself. General stores buy anything, for less the more they have of it. lookup says who sells something.
- make turns materials into something: it cooks, smelts, smiths, crafts, fletches, mixes potions, makes runes and lights fires. It fetches the materials and tools from the bank and finds the range, furnace or anvil by itself, so do not travel or bank for it. CAN MAKE lists what there is material for right now. Food heals: with raw fish or meat in the bank and few hitpoints or fights ahead, cooking it is a way to get food.
- For how something is made and what it takes, use lookup with its name.
- fight walks to the creature, eats when hurt and picks things up. One fight trains only the skill in style, and hitpoints. Attack makes blows land more often, strength makes them harder, and defence makes the character get hit less often. So attack and strength make all later kills faster, whatever is trained then. FIGHT lists whom to train on: more hitpoints are more xp, and harder hits need more food. With food set, it gets that food out of the bank before and again when it is eaten up, and goes back. FOOD says what there is. Food that heals 3 is enough against those who hit up to 1 or 2, and against those hardly any is needed. If there is little, cook or gather some, or fight something that hardly hurts. Buying food costs a lot and is seldom needed.
- WORK lists what the character can gather and the best places for it, from the game's own map. Choose among them by xp, the way to the bank, how many there are and who attacks there. For area give the numbers of a place, or the name of any place. area null takes the first place of the list.
- Gather only what is listed after CAN GATHER. If that has something which is not in WORK, lookup says where it is.
- WORK says all that is needed for a kind of fish. Call gather before buying anything: it takes what it needs out of the bank, or says what is missing and who sells it.
- travel goes to any town, bank, shop, character or thing in the world by its name, over stairs and by boat, and says what is missing if there is no way. IDs such as l7 are only valid in the newest state.
- lookup answers from the game's own data: where something is, who sells or drops it, what a skill, spell or quest needs. Use it before going somewhere new instead of guessing, with a name of one to three words. One lookup is usually enough: then act on it.
- UNFINISHED is work that was begun and stopped, often by danger. The reason for it still holds: finish it first, by another way or at another place if the same one keeps failing. If danger drove the character away, the same skill at a safer place near a bank is usually the shortest way to go on. Never drop it just because something attacked.
- REMEMBER is what was learned earlier, here or days ago. Use remember to save a lesson that will still matter tomorrow, such as a better place or method. Do not save what the state already shows.
- DANGER is who attacks or would. Walking goes round them by itself. Do not go to work next to them.
- Hitpoints come back at about one a minute, just as fast while working. Never wait for that.
- LOST is what lies where the character died. Weigh what it is worth to you against the time left and who killed the character. reclaim goes back for it.
- Putting on better gear, eating, running from danger, closing message boxes and opening doors happen by themselves.
- If something was refused or blocked, read the reason and do something different. Do not repeat it.
- "RUNNING" means the last skill is still going on well and ends by itself. Choose what to do after it, never wait for it. "QUEUED" means your choice is noted: choose what comes after it, or call wait if that depends on how it goes.
- only_if belongs to a job chosen ahead. It is checked when the job's turn comes, and if it is not so, the job is dropped and you choose again. Examples: "Raw lobster >= 10", "bank Coal < 5", "hitpoints >= 20", "cooking >= 40", "free slots >= 5". Use null if the job is right whatever happens before it.
- look answers a question about a picture of the screen. It is slow, so use it only for what the state does not say, such as a window or puzzle that you do not understand. BAG and BANK list all that the character has.
- ask_owner is for what only the owner can know or decide, never for what to do next. The answer may take hours, so go on with something else. Do not ask again what stands under ASKED.
- Call finish_objective only when all of the objective is done, amounts too. Being on the way there is not done.
- why is for the owner: one short, plain sentence.`;
