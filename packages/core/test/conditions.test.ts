import { describe, expect, it } from 'vitest';
import { parseCondition, unmet } from '../src/operator/conditions.ts';
import { item, snapshot } from './fake-bridge.ts';

const s = snapshot({
  stats: {
    hitpoints: { level: 20, now: 7, xp: 0 },
    cooking: { level: 40, now: 40, xp: 0 },
  },
  inventory: [item('i0', 'Raw lobster'), item('i1', 'Raw lobster'), item('i2', 'Knife')],
});

describe('conditions', () => {
  it.each([
    ['Raw lobster >= 2', true],
    ['raw lobster > 2', false],
    ['bank Coal < 5', true],
    ['bank coal = 4', true],
    ['hitpoints >= 10', false],
    ['cooking >= 40', true],
    ['free slots >= 25', true],
    ['free slots > 25', false],
    ['Rope <= 0', true],
  ])('%s is %s', (text, holds) => {
    expect(unmet(text, s, { Coal: 4 }) === null).toBe(holds);
  });

  it('does not guess what is in the bank', () => {
    expect(unmet('bank Coal < 5', s, null)).toContain('has not been seen');
  });

  it('knows what is no condition', () => {
    expect(parseCondition('if there is still fish')).toBeNull();
    expect(parseCondition('Coal >= many')).toBeNull();
    expect(unmet(null, s, null)).toBeNull();
  });

  it('counts notes as the item in a condition, unless only they are meant', () => {
    const s = snapshot({ inventory: [item('i0', 'Coal (noted)', [], 90), item('i1', 'Coal')] });
    expect(unmet('Coal >= 91', s, null)).toBeNull();
    expect(unmet('Coal (noted) >= 91', s, null)).toMatch(/now there is 90/);
  });
});
