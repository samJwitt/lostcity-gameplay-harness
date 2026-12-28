import { describe, expect, it } from 'vitest';
import type { GameClient } from '../src/index.ts';
import { distances, stepsToTile } from '../src/index.ts';
import { createGame } from '../src/game.ts';
import { BASE, com, entity, fakeClient, layer } from './fake-client.ts';

function setup(change: Partial<GameClient> = {}) {
  const t = fakeClient({ ingame: true, sceneState: 2, ...change });
  let now = 1000;
  let inCharge = true;
  const clock = {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
      game.poll();
    },
  };
  const game = createGame(t.parts, clock, () => inCharge);
  /** Data arrives from the server. */
  const packet = () => {
    now += 600;
    t.client.timeoutTimer = now;
    game.poll();
  };
  packet();
  return {
    ...t,
    game,
    packet,
    now: () => now,
    owner: () => void (inCharge = false),
    async look() {
      packet();
      return (await game.snapshot())!;
    },
  };
}

const npc = (x: number, z: number, change: object = {}) => ({
  ...entity(x, z, change),
  type: { id: 5, name: 'Giant rat', op: [null, 'Attack', null, null, null], vislevel: 3, size: 1 },
});

describe('snapshot', () => {
  it('reads the character, skills and world positions', async () => {
    const t = setup();
    expect(await t.look()).toMatchObject({
      settled: true,
      me: { name: 'Bot', x: BASE.x + 50, z: BASE.z + 50, moving: false, target: null },
      stats: { defence: { level: 10, now: 7, xp: 1154 } },
    });
  });

  it('is null until the world has loaded', async () => {
    expect(await setup({ sceneState: 1 }).look()).toBeNull();
  });

  it('waits for the next data from the server', async () => {
    const t = setup();
    const first = await t.look();
    const before = t.now();
    const second = await t.game.snapshot(); // no new data comes
    expect(t.now() - before).toBeGreaterThanOrEqual(1500);
    expect(second!.tick).toBe(first.tick);
  });

  it('keeps the ID of an NPC while it stays in view', async () => {
    const t = setup({ npc: [null, npc(52, 50)], npcCount: 1, npcIds: [1] });
    const [rat] = (await t.look()).npcs;
    expect(rat).toMatchObject({ name: 'Giant rat', options: ['Attack'], steps: 1, target: null });
    expect(rat).toMatchObject({ kind: t.client.npc[1]!.type!.id, animation: null });
    t.client.npc = [null, npc(55, 50, { faceEntity: 32768 + 9, primaryAnim: 860 })];
    const [moved] = (await t.look()).npcs;
    expect(moved).toMatchObject({ id: rat!.id, steps: 4, target: 'me', animation: 860 });
  });

  it('shows no way to something behind a wall', async () => {
    const t = setup();
    t.scenery(60, 50, 3);
    // Close off the tiles around it.
    for (let x = 58; x <= 62; x++) {
      for (let z = 48; z <= 52; z++) {
        if (x === 58 || x === 62 || z === 48 || z === 52) t.flags[x * 104 + z] = 0x100;
      }
    }
    expect((await t.look()).scenery[0]).toMatchObject({ name: 'Tree', steps: null });
  });

  it('reads dialogue: text, then choices', async () => {
    const t = setup({ chatModalId: 1 });
    t.show(
      layer(1, 2, 3, 4),
      com(2, { text: '@blu@Hello, %1!' }),
      com(3, { text: 'Click here to continue', buttonType: 6, buttonText: 'Continue' }),
    );
    expect((await t.look()).dialogue).toEqual({
      text: ['Hello, 42!'],
      canContinue: true,
      choices: [],
    });
    t.client.resumedPauseButton = true;
    expect((await t.look()).dialogue!.canContinue).toBe(false);
    t.show(
      com(3, { text: 'Yes.', buttonType: 1, buttonText: 'Ok' }),
      com(4, { text: 'No.', buttonType: 1, buttonText: 'Ok' }),
    );
    expect((await t.look()).dialogue!.choices).toEqual(['Yes.', 'No.']);
  });

  it("numbers the game's messages and leaves out other players' chat", async () => {
    const t = setup();
    t.say(0, 'Welcome.');
    await t.look();
    t.say(2, 'buying gf');
    t.say(0, 'You get some logs.');
    t.say(0, 'You get some logs.');
    expect((await t.look()).messages).toEqual([
      { seq: 1, text: 'Welcome.' },
      { seq: 2, text: 'You get some logs.' },
      { seq: 3, text: 'You get some logs.' },
    ]);
  });
});

