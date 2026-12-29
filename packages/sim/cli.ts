/**
 * Play the simulated game from the command line. It never connects to a game server.
 *
 *   pnpm sim journeys [count]        random journeys between named places
 *   pnpm sim travel <from> <to>      one journey, by names or x,z,level
 *   pnpm sim events [name...]        every random event, or these, at work and on the way
 *   pnpm sim soak [hours]            days of unattended play, with all that goes wrong
 *   pnpm sim quests [key...]         every quest guide, or these, with all items at hand.
 *                                    With --broken, each is broken off a dozen times. With
 *                                    --hand, all fights are by hand and without prayers. With
 *                                    --combat <level>, that is tried in place of the guide's. With
 *                                    --die <step>, the character dies as that step begins.
 *                                    With --without <item>, that is not in the bank. With
 *                                    --armed <step>, it puts its weapon and armour on as that step
 *                                    begins, as a model may do where guards look out for that.
 *                                    With --part 2/4, only the second quarter of them.
 *   pnpm sim clues [name...]         every clue of the treasure trails, or these, by the names of
 *                                    the scripts or the numbers of their scrolls: from the scroll
 *                                    in the bag until it is solved, with what it takes in the
 *                                    bank. Of the one that nobody can do, it has to say so. Even
 *                                    seeds are for somebody with
 *                                    all quests, odd ones for somebody with none but where the way
 *                                    asks for one. With the seeds 1, 4, 7 and so on, nobody has the
 *                                    instruments for coordinates yet. With --tier easy, only those. With --part 1/5,
 *                                    only the first fifth of them. With --trail, ten whole trails,
 *                                    each up to the reward.
 *   pnpm sim train [skill...]        five levels in every skill, or these, by the training
 *                                    methods. With --part 2/4, only the second quarter of them.
 *   pnpm sim pace [product...]       makes some of everything, or of these, and measures how long the
 *                                    character stands about between one and the next
 *   pnpm sim play [goal]             the real model plays towards a goal, or by its own plans
 *                                    With --tell '0.5:Text', the owner says that after half an
 *                                    hour. With --mishaps, random events happen.
 *   pnpm sim decide [text]           the real model answers recorded situations, one by one
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  closing,
  describeStep,
  findMethod,
  guessFor,
  learnHits,
  learnHunters,
  learnRecipes,
  learnResources,
  needsOfClue,
  offered,
  Operator,
  Player,
  runSkill,
  Store,
  SYSTEM_PROMPT,
} from '@harness/core';
import {
  Atlas,
  buildKnowledge,
  contentUrl,
  fetchContent,
  filesIn,
  readGuides,
  type Files,
} from '@harness/knowledge';
import { modelFromEnv, type ModelProvider } from '@harness/model';
import { askEach, summarise, type Decision } from '@harness/model/bench';
import { operatorToolSchemas } from '@harness/protocol';
import type { Clue, ClueTier, FoundPlace, Guide, Spot, Traveller } from '@harness/protocol';
import pins from '../../game-version.json' with { type: 'json' };
import {
  combatLevel,
  Game,
  Land,
  mishaps,
  soak,
  STARTER,
  STRETCH_START,
  stretches,
  type GameOptions,
  type Mishap,
} from './src/index.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    /** A folder with the pinned Content repository. Otherwise it is fetched once. */
    content: { type: 'string' },
    coins: { type: 'string', default: '200' },
    /** Nothing attacks. */
    safe: { type: 'boolean', default: false },
    /** Random events. */
    mishaps: { type: 'boolean', default: false },
    /** Run it again with the same number to get the same doors and luck. */
    seed: { type: 'string', default: String(Date.now() % 100_000) },
    times: { type: 'string', default: '5' },
    /** The longest that it may take. */
    seconds: { type: 'string', default: '55' },
    'xp-rate': { type: 'string', default: '10' },
    /** Levels to begin with, for trying one thing: attack:40,herblore:3 */
    levels: { type: 'string', default: '' },
    /** The hour of the first day at which a soak begins. */
    from: { type: 'string', default: '0' },
    /** A soak without any goal. */
    idle: { type: 'boolean', default: false },
    /** Print every decision of a soak. */
    broken: { type: 'boolean', default: false },
    part: { type: 'string', default: '1/1' },
    tier: { type: 'string' },
    trail: { type: 'boolean', default: false },
    die: { type: 'string' },
    armed: { type: 'string' },
    hand: { type: 'boolean', default: false },
    combat: { type: 'string' },
    without: { type: 'string', multiple: true, default: [] },
    tell: { type: 'string', multiple: true, default: [] },
    story: { type: 'boolean', default: false },
    /** Print every action. */
    trace: { type: 'boolean', default: false },
  },
});
const [command, ...args] = positionals;
const end = Date.now() + Number(values.seconds) * 1000;
const LUMBRIDGE: Spot = { x: 3222, z: 3218, level: 0 };
const coins = Number(values.coins);
const who: Traveller = { combat: 3, levels: {}, items: { Coins: coins } };

