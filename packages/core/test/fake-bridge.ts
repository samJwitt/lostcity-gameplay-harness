import type {
  Scenery,
  Action,
  ActResult,
  GameBridge,
  ItemSlot,
  NpcSeen,
  Snapshot,
} from '@harness/protocol';
import './resources.ts';

export const snapshot = (change: Partial<Snapshot> = {}): Snapshot => ({
  settled: true,
  tick: 0,
  me: {
    name: 'Bot',
    x: 3100,
    z: 3095,
    level: 0,
    combatLevel: 3,
    moving: false,
    animating: false,
    target: null,
    energy: 100,
    running: true,
    weight: 0,
  },
  stats: { hitpoints: { level: 10, now: 10, xp: 1154 }, mining: { level: 1, now: 1, xp: 0 } },
  npcs: [],
  players: [],
  scenery: [],
  ground: [],
  inventory: [],
  worn: [],
  dialogue: null,
  window: null,
  side: null,
  tab: 'inventory',
  openTabs: ['inventory'],
  flashingTab: null,
  tutorial: null,
  hint: null,
  asksAmount: false,
  messages: [],
  ...change,
});

export const item = (id: string, name: string, options: string[] = [], count = 1): ItemSlot => ({
  id,
  name,
  count,
  options,
});

export const thing = (
  id: string,
  name: string,
  options: string[],
  change: Partial<Scenery> = {},
): Scenery => ({ id, name, options, steps: 3, x: 3102, z: 3095, kind: 0, ...change });

export const npc = (
  id: string,
  name: string,
  options: string[],
  change: Partial<NpcSeen> = {},
): NpcSeen => ({
  ...thing(id, name, options),
  level: 0,
  health: null,
  animating: false,
  animation: null,
  target: null,
  ...change,
});

/** A game that moves on by one tick at each look, driven by `onAct` and `onTick`. */
export function fakeBridge(
  start: Snapshot,
  onAct: (action: Action, s: Snapshot) => Partial<Snapshot> | ActResult,
  onTick: (s: Snapshot) => Partial<Snapshot> = () => ({}),
) {
  const actions: Action[] = [];
  const game = { now: start };
  const bridge: GameBridge = {
    status: async () => {
      throw new Error('not used');
    },
    login: async () => {},
    logout: async () => {},
    setOwnerControl: async () => {},
    screenshot: async () => new Uint8Array(),
    picture: async () => 'data:image/png;base64,AA==',
    reload: async () => {},
    snapshot: async () => {
      await new Promise((done) => setImmediate(done));
      game.now = { ...game.now, ...onTick(game.now), tick: game.now.tick + 1 };
      return structuredClone(game.now);
    },
    act: async (action) => {
      actions.push(action);
      const result = onAct(action, game.now);
      if ('ok' in result) return result;
      game.now = { ...game.now, ...result };
      return { ok: true };
    },
  };
  return { bridge, actions, game };
}

/** For a world in which nothing is known of the items: none has a place in the bank, or is no use. */
export const unshelved = { shelved: () => null, guides: [] };
