import { get, guardOf, param, type Config } from '@harness/knowledge';
import {
  ALWAYS,
  blowOn,
  BONUS,
  chanceToHit,
  STYLES,
  USUAL_RATE,
  worth,
  type Fighter,
  type Style,
} from '@harness/protocol';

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

/** How somebody hits a creature, with the button for their way of fighting that is pressed. */
export const blow = (who: Fighter, config: Config, how?: 'melee' | 'range' | 'magic') =>
  blowOn(who, guardOf(config), how);

/** The combat level of somebody who is better with a sword than with a bow or spells. */
export function combatLevel(level: (skill: string) => number): number {
  const [a, s, d, h] = ['attack', 'strength', 'defence', 'hitpoints'].map(level);
  return Math.floor((d! + h! + Math.floor(level('prayer') / 2)) / 4 + (a! + s!) * 0.325);
}
