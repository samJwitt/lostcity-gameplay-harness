import { attackOf, guardOf, usualStyle, type Config } from '@harness/knowledge';
import {
  blowOn,
  chanceToHit,
  defenceOf,
  USUAL_RATE,
  type Fighter,
  type Means,
} from '@harness/protocol';

/** How likely a creature is to hit somebody. */
export function chanceOfBeast(config: Config, who: Fighter, style = usualStyle(config)): number {
  const how = style === 'magic' || style === 'range' ? style : 'melee';
  const { against, roll } = attackOf(config, how);
  return chanceToHit(roll, defenceOf(who, how === 'melee' ? style : against));
}

/** Ticks from one attack to the next, by the setting of a creature or of a weapon. */
export const rate = (setting: string | undefined): number => Number(setting ?? USUAL_RATE);

/** How somebody hits a creature, with the button for their way of fighting that is pressed. */
export const blow = (who: Fighter, config: Config, how?: Means) =>
  blowOn(who, guardOf(config), how);

/** The combat level of somebody who is better with a sword than with a bow or spells. */
export function combatLevel(level: (skill: string) => number): number {
  const [a, s, d, h] = ['attack', 'strength', 'defence', 'hitpoints'].map(level);
  return Math.floor((d! + h! + Math.floor(level('prayer') / 2)) / 4 + (a! + s!) * 0.325);
}
