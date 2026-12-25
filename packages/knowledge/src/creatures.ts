import type { Scripts } from './script.ts';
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
  /** The most that one attack takes, in hitpoints. A guess if it fights in a way of its own. */
  hit: number;
  config: Config;
}

const WANDER = 5;

/** As the game works it out, in npc_combat_melee.rs2. Spells and arrows can only be guessed. */
function hardest(config: Config, level: number, ownWay: boolean): number {
  const strength = Number(get(config, 'strength') ?? 1) + 9;
  const bonus = Number(param(config, 'strengthbonus') ?? 0) + 64;
  const blow = Math.floor((strength * bonus + 320) / 640);
  return ownWay ? Math.max(blow, 2 + Math.ceil(level / 3)) : blow;
}

export function creatures(content: Content, scripts: Scripts): Map<number, Creature> {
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
    const level = Number(get(config, 'vislevel')) || 0;
    const category = get(config, 'category') ?? null;
    all.set(id, {
      id,
      key,
      name,
      level,
      hitpoints: Number(get(config, 'hitpoints') ?? 1),
      options,
      category,
      hit: hardest(config, level, scripts.fightsOwnWay(key, category)),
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
