import { describe, expect, it } from 'vitest';
import { Collision } from '../src/collision.ts';
import type { Content } from '../src/content.ts';
import { baxtorianFalls, crandorWall } from '../src/passages.ts';
import type { Scenery } from '../src/scenery.ts';

const stands = (key: string, name: string, option: string, x: number, z: number) =>
  ({
    ...{ level: 0, x, z, shape: 10, angle: 0 },
    type: {
      ...{ key, name, options: [option], blocks: true, active: true },
      ...{ closedSides: 0, width: 1, length: 1 },
    },
  }) as unknown as Scenery;

describe('ways that only their own scripts know', () => {
  it('lead over the river at the falls with a rope, or down it by swimming', () => {
    const rock = stands('crossing_rock_waterfall_quest', 'Rock', 'Swim to', 2512, 3468);
    const tree = stands('overhanging_tree1_waterfall_quest', 'Dead tree', 'Climb', 2512, 3465);
    const walls = new Collision();
    walls.open(0, 2512, 3468);
    for (const it of [rock, tree]) walls.place(it);
    const links = [...baxtorianFalls([rock, tree], walls)];
    const isRock = (l: (typeof links)[number]) => l.use.name === 'Rock';
    const over = links.filter((l) => isRock(l) && l.with === 'rope');
    const swum = links.filter((l) => isRock(l) && !l.with);
    // From each tile of the island where the raft ends.
    expect([over.length, swum.length]).toEqual([30, 30]);
    expect(over.every((l) => l.to.x === 2513 && l.to.z === 3468 && l.items.rope === 1)).toBe(true);
    expect(swum.every((l) => l.to.z === 3413 && Object.keys(l.items).length === 0)).toBe(true);
    const down = links.filter((l) => !isRock(l));
    expect(down).toHaveLength(4);
    expect(down.every((l) => l.with === 'rope' && l.to.x === 2511 && l.to.z === 3463)).toBe(true);
    expect([...baxtorianFalls([rock], walls)]).toEqual([]);
  });

  it('open the wall under Crandor to anyone from there, but else only after the quest', () => {
    const text = '[dragon]\ntype=text\nbuttontype=normal\ntext=A Large Lizard';
    const content = {
      files: (kind: string) => (kind === 'if' ? [{ file: 'questlist.if', text }] : []),
    } as unknown as Content;
    const wall = stands('dragonsecretdoor', 'Wall', 'Open', 2836, 9600);
    const [out, back, ...rest] = [...crandorWall(content, [wall])];
    expect(rest).toEqual([]);
    expect(out).toMatchObject({ from: { z: 9600 }, to: { z: 9599 } });
    expect(out!.quests).toBeUndefined();
    expect(back).toMatchObject({
      ...{ from: { z: 9599 }, to: { z: 9600 } },
      quests: ['A Large Lizard'],
    });
  });
});
