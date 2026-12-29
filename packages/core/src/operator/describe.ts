import { aboveGround, isUnderground } from '@harness/protocol';
import type { Entity, Snapshot, World } from '@harness/protocol';
import { describeClue } from '../clues.ts';
import { distance, isFood, oreIn, recipes, resources } from '../facts.ts';
import {
  bagOf,
  describeMake,
  questsFirst,
  together,
  timesWith,
  type Holdings,
} from '../recipes.ts';
import { describeFood } from '../food.ts';
import { fighting, methodsFor, OWN_WAYS } from '../methods.ts';
import { describeAltar, isLow } from '../prayers.ts';
import { describeGear } from '../skills/gear.ts';
import { INVENTORY_SIZE, isFull, listChoices } from '../skills/skill.ts';
import { describeThreats, isAttacker, isWeak } from '../threats.ts';
import type { SkillReport } from '../skills/runner.ts';
import { xpForLevel } from '../skills/until.ts';
import { bankNear, placeAt, traveller } from '../whereabouts.ts';
import { safeWork } from '../workplaces.ts';
import { describeQuest, type QuestMemory } from '../quests/guide.ts';
import { missing, openQuests, parts, type AmountGoal, type ParsedGoal } from './goal.ts';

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
function toGo(
  s: Snapshot,
  skill: string,
  goal: number,
  world: World | null,
  bank: Holdings | null,
): string {
  const stat = s.stats[skill];
  const left = xpForLevel(goal) - (stat?.xp ?? 0);
  if (!stat || stat.level >= goal || left <= 0) return '';
  const possible = (r: { skill: string | null; level: number; xp: number }) =>
    r.skill === skill && r.level <= stat.level && r.xp > 0;
  const has = together(bagOf(s), bank);
  // What there is something for comes first.
  const made = recipes
    .filter((r) => possible(r) && !r.how.own)
    .map((r) => ({ item: r.product, xp: r.xp / r.makes, ready: timesWith(r, has) > 0 }))
    .sort((a, b) => Number(b.ready) - Number(a.ready));
  const gathered = resources.filter(possible).sort((a, b) => b.xp - a.xp);
  const own = (world && OWN_WAYS.has(skill) ? methodsFor(world, skill) : [])
    .filter((m) => possible(m) && !m.isWild && !m.needs)
    .map((m) => ({ item: `times ${m.name}`, xp: m.xp }))
    .sort((a, b) => b.xp - a.xp);
  const ways = [...new Map([...gathered, ...made, ...own].map((r) => [r.item, r.xp]))]
    .slice(0, MOST_WAYS)
    .map(([item, xp]) => `${Math.ceil(left / xp)} ${item}`);
  const first = world && questsFirst(world, s, skill);
  return `: ${left} xp to go${first ? `. ${first}` : ''}${ways.length > 0 ? `, that is ${ways.join(' or ')}` : ''}`;
}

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
    /** How the model meant to go about it. */
    steps?: string[];
    /** What is left to do for it, and what that takes. */
    account?: string[];
  } | null,
  memory: string[] = [],
  world: World | null = null,
  bank: Holdings | null = null,
  quests: ReadonlyMap<string, QuestMemory> = new Map(),
  /** Messages up to this one belong to an earlier objective, and would be taken for news. */
  heard = 0,
): string {
  const lines: string[] = [];
  const { me } = s;
  if (goal) {
    const levels = parts(s, goal.parsed).map(
      (p) => `${p.label} ${p.now}/${p.goal}${toGo(s, p.label, p.goal, world, bank)}`,
    );
    const amounts = (goal.amounts ?? []).map((a) => {
      const left = a.count - a.now;
      const how = a.held ? 'there' : `${a.made ? 'made' : 'gathered'} since it was given`;
      return `${a.now}/${a.count} ${a.item} ${how}${left > 0 ? `: ${left} to go` : ''}`;
    });
    const all = [...levels, ...amounts];
    lines.push(
      `OBJECTIVE ${goal.text}${all.length > 0 ? ` (now ${all.join(goal.parsed.either ? ', OR ' : '; ')})` : ''}`,
    );
  }
  lines.push(...(goal?.account ?? []));
  if (goal?.steps?.length) {
    lines.push(`PLAN ${goal.steps.map((step, i) => `${i + 1}. ${step}`).join(' ')}`);
  }
  if (goal && world) {
    const open = openQuests(s, goal.parsed);
    lines.push(...open.map((name) => describeQuest(world, name, s, bank, quests)));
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
  const { now: points = 1, level: full = 1 } = s.stats['prayer'] ?? {};
  const prayer = points < full ? ` · prayer points ${points}/${full}` : '';
  lines.push(
    `YOU (${me.x},${me.z},${me.level})${near} · HP ${hp?.now}/${hp?.level}${prayer} · run ${me.energy}% · combat level ${me.combatLevel}${attackers.length > 0 ? ` · attacked by ${attackers.join(', ')}` : ''}`,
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
    `BAG ${s.inventory.length}/${INVENTORY_SIZE}: ${items.join(', ') || 'empty'}${isFull(s) ? '. FULL' : ''}`,
  );
  if (s.worn.length > 0) lines.push(`WORN ${s.worn.map((i) => i.name).join(', ')}`);
  const better = world && describeGear(world, s, bank);
  if (better) lines.push(better);
  const clue = world && describeClue(world, s, bank);
  if (clue) lines.push(clue);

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
  if (s.window) {
    screen.push(`window "${s.window.text.slice(0, 6).join(' ')}" ${listChoices(s)}`.trim());
  }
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
  const isPraying = isLow(s) && (fights || (goal && openQuests(s, goal.parsed).length > 0));
  const altar = world && isPraying ? `; ${describeAltar(world, s)}` : '';
  lines.push(`NOTES nearest bank: ${nearest.name}${far}${altar}`);
  const news = s.messages.filter((m) => m.seq > heard);
  const said = [...new Set(news.map((m) => m.text))].slice(-MOST_MESSAGES);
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
  ' gather, make, fight, shop, thieve, agility, pray and cast walk there, bank and fetch tools and materials by themselves, so nothing has to come before them.';

/** The last line if the running job is thought over. */
export const RETHINK =
  'NOW call wait to let the running job go on, or call the job to do now: the running one is stopped for it at once.';

export const SYSTEM_PROMPT = `You play a character in a private, self-hosted fantasy role-playing world in the style of 2004. You choose what the character does next; code carries it out and reports back.

Reply with exactly one tool call. Each call starts a skill that runs by itself until it ends. How to reach OBJECTIVE, in what order and by which method, is your choice. If it asks for several levels, you may train one part of the way, change to another and come back.

What the owner wants:
- Do what helps to reach OBJECTIVE. Training that it does not ask for is only of use if it helps with that.
- Coins are earned by work that pays, such as EARN lists. Things out of the bank are sold only if coins are short for what OBJECTIVE takes, or if OBJECTIVE is to get coins, and then what is SPARE. All skills are to reach 99 in the end, so what one of them trains on is stock for it and not for sale, even if OBJECTIVE does not ask for that skill.
- The character fights in good weapons and armour, a full set of it, and in better ones as soon as its levels and coins allow that. GEAR says which these are.
- What a creature leaves that is of use or worth coins is picked up along the way. Against those that hit little, a few meals are enough, so that there is room for it.
- What the owner says gets an answer with tell_owner before anything else, every time, and is then acted on.

How the tools work:
- until.level, or level, ends a job at that level. until.count, or amount, is how many more from now on. until.minutes is a time. With all of them null, a job goes on for as long as it can.
- gather walks to a place that has the resource. when_full says what happens each time the bag is full: "bank" takes it to the bank and comes back, "drop" throws it away, "stop" ends the job. A small last load stays in the bag, and is banked by code once OBJECTIVE is reached.
- gather takes its tool and bait out of the bank, and banks everything else but food. If a tool is missing, it says who sells one.
- shop sells first and then buys, and takes the items and coins out of the bank. Coins in the bank count too. General stores buy anything, for less the more they have of it.
- make cooks, smelts, smiths, crafts, fletches, mixes potions, makes runes and lights fires. It fetches the materials and tools from the bank and finds the range, furnace or anvil. What the materials themselves are made of will do as well: from clay and a bucket it makes pots, over water and soft clay.
- fight walks to the creature, eats when hurt and picks up what loot names. With food set, it takes that food out of the bank before, and again when it is eaten up, and goes back. meals is how many of it: all other slots of the bag are room for loot, and once they are full, it goes to the bank and comes back. At its end it says how many hitpoints the hits took and what was left lying.
- fight with style ranged takes a bow in the hand and arrows, put on with equip before. With style magic it casts the spell that is named, and fetches the runes for it. A staff that gives some of those runes is put in the hand by itself if it is in BAG, or in a bank that is near or visited anyway, and then none of its runes are fetched. With any staff in the hand it has the game cast by itself (autocast), also to hit back.
- fight with flinch true is for whoever hits too hard to stand up to: next to no health or food is lost, even against creatures far stronger, but it is slow. It takes a place where the creature gets stuck, and says so if there is none, and where there is one.
- fight with prayers has these on while it fights. Points go down all the while, the faster the more there are on and the stronger they are, and do not come back by themselves. An altar gives all of them back for nothing, and fight goes there by itself if one is near enough. Without points it fights on without prayers. What raises strength or attack only helps blows, not arrows or spells. quest_step has the prayers of its guide on without being told, and those that you name beside them.
- fight with prayer_doses may drink so many doses of Prayer potion, but only when the points run out in the middle of it. These potions are hard to come by, so they are for fights that are dangerous without a prayer, and not for training or for loot. quest_step takes what its guide lists.
- thieve picks pockets or steals from stalls and chests. Being caught hurts and stuns, so it eats what food names. agility runs laps of a course. pray buries bones. cast casts one spell over and over, such as alchemy on an item in the bank, superheating by the name of the bar, or a teleport. It walks to a creature to cast a curse on it.
- train does the same as these by the name that METHODS gives, up to a level.
- quest_step goes on with a quest by a guide, over all steps that it can: it talks, walks, fetches from the bank, uses and fights. It comes back when something is missing, a step fails or the quest is done, so ask for it again after that. Get what QUEST says is still to bring before, if it is not in the bank.
- travel goes to any town, bank, shop, character or thing in the world by its name, over stairs and by boat, and says what is missing if there is no way.
- lookup answers from the game's own data: where something is, who sells or drops it, how it is made, what a skill, spell or quest needs. It takes a name of one to three words.
- ways traces back from a goal to every way that leads to it, with what each takes first, how long it takes and what it costs: for an item, such as "Bread" or "50 Law rune", for a level, such as "magic 60", for coins, such as "20000 Coins", or for a quest. What it names can be called as it stands.
- look answers a question about a picture of the screen, such as a window or puzzle that the state does not explain. It is slow, and sees nothing of hitpoints, items or places that the state does not say already.
- remember saves something for later days.
- request_replan has the plan thought over if OBJECTIVE cannot be reached now, whatever you do.
- tell_owner answers what the owner has said. Owners also read why.
- ask_owner is for what only the owner can know. The owner may take hours to answer, and leaves what to do next to you.
- finish_objective is accepted only when all of OBJECTIVE is done, amounts too.
- only_if belongs to a job chosen ahead. It is checked when the job's turn comes, and if it is not so, the job is dropped and you choose again. Examples: "Raw lobster >= 10", "bank Coal < 5", "hitpoints >= 20", "cooking >= 40", "free slots >= 5". null = do it whatever happens before.
- why is for the owner: one short, plain sentence.

What the state says:
- STILL TO GO is what is left of OBJECTIVE at the pace of the last jobs for it, and what that takes of what there is. It is reckoned from what those jobs have really used up. What is ENOUGH there needs no buying, and what OBJECTIVE still takes is not for sale.
- PLAN is how you meant to go about OBJECTIVE when you had time to think. Keep to it, unless the state shows a better way.
- QUEST says what is known of a quest that OBJECTIVE asks for.
- BAG and BANK list all that the character has.
- WORK lists what can be gathered and where, FIGHT whom to train on and where. For area give the numbers of a place, or the name of any place. area null takes the first place of the list.
- PRAYERS lists those that the level allows. It is your choice which are worth their points in a fight: what protects from the way in which a creature hits stops its damage, what raises defence saves food, and what raises strength or attack makes kills faster.
- METHODS are the ways to train a skill that OBJECTIVE asks for: those possible now, those that come LATER, and fights. Experience for each hour is a guess, unless it was measured here. NOT THERE YET is what neither the bag nor the bank has.
- EARN lists the ways to get coins: alchemy, things to make or gather for a shop, thieving, fights and quests, by what each brings in an hour, and under NOT YET what would open a better one. SPARE is what nothing has a use for any more, NOT SPARE what a skill trains on.
- CAN GATHER is all that the levels allow. CAN MAKE is what there is material for right now, up to eight things. FOOD is what there is to eat.
- NEAR lists what is in view. IDs such as l7 are only valid in the newest state.
- GEAR is what to wear in place of what is worn, or where nothing is: from the bank, or from a shop at that price. It is put on by itself once it is in BAG. It goes by blows and arrows, which metal keeps off best. Metal does nothing against spells, which dragonhide keeps off best, and FIGHT and lookup tell who casts them. fight says what is better against such a one, puts that on by itself from BAG, and the rest goes on again after it.
- UNFINISHED is work that was begun and stopped, and why it stopped. Whether to go on with it is your choice.
- REMEMBER is what was noted earlier, here or days ago. It may be out of date.
- DANGER is who attacks or would. Walking goes round them by itself.
- CLUE is the clue scroll that the character has, and what it asks. Its trail has up to 4 clues if easy, 5 if medium, 6 if hard, and ends with a reward, from a few coins to something rare. Whether and when to follow it is your choice.
- LOST is what lies where the character died, until it is gone. reclaim goes back for it.
- "RUNNING" is the job that is still going on. It ends by itself. When you are asked to THINK IT OVER, you can stop it for something better. "QUEUED" means that your choice is noted. Choose what comes after it, or call wait if that depends on how it goes.
- NOT STARTED YET tells you something that you may not have known. Ask for something else, or for the same again if you still want it.

Facts about the game:
- One fight trains only the skill in style, and hitpoints. Attack makes blows land more often, strength makes them harder, and defence makes the character get hit less often.
- Weapons stab, slash or crush, and enemies are guarded differently against each, and against arrows and spells. FIGHT and lookup tell what somebody is weakest to, and lookup what a weapon can do. The best one for most fights is held by itself; equip puts on another for somebody it suits better, and that one stays. The button for the way of fighting is chosen by itself, for the skill in style.
- A staff of an element, such as Staff of air, Air battlestaff or Mystic air staff, stands for all runes of that element while it is held, as WORN says, and none are used up or need to be brought. In BAG or BANK it gives nothing. That goes for every spell, teleports and alchemy too. Staves also make spells hit more often, and metal armour makes them miss. A spell that misses uses up its runes and still gives some experience.
- Banks give notes for items. "Coal (noted)×200" in BAG takes one slot, however many there are. Notes can be carried anywhere, sold and dropped, but not used, eaten or worn. A bank that they are deposited in turns them back into the item.
- Eating heals. Hitpoints also come back at about one a minute, just as fast while working.
- Putting on better gear from BAG, using a lamp from a genie (no bank takes it), eating, running from danger, closing message boxes and opening doors happen by themselves.`;
