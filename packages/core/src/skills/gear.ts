import type { Attack, Guard, ItemSlot, Snapshot, World } from '@harness/protocol';
import {
  blowsWith,
  casts,
  isFromAfar,
  SHIELD,
  shareTaken,
  usualFoe,
  WEAPON,
  wornAt,
  type Training,
} from '../arms.ts';
import type { Player } from '../player.ts';
import { bagOf, together, type Holdings } from '../recipes.ts';
import { traveller } from '../whereabouts.ts';

/** Metals from worst to best, with the level that they need. */
const metals = [
  ['bronze', 1],
  ['iron', 1],
  ['steel', 5],
  ['black', 10],
  ['mithril', 20],
  ['adamant', 30],
  ['rune', 40],
] as const;
/** The best of these axes or pickaxes that can be used at a level. */
export function bestTool(names: string[], level: number): string | null {
  const metal = (name: string) => metals.findIndex(([m]) => name.toLowerCase().startsWith(m));
  return (
    names
      // From steel on, tools need one level more than weapons.
      .filter((n) => (metals[metal(n)]?.[1] ?? 1) <= Math.max(1, level - 1))
      .sort((a, b) => metal(b) - metal(a))[0] ?? null
  );
}

/** What is made to be worn in fights. Anything else is worn for a reason of its own. */
const PLAIN =
  /^(bronze|iron|steel|black|white|mithril|adamant|rune|dragon|leather|hard ?leather|studded|wooden)\b/i;
/** Tools are no arms, though they can be fought with. */
const TOOL = /pickaxe$| axe$/i;
/** Made for fights from afar, but it is also the best there is against spells. */
const LIGHT = /^(dragonhide|splitbark) |^coif$/i;
const isPlain = (name: string) => (PLAIN.test(name) && !TOOL.test(name)) || LIGHT.test(name);
/** Whether something is worn for a reason that is not known here. */
const isMeant = (name: string, held: string | undefined) =>
  !isPlain(name) || (LIGHT.test(name) && held !== undefined && isFromAfar(held));

/** The places where something is worn for fights, by the numbers that the game gives them. */
const PLACES = {
  ...{ [WEAPON]: 'weapon', [SHIELD]: 'shield', 0: 'head', 4: 'body', 7: 'legs' },
  ...{ 9: 'hands', 10: 'feet' },
} as Record<number, string>;
/** What is worth a line of its own. Gloves and boots hardly matter. */
const ADVISED = [WEAPON, SHIELD, 0, 4, 7];
const GUARDS = ['stabdefence', 'slashdefence', 'crushdefence', 'rangedefence'];

/** Whom to be armed against, and which skill is to be trained on them. */
export interface Against {
  guard: Guard;
  trains?: Training;
  attacks?: Attack[];
}

/** What something is worth where it is worn: what it does to somebody, or what it keeps off. */
function worthOf(world: World, s: Snapshot, name: string | null, slot: number, foe?: Against) {
  if (slot === WEAPON) {
    const blows = blowsWith(world, s, name, foe?.guard ?? usualFoe(s), foe?.trains);
    return (foe ? blows?.perMinute : blows?.worth) ?? 0;
  }
  // Against blows and arrows the same armour is good. Against spells, metal is worse than none.
  if (foe?.attacks && casts(foe.attacks)) {
    return 1 / Math.max(0.01, shareTaken(world, s, foe.attacks, slot, name));
  }
  const bonuses = name === null ? undefined : world.wearables?.[name]?.bonuses;
  return GUARDS.reduce((n, guard) => n + (bonuses?.[guard] ?? 0), 0);
}

/** Whether the character has the levels for something, and has done the quest for it. */
export function mayWear(world: World, s: Snapshot, name: string): boolean {
  const { levels, quest } = world.wearables[name]!;
  return (
    Object.entries(levels).every(([skill, n]) => (s.stats[skill]?.level ?? 1) >= n) &&
    (!quest || (s.quests?.done.includes(quest) ?? false))
  );
}

/**
 * Things in the bag that are better than what is worn in their place, if anything is. What a quest
 * had the character hold, such as a charm, is left where it is, and so is what was put on instead
 * of something that was `passed` over.
 */
