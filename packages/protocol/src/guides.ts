import { z } from 'zod';
import { tabs } from './snapshot.ts';

/**
 * Quest guides (PLAN.md, section 7.2). One file for each quest, written from the game's own
 * scripts and checked against them by `pnpm knowledge`. A guide is a list of steps. The first one
 * whose `when` holds, and whose `done` does not, is the next one.
 */

/** "x,z,level", as everywhere else. */
const spot = z
  .string()
  .regex(/^\d+,\d+,[0-3]$/)
  .transform((text) => {
    const [x, z, level] = text.split(',').map(Number);
    return { x: x!, z: z!, level: level! };
  });

/** Within this many tiles of a place, on its level. */
const around = z.strictObject({ at: spot, within: z.int().min(0).max(100) });
const areas = z.union([around, z.array(around).min(1)]);

/** A straight stretch from one tile to another: "x,z,level - x,z,level". */
const lane = z
  .string()
  .regex(/^\d+,\d+,[0-3] - \d+,\d+,[0-3]$/)
  .transform((text) => {
    const [from, to] = text.split(' - ').map((end) => spot.parse(end));
    return { from: from!, to: to! };
  });
export type Lane = z.infer<typeof lane>;

const amounts = z.record(z.string(), z.int().min(1));

const condition = z.strictObject({
  /** The game's numbers for how far the quest is, as in its journal script. */
  stage: z.union([z.int(), z.array(z.int()).min(1)]).optional(),
  /** Items in the bag or worn. */
  has: amounts.optional(),
  /** Items of which there are none in the bag, nor worn. */
  lacks: z.array(z.string()).optional(),
  /** At least one of these is in the bag, or worn. */
  any: z.array(z.string()).optional(),
  wears: z.array(z.string()).optional(),
  /**
   * There are fewer things to eat in the bag than this, but for what the quest takes. For food
   * that is given on the way, or that is worth a long way back.
   */
  meals_below: z.int().min(1).max(20).optional(),
  /** Somebody of this name is in view who has this option, for those who come and go again. */
  seen: z.strictObject({ npc: z.string(), option: z.string() }).optional(),
  /** In this area, or in one of these. */
  near: areas.optional(),
  /** In none of them. */
  away: areas.optional(),
  /**
   * There is a way from here to each of these places, with what the character has. For finding
   * the way on from wherever a trap or a fall has left it.
   */
  reach: z.array(spot).min(1).optional(),
  /** There is a way to none of these. */
  cut_off: z.array(spot).min(1).optional(),
  /** Steps that this character has done since the quest was last at another stage. */
  after: z.array(z.string()).optional(),
  /** Steps that it has not done since then. */
  before: z.array(z.string()).optional(),
  /**
   * All of these texts have been read or heard since the quest began: a page of a talk, a message
   * or a window that has this in it. For what differs from one player to the next.
   */
  heard: z.array(z.string().min(4)).optional(),
  /** None of these has been. */
  unheard: z.array(z.string().min(4)).optional(),
  /** The page of the quest in the journal has all of these texts in it now. */
  written: z.array(z.string().min(4)).optional(),
  /** It has none of these. For parts of a stage that can be done in any order. */
  unwritten: z.array(z.string().min(4)).optional(),
  /** Fewer meals in the bag than this, while the bank has more, for going out to get them. */
  meals: z.int().min(1).max(20).optional(),
  /**
   * Whether the food that came along is eaten up. For the way out to where there is more. Whoever
   * has none in the bank either, or plays without any, does not count as hungry.
   */
  hungry: z.boolean().optional(),
});
export type Condition = z.infer<typeof condition>;

