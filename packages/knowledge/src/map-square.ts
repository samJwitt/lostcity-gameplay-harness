/** What a `maps/m<x>_<z>.jm2` file says. Positions are inside the square. */
export interface MapSquare {
  /** Tiles that nobody can stand on: `level * 4096 + x * 64 + z`. */
  blocked: number[];
  scenery: { level: number; x: number; z: number; id: number; shape: number; angle: number }[];
  npcs: { level: number; x: number; z: number; id: number }[];
  items: { level: number; x: number; z: number; id: number; count: number }[];
}

const BLOCKED = 1;
/** On level 1: what is here belongs to the level below, as on a bridge. */
const LINK_BELOW = 2;

export function parseMap(text: string): MapSquare {
  const out: MapSquare = { blocked: [], scenery: [], npcs: [], items: [] };
  const lines = text.split('\n');
  const bridges = new Set<number>();
  let section = '';
  const each = (use: (level: number, x: number, z: number, rest: string) => void) => {
    for (const line of lines) {
      if (line.startsWith('====')) section = line.replace(/[^A-Z]/g, '');
      const at = /^(\d) (\d+) (\d+): (.*)$/.exec(line);
      if (at) use(+at[1]!, +at[2]!, +at[3]!, at[4]!.trim());
    }
  };
  const flags = (rest: string) => Number(/\bf(\d+)/.exec(rest)?.[1] ?? 0);
  each((level, x, z, rest) => {
    if (section === 'MAP' && level === 1 && flags(rest) & LINK_BELOW) bridges.add(x * 64 + z);
  });
  const real = (level: number, x: number, z: number) =>
    bridges.has(x * 64 + z) ? level - 1 : level;
  each((level, x, z, rest) => {
    const [id = 0, a, b] = rest.split(' ').map(Number);
    if (section === 'NPC') out.npcs.push({ level, x, z, id });
    else if (section === 'OBJ') out.items.push({ level, x, z, id, count: a ?? 1 });
    else if (real(level, x, z) < 0) return;
    else if (section === 'LOC') {
      out.scenery.push({ level: real(level, x, z), x, z, id, shape: a ?? 10, angle: b ?? 0 });
    } else if (section === 'MAP' && flags(rest) & BLOCKED) {
      out.blocked.push(real(level, x, z) * 4096 + x * 64 + z);
    }
  });
  return out;
}
