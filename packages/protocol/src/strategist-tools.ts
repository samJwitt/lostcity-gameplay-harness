import { z } from 'zod';
import { toFunctionTool, type FunctionTool } from './operator-tools.ts';

/** The most goals that are planned at once. */
export const MOST_PLANNED = 5;
const MOST_STEPS = 6;

const planParams = z.strictObject({
  order: z
    .array(
      z.strictObject({
        id: z.string().describe('As in the list: R, G4 or C2'),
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

export function parsePlan(json: string): PlanArgs | string {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return 'the arguments are not valid JSON';
  }
  const parsed = planParams.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  return `${issue?.path.join('.') || 'arguments'}: ${issue?.message}`;
}
