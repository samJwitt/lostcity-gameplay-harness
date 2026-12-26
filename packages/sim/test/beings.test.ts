import { describe, expect, it } from 'vitest';
import type { Files } from '@harness/knowledge';
import { files } from '../../knowledge/test/world.ts';
import { Game, Land } from '../src/index.ts';

const at = (x: number, z: number, level = 0) => ({ x, z, level });

/** The invented world, with one of its files changed. */
function changed(name: string, change: (text: string) => string): Files {
  const read = (folder: string, file: string) => {
    const text = files.read(folder, file);
    return `${folder}/${file}` === name ? change(text) : text;
  };
  return { list: files.list, read } as Files;
}

/** The ogre of the test world, with more settings. */
function ogre(settings: string[], start = at(3225, 3231)) {
  const more = (text: string) => text.replace('name=Ogre', ['name=Ogre', ...settings].join('\n'));
  const land = new Land(changed('scripts/all.npc', more));
  const levels = { hitpoints: 99, defence: 99 };
  // It never strolls.
  const game = new Game(land, { start, danger: true, openDoors: 0, random: () => 0.5, levels });
  const where = async () => {
    const { npcs, me } = await game.snapshot();
    const it = npcs.find((n) => n.name === 'Ogre')!;
    return { x: it.x, z: it.z, isAfter: it.target === 'me', me };
  };
  return { game, where };
}

describe('a creature that attacks', () => {
  const flee = async (settings: string[]) => {
    const { game, where } = ogre(settings, at(3225, 3231));
    let last = await where();
    for (let i = 0; i < 3; i++) last = await where();
    expect(last.isAfter).toBe(true);
    for (let i = 0; i < 25; i++) {
      await game.act({ do: 'walk', x: 3225, z: 3243 });
      last = await where();
    }
    return last;
  };

  it('chases as far as its settings say', async () => {
    expect((await flee(['maxrange=40'])).isAfter).toBe(true);
    expect((await flee(['maxrange=8'])).isAfter).toBe(false);
  });

  it('stays on its tile if it never moves', async () => {
    const { x, z } = await flee(['maxrange=40', 'moverestrict=nomove']);
    expect([x, z]).toEqual([3225, 3230]);
  });
});

describe('what is worn', () => {
  it('has the number of its place, whatever else is worn', async () => {
    const more = (text: string) =>
      text
        .replace('name=Bronze dagger', 'name=Bronze dagger\niop2=Wield\nwearpos=righthand')
        .replace('name=Bronze pickaxe', 'name=Bronze pickaxe\niop2=Wield\nwearpos=hat');
    const land = new Land(changed('scripts/all.obj', more));
    const items = ['Bronze dagger', 'Bronze pickaxe'];
    const game = new Game(land, { start: at(3205, 3205), danger: false, items });
    for (const item of items) {
      const { inventory } = await game.snapshot();
      const target = inventory.find((i) => i.name === item)!.id;
      await game.act({ do: 'interact', target, option: 'Wield' });
    }
    const { worn } = await game.snapshot();
    expect(worn.map(({ id, name }) => [id, name])).toEqual([
      ['w3', 'Bronze dagger'],
      ['w0', 'Bronze pickaxe'],
    ]);
  });
});
