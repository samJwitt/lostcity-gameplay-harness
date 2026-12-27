import { describe, expect, it } from 'vitest';
import { chanceToHit, type Fighter } from '@harness/protocol';
import { blow, chanceOfBeast, combatLevel } from '../src/blows.ts';

const fighter = (level: number, bonuses: Record<string, number> = {}): Fighter => ({
  level: () => level,
  bonus: (name) => bonuses[name] ?? 0,
  way: { trains: 'strength', hits: 'slash' },
});
/** Shooting with care. */
const careful = { trains: 'ranged', hits: 'range' } as const;
const beast = (...lines: [string, string][]) => ({ name: 'ogre', file: '', lines });

describe('a blow', () => {
  it('hits as often as one roll of the dice beats the other', () => {
    expect(chanceToHit(100, 100)).toBeCloseTo(0.495, 3);
    expect(chanceToHit(300, 100)).toBeCloseTo(0.831, 3);
    expect(chanceToHit(100, 300)).toBeCloseTo(0.166, 3);
  });

  it('is as hard as the strength and the arms make it', () => {
    const weak = beast(['defence', '1']);
    // (40 + 8 + 3) * 64, and once more with a bonus of 40.
    expect(blow(fighter(40), weak).most).toBe(5);
    expect(blow(fighter(40, { strengthbonus: 40 }), weak).most).toBe(8);
    expect(blow(fighter(40, { slashattack: 50 }), weak).chance).toBeGreaterThan(
      blow(fighter(40), weak).chance,
    );
  });

  it('goes by the button that is pressed, not by what the weapon could do', () => {
    const stony = beast(
      ['defence', '40'],
      ['param', 'slashdefence,60'],
      ['param', 'crushdefence,5'],
    );
    const axe = fighter(40, { slashattack: 48, crushattack: 43 });
    const crush = { ...axe, way: { trains: 'strength', hits: 'crush' } as const };
    expect(blow(crush, stony).chance).toBeGreaterThan(blow(axe, stony).chance * 1.3);
  });

  it('with an arrow goes by the bow and the arrow, not by strength', () => {
    const weak = beast(['defence', '1']);
    const archer = { ...fighter(40, { rangebonus: 7, strengthbonus: 90 }), way: careful };
    expect(blow(archer, weak, 'range').most).toBe(6);
    expect(blow(fighter(40, { rangeattack: 60 }), weak, 'range').chance).toBeGreaterThan(
      blow(archer, weak, 'range').chance,
    );
  });

  it('of a creature is kept off by armour against its kind of attack', () => {
    const ogre = beast(['attack', '50'], ['param', 'damagetype,^slash_style']);
    const bare = chanceOfBeast(ogre, fighter(40));
    expect(chanceOfBeast(ogre, fighter(40, { slashdefence: 60 }))).toBeLessThan(bare);
    expect(chanceOfBeast(ogre, fighter(40, { stabdefence: 60 }))).toBe(bare);
  });

  it('of a creature by magic is kept off by magic', () => {
    const mage = beast(['magic', '62']);
    const wise = { ...fighter(1), level: (skill: string) => (skill === 'magic' ? 75 : 1) };
    expect(chanceOfBeast(mage, fighter(1), 'magic')).toBeGreaterThan(0.9);
    expect(chanceOfBeast(mage, wise, 'magic')).toBeLessThan(0.65);
  });

  it('with an arrow is better when it is shot carefully', () => {
    const warrior = beast(['defence', '78'], ['param', 'rangedefence,35']);
    const archer = fighter(40, { rangeattack: 47, rangebonus: 16 });
    // 48 * 111 against 87 * 99, half of what is below the higher roll.
    expect(blow(archer, warrior, 'range').chance).toBeCloseTo(0.31, 2);
    expect(blow({ ...archer, way: careful }, warrior, 'range').chance).toBeCloseTo(0.33, 2);
  });
});

it('makes the combat level out of the skills, as the game does', () => {
  expect(combatLevel((skill) => (skill === 'hitpoints' ? 10 : 1))).toBe(3);
  expect(combatLevel((skill) => (skill === 'prayer' ? 1 : 80))).toBe(92);
  expect(combatLevel(() => 99)).toBe(126);
});