export function betterGear(
  world: World | null,
  s: Snapshot,
  meant: ReadonlySet<string> = new Set(),
  passed: ReadonlySet<string> = new Set(),
  foe?: Against,
): ItemSlot[] {
  if (!world?.wearables) return [];
  const all = s.inventory.filter(
    ({ name }) => isPlain(name) && !passed.has(name) && world.wearables[name],
  );
  const held = wornAt(s, WEAPON)?.name;
  const hasShield = [...s.worn, ...all].some((i) => world.wearables[i.name]?.slot === SHIELD);
  return Object.keys(PLACES).flatMap((key) => {
    const slot = Number(key);
    const worn = wornAt(s, slot)?.name ?? null;
    if (worn && meant.has(worn) && (foe || !isPlain(worn))) return [];
    if (worn && LIGHT.test(worn) && isMeant(worn, held)) return [];
    // Which weapon is best against somebody is for whoever chooses the fight.
    const against = slot === WEAPON ? undefined : foe;
    if (slot === WEAPON && worn && isFromAfar(worn)) return [];
    // What takes both hands leaves none for a shield.
    if (slot === SHIELD && held && (world.wearables[held]?.isTwoHanded || /bow$/i.test(held))) {
      return [];
    }
    let best: ItemSlot | null = null;
    let most = worthOf(world, s, worn, slot, against);
    for (const one of all) {
      const it = world.wearables[one.name]!;
      if (it.slot !== slot || !wearOption(one) || !mayWear(world, s, one.name)) continue;
      if (it.isTwoHanded && (held || hasShield)) continue;
      const worth = worthOf(world, s, one.name, slot, against);
      if (worth > most) [best, most] = [one, worth];
    }
    return best ? [best] : [];
  });
}

/** A weapon has to do so much better to be worth the way to it. */
const STEP_UP = 1.05;
/** And armour against spells has to have so much more against them, or any rag would do. */
const LIGHTER = 5;

/** All that is for sale, with the way to it. */
const goodsOf = (world: World, s: Snapshot) =>
  world
    .shops(s.me, traveller(s))
    .flatMap((shop) =>
      shop.sells.map((g) => ({ ...g, name: g.item, at: shop.name, way: shop.way })),
    );

/** What is better in one place than what is worn there. Null if there is nothing to be had. */
export function describePlace(
  world: World,
  s: Snapshot,
  bank: Holdings | null,
  slot: number,
  foe?: Against,
  goods = goodsOf(world, s),
): string | null {
  if (!world.wearables) return null;
  const worn = wornAt(s, slot)?.name ?? null;
  // Something else may be held on purpose, such as a staff, a charm, or a bow for both hands.
  // But in a fight by hand, a staff is only a weapon like others.
  const isOnPurpose =
    worn !== null &&
    (slot === WEAPON
      ? isFromAfar(worn) && !(foe?.trains && world.wearables[worn]?.isStaff)
      : isMeant(worn, wornAt(s, WEAPON)?.name));
  if (isOnPurpose) return null;
  const held = wornAt(s, WEAPON)?.name;
  if (slot === SHIELD && held && world.wearables[held]?.isTwoHanded) return null;
  const now = worthOf(world, s, worn, slot, foe);
  const isCast = slot !== WEAPON && casts(foe?.attacks);
  const magic = (name?: string | null) =>
    (name && world.wearables[name]?.bonuses['magicdefence']) || 0;
  const best = <T extends { name: string }>(all: T[]): T | null => {
    let found: T | null = null;
    let least = slot === WEAPON ? now * STEP_UP : now;
    for (const one of all) {
      const it = world.wearables[one.name];
      if (it?.slot !== slot || it.isTwoHanded) continue;
      if (!isPlain(one.name) || !mayWear(world, s, one.name)) continue;
      if (isCast && magic(one.name) < magic(worn) + LIGHTER) continue;
      const worth = worthOf(world, s, one.name, slot, foe);
      if (worth > least) [found, least] = [one, worth];
    }
    return found;
  };
  const does = (name: string | null) =>
    foe && slot === WEAPON
      ? `, about ${Math.round(worthOf(world, s, name, slot, foe))} damage a minute`
      : isCast
        ? `, ${Math.round(100 * shareTaken(world, s, foe!.attacks!, slot, name))}% of attacks get through`
        : '';
  const has = together(bagOf(s), bank);
  const coins = has['Coins'] ?? 0;
  const own = Object.keys(has).filter((name) => has[name]! > 0);
  const owned = best(own.map((name) => ({ name })));
  const sold = best(goods.filter((g) => g.count > 0 && g.price <= coins));
  // It is only worth its price if it is better than what there is already.
  const isWorth =
    sold &&
    (!owned || worthOf(world, s, sold.name, slot, foe) > worthOf(world, s, owned.name, slot, foe));
  const from = owned && (bank?.[owned.name] ?? 0) > 0 ? 'the bank' : 'BAG with equip';
  const ways = [
    owned && `${owned.name} from ${from}${does(owned.name)}`,
    isWorth &&
      `${sold.name} for ${sold.price} coins at ${sold.at}, ${sold.way} steps away${does(sold.name)}`,
  ].filter(Boolean);
  if (ways.length === 0) return null;
  // What was put on against somebody is worse in general, and better there all the same.
  const other = isWorth ? sold : owned;
  const but = !foe && worn && magic(worn) > magic(other?.name) ? ', better against spells' : '';
  return `${PLACES[slot]} (now ${worn ?? 'none'}${does(worn)}${but}): ${ways.join(', or ')}`;
}

