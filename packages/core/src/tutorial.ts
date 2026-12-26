import type { Action, Entity, ItemSlot, Snapshot, Tile } from '@harness/protocol';

/** The game variable that the walk and run buttons set. */
const RUN = 173;

const distance = (a: Tile, b: Tile) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));
const nameIs = (name: string) => (thing: { name: string }) =>
  thing.name.toLowerCase() === name.toLowerCase();

/** One look at the game and what to do about it. `wait` means that something is under way. */
export type Step = { act: Action; why: string } | 'wait' | 'finished' | { stuck: string };

type Rule = (s: Snapshot) => Step;

const item = (s: Snapshot, name: string): ItemSlot | undefined => s.inventory.find(nameIs(name));

function interact(target: Entity | ItemSlot, wanted: RegExp, why: string): Step {
  const option = target.options.find((o) => wanted.test(o));
  if (!option) return { stuck: `${target.name} has no such option (${target.options.join(', ')})` };
  return { act: { do: 'interact', target: target.id, option }, why };
}

const walk = ({ x, z }: Tile, why: string): Step => ({ act: { do: 'walk', x, z }, why });

/** Walk towards a place, in stretches that stay inside the loaded area. */
function approach(s: Snapshot, to: Tile, why: string): Step {
  const far = distance(s.me, to);
  if (far <= 25) return walk(to, why);
  const part = 25 / far;
  return walk(
    {
      x: Math.round(s.me.x + (to.x - s.me.x) * part),
      z: Math.round(s.me.z + (to.z - s.me.z) * part),
    },
    why,
  );
}

/** A closed door or gate near something that cannot be reached. */
function wayIn(s: Snapshot, to: Tile): Step | null {
  const door = s.scenery
    .filter((l) => l.steps !== null && l.options.includes('Open') && distance(l, to) <= 12)
    .sort((a, b) => distance(a, to) - distance(b, to))[0];
  return door ? interact(door, /^open$/i, `Open the ${door.name.toLowerCase()} on the way`) : null;
}

/** A door this far from something may still lead to it. */
const DOOR_AWAY = 8;

/** The door to try when the way to a place is closed. */
export function doorTowards(s: Snapshot, to: Tile): Extract<Step, { act: Action }> | null {
  // Nearness to the goal counts double, or the door just used would win for being close by.
  const cost = (l: Entity) => 2 * distance(l, to) + l.steps!;
  // One that is farther off than the character itself is hardly on the way.
  const most = Math.max(DOOR_AWAY, distance(s.me, to));
  const [door] = s.scenery
    .filter((l) => l.steps !== null && l.options.includes('Open') && distance(l, to) <= most)
    .sort((a, b) => cost(a) - cost(b));
  return door
    ? {
        act: { do: 'interact', target: door.id, option: 'Open' },
        why: `Open the ${door.name.toLowerCase()} on the way`,
      }
    : null;
}

/** Talk to an instructor. `at` is where they stand, for when they are out of view. */
const talk =
  (name: string, at: Tile): Rule =>
  (s) => {
    const npc = s.npcs.find(nameIs(name));
    if (!npc) return approach(s, at, `Go to the ${name}`);
    if (npc.steps === null) {
      return wayIn(s, npc) ?? { stuck: `There is no way to the ${name}` };
    }
    return interact(npc, /^talk-to$/i, `Talk to the ${name}`);
  };

/** Use the scenery that the yellow arrow points at. */
const pointedAt =
  (wanted: RegExp, fallback: Tile, radius = 2): Rule =>
  (s) => {
    const at = s.hint && 'x' in s.hint ? s.hint : fallback;
    const [found] = s.scenery
      .filter((l) => distance(l, at) <= radius && l.options.some((o) => wanted.test(o)))
      .sort((a, b) => distance(a, at) - distance(b, at));
    if (!found) return approach(s, at, 'Follow the arrow');
    const door = found.steps === null ? doorTowards(s, at) : null;
    return door ?? interact(found, wanted, `Use the ${found.name.toLowerCase()} at the arrow`);
  };

const use = (what: ItemSlot, on: { id: string; name: string }): Step => ({
  act: { do: 'use', item: what.id, target: on.id },
  why: `Use ${what.name} on ${on.name}`,
});

const nearest = (s: Snapshot, name: string) =>
  s.scenery.find((l) => nameIs(name)(l) && l.steps !== null);

