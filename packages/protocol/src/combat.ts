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
  /** A staff: with one in the hand, the game casts a chosen spell again and again by itself. */
  isStaff?: true;
  /** The runes that it stands for in any number, while it is held. */
  gives?: string[];
}

/** A spell that hurts. */
export interface BattleSpell {
  level: number;
  /** How many of each rune one cast takes. */
  runes: Record<string, number>;
  /** The most damage that it does. */
  most: number;
  /** What a cast gives, even if it misses. */
  xp: number;
  /** What has to be in the hand for it. */
  held?: string;
  /** The button that chooses it for casting by itself. Not all spells have one. */
  button?: number;
}

/** The buttons for casting by itself, in the tab for fighting with a staff in the hand. */
export interface Autocast {
  /** Shows the spells to choose from. */
  choose: number;
  /** Goes back from there without choosing one. */
  cancel: number;
  /** Turns it on and off, once a spell is chosen. */
  toggle: number;
}

/** Ticks from one spell to the next. */
export const SPELL_RATE = 5;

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

/** With what somebody attacks: a blow, something shot or thrown, or a spell. */
export type Means = 'melee' | 'range' | 'magic';

/** One of the ways in which a creature attacks. */
export interface Attack {
  how: Means;
  /** Which defence keeps it off. */
  against: Style;
  /** The number that this defence has to beat. */
  roll: number;
  /** The most that it takes. */
  most: number;
}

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

/** The number that a creature has to beat to hit somebody, as `pvm_defence_roll` has it. */
export function defenceOf(who: Fighter, style: Style): number {
  if (style !== 'magic') return worth(who, 'defence', `${style}defence`);
  const level = Math.floor((7 * who.level('magic') + 3 * who.level('defence')) / 10) + ALWAYS;
  return level * (who.bonus('magicdefence') + BONUS);
}

/** How likely somebody is to hit whoever has this guard, and how hard at most. */
export function blowOn(who: Fighter, guard: Guard, how: Means = 'melee') {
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
