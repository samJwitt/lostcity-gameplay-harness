import type { Guard, Snapshot, World } from '@harness/protocol';
import { WEAPON, wornAt } from './arms.ts';
import { carried, type Player } from './player.ts';
import { bagOf, together, type Holdings } from './recipes.ts';
import { mayWear, wearOption, WEAR_TICKS } from './skills/gear.ts';
import { describeRunes, holdsStaff, spellOn, standsFor, type SpellBlows } from './spells.ts';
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

/** How many runes of each cast something stands for. */
const savedBy = (world: World, name: string, runes: Record<string, number>): number =>
  Object.entries(runes).reduce((n, [rune, k]) => n + (standsFor(world, name, rune) ? k : 0), 0);

const savedNow = (world: World, s: Snapshot, runes: Record<string, number>): number =>
  Math.max(0, ...s.worn.map((w) => savedBy(world, w.name, runes)));

/**
 * The staff among these things that saves the most runes, if it saves more than what is held. Not
 * one that the model has put something else on for.
 */
export function staffAmong(
  { world, now, passed }: Player,
  names: string[],
  runes: Record<string, number>,
): string | null {
  if (!world?.wearables) return null;
  let best: string | null = null;
  let most = savedNow(world, now!, runes);
  for (const name of names) {
    if (!world.wearables[name]?.isStaff || passed.has(name) || !mayWear(world, now!, name)) {
      continue;
    }
    const saved = savedBy(world, name, runes);
    if (saved > most) [best, most] = [name, saved];
  }
  return best;
}

/** Said before a rune is bought that a staff of the character's own gives anyway, or null. */
export function describeSpared({ world, now, bank }: Player, rune: string): string | null {
  if (!world?.wearables) return null;
  const own = Object.keys(together(carried(now!), bank));
  const staff = own.find((name) => standsFor(world, name, rune) && mayWear(world, now!, name));
  return staff
    ? `${staff} is there already, and while it is held it stands for all ${rune}s, so no spell takes any of them.`
    : null;
}

/** Take a staff out of the bag into the hand, if it saves runes. In the bag it is of no use. */
export async function holdStaff(player: Player, runes: Record<string, number>): Promise<void> {
  const { inventory, tick } = player.now!;
  const slots = inventory.filter(wearOption);
  const name = staffAmong(
    player,
    slots.map((i) => i.name),
    runes,
  );
  const slot = slots.find((i) => i.name === name);
  if (!slot) return;
  await player.do({ do: 'interact', target: slot.id, option: wearOption(slot)! }, (now) =>
    now.worn.some((i) => i.name === name)
      ? 'Held.'
      : now.tick >= tick + WEAR_TICKS
        ? 'It is not held.'
        : null,
  );
}

/** Said at the end if a staff took the place of a weapon, which a fight by hand would miss. */
export function describeSwap(before: Snapshot, after: Snapshot): string {
  const [was, is] = [before, after].map((s) => wornAt(s, WEAPON)?.name);
  return was && is && was !== is
    ? ` ${is} is in the hand now in place of ${was}, for its runes. Put ${was} on again with equip before a fight by hand.`
    : '';
}

/** Armour that puts spells off by less than this in all is not worth a word. */
const PUTS_OFF = -10;

/**
 * What would make fights with a spell go better, for the model to weigh: a staff, and less metal.
 * Null if all is well as it is. `coming` is a staff that is fetched without a word.
 */
export function betterForSpells(
  world: World,
  s: Snapshot,
  bank: Holdings | null,
  name: string,
  guard: Guard | null,
  coming: string | null = null,
): string | null {
  const spell = world.spells[name]!;
  const isHeld = holdsStaff(world, s);
  const saved = (staff: string) => savedBy(world, staff, spell.runes);
  const given = savedNow(world, s, spell.runes);
  const least = Math.max(given, coming ? saved(coming) : 0);
  // What the spell itself wants in the hand leaves no choice.
  const staves =
    spell.held === undefined
      ? stavesFor(world, s, bank, Object.keys(spell.runes)).filter(
          (staff) => staff.isAtHand && saved(staff.name) > least,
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
