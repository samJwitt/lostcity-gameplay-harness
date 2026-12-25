import type { Mark, Overlay } from '@harness/protocol';
import type { GameClient } from './client-access.ts';

/** Where in the canvas the client draws the world, and how large. */
const WORLD = { x: 4, y: 4, width: 512, height: 334 };
/** Closer to the camera than this, or behind it, nothing is drawn. */
const NEAREST = 50;
/** One tile, in the client's units. */
const TILE = 128;
/** The client loads this many tiles each way. */
const SIZE = 104;
const FULL_TURN = 2048;
/** Above the ground, so that a label does not hide what it names. */
const LABEL_HEIGHT = 100;

export interface Point {
  x: number;
  y: number;
}

/**
 * Where a tile of the world is on the canvas, or null if it is not in view. The same sum as the
 * client's own getOverlayPos, which cannot be used between two frames, because the client then
 * draws its side panels and has set another centre.
 */
export function project(client: GameClient, x: number, z: number, height = 0): Point | null {
  const tileX = x - client.mapBuildBaseX;
  const tileZ = z - client.mapBuildBaseZ;
  if (tileX < 1 || tileZ < 1 || tileX >= SIZE - 2 || tileZ >= SIZE - 2) return null;
  const sceneX = (tileX + 0.5) * TILE;
  const sceneZ = (tileZ + 0.5) * TILE;
  const ground = client.getAvH(sceneX, sceneZ, client.minusedlevel);

  const pitch = (client.camPitch / FULL_TURN) * 2 * Math.PI;
  const yaw = (client.camYaw / FULL_TURN) * 2 * Math.PI;
  const dx = sceneX - client.camX;
  const dy = ground - height - client.camY;
  const dz = sceneZ - client.camZ;
  const across = dz * Math.sin(yaw) + dx * Math.cos(yaw);
  const away = dz * Math.cos(yaw) - dx * Math.sin(yaw);
  const down = dy * Math.cos(pitch) - away * Math.sin(pitch);
  const depth = dy * Math.sin(pitch) + away * Math.cos(pitch);
  if (depth < NEAREST) return null;
  const px = WORLD.width / 2 + (across * 512) / depth;
  const py = WORLD.height / 2 + (down * 512) / depth;
  if (px < 0 || py < 0 || px > WORLD.width || py > WORLD.height) return null;
  return { x: WORLD.x + px, y: WORLD.y + py };
}

/** A window over the world leaves nothing to point at. */
const isOpen = (client: GameClient) =>
  client.ingame && client.sceneState === 2 && client.mainModalId === -1;

type Pen = CanvasRenderingContext2D;

function label(pen: Pen, text: string, at: Point): void {
  pen.font = 'bold 12px sans-serif';
  pen.textAlign = 'center';
  pen.textBaseline = 'middle';
  const width = pen.measureText(text).width + 6;
  pen.fillStyle = '#000000';
  pen.fillRect(at.x - width / 2, at.y - 8, width, 16);
  pen.fillStyle = '#ffff00';
  pen.fillText(text, at.x, at.y);
}

/** Write the names of these places where they are. Several on one tile stand above each other. */
export function drawMarks(pen: Pen, client: GameClient, marks: Mark[]): void {
  if (!isOpen(client)) return;
  const onTile = new Map<string, number>();
  for (const { id, x, z } of marks) {
    const key = `${x},${z}`;
    const n = onTile.get(key) ?? 0;
    onTile.set(key, n + 1);
    const at = project(client, x, z, LABEL_HEIGHT);
    if (at) label(pen, id, { x: at.x, y: at.y - n * 17 });
  }
}

/** Draw the way that is being walked, and what the character is after. */
export function drawOverlay(pen: Pen, client: GameClient, { route, target }: Overlay): void {
  pen.clearRect(0, 0, pen.canvas.width, pen.canvas.height);
  if (!isOpen(client)) return;
  pen.fillStyle = 'rgba(79, 143, 214, 0.8)';
  for (const { x, z } of route) {
    const at = project(client, x, z);
    if (!at) continue;
    pen.beginPath();
    pen.arc(at.x, at.y, 3, 0, 2 * Math.PI);
    pen.fill();
  }
  const at = target && project(client, target.x, target.z);
  if (!at) return;
  pen.strokeStyle = '#ffff00';
  pen.lineWidth = 2;
  pen.beginPath();
  pen.ellipse(at.x, at.y, 16, 10, 0, 0, 2 * Math.PI);
  pen.stroke();
  label(pen, target.name, { x: at.x, y: at.y - 24 });
}
