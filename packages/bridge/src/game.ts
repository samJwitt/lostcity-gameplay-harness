import {
  tabs,
  type Action,
  type ActResult,
  type Dialogue,
  type GameMessage,
  type Snapshot,
  type Stat,
} from '@harness/protocol';
import type { ClientParts } from './client-access.ts';
import { createDrag } from './drag.ts';
import { detour, distances, nearestTile, SIZE } from './paths.ts';
import { createWindows, itemMenu, nameOf, plain, type MenuEntry } from './windows.ts';
import { createWorld, type Target } from './world.ts';

const QUESTS = 2;
const INVENTORY = 3;
const PRAYERS = 5;
const WORN = 4;
const MAGIC = 6;
const USE_ITEM = 102;
const SELECT_SPELL = 274;
const USE_ON_ITEM = 398;
const CAST_ON_ITEM = 563;
/** The game variable behind the walk and run buttons. */
const RUN = 173;
const press = { press: 231, toggle: 435, select: 225, close: 737, continue: 997 } as const;

/** A pause in the server's data of at least this long separates two game ticks. */
const TICK_GAP_MS = 300;
const QUIET_MS = 60;
const SETTLE_MS = 600;
const NEXT_TICK_MS = 1500;
/** The server handles at most five packets a tick, and one action is usually two. */
const ACTIONS_PER_TICK = 2;
const TICK_MS = 600;
const KEEP_MESSAGES = 50;
/** The client works off a drag in its next round, of which there are 50 a second. */
const DRAG_MS = 1000;

/** The levels and experience of the skills that are in the game. */
export function readStats({ client, skillNames, skillUsed }: ClientParts): Record<string, Stat> {
  const all: Record<string, Stat> = {};
  for (const [i, name] of skillNames.entries()) {
    if (!skillUsed[i]) continue;
    all[name] = {
      level: client.statBaseLevel[i]!,
      now: client.statEffectiveLevel[i]!,
      xp: client.statXP[i]!,
    };
  }
  return all;
}

