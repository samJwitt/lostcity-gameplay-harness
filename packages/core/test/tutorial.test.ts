import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '@harness/protocol';
import { doorTowards, Pilot, tutorialStep } from '../src/index.ts';
import { fakeBridge, item, npc, snapshot, thing } from './fake-bridge.ts';

const at = (title: string, text = '', change: Partial<Snapshot> = {}) =>
  snapshot({ tutorial: { title, text }, ...change });
const act = (s: Snapshot) => {
  const step = tutorialStep(s);
  return typeof step === 'object' && 'act' in step ? step.act : step;
};
const talk = (choices: string[]) => ({ text: ['?'], canContinue: false, choices });

describe('tutorialStep', () => {
  it('reads dialogue before anything else', () => {
    const dialogue = { text: ['Hi'], canContinue: true, choices: [] };
    expect(act(at('Combat.', '', { dialogue }))).toEqual({ do: 'continue' });
  });

  it('plays the tutorial instead of skipping it', () => {
    const dialogue = talk(['Yes please.', 'No, thank you.']);
    expect(act(at('Getting started', '', { dialogue }))).toEqual({ do: 'choose', option: 2 });
  });

  it('agrees to open the bank and to leave for the mainland', () => {
    const dialogue = talk(['Yes.', 'No thanks.']);
    expect(act(at('Banking.', '', { dialogue }))).toEqual({ do: 'choose', option: 1 });
    expect(act(at('You have almost completed the tutorial!', '', { dialogue }))).toEqual({
      do: 'choose',
      option: 1,
    });
  });

  it('opens a flashing tab', () => {
    expect(act(at('Combat interface.', '', { flashingTab: 'combat' }))).toEqual({
      do: 'tab',
      tab: 'combat',
    });
  });

  it('turns run on even if the page about the tab stays after opening it', () => {
    const run = { component: 153, kind: 'select', text: 'Select' } as const;
    const side = {
      component: 147,
      text: [],
      buttons: [
        { ...run, component: 152, sets: { variable: 173, value: 0 } },
        { ...run, sets: { variable: 173, value: 1 } },
      ],
      items: [],
      design: false,
    };
    const page = "It's only a short distance to the next guide.";
    expect(act(at(page, '', { flashingTab: 'controls' }))).toEqual({ do: 'tab', tab: 'controls' });
    expect(act(at(page, '', { tab: 'controls', side }))).toEqual({ do: 'press', component: 153 });
  });

  it('uses the door that the arrow points at', () => {
    const scenery = [
      thing('l1', 'Door', ['Open'], { x: 3100, z: 3100 }),
      thing('l2', 'Door', ['Open'], { x: 3098, z: 3107 }),
    ];
    const hint = { x: 3098, z: 3107 };
    expect(act(at('Interacting with scenery', '', { scenery, hint }))).toEqual({
      do: 'interact',
      target: 'l2',
      option: 'Open',
    });
  });

  it('walks towards an instructor who is out of view, in stretches', () => {
    expect(act(at('', 'Follow the path to the chapel and enter it.'))).toEqual({
      do: 'walk',
      x: 3125,
      z: 3106,
    });
    const far = snapshot({ tutorial: { title: 'Your final instructor!', text: '' } });
    expect(act({ ...far, me: { ...far.me, x: 3091 } })).toMatchObject({ do: 'walk', x: 3116 });
  });

  it('opens the gate when the instructor is behind it', () => {
    const s = at("Well done, you've made your first kill!", '', {
      npcs: [npc('n1', 'Combat Instructor', ['Talk-to'], { steps: null, x: 3105, z: 3095 })],
      scenery: [thing('l1', 'Gate', ['Open'])],
    });
    expect(act(s)).toMatchObject({ target: 'l1', option: 'Open' });
  });

  it('prefers a door near the goal to the one it just came through', () => {
    const s = snapshot({
      scenery: [
        thing('l1', 'Door', ['Open'], { x: 3130, z: 3124, steps: 0 }),
        thing('l2', 'Large door', ['Open'], { x: 3129, z: 3107, steps: 20 }),
      ],
    });
    expect(
      doorTowards({ ...s, me: { ...s.me, x: 3130, z: 3124 } }, { x: 3125, z: 3106 }),
    ).toMatchObject({ act: { target: 'l2' } });
  });

  it('leaves doors alone that are farther from the goal than the character is', () => {
    const doorAt = (x: number) =>
      doorTowards(
        snapshot({ scenery: [thing('l1', 'Door', ['Open'], { x, z: 3095, steps: 3 })] }),
        { x: 3103, z: 3095 },
      );
    expect(doorAt(3110)).not.toBeNull();
    expect(doorAt(3115)).toBeNull();
  });

  it('makes a fire again if it went out before the shrimps were cooked', () => {
    const inventory = [
      item('i0', 'Raw shrimps'),
      item('i1', 'Tinderbox'),
      item('i2', 'Logs'),
      item('i3', 'Bronze axe'),
    ];
    const fire = thing('l5', 'Fire', []);
    expect(act(at('Cooking your shrimp.', '', { inventory, scenery: [fire] }))).toEqual({
      do: 'use',
      item: 'i0',
      target: 'l5',
    });
    expect(act(at('Cooking your shrimp.', '', { inventory }))).toEqual({
      do: 'use',
      item: 'i1',
      target: 'i2',
    });
  });

  it('tells the two "It\'s tin." pages apart', () => {
    const scenery = [thing('l1', 'Rocks', ['Mine', 'Prospect'], { x: 3086, z: 9501 })];
    const npcs = [npc('n1', 'Mining Instructor', ['Talk-to'])];
    const hint = { x: 3086, z: 9501 };
    const s = (text: string) => at("It's tin.", text, { scenery, npcs, hint });
    expect(act(s('So you know there is tin, try prospecting the brown ones next.'))).toEqual({
      do: 'interact',
      target: 'l1',
      option: 'Prospect',
    });
    expect(act(s('Talk to the mining instructor to find out.'))).toMatchObject({ target: 'n1' });
  });

  it('leaves a rat alone while it is fighting it', () => {
    const rat = npc('n1', 'Giant rat', ['Attack'], { level: 3 });
    expect(act(at('Attacking.', '', { npcs: [rat] }))).toMatchObject({ option: 'Attack' });
    const s = at('Sit back and watch.', '', { npcs: [{ ...rat, health: 0.5, target: 'me' }] });
    expect(act({ ...s, me: { ...s.me, target: 'n1' } })).toBe('wait');
  });

  it('shoots the nearest rat over the railings, and another one if that does not work', () => {
    const rat = (id: string, x: number, z: number) =>
      npc(id, 'Giant rat', ['Attack'], { level: 3, steps: null, x, z });
    const s = at('Rat ranging.', '', {
      npcs: [rat('n1', 3098, 9515), rat('n2', 3105, 9515), rat('n3', 3107, 9514)],
      worn: [item('w13', 'Bronze arrow', [], 50)],
    });
    const by = (x: number, z: number, target: string | null = null) =>
      act({ ...s, me: { ...s.me, x, z, target } });
    expect(by(3094, 9503)).toEqual({ do: 'walk', x: 3108, z: 9512 });
    expect(by(3108, 9512)).toMatchObject({ target: 'n3', option: 'Attack' });
    expect(by(3108, 9512, 'n3')).toMatchObject({ target: 'n2' });
  });

  it('is finished on the mainland, and says when it does not understand', () => {
    const home = snapshot();
    expect(tutorialStep({ ...home, me: { ...home.me, x: 3222, z: 3222 } })).toBe('finished');
    expect(tutorialStep(at('Something new'))).toEqual({
      stuck: 'Unknown instruction: Something new',
    });
  });
});