const actions = {
  /** Talk to a character. */
  talk: z.string(),
  /** Choose an option of a character, of scenery, or of something in the bag. */
  interact: z.string(),
  /**
   * Use something from the bag on a character, on scenery, or on something else in the bag. The
   * name may leave out what is in brackets, as in "Scorpion cage (empty)", if any of them will do.
   */
  use: z.string(),
  /** Pick something up from the ground. It is waited for if it is not there. */
  take: z.string(),
  /** Fight until as many of these are dead, or until what is wanted has been picked up. */
  kill: z.string(),
  /** Buy as many as `done` asks for, or one, at the shop nearest to `at`. */
  buy: z.string(),
  /**
   * Drive an animal to the tile `to`, by an `option` that sends it one step away from whoever
   * chooses it. There it is driven once more, for what the game does with it then.
   */
  drive: z.string(),
  /**
   * Go where something in the bag says, whose `option` names a direction, until it names none any
   * more. For what is somewhere else for each player, and may go away again. With `on`: the
   * creature so called that is in view on that side is what it means, and is gone after.
   */
  seek: z.string(),
  /** Make something from what is in the bag, at the nearest place for it. */
  make: z.string(),
  /** Press a button in the open window: by its text, or by its number if it shows none. */
  press: z.union([z.string(), z.int()]),
  /** Type a number when the game asks for one, such as how much to bet. */
  enter: z.int().min(0),
  /** Put the tiles of a sliding puzzle in order: the name that they have before their number. */
  slide: z.string(),
  /** Cast a spell, on what `on` says if it needs that. */
  cast: z.string(),
  /** Take off something that is worn, or everything: `arms: back` puts that on again. */
  remove: z.union([z.string(), z.literal(true)]),
  /** Go somewhere, for the way itself. */
  go: z.literal(true),
  /** Wear something from the bag. */
  wear: z.string(),
  /** Only the owner can do this: plain instructions for a person. */
  owner: z.string(),
};

