import type { Guard, Snapshot, World } from '@harness/protocol';
import { WEAPON, wornAt } from './arms.ts';
import { bagOf, together, type Holdings } from './recipes.ts';
import { mayWear } from './skills/gear.ts';
import {
  describeRunes,
  holdsStaff,
  runesToBring,
  spellOn,
  standsFor,
  type SpellBlows,
} from './spells.ts';
import { traveller } from './whereabouts.ts';

export interface Staff {
  name: string;
  /** Those of the runes in question that it stands for. */
  runes: string[];
  /** Where it is, for the model to read. */
  text: string;
  /** Whether it is in the bag or in the bank, or can be bought with the coins there are. */
  isAtHand: boolean;
  isOwned: boolean;
}

const MOST_STAVES = 3;

/**
 * The staves that the character may hold and that stand for some of these runes: those that it has,
 * and what the shops have for those runes that none of these gives.
 */
export function stavesFor(
  world: World,
  s: Snapshot,
  bank: Holdings | null,
  runes: string[],
): Staff[] {
  if (!world.wearables) return [];
  const own = together(bagOf(s), bank);
  const coins = own['Coins'] ?? 0;
  const share = (name: string) => runes.filter((rune) => standsFor(world, name, rune));
  const isFit = (name: string) =>
    world.wearables[name]?.isStaff === true && share(name).length > 0 && mayWear(world, s, name);
  const has = Object.keys(own)
    .filter((name) => own[name]! > 0 && isFit(name))
    .map((name): Staff => {
      const from = (bank?.[name] ?? 0) > 0 ? 'from the bank' : 'from BAG with equip';
      return { name, runes: share(name), text: `${name} ${from}`, isAtHand: true, isOwned: true };
    });
  const isNew = (all: Staff[], name: string) =>
    share(name).some((rune) => !all.some((staff) => staff.runes.includes(rune)));
  const sold = world
    .shops(s.me, traveller(s))
    .flatMap((shop) => shop.sells.map((g) => ({ ...g, at: shop.name, way: shop.way })))
    .filter((g) => g.count > 0 && isFit(g.item))
    .sort((a, b) => a.price - b.price || a.way - b.way);
  const all = has.sort((a, b) => b.runes.length - a.runes.length);
  for (const { item: name, price, at, way } of sold) {
    if (!isNew(all, name)) continue;
    const text = `${name} for ${price} coins at ${at}, ${way} steps away${price > coins ? ` (there are ${coins} coins)` : ''}`;
    all.push({ name, runes: share(name), text, isAtHand: price <= coins, isOwned: false });
  }
  return all.slice(0, MOST_STAVES);
}

const listed = (names: string[]) => names.map((name) => `${name}s`).join(' and ');

/** Said of a staff and the runes that it saves. */
export const describeStaff = ({ text, runes }: Staff): string =>
  `${text}: stands for all ${listed(runes)}`;

/** Armour that puts spells off by less than this in all is not worth a word. */
const PUTS_OFF = -10;

/**
 * What would make fights with a spell go better, for the model to weigh: a staff, and less metal.
 * Null if all is well as it is.
 */
export function betterForSpells(
  world: World,
  s: Snapshot,
  bank: Holdings | null,
  name: string,
  guard: Guard | null,
): string | null {
  const spell = world.spells[name]!;
  const isHeld = holdsStaff(world, s);
  const toBring = runesToBring(world, s, spell.runes);
  const saved = (runes: string[]) => runes.reduce((n, rune) => n + spell.runes[rune]!, 0);
  const given = saved(Object.keys(spell.runes).filter((rune) => toBring[rune] === undefined));
  // What the spell itself wants in the hand leaves no choice.
  const staves =
    spell.held === undefined
      ? stavesFor(world, s, bank, Object.keys(spell.runes)).filter(
          (staff) => staff.isAtHand && saved(staff.runes) > given,
        )
      : [];
  const now = wornAt(s, WEAPON)?.name ?? 'nothing';
  const lines: string[] = [];
  if (staves.length > 0) {
    lines.push(
      `Each ${name} takes ${describeRunes(spell.runes)}. In the hand is ${isHeld ? `${now}${given > 0 ? `, which saves ${given} of them` : ', which gives none of them'}` : `${now}, no staff`}. A staff saves runes${isHeld ? '' : ', hits more often with spells, and lets the game cast one after the other by itself, also to hit back'}: ${staves.map(describeStaff).join('; or ')}.`,
    );
  }
  const spoils = s.worn
    .map((w) => ({ name: w.name, by: world.wearables?.[w.name]?.bonuses['magicattack'] ?? 0 }))
    .filter((w) => w.by < 0);
  if (spoils.reduce((n, w) => n + w.by, 0) <= PUTS_OFF) {
    const off = spoils.map((w) => `${w.name} ${w.by}`).join(', ');
    const share = (it: SpellBlows) => `${Math.round(100 * it.chance)}%`;
    const isOff = (w: string) => spoils.some((each) => each.name === w);
    const odds = guard
      ? ` ${name} hits ${share(spellOn(world, s, spell, guard))} of the time with it, and ${share(spellOn(world, s, spell, guard, isOff))} without.`
      : '';
    lines.push(
      `Metal armour spoils the aim of spells: ${off}.${odds} It also keeps blows off; equip can take it off.`,
    );
  }
  return lines.length > 0 ? lines.join(' ') : null;
}