describe('act', () => {
  const withItems = () => {
    const t = setup();
    t.client.sideIcon[3] = 10;
    t.client.sideIcon[4] = 12;
    t.show(
      layer(10, 11),
      com(11, {
        type: 2,
        linkObjType: [1, 2, 0, 3],
        linkObjNumber: [1, 1, 0, 1],
        objOps: true,
        objUse: true,
      }),
    );
    return t;
  };

  it('reads from the colours how far the quests are', async () => {
    const t = setup();
    expect((await t.look()).quests).toBeUndefined();
    t.client.sideIcon[2] = 10;
    const quest = (id: number, text: string, colour: number) =>
      com(id, { buttonType: 1, text, colour });
    t.show(
      layer(10, 11, 12, 13, 14),
      com(11, { text: 'Free quests', colour: 0x00ff00 }),
      quest(12, "Cook's Assistant", 0xff0000),
      quest(13, 'Sheep Shearer', 0xf8f800),
      quest(14, "Doric's Quest", 0x00f800),
    );
    expect((await t.look()).quests).toEqual({
      started: ['Sheep Shearer'],
      done: ["Doric's Quest"],
    });
  });

  it('reads from the buttons in their tab which prayers are on', async () => {
    const t = setup();
    expect((await t.look()).prayers).toBeUndefined();
    t.client.sideIcon[5] = 10;
    const prayer = (id: number, variable: number) =>
      com(id, { buttonType: 4, scripts: [[5, variable, 0]], scriptOperand: [1] });
    t.show(layer(10, 11, 12), prayer(11, 95), prayer(12, 97));
    Object.assign(t.client.var, { 95: 0, 97: 1 });
    expect((await t.look()).prayers).toEqual([97]);
  });

  it('uses the menu entry a player would click', async () => {
    const t = setup();
    const typecode = t.scenery(52, 50, 3);
    const { scenery } = await t.look();
    const chop = { do: 'interact', target: scenery[0]!.id, option: 'chop down' } as const;
    expect(await t.game.act(chop)).toEqual({ ok: true });
    expect(t.calls).toEqual([[625, typecode, 52, 50]]);
  });

  it('tells the notes for an item from the item', async () => {
    const t = setup();
    t.client.sideIcon[3] = 10;
    const slots = { type: 2, linkObjType: [1, 4], linkObjNumber: [1, 200] };
    t.show(layer(10, 11), com(11, { ...slots, objOps: true, objUse: true }));
    expect((await t.look()).inventory).toMatchObject([
      { name: 'Logs', count: 1 },
      { name: 'Logs (noted)', count: 200 },
    ]);
  });

  it('says so when the target has gone, and what else is there', async () => {
    const t = setup();
    t.scenery(52, 50, 3);
    t.scenery(55, 50, 3);
    const { scenery } = await t.look();
    t.remove(52, 50);
    expect(
      await t.game.act({ do: 'interact', target: scenery[0]!.id, option: 'Chop down' }),
    ).toEqual({
      ok: false,
      reason: 'stale',
      detail: `${scenery[0]!.id} is no longer in view.`,
      alternatives: [`${scenery[1]!.id} Tree`],
    });
    expect(t.calls).toEqual([]);
  });

  it('refuses an option that is not in the menu', async () => {
    const t = withItems();
    const result = await t.game.act({ do: 'interact', target: 'i3', option: 'Eat' });
    expect(result).toMatchObject({ ok: false, reason: 'no_option' });
    expect(result.ok ? '' : result.detail).toContain('Wield, Drop');
  });

  it('opens the inventory before using an item on another', async () => {
    const t = withItems();
    t.client.activeIcon = 4;
    expect((await t.look()).inventory.map((i) => i.id)).toEqual(['i0', 'i1', 'i3']);
    await t.game.act({ do: 'use', item: 'i1', target: 'i0' });
    expect(t.client.activeIcon).toBe(3);
    expect(t.calls).toEqual([
      [102, 1, 1, 11],
      [398, 0, 0, 11],
    ]);
  });

  it('casts a spell only on what it can be cast on', async () => {
    const t = setup({ npc: [npc(52, 50)], npcCount: 1, npcIds: [0] });
    const typecode = t.scenery(54, 50, 3);
    expect(typecode).not.toBe(0);
    t.client.sideIcon[6] = 20;
    t.show(
      layer(20, 21),
      com(21, { type: 5, buttonType: 2, targetBase: 'Wind Strike', targetMask: 2 }),
    );
    const s = await t.look();
    const cast = (target: string) => t.game.act({ do: 'cast', spell: 'wind strike', target });
    expect(await cast(s.scenery[0]!.id)).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(await cast(s.npcs[0]!.id)).toEqual({ ok: true });
    expect(t.calls).toEqual([
      [274, 0, 0, 21],
      [240, 0, 0, 0],
    ]);
  });

  it('names the items that a window shows as pictures', async () => {
    const t = setup({ mainModalId: 30 });
    const picture = (id: number, model1Type: number, model1Id: number) =>
      com(id, { type: 6, model1Type, model1Id });
    t.show(layer(30, 31, 32, 33), picture(31, 4, 3085), picture(32, 1, 99), picture(33, 4, 3063));
    const { window } = await t.look();
    expect(window?.models).toEqual([3085, 3063]);
    expect(window?.pictures).toEqual({ 32: 99 });
  });

  it('presses only buttons that are on screen and meant for the AI', async () => {
    const t = setup({ mainModalId: 30 });
    t.show(
      layer(30, 31, 32),
      com(31, { buttonType: 1, buttonText: 'Accept', clientCode: 326 }),
      com(32, { buttonType: 1, buttonText: 'Add friend', clientCode: 201 }),
      com(33, { buttonType: 1, buttonText: 'Elsewhere' }),
    );
    expect((await t.look()).window).toMatchObject({ design: true, buttons: [{ component: 31 }] });
    expect(await t.game.act({ do: 'press', component: 32 })).toMatchObject({ ok: false });
    expect(await t.game.act({ do: 'press', component: 33 })).toMatchObject({ ok: false });
    expect(await t.game.act({ do: 'press', component: 31 })).toEqual({ ok: true });
    expect(t.calls).toEqual([[231, 0, 0, 31]]);
  });

  it('walks towards a place outside the loaded area, if that gets it nearer', async () => {
    const t = setup();
    const far = { do: 'walk', near: true, x: BASE.x + 500, z: BASE.z + 50 } as const;
    expect(await t.game.act(far)).toEqual({ ok: true });
    expect(t.calls).toEqual([[102, 50]]);
    const here = { do: 'walk', near: true, x: BASE.x + 50, z: BASE.z + 50 } as const;
    expect(await t.game.act(here)).toMatchObject({ ok: false, reason: 'no_path' });
  });

  it('walks round a place to avoid, one turn at a time, and through it if it must', async () => {
    const t = setup();
    const walk = { do: 'walk', near: true, x: BASE.x + 62, z: BASE.z + 50 } as const;
    const bear = { x: BASE.x + 56, z: BASE.z + 50, radius: 3 };
    await t.game.act({ ...walk, avoid: [bear] });
    const [[x, z]] = t.calls as [[number, number]];
    expect(Math.abs(z - 50)).toBeGreaterThan(3);
    expect(x).toBeLessThan(62);
    await t.game.act({ ...walk, avoid: [{ ...bear, radius: 200 }] });
    expect(t.calls.at(-1)).toEqual([62, 50]);
  });

  it('does at most two things a tick', async () => {
    const t = setup();
    const start = t.now();
    for (let i = 0; i < 6; i++) await t.game.act({ do: 'walk', x: BASE.x + 40, z: BASE.z + 40 });
    expect(t.calls).toHaveLength(6);
    expect(t.now() - start).toBeGreaterThanOrEqual(1200);
  });

  describe('dragging in the bank', () => {
    /** A bank of two columns in a layer that shows two rows, with what lies in its slots. */
    function bank(...slots: number[]) {
      const t = setup({ mainModalId: 40 });
      const grid = com(42, {
        ...{ type: 2, x: 10, width: 2, height: 4, marginX: 15, marginY: 6, objSwap: true },
        linkObjType: slots,
        linkObjNumber: slots.map(() => 1),
      });
      const list = com(41, {
        ...{ type: 0, children: [42], childX: [28], childY: [3] },
        ...{ width: 200, height: 80, scrollHeight: 160 },
      });
      const window = { type: 0, children: [41], childX: [20], childY: [50] };
      t.show(com(40, { ...window, width: 512, height: 334 }), list, grid);
      const drops: { from: number; at: [number, number]; scroll: number }[] = [];
      /** What the client does in each of its rounds. */
      const round = () => {
        const c = t.client;
        if (c.objDragArea === 0 || c.mouseButton !== 0) return;
        c.objDragArea = 0;
        if (!c.objGrabThreshold || c.objDragCycle < 5) return;
        drops.push({ from: c.objDragSlot, at: [c.mouseX, c.mouseY], scroll: list.scrollPos });
      };
      return { ...t, drops, round, grid, list };
    }

    it('takes hold of an item and lets go over the slot of another one', async () => {
      const t = bank(1, 2, 3, 4);
      const moving = t.game.act({ do: 'move', item: 'c42_3', onto: 'c42_0' });
      await Promise.resolve();
      await Promise.resolve();
      expect(t.client).toMatchObject({ objDragArea: 1, objDragComId: 42, objDragSlot: 3 });
      t.round();
      expect(await moving).toEqual({ ok: true });
      // The window is at 4,4, then come the list, the grid, and half a slot.
      expect(t.drops).toEqual([
        { from: 3, at: [4 + 20 + 28 + 10 + 16, 4 + 50 + 3 + 16], scroll: 0 },
      ]);
      expect([t.client.mouseX, t.client.objDragArea]).toEqual([-1, 0]);
    });

    it('scrolls to where it goes, as nobody can let go of it out of sight', async () => {
      const t = bank(1, 2, 3, 4, 1, 2, 3);
      const moving = t.game.act({ do: 'move', item: 'c42_0', onto: 'c42_6' });
      await Promise.resolve();
      await Promise.resolve();
      t.round();
      expect(await moving).toEqual({ ok: true });
      const [drop] = t.drops;
      expect(drop!.scroll).toBeGreaterThan(0);
      // The lower edge of the slot is the lower edge of the list.
      expect(drop!.at[1]).toBe(4 + 50 + 80 - 16);
    });

    it('says so when nothing can be dragged, or the client does not do it', async () => {
      const t = bank(1, 2, 0, 4);
      const onto = (id: string) => t.game.act({ do: 'move', item: 'c42_0', onto: id });
      expect(await onto('c42_2')).toMatchObject({ ok: false, reason: 'stale' });
      expect(await onto('c42_3')).toMatchObject({ ok: false, reason: 'stale' });
      expect(t.client.objDragArea).toBe(0);
      t.grid.objSwap = false;
      expect(await onto('c42_3')).toMatchObject({ ok: false, reason: 'not_allowed' });
    });
  });

  it('does nothing while the owner plays', async () => {
    const t = setup();
    t.owner();
    expect(await t.game.act({ do: 'close' })).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(t.calls).toEqual([]);
  });

  it('types an amount only when asked for one', async () => {
    const t = setup();
    expect(await t.game.act({ do: 'amount', value: 15 })).toMatchObject({ ok: false });
    t.client.dialogInputOpen = true;
    await t.game.act({ do: 'amount', value: 15 });
    expect(t.client.keyQueue).toEqual([49, 53, 10]);
  });
});

describe('distances', () => {
  it('goes around a wall and not through its corners', () => {
    const { parts, flags } = fakeClient();
    const map = parts.client.collision[0]!;
    expect(stepsToTile(distances(map, 50, 50), 54, 53)).toBe(4);
    for (let z = 40; z <= 60; z++) flags[52 * 104 + z] = 0x100;
    expect(stepsToTile(distances(map, 50, 50), 54, 50)).toBeGreaterThan(11);
    expect(stepsToTile(distances(map, 50, 50), 52, 50)).toBeNull();
  });
});
