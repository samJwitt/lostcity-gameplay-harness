import { describe, expect, it } from 'vitest';
import { blow, chanceOfBeast, chanceToHit, type Fighter } from '../src/blows.ts';

const fighter = (level: number, bonuses: Record<string, number> = {}): Fighter => ({
  level: () => level,
  bonus: (name) => bonuses[name] ?? 0,
  trains: 'strength',
});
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

  it('with an arrow goes by the bow and the arrow, not by strength', () => {
    const weak = beast(['defence', '1']);
    const archer = fighter(40, { rangebonus: 7, strengthbonus: 90 });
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
});
