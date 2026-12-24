import { describe, expect, it } from 'vitest';
import { cubeAnswer } from '../src/index.ts';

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
