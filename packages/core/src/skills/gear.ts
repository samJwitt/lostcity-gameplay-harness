import type { ItemSlot, Snapshot, World } from '@harness/protocol';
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
/** What is worn in each place, for fighting hand to hand. Later kinds are better. */
const kinds = {
  weapon: [/ dagger$/i, / mace$/i, / (short )?sword$/i, / (longsword|long sword)$/i, / scimitar$/i],
  shield: [/^wooden shield$/i, / sq shield$/i, / kite ?shield$/i],
  head: [/ med helm$/i, / full helm$/i],
  body: [/^leather body$/i, / chainbody$/i, / platebody$/i],
  legs: [/^leather chaps$/i, / plateskirt$/i, / platelegs$/i],
  hands: [/^leather gloves$/i],
  feet: [/^leather boots$/i],
} as const;
type Place = keyof typeof kinds;
/** The numbers that the game gives these places, as in the id of a worn thing. */
const slots: Record<Place, number> = {
  ...{ weapon: 3, shield: 5, head: 0, body: 4, legs: 7, hands: 9, feet: 10 },
};

function rate(name: string): { place: Place; worth: number; level: number } | null {
  for (const [place, all] of Object.entries(kinds) as [Place, readonly RegExp[]][]) {
    const kind = all.findIndex((k) => k.test(name));
    if (kind === -1) continue;
    const metal = metals.findIndex(([m]) => name.toLowerCase().startsWith(m));
    return { place, worth: (metal + 1) * 10 + kind, level: metals[metal]?.[1] ?? 1 };
  }
  return null;
}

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

/** What is held to fight from afar is held on purpose, whatever blade is in the bag. */
export const isFromAfar = (name: string) =>
  /bow$|staff$|^staff of |(dart|knife|javelin|thrownaxe)( ?\(p\))?$/i.test(name);

/**
 * Things in the bag that are better than what is worn in their place, if anything is. What a quest
 * had the character hold, such as a charm, is left where it is.
 */
export function betterGear(s: Snapshot, meant: ReadonlySet<string> = new Set()): ItemSlot[] {
  const isKept = ({ name }: ItemSlot) => (meant.has(name) && !rate(name)) || isFromAfar(name);
  const taken = new Set(s.worn.filter(isKept).map((i) => i.id));
  // A bow takes both hands.
  if (s.worn.some((i) => /bow$/i.test(i.name))) taken.add(`w${slots.shield}`);
  const worn = s.worn.flatMap((i) => rate(i.name) ?? []);
  const best = new Map<Place, { slot: ItemSlot; worth: number }>();
  for (const slot of s.inventory) {
    const rated = rate(slot.name);
    if (!rated || !wearOption(slot)) continue;
    const { place, worth, level } = rated;
    if (taken.has(`w${slots[place]}`)) continue;
    const skill = place === 'weapon' ? 'attack' : 'defence';
    if (level > (s.stats[skill]?.level ?? 1)) continue;
    const others = [...worn.filter((w) => w.place === place), best.get(place)];
    if (others.every((other) => !other || other.worth < worth)) best.set(place, { slot, worth });
  }
  return [...best.values()].map((b) => b.slot);
}

/** What is worth a line of its own. Gloves and boots hardly matter. */
const advised: Place[] = ['weapon', 'shield', 'head', 'body', 'legs'];
/** With two hands on the sword there is none for a shield, and a dagger is no step up. */
const POOR = /2h sword$|two-handed sword$| dagger$/i;
/** What only those may wear who have done a quest. */
const EARNED = { item: /^rune platebody$/i, quest: 'Dragon Slayer' };

/**
 * What could be worn in place of what is worn, or where nothing is: out of the bank, or from a
 * shop for the coins that there are. Null if there is nothing better to be had.
 */
export function describeGear(world: World, s: Snapshot, bank: Holdings | null): string | null {
  const has = together(bagOf(s), bank);
  const coins = has['Coins'] ?? 0;
  const canWear = (name: string, { place, level }: { place: Place; level: number }) =>
    level <= (s.stats[place === 'weapon' ? 'attack' : 'defence']?.level ?? 1) &&
    !POOR.test(name) &&
    (!EARNED.item.test(name) || (s.quests?.done.includes(EARNED.quest) ?? false));
  const own = Object.keys(has).filter((name) => has[name]! > 0);
  const goods = world
    .shops(s.me, traveller(s))
    .flatMap((shop) =>
      shop.sells.map((g) => ({ ...g, name: g.item, at: shop.name, way: shop.way })),
    )
    .filter((g) => g.count > 0 && g.price <= coins);
  const lines = advised.flatMap((place) => {
    const worn = s.worn.find((i) => rate(i.name)?.place === place);
    // Something else may be held on purpose, such as a staff or a bow.
    if (!worn && s.worn.some((i) => i.id === `w${slots[place]}`)) return [];
    let least = worn ? rate(worn.name)!.worth : 0;
    const best = <T extends { name: string }>(all: T[]): T | null => {
      let found: T | null = null;
      for (const one of all) {
        const rated = rate(one.name);
        if (rated?.place !== place || rated.worth <= least || !canWear(one.name, rated)) continue;
        [found, least] = [one, rated.worth];
      }
      return found;
    };
    const owned = best(own.map((name) => ({ name })));
    const sold = best(goods);
    const ways = [
      owned && `${owned.name} from ${(bank?.[owned.name] ?? 0) > 0 ? 'the bank' : 'BAG'}`,
      sold && `${sold.name} for ${sold.price} coins at ${sold.at}, ${sold.way} steps away`,
    ].filter(Boolean);
    return ways.length > 0 ? [`${place} (now ${worn?.name ?? 'none'}): ${ways.join(', or ')}`] : [];
  });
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

/** Put on the best that is in the bag. */
export async function wearBest(player: Player): Promise<void> {
  const no = refused.get(player) ?? new Set();
  refused.set(player, no);
  for (;;) {
    // Looked up anew each time, because putting one thing on can move the others.
    const slot = betterGear(player.now!, player.meant).find((i) => !no.has(i.name));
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
