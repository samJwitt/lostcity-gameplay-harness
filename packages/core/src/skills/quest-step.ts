import { distance } from '../facts.ts';
import { findFood } from '../food.ts';
import { type GuideStep, type QuestFacts, type World } from '@harness/protocol';
import {
  countOf,
  describeStep,
  findQuest,
  forget,
  freshMemory,
  guideFor,
  halfDone,
  holds,
  itemsToGet,
  leftOf,
  listen,
  nextStep,
  subjects,
  unmet,
  willDo,
  type QuestMemory,
} from '../quests/guide.ts';
import { finishTalk, shakeOff } from '../quests/perform.ts';
import { stageOf, type Stage } from '../quests/stage.ts';
import { carried, type Player } from '../player.ts';
import { prayersAsked } from '../prayers.ts';
import { isAttacker } from '../threats.ts';
import { traveller } from '../whereabouts.ts';
import { freeSlot } from './fight.ts';
import {
  blocked,
  closeWindow,
  done,
  INVENTORY_SIZE,
  type Ctx,
  type Skill,
  type SkillEnd,
} from './skill.ts';
import { canComeBack, carryOut, fetch, keepFor, SPARE, type Job } from './step.ts';

/** After this many failures the model gets all that is known, and works it out by itself. */
const GIVE_UP = 2;
/** No quest has more steps than this without anything that has to be brought. */
const MOST_STEPS = 200;
const READINGS = 3;
const PAUSE_TICKS = 4;
const MOST_SCRIPT = 2500;

/** Everything that helps to work out a step without the guide. */
function handOver(world: World, quest: QuestFacts, step: GuideStep, why: string): string {
  const about = subjects(step).find((name) => world.script(quest.key, name) !== null);
  const script = about ? world.script(quest.key, about) : null;
  return [
    `Step "${step.id}" of the guide for ${quest.name} has failed ${step.tries ?? GIVE_UP} times: ${why}`,
    `The guide says: ${describeStep(step)}. Work it out with the other tools, then ask for quest_step again.`,
    ...(script ? [`From the game's script for ${about}: ${script.slice(0, MOST_SCRIPT)}`] : []),
  ].join('\n');
}

/** Whoever strikes the character right now. */
const attackerOf = ({ now }: Player) =>
  now!.npcs.find((n) => isAttacker(n) && distance(n, now!.me) <= 2);

/** The same as `lookUp`, but whoever keeps the character from reading is beaten first. */
async function readOn(ctx: Ctx, quest: QuestFacts): ReturnType<typeof lookUp> {
  const { player } = ctx;
  let found = await lookUp(player, quest);
  for (let i = 0; !found && attackerOf(player) && i < READINGS; i++) {
    await shakeOff(ctx);
    found = await lookUp(player, quest);
  }
  return found;
}

/** How far a quest is, with what is remembered of it. */
async function lookUp(
  player: Player,
  quest: QuestFacts,
): Promise<{ stage: Stage; memory: QuestMemory } | null> {
  let stage = await stageOf(player, quest);
  // At the end of a quest the game is busy with its own window for a moment.
  for (let i = 0; !stage && i < READINGS; i++) {
    // A blow closes the page, so whoever strikes has to be dealt with first.
    if (attackerOf(player)) return null;
    for (let tick = 0; tick < PAUSE_TICKS; tick++) await player.next();
    stage = await stageOf(player, quest);
  }
  if (!stage) return null;
  const before = player.quests.get(quest.key);
  // Where the journal says the same of several stages, the quest has not gone back.
  const later = before ? stage.at.filter((n) => n >= before.at) : [];
  const at = later.length > 0 ? later : stage.at;
  const isSame = before !== undefined && at.includes(before.at);
  const heard = stage.at.includes(0) ? undefined : before?.heard;
  const { laid, lanes, silent, pictures } = before ?? {};
  // Some steps lead on through several stages, and may be broken off between them.
  const step = guideFor(player.world!, quest)?.steps.find((g) => g.id === before?.open?.step);
  const goesOn = [step?.when.stage ?? []].flat().some((n) => at.includes(n));
  const memory = isSame
    ? before
    : {
        ...freshMemory(at[0]!),
        heard,
        laid,
        lanes,
        silent,
        pictures,
        ...(goesOn && { open: before?.open }),
      };
  memory.journal = stage.text;
  player.quests.set(quest.key, memory);
  player.stages[quest.name] = memory.at;
  return { stage: { ...stage, at }, memory };
}