const { files, folder } = await content();
const guides = readGuides(path.join(import.meta.dirname, '../../guides'));
const atlas = new Atlas(knowledge(files, folder), guides);
learnHunters(atlas.hunters);
learnHits(atlas.hits);
learnResources(atlas.resources);
learnRecipes(atlas.recipes);
const land = new Land(files);

/** Mulberry32: the same numbers again for the same seed. */
function numbers(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function content(): Promise<{ files: Files; folder: string }> {
  if (values.content) return { files: filesIn(values.content), folder: values.content };
  const commit = pins.sources['LostCityRS/Content'];
  const folder = path.join(import.meta.dirname, '../../cache', `content-${commit}`);
  const complete = path.join(folder, 'complete');
  if (!statSync(complete, { throwIfNoEntry: false })) {
    console.log('Getting the game content from GitHub. This happens once.');
    for (const [name, data] of await fetchContent(contentUrl(commit))) {
      const to = path.resolve(folder, name);
      if (!to.startsWith(folder + path.sep)) throw new Error(`Strange file name: ${name}`);
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, data);
    }
    writeFileSync(complete, '');
  }
  return { files: filesIn(folder), folder };
}

/** Build the knowledge pack, unless there is one that is newer than its code. */
function knowledge(files: Files, folder: string): string {
  const cache = path.join(import.meta.dirname, '../../cache');
  mkdirSync(cache, { recursive: true });
  const file = path.join(cache, `${path.basename(folder)}.sqlite`);
  const code = path.join(import.meta.dirname, '../knowledge/src');
  const changed = Math.max(...readdirSync(code).map((f) => statSync(path.join(code, f)).mtimeMs));
  if ((statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) < changed) {
    // Several may start at the same time, and none may read what another has only half built.
    const own = `${file}.${process.pid}`;
    rmSync(own, { force: true });
    buildKnowledge(files, own, 'simulation');
    renameSync(own, file);
  }
  return file;
}

const place = (text: string): FoundPlace => {
  const [x, z, level = 0] = text.split(',').map(Number);
  const found = x && z ? { name: text, x, z, level } : atlas.find(text, LUMBRIDGE, who);
  if (!found) throw new Error(`Unknown place "${text}".`);
  return found;
};

function open(options: GameOptions, signal = new AbortController().signal) {
  const game = new Game(land, { danger: !values.safe, mishaps: values.mishaps, coins, ...options });
  if (values.trace) {
    const act = game.act.bind(game);
    game.act = async (action) => {
      const result = await act(action);
      const { x, z, level } = game.me;
      const eats = game.bag.filter((b) => land.foods[b.name]).length;
      const at = `${x},${z},${level}`;
      console.log(
        game.tick,
        at,
        `hp ${game.hp}, ${eats} meals`,
        JSON.stringify(action),
        JSON.stringify(result),
      );
      return result;
    };
  }
  return { game, player: new Player(game, signal, undefined, () => atlas) };
}

async function journey(from: Spot, to: FoundPlace, seed: number): Promise<boolean> {
  const { player } = open({ start: from, random: numbers(seed) });
  const goal = `${to.x},${to.z},${to.level}`;
  const { status, reason } = await runSkill(player, 'travel', { place: goal });
  if (status !== 'done') {
    const start = `${from.x},${from.z},${from.level}`;
    console.log(`${start} to ${to.name} ${goal}, seed ${seed}: ${status}. ${reason}`);
  }
  return status === 'done';
}

async function journeys(count: number, seed: number): Promise<void> {
  const random = numbers(seed);
  const all = atlas
    .places()
    .filter((p) => !p.outside && atlas.route(LUMBRIDGE, p, who) && atlas.route(p, LUMBRIDGE, who));
  const pick = () => all[Math.floor(random() * all.length)]!;
  let [done, arrived] = [0, 0];
  while (done < count && Date.now() < end) {
    const [from, to] = [pick(), pick()];
    if ((atlas.route(from, to, who)?.steps.length ?? 0) < 20) continue;
    // Some places are next to where one can stand.
    const start = atlas.route(LUMBRIDGE, from, who)!.steps.at(-1) ?? from;
    if (await journey({ x: start.x, z: start.z, level: start.level }, to, seed + done)) arrived++;
    done++;
  }
  console.log(
    `${arrived} of ${done} journeys arrived, between ${all.length} places, seed ${seed}.`,
  );
}

const jobs = [
  { resource: 'copper_ore', area: 'Varrock east mine', at: { x: 3285, z: 3362, level: 0 } },
  { resource: 'logs', area: 'Lumbridge', at: { x: 3233, z: 3221, level: 0 } },
  // Not at Draynor, where dark wizards would kill the character without any random event.
  { resource: 'raw_shrimps', area: '2836,3431', at: { x: 2837, z: 3432, level: 0 } },
];

