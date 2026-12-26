import { Library } from '@harness/knowledge';
import { describe, expect, it } from 'vitest';
import type { Land } from '../src/land.ts';
import { Scripted, type Actor, type World } from '../src/scripted.ts';

/** Only what these scripts ask for. */
function scripted(text: string, more: object = {}) {
  const file = { file: 'x.rs2', text: text.replace(/^ +/gm, '') };
  const library = new Library({ files: (kind: string) => (kind === 'rs2' ? [file] : []) } as never);
  const parts = { library, windows: new Map(), creatures: new Map(), usual: () => '4' };
  const land = { ...parts, quests: [{ variable: 'cake' }] } as unknown as Land;
  const world = { tick: () => 1, ...more } as unknown as World;
  return new Scripted(land, world, []);
}

describe('a script of a character', () => {
  const text = `
    [ai_queue3,ogre]
    if (p_finduid(uid) = true) {
      ~chatnpc("Well done.");
      %cake = 2;
      return;
    }
    %missed = 1;
    [opnpc1,baker]
    ~chatnpc("Hello.");
    %cake = 1;`;

  it('takes hold of the player, who then has to read what it says', () => {
    const game = scripted(text);
    game.atOnce('ai_queue3,ogre', {});
    expect(game.wait).toMatchObject({ kind: 'page', text: 'Well done.' });
    expect(game.get('cake')).toBe(0);
    game.answer(1);
    expect([game.wait, game.get('cake')]).toEqual([null, 2]);
  });

  it('attacks in its own way, with fire as hard as its script says', () => {
    const taken: number[] = [];
    const hits: string[] = [];
    const more = {
      hurt: (n: number) => taken.push(n),
      hit: (_: unknown, how: string) => hits.push(how),
    };
    const game = scripted(
      `
      [ai_opplayer2,drake]
      if (%npc_action_delay > map_clock) return;
      %npc_action_delay = add(map_clock, 4);
      ~damage_self(7);
      ~npc_meleeattack;`,
      more,
    );
    const drake = { key: 1, type: 'drake' } as unknown as Actor;
    expect(game.fight(drake, 'ai_opplayer2,drake')).toBe(true);
    // It has to wait before the next one.
    expect(game.fight(drake, 'ai_opplayer2,drake')).toBe(false);
    expect([taken, hits]).toEqual([[7], ['blow']]);
  });

  it('does not take him out of a talk', () => {
    const game = scripted(text);
    game.start('opnpc1,baker', {});
    game.atOnce('ai_queue3,ogre', {});
    expect(game.wait).toMatchObject({ text: 'Hello.' });
    expect(game.get('missed')).toBe(1);
    game.answer(1);
    expect(game.get('cake')).toBe(1);
  });
});