export interface QuestArgs {
  quest: string;
  /** What to eat in its fights, from the bank. */
  food?: string | null;
  /** To have on in its fights, beside those of the guide. */
  prayers?: string[] | null;
}

async function run(ctx: Ctx, args: QuestArgs): Promise<SkillEnd> {
  let at: string | null = null;
  const { player } = ctx;
  ctx.prayers = args.prayers ?? [];
  const quest = findQuest(player.world!, args.quest);
  const guide = quest && guideFor(player.world!, quest);
  if (guide) {
    player.kept = new Set(keepFor(guide));
    player.listen = (s) => {
      const memory = player.quests.get(quest.key);
      if (memory) listen(guide, s, memory);
    };
  }
  try {
    const memory = quest && player.quests.get(quest.key);
    // What it was in the middle of may still go on around it.
    const begun = guide?.steps.find((step) => step.id === memory?.open?.step);
    ctx.fighting = begun?.danger === 'endure';
    const asked = guide && memory ? await finishTalk(ctx, guide, memory) : null;
    if (asked) at = memory!.open!.step;
    const end = asked ?? (await follow(ctx, args, (step) => void (at = step)));
    return { ...end, step: at };
  } finally {
    // It goes on to listen: a page that comes after a break may be clicked away by whatever is next.
    player.kept = new Set();
  }
}

/** Whether a step that only the owner can do has been done. */
export async function isOwnerStepDone(player: Player, name: string, id: string): Promise<boolean> {
  const quest = player.world && findQuest(player.world, name);
  const guide = quest && guideFor(player.world!, quest);
  if (!quest || !guide) return false;
  const found = await lookUp(player, quest);
  if (!found) return false;
  const { stage, memory } = found;
  return stage.isDone || nextStep(guide, stage.at, player.now!, memory, player.world!)?.id !== id;
}

