import { describe, expect, it } from 'vitest';
import { filesFrom, openContent } from '../src/content.ts';
import { readRewards } from '../src/rewards.ts';
import { Library } from '../src/runescript.ts';

describe('what a treasure trail brings', () => {
  const content = openContent(
    filesFrom(
      new Map([
        ['pack/obj.pack', '1=hat\n2=cert_fish\n3=fish'],
        ['scripts/all.obj', '[hat]\nname=Hat\ncost=1000\n[fish]\nname=Fish\ncost=10'],
        [
          'scripts/all.rs2',
          `
[proc,trail_clue_easy_reward]
if (random(4) = 0) {
  inv_add(trail_rewardinv, hat, 1);
} else {
  inv_add(trail_rewardinv, cert_fish, 10);
}
~trail_complete;
`,
        ],
      ]),
    ),
  );

  it('is the average of what its script draws, with noted items worth as much', () => {
    const { easy, ...rest } = readRewards(content, new Library(content));
    // A quarter of 1000 and three quarters of 100 are 325.
    expect(easy!.worth).toBeGreaterThan(300);
    expect(easy!.worth).toBeLessThan(350);
    expect(easy).toMatchObject({ often: [100, 1000], mostly: ['Hat', 'Fish'] });
    expect(rest).toEqual({});
    expect(readRewards(content, new Library(content)).easy).toEqual(easy);
  });
});