/** States from real runs in which the script once got stuck. */
describe('recorded situations', () => {
  const [behindGate, atInstructor] = readFileSync(
    new URL('fixtures/tutorial-ranging.jsonl', import.meta.url),
    'utf8',
  )
    .trim()
    .split('\n')
    .map((line) => (JSON.parse(line) as { snapshot: Snapshot }).snapshot);

  it('goes back through the gate it came from to reach the rats', () => {
    const railings = { x: 3108, z: 9512 };
    expect(act(behindGate!)).toEqual({ do: 'walk', ...railings });
    const door = doorTowards(behindGate!, railings)!;
    expect(
      behindGate!.scenery.find((l) => 'target' in door.act && l.id === door.act.target),
    ).toMatchObject({ name: 'Gate', x: 3094 });
  });

  it('goes to the railings instead of shooting at a rat behind the rocks', () => {
    expect(act(atInstructor!)).toEqual({ do: 'walk', x: 3108, z: 9512 });
  });
});

describe('Pilot', () => {
  /** Chop, light, then leave the island. */
  function island(chopWorks = () => true) {
    let job = 0;
    const tree = thing('l1', 'Tree', ['Chop down']);
    const tools = [item('i0', 'Bronze axe'), item('i1', 'Tinderbox')];
    return fakeBridge(
      at('Cut down a tree', '', { scenery: [tree], inventory: tools }),
      (action, s) => {
        if (action.do === 'interact' && chopWorks()) {
          job = 5;
          return { tutorial: { title: 'Please wait...', text: '' } };
        }
        if (action.do === 'use') return { tutorial: null, me: { ...s.me, x: 3222, z: 3222 } };
        return {};
      },
      (s) => {
        if (job === 0) return {};
        job--;
        const me = { ...s.me, animating: job > 0 };
        if (job > 0) return { me };
        const inventory = [...tools, item('i2', 'Logs')];
        return { me, inventory, tutorial: { title: 'Building a fire', text: '' } };
      },
    );
  }
  const finish = async (pilot: Pilot) => {
    for (let i = 0; i < 200 && !pilot.finished; i++) {
      pilot.tick(true);
      await new Promise((done) => setTimeout(done, 5));
    }
  };

  it('follows the instructions to the end', async () => {
    const t = island();
    const pilot = new Pilot({ bridge: t.bridge });
    await finish(pilot);
    expect(pilot).toMatchObject({ finished: true, activity: 'Tutorial Island is finished' });
    expect(t.actions.map((a) => a.do)).toEqual(['interact', 'use']);
  });

  it('moves aside when the same thing keeps failing, then goes on', async () => {
    let tries = 0;
    const t = island(() => ++tries > 6);
    const pilot = new Pilot({ bridge: t.bridge });
    await finish(pilot);
    expect(pilot.finished).toBe(true);
    expect(t.actions.map((a) => a.do)).toContain('walk');
  });

  it('opens the door when there is no way to where it is going', async () => {
    let open = false;
    const instructor = npc('n1', 'Quest Guide', ['Talk-to'], { x: 3084, z: 3124 });
    const t = fakeBridge(
      at('', 'Talk with the Quest Guide.', { scenery: [thing('l1', 'Door', ['Open'])] }),
      (action, s) => {
        if (action.do === 'walk') {
          return open
            ? { npcs: [instructor], me: { ...s.me, x: action.x, z: action.z } }
            : { ok: false, reason: 'no_path', detail: 'No open path.' };
        }
        if (action.do === 'interact' && action.target === 'l1') {
          open = true;
          return { me: { ...s.me, x: s.me.x + 1 } };
        }
        return { tutorial: null, me: { ...s.me, x: 3222, z: 3222 } };
      },
    );
    const pilot = new Pilot({ bridge: t.bridge });
    await finish(pilot);
    expect(pilot.finished).toBe(true);
    expect(t.actions).toMatchObject([
      { do: 'walk' },
      { do: 'interact', target: 'l1' },
      { do: 'walk' },
      { do: 'interact', target: 'n1' },
    ]);
  });

  it('begins nothing while the world loads, but does not stop for it', async () => {
    const t = island(() => false);
    // It tries for ever, without the long breaks.
    const sleep = () => new Promise<void>((done) => setTimeout(done, 1));
    const pilot = new Pilot({ bridge: t.bridge, sleep });
    pilot.tick(true, false, false);
    await new Promise((done) => setTimeout(done, 30));
    expect(t.actions).toEqual([]);
    pilot.tick(true);
    await vi.waitFor(() => expect(t.actions.length).toBeGreaterThan(0), 5000);
    pilot.tick(true, false, false);
    const { length } = t.actions;
    await vi.waitFor(() => expect(t.actions.length).toBeGreaterThan(length), 5000);
    pilot.tick(false);
  });

  it('stops at once when it may not play', async () => {
    const t = island(() => false);
    const pilot = new Pilot({ bridge: t.bridge });
    pilot.tick(true);
    await new Promise((done) => setTimeout(done, 20));
    pilot.tick(false);
    await new Promise((done) => setTimeout(done, 20));
    const { length } = t.actions;
    await new Promise((done) => setTimeout(done, 50));
    expect(t.actions).toHaveLength(length);
    expect(pilot.activity).toBeNull();
  });
});
