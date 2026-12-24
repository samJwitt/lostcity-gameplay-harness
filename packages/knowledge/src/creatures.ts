import { get, param, type Config, type Content } from './content.ts';

export interface Creature {
  id: number;
  key: string;
  name: string;
  /** Combat level, or 0 if it cannot be fought or does not show one. */
  level: number;
  hitpoints: number;
  options: string[];
  category: string | null;
  /** Attacks first, from how many tiles away. */
  hunts: { range: number; always: boolean } | null;
  config: Config;
}

const WANDER = 5;

export function creatures(content: Content): Map<number, Creature> {
  const modes = content.configs('hunt');
  const configs = content.configs('npc');
  const all = new Map<number, Creature>();
  for (const [id, key] of content.pack('npc')) {
    const config = configs.get(key);
    const name = config && get(config, 'name');
    if (!config || !name) continue;
    const mode = modes.get(get(config, 'huntmode') ?? '');
    const attacks =
      mode !== undefined &&
      get(mode, 'type') === 'player' &&
      /^(op|ap)player2$/.test(get(mode, 'find_newmode') ?? '');
    const options = [1, 2, 3, 4, 5]
      .map((n) => get(config, `op${n}`))
      .filter((o): o is string => o !== undefined && o !== 'hidden');
    const range = Number(get(config, 'huntrange') ?? 0);
    all.set(id, {
      id,
      key,
      name,
      level: Number(get(config, 'vislevel')) || 0,
      hitpoints: Number(get(config, 'hitpoints') ?? 1),
      options,
      category: get(config, 'category') ?? null,
      hunts:
        attacks && options.includes('Attack')
          ? { range, always: get(mode, 'check_nottoostrong') === undefined }
          : null,
      config,
    });
  }
  return all;
}

/** How far from where it appears it may be met. */
export const wander = ({ config }: Creature): number =>
  get(config, 'moverestrict') === 'nomove' ? 0 : Number(get(config, 'wanderrange') ?? WANDER);

export const deathDrop = (c: Creature) => param(c.config, 'death_drop') ?? 'bones';
