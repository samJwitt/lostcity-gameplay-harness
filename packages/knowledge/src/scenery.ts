import { get, param, type Config, type Content } from './content.ts';

/** A kind of scenery, with what matters for walking. */
export interface SceneryType {
  id: number;
  /** The name in the content. */
  key: string;
  /** The name that players see. */
  name: string | null;
  /** Menu options 1 to 5. */
  options: (string | null)[];
  category: string | null;
  width: number;
  length: number;
  blocks: boolean;
  active: boolean;
  /** What it turns into when it is opened or closed. */
  next: string | null;
  /** Bits for the sides from which it cannot be used, before it is turned. */
  closedSides: number;
  /** For the walls of the maze: 0 opens from both sides, 1 from its own tile, 2 from the other. */
  opensFrom: number | null;
  config: Config;
}

/** One piece of scenery on the map. */
export interface Scenery {
  type: SceneryType;
  level: number;
  x: number;
  z: number;
  shape: number;
  angle: number;
}

const SIDES = { north: 1, east: 2, south: 4, west: 8 } as Record<string, number>;

export function sceneryTypes(content: Content): Map<number, SceneryType> {
  const configs = content.configs('loc');
  const read = (id: number, key: string, c: Config): SceneryType => {
    const options = [1, 2, 3, 4, 5].map((n) => get(c, `op${n}`) ?? null);
    const active = get(c, 'active');
    const from = param(c, 'approach_direction');
    const side = SIDES[get(c, 'forceapproach') ?? ''];
    return {
      id,
      key,
      name: get(c, 'name') ?? null,
      options: options.map((o) => (o === 'hidden' ? null : o)),
      category: get(c, 'category') ?? null,
      width: Number(get(c, 'width') ?? 1),
      length: Number(get(c, 'length') ?? 1),
      blocks: get(c, 'blockwalk') !== 'no' && get(c, 'breakroutefinding') !== 'yes',
      active: active ? active === 'yes' : options.some(Boolean),
      next: param(c, 'next_loc_stage') ?? null,
      closedSides: side ? 15 & ~side : 0,
      opensFrom: from === undefined ? null : Number(from),
      config: c,
    };
  };
  return new Map(
    [...content.pack('loc')].map(([id, key]) => [
      id,
      read(id, key, configs.get(key) ?? { name: key, file: '', lines: [] }),
    ]),
  );
}

/** Its size on the map, after turning. */
export function size({ type, angle }: Scenery): { width: number; length: number } {
  const turned = angle % 2 === 1;
  return {
    width: turned ? type.length : type.width,
    length: turned ? type.width : type.length,
  };
}

/** Whether nobody can look or shoot past it. */
export const isScreen = ({ blocks, config }: SceneryType): boolean =>
  blocks && get(config, 'blockrange') !== 'no';
