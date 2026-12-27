import { z } from 'zod';
import { toFunctionTool, type FunctionTool } from './operator-tools.ts';

const goalParams = z.strictObject({
  levels: z
    .array(z.strictObject({ skill: z.string(), level: z.int().min(2).max(99) }))
    .describe('Levels to reach, with the skills by the names of the list'),
  amounts: z
    .array(
      z.strictObject({
        item: z.string().describe('Its full name in the game, in the singular, or "Coins"'),
        count: z.int().min(1),
        how: z
          .enum(['gather', 'make', 'have'])
          .describe(
            'gather = mined, cut or caught from now on. make = made from now on. have = it is there in the end, however it is come by',
          ),
      }),
    )
    .describe('Numbers of items that the words ask for'),
  quests: z.array(z.string()).describe('Quests to complete'),
  either: z
    .boolean()
    .describe('true = the words say "or", so one of all these is enough. false = all of them'),
  rest: z
    .string()
    .nullable()
    .describe('What the words ask for that is in none of the lists, in a few words, or null'),
});
export type GoalArgs = z.infer<typeof goalParams>;

/** To say in numbers what a goal in the owner's words asks for. */
export const goalTool: FunctionTool = toFunctionTool({
  name: 'goal',
  description: 'Say what the goal asks for, so that code can count it.',
  params: goalParams,
});

export function parseGoalArgs(json: string): GoalArgs | null {
  try {
    return goalParams.safeParse(JSON.parse(json)).data ?? null;
  } catch {
    return null;
  }
}
