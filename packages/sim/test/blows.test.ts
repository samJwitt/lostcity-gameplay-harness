import { describe, expect, it } from 'vitest';
import { Blows, type Fighter } from '../src/blows.ts';

const items: Record<string, Record<string, string>> = {
  sword: { slashattack: '8', strengthbonus: '10', attackrate: '5' },
  mail: { slashdefence: '65', crushdefence: '20' },
};
const fighter = (level: number, ...worn: string[]): Fighter => ({
  ...{ level: () => level, worn, style: 'attack' },
});
/** How often something happens, over an even spread of luck. */
const share = (happens: (blows: Blows) => boolean) => {
  let n = 0;
  const random = () => (n = (n * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const blows = new Blows((key, name) => items[key]?.[name], random);
  return Array.from({ length: 4000 }, () => happens(blows)).filter(Boolean).length / 4000;
};
const paladin = (name: string) =>
  ({ attack: '54', defence: '54', slashdefence: '84', damagetype: '1' })[name];

describe('blows', () => {
  it('fall less often on whoever is good at defence, and wears something', () => {
    const hit = (f: Fighter) => share((b) => b.isHit(f, paladin));
    expect(hit(fighter(1))).toBeGreaterThan(0.9);
    // The lower roll against twice the higher one: 63 * 64 against 83 * 64, or 83 * 129.
    expect(hit(fighter(75))).toBeCloseTo(0.38, 1);
    expect(hit(fighter(75, 'mail'))).toBeCloseTo(0.19, 1);
  });

  it('take what the game says for strength and weapon', () => {
    const blows = new Blows((key, name) => items[key]?.[name], Math.random);
    expect(blows.most(fighter(75, 'sword'))).toBe(10);
    expect(blows.most(fighter(1))).toBe(1);
    expect([blows.rate(fighter(1)), blows.rate(fighter(1, 'sword'))]).toEqual([4, 5]);
    expect(share((b) => b.hits(fighter(75, 'sword'), paladin))).toBeCloseTo(0.33, 1);
  });
});
