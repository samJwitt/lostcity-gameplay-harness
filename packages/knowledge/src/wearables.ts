import {
  ALWAYS,
  BONUS,
  STYLES,
  USUAL_RATE,
  type Attack,
  type Guard,
  type Means,
  type Style,
  type Trains,
  type Way,
  type Wearable,
} from '@harness/protocol';
import { cols, get, param, type Config, type Content } from './content.ts';
import { questVariables } from './quests.ts';

/** The numbers that the game gives the places where things are worn. */
const SLOTS: Record<string, number> = {
  ...{ hat: 0, back: 1, front: 2, righthand: 3, torso: 4, lefthand: 5 },
  ...{ legs: 7, hands: 9, feet: 10, ring: 12, quiver: 13 },
};
/** What the scripts call the ways of fighting, and what each trains. */
const TRAINS: Record<string, Trains> = {
  ...{ accurate: 'attack', aggressive: 'strength', defensive: 'defence', controlled: 'shared' },
};
const SHOTS: Record<string, Trains> = { accurate: 'ranged', rapid: 'speed', longrange: 'defence' };
const COUNTS = /^(?:(?:stab|slash|crush|range|magic)(?:attack|defence)|strengthbonus|rangebonus),/;

/** What a creature has against blows. */
export function guardOf(config: Config): Guard {
  const bonus = (name: string) => Number(param(config, name) ?? 0);
  return {
    defence: Number(get(config, 'defence') ?? 1),
    wits: Number(get(config, 'magic') ?? 1),
    ...{ stab: bonus('stabdefence'), slash: bonus('slashdefence'), crush: bonus('crushdefence') },
    ...{ range: bonus('rangedefence'), magic: bonus('magicdefence') },
  };
}

/** Against which defence a creature strikes. The scripts write it as `^slash_style`. */
export const usualStyle = (config: Config): Style =>
  STYLES.find((style) => param(config, 'damagetype')?.startsWith(`^${style}`)) ?? 'crush';

const SKILLS: Record<Means, [skill: string, bonus: string]> = {
  melee: ['attack', 'attackbonus'],
  range: ['ranged', 'rangeattack'],
  magic: ['magic', 'magicattack'],
};

/** How well a creature attacks in some way, as in npc_combat.rs2, npc_combat_ranged.rs2 and so on. */
export function attackOf(config: Config, how: Means): Omit<Attack, 'most'> {
  const [skill, bonus] = SKILLS[how];
  // It trains nothing, and always gets 1 for that.
  const level = Number(get(config, skill) ?? 1) + ALWAYS + 1;
  return {
    how,
    // Arrows are kept off by armour against the usual way of fighting of whoever shoots them.
    against: how === 'magic' ? 'magic' : usualStyle(config),
    roll: level * (Number(param(config, bonus) ?? 0) + BONUS),
  };
}

/** The ways of fighting by kind of weapon, in the order of their buttons. */
function readWays(content: Pick<Content, 'files' | 'configs'>): Map<string, Way[]> {
  const rows = content.configs('dbrow');
  const source =
    content.files('rs2').find(({ text }) => text.includes('[proc,combat_get_weapon_style_data]'))
      ?.text ?? '';
  const all = new Map<string, Way[]>();
  for (const [, kind, key] of source.matchAll(/case (weapon_\w+)\s*:\s*return\((\w+)\)/g)) {
    const row = rows.get(key!);
    if (!row) continue;
    const hits = cols(row, 'damagetype');
    all.set(
      kind!,
      cols(row, 'damagestyle').map((name, i) => {
        const [, how, way = ''] = /^\^style_(melee|ranged)_(\w+)$/.exec(name) ?? [];
        // For arrows it is called differently here than in the settings of things.
        const style = hits[i]!.replace(/^\^|_style$/g, '').replace('ranged', 'range');
        return {
          trains: (how === 'ranged' ? SHOTS : TRAINS)[way]!,
          hits: STYLES.find((s) => s === style)!,
        };
      }),
    );
  }
  return all;
}

/** What a script asks for before it lets a thing be worn. */
interface Asked {
  levels: Record<string, number>;
  quest?: string;
}

/** The scripts that ask for levels and quests, by name: what they want, given their numbers. */
function readAsking(content: Pick<Content, 'files'>): Map<string, (given: string[]) => Asked> {
  const quests = questVariables(content);
  const blocks = new Map<string, { takes: string[]; body: string }>();
  for (const { text } of content.files('rs2')) {
    if (!text.includes(',levelrequire_')) continue;
    for (const [, name, takes, body] of text.matchAll(
      /^\[(?:label|proc),(levelrequire_\w+)\]\(([^)]*)\)([\s\S]*?)(?=^\[|$(?![\s\S]))/gm,
    )) {
      blocks.set(name!, { takes: [...takes!.matchAll(/\$\w+/g)].map((m) => m[0]), body: body! });
    }
  }
  const read = (name: string, given: string[]): Asked => {
    const block = blocks.get(name);
    if (!block) return { levels: {} };
    const { takes, body } = block;
    const value = (text: string) => given[takes.indexOf(text)] ?? text;
    const asked: Asked = { levels: {} };
    for (const [, skill, least] of body.matchAll(/stat_base\((\w+)\) < (\$?\w+)/g)) {
      asked.levels[skill!] = Number(value(least!));
    }
    for (const [, variable] of body.matchAll(/%(\w+) < \^\w+_complete/g)) {
      const quest = quests.get(variable!)?.name;
      if (quest) asked.quest = quest;
    }
    for (const [, next, handed = ''] of body.matchAll(/[@~](levelrequire_\w+)(?:\(([^)]*)\))?/g)) {
      const more = read(
        next!,
        handed.split(',').map((n) => value(n.trim())),
      );
      Object.assign(asked.levels, more.levels);
      if (more.quest) asked.quest = more.quest;
    }
    return asked;
  };
  return new Map([...blocks.keys()].map((name) => [name, (given) => read(name, given)]));
}