const survivalExpert = talk('Survival Expert', { x: 3103, z: 3095 });
const chef = talk('Master Chef', { x: 3076, z: 3083 });
const questGuide = talk('Quest Guide', { x: 3084, z: 3124 });
const miner = talk('Mining Instructor', { x: 3079, z: 9505 });
const fighter = talk('Combat Instructor', { x: 3107, z: 9510 });
const adviser = talk('Financial Advisor', { x: 3128, z: 3124 });
const monk = talk('Brother Brace', { x: 3125, z: 3106 });
const mage = talk('Magic Instructor', { x: 3141, z: 3089 });

const chop: Rule = (s) => {
  const tree = s.scenery.find(
    (l) => l.name === 'Tree' && l.steps !== null && l.options.includes('Chop down'),
  );
  if (!item(s, 'Bronze axe')) return survivalExpert(s);
  return tree
    ? interact(tree, /^chop down$/i, 'Cut down a tree')
    : approach(s, { x: 3103, z: 3095 }, 'Go to the trees');
};

const light: Rule = (s) => {
  const logs = item(s, 'Logs');
  const tinderbox = item(s, 'Tinderbox');
  if (!tinderbox) return survivalExpert(s);
  if (!logs) return chop(s);
  if (s.messages.slice(-2).some((m) => /can't light a fire here/i.test(m.text))) {
    const spot = nearbyFreeTile(s);
    if (spot) return walk(spot, 'Find a place for a fire');
  }
  return use(tinderbox, logs);
};

/** A tile a few steps off, away from scenery. */
function nearbyFreeTile(s: Snapshot): Tile | null {
  const taken = (t: Tile) => s.scenery.some((l) => l.x === t.x && l.z === t.z);
  for (const [dx, dz] of [
    [0, -3],
    [3, 0],
    [-3, 0],
    [0, 3],
    [2, 2],
  ] as const) {
    const tile = { x: s.me.x + dx + (s.tick % 2), z: s.me.z + dz };
    if (!taken(tile)) return tile;
  }
  return null;
}

const fish: Rule = (s) => {
  if (!item(s, 'Small fishing net')) return survivalExpert(s);
  const spot = s.npcs.find((n) => n.name === 'Fishing spot' && n.steps !== null);
  return spot
    ? interact(spot, /^net$/i, 'Catch shrimps')
    : approach(s, { x: 3101, z: 3092 }, 'Go to the pond');
};

const cook: Rule = (s) => {
  const shrimps = item(s, 'Raw shrimps');
  if (!shrimps) return fish(s);
  const fire = nearest(s, 'Fire');
  return fire ? use(shrimps, fire) : light(s);
};

const dough: Rule = (s) => {
  const water = item(s, 'Bucket of water');
  const flour = item(s, 'Pot of flour');
  return water && flour ? use(water, flour) : chef(s);
};

const bake: Rule = (s) => {
  const raw = item(s, 'Bread dough');
  if (!raw) return dough(s);
  const range = nearest(s, 'Range');
  return range ? use(raw, range) : approach(s, { x: 3075, z: 3081 }, 'Go to the range');
};

const run: Rule = (s) => {
  if (s.tab !== 'controls') return { act: { do: 'tab', tab: 'controls' }, why: 'Open controls' };
  const button = s.side?.buttons.find((b) => b.sets?.variable === RUN && b.sets.value === 1);
  if (!button) return { stuck: 'The run button was not found' };
  return { act: { do: 'press', component: button.component }, why: 'Turn run on' };
};

const smelt: Rule = (s) => {
  const ore = item(s, 'Tin ore');
  if (!ore || !item(s, 'Copper ore')) {
    const [missing, at] = ore
      ? (['copper', { x: 3086, z: 9501 }] as const)
      : (['tin', { x: 3076, z: 9504 }] as const);
    const rock = s.scenery
      .filter((l) => l.options.includes('Mine') && l.steps !== null)
      .sort((a, b) => distance(a, at) - distance(b, at))[0];
    return rock
      ? interact(rock, /^mine$/i, `Mine ${missing}`)
      : approach(s, at, `Go to ${missing}`);
  }
  const furnace = nearest(s, 'Furnace');
  return furnace ? use(ore, furnace) : approach(s, { x: 3079, z: 9498 }, 'Go to the furnace');
};

const smith: Rule = (s) => {
  const dagger = s.window?.items.find(nameIs('Bronze dagger'));
  if (dagger) return interact(dagger, /^make(?: 1)?$/i, 'Make a dagger');
  const bar = item(s, 'Bronze bar');
  if (!bar) return smelt(s);
  if (!item(s, 'Hammer')) return miner(s);
  const anvil = nearest(s, 'Anvil');
  return anvil ? use(bar, anvil) : approach(s, { x: 3083, z: 9499 }, 'Go to the anvil');
};

const wear =
  (...names: string[]): Rule =>
  (s) => {
    const next = names.map((name) => item(s, name)).find((i) => i !== undefined);
    return next ? interact(next, /^(wield|wear|equip)$/i, `Equip the ${next.name}`) : fighter(s);
  };

/** Whether the character is already busy with a rat. */
const fighting = (s: Snapshot) => {
  const mine = s.npcs.find((n) => n.name === 'Giant rat' && n.id === s.me.target);
  return !!mine && mine.health !== 0 && (mine.health !== null || s.me.animating);
};

const freeRats = (s: Snapshot) =>
  s.npcs.filter((n) => n.name === 'Giant rat' && n.health !== 0 && n.target !== 'other');

const attackRat: Rule = (s) => {
  if (fighting(s)) return 'wait';
  // A rat already fighting this character comes first.
  const free = freeRats(s).sort((a, b) => Number(b.target === 'me') - Number(a.target === 'me'));
  const rat = free.find((r) => r.steps !== null);
  if (rat) return interact(rat, /^attack$/i, 'Attack a rat');
  const gate = free[0] ? wayIn(s, free[0]) : null;
  return gate ?? approach(s, { x: 3110, z: 9518 }, 'Go to the rats');
};

/** Outside the rats' pen, by the railings. Arrows pass over those, but not over the rocks. */
const RAILINGS = { x: 3108, z: 9512 };
const BOW_RANGE = 7;

const range: Rule = (s) => {
  if (item(s, 'Shortbow') || item(s, 'Bronze arrow')) return wear('Shortbow', 'Bronze arrow')(s);
  if (!s.worn.some(nameIs('Bronze arrow'))) return fighter(s);
  if (fighting(s)) return 'wait';
  if (distance(s.me, RAILINGS) > 2) return approach(s, RAILINGS, 'Go to the railings');
  // One that was tried without result comes last: something may be in the way.
  const [rat] = freeRats(s)
    .filter((r) => distance(r, s.me) <= BOW_RANGE)
    .sort(
      (a, b) =>
        Number(a.id === s.me.target) - Number(b.id === s.me.target) ||
        distance(a, s.me) - distance(b, s.me),
    );
  return rat ? interact(rat, /^attack$/i, 'Shoot a rat') : 'wait';
};

const strike: Rule = (s) => {
  if (!item(s, 'Air rune') || !item(s, 'Mind rune')) return mage(s);
  const chicken = s.npcs.find((n) => n.name === 'Chicken' && n.health !== 0);
  if (!chicken || distance(chicken, s.me) > 8) {
    return approach(s, { x: 3139, z: 3091 }, 'Go to the chickens');
  }
  return {
    act: { do: 'cast', spell: 'Wind Strike', target: chicken.id },
    why: 'Cast Wind Strike on a chicken',
  };
};

const door = (x: number, z: number) => pointedAt(/^open$/i, { x, z });
const ladder = (x: number, z: number) => pointedAt(/^climb/i, { x, z });

/**
 * What each instruction asks for. The game shows the title and the last part of the text,
 * so both are searched. The first match counts.
 */
const rules: [RegExp, Rule][] = [
  [/^Please wait/, () => 'wait'],
  [/^(Getting started|Player controls)/, talk('RuneScape Guide', { x: 3093, z: 3107 })],
  [/^Interacting with scenery/, door(3098, 3107)],
  [/^Moving around/, survivalExpert],
  [/^Cut down a tree/, chop],
  [/^Building a fire/, light],
  [/^These are your stats/, survivalExpert],
  [/^Catch some Shrimp/, fish],
  [/^(Cooking|Burning) your shrimp/, cook],
  [/just cooked your first/, door(3089, 3092)],
  [/Talk to the chef/, chef],
  [/^Find your next instructor/, door(3078, 3084)],
  [/^Making dough/, dough],
  [/Cooking dough|give you more ingredients/, bake],
  [/^The Music Player/, door(3072, 3090)],
  // The server does not always send the "Running" page once the tab is open, so the page
  // that asks for the tab stays.
  [/^Running|^It's only a short distance/, run],
  [/^Run to the next guide/, door(3086, 3126)],
  [/Quest Guide|Your Quest journal|all about quests|again for an explanation/, questGuide],
  [/enter some caves|ladder to go down|the next area\.$/, ladder(3088, 3119)],
  [/^Mining and smithing/, miner],
  [
    /^Prospecting|^It's (copper|tin).*(try prospecting|ones next)/,
    pointedAt(/^prospect/i, { x: 3076, z: 9504 }),
  ],
  [/^It's (copper|tin)/, miner],
  [/^Mining\./, pointedAt(/^mine$/i, { x: 3076, z: 9504 })],
  [/^Smelting/, smelt],
  [/^You've made a bronze bar/, miner],
  [/^Smithing a dagger/, smith],
  [/^You've finished this area/, door(3094, 9502)],
  [/^Combat\./, fighter],
  [/^This is your worn inventory/, wear('Bronze dagger')],
  [/^You're now holding your dagger/, fighter],
  [/^Unequipping items/, wear('Bronze sword', 'Wooden shield')],
  [/^This is your Combat interface/, door(3111, 9518)],
  [/^(Attacking|Sit back and watch)/, attackRat],
  [/made your first kill/, fighter],
  [/^Rat ranging/, range],
  [/^Moving on\.|completed the tasks here/, ladder(3111, 9526)],
  [/^Banking/, pointedAt(/^use$/i, { x: 3122, z: 3124 })],
  [/^This is your bank box/, door(3124, 3124)],
  [/^Financial advice/, adviser],
  [/Continue through the next door/, door(3129, 3124)],
  [
    /all about prayer|Follow the path to the chapel|Talk with Brother Brace|^This is your ignore list/,
    monk,
  ],
  [/almost finished on tutorial island|path leading to your last/, door(3122, 3102)],
  [/^Your final instructor!/, mage],
  [/^Cast Wind Strike/, strike],
  [/almost completed the tutorial/, mage],
];

/** Answer the game's questions so that the whole tutorial is played. */
function choose(s: Snapshot, choices: string[]): Step {
  const about = `${s.tutorial?.title} ${s.tutorial?.text}`;
  const agree = /^Banking|bank box|almost completed the tutorial/.test(about);
  const wanted = agree ? /^yes/i : /^no\b|no thanks|ready to move on/i;
  const found = choices.findIndex((c) => wanted.test(c));
  const option = (found === -1 ? choices.length - 1 : found) + 1;
  return { act: { do: 'choose', option }, why: `Answer "${choices[option - 1]}"` };
}

/** Whether the character is on Tutorial Island. The areas are the ones the server uses. */
export function onTutorialIsland({ me }: Snapshot): boolean {
  const above = me.x >= 3053 && me.x <= 3156 && me.z >= 3056 && me.z <= 3136;
  const below = me.x >= 3072 && me.x <= 3118 && me.z >= 9492 && me.z <= 9535;
  return above || below;
}

/** The next thing to do on Tutorial Island. Looks only at the current state, so it can resume. */
export function tutorialStep(s: Snapshot): Step {
  if (s.dialogue?.canContinue) return { act: { do: 'continue' }, why: 'Read on' };
  if (s.dialogue && s.dialogue.choices.length > 0) return choose(s, s.dialogue.choices);
  if (s.dialogue) return 'wait';
  if (!onTutorialIsland(s) && !s.tutorial) return 'finished';
  if (s.window?.design) {
    const button = s.window.buttons.find((b) => /^accept$/i.test(b.text));
    if (!button) return { stuck: 'The Accept button was not found' };
    return { act: { do: 'press', component: button.component }, why: 'Accept the looks' };
  }
  if (s.flashingTab) {
    return { act: { do: 'tab', tab: s.flashingTab }, why: `Open the ${s.flashingTab} tab` };
  }
  if (!s.tutorial) return 'wait';
  const about = `${s.tutorial.title} ${s.tutorial.text}`.trim();
  if (s.window && !/^Smithing a dagger/.test(about)) {
    return { act: { do: 'close' }, why: 'Close the window' };
  }
  const rule = rules.find(([text]) => text.test(about));
  return rule ? rule[1](s) : { stuck: `Unknown instruction: ${about}` };
}