/** Let each random event happen during a job, and see whether the job goes on after it. */
async function events(names: string[], seed: number): Promise<void> {
  let bad = 0;
  for (const mishap of mishaps.filter((m) => names.length === 0 || names.includes(m))) {
    const report: Record<string, number> = {};
    const troubles: string[] = [];
    for (const [i, job] of jobs.entries()) {
      const { game, player } = open({
        ...{ start: job.at, items: STARTER, random: numbers(seed + i), mishaps: false },
      });
      const step = game.step.bind(game);
      game.step = () => {
        step();
        if (game.tick >= 40 && !game.events.came[mishap]) game.befall(mishap);
      };
      const until = { count: 12, level: null, minutes: null };
      const args = { resource: job.resource, area: job.area, when_full: 'drop', until };
      const { status, reason } = await runSkill(player, 'gather', args);
      for (const [what, counts] of Object.entries(game.events)) {
        report[what] = (report[what] ?? 0) + (counts[mishap as Mishap] ?? 0);
      }
      if (game.deaths > 0) report['deaths'] = (report['deaths'] ?? 0) + game.deaths;
      if (status !== 'done') troubles.push(`${job.resource}: ${status}. ${reason}`);
    }
    if (troubles.length > 0 || report['harmed'] || !report['came']) bad++;
    console.log(`${mishap.padEnd(14)} ${JSON.stringify(report)} ${troubles.join(' ')}`);
  }
  console.log(bad === 0 ? 'All random events are dealt with.' : `${bad} random events did harm.`);
  process.exitCode = bad === 0 ? 0 : 1;
}

/** How often a guide may stop for something that can be mended by asking again. */
const GOES = 6;
/** The answers that a guide leaves to the model are no failed goes, but they come to an end too. */
const MOST_ANSWERS = 40;
/** With --broken, a guide is broken off so often, each time after so many ticks at most. */
const BREAKS = 12;
const LONGEST_GO = 250;
/** Nobody new to the game walks past dark wizards unharmed, and that is not what is tested. */
const FIT = 25;
/** Enough for the longest of them. */
const FOOD = 100;

/** What a friend goes on doing in the game after a step for the owner, by quest and step. */
const FRIENDS: Record<string, (game: Game) => void> = {
  // Looks into the cupboard of Grip, who comes to see to it.
  'hero friend': (game) => {
    if (game.tick % 40 === 0) game.call('Grip', { x: 2777, z: 3198, level: 0 });
  },
};

/** The least of the usual cooked fish that heals so much. */
const mealThatHeals = (least: number): string =>
  ['Trout', 'Salmon', 'Tuna', 'Lobster', 'Swordfish', 'Shark'].find(
    (name) => (land.foods[name] ?? 0) >= least,
  )!;

/** Of several lists of levels, the highest of each skill. */
const highest = (...lists: Record<string, number>[]) => {
  const levels: Record<string, number> = {};
  for (const [skill, level] of lists.flatMap((list) => Object.entries(list))) {
    levels[skill] = Math.max(levels[skill] ?? 1, level);
  }
  return levels;
};

/** The level in all four skills of a fight that makes a combat level, with this one in prayer. */
const skillsFor = (combat: number, prayer = 1): number => {
  for (let level = 1; level < 99; level++) {
    if (combatLevel((skill) => (skill === 'prayer' ? prayer : level)) >= combat) return level;
  }
  return 99;
};

/** So many of each are made, the first of which does not count, because the way there is part of it. */
const SOME = 6;
/** For so many ticks between two clicks nothing may happen. */
const MOST_IDLE = 1.5;

/** Whether anything that is made one after the other is made slower than the game allows. */
async function pace(products: string[], seed: number): Promise<void> {
  const [nth, of] = values.part.split('/').map(Number) as [number, number];
  const names = [...new Set(atlas.recipes.map((r) => r.product))]
    .filter((name) => products.length === 0 || products.includes(name))
    .filter((_, i) => i % of === nth - 1);
  const skills = [...new Set(atlas.recipes.flatMap((r) => r.skill ?? []))];
  const levels = Object.fromEntries(skills.map((skill) => [skill, 99]));
  const slow: string[] = [];
  let [good, unmade] = [0, 0];
  for (const product of names) {
    const r = atlas.recipes.find((q) => q.product === product)!;
    const bank: Record<string, number> = Object.fromEntries(r.tools.map((tool) => [tool, 1]));
    for (const m of r.materials) bank[m.item] = Math.ceil(m.count * SOME * 3) + 1;
    const { game, player } = open({
      ...{ start: { x: 3253, z: 3421, level: 0 }, random: numbers(seed), levels, bank },
      quests: atlas.quests.map((q) => q.name),
    });
    const has = () =>
      game.look().inventory.reduce((n, i) => n + (i.name === product ? i.count : 0), 0);
    const step = game.step.bind(game);
    /** The ticks at which one was made, and how long nothing had happened by then. */
    const made: { tick: number; idle: number }[] = [];
    let [last, idle] = [0, 0];
    game.step = () => {
      const isIdle = game.isIdle;
      step();
      if (isIdle && game.isIdle) idle++;
      const now = has();
      if (now > last) made.push({ tick: game.tick, idle });
      last = now;
    };
    const args = { product, amount: SOME * r.makes, level: null, area: null };
    const { status, reason } = await runSkill(player, 'make', args);
    if (status !== 'done' || made.length < 3) {
      unmade++;
      if (values.story || products.length > 0) console.log(`--  ${product}: ${status}. ${reason}`);
      const { problems, unknown } = game.scripted;
      if (products.length > 0) for (const p of [...problems, ...unknown]) console.log(`     ${p}`);
      continue;
    }
    // Between two of them there may be a trip to the bank, so what is usual counts.
    const usual = (of: 'tick' | 'idle') => {
      const gaps = made.slice(1).map((m, i) => m[of] - made[i]![of]);
      return gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)]!;
    };
    const [each, still] = [usual('tick'), usual('idle')];
    const isSlow = still > MOST_IDLE * Math.max(1, r.how.use.length);
    if (isSlow) slow.push(product);
    else good++;
    if (isSlow || values.story || products.length > 0) {
      console.log(
        `${isSlow ? 'SLOW' : 'ok  '} ${product}: ${each} ticks each, ${still} of them idle`,
      );
    }
  }
  console.log(`${good} are made without a break, ${slow.length} SLOWLY, ${unmade} not measured.`);
  process.exitCode = slow.length === 0 ? 0 : 1;
}

