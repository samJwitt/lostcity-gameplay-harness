import { z } from 'zod';

/**
 * The operator's fixed tool list (PLAN.md, sections 6 and 8.5).
 *
 * The list is part of the prompt, so changing a name, a description or the order
 * makes the model server process every conversation again.
 * Strict schemas require every property: optional values are nullable.
 */

const why = z
  .string()
  .max(200)
  .describe('Reason for this choice, at most 20 words. Shown to the owner.');

const until = z
  .strictObject({
    count: z.int().min(1).max(10000).nullable().describe('Stop after this many items or kills'),
    level: z.int().min(2).max(99).nullable().describe('Stop at this skill level'),
    minutes: z.int().min(1).max(120).nullable().describe('Stop after this many minutes'),
  })
  .describe('Stops at whichever comes first. Use null for conditions that do not apply.');

const itemList = z.array(
  z.strictObject({ item: z.string(), amount: z.int().min(1).nullable().describe('null = all') }),
);

const skillName = z.enum([
  'attack',
  'defence',
  'strength',
  'hitpoints',
  'ranged',
  'prayer',
  'magic',
  'cooking',
  'woodcutting',
  'fletching',
  'fishing',
  'firemaking',
  'crafting',
  'smithing',
  'mining',
  'herblore',
  'agility',
  'thieving',
  'runecraft',
]);

const only_if = z
  .string()
  .max(80)
  .nullable()
  .default(null)
  .describe('For a job chosen ahead: a check such as "Raw lobster >= 10", or null');

function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S) {
  return { name, description, params: z.strictObject({ why, ...shape }) };
}

/** A tool that does something in the game, and may be chosen ahead. */
function job<S extends z.ZodRawShape>(name: string, description: string, shape: S) {
  return tool(name, description, { ...shape, only_if });
}

