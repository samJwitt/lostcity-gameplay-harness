import type { Entity, GroundItem, NpcSeen, Scenery } from '@harness/protocol';
import type { ClientParts, LocType } from './client-access.ts';
import { distances, SIZE, stepsToEntity, stepsToLoc, stepsToTile } from './paths.ts';
import { menu, nameOf, type MenuEntry } from './windows.ts';

/** What an ID stands for, and how to act on it. The menu parameters are the client's own. */
export interface Target {
  id: string;
  name: string;
  menu: MenuEntry[];
  /** The menu actions for using an item on it and casting a spell on it, and the spell's mask. */
  use: number;
  cast: number;
  mask: number;
  params: [a: number, b: number, c: number];
}

const NPC = [242, 209, 309, 852, 793];
const LOC = [625, 721, 743, 357, 1071];
const OBJ = [139, 778, 617, 224, 662];
/** Scenery is listed up to this far away. */
const VIEW = 40;
/** An ID is forgotten once its thing has been out of view for this many looks. */
const KEEP = 50;

type Seen<T extends Entity> = { entity: T; target: Target };

/** Reads NPCs, scenery and items on the ground. */
export function createWorld({ client, Client, LocType, ObjType, VarBitType }: ClientParts) {
  const ids = new Map<string, { id: string; seen: number }>();
  const last: Record<string, number> = { n: 0, l: 0, g: 0 };
  const locs = new Map<number, LocType>();
  let look = 0;

  function idFor(prefix: 'n' | 'l' | 'g', key: string): string {
    const known = ids.get(`${prefix}:${key}`);
    if (known) {
      known.seen = look;
      return known.id;
    }
    const id = `${prefix}${(last[prefix] = last[prefix]! + 1)}`;
    ids.set(`${prefix}:${key}`, { id, seen: look });
    return id;
  }

  /** The client reuses its LocType objects, so keep copies. */
  function copy(id: number): LocType {
    let type = locs.get(id);
    if (!type) {
      const { name, op, active, width, length, forceapproach, multiloc, multivarbit } =
        LocType.list(id);
      type = { name, op, active, width, length, forceapproach, multiloc, multivarbit };
      locs.set(id, type);
    }
    return type;
  }

  /** Scenery that changes with a game variable, resolved as in the client's addWorldOptions. */
  function locType(id: number): LocType | null {
    const type = copy(id);
    if (!type.multiloc) return type;
    const bits = VarBitType.list[type.multivarbit];
    if (!bits) return null;
    const mask = Client.readbit[bits.endbit - bits.startbit]!;
    const now = type.multiloc[((client.var[bits.basevar] ?? 0) >> bits.startbit) & mask];
    return now === undefined || now === -1 ? null : copy(now);
  }

  const view = () => {
    const map = client.collision[client.minusedlevel]!;
    const { routeX, routeZ } = client.localPlayer!;
    return { map, x: routeX[0]!, z: routeZ[0]!, distance: distances(map, routeX[0]!, routeZ[0]!) };
  };

  function npcs({ map, distance }: ReturnType<typeof view>): Seen<NpcSeen>[] {
    return Array.from({ length: client.npcCount }, (_, i) => client.npcIds[i]!).flatMap((index) => {
      const npc = client.npc[index];
      if (!npc?.type?.name) return [];
      const { type } = npc;
      const id = idFor('n', `${index}:${type.id}`);
      const options = menu(type.op, NPC);
      const facing = npc.faceEntity;
      return {
        entity: {
          id,
          name: type.name!,
          kind: type.id,
          options: options.map((o) => o.option),
          steps: stepsToEntity(map, distance, npc),
          x: client.mapBuildBaseX + npc.routeX[0]!,
          z: client.mapBuildBaseZ + npc.routeZ[0]!,
          level: Math.max(0, type.vislevel),
          health:
            npc.combatCycle > Client.loopCycle && npc.totalHealth > 0
              ? npc.health / npc.totalHealth
              : null,
          animating: npc.primaryAnim !== -1,
          animation: npc.primaryAnim === -1 ? null : npc.primaryAnim,
          target: facing < 0 ? null : facing - 32768 === client.selfSlot ? 'me' : 'other',
          ...(type.size > 1 && { size: type.size }),
        },
        target: {
          id,
          name: type.name!,
          menu: options,
          use: 829,
          cast: 240,
          mask: 2,
          params: [index, 0, 0],
        },
      };
    });
  }

  function scenery(from: ReturnType<typeof view>): Seen<Scenery>[] {
    const { world, minusedlevel: level } = client;
    const found: Seen<Scenery>[] = [];
    if (!world) return found;
    const range = (at: number) => [Math.max(0, at - VIEW), Math.min(SIZE - 1, at + VIEW)] as const;
    const [x0, x1] = range(from.x);
    const [z0, z1] = range(from.z);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const layers = [
          world.wallType(level, x, z),
          world.sceneType(level, x, z),
          world.gdType(level, x, z),
          world.decorType(level, z, x),
        ];
        for (const [layer, typecode] of layers.entries()) {
          if (typecode === 0) continue;
          const locId = (typecode >> 14) & 0x7fff;
          const type = locType(locId);
          if (!type?.name) continue;
          const options = menu(type.op, LOC);
          if (options.length === 0 && !type.active) continue;
          const at = { x: client.mapBuildBaseX + x, z: client.mapBuildBaseZ + z };
          const id = idFor('l', `${at.x},${at.z},${level},${layer},${locId}`);
          found.push({
            entity: {
              id,
              name: type.name,
              kind: locId,
              options: options.map((o) => o.option),
              // The loc itself, not what it currently looks like, has the shape for walking.
              steps: stepsToLoc(client, from.map, from.distance, {
                x,
                z,
                typecode,
                type: copy(locId),
              }),
              ...at,
            },
            target: {
              id,
              name: type.name,
              menu: options,
              use: 810,
              cast: 899,
              mask: 4,
              params: [typecode, x, z],
            },
          });
        }
      }
    }
    return found;
  }

  function ground({ distance }: ReturnType<typeof view>): Seen<GroundItem>[] {
    const found: Seen<GroundItem>[] = [];
    const level = client.groundObj[client.minusedlevel]!;
    for (let x = 0; x < SIZE; x++) {
      for (let z = 0; z < SIZE; z++) {
        const pile = level[x]?.[z];
        if (!pile) continue;
        const nth = new Map<number, number>();
        for (let obj = pile.tail(); obj !== null; obj = pile.prev()) {
          const type = ObjType.list(obj.id);
          const n = (nth.get(obj.id) ?? 0) + 1;
          nth.set(obj.id, n);
          const at = { x: client.mapBuildBaseX + x, z: client.mapBuildBaseZ + z };
          const id = idFor('g', `${at.x},${at.z},${client.minusedlevel},${obj.id},${n}`);
          const options = menu(type.op, OBJ);
          if (!type.op?.[2]) options.push({ option: 'Take', action: 617 });
          const name = nameOf(type);
          found.push({
            entity: {
              id,
              name,
              options: options.map((o) => o.option),
              steps: stepsToTile(distance, x, z),
              count: obj.count,
              ...at,
            },
            target: {
              id,
              name,
              menu: options,
              use: 111,
              cast: 370,
              mask: 1,
              params: [obj.id, x, z],
            },
          });
        }
      }
    }
    return found;
  }

  return {
    look() {
      look++;
      const from = view();
      const near = (a: Seen<Entity>, b: Seen<Entity>) =>
        (a.entity.steps ?? 1000) - (b.entity.steps ?? 1000);
      const seen = {
        npcs: npcs(from).sort(near),
        scenery: scenery(from).sort(near),
        ground: ground(from).sort(near),
      };
      for (const [key, { seen: when }] of ids) if (look - when > KEEP) ids.delete(key);
      return seen;
    },
    /** The ID of an NPC by the client's index, if it is in view. */
    npcId(index: number): string | null {
      const type = client.npc[index]?.type;
      return (type && ids.get(`n:${index}:${type.id}`)?.id) ?? null;
    },
  };
}

export type SeenWorld = ReturnType<ReturnType<typeof createWorld>['look']>;