/** Do a quest by its guide, with all that it asks for in the bank. True if it is done. */
async function quest(guide: Guide, seed: number): Promise<boolean> {
  const { skills, advised, food: heals, gear } = guide.requires;
  // From out of reach or with a prayer, where the guide knows such a way, unless told not to.
  const skilled = values.hand ? undefined : guide.requires.skilled;
  const combat = Number(values.combat ?? (skilled ?? guide.requires).combat);
  const food = heals === undefined ? 'Trout' : mealThatHeals(heals);
  /** What it asks for, and what that asks for. */
  const quests = new Set(guide.requires.quests);
  for (const key of quests) {
    for (const more of guides.find((g) => g.id === key)?.requires.quests ?? []) quests.add(more);
  }
  const names = [...quests].map((key) => atlas.quests.find((q) => q.key === key)?.name ?? key);
  // Other quests with guides give the points that it asks for.
  let points = 0;
  for (const { id, name } of guides) {
    if (points >= guide.requires.quest_points || id === guide.id || quests.has(id)) continue;
    points += atlas.quests.find((q) => q.key === id)?.points ?? 0;
    names.push(name);
  }
  const isNeeded = (item: string) => guide.steps.some((s) => s.needs?.[item]);
  const brought = guide.items
    .filter(({ item }) => skilled || isNeeded(item))
    .filter(({ item }) => !values.without.includes(item));
  const others = highest(advised, skilled?.skills ?? {}, skills);
  const trained = skillsFor(combat, others['prayer']);
  const fit = values.combat ? trained : Math.max(FIT, trained);
  const fights = { attack: fit, strength: fit, defence: fit, hitpoints: fit };
  const { game, player } = open({
    ...{ start: LUMBRIDGE, random: numbers(seed), quests: names },
    // Some quests are another one for women.
    isWoman: seed % 2 === 0,
    levels: highest(fights, others),
    bank: { ...Object.fromEntries(brought.map((i) => [i.item, i.count])), [food]: FOOD },
  });
  // Everyone wears something, and some places let nobody in with it. More of it spoils spells.
  const kinds = ['longsword', 'platebody'];
  if (gear) kinds.push('platelegs', 'full helm', 'kiteshield');
  const arms = kinds.map((kind) => `${gear ?? 'Iron'} ${kind}`);
  game.worn.push(...arms);
  let end: Awaited<ReturnType<typeof runSkill>> | null = null;
  const random = numbers(seed + 1);
  const breaks = values.broken ? BREAKS : 0;
  const deadly = guide.steps.find((s) => s.id === values.die);
  if (values.die && !deadly) throw new Error(`${guide.name} has no step "${values.die}".`);
  let isDoomed = false;
  const watched = guide.steps.find((s) => s.id === values.armed);
  if (values.armed && !watched) throw new Error(`${guide.name} has no step "${values.armed}".`);
  /** Whether the character is about to put its weapon and armour on, or has done so. */
  let arming = 'not yet' as 'not yet' | 'now' | 'done';
  let friend: ((game: Game) => void) | undefined;
  let answers = 0;
  /** What had to be fetched a second time. */
  let again = '';
  const goes = () => breaks + GOES + Math.min(answers, MOST_ANSWERS);
  for (let i = 0; i < goes() && !game.scripted.quests.done.includes(guide.name); i++) {
    const until = i < breaks ? game.tick + 10 + random() * LONGEST_GO : Infinity;
    end = await runSkill(
      player,
      'quest_step',
      { quest: guide.name, food },
      {
        interrupt: () => {
          friend?.(game);
          return isDoomed || arming === 'now' || game.tick > until
            ? 'Something else came up.'
            : null;
        },
        progress: (_, doing) => {
          if (values.trace) console.log(`-- ${doing}`);
          const isNow = deadly && doing === `${guide.name}: ${describeStep(deadly)}`;
          if (isNow && game.deaths === 0) isDoomed = true;
          const isWatched = watched && doing === `${guide.name}: ${describeStep(watched)}`;
          if (isWatched && arming === 'not yet') arming = 'now';
        },
      },
    );
    if (values.story) console.log(`${end.status}: ${end.reason}`);
    if (isDoomed) {
      isDoomed = false;
      game.die(0);
      // What the guide asks for, food and arms are bought once more, and coins for the way. What
      // the game gives only once is gone.
      for (const { item, count } of brought) if (!guide.once[item]) game.bank.set(item, count);
      const own = guide.items.find(({ item }) => item === 'Coins')?.count ?? 0;
      game.bank.set('Coins', own + coins);
      game.bank.set(food, FOOD);
      game.worn.push(...arms);
      // The harness did not see that, so it has to look again.
      player.bank = null;
    }
    if (arming === 'now') {
      arming = 'done';
      for (const name of arms) game.give(name);
      await player.next();
      const worn = await runSkill(player, 'equip', { items: arms });
      if (values.story) console.log(`equip: ${worn.reason}`);
    }
    if (arming === 'done' && /so drop what is not needed/.test(end.reason)) {
      for (const target of arms) await runSkill(player, 'interact', { target, option: 'Drop' });
    }
    // What a break used up for nothing is gone in the real game too. The model hears what is missing,
    // and gets it once more.
    const [, missing] = end.reason.split('Still missing, and not in the bank: ');
    const lost = brought.filter((i) => values.broken && missing?.includes(`${i.item} (`));
    if (lost.length > 0 && !again) {
      again = lost.map((i) => i.item).join(', ');
      for (const { item, count } of lost) game.bank.set(item, count);
      player.bank = null;
    }
    // The model gives the answers that the guide leaves to it.
    const theirs = guide.steps.find((s) => s.id === end!.step)?.do.flatMap((d) => d.decide ?? []);
    const choices = player.now!.dialogue?.choices ?? [];
    const answer = 1 + Math.floor(random() * choices.length);
    if (theirs?.includes(choices[answer - 1]!)) {
      answers++;
      await player.do({ do: 'choose', option: answer });
    }
    // The owner does their part, and hands back with what it brings.
    const own = end.waits && guide.steps.find((s) => s.id === end!.step);
    if (own) friend = FRIENDS[`${guide.id} ${own.id}`];
    for (const [item, n] of Object.entries((own && own.done?.has) || {})) game.give(item, n);
  }
  const isDone = game.scripted.quests.done.includes(guide.name);
  const { problems, unknown } = game.scripted;
  console.log(
    `${isDone ? 'ok  ' : 'BAD '} ${guide.name}: ${Math.round((game.tick * 0.6) / 60)} min, ${game.deaths} deaths. ${again && `${again} fetched again. `}${isDone ? '' : `${end?.status}: ${end?.reason}`}`,
  );
  if (values.story || !isDone) {
    for (const p of problems) console.log(`     script ${p}`);
    if (unknown.size > 0) console.log(`     commands taken for nothing: ${[...unknown].join(' ')}`);
    const hurt = Object.entries(game.damage).map(([who, n]) => `${who} ${n}`);
    if (hurt.length > 0) console.log(`     hitpoints lost to: ${hurt.join(', ')}`);
  }
  return isDone;
}

