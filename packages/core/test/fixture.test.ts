import { describe, expect, it } from 'vitest';
import { cleanRecording } from '../src/index.ts';
import { snapshot } from './fake-bridge.ts';

describe('cleanRecording', () => {
  it('leaves no names, other players or dates', () => {
    const s = snapshot({
      players: [{ name: 'Zezima', level: 126, x: 1, z: 1 }],
      dialogue: { text: ['Welcome, Big bot!'], canContinue: true, choices: [] },
    });
    const lines = [
      JSON.stringify({ at: 5000, snapshot: { ...s, me: { ...s.me, name: 'Big Bot' } } }),
      JSON.stringify({ at: 5600, events: [{ type: 'message', text: 'big_bot meets Zezima.' }] }),
      '',
    ];
    const clean = cleanRecording(lines);
    expect(clean).toHaveLength(2);
    expect(clean.join()).not.toMatch(/big.?bot|zezima/i);
    expect(JSON.parse(clean[0]!)).toMatchObject({
      at: 0,
      snapshot: { me: { name: 'Player' }, players: [], dialogue: { text: ['Welcome, Player!'] } },
    });
    expect(JSON.parse(clean[1]!)).toMatchObject({ at: 600 });
  });

  it('does not touch words that only contain a name', () => {
    const line = JSON.stringify({ events: [{ type: 'message', text: 'A robot and a bot.' }] });
    expect(cleanRecording([line], ['bot'])[0]).toContain('A robot and a Player.');
  });
});