export const operatorTools = [
  job(
    'travel',
    'Go to a place, shop, character or thing by name, or to coordinates. Uses doors, stairs, shortcuts, boats, carts, gliders and spirit trees.',
    {
      place: z.string().describe('Name, or "x,z,level"'),
      teleport: z
        .boolean()
        .describe('true = cast a teleport if the bag has the runes and it saves a long walk'),
    },
  ),
  job('talk', 'Talk to an NPC. Clicks through the dialogue and stops at a choice.', {
    npc: z.string().describe('Name, or an ID from NEAR such as n4'),
    purpose: z.string(),
  }),
  job('choose', 'Pick an option in the open dialogue or window.', {
    option: z.int().min(1).max(25).describe('Option number as shown in SCREEN'),
  }),
  job('interact', 'One-off action on something visible or in the bag.', {
    target: z
      .string()
      .describe('ID from NEAR, such as l7 or g3, or the name of something in the bag'),
    option: z.string().describe('Menu option as shown in brackets'),
  }),
  job('use_item', 'Use an inventory item on a target.', {
    item: z.string(),
    target: z.string().describe('ID from NEAR, or another inventory item'),
  }),
  job('gather', 'Mine, chop or fish repeatedly until a condition is met.', {
    resource: z
      .string()
      .describe('For example iron_ore, oak_logs, raw_shrimps. Also Grain, Flax, Wool or Egg'),
    area: z
      .string()
      .nullable()
      .describe('Numbers from WORK such as "3285,3368", or a name; null = first place in WORK'),
    when_full: z
      .enum(['bank', 'drop', 'stop'])
      .describe(
        'bank = take it to the bank and come back; drop = throw it away; stop = end the job',
      ),
    until,
  }),
  job(
    'make',
    'Cook, smelt, smith, craft, fletch, mix, craft runes or light fires. Takes the materials and tools out of the bank, goes to a range, furnace or anvil, and carries on until they are used up, or the amount or level is reached.',
    {
      product: z.string().describe('What it gives, as in CAN MAKE: Shrimps, Bronze bar, Bread'),
      amount: z.int().min(1).nullable().describe('null = as many as the materials allow'),
      level: z.int().min(2).max(99).nullable().describe('Stop at this level of its skill, or null'),
      area: z
        .string()
        .nullable()
        .describe(
          'null = the range, furnace or anvil that is best by the ways there and to a bank, and danger',
        ),
    },
  ),
  job(
    'fight',
    'Fight one kind of NPC repeatedly. Eats when hurt, picks up loot, and banks it when the bag is full.',
    {
      npc: z.string(),
      area: z
        .string()
        .nullable()
        .describe('Numbers from FIGHT such as "3252,3233", or a name; null = the best place'),
      style: z
        .enum(['attack', 'strength', 'defence', 'ranged', 'magic'])
        .describe('The one skill that this trains, beside hitpoints. until.level is its level'),
      spell: z
        .string()
        .nullable()
        .describe(
          'For style magic: the spell to fight with, such as "Wind strike". A staff in the hand saves its runes and casts by itself. Else null',
        ),
      food: z
        .string()
        .nullable()
        .describe(
          'Food to take from the bank, and again each time it is eaten up, as in FOOD: Lobster. null = only what is in the bag',
        ),
      meals: z
        .int()
        .min(1)
        .max(28)
        .nullable()
        .describe(
          'How many of that food to carry at most: few, such as 5, against what hits little, so that the rest of the bag is room for loot. More is fetched when they are eaten up, but no more than a load of loot has turned out to take. null = fill the whole bag, for what hits hard',
        ),
      loot: z
        .array(z.string())
        .describe(
          'Names of all that is of use or worth coins, of what FIGHT says that it leaves, also seldom, or of a whole kind: "runes". The rest stays lying. A full bag is brought to the bank',
        ),
      bury: z
        .boolean()
        .describe(
          'true = bury its bones at once for prayer xp, which takes no room. false = leave them, or keep them if loot names them',
        ),
      flinch: z
        .boolean()
        .describe(
          'true = strike and step back out of reach each time, where the creature gets stuck behind something. It hardly ever hits then, so no food is needed, but a kill takes three to five times as long. Only by hand, and against one at a time',
        ),
      prayers: z
        .array(z.string())
        .default([])
        .describe(
          'Prayers to have on while it fights, by their names in PRAYERS: at most one each for attack, strength and defence, one that protects, and others. [] = none',
        ),
      prayer_doses: z
        .int()
        .min(1)
        .max(60)
        .nullable()
        .default(null)
        .describe(
          'How many doses of Prayer potion it may drink in all. They are scarce: null = none, as for all training. Only for what is too dangerous without a prayer',
        ),
      until,
    },
  ),
  job(
    'cast',
    'Cast a spell again and again: alchemy, enchanting, superheating, teleports, curses. Takes the runes and items out of the bank. To kill something with spells, use fight.',
    {
      spell: z.string().describe('Such as "High level alchemy" or "Varrock teleport"'),
      target: z.string().nullable().describe('The item or NPC to cast it on, or null for none'),
      amount: z.int().min(1).nullable().describe('null = as often as the runes and items allow'),
      level: z.int().min(2).max(99).nullable().describe('Stop at this level of magic, or null'),
    },
  ),
  job('thieve', 'Pickpocket an NPC or steal from a stall or chest repeatedly.', {
    target: z.string().describe('Such as "Man" or "Tea stall"'),
    area: z.string().nullable().describe('Numbers such as "3285,3368", or a name; null = the best'),
    food: z
      .string()
      .nullable()
      .describe('Food from the bank, because being caught hurts. null = only what is in the bag'),
    when_full: z.enum(['bank', 'drop', 'stop']),
    until,
  }),
  job('agility', 'Run laps of an agility course.', {
    course: z.string().describe('Such as "Gnome Stronghold course"'),
    until: until.describe('count is laps. Stops at whichever comes first'),
  }),
  job('pray', 'Bury bones from the bag and the bank.', {
    bones: z.string().describe('Such as "Big bones", or "all"'),
    amount: z.int().min(1).nullable().describe('null = all there are'),
    level: z.int().min(2).max(99).nullable().describe('Stop at this level of prayer, or null'),
  }),
  job('bank', 'Go to the nearest reachable bank, then deposit and withdraw.', {
    deposit: z.enum(['all', 'all_except_tools', 'none']),
    withdraw: z.array(
      z.strictObject({
        item: z
          .string()
          .describe(
            '"Coal" = the item, one slot of the bag for each. "Coal (noted)" = notes for it, one slot for any number',
          ),
        amount: z.int().min(1).nullable().describe('null = all'),
      }),
    ),
  }),
  job(
    'shop',
    'Go to one shop, sell there, then buy there. It must be a shop that has what you buy. Takes the items and coins out of the bank by itself.',
    {
      shop: z.string().describe('Name of the shop or its keeper, or "general store"'),
      buy: itemList,
      sell: itemList.describe(
        'Empty if there are coins enough. Else sell no more than it takes. Any amount goes in one trip, because it is taken along as notes. null = until the price has fallen to half',
      ),
    },
  ),
  job('reclaim', 'Go back to where the character died and pick up what is listed under LOST.', {}),
  job('equip', 'Wear or wield items from the inventory, or take off what is worn.', {
    items: z.array(z.string()).describe('Item names, or "best for melee"'),
    take_off: z
      .array(z.string())
      .nullable()
      .describe('Worn things that go into the bag, and stay off. Mostly null'),
  }),
  job('loot', 'Pick up items from the ground nearby.', {
    items: z.array(z.string()).min(1),
    radius: z.int().min(1).max(20),
  }),
  job(
    'quest_step',
    'Go on with a quest by its guide, step by step, until something has to be brought or a step fails. It says what is missing and how to get it. For a quest with fights, name food from the bank to take along.',
    {
      quest: z.string(),
      food: z.string().nullable(),
      prayers: z
        .array(z.string())
        .default([])
        .describe(
          'Prayers to have on in its fights beside those of the guide, such as one for strength. They use up the points faster. [] = none',
        ),
    },
  ),
  job(
    'train',
    'Train a skill to a level by a method that you choose from METHODS. Does the same as gather, make, fight, thieve, agility, pray or cast, but its fights pick nothing up and use no prayers.',
    {
      skill: skillName,
      level: z.int().min(2).max(99),
      method: z
        .string()
        .describe(
          'As METHODS calls it: "Oak logs", "Man". Or whom to fight, with the spell before it for magic: "Wind strike on Goblin"',
        ),
      area: z.string().nullable().describe('Numbers or a name; null = the best place'),
      food: z.string().nullable().describe('Food from the bank for what hurts, or null'),
    },
  ),
  tool('wait', 'Wait for something to happen.', {
    condition: z.string(),
    limit_seconds: z.int().min(1).max(600),
  }),
  tool('lookup', 'Search game knowledge: items, NPCs, shops, places, requirements, quests.', {
    query: z.string(),
  }),
  tool(
    'ways',
    'Trace back from a goal: every way to get an item, reach a level or complete a quest, with all that has to be done first, and the time and coins of each.',
    {
      goal: z.string().describe('Such as "Bread", "50 Law rune", "magic 60" or "Holy Grail"'),
      to: z
        .string()
        .nullable()
        .describe(
          'Where an item is needed, as numbers or a name, so that the way there counts; or null',
        ),
    },
  ),
  tool('look', 'Ask a question about a screenshot. Only when the text state does not explain it.', {
    question: z.string(),
  }),
  tool('remember', 'Save a lasting fact or lesson.', {
    fact: z.string(),
    about: z.string().describe('Place, NPC, item or skill it concerns'),
  }),
  tool('finish_objective', 'Say that the objective is complete. Code checks it.', {
    evidence: z.string(),
  }),
  tool(
    'request_replan',
    'Have the whole plan thought over, because OBJECTIVE cannot be reached now or something else should come first.',
    { problem: z.string() },
  ),
  tool('tell_owner', 'Answer what the owner has said, in one or two plain sentences.', {
    text: z.string(),
  }),
  tool('ask_owner', 'Ask the owner a question, then carry on with something else.', {
    question: z.string(),
  }),
  job(
    'clue',
    'Follow the treasure trail of the clue scroll in BAG or BANK, clue after clue, up to the reward. Says what is missing if a clue cannot be done.',
    { food: z.string().nullable().describe('Food from the bank for a dangerous way, or null') },
  ),
] as const;