async function questGuides(keys: string[], seed: number): Promise<void> {
  const [part = 1, parts = 1] = values.part.split('/').map(Number);
  const all = guides
    .filter((g) => keys.length === 0 || keys.includes(g.id))
    .filter((_, i) => i % parts === part - 1);
  let bad = 0;
  for (const guide of all) if (!(await quest(guide, seed))) bad++;
  console.log(`${all.length - bad} of ${all.length} guides lead to the end, seed ${seed}.`);
  process.exitCode = bad === 0 && all.length > 0 ? 0 : 1;
}

/** So many whole trails are played with --trail. */
const TRAILS = 10;
/** A clue may stop so often for something that can be mended by asking again. */
const CLUE_GOES = 6;
/** What the ways to some clues take, such as a fare or a pass, is bought before, and a cure. */
const FOR_THE_WAY = {
  ...{ Coins: 10_000, 'Shantay pass': 5, Rope: 2, 'Lit candle': 1 },
  ...{ Knife: 1, Machete: 1, 'Iron axe': 1, 'Antipoison(3)': 2 },
};
/**
 * Enough to get past whoever attacks on the way. Hard clues are only left by strong creatures, and
 * some of them have a wizard of level 108 come.
 */
const FIT_FOR_CLUES: Record<ClueTier, { level: number; metal: string; food: string }> = {
  easy: { level: 50, metal: 'Iron', food: 'Lobster' },
  medium: { level: 50, metal: 'Iron', food: 'Lobster' },
  hard: { level: 75, metal: 'Rune', food: 'Swordfish' },
};

/** The game counts the clues that were solved since the trail began. */
const hasSolved = ({ scripted }: Game) =>
  (Number(scripted.variables.get('trail_status') ?? 0) & 15) > 0;

