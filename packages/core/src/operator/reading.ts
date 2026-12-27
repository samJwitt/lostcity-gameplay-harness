import type { ChatOptions, ModelProvider } from '@harness/model';
import { goalTool, parseGoalArgs, type GoalArgs, type World } from '@harness/protocol';
import type { NewDecision } from '../store.ts';
import { skillNames, skillOf, type AmountGoal, type ParsedGoal } from './goal.ts';

/**
 * Everything that tells the model where it stands hangs on what code takes a goal to ask for: how
 * much is left, what that takes, how it can be done and when it is done. Owners use any words, so
 * where the rules of `parseGoal` leave something over, the model says once what is meant, and code
 * checks that such things exist (PLAN.md, section 8.5).
 */

const THINKING_TOKENS = 600;
const REPLY_TOKENS = 500;

const PROMPT = `The owner of a character in a fantasy role-playing world in the style of 2004 gives it goals in their own words. Say with one call of goal what the goal asks for, so that code can count how much of it is done.

- A number next to the name of a skill is a level: "get 13 magic" means magic level 13, and never 13 items.
- Leave out how it is to be done, and what the words do not ask for. Do not add goals of your own, or guess numbers that are not given.
- What fits in no list belongs in rest, such as "never stop" or "cook all that is in the bank".

The skills: ${skillNames.join(', ')}.`;

/** Only what exists in the game counts. */
export function checkReading(world: World, args: GoalArgs): ParsedGoal {
  const levels = args.levels.flatMap(({ skill, level }) => {
    const name = skillOf(skill);
    return name ? [{ skill: name, level }] : [];
  });
  const amounts = args.amounts.flatMap(({ item, count, how }): AmountGoal[] => {
    // Whoever catches lobsters has raw ones.
    const name = (how === 'gather' ? world.called(`Raw ${item}`) : null) ?? world.called(item);
    if (!name) return [];
    if (how === 'have' || name === 'Coins') return [{ item: name, count, held: true }];
    return [{ item: name, count, ...(how === 'make' && { made: true as const }) }];
  });
  const plain = (text: string) => text.toLowerCase().replace(/^the | quest$|[^a-z ]/g, '');
  const quests = args.quests.flatMap((text) => {
    const found = world.quests.find((q) => plain(q.name) === plain(text));
    return found ? [found.name] : [];
  });
  const lost =
    levels.length < args.levels.length ||
    amounts.length < args.amounts.length ||
    quests.length < args.quests.length;
  return {
    ...{ levels, amounts },
    ...(quests.length > 0 && { quests }),
    ...(args.either && { either: true as const }),
    // Amounts are counted, but the model says when a goal with them is done, as it always did.
    // Where one part is enough, the others may as well be unknown.
    complete:
      (args.either || !lost) &&
      args.rest === null &&
      (args.either || amounts.length === 0) &&
      levels.length + quests.length > 0,
  };
}

/** Ask the model what a goal means. Null if it gives no usable answer. */
export async function readGoal(
  model: ModelProvider,
  world: World,
  text: string,
  options: ChatOptions,
): Promise<{
  goal: ParsedGoal | null;
  spent: Omit<NewDecision, 'objectiveId' | 'why'>;
  said: string;
}> {
  const reply = await model.chat(
    {
      messages: [
        { role: 'system', content: PROMPT },
        { role: 'user', content: `GOAL ${text}` },
      ],
      ...{ tools: [goalTool], effort: 'medium', maxTokens: REPLY_TOKENS },
      thinkingBudget: THINKING_TOKENS,
    },
    options,
  );
  const said = reply.toolCalls[0]?.function.arguments ?? reply.content;
  const args = parseGoalArgs(said);
  return {
    goal: args && checkReading(world, args),
    said,
    spent: {
      ...{ tool: 'goal', args: {}, input: `GOAL ${text}`, ahead: false, modelMs: reply.totalMs },
      promptTokens: reply.usage.promptTokens,
      cachedTokens: reply.usage.cachedTokens,
      completionTokens: reply.usage.completionTokens,
    },
  };
}
