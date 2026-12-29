import type { OpenedShop, Scripts } from './script.ts';
import type { Attack, Guard } from '@harness/protocol';
import { get, param, type Config, type Content } from './content.ts';
import { attackOf, guardOf } from './wearables.ts';

export interface Creature {
  id: number;
  key: string;
  name: string;
  /** Combat level, or 0 if it cannot be fought or does not show one. */
  level: number;
  hitpoints: number;
  options: string[];
  /** What to choose to have it open its shop, and what has to be done before. */
  opens: (OpenedShop & { option: string; answers: string[] }) | null;
  category: string | null;
  /**
   * Attacks first, from how many tiles away, and whether from there. Some spare whoever wears a
   * thing of some kind.
   */
  hunts: {
    range: number;
    always: boolean;
    afar: boolean;
    spares: string | null;
    /** It also turns on whoever is being fought already. */
    joins: boolean;
  } | null;
  /** The most that one attack takes, in hitpoints. A guess if it fights in a way of its own. */
  hit: number;
  /** The most that a blow of it takes, without its spells and arrows. */
  blow: number;
  /** The most that one attack takes from whoever wears the shield against its fire. */
  shielded: number | null;
  /**
   * How many tiles wide it stands in the way for good, as a guard that lets by whoever talks to it
   * does. 0 for all that move, or can be fought or pushed.
   */
  bars: number;
  guard: Guard;
  attacks: Attack[];
  /** How badly its attacks poison. */
  poison: number;
  config: Config;
}

const WANDER = 5;

/** As the game works it out, in npc_combat_melee.rs2 and npc_combat_ranged.rs2. */
function hardest(config: Config, skill: 'strength' | 'ranged', extra: string): number {
  const level = Number(get(config, skill) ?? 1) + 9;
  const bonus = Number(param(config, extra) ?? 0) + 64;
  return Math.floor((level * bonus + 320) / 640);
}

/** Whoever opens a shop only in a conversation, and what to answer. Reviewed by hand. */
const talkers: Record<string, string[]> = {
  regicidegeneralshopkeeper: ['Yes please. What are you selling?'],
};

function opening(config: Config, key: string, scripts: Scripts): Creature['opens'] {
  const answers = talkers[key] ?? [];
  const wanted = answers.length > 0 ? /^talk-to$/i : /^(trade|buy)$/i;
  for (const n of [1, 2, 3, 4, 5]) {
    const option = get(config, `op${n}`);
    if (!option || !wanted.test(option)) continue;
    const shop = scripts.shop(n, key);
    if (shop) return { ...shop, option, answers };
    // The script of all shop keepers.
    if (param(config, 'owned_shop')) return { own: null, quests: [], option, answers };
  }
  return null;
}

/** The most that each spell takes, by the name of its number. */
export function mostOf(content: Content): Map<string, number> {
  const all = new Map<string, number>();
  for (const { lines } of content.configs('dbrow').values()) {
    const data = Object.fromEntries(
      lines.flatMap(([k, v]) => (k === 'data' ? [v.split(',') as [string, string]] : [])),
    );
    if (data['spell']?.startsWith('^'))
      all.set(data['spell'].slice(1), Number(data['maxhit'] ?? 0));
  }
  return all;
}

export function creatures(content: Content, scripts: Scripts): Map<number, Creature> {
  const modes = content.configs('hunt');
  const configs = content.configs('npc');
  const spells = mostOf(content);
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
    const minds = mode && !['off', undefined].includes(get(mode, 'check_nottoostrong'));
    const options = [1, 2, 3, 4, 5]
      .map((n) => get(config, `op${n}`))
      .filter((o): o is string => o !== undefined && o !== 'hidden');
    const range = Number(get(config, 'huntrange') ?? 0);
    const level = Number(get(config, 'vislevel')) || 0;
    const category = get(config, 'category') ?? null;
    const blow = hardest(config, 'strength', 'strengthbonus');
    const fire = scripts.fire(key, category);
    // What its scripts do not say plainly can only be guessed.
    const guess = scripts.shoots(key, category)
      ? hardest(config, 'ranged', 'rangebonus')
      : scripts.fightsOwnWay(key, category) && !scripts.onlyHits(key, category)
        ? (scripts.tricks(key, category, spells) ?? 2 + Math.ceil(level / 3))
        : 0;
    const hit = Math.max(blow, fire?.bare ?? guess, scripts.strikes(key, category) ?? 0);
    all.set(id, {
      id,
      key,
      name,
      level,
      hitpoints: Number(get(config, 'hitpoints') ?? 1),
      options,
      opens: opening(config, key, scripts),
      category,
      hit,
      blow,
      shielded: fire && Math.max(blow, fire.shielded),
      bars:
        get(config, 'moverestrict') === 'nomove' &&
        get(config, 'blockwalk') === 'all' &&
        options.every((o) => /^talk-to$/i.test(o))
          ? Number(get(config, 'size') ?? 1)
          : 0,
      guard: guardOf(config),
      attacks: scripts
        .means(key, category)
        .map((how) => ({ ...attackOf(config, how), most: how === 'melee' ? blow : hit })),
      poison: Number(param(config, 'poison_severity') ?? 0),
      hunts:
        attacks && (options.includes('Attack') || scripts.fightsOwnWay(key, category))
          ? {
              range,
              always: !minds,
              afar: get(mode, 'find_newmode') === 'applayer2',
              joins: get(mode, 'check_notcombat') === undefined,
              spares: /^worn,(\w+),<1$/.exec(get(mode, 'check_invcat') ?? '')?.[1] ?? null,
            }
          : null,
      config,
    });
  }
  return all;
}

const numberOf = ({ config }: Creature, key: string, usual: number) =>
  Number(get(config, key) ?? usual);
/** How many tiles wide it is. */
export const sizeOf = (c: Creature): number => numberOf(c, 'size', 1);
/** How far from where it appears it goes after somebody. */
export const maxRange = (c: Creature): number => numberOf(c, 'maxrange', 7);
/** From how far off it shoots or casts, if it can. */
export const attackRange = (c: Creature): number => numberOf(c, 'attackrange', 7);

/** How far from where it appears it may be met. */
export const wander = ({ config }: Creature): number =>
  get(config, 'moverestrict') === 'nomove' || get(config, 'defaultmode') === 'none'
    ? 0
    : Number(get(config, 'wanderrange') ?? WANDER);

export const deathDrop = (c: Creature) => param(c.config, 'death_drop') ?? 'bones';
