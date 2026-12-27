import { get, param, type Config } from '@harness/knowledge';

/** How a blow is dealt, by the numbers that the scripts have for it. */
export const STYLES = ['stab', 'slash', 'crush', 'range', 'magic'] as const;
export type Style = (typeof STYLES)[number];

/** The level of a skill, and what is added to it by the things worn. */
export interface Fighter {
  level(skill: string): number;
  bonus(name: string): number;
  /** The skill that the way of fighting trains, which it makes better too. */
  trains: string;
}

/** What levels count for more in a fight, whatever the way of fighting. */
const ALWAYS = 8;
const BONUS = 64;
const USUAL_RATE = 4;

/** How likely it is that one random number up to the first is above another up to the second. */
export const chanceToHit = (attack: number, defence: number): number =>
  attack > defence ? 1 - (defence + 2) / (2 * (attack + 1)) : attack / (2 * (defence + 1));

/** What combat.rs2 makes of a level: with a bonus of 3 if just this skill is trained. */
const worth = (who: Fighter, skill: string, bonus: string) =>
  (who.level(skill) + ALWAYS + (who.trains === skill ? 3 : 0)) * (who.bonus(bonus) + BONUS);

/** A creature trains nothing, and always gets 1 for that. */
function beast(config: Config, skill: string, bonus: string): number {
  const level = Number(get(config, skill) ?? 1);
  return (level + ALWAYS + 1) * (Number(param(config, bonus) ?? 0) + BONUS);
}

/** The scripts write it as `^slash_style`. */
export const usual = (config: Config): Style =>
  STYLES.find((style) => param(config, 'damagetype')?.startsWith(`^${style}`)) ?? 'crush';

/** The number that a creature has to beat to hit somebody, as `pvm_defence_roll` has it. */
export function guard(who: Fighter, style: Style): number {
  if (style !== 'magic') return worth(who, 'defence', `${style}defence`);
  const [magic, defence] = [who.level('magic'), who.level('defence')];
  const level = Math.floor((7 * magic + 3 * defence) / 10) + ALWAYS;
  return level * (who.bonus('magicdefence') + BONUS);
}

/** How likely a creature is to hit somebody, as in npc_combat.rs2, npc_combat_ranged.rs2 and so on. */
export function chanceOfBeast(config: Config, who: Fighter, style = usual(config)): number {
  const attack =
    style === 'magic'
      ? beast(config, 'magic', 'magicattack')
      : style === 'range'
        ? beast(config, 'ranged', 'rangeattack')
        : beast(config, 'attack', 'attackbonus');
  // Arrows are kept off by armour against the usual way of fighting of whoever shoots them.
  return chanceToHit(attack, guard(who, style === 'range' ? usual(config) : style));
}

/** Ticks from one attack to the next, by the setting of a creature or of a weapon. */
export const rate = (setting: string | undefined): number => Number(setting ?? USUAL_RATE);

/** How somebody hits a creature: as with the way of fighting that suits the weapon best. */
export function blow(who: Fighter, config: Config, how: 'melee' | 'range' | 'magic' = 'melee') {
  const shot = (bonus: string) => worth(who, 'ranged', bonus);
  const chanceBy = (style: Style) => {
    const defence = beast(config, style === 'magic' ? 'magic' : 'defence', `${style}defence`);
    const attack =
      style === 'magic'
        ? (who.level('magic') + ALWAYS + 1) * (who.bonus('magicattack') + BONUS)
        : style === 'range'
          ? shot('rangeattack')
          : worth(who, 'attack', `${style}attack`);
    return chanceToHit(attack, defence);
  };
  const styles: Style[] = how === 'melee' ? ['stab', 'slash', 'crush'] : [how];
  const strength = how === 'range' ? shot('rangebonus') : worth(who, 'strength', 'strengthbonus');
  return {
    chance: Math.max(...styles.map(chanceBy)),
    most: Math.floor((strength + 320) / 640),
  };
}

/** The combat level of somebody who is better with a sword than with a bow or spells. */
export function combatLevel(level: (skill: string) => number): number {
  const [a, s, d, h] = ['attack', 'strength', 'defence', 'hitpoints'].map(level);
  return Math.floor((d! + h! + Math.floor(level('prayer') / 2)) / 4 + (a! + s!) * 0.325);
}