/** What a clue by coordinates takes besides the spade, which the harness goes to get if need be. */
const instrumentsOf = ({ steps }: Clue) =>
  Object.fromEntries(steps.flatMap((step) => Object.keys(step.done?.has ?? {})).map((i) => [i, 1]));

type Followed = 'ok' | 'BAD' | 'never';

/** The clue in the bag that nobody can do, if the harness has just said so of it. */
const isRefused = (game: Game, { status, reason }: { status: string; reason: string }) =>
  status === 'blocked' &&
  game.look().inventory.some(({ name }) => {
    const never = atlas.clues[name]?.never;
    return !!never && reason.includes(`CANNOT DO that: ${never}`);
  });

/**
 * Play a clue until it is solved, or a trail up to its reward. Says whether that worked, or whether
 * it has come to the clue that nobody can do.
 */
async function followClue(clue: Clue, seed: number): Promise<Followed> {
  const everything = atlas.quests.map((q) => q.name);
  const { level: fight, metal, food: meal } = FIT_FOR_CLUES[clue.tier];
  const levels = Object.fromEntries(
    ['agility', 'attack', 'strength', 'defence', 'hitpoints', 'prayer'].map((s) => [s, fight]),
  );
  const at = clue.at ?? null;
  const poor = { combat: fight, levels, items: FOR_THE_WAY, quests: [] };
  const isOpen = at === null || atlas.reaches(LUMBRIDGE, at, poor);
  const isDone = seed % 2 === 0 || !isOpen || values.trail;
  const { game, player } = open({
    ...{ start: LUMBRIDGE, items: [clue.item], random: numbers(seed) },
    ...{ levels, quests: isDone ? everything : [], isWoman: seed % 4 === 0 },
    bank: {
      ...{ ...FOR_THE_WAY, ...needsOfClue(clue), Spade: 1, [meal]: FOOD },
      ...(clue.kind === 'coordinates' && seed % 3 !== 1 && instrumentsOf(clue)),
    },
  });
  game.worn.push(...['longsword', 'platebody', 'platelegs'].map((what) => `${metal} ${what}`));
  let end: Awaited<ReturnType<typeof runSkill>> | null = null;
  let came: Followed = 'BAD';
  let food = seed % 2 === 0 ? meal : null;
  for (let i = 0; i < CLUE_GOES && came === 'BAD'; i++) {
    end = await runSkill(
      player,
      'clue',
      { food },
      {
        // The clue is solved once another takes its place, or the reward is there.
        interrupt: () => (!values.trail && hasSolved(game) ? 'Solved.' : null),
        progress: (_, doing) => {
          if (values.trace) console.log(`-- ${doing}`);
        },
      },
    );
    if (values.story) console.log(`${end.status}: ${end.reason}`);
    // Whoever has nothing to eat for a fight, or ran away from one, is told of it, and names some.
    if (/^Ran away|food was not set/.test(end.reason)) food = meal;
    if (end.status === 'done' || (!values.trail && hasSolved(game))) came = 'ok';
    else if (isRefused(game, end)) came = 'never';
  }
  const { problems, unknown } = game.scripted;
  const minutes = Math.round((game.tick * 0.6) / 60);
  console.log(
    `${came.padEnd(5)} ${clue.key}: ${minutes} min, ${game.deaths} deaths. ${came === 'ok' && !values.trail ? '' : `${end?.status}: ${end?.reason}`}`,
  );
  if (values.story || came === 'BAD') {
    for (const p of problems) console.log(`     script ${p}`);
    if (unknown.size > 0) console.log(`     commands taken for nothing: ${[...unknown].join(' ')}`);
  }
  return came;
}

async function clueScrolls(names: string[], seed: number): Promise<void> {
  const [part = 1, parts = 1] = values.part.split('/').map(Number);
  const isNamed = ({ key, item }: Clue) =>
    names.length === 0 ||
    names.some((n) => key === n || key.endsWith(`_${n}`) || item.includes(`(${n})`));
  let all = Object.values(atlas.clues).filter(
    (clue) => isNamed(clue) && (!values.tier || clue.tier === values.tier),
  );
  if (values.trail) {
    all = all.filter(({ never }) => never === null);
    const random = numbers(seed);
    all = Array.from({ length: TRAILS }, () => all[Math.floor(random() * all.length)]!);
  }
  all = all.filter((_, i) => i % parts === part - 1);
  let [good, never, bad] = [0, 0, 0];
  for (const [i, clue] of all.entries()) {
    const came = await followClue(clue, values.trail ? seed + i * parts + part : seed);
    // A trail may come to the clue that nobody can do, but nobody may say so of another one.
    if (came === 'ok' && clue.never === null) good++;
    else if (came === 'never' && (values.trail || clue.never !== null)) never++;
    else bad++;
  }
  const what = values.trail ? 'trails end with a reward' : 'clues are solved';
  const rest = `${never} ${values.trail ? 'come to a clue that' : 'are of the kind that'} nobody can do`;
  console.log(
    `${good} of ${all.length} ${what}${never > 0 ? `, and ${rest}` : ''}, seed ${seed}.${bad > 0 ? ` ${bad} BAD.` : ''}`,
  );
  process.exitCode = bad === 0 && all.length > 0 ? 0 : 1;
}

