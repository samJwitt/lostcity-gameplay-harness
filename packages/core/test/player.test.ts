import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { eventsBetween, NotPlaying, Player, Recorder } from '../src/index.ts';
import { fakeBridge, item, npc, snapshot } from './fake-bridge.ts';

const running = () => new AbortController().signal;

describe('eventsBetween', () => {
  it('tells of a quest that changes, but not of the list that fills in', () => {
    const at = (started: string[], done: string[]) => snapshot({ quests: { started, done } });
    expect(eventsBetween(at(['A'], []), at(['B'], ['A']))).toEqual([
      { type: 'quest_started', quest: 'B' },
      { type: 'quest_done', quest: 'A' },
    ]);
    expect(eventsBetween(at([], []), at(['A', 'B'], ['C']))).toEqual([]);
    expect(eventsBetween(snapshot(), at([], ['C']))).toEqual([]);
  });

  it('reports experience, levels, items and damage', () => {
    const before = snapshot({ inventory: [item('i0', 'Tin ore')] });
    const after = snapshot({
      stats: { hitpoints: { level: 10, now: 7, xp: 1154 }, mining: { level: 2, now: 2, xp: 90 } },
      inventory: [item('i0', 'Copper ore'), item('i1', 'Copper ore')],
    });
    expect(eventsBetween(before, after)).toEqual([
      { type: 'xp', skill: 'mining', gained: 90 },
      { type: 'level_up', skill: 'mining', level: 2 },
      { type: 'item_lost', item: 'Tin ore', count: 1 },
      { type: 'item_gained', item: 'Copper ore', count: 2 },
      { type: 'hp', from: 10, to: 7 },
    ]);
  });

  it('does not call equipping something a loss', () => {
    const before = snapshot({ inventory: [item('i0', 'Bronze dagger')] });
    const after = snapshot({ worn: [item('w3', 'Bronze dagger')] });
    expect(eventsBetween(before, after)).toEqual([]);
  });

  it('reports each message once, and an attacker once', () => {
    const rat = npc('n1', 'Giant rat', ['Attack'], { level: 3, target: 'me' });
    const before = snapshot({ messages: [{ seq: 4, text: 'Old.' }] });
    const after = snapshot({
      npcs: [rat],
      messages: [
        { seq: 4, text: 'Old.' },
        { seq: 5, text: 'New.' },
      ],
    });
    expect(eventsBetween(before, after)).toEqual([
      { type: 'message', text: 'New.' },
      { type: 'npc_targeting_me', npc: 'n1' },
    ]);
    expect(eventsBetween(after, after)).toEqual([]);
  });
});

