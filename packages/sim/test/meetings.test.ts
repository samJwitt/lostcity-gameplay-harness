import { Library } from '@harness/knowledge';
import { describe, expect, it } from 'vitest';
import type { Land } from '../src/land.ts';
import { Scripted, type Actor, type World } from '../src/scripted.ts';

const being = (type: string, more: Partial<Actor> = {}): Actor => ({
  ...{ type, hp: 10, most: 10, x: 1, z: 1, level: 0, home: { x: 1, z: 1, level: 0 } },
  ...more,
});

/** Scripts, and those whom they are about. */
function scene(text: string, actors: Actor[], more: object = {}, facts: object = {}) {
  const file = { file: 'x.rs2', text: text.replace(/^ +/gm, '') };
  const library = new Library({ files: (kind: string) => (kind === 'rs2' ? [file] : []) } as never);
  const land = {
    ...{ library, windows: new Map(), creatures: new Map(), usual: () => '4' },
    ...{ quests: [], types: new Map(), vacant: new Set(), itemParam: () => null },
    ...facts,
  } as unknown as Land;
  const clock = { tick: 1 };
  const world = {
    ...{
      tick: () => clock.tick,
      isBetween: () => false,
      build: () => {},
      actors: () => actors,
      calm: () => {},
    },
    ...{ me: () => ({ x: 1, z: 1, level: 0 }), sees: () => true, level: () => 40 },
    ...more,
  } as unknown as World;
  const game = new Scripted(land, world, []);
  const wait = (ticks: number) => {
    for (let i = 0; i < ticks; i++) {
      clock.tick++;
      game.live(actors);
      game.step();
    }
  };
  return { game, wait };
}

describe('two characters that meet', () => {
  it('know their own variables apart', () => {
    const [cat, dog] = [being('cat'), being('dog')];
    const { game } = scene(
      `
      [ai_opnpc2,cat]
      %npc_int = 3;
      .%npc_int = add(.%npc_int, 4);`,
      [cat, dog],
    );
    game.meet(cat, 'ai_opnpc2,cat', dog);
    game.meet(cat, 'ai_opnpc2,cat', dog);
    expect([cat.own?.get('npc_int'), dog.own?.get('npc_int')]).toEqual([3, 8]);
  });

  it('go for one another when a script says so', () => {
    const [cat, dog] = [being('cat', { timer: 5 }), being('dog')];
    const { wait } = scene(
      `
      [ai_timer,cat]
      npc_huntall(npc_coord, 5, 0);
      while (.npc_findnext = true) {
        if (.npc_type = dog) npc_setmode(opnpc2);
      }`,
      [cat, dog],
    );
    wait(3);
    expect(cat.mode).toBeUndefined();
    wait(3);
    expect(cat.mode).toBe('opnpc2');
    expect(cat.foe).toBe(dog);
  });

  it('take as much from one another as the script for being hit says', () => {
    const hitting = `
      [ai_opnpc2,cat]
      .npc_queue(4, 2, 0);`;
    const counted = `${hitting}
      [ai_queue4,dog]
      npc_damage(1, last_int);`;
    for (const [text, left] of [
      [hitting, 0],
      [counted, 8],
    ] as const) {
      const [cat, dog] = [being('cat'), being('dog')];
      const { game, wait } = scene(text, [cat, dog]);
      game.meet(cat, 'ai_opnpc2,cat', dog);
      wait(2);
      expect(dog.hp).toBe(left);
    }
  });

  it('begin with what their script for appearing sets', () => {
    const cat = being('cat');
    const { wait } = scene('[ai_spawn,cat]\n%npc_int = 100;', [cat]);
    wait(2);
    expect(cat.own?.get('npc_int')).toBe(100);
  });
});

describe('a window with things in it', () => {
  it('shows what a script puts there, and runs what the menu of one of them says', () => {
    const part = (key: string, id: number, more = {}) => ({
      ...{ key: `frame:${key}`, id, text: '', kind: null, hidden: false, layer: null },
      ...{ hasMenus: false, ...more },
    });
    const parts = [
      part('tiles', 701, { hasMenus: true }),
      // A picture of how it should look, and one that is not shown yet.
      part('picture', 702),
      part('page', 703, { hidden: true }),
      part('later', 704, { hasMenus: true, layer: 'frame:page' }),
    ];
    const windows = new Map([['frame', { id: 700, parts }]]);
    const { game } = scene(
      `
      [oploc1,panel]
      inv_setslot(puzzle, 1, tile_1, 1);
      inv_transmit(puzzle, frame:tiles);
      inv_setslot(model, 0, tile_1, 1);
      inv_transmit(model, frame:picture);
      inv_transmit(model, frame:later);
      if_openmain(frame);
      [opheld1,tile_1]
      inv_movetoslot(puzzle, puzzle, last_slot, 0);`,
      [],
      {},
      { windows, slotsOf: () => 4 },
    );
    const lying = () => game.lying.map(({ part, slot, key }) => [part, slot, key]);
    game.start('oploc1,panel', {});
    expect(lying()).toEqual([
      [701, 1, 'tile_1'],
      [702, 0, 'tile_1'],
    ]);
    // Nobody can use what is only shown.
    expect(game.touch(702, 0, 1)).toBe(false);
    expect(game.touch(701, 2, 1)).toBe(false);
    expect(game.touch(701, 1, 1)).toBe(true);
    expect(lying()[0]).toEqual([701, 0, 'tile_1']);
  });
});
