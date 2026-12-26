import { describe, expect, it } from 'vitest';
import { solveSliding } from '../src/quests/sliding.ts';

const ordered = (size: number) =>
  Array.from({ length: size }, (_, i) => (i < size - 1 ? i + 1 : null));

/** Clicks a slot as the game does: its tile moves into the gap if that is beside it. */
function click(tiles: (number | null)[], slot: number, width: number) {
  const gap = tiles.indexOf(null);
  const isBeside =
    Math.abs(gap - slot) === width ||
    (Math.abs(gap - slot) === 1 && Math.floor(gap / width) === Math.floor(slot / width));
  expect(isBeside).toBe(true);
  [tiles[gap], tiles[slot]] = [tiles[slot]!, null];
}

/** Mixed up by moves, so that it can be solved. */
function mixed(width: number, seed: number) {
  const tiles = ordered(width * width);
  let n = seed;
  for (let i = 0; i < 2000; i++) {
    n = (n * 1103515245 + 12345) % 2147483648;
    const gap = tiles.indexOf(null);
    const slot = gap + [1, -1, width, -width][Math.floor(n / 65536) % 4]!;
    const isRow = Math.floor(gap / width) === Math.floor(slot / width);
    if (tiles[slot] === undefined || (!isRow && Math.abs(slot - gap) === 1)) continue;
    [tiles[gap], tiles[slot]] = [tiles[slot]!, null];
  }
  return tiles;
}

describe('a sliding puzzle', () => {
  it('is put in order with moves that the game allows', () => {
    for (const width of [3, 4, 5]) {
      for (let seed = 1; seed <= 20; seed++) {
        const tiles = mixed(width, seed);
        const clicks = solveSliding(tiles, width)!;
        for (const slot of clicks) click(tiles, slot, width);
        expect(tiles).toEqual(ordered(width * width));
        expect(clicks.length).toBeLessThan(250);
      }
    }
  });

  it('needs nothing when it is in order, and is given up when it cannot be', () => {
    expect(solveSliding(ordered(25), 5)).toEqual([]);
    const swapped = [2, 1, ...ordered(25).slice(2)];
    expect(solveSliding(swapped, 5)).toBeNull();
  });
});