/** What the model says to situations from real play, with the prompt and the tools of today. */
async function decide(only: string): Promise<void> {
  const decisions = ['recorded', 'operator'].flatMap((name) => {
    const file = new URL(`../../fixtures/decisions/${name}.json`, import.meta.url);
    return (JSON.parse(readFileSync(file, 'utf8')) as { decisions: Decision[] }).decisions;
  });
  const prompt = { system: SYSTEM_PROMPT, tools: operatorToolSchemas(offered) };
  const chosen = decisions
    .filter((d) => d.id.includes(only))
    .map((d) => {
      const isAhead = d.state.some((line) => line.startsWith('RUNNING'));
      return { ...d, state: [...d.state, closing(isAhead)] };
    });
  const turns = await askEach(modelFromEnv(), prompt, chosen, (t) => {
    const mark = t.acceptable ? 'yes' : t.valid ? 'odd' : 'NO ';
    console.log(`${mark} ${(t.ms / 1000).toFixed(1)}s ${t.id}: ${t.outcome.slice(0, 260)}`);
  });
  const { medianMs, validShare, acceptableShare } = summarise(turns);
  const percent = (share: number) => `${Math.round(share * 100)}%`;
  console.log(
    `${turns.length} situations: ${percent(acceptableShare)} sensible, ${percent(validShare)} valid, median ${(medianMs / 1000).toFixed(1)} s.`,
  );
}

async function play(goal: string | null, seed: number): Promise<void> {
  const real = modelFromEnv();
  let thinking = 0;
  const model: ModelProvider = {
    ready: () => real.ready(),
    chat: (request, options) => {
      thinking++;
      return real.chat(request, options).finally(() => thinking--);
    },
  };
  const abort = new AbortController();
  const { game, player } = open(
    {
      ...{ start: LUMBRIDGE, items: STARTER, random: numbers(seed) },
      // While the model thinks, the game goes on as fast as the real one, and else much faster.
      tickMs: () => (thinking > 0 ? 600 : 1),
      xpRate: Number(values['xp-rate']),
      mishaps: values.mishaps,
      levels: Object.fromEntries(
        [...values.levels.matchAll(/(\w+):(\d+)/g)].map(([, skill, n]) => [skill, Number(n)]),
      ),
    },
    abort.signal,
  );
  // Time goes by the game, so that its hours count as hours for plans and for being stuck.
  const realNow = Date.now;
  const start = realNow();
  const now = () => start + game.tick * 600;
  Date.now = now;
  const store = new Store(':memory:', now);
  const operator = new Operator({ model: () => model, store, plans: true, now });
  const isOver = () => store.pastObjectives(1).some((o) => o.text === goal);
  if (goal) operator.setGoal(goal);
  const said = values.tell.map((t) => /^([\d.]+):(.+)$/s.exec(t)).filter((t) => t !== null);
  const watch = setInterval(() => {
    while (said[0] && now() - start > Number(said[0][1]) * 3_600_000) {
      operator.tell(said.shift()![2]!);
    }
    if (realNow() > end || isOver()) abort.abort();
  }, 200);
  await operator.play(player, abort.signal).catch((error: unknown) => {
    if (!abort.signal.aborted) throw error;
  });
  clearInterval(watch);
  Date.now = realNow;
  for (const e of store.timeline(5000).reverse()) {
    const at = `${((e.at - start) / 3_600_000).toFixed(1)} h`;
    console.log([at, e.title, e.text, e.status, e.result].filter(Boolean).join(' | '));
  }
  for (const m of store.messages()) {
    console.log(`${((m.at - start) / 3_600_000).toFixed(1)} h | ${m.from}: ${m.text}`);
  }
  const levels = Object.entries(game.look().stats).map(([name, { level }]) => `${name} ${level}`);
  const { queue, waiting } = operator.state;
  for (const g of queue) console.log(`Planned: ${g.text}. ${g.why} ${g.steps.join('; ')}`);
  for (const w of waiting) console.log(`Waiting for the owner: ${w.quest}: ${w.text}`);
  console.log(`Quests done: ${game.scripted.quests.done.join(', ') || 'none'}`);
  const ended = isOver() ? `Goal ${store.pastObjectives(1)[0]!.status}` : 'Out of time';
  const hours = ((game.tick * 0.6) / 3600).toFixed(1);
  console.log(
    `${ended} after ${game.tick} ticks, ${hours} hours. Deaths: ${game.deaths}. ${levels.join(', ')}`,
  );
}

/** So many levels show that a method works by itself. */
const GAIN = 5;
const ARROWS = 500;

