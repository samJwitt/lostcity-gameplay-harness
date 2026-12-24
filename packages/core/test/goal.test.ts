import { describe, expect, it } from 'vitest';
import { parseGoal, toNextLevel } from '../src/index.ts';

describe('parseGoal', () => {
  it.each([
    'get 15 Mining and 15 Woodcutting',
    'Mining to 15 and Woodcutting to 15',
    'Please reach level 15 in mining, then level 15 woodcutting.',
    '15 mining + 15 woodcut',
  ])('reads "%s"', (text) => {
    expect(parseGoal(text)).toEqual({
      levels: expect.arrayContaining([
        { skill: 'mining', level: 15 },
        { skill: 'woodcutting', level: 15 },
      ]) as unknown,
      complete: true,
    });
  });

  it('knows when the levels are not all there is to it', () => {
    expect(parseGoal('get 15 Mining and kill 10 goblins')).toEqual({
      levels: [{ skill: 'mining', level: 15 }],
      complete: false,
    });
    expect(parseGoal('mine 40 tin ore')).toEqual({ levels: [], complete: false });
    expect(parseGoal("do Cook's Assistant")).toEqual({ levels: [], complete: false });
  });
});

describe('toNextLevel', () => {
  it('counts what is left', () => {
    expect(toNextLevel({ level: 1, now: 1, xp: 20 })).toEqual({ xp: 63, share: 20 / 83 });
    expect(toNextLevel({ level: 99, now: 99, xp: 13_100_000 })).toBeNull();
  });
});
