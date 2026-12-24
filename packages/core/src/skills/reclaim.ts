import { flee } from './flee.ts';
import { done, type Skill } from './skill.ts';
import { loot } from './simple.ts';
import { travelTo } from './travel.ts';

/** Fetch what was lost where the character died. Started by code, not by the model. */
export const reclaim: Skill<{ x: number; z: number; level: number; items: string[] }> = {
  async run(ctx, { x, z, level, items }) {
    // In and out again: whoever did it may still be there.
    ctx.hurry = true;
    const there = await travelTo(ctx, { name: 'where the character died', x, z, level }, 3);
    if (there.status !== 'done') return there;
    ctx.hurry = true;
    const got = await loot.run(ctx, { items, radius: 8 });
    await flee(ctx.player, null);
    return got.status === 'done' ? done(`${got.reason} The things lost at death are back.`) : got;
  },
};