/**
 * What could be worn in place of what is worn, or where nothing is: out of the bank, or from a
 * shop for the coins that there are. Null if there is nothing better to be had. Weapons go by what
 * they do to somebody of the character's own strength, or to who is to be fought.
 */
export function describeGear(
  world: World,
  s: Snapshot,
  bank: Holdings | null,
  foe?: Against,
): string | null {
  const goods = goodsOf(world, s);
  const lines = ADVISED.map((slot) => describePlace(world, s, bank, slot, foe, goods)).filter(
    Boolean,
  );
  return lines.length > 0 ? `GEAR ${lines.join(' · ')}` : null;
}

/** What there is already that keeps somebody's attacks off better than what is worn. */
export function describeArmour(
  world: World,
  s: Snapshot,
  bank: Holdings | null,
  foe: Against,
): string | null {
  const places = ADVISED.filter((slot) => slot !== WEAPON);
  const lines = places.map((slot) => describePlace(world, s, bank, slot, foe, [])).filter(Boolean);
  return lines.length > 0 ? `GEAR ${lines.join(' · ')}` : null;
}

const ARMOUR = /helm|shield|body|legs|skirt|chaps|boots|gloves|gauntlets|hat|robe|cape|cloak/i;

/**
 * What is not at hand of a weapon and body armour of a metal, or better. Weapons of no such metal,
 * such as bows, staffs and dragon daggers, are taken to be somebody's choice.
 */
export function unarmed(s: Snapshot, metal: string, isArms: (item: string) => boolean): string[] {
  const rank = (name: string) => metals.findIndex(([m]) => name.toLowerCase().startsWith(m));
  const least = rank(metal);
  const names = [...s.worn, ...s.inventory].map((i) => i.name).filter(isArms);
  const hasWeapon = names.some((n) => !ARMOUR.test(n) && (rank(n) < 0 || rank(n) >= least));
  const hasBody = names.some((n) => /body/i.test(n) && (/^dragon/i.test(n) || rank(n) >= least));
  return [...(hasWeapon ? [] : ['a weapon']), ...(hasBody ? [] : ['body armour'])];
}

/** A sled is held too, once it is ridden. */
export const wearOption = (slot: ItemSlot) =>
  slot.options.find((o) => /^(wield|wear|equip|hold|ride)$/i.test(o));

/** Things that could not be put on, so as not to try again and again. */
const refused = new WeakMap<Player, Set<string>>();

/** So long after the click a thing is on, or the game does not let it be worn. */
export const WEAR_TICKS = 5;

/** Put on the best that is in the bag, for fights in general or against somebody. */
export async function wearBest(player: Player, foe?: Against): Promise<void> {
  const no = refused.get(player) ?? new Set();
  refused.set(player, no);
  for (;;) {
    // Looked up anew each time, because putting one thing on can move the others.
    const slot = betterGear(player.world, player.now!, player.meant, player.passed, foe).find(
      (i) => !no.has(i.name),
    );
    if (!slot) return;
    const { id, name } = slot;
    const { tick } = player.now!;
    await player.do({ do: 'interact', target: id, option: wearOption(slot)! }, (now) =>
      now.worn.some((i) => i.name === name)
        ? 'Worn.'
        : now.tick >= tick + WEAR_TICKS
          ? 'It is not worn.'
          : null,
    );
    if (!player.now!.worn.some((i) => i.name === name)) no.add(name);
  }
}