const doing = z
  .strictObject({
    ...Object.fromEntries(Object.entries(actions).map(([k, v]) => [k, v.optional()])),
  } as { [K in keyof typeof actions]: z.ZodOptional<(typeof actions)[K]> })
  .extend({
    /** With `press`: the button is not in a window but in this tab, such as an emote. */
    tab: z.enum(tabs).optional(),
    /** What to choose from the menu, with `interact` and `drive`. */
    option: z.string().optional(),
    /** What to use or cast it on. */
    on: z.string().optional(),
    /**
     * How to fight, with `kill`: with a bow, which is put away again afterwards, or with these
     * spells, the next one as soon as one has hit. With `cast`: with the first of these spells for
     * which the level and the runes are there. `turns` is for those who are only hurt by one thing
     * at a time: once the game has said such a text, these spells are cast in place of the ones
     * before, or none if the list is empty. Without `by`, and when the runes are used up, with what
     * is in the hand.
     */
    by: z
      .union([
        z.strictObject({ bow: z.string(), arrows: z.string() }),
        z.array(z.string()).min(1),
        z.strictObject({
          cast: z.array(z.string()).min(1),
          turns: z.record(z.string(), z.array(z.string())).optional(),
        }),
      ])
      .optional(),
    /**
     * With `kill` and `by`: the tiles to fight from, where the enemy gets stuck behind something
     * and cannot get at the character. The first is used for as long as it is safe.
     * `packages/knowledge/safe-spots.ts` lists them.
     */
    from: z.union([spot.transform((s) => [s]), z.array(spot).min(1)]).optional(),
    /**
     * With `kill`: a prayer that is on for as long as the fight lasts, such as `Protect from Melee`.
     * Of several, the next one is tried when somebody hurts the character in spite of the first.
     * Without the level or any points, the fight goes on without it.
     */
    pray: z.union([z.string().transform((s) => [s]), z.array(z.string()).min(1)]).optional(),
    /**
     * With `kill`, by hand: strike and step back out of reach before the enemy strikes, over and
     * over, so that it never does. The tiles to step back to, one dash from it: for whoever never
     * leaves its tile, two tiles away; for all others, where it gets stuck behind something.
     */
    flinch: z.union([spot.transform((s) => [s]), z.array(spot).min(1)]).optional(),
    /** With `kill`: the tile to wait on while whoever is fought there is gone or cannot be hit. */
    refuge: spot.optional(),
    /** What to pick up, with `kill`. */
    loot: z.array(z.string()).optional(),
    /** With `kill`: only those of this combat level, where others have the same name. */
    level: z.int().min(1).optional(),
    /**
     * With `kill`: the game wants the character to lose, who comes to no harm by it. Nothing is
     * eaten, and nobody runs away.
     */
    lose: z.literal(true).optional(),
    /** Where it is. Without it, whoever or whatever has the name and is nearest. */
    at: spot.optional(),
    /** Where to drive it. */
    to: spot.optional(),
    /** How near to it to go first. */
    within: z.int().min(0).max(20).optional(),
    /** Whoever or whatever stands on exactly this tile, for things of the same name. */
    exact: z.literal(true).optional(),
    /**
     * What lies behind the door that this opens. If there is a way there already, nothing is done,
     * so a step may begin on either side of it.
     */
    into: spot.optional(),
    /** What to say when asked, as the game words it. With `kill`: who asks when it is beaten. */
    choose: z.array(z.string()).optional(),
    /**
     * Answers of which one is for whoever plays to give, such as which skill to train as a reward.
     * The talk stops there, and goes on once it is given.
     */
    decide: z.array(z.string()).min(2).optional(),
    /**
     * Begin so many ticks after this character has started to move, where its blows come to a beat
     * and there is time to slip through between them. If it stands still for long, begin anyway.
     */
    beat: z.strictObject({ of: z.string(), after: z.int().min(0).max(20) }).optional(),
    /**
     * With `go`: set out only once none of these characters can come so near on the way, however
     * they walk. For short stretches from one hiding place to the next. On rounds that leave no
     * such moment: as soon as one of them has walked from the one place straight to the other. Or
     * else slip past all who have this name, go rounds, and only see so many tiles `ahead`.
     */
    unseen: z
      .strictObject({
        by: z.union([z.string(), z.array(z.string()).min(1)]).transform((by) => [by].flat()),
        within: z.int().min(1).max(10).optional(),
        past: lane.optional(),
        ahead: z.int().min(1).max(5).optional(),
      })
      .refine((u) => [u.within, u.past, u.ahead].filter((how) => how !== undefined).length === 1, {
        error: 'It takes one of `within`, `past` and `ahead`.',
      })
      .optional(),
    /**
     * With `go`: over ground that gives way everywhere but on one lane, another one for each
     * player. For each stretch, all lanes that it could be. What has held or given way is
     * remembered.
     */
    feel: z.array(z.array(lane).min(2)).min(1).optional(),
    /**
     * Do it again until the game says this, as with a lever that goes up and down. With `kill`: the
     * fight goes on until then, no matter how many are dead.
     */
    says: z.string().min(4).optional(),
    /**
     * The least run energy to begin it with, for ways that only a runner makes in time. The
     * character rests until then, and turns running on.
     */
    rested: z.int().min(1).max(90).optional(),
    /** It may be that there is nothing to do, such as opening a door that stands open. */
    maybe: z.literal(true).optional(),
    /**
     * Only do it if the window that was looked at last had these pictures in it: the numbers of
     * the parts that show them, and those of the pictures. For levers that differ from one player
     * to the next, and a plan that shows how they stand.
     */
    shown: z.record(z.string().regex(/^\d+$/), z.int()).optional(),
    /**
     * The game goes on by itself for this many ticks after it. With `go`: get there and stay
     * so long, whatever attacks, or until something has carried the character off. With `press` and
     * `times`: from one press to the next, exactly.
     */
    wait: z.int().min(1).max(200).optional(),
    /**
     * Do it this often. Without it, a step that is to bring something is done again until there
     * is enough of it. It ends as soon as the step is done by what it has brought, or by what
     * was heard, or once there is a way to what `into` says.
     */
    times: z.int().min(2).max(100).optional(),
    /**
     * Stop, and do it not once more, as soon as the game says one of these. What was heard of them
     * before counts no longer, so another step can ask whether it was heard this time.
     */
    until: z.array(z.string().min(4)).min(1).optional(),
  })
  .refine((d) => !d.from || (d.kill !== undefined && d.by !== undefined), {
    error: '`from` only goes with `kill` and `by`.',
  })
  .refine((d) => !d.refuge || d.kill !== undefined, { error: '`refuge` only goes with `kill`.' })
  .refine((d) => !d.flinch || (d.kill !== undefined && !d.by), {
    error: '`flinch` only goes with `kill`, and without `by`.',
  })
  .refine((d) => !d.pray || d.kill !== undefined, { error: '`pray` only goes with `kill`.' })
  .refine((d) => Object.keys(actions).filter((k) => k in d).length === 1, {
    error: `Exactly one of ${Object.keys(actions).join(', ')} is needed.`,
  });
export type Doing = z.infer<typeof doing>;

