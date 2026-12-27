import { findLamp } from '../random-events.ts';
import { pick } from './simple.ts';
import { blocked, windowChoices, type Skill } from './skill.ts';

/** In a fight, the window may be closed again before anything is picked. */
const TRIES = 3;

/** Rub a genie's lamp for experience in a skill. Started by code, not by the model. */
export const useLamp: Skill<{ skill: string }> = {
  windows: true,
  check: (s) => (findLamp(s) ? null : 'There is no lamp in the bag.'),
  async run(ctx, { skill }) {
    const { player } = ctx;
    ctx.ownDialogue = true;
    const choice = () =>
      windowChoices(player.now!).find((b) => b.text.toLowerCase().includes(skill.toLowerCase()));
    for (let i = 0; i < TRIES && !choice(); i++) {
      const lamp = findLamp(player.now!);
      if (!lamp) return blocked('The lamp is gone.');
      await player.do({ do: 'interact', target: lamp.id, option: 'Rub' }, () =>
        choice() ? 'The lamp asks for a skill.' : null,
      );
    }
    const button = choice();
    return button ? pick(ctx, button) : blocked(`The lamp did not ask for ${skill}.`);
  },
};
