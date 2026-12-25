import { describe, expect, it } from 'vitest';
import { cubeAnswer, PLANT_TICKS, Player, runSkill } from '../src/index.ts';
import { fakeBridge, item, npc, snapshot } from './fake-bridge.ts';

describe('the strange plant', () => {
  it('is picked when it is ripe, before it attacks', async () => {
    let picked: number | null = null;
    const plant = npc('n1', 'Strange plant', ['Pick'], { kind: 407, steps: 1 });
    const t = fakeBridge(snapshot({ npcs: [plant] }), (a, s) => {
      if (a.do !== 'interact' || a.option !== 'Pick') return {};
      picked = s.tick;
      return { npcs: [], inventory: [item('i0', 'Strange fruit')] };
    });
    const player = new Player(t.bridge, new AbortController().signal);
    const interrupt = () => (picked !== null || player.now!.tick > 200 ? 'Enough.' : null);
    await runSkill(player, 'wait', { condition: '', limit_seconds: 600 }, { interrupt });
    expect(picked).toBeGreaterThanOrEqual(PLANT_TICKS);
    expect(picked).toBeLessThan(PLANT_TICKS + 10);
  });
});

describe('the strange box', () => {
  // A blue star in the middle, a red circle at the side, a yellow halfmoon on top.
  const models = [3083, 3075, 3091];
  it('is answered by the pictures', () => {
    expect(cubeAnswer('What colour is the Circle?', models)).toBe(1);
    expect(cubeAnswer('What colour is the Halfmoon?', models)).toBe(2);
    expect(cubeAnswer('Which shape is Blue?', models)).toBe(0);
  });

  it('is not answered if the pictures are not known', () => {
    expect(cubeAnswer('Which shape is Blue?', [])).toBeNull();
    expect(cubeAnswer('Which shape is Green?', models)).toBeNull();
    // Numbers that have nothing to do with it are passed over.
    expect(cubeAnswer('Which shape is Red?', [5, ...models])).toBe(1);
  });
});
