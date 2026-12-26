import { describe, expect, it } from 'vitest';
import { Rounds, slipBy } from '../src/quests/rounds.ts';
import { npc } from './fake-bridge.ts';

/** Up and down a corridor of four tiles. */
const corridor = [0, 1, 2, 3, 2, 1].map((n) => ({ x: 5, z: n }));
const where = (tick: number) => corridor[tick % corridor.length]!;

/** So many ticks of watching a guard, who is out of view at the end of his corridor. */
function watched(ticks: number): Rounds {
  const rounds = new Rounds();
  for (let tick = 1; tick <= ticks; tick++) {
    const at = where(tick);
    rounds.see(tick, at.z === 3 ? [] : [npc('n1', 'Guard', [], at)]);
  }
  return rounds;
}

describe('the rounds of a guard', () => {
  it('are known once he has gone them again', () => {
    expect(watched(8).lasts('n1')).toBeNull();
    const rounds = watched(16);
    expect([rounds.lasts('n1'), rounds.areKnown()]).toEqual([6, true]);
    expect([17, 18, 23].map((tick) => rounds.at('n1', tick))).toEqual([17, 18, 23].map(where));
  });

  it('are forgotten when nobody has watched for a while', () => {
    const rounds = watched(16);
    rounds.see(40, [npc('n1', 'Guard', [], where(40))]);
    expect(rounds.known()).toEqual([]);
  });

  it('tell which tiles he sees, on his way and at its end', () => {
    const rounds = watched(16);
    expect(rounds.sees('n1', 20, 2)).toEqual(['5,2', '5,3', '5,4']);
    expect(rounds.sees('n1', 23, 2)).toEqual(['5,1', '5,0', '5,-1']);
  });
});

describe('slipping past guards', () => {
  const next = ({ x, z }: { x: number; z: number }) =>
    [
      { x: x - 1, z },
      { x: x + 1, z },
    ].filter((to) => to.x >= 0 && to.x <= 3);
  const from = { x: 0, z: 0 };

  it('waits for the right moment', () => {
    // The middle is seen in the first three ticks.
    const isSeen = ({ x }: { x: number }, tick: number) => x === 1 && tick <= 3;
    const way = slipBy(from, { x: 2, z: 0 }, { next, isSeen, speed: 1, ticks: 10 });
    expect(way?.map(({ x }) => x)).toEqual([0, 0, 0, 1, 2]);
  });

  it('runs across what is always seen, but does not walk over it', () => {
    const go = (speed: 1 | 2) =>
      slipBy(from, { x: 2, z: 0 }, { next, isSeen: ({ x }) => x === 1, speed, ticks: 10 });
    expect(go(2)?.map(({ x }) => x)).toEqual([2]);
    expect(go(1)).toBeNull();
  });
});