describe('Player', () => {
  it('waits until the character has finished', async () => {
    let left = 8;
    const t = fakeBridge(
      snapshot(),
      () => ({}),
      (s) => {
        left--;
        const me = { ...s.me, animating: left > 0 && left < 7 };
        return left === 0 ? { me, inventory: [item('i0', 'Logs')] } : { me };
      },
    );
    const player = new Player(t.bridge, running());
    const outcome = await player.do({ do: 'interact', target: 'l1', option: 'Chop down' });
    expect(outcome).toMatchObject({
      status: 'ok',
      events: [{ type: 'item_gained', item: 'Logs', count: 1 }],
    });
    expect(left).toBeLessThanOrEqual(-2);
  });

  it('has taken something once it is gone, though the character fights on', async () => {
    const bones = { ...item('g1', 'Bones', ['Take']), x: 3101, z: 3095, steps: 1 };
    const { bridge } = fakeBridge(
      snapshot({ ground: [bones] }),
      () => ({ ground: [], inventory: [item('i0', 'Bones')] }),
      ({ me, tick }) => ({ me: { ...me, animating: tick % 2 === 0 } }),
    );
    const player = new Player(bridge, running());
    const outcome = await player.do({ do: 'interact', target: 'g1', option: 'Take' });
    expect(outcome).toMatchObject({ status: 'ok', reason: 'It is gone.' });
    expect(player.now!.tick).toBeLessThan(5);
  });

  it('fails when the game says no', async () => {
    const t = fakeBridge(snapshot(), () => ({
      messages: [{ seq: 1, text: "I can't reach that!" }],
    }));
    const outcome = await new Player(t.bridge, running()).do({ do: 'walk', x: 1, z: 1 });
    expect(outcome).toMatchObject({ status: 'failed', reason: "I can't reach that!" });
  });

  it('sees that something was equipped', async () => {
    const dagger = item('i0', 'Bronze dagger', ['Wield']);
    const t = fakeBridge(snapshot({ inventory: [dagger] }), () => ({
      inventory: [],
      worn: [{ ...dagger, id: 'w3' }],
    }));
    const outcome = await new Player(t.bridge, running()).do({
      do: 'interact',
      target: 'i0',
      option: 'Wield',
    });
    expect(outcome.status).toBe('ok');
  });

  it('gives up on an action without any effect', async () => {
    const t = fakeBridge(snapshot(), () => ({}));
    const outcome = await new Player(t.bridge, running()).do({ do: 'close' });
    expect(outcome).toMatchObject({ status: 'timeout', reason: 'Nothing happened.' });
  });

  it('blames a death only on whoever has attacked just before', async () => {
    const rat = npc('n1', 'Rat', ['Attack'], { level: 1, target: 'me' });
    const killer = async (left: number) => {
      const t = fakeBridge(
        snapshot({ npcs: [rat] }),
        () => ({}),
        (s) => ({
          ...(s.tick >= left && { npcs: [] }),
          ...(s.tick === 40 && { messages: [{ seq: 1, text: 'Oh dear, you are dead!' }] }),
        }),
      );
      const player = new Player(t.bridge, running());
      while (!player.death) await player.next();
      return player.death.by;
    };
    expect(await killer(38)).toEqual({ name: 'Rat', level: 1 });
    // It was poison, long after.
    expect(await killer(10)).toBeNull();
  });

  it('returns as soon as the game wants an answer', async () => {
    const t = fakeBridge(snapshot(), () => ({
      dialogue: { text: ['Hello.'], canContinue: true, choices: [] },
    }));
    const player = new Player(t.bridge, running());
    await player.do({ do: 'interact', target: 'n1', option: 'Talk-to' });
    expect(player.now!.tick).toBe(2);
  });

  it('waits while the world is loading', async () => {
    const t = fakeBridge(snapshot(), () => ({}));
    const { snapshot: look } = t.bridge;
    let looks = 0;
    t.bridge.snapshot = async () => (++looks <= 3 ? null : look());
    await new Player(t.bridge, new AbortController().signal).next();
    expect(looks).toBe(4);
  });

  it('stops when told to', async () => {
    const abort = new AbortController();
    const t = fakeBridge(snapshot(), () => {
      abort.abort();
      return {};
    });
    await expect(new Player(t.bridge, abort.signal).do({ do: 'close' })).rejects.toThrow(
      NotPlaying,
    );
  });
});

describe('Recorder', () => {
  it('writes a line for each entry and removes old days only', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'harness-recordings-'));
    await writeFile(path.join(dir, '2026-12-01.jsonl'), '{}\n');
    await writeFile(path.join(dir, 'notes.txt'), 'mine');
    const recorder = new Recorder(
      dir,
      () => 7,
      () => Date.UTC(2026, 11, 24, 12),
    );
    recorder.add({ action: { do: 'close' } });
    recorder.add({ events: [] });
    await recorder.done();
    expect((await readdir(dir)).sort()).toEqual(['2026-12-24.jsonl', 'notes.txt']);
    const lines = (await readFile(path.join(dir, '2026-12-24.jsonl'), 'utf8')).trim().split('\n');
    expect(lines.map((line) => JSON.parse(line) as object)).toMatchObject([
      { action: { do: 'close' } },
      { events: [] },
    ]);
  });
});