async function follow(
  ctx: Ctx,
  { quest: text, food = null }: QuestArgs,
  next: (step: string | null) => void,
): Promise<SkillEnd> {
  const { player } = ctx;
  const world = player.world!;
  const quest = findQuest(world, text)!;
  const guide = guideFor(world, quest)!;
  const taken: string[] = [];
  const told = () => (taken.length > 0 ? ` Done now: ${taken.join('; ')}.` : '');
  let found = await readOn(ctx, quest);
  let isPacked = false;
  for (let i = 0; i < MOST_STEPS; i++) {
    // Whoever is carried off while reading reads it again.
    found ??= await readOn(ctx, quest);
    const attacker = attackerOf(player);
    if (!found && attacker) {
      return blocked(
        `The journal could not be read for ${quest.name}, because ${attacker.name}, level ${attacker.level}, attacks and every blow closes it.${told()}`,
      );
    }
    if (!found) return blocked(`The journal does not say how far ${quest.name} is.${told()}`);
    const { stage, memory } = found;
    // Food that an earlier step asked for is only food now.
    const left = leftOf(guide, memory);
    player.kept = new Set(keepFor(left, stage.at));
    if (stage.isDone) {
      next(null);
      // What it had the character wear is worn for no reason from now on.
      const worn = guide.steps.flatMap((step) => step.do.flatMap(({ wear }) => wear ?? []));
      for (const name of player.meant) {
        if (worn.some((wear) => willDo(wear)(name))) player.meant.delete(name);
      }
      // The game shows what was won.
      await closeWindow(player);
      const { laid } = memory;
      const inBank = laid?.length ? ` These are in the bank since then: ${laid.join(', ')}.` : '';
      return done(`${quest.name} is complete.${told()}${inBank}`);
    }
    if (stage.at.includes(0)) {
      const missing = unmet(world, guide, player.now!);
      if (missing.length > 0) {
        return blocked(`${quest.name} cannot be begun yet. It takes ${missing.join(' and ')}.`);
      }
    }
    memory.hasMeals = food !== null && findFood(world, player.bank, food) !== null;
    const step = nextStep(guide, stage.at, player.now!, memory, world);
    next(step?.id ?? null);
    if (!step) {
      return blocked(
        `The guide for ${quest.name} has no step for stage ${stage.at.join(' or ')} as things are.${told()}`,
      );
    }
    ctx.fighting = step.danger === 'endure';
    const share = Math.min(0.99, guide.steps.indexOf(step) / guide.steps.length);
    ctx.progress(share, `${quest.name}: ${describeStep(step)}`);
    const owner = step.do.find((d) => d.owner)?.owner;
    if (owner) {
      // What the owner gets for it, as in a trade, has to go somewhere.
      if (step.done?.has) await freeSlot(player);
      const waits = { quest: quest.name, step: step.id, text: owner };
      return { ...blocked(`${quest.name} waits for the owner: ${owner}${told()}`), waits };
    }
    const job: Job = {
      ...{ key: quest.key, guide, left, at: stage.at, memory, food },
      next: 'Next in the guide',
    };
    const isInReach = () => player.world?.nearestBank(player.now!.me, traveller(player.now!));
    // One visit to the bank for all of it, once the quest has begun.
    const isHalfDone = halfDone(guide, player.now!, memory) === step;
    const isBegun = !stage.at.includes(0);
    if (!isPacked && !isHalfDone && !step.light && isBegun && isInReach()) {
      const all = itemsToGet(guide, stage.at, player.now!, player.bank)
        .filter(({ inBank, isLater }) => !isLater && (player.bank === null || inBank > 0))
        // The steps themselves fetch what takes several goes.
        .filter(({ item, count }) => world.stacks(item) || count <= INVENTORY_SIZE - SPARE)
        .map(({ item, count }) => [item, count + countOf(carried(player.now!), item)] as const);
      isPacked = all.length === 0 || canComeBack(player);
      if (all.length > 0 && isPacked) {
        await fetch(ctx, job, step, Object.fromEntries(all));
        continue;
      }
    }
    const came = await carryOut(ctx, job, step);
    if (came === 'again') continue;
    if ('status' in came) return { ...came, reason: `${came.reason}${told()}` };
    const { problem, before } = came;
    if (!memory.after.includes(step.id) && problem === null) memory.after.push(step.id);
    if (problem === null) forget(step, player.now!, memory);
    const now = await readOn(ctx, quest);
    found = now;
    const isOver =
      now &&
      (now.stage.isDone ||
        now.memory !== memory ||
        nextStep(guide, now.stage.at, player.now!, memory, world) !== step ||
        // A step that is done again and again, such as putting ten bananas in a crate.
        (step.done && holds(step.done, now.stage.at, player.now!, memory, world)));
    if (isOver) {
      taken.push(describeStep(step));
      continue;
    }
    const isCloser =
      problem === null &&
      JSON.stringify([before.inventory, before.worn]) !==
        JSON.stringify([player.now!.inventory, player.now!.worn]);
    if (isCloser) continue;
    memory.after = memory.after.filter((id) => id !== step.id);
    const failed = (memory.failed[step.id] = (memory.failed[step.id] ?? 0) + 1);
    const why = problem ?? 'nothing came of it.';
    if (failed >= (step.tries ?? GIVE_UP)) {
      const gaveUp = { quest: quest.name, step: step.id, guide: describeStep(step) };
      return { ...blocked(`${handOver(world, quest, step, why)}${told()}`), gaveUp };
    }
  }
  return blocked(`${quest.name} does not come to an end.${told()}`);
}

export const questStep: Skill<QuestArgs> = {
  windows: true,
  check(s, { quest: text, prayers }, world) {
    if (!world) return 'The knowledge pack is not ready yet, so no quest can be done.';
    const quest = findQuest(world, text);
    if (!quest) return `There is no quest "${text}".`;
    if (!guideFor(world, quest)) {
      const others = world.guides.map((g) => g.name).join(', ');
      return `There is no guide for ${quest.name} yet. There are guides for: ${others}.`;
    }
    const asked = prayersAsked(world, s, prayers ?? []);
    return typeof asked === 'string' ? asked : null;
  },
  run,
};
