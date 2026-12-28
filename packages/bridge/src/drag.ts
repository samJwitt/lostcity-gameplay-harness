import type { ClientParts, InterfaceType } from './client-access.ts';

/** Where the client draws the big window. */
const WINDOW = { x: 4, y: 4 };
/** The pixels that belong to that window: beyond them the client does not look for a slot. */
const EDGE = { x: 516, y: 338 };
/** The size of a slot in pixels. */
const SLOT = 32;
const MIDDLE = SLOT / 2;
const DEPTH = 10;

interface Pixel {
  x: number;
  y: number;
}
type Clip = Pixel & { right: number; bottom: number };

interface Found {
  /** The middle of a slot on the screen. */
  middle(slot: number): Pixel;
  /** The layer around the grid, which may be scrolled. */
  layer: InterfaceType;
  /** What can be seen of the layer. */
  clip: Clip;
}

/**
 * Drags an item in the big window to another slot. It takes hold of it and lets go of it where the
 * mouse would, and the client does the rest in its next round, as for a player.
 */
export function createDrag({ client, IfType }: ClientParts) {
  /** Find a grid in the window, in the way in which the client finds what is under the mouse. */
  function find(id: number): Found | null {
    const visit = (layer: InterfaceType, at: Pixel, around: Clip, depth: number): Found | null => {
      const { children, childX, childY, width, height } = layer;
      if (layer.type !== 0 || layer.hide || !children || !childX || !childY || depth > DEPTH) {
        return null;
      }
      const clip = {
        x: Math.max(around.x, at.x),
        y: Math.max(around.y, at.y),
        right: Math.min(around.right, at.x + width),
        bottom: Math.min(around.bottom, at.y + height),
      };
      for (const [i, key] of Array.from(children).entries()) {
        const child = IfType.list[key];
        if (!child) continue;
        const x = at.x + childX[i]! + child.x;
        const top = at.y + childY[i]! + child.y;
        const scrolls = depth > 0;
        if (child.id === id) {
          const { marginX, marginY, invBackgroundX, invBackgroundY } = child;
          return {
            ...{ layer, clip },
            middle: (slot) => ({
              x:
                x +
                (slot % child.width) * (marginX + SLOT) +
                (invBackgroundX?.[slot] ?? 0) +
                MIDDLE,
              y:
                top -
                (scrolls ? layer.scrollPos : 0) +
                Math.floor(slot / child.width) * (marginY + SLOT) +
                (invBackgroundY?.[slot] ?? 0) +
                MIDDLE,
            }),
          };
        }
        const y = top - (scrolls ? layer.scrollPos : 0);
        const found = visit(child, { x, y }, clip, depth + 1);
        if (found) return found;
      }
      return null;
    };
    const root = IfType.list[client.mainModalId];
    return root ? visit(root, WINDOW, { x: 5, y: 5, right: EDGE.x, bottom: EDGE.y }, 0) : null;
  }

  /** Scroll until the whole slot is to be seen. */
  function show({ layer, clip, middle }: Found, slot: number): boolean {
    const { x, y } = middle(slot);
    const above = clip.y - (y - MIDDLE);
    const below = y + MIDDLE - clip.bottom;
    const most = Math.max(0, layer.scrollHeight - layer.height);
    if (above > 0) layer.scrollPos = Math.max(0, layer.scrollPos - above);
    else if (below > 0) layer.scrollPos = Math.min(most, layer.scrollPos + below);
    const now = middle(slot).y;
    return x > clip.x && x < clip.right && now > clip.y && now < clip.bottom;
  }

  return {
    /** Take hold of an item and let go of it over another slot. False if that is not possible. */
    start(grid: InterfaceType, from: number, to: number): boolean {
      const found = find(grid.id);
      if (!grid.objSwap || !found || client.objDragArea !== 0 || !show(found, to)) return false;
      const [grab, drop] = [found.middle(from), found.middle(to)];
      client.objDragComId = grid.id;
      client.objDragSlot = from;
      client.objGrabX = grab.x;
      client.objGrabY = grab.y;
      client.objGrabThreshold = true;
      // Whoever lets go sooner has only clicked.
      client.objDragCycle = 5;
      client.objDragArea = 1;
      client.mouseX = drop.x;
      client.mouseY = drop.y;
      client.mouseButton = 0;
      return true;
    },
    /** Whether the client has yet to put it down. */
    isGoingOn: () => client.objDragArea !== 0,
    /** Take the mouse away from the window. */
    end(): void {
      client.objDragArea = 0;
      client.mouseX = client.mouseY = -1;
    },
  };
}
