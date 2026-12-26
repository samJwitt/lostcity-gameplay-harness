/**
 * Solving a sliding puzzle: a frame full of numbered tiles with one gap, into which a tile beside
 * it can be moved. It is done when the tiles are in order and the gap comes last.
 */

/** The slots to click one after the other, or null if the tiles cannot be put in order. */
export function solveSliding(tiles: readonly (number | null)[], width: number): number[] | null {
  const size = tiles.length;
  const height = size / width;
  let now = [...tiles];
  const clicks: number[] = [];
  const fixed = new Set<number>();
  for (const slots of stages(width, height)) {
    const path = search(now, slots, fixed, width);
    if (!path) return null;
    for (const slot of path) now = moved(now, slot);
    clicks.push(...path);
    for (const slot of slots) fixed.add(slot);
  }
  return clicks;
}

/** Which slots to fill together. The last two of a row or column only go in as a pair. */
function stages(width: number, height: number): number[][] {
  const out: number[][] = [];
  for (let row = 0; row < height - 2; row++) {
    const start = row * width;
    for (let i = 0; i < width - 2; i++) out.push([start + i]);
    out.push([start + width - 2, start + width - 1]);
  }
  const lower = (height - 2) * width;
  for (let i = 0; i < width - 3; i++) out.push([lower + i, lower + width + i]);
  const rest: number[] = [];
  for (let i = Math.max(0, width - 3); i < width; i++) rest.push(lower + i, lower + width + i);
  out.push(rest.filter((slot) => slot !== width * height - 1));
  return out;
}

function moved(tiles: (number | null)[], slot: number): (number | null)[] {
  const out = [...tiles];
  out[tiles.indexOf(null)] = tiles[slot]!;
  out[slot] = null;
  return out;
}

/** The shortest way to bring the right tiles into these slots, leaving the fixed ones alone. */
function search(
  tiles: (number | null)[],
  slots: number[],
  fixed: ReadonlySet<number>,
  width: number,
): number[] | null {
  const wanted = slots.map((slot) => slot + 1);
  // Only where the gap and the wanted tiles are makes a difference: the others look the same.
  const start = [tiles.indexOf(null), ...wanted.map((n) => tiles.indexOf(n))];
  if (start.includes(-1)) return null;
  const isDone = (at: number[]) => slots.every((slot, i) => at[i + 1] === slot);
  const seen = new Set([start.join()]);
  let edge = [{ at: start, path: [] as number[] }];
  while (edge.length > 0) {
    const next: typeof edge = [];
    for (const { at, path } of edge) {
      if (isDone(at)) return path;
      const gap = at[0]!;
      for (const slot of beside(gap, width, tiles.length)) {
        if (fixed.has(slot)) continue;
        const to = [slot, ...at.slice(1).map((n) => (n === slot ? gap : n))];
        if (seen.has(to.join())) continue;
        seen.add(to.join());
        next.push({ at: to, path: [...path, slot] });
      }
    }
    edge = next;
  }
  return null;
}

function beside(slot: number, width: number, size: number): number[] {
  const column = slot % width;
  return [
    ...(column > 0 ? [slot - 1] : []),
    ...(column < width - 1 ? [slot + 1] : []),
    ...(slot >= width ? [slot - width] : []),
    ...(slot < size - width ? [slot + width] : []),
  ];
}
