import { describe, expect, it } from 'vitest';
import { Collision } from '../src/collision.ts';
import {
  baxtorianFalls,
  crandorWall,
  jungle,
  ogreCity,
  shipyardGate,
  webs,
} from '../src/passages.ts';
import { parseConfigs, type Content } from '../src/content.ts';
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

  const journal = ['legends', 'grandtree', 'mm', 'itwatchtower'].map(
    (key) => `[${key}]\ntype=text\nbuttontype=normal\ntext=Quest ${key}`,
  );
  const objs = parseConfigs(
    [
      '[knife]\nname=Knife',
      '[dagger]\nname=Dagger\nparam=slashattack_anim,cut',
      '[mace]\nname=Mace',
      '[iron_axe]\nname=Iron axe',
      '[machette]\nname=Machete',
    ].join('\n'),
    'all.obj',
  );
  const content = {
    files: (kind: string) =>
      kind === 'if' ? [{ file: 'questlist.if', text: journal.join('\n') }] : [],
    configs: () => new Map(objs.map((c) => [c.name, c])),
  } as unknown as Content;

  it('are cut through a web with any blade, and the web is passed after that', () => {
    const web = stands('bigweb_slashable', 'Web', 'Slash', 3210, 9898);
    const walls = new Collision();
    walls.open(0, 3209, 9898);
    walls.open(0, 3211, 9898);
    const links = [...webs(content, [web, stands('web', 'Web', 'Look', 1, 1)], walls)];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).toMatchObject({ to: { x: 3210, z: 9898 }, opens: true, applied: true });
      expect(link.oneOf).toEqual(['knife', 'dagger']);
    }
  });

  it('are hacked through the thicket with a machete and an axe, tile by tile', () => {
    const walls = new Collision();
    walls.open(0, 2799, 2940);
    walls.open(0, 2802, 2940);
    const plants = [2800, 2801].map((x) =>
      stands('kharazi_jungle_tree1', 'Jungle Tree', 'Chop', x, 2940),
    );
    const links = [...jungle(content, plants, walls)].filter((l) => l.from.z === l.to.z);
    // In from either side, and out again.
    expect(links.map((l) => [l.from.x, l.to.x]).sort()).toEqual([
      [2799, 2801],
      [2800, 2802],
      [2801, 2799],
      [2802, 2800],
    ]);
    expect(links[0]).toMatchObject({
      ...{ items: { machette: 1 }, keeps: true, oneOf: ['iron_axe'] },
      quests: ['Quest legends'],
    });
  });

  it('lead into the shipyard with its password, but not while its guard wants a seal', () => {
    const gate = stands('grandtree_fencegate_l', 'Gate', 'Open', 2945, 3041);
    const [way, ...rest] = [...shipyardGate(content, [gate])];
    expect(rest).toEqual([]);
    expect(way).toMatchObject({
      ...{ from: { x: 2944 }, to: { x: 2945 } },
      ...{ quests: ['Quest grandtree'], shut: { 'Quest mm': [1] } },
    });
    expect(way!.answers).toHaveLength(4);
  });

  it('lead into the city of the ogres once its guards know the character', () => {
    const battlement = stands('ganothbattlement', 'Battlement', 'Climb-over', 2507, 3012);
    const links = [...ogreCity(content, [battlement], new Collision())];
    expect(links.map((l) => [l.from.x, l.to.x])).toEqual([
      [2506, 2508],
      [2508, 2506],
    ]);
    expect(links.every((l) => l.quests?.[0] === 'Quest itwatchtower')).toBe(true);
  });
});
