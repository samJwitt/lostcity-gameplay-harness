import type { ItemSlot, Snapshot } from '@harness/protocol';
import type { Player } from '../player.ts';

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

/**
 * Things in the bag that are better than what is worn in their place, if anything is. What a quest
 * had the character hold, such as a charm, is left where it is.
 */
export function betterGear(s: Snapshot, meant: ReadonlySet<string> = new Set()): ItemSlot[] {
  const taken = new Set(s.worn.filter((i) => meant.has(i.name) && !rate(i.name)).map((i) => i.id));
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
