import { describe, expect, it } from 'vitest';
import { project } from '../src/index.ts';
import { BASE, fakeClient } from './fake-client.ts';

/** A camera ten tiles south of the character, looking north and down at it. */
const camera = {
  camX: 50.5 * 128,
  camZ: 40.5 * 128,
  camY: -10 * 128,
  camPitch: 256, // an eighth of a turn
  camYaw: 0,
};

describe('project', () => {
  const { client } = fakeClient(camera);
  const at = (x: number, z: number, height = 0) => project(client, BASE.x + x, BASE.z + z, height);

  it('finds the place in the middle of the view', () => {
    const middle = at(50, 50)!;
    expect(middle.x).toBeCloseTo(4 + 256);
    expect(middle.y).toBeCloseTo(4 + 167);
  });

  it('puts what is east to the right, what is far or high further up', () => {
    const middle = at(50, 50)!;
    expect(at(52, 50)!.x).toBeGreaterThan(middle.x);
    expect(at(50, 53)!.y).toBeLessThan(middle.y);
    expect(at(50, 50, 100)!.y).toBeLessThan(middle.y);
  });

  it('knows what is not in view', () => {
    expect(at(50, 20)).toBeNull(); // behind the camera
    expect(at(90, 50)).toBeNull(); // far to the side
    expect(at(-5, 50)).toBeNull(); // not loaded
  });
});