const step = z
  .strictObject({
    id: z.string().regex(/^[a-z\d_]+$/),
    /** For the owner and the model, when it is not plain from the rest. */
    note: z.string().optional(),
    when: condition,
    /**
     * Something attacks there, so food is taken along. Steps with a fight always take some. Far:
     * nobody comes back from there for more, so the bag is filled up with it first. Endure: nobody
     * is hit back or run away from while there is food, as that would only take longer.
     */
    danger: z.union([z.literal(true), z.literal('far'), z.literal('endure')]).optional(),
    /**
     * With fewer meals than this, food is fetched first: after it, no bank is in reach for long.
     * None: it is not fetched for this step, unless the character is hurt, has nothing left to eat
     * and can come back from the bank.
     */
    meals: z.int().min(0).max(20).optional(),
    /**
     * It hurts so fast that there is no time to eat, so that is done before, if none is wasted, and
     * the character runs with what energy it has. A place is where nothing hurts: it goes back
     * there to eat, or to wait for health if there is no food left, and then tries again.
     */
    rested: z.union([z.literal(true), spot]).optional(),
    /**
     * Only what the step itself takes comes along, with food and tools. The rest waits in the bank,
     * safe from death. A number is the most that all of it may weigh, in kilograms: whoever carries
     * more than that puts food and tools away as well.
     */
    light: z.union([z.literal(true), z.number()]).optional(),
    /**
     * Weapons and armour. None: they go to the bank first, since nobody gets there with them. Back:
     * what went there, or into the bag for the sake of the guide, is worn again.
     */
    arms: z.enum(['none', 'back']).optional(),
    /**
     * Nobody gets there with most other things either, such as runes and tools. All but food and
     * what quests give goes to the bank first, and what later steps take is fetched after it.
     * Later: what this step and those after it take stays in the bank until now, so that there is
     * more room for food before.
     */
    bag: z.enum(['none', 'later']).optional(),
    /** So many slots of the bag have to be free, as for a reward. Food makes way for it. */
    room: z.int().min(1).max(20).optional(),
    /** Luck decides whether it works, so it may fail this often in a row before it is given up. */
    tries: z.int().min(3).max(50).optional(),
    /**
     * Luck decides which of its parts does it, such as one chest of many. It ends as soon as the
     * step is done, and goes through them again until it is.
     */
    any: z.literal(true).optional(),
    /** What has to be in the bag for it. The bank is asked for what is missing. */
    needs: amounts.optional(),
    /** What helps with it. It is taken along if the bank has it, and done without if not. */
    wants: amounts.optional(),
    /** One thing, or several that only make sense in one go, such as a riddle of levers. */
    do: z.union([doing.transform((d) => [d]), z.array(doing).min(1)]),
    /** Without it, the step is done once `when` no longer holds. */
    done: condition.optional(),
    /** Once it is done, these texts count as not heard, because what they say is no longer so. */
    forget: z.array(z.string()).optional(),
  })
  .refine((s) => s.do.length <= 3 || s.note !== undefined, {
    error: 'A step of so many parts needs a note.',
  });
export type GuideStep = z.infer<typeof step>;

export const guideSchema = z.strictObject({
  /** The quest's key in the scripts. The file has the same name. */
  id: z.string(),
  name: z.string(),
  requires: z.strictObject({
    quests: z.array(z.string()).default([]),
    skills: z.record(z.string(), z.int().min(2).max(99)).default({}),
    quest_points: z.int().default(0),
    /** A combat level at which its fights go well, from their strength, in what shops sell for it. */
    combat: z.int().min(3).max(126).default(3),
    /** The same for whoever has the skills for the spells, arrows or prayers that its steps name. */
    skilled: z
      .strictObject({
        combat: z.int().min(3).max(126),
        skills: z.partialRecord(z.enum(['magic', 'ranged', 'prayer']), z.int().min(1).max(99)),
      })
      .optional(),
    /** Hitpoints that each meal should heal, where one bag of food has to last for long. */
    food: z.int().min(3).max(20).optional(),
    /** The metal of weapon, shield and full armour with which its fights go well. */
    gear: z.enum(['Steel', 'Mithril', 'Adamant', 'Rune']).optional(),
    /** Skills that it can be done without, and the levels at which its traps and climbs go well. */
    advised: z.record(z.string(), z.int().min(2).max(99)).default({}),
  }),
  /** Free players can do it. */
  free: z.boolean().default(false),
  /** About how long it takes, with everything at hand. */
  minutes: z.int().min(1),
  /** What to be careful of. */
  risks: z.string().default('none'),
  /** What to bring, and how it is come by. */
  items: z
    .array(
      z.strictObject({
        item: z.string(),
        count: z.int().min(1),
        how: z.string(),
        /** It stays in the bank until a step takes it: until then the bag has no room for it. */
        later: z.literal(true).optional(),
      }),
    )
    .default([]),
  /** What the game gives nobody a second time, and how it was come by. Steps need it. */
  once: z.record(z.string(), z.string()).default({}),
  /** What it leaves behind that is good for nothing once it is done, and may be thrown away. */
  spent: z.array(z.string()).default([]),
  /** Stages that nobody needs a step for, and why. */
  skips: z.record(z.string(), z.string()).default({}),
  steps: z.array(step).min(1),
});
export type Guide = z.infer<typeof guideSchema>;