export type OperatorToolName = (typeof operatorTools)[number]['name'];

export interface FunctionTool {
  type: 'function';
  function: { name: string; description: string; strict: true; parameters: object };
}

export function toFunctionTool(t: {
  name: string;
  description: string;
  params: z.ZodType;
}): FunctionTool {
  const parameters: Record<string, unknown> = z.toJSONSchema(t.params);
  delete parameters['$schema'];
  return {
    type: 'function',
    function: { name: t.name, description: t.description, strict: true, parameters },
  };
}

/** The tool list in the shape of the Chat Completions API: all tools, or only those named. */
export function operatorToolSchemas(only?: readonly OperatorToolName[]): FunctionTool[] {
  return operatorTools.filter((t) => !only || only.includes(t.name)).map(toFunctionTool);
}

export type ParsedCall =
  { ok: true; name: string; args: Record<string, unknown> } | { ok: false; reason: string };

/** Check a tool call from the model against its schema. */
export function parseOperatorCall(name: string, argsJson: string): ParsedCall {
  const found = operatorTools.find((t) => t.name === name);
  if (!found) return { ok: false, reason: `unknown tool "${name}"` };
  let raw: unknown;
  try {
    raw = JSON.parse(argsJson);
  } catch {
    return { ok: false, reason: `${name}: arguments are not valid JSON` };
  }
  const parsed = found.params.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      reason: `${name}: ${issue?.path.join('.') || 'arguments'}: ${issue?.message}`,
    };
  }
  return { ok: true, name, args: parsed.data };
}
