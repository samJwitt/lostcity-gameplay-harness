import { z } from 'zod';
import { toFunctionTool, type FunctionTool } from './operator-tools.ts';

/** The most goals that are planned at once. */
export const MOST_PLANNED = 5;
const MOST_STEPS = 6;
const MOST_GOAL_LETTERS = 200;

const planParams = z.strictObject({
  order: z
    .array(
      z.strictObject({
        id: z.string().describe('As in the list: R, G4 or C2. N1, N2 for goals of your own'),
        goal: z
          .string()
          .max(MOST_GOAL_LETTERS)
          .nullable()
          .describe('Only for N1, N2: what the goal is. null for all others'),
        why: z.string().describe('For the owner: one short, plain sentence'),
        steps: z
          .array(z.string())
          .min(1)
          .max(MOST_STEPS)
          .describe(
            'How to go about it, one short line for each job, each ending where the next one begins',
          ),
      }),
    )
    .min(1)
    .describe("The owner's goals, then three to five others, in the order to do them"),
});
export type PlanArgs = z.infer<typeof planParams>;

/** The only tool of the strategist (PLAN.md, section 8.6). */
export const planTool: FunctionTool = toFunctionTool({
  name: 'plan',
  description: 'Say what to do next, and how.',
  params: planParams,
});

const stepsParams = z.strictObject({
  keep: z.boolean().describe('true = the steps stand as they are'),
  why: z.string().describe('For the owner: one short, plain sentence'),
  steps: z
    .array(z.string())
    .max(MOST_STEPS)
    .describe('What is still to do, one short line for each job. Empty if keep is true'),
});
export type StepsArgs = z.infer<typeof stepsParams>;

/** To think the steps for one objective over, without the rest of the plan. */
export const stepsTool: FunctionTool = toFunctionTool({
  name: 'steps',
  description: 'Say how to go on with what is running.',
  params: stepsParams,
});

export function parseSteps(json: string): StepsArgs | string {
  const args = parse(stepsParams, json);
  return typeof args !== 'string' && !args.keep && args.steps.length === 0
    ? 'steps: there are none, though keep is false'
    : args;
}

export const parsePlan = (json: string): PlanArgs | string => parse(planParams, json);

function parse<T>(params: z.ZodType<T>, json: string): T | string {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return 'the arguments are not valid JSON';
  }
  const parsed = params.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  return `${issue?.path.join('.') || 'arguments'}: ${issue?.message}`;
}
