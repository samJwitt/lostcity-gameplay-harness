import { describe, expect, it } from 'vitest';
import { parseGoal, toNextLevel } from '../src/index.ts';
import './resources.ts';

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
      amounts: [],
      complete: true,
    });
  });

  it('knows when the levels are not all there is to it', () => {
    expect(parseGoal('get 15 Mining and kill 10 goblins')).toEqual({
      levels: [{ skill: 'mining', level: 15 }],
      amounts: [],
      complete: false,
    });
    expect(parseGoal("do Cook's Assistant")).toEqual({ levels: [], amounts: [], complete: false });
  });

  it.each([
    ['Fish at Catherby until lvl 40 fishing. Catch 5,000 trout.', { 'Raw trout': 5000 }],
    ['get 40 fishing. Then catch and bank 5k raw trout at Catherby', { 'Raw trout': 5000 }],
    ['mine 40 tin ore and 60 copper, then sell 50 logs', { 'Tin ore': 40, 'Copper ore': 60 }],
    ['chop at least 20 oak logs for the house', { 'Oak logs': 20 }],
    ['cook 100 trout', { Trout: 100 }],
    ['catch and cook 100 trout', { 'Raw trout': 100, Trout: 100 }],
    ['catch 50 trout, then cook 40 trout', { 'Raw trout': 50, Trout: 40 }],
    // Not to be gathered, or something else, or a choice.
    ['cook 100 cakes', {}],
    ['get 5 trout nets', {}],
    ['catch 100 trout or 200 shrimps', {}],
    ['get 40 fishing', {}],
    ['catch trout for 60 minutes', {}],
  ])('reads the amounts in "%s"', (text, wanted) => {
    const { amounts, complete } = parseGoal(text);
    expect(Object.fromEntries(amounts.map((a) => [a.item, a.count]))).toEqual(wanted);
    if (amounts.length > 0) expect(complete).toBe(false);
  });

  it.each([
    ['Get 20 attack, strength, and defense.', '20 attack 20 strength 20 defence', true],
    ['attack, strength and defence to 20', '20 attack 20 strength 20 defence', true],
    ['get 10 attack and strength, then 40 mining', '10 attack 10 strength 40 mining', true],
    ['get 20 attack, strength 30', '20 attack 30 strength', true],
    ['get 10 attack, mining and woodcutting to 20', '10 attack 20 mining 20 woodcutting', true],
    ['get 40 mining and fishing lobsters', '40 mining', false],
  ])('reads one level for several skills in "%s"', (text, wanted, complete) => {
    const goal = parseGoal(text);
    const levels = goal.levels.map((l) => `${l.level} ${l.skill}`);
    expect(levels.sort()).toEqual((wanted.match(/\d+ \w+/g) ?? []).sort());
    expect(goal.complete).toBe(complete);
  });

  it('takes no amount for a level', () => {
    expect(parseGoal('go fishing 50 trout').levels).toEqual([]);
    expect(parseGoal('get 40 fishing, then catch 50 trout').levels).toEqual([
      { skill: 'fishing', level: 40 },
    ]);
  });
});

describe('toNextLevel', () => {
  it('counts what is left', () => {
    expect(toNextLevel({ level: 1, now: 1, xp: 20 })).toEqual({ xp: 63, share: 20 / 83 });
    expect(toNextLevel({ level: 99, now: 99, xp: 13_100_000 })).toBeNull();
  });
});

describe('all skills at once', () => {
  it.each(['get all skills to 99', '99 in all skills', 'Train every skill to level 99'])(
    'reads "%s"',
    (text) => {
      const goal = parseGoal(text);
      expect(goal.levels).toHaveLength(19);
      expect(goal.levels).toContainEqual({ skill: 'agility', level: 99 });
      expect(goal.complete).toBe(true);
    },
  );
});
