import { Library } from '@harness/knowledge';
import { describe, expect, it } from 'vitest';
import type { Land } from '../src/land.ts';
import { Scripted, type World } from '../src/scripted.ts';

/** Only what these scripts ask for. */
function scripted(text: string) {
  const file = { file: 'x.rs2', text: text.replace(/^ +/gm, '') };
  const library = new Library({ files: (kind: string) => (kind === 'rs2' ? [file] : []) } as never);
  const land = { library, quests: [{ variable: 'cake' }], windows: new Map() } as unknown as Land;
  const world = { tick: () => 1 } as unknown as World;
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