class Refused extends Error {
  readonly result: ActResult & { ok: false };
  constructor(result: Omit<ActResult & { ok: false }, 'ok'>) {
    super(result.detail);
    this.result = { ok: false, ...result };
  }
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Reads the game and acts in it. Makes no decisions. */
export function createGame(parts: ClientParts, clock: Clock, inCharge: () => boolean) {
  const { client, IfType, ObjType } = parts;
  const windows = createWindows(parts);
  const world = createWorld(parts);
  const drag = createDrag(parts);

  let tick = 0;
  let burst = 0;
  let lastPacket = 0;
  let returned = -1;
  let seen: (string | null)[] = [];
  let seq = 0;
  let messages: GameMessage[] = [];
  let sent: number[] = [];

  /** Call every few milliseconds. */
  function poll(): void {
    if (client.timeoutTimer !== lastPacket) {
      if (client.timeoutTimer - lastPacket >= TICK_GAP_MS) burst = client.timeoutTimer;
      if (burst === client.timeoutTimer) tick++;
      lastPacket = client.timeoutTimer;
    }
    readMessages();
  }

  /** The client keeps the newest 100 lines, newest first. Find how many are new. */
  function readMessages(): void {
    const now = Array.from(client.chatText, (text, i) =>
      text === null ? null : `${client.chatType[i]}:${text}`,
    );
    let fresh = 0;
    while (fresh < now.length && now.slice(fresh).some((line, i) => line !== (seen[i] ?? null))) {
      fresh++;
    }
    seen = now;
    for (let i = fresh - 1; i >= 0; i--) {
      // Type 0 is the game speaking. What other players say is not for the AI.
      if (now[i]?.startsWith('0:')) messages.push({ seq: ++seq, text: plain(now[i]!.slice(2)) });
    }
    if (messages.length > KEEP_MESSAGES) messages = messages.slice(-KEEP_MESSAGES);
  }

  const sideRoot = () =>
    client.sideModalId !== -1 ? client.sideModalId : (client.sideIcon[client.activeIcon] ?? -1);
  const chatParts = () => windows.parts(client.chatModalId);
  const choices = () => windows.buttons(chatParts()).filter((b) => b.kind === 'press');

  function dialogue(): Dialogue | null {
    if (client.chatModalId === -1) return null;
    const all = chatParts();
    const buttons = windows.buttons(all);
    const own = new Set(buttons.map((b) => b.component));
    return {
      text: all
        .filter((com) => com.type === 4 && !own.has(com.id))
        .map((com) => windows.text(com))
        .filter((line) => line && !/^(click here to continue|please wait\.\.\.)$/i.test(line)),
      canContinue: buttons.some((b) => b.kind === 'continue'),
      choices: choices().map((b) => b.text),
    };
  }

  function tutorial(): Snapshot['tutorial'] {
    if (client.tutComId === -1) return null;
    const [title = '', ...lines] = windows
      .parts(client.tutComId)
      .filter((com) => com.type === 4)
      .map((com) => windows.text(com));
    return { title, text: lines.filter(Boolean).join(' ') };
  }

  /** Everything the player reads, to see whether it is still changing. */
  const words = () =>
    JSON.stringify([
      dialogue(),
      tutorial(),
      windows.window(client.mainModalId)?.text,
      client.dialogInputOpen,
    ]);

  const tabItems = (icon: number, prefix: string) => {
    const com = windows.grid(client.sideIcon[icon] ?? -1);
    return com ? windows.items(com, (slot) => `${prefix}${slot}`) : [];
  };

  const ready = () =>
    client.ingame && client.sceneState === 2 && !!client.localPlayer && !!client.collision[0];

  function read(settled: boolean): Snapshot {
    const me = client.localPlayer!;
    const { npcs, scenery, ground } = world.look();
    const flashing = client.tutFlashIcon;
    return {
      settled,
      tick,
      me: {
        name: me.name ?? '',
        x: client.mapBuildBaseX + me.routeX[0]!,
        z: client.mapBuildBaseZ + me.routeZ[0]!,
        level: client.minusedlevel,
        combatLevel: me.combatLevel,
        moving: me.routeLength > 0,
        animating: me.primaryAnim !== -1,
        target: me.faceEntity >= 0 && me.faceEntity < 32768 ? world.npcId(me.faceEntity) : null,
        energy: client.runenergy,
        running: client.var[RUN] === 1,
        weight: client.runweight,
      },
      stats: readStats(parts),
      ...quests(),
      npcs: npcs.map((n) => n.entity),
      players: Array.from({ length: client.playerCount }, (_, i) => client.playerIds[i]!).flatMap(
        (i) => {
          const player = client.players[i];
          if (!player?.name || player === me) return [];
          return {
            name: player.name,
            level: player.combatLevel,
            x: client.mapBuildBaseX + player.routeX[0]!,
            z: client.mapBuildBaseZ + player.routeZ[0]!,
          };
        },
      ),
      scenery: scenery.map((l) => l.entity),
      ground: ground.map((g) => g.entity),
      inventory: tabItems(INVENTORY, 'i'),
      worn: tabItems(WORN, 'w'),
      dialogue: dialogue(),
      window: windows.window(client.mainModalId),
      side: windows.window(sideRoot()),
      tab: tabs[client.activeIcon] ?? 'inventory',
      ...prayers(),
      openTabs: tabs.filter((_, i) => (client.sideIcon[i] ?? -1) !== -1),
      flashingTab: tabs[flashing] ?? null,
      tutorial: tutorial(),
      hint: hint(),
      asksAmount: client.dialogInputOpen,
      messages: [...messages],
    };
  }

  /** The buttons in the tab glow while their variables have the value that they stand for. */
  function prayers(): Pick<Snapshot, 'prayers'> {
    const list = windows.buttons(windows.parts(client.sideIcon[PRAYERS] ?? -1));
    const sets = list.flatMap((b) => (b.kind === 'toggle' && b.sets ? [b.sets] : []));
    if (sets.length === 0) return {};
    const isOn = (s: (typeof sets)[number]) => client.var[s.variable] === s.value;
    return { prayers: sets.filter(isOn).map((s) => s.variable) };
  }

  /** Red is not begun, yellow is begun and green is done. The headings are no buttons. */
  function quests(): Pick<Snapshot, 'quests'> {
    const list = windows.parts(client.sideIcon[QUESTS] ?? -1);
    if (list.length === 0) return {};
    const found = { started: [] as string[], done: [] as string[] };
    for (const com of list) {
      if (com.type !== 4 || com.buttonType !== 1 || !com.text) continue;
      const [red, green] = [(com.colour >> 16) & 0xff, (com.colour >> 8) & 0xff];
      if (green > 0xc0) found[red > 0xc0 ? 'started' : 'done'].push(plain(com.text));
    }
    return { quests: found };
  }

  function hint(): Snapshot['hint'] {
    if (client.hintType === 2) return { x: client.hintTileX, z: client.hintTileZ };
    const npc = client.hintType === 1 ? world.npcId(client.hintNpc) : null;
    return npc ? { npc } : null;
  }

  // Actions. Each one is an entry the client's own menu would show, given to its dispatcher.

  function send(action: number, [a, b, c]: readonly [number, number, number]): void {
    if (client.tutComMessage !== null) {
      // A click anywhere closes this message.
      client.tutComMessage = null;
      client.redrawChat = true;
    }
    client.menuAction[0] = action;
    client.menuParamA[0] = a;
    client.menuParamB[0] = b;
    client.menuParamC[0] = c;
    void client.doAction(0);
  }

  async function takeTurn(): Promise<void> {
    for (;;) {
      const now = clock.now();
      sent = sent.filter((at) => now - at < TICK_MS);
      if (sent.length < ACTIONS_PER_TICK) break;
      await clock.sleep(20);
    }
    sent.push(clock.now());
  }

  function openTab(icon: number): void {
    if ((client.sideIcon[icon] ?? -1) === -1) {
      throw new Refused({ reason: 'not_open', detail: `There is no ${tabs[icon]} tab yet.` });
    }
    if (client.sideModalId !== -1) {
      throw new Refused({
        reason: 'not_open',
        detail: 'A window covers the tabs. Close it first.',
      });
    }
    if (client.activeIcon === icon) return;
    client.activeIcon = icon;
    client.redrawSide = true;
    client.redrawIcons = true;
  }

  /** An item in a slot, as a target. Opens its tab, as the player would have to. */
  function findItem(id: string): Target {
    const match = /^(?:([iw])|c(\d+)_)(\d+)$/.exec(id);
    const slot = Number(match?.[3]);
    const icon = match?.[1] === 'i' ? INVENTORY : WORN;
    const com = match?.[1]
      ? windows.grid(client.sideIcon[icon] ?? -1)
      : [client.mainModalId, client.sideModalId, client.chatModalId]
          .flatMap((root) => windows.parts(root))
          .find((c) => c.id === Number(match?.[2]) && c.type === 2);
    const type = com?.linkObjType?.[slot] ?? 0;
    if (!com || type <= 0) {
      throw new Refused({ reason: 'stale', detail: `There is no item in ${id} any more.` });
    }
    if (match?.[1]) openTab(icon);
    const obj = ObjType.list(type - 1);
    return {
      id,
      name: nameOf(obj),
      menu: itemMenu(com, obj),
      use: com.objOps ? USE_ON_ITEM : -1,
      cast: com.objOps ? CAST_ON_ITEM : -1,
      mask: 16,
      params: [obj.id, slot, com.id],
    };
  }

  /** Look the target up again just before acting on it. */
  function find(id: string): Target {
    if (/^[iwc]/.test(id)) return findItem(id);
    const kind = ({ n: 'npcs', l: 'scenery', g: 'ground' } as const)[id[0] as 'n' | 'l' | 'g'];
    const all = kind ? world.look()[kind] : [];
    const found = all.find((e) => e.target.id === id);
    if (found) return found.target;
    throw new Refused({
      reason: 'stale',
      detail: `${id} is no longer in view.`,
      alternatives: all.slice(0, 5).map((e) => `${e.entity.id} ${e.entity.name}`),
    });
  }

  function entry(menu: MenuEntry[], option: string, name: string): MenuEntry {
    const wanted = option.toLowerCase();
    const found = menu.find((e) => e.option.toLowerCase() === wanted);
    if (found) return found;
    throw new Refused({
      reason: 'no_option',
      detail: `${name} has no "${option}". It has: ${menu.map((e) => e.option).join(', ') || 'nothing'}.`,
    });
  }

  function cast(spell: string, on: Target | null): void {
    openTab(MAGIC);
    const wanted = spell.toLowerCase();
    const com = windows.parts(client.sideIcon[MAGIC]!).find((c) => {
      const label = c.buttonType === 2 ? c.targetBase : c.buttonType === 1 ? c.buttonText : null;
      return (
        label !== null &&
        plain(label)
          .toLowerCase()
          .replace(/^cast /, '') === wanted
      );
    });
    if (!com) throw new Refused({ reason: 'no_option', detail: `There is no spell "${spell}".` });
    if (com.buttonType === 1) return send(press.press, [0, 0, com.id]);
    if (!on || on.cast === -1 || (com.targetMask & on.mask) === 0) {
      throw new Refused({ reason: 'not_allowed', detail: `${spell} cannot be cast on that.` });
    }
    send(SELECT_SPELL, [0, 0, com.id]);
    send(on.cast, on.params);
  }

  function pressButton(component: number): void {
    const visible = [client.mainModalId, client.chatModalId, sideRoot()];
    const button = visible
      .flatMap((root) => windows.buttons(windows.parts(root)))
      .find((b) => b.component === component);
    if (!button || button.kind === 'spell') {
      throw new Refused({ reason: 'not_open', detail: `Button ${component} is not on screen.` });
    }
    send(press[button.kind], [0, 0, component]);
  }

  /** The client moves the item in its own list too, so the next drag can follow at once. */
  async function move(id: string, onto: string): Promise<void> {
    const [item, other] = [findItem(id), findItem(onto)];
    const [[, from, grid], [, to, into]] = [item.params, other.params];
    const com = IfType.list[grid];
    if (from === to) return;
    if (grid !== into || !com || !drag.start(com, from, to)) {
      throw new Refused({ reason: 'not_allowed', detail: `${item.name} cannot be moved there.` });
    }
    const since = clock.now();
    while (drag.isGoingOn() && clock.now() - since < DRAG_MS) await clock.sleep(10);
    const isLate = drag.isGoingOn();
    drag.end();
    if (isLate) throw new Refused({ reason: 'stale', detail: `${item.name} was not moved.` });
  }

  function perform(action: Action): void | Promise<void> {
    switch (action.do) {
      case 'walk': {
        const { routeX, routeZ } = client.localPlayer!;
        const from = { x: routeX[0]!, z: routeZ[0]! };
        const wanted = {
          x: action.x - client.mapBuildBaseX,
          z: action.z - client.mapBuildBaseZ,
        };
        const map = client.collision[client.minusedlevel]!;
        const near = action.near && nearestTile(distances(map, from.x, from.z), from, wanted);
        if (action.near && !near) {
          throw new Refused({
            reason: 'no_path',
            detail: `No open way gets closer to ${action.x},${action.z}.`,
          });
        }
        const target = near || wanted;
        const inside = target.x >= 0 && target.z >= 0 && target.x < SIZE && target.z < SIZE;
        const avoid = (action.avoid ?? []).map(({ x, z, radius }) => ({
          x: x - client.mapBuildBaseX,
          z: z - client.mapBuildBaseZ,
          radius,
        }));
        const { x, z } = inside && avoid.length > 0 ? detour(map, from, target, avoid) : target;
        if (!inside || !client.tryMove(from.x, from.z, x, z, true, 0, 0, 0, 0, 0, 0)) {
          throw new Refused({
            reason: 'no_path',
            detail: `No open path to ${action.x},${action.z}${inside ? '' : ': it is too far away'}.`,
          });
        }
        return;
      }
      case 'interact': {
        const target = find(action.target);
        return send(entry(target.menu, action.option, target.name).action, target.params);
      }
      case 'use': {
        const target = find(action.target);
        const item = findItem(action.item);
        if (target.use === -1 || !IfType.list[item.params[2]]?.objUse) {
          throw new Refused({ reason: 'not_allowed', detail: `${item.name} cannot be used so.` });
        }
        send(USE_ITEM, item.params);
        return send(target.use, target.params);
      }
      case 'move':
        return move(action.item, action.onto);
      case 'cast':
        return cast(action.spell, action.target === null ? null : find(action.target));
      case 'continue': {
        const button = windows.buttons(chatParts()).find((b) => b.kind === 'continue');
        if (!button) throw new Refused({ reason: 'not_open', detail: 'Nothing to continue.' });
        return send(press.continue, [0, 0, button.component]);
      }
      case 'choose': {
        const button = choices()[action.option - 1];
        if (!button) {
          throw new Refused({ reason: 'not_open', detail: `There is no choice ${action.option}.` });
        }
        return send(press.press, [0, 0, button.component]);
      }
      case 'press':
        return pressButton(action.component);
      case 'tab':
        return openTab(tabs.indexOf(action.tab));
      case 'amount': {
        if (!client.dialogInputOpen) {
          throw new Refused({ reason: 'not_open', detail: 'The game does not ask for an amount.' });
        }
        for (const key of [...String(Math.trunc(action.value))].map((c) => c.charCodeAt(0))) {
          type(key);
        }
        return type(10);
      }
      case 'close':
        return send(press.close, [0, 0, 0]);
    }
  }

  function type(key: number): void {
    client.keyQueue[client.keyQueueWritePos] = key;
    client.keyQueueWritePos = (client.keyQueueWritePos + 1) & 0x7f;
  }

  return {
    poll,

    async snapshot(): Promise<Snapshot | null> {
      const asked = clock.now();
      while (tick <= returned && clock.now() - asked < NEXT_TICK_MS) await clock.sleep(10);
      const start = clock.now();
      let before = '';
      let settled = false;
      while (!settled && clock.now() - start < SETTLE_MS) {
        const now = ready() ? words() : '';
        settled = clock.now() - client.timeoutTimer >= QUIET_MS && now === before;
        before = now;
        if (!settled) await clock.sleep(20);
      }
      if (!ready()) return null;
      returned = tick;
      return read(settled);
    },

    async act(action: Action): Promise<ActResult> {
      const refuse = (detail: string): ActResult => ({ ok: false, reason: 'not_allowed', detail });
      if (!inCharge()) return refuse('The owner is playing.');
      await takeTurn();
      if (!inCharge()) return refuse('The owner is playing.');
      if (!ready()) return { ok: false, reason: 'not_open', detail: 'The world is not loaded.' };
      try {
        await perform(action);
        return { ok: true };
      } catch (error) {
        if (error instanceof Refused) return error.result;
        throw error;
      }
    },
  };
}
