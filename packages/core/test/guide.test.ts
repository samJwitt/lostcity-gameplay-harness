import { describe, expect, it } from 'vitest';
import { guideSchema, type QuestFacts, type World } from '@harness/protocol';
import { findQuest, freshMemory, itemsToGet, nextStep } from '../src/quests/guide.ts';
import { stagesFor } from '../src/quests/stage.ts';
import { Player } from '../src/index.ts';
import { fakeBridge, item, snapshot } from './fake-bridge.ts';

const guide = guideSchema.parse({
  ...{ id: 'cake', name: 'The Cake', requires: {}, minutes: 5 },
  items: [{ item: 'Coins', count: 5, how: 'work' }],
  steps: [
    { id: 'start', when: { stage: 0 }, do: { talk: 'Baker', choose: ['Yes.'] } },
    {
      id: 'buy',
      when: { stage: 1, lacks: ['Egg'] },
      needs: { Coins: 5 },
      do: { talk: 'Farmer' },
      done: { has: { Egg: 1 } },
    },
    { id: 'pull', when: { stage: 1, before: ['pull'] }, do: { interact: 'Lever', option: 'Pull' } },
    { id: 'give', when: { stage: [1, 2] }, needs: { Egg: 1 }, do: { talk: 'Baker' } },
  ],
});
const having = (...names: string[]) =>
  snapshot({ inventory: names.map((name, i) => item(`i${i}`, name)) });

describe('a guide', () => {
  it('has a next step for every stage and bag', () => {
    const memory = freshMemory(1);
    const next = (at: number[], ...bag: string[]) =>
      nextStep(guide, at, having(...bag), memory)?.id;
    expect(next([0])).toBe('start');
    expect(next([1])).toBe('buy');
    expect(next([1], 'Egg')).toBe('pull');
    memory.after.push('pull');
    expect(next([1], 'Egg')).toBe('give');
    expect(next([5])).toBeUndefined();
  });

  it('knows what is still to be brought', () => {
    expect(itemsToGet(guide, [0], having(), { Coins: 2 })).toEqual([
      { item: 'Coins', count: 5, how: 'work', inBank: 2 },
    ]);
    // The egg is there, so nothing has to be paid any more.
    expect(itemsToGet(guide, [1], having('Egg'), null)).toEqual([]);
  });

  it('says what is wrong with a step that does two things at once', () => {
    const step = { id: 'x', when: {}, do: { talk: 'Baker', take: 'Egg' } };
    expect(() => guideSchema.parse({ ...guide, steps: [step] })).toThrow('Exactly one of');
  });
});

describe('what a quest needs', () => {
  it('is not eaten', () => {
    const { bridge } = fakeBridge(having('Cabbage'), () => ({}));
    const player = new Player(bridge, new AbortController().signal);
    const cabbage = item('i0', 'Cabbage', ['Eat']);
    expect(player.isMeal(cabbage)).toBe(true);
    player.kept = new Set(['Cabbage']);
    expect(player.isMeal(cabbage)).toBe(false);
  });
});

describe('quests', () => {
  const quest = (key: string, name: string) =>
    ({ key, name, stages: [], complete: 9 }) as unknown as QuestFacts;
  const world = {
    quests: [quest('priest', 'The Restless Ghost'), quest('hero', "Hero's Quest")],
  } as unknown as World;

  it.each(['the restless ghost', 'Restless Ghost', 'priest', 'The Restless Ghost quest'])(
    'finds "%s"',
    (text) => expect(findQuest(world, text)?.key).toBe('priest'),
  );

  it('tells the stage from the journal, or the stages that say the same', () => {
    const facts = {
      ...quest('x', 'X'),
      stages: [
        { at: 1, texts: ['I should talk to the old man by the river about his lost boat.'] },
        { at: 2, texts: ['I found the boat. I should bring it back to the old man.'] },
        { at: 3, texts: ['I found the boat. I should bring it back to the old man.'] },
      ],
    };
    const say = (text: string) => stagesFor(facts, text);
    expect(say('I should talk to the old man by the river about his lost boat.')).toEqual([1]);
    expect(say('I found the boat. I should bring it back to the old man.')).toEqual([2, 3]);
    expect(say('Something else entirely is written on this page of the book.')).toEqual([]);
  });
});
