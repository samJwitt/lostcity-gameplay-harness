/** How a blow is dealt, in the order of the numbers that the game's scripts have for it. */
export const STYLES = ['stab', 'slash', 'crush', 'range', 'magic'] as const;
export type Style = (typeof STYLES)[number];

/** What the experience for a blow goes to. `shared` is attack, strength and defence alike. */
export type Trains = 'attack' | 'strength' | 'defence' | 'shared' | 'ranged' | 'speed';

/** One of the buttons for the ways of fighting with a weapon. */
export interface Way {
  trains: Trains;
  hits: Style;
}

/** Something that can be worn, with the game's own numbers. */
export interface Wearable {
  /** Where it is worn: 3 is the weapon, 5 the shield. */
  slot: number;
  /** It takes the place of the shield too. */
  isTwoHanded?: true;
  /** The levels that it takes. */
  levels: Record<string, number>;
  /** The quest that has to be done before. */
  quest?: string;
  /** Such as `slashattack`, `strengthbonus` and `crushdefence`. */
  bonuses: Record<string, number>;
  /** Ticks from one blow to the next, for a weapon. */
  rate?: number;
  /** For a weapon, by the number that the button for it sets. */
  ways?: Way[];
}

/** With nothing in the hand. */
export const UNARMED: readonly Way[] = [
  { trains: 'attack', hits: 'crush' },
  { trains: 'strength', hits: 'crush' },
  { trains: 'defence', hits: 'crush' },
];

/** The level of a skill, and what is added to it by the things worn. */
export interface Fighter {
  level(skill: string): number;
  bonus(name: string): number;
  /** The way of fighting, which makes what it trains better too. */
  way: Way;
}

/** What somebody has against blows: levels, and what comes on top for each way of fighting. */
export type Guard = Record<'defence' | 'wits' | Style, number>;

/** What levels count for more in a fight, whatever the way of fighting. */
export const ALWAYS = 8;
export const BONUS = 64;
export const USUAL_RATE = 4;

/** How likely it is that one random number up to the first is above another up to the second. */
export const chanceToHit = (attack: number, defence: number): number =>
  attack > defence ? 1 - (defence + 2) / (2 * (attack + 1)) : attack / (2 * (defence + 1));

/** What combat.rs2 makes of a level: with a bonus of 3 if just this skill is trained. */
export const worth = ({ level, bonus, way }: Fighter, skill: string, name: string): number =>
  (level(skill) + ALWAYS + (way.trains === skill ? 3 : way.trains === 'shared' ? 1 : 0)) *
  (bonus(name) + BONUS);

/** The number that a blow has to beat. A creature always gets 1 for its way of fighting. */
export const guardAgainst = (guard: Guard, style: Style): number =>
  ((style === 'magic' ? guard.wits : guard.defence) + ALWAYS + 1) * (guard[style] + BONUS);

/** How likely somebody is to hit whoever has this guard, and how hard at most. */
export function blowOn(who: Fighter, guard: Guard, how: 'melee' | 'range' | 'magic' = 'melee') {
  const style = how === 'melee' ? who.way.hits : how;
  const attack =
    style === 'magic'
      ? (who.level('magic') + ALWAYS + 1) * (who.bonus('magicattack') + BONUS)
      : worth(who, style === 'range' ? 'ranged' : 'attack', `${style}attack`);
  const strength =
    style === 'range'
      ? worth(who, 'ranged', 'rangebonus')
      : worth(who, 'strength', 'strengthbonus');
  return {
    chance: chanceToHit(attack, guardAgainst(guard, style)),
    most: Math.floor((strength + 320) / 640),
  };
}