/** Train each skill by a method until it has gained some levels, with nobody to help. */
async function training(skills: string[], seed: number): Promise<void> {
  const [nth, of] = values.part.split('/').map(Number) as [number, number];
  const all = stretches
    .filter((t) => skills.length === 0 || skills.includes(t.skill))
    .filter((_, i) => i % of === nth - 1);
  const faster = Number(values['xp-rate']);
  let bad = 0;
  for (const {
    skill,
    method,
    from,
    start = STRETCH_START,
    food = null,
    area = null,
    options,
  } of all) {
    const { items = [], ...rest } = options ?? {};
    const { game, player } = open({
      ...{ start, coins: 0, random: numbers(seed), xpRate: faster, ...rest },
      levels: { ...rest.levels, [skill]: from },
    });
    game.worn.push(...items.filter((name) => !/ arrow$/.test(name)));
    for (const name of items.filter((i) => / arrow$/.test(i))) game.give(name, ARROWS);
    const stat = () => game.look().stats[skill]!;
    const before = stat().xp;
    const at = Date.now();
    const args = { skill, level: from + GAIN, method, food, area };
    const interrupt = () => (Date.now() > end ? 'Out of time.' : null);
    let report = await runSkill(player, 'train', args, { interrupt });
    // A warning is said once, and whoever asks again wants it.
    for (let i = 0; i < 3 && report.reason.startsWith('NOT STARTED YET'); i++) {
      console.log(`    ${report.reason}`);
      report = await runSkill(player, 'train', args, { interrupt });
    }
    const isGood = stat().level >= from + GAIN && report.status === 'done';
    if (!isGood) bad++;
    const rate = Math.round(((stat().xp - before) / faster / game.tick) * 6000);
    const m = findMethod(atlas, skill, method);
    const guess = m ? `, guessed ${Math.round(guessFor(m, from))}` : '';
    console.log(
      `${isGood ? 'ok ' : 'BAD'} ${skill} ${from} to ${stat().level} by ${method}: ${rate} xp an hour${guess}, ${game.tick} ticks, ${game.deaths} deaths, ${Math.round((Date.now() - at) / 1000)}s. ${report.status}: ${report.reason}`,
    );
  }
  console.log(bad === 0 ? 'Every method works.' : `${bad} methods DO NOT WORK.`);
  process.exitCode = bad === 0 ? 0 : 1;
}

/** No more than this without any experience: 30 minutes on the ladder, and some to start. */
const LONGEST_IDLE = 60;

async function unattended(hours: number, seed: number): Promise<void> {
  const random = numbers(seed);
  const game = new Game(land, {
    ...{ start: LUMBRIDGE, items: STARTER, danger: !values.safe, mishaps: true, coins, random },
    xpRate: Number(values['xp-rate']),
  });
  const r = await soak(game, atlas, hours, random, {
    from: Number(values.from),
    mostMs: Number(values.seconds) * 1000,
    idle: values.idle,
  });
  const levels = Object.entries(game.look().stats).map(([name, { level }]) => `${name} ${level}`);
  if (values.story) console.log(r.story.join('\n'));
  console.log(
    `${r.hours.toFixed(1)} of ${hours} hours, seed ${seed}: in the game ${Math.round(r.loggedIn * 100)}% of the time, ${r.deaths} deaths, at most ${Math.round(r.longestIdle)} minutes without experience.`,
  );
  console.log(
    `Troubles: ${JSON.stringify(r.troubles)}. Random events: ${JSON.stringify(r.events)}`,
  );
  console.log(`${r.reconnects} reconnects, ${r.reloads} reloads, ${r.logouts} logouts. ${r.state}`);
  console.log(`Levels: ${levels.join(', ')}`);
  console.log([...r.goals, ...r.notices].join('\n'));
  for (const e of new Set(r.errors)) console.log(`ERROR ${e}`);
  const good =
    r.errors.length === 0 && r.longestIdle <= LONGEST_IDLE && r.state === 'playing, Logged in';
  console.log(good ? 'It got through.' : 'IT DID NOT GET THROUGH.');
  process.exitCode = good ? 0 : 1;
}

const seed = Number(values.seed);
if (command === 'journeys') await journeys(Number(args[0] ?? 40), seed);
else if (command === 'travel' && args.length === 2) {
  const [from, to] = args.map(place) as [FoundPlace, FoundPlace];
  let arrived = 0;
  const times = Number(values.times);
  for (let i = 0; i < times; i++) if (await journey(from, to, seed + i)) arrived++;
  console.log(`${arrived} of ${times} arrived.`);
} else if (command === 'events') await events(args, seed);
else if (command === 'soak') await unattended(Number(args[0] ?? 72), seed);
else if (command === 'quests') await questGuides(args, seed);
else if (command === 'clues') await clueScrolls(args, seed);
else if (command === 'train') await training(args, seed);
else if (command === 'pace') await pace(args, seed);
else if (command === 'play') await play(args[0] ?? null, seed);
else if (command === 'decide') await decide(args[0] ?? '');
else {
  console.log(
    'pnpm sim journeys [count] | travel <from> <to> | events [name...] | soak [hours] | quests [key...] | clues [name...] | train [skill...] | pace [product...] | play [goal] | decide [text]',
  );
  process.exitCode = 1;
}
atlas.close();