/** The runes that staves stand for while they are held, by what the scripts call the staves. */
function readStaves(content: Pick<Content, 'configs'>): Map<string, string[]> {
  const objs = content.configs('obj');
  const all = new Map<string, string[]>();
  for (const row of content.configs('dbrow').values()) {
    if (get(row, 'table') !== 'magic_staff_table') continue;
    const rune = objs.get(cols(row, 'rune')[0] ?? '');
    const name = rune && get(rune, 'name');
    if (!name) continue;
    for (const staff of cols(row, 'staff')) all.set(staff, [...(all.get(staff) ?? []), name]);
  }
  return all;
}

/** Everything that can be worn, by its name. */
export function readWearables(
  content: Pick<Content, 'files' | 'configs'>,
): Record<string, Wearable> {
  const ways = readWays(content);
  const staves = readStaves(content);
  const asking = readAsking(content);
  const asked = new Map<string, Asked>();
  for (const { text } of content.files('rs2')) {
    for (const [, key, name, given] of text.matchAll(
      /^\[opheld2,(\w+)\]\s*@(levelrequire_\w+)\(([^)]*)\)/gm,
    )) {
      const wants = asking.get(name!)?.(given!.split(',').map((n) => n.trim()));
      if (wants) asked.set(key!, wants);
    }
  }
  const all: Record<string, Wearable> = {};
  for (const config of content.configs('obj').values()) {
    const name = get(config, 'name');
    const slot = SLOTS[get(config, 'wearpos') ?? ''];
    // Several things may have one name, such as those that a quest hands out. The first counts.
    if (!name || slot === undefined || all[name]) continue;
    const bonuses = Object.fromEntries(
      config.lines
        .filter(([k, v]) => k === 'param' && COUNTS.test(v))
        .map(([, v]) => v.split(','))
        .map(([k, v]) => [k!, Number(v)]),
    );
    const { levels, quest } = asked.get(config.name) ?? { levels: {} };
    const own = ways.get(get(config, 'category') ?? '');
    const gives = staves.get(config.name);
    all[name] = {
      ...{ slot, levels, bonuses },
      ...(quest && { quest }),
      ...(slot === SLOTS['righthand'] && {
        ...(get(config, 'wearpos2') === 'lefthand' && { isTwoHanded: true as const }),
        rate: Number(param(config, 'attackrate') ?? USUAL_RATE),
        ...(own && { ways: own }),
        ...(get(config, 'category') === 'weapon_staff' && { isStaff: true as const }),
        ...(gives && { gives }),
      }),
    };
  }
  return all;
}

const signed = (n: number) => `${n < 0 ? '−' : '+'}${Math.abs(n)}`;

/** What keeps blows off a creature, in words. The less, the more of them land. */
export const describeGuard = (g: Guard): string =>
  `Defence ${g.defence}, and against stab ${signed(g.stab)}, slash ${signed(g.slash)}, crush ${signed(g.crush)}, arrows ${signed(g.range)}; against spells magic ${g.wits} and ${signed(g.magic)}`;

/** What it is good for in a fight, in words. Empty if it is good for nothing. */
export function describeWearable(wearable: Wearable): string {
  const { levels, quest, bonuses, rate, ways, isStaff, gives } = wearable;
  const of = (end: 'attack' | 'defence') =>
    STYLES.flatMap((s) => {
      const n = bonuses[`${s}${end}`] ?? 0;
      return n === 0 ? [] : [`${s === 'range' ? 'arrows' : s} ${signed(n)}`];
    }).join(', ');
  const [attack, defence] = [of('attack'), of('defence')];
  const strength = bonuses['strengthbonus'];
  const hits = [...new Set((ways ?? []).map((w) => w.hits))].filter((h) => h !== 'range');
  const needs = Object.entries(levels)
    .filter(([, n]) => n > 1)
    .map(([skill, n]) => `${skill} ${n}`);
  if (quest) needs.push(`the quest ${quest}`);
  const does = [
    attack && `attack ${attack}`,
    strength && `strength ${signed(strength)}`,
    defence && `defence ${defence}`,
    ways && rate && `a blow every ${(rate * 0.6).toFixed(1)} seconds`,
    hits.length > 0 && `can ${hits.join(' or ')}`,
    gives && `stands for any number of ${gives.map((r) => `${r}s`).join(' and ')} while held`,
    isStaff && 'with it in the hand, spells of a fight are cast one after the other by themselves',
  ]
    .filter(Boolean)
    .join('; ');
  return [does, needs.length > 0 && `Needs ${needs.join(' and ')} to wear`]
    .filter(Boolean)
    .join('. ');
}
