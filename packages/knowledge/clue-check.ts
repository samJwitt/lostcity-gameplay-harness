import {
  inWilderness,
  type Clue,
  type ClueKind,
  type ClueTier,
  type Spot,
  type Traveller,
} from '@harness/protocol';
import { cluesInPlay, type Atlas, type Content, type readWorld } from './src/index.ts';

const LUMBRIDGE: Spot = { x: 3222, z: 3218, level: 0 };

/** How many clues of each kind there are. */
const COUNTS: Record<ClueTier, Partial<Record<ClueKind, number>>> = {
  easy: { dig: 6, search: 46, talk: 14 },
  medium: { dig: 4, coordinates: 20, search: 5, locked: 7, talk: 14, challenge: 6 },
  hard: { dig: 10, coordinates: 31, search: 10, talk: 4, puzzle: 9 },
};

/** The only one that no way leads to: inside a ring of the Duel Arena (CLUES.md). */
const NEVER = ['trail_clue_hard_sextant028'];
/** What a trail is worth at least, in coins, so that nobody is told nonsense. */
const LEAST: Record<ClueTier, number> = { easy: 100, medium: 1000, hard: 10_000 };

/** Whether all clues in play are known, and whether somebody who may go anywhere gets to them. */
export function checkClues({
  atlas,
  content,
  world,
}: {
  atlas: Atlas;
  content: Content;
  world: ReturnType<typeof readWorld>;
}): string[] {
  const problems: string[] = [];
  const clues = Object.values(atlas.clues);
  const known = new Map(clues.map((c) => [c.key, c]));
  for (const { key } of cluesInPlay(content)) {
    if (!known.get(key)?.steps.length) problems.push(`${key}: nobody knows how to solve it`);
  }
  for (const [tier, counts] of Object.entries(COUNTS)) {
    const all = Object.groupBy(
      clues.filter((c) => c.tier === tier),
      (c) => c.kind,
    );
    for (const kind of new Set([...Object.keys(counts), ...Object.keys(all)]) as Set<ClueKind>) {
      const [is, was] = [all[kind]?.length ?? 0, counts[kind] ?? 0];
      if (is !== was) problems.push(`${is} ${tier} clues are of the kind ${kind}, not ${was}`);
    }
  }

  const sold = new Set(
    atlas.shops(LUMBRIDGE, anybody()).flatMap((s) => s.sells.map((g) => g.item)),
  );
  const { links } = world.data;
  const asked = links
    .flatMap((l) => [...Object.entries(l.items), ...(l.oneOf ?? []).map((i) => [i, 1] as const)])
    .filter(([item]) => sold.has(item));
  /** Whoever has done and learned everything, and has bought what ways take. */
  const armed: Traveller = {
    ...{ combat: 126, quests: atlas.quests.map((q) => q.name) },
    levels: Object.fromEntries(links.flatMap((l) => Object.keys(l.levels)).map((s) => [s, 99])),
    items: { ...Object.fromEntries(asked), Coins: 10_000 },
  };
  // Some places are only open to who has no weapons, not even an axe.
  const bare: Traveller = {
    ...armed,
    items: Object.fromEntries(Object.entries(armed.items).filter(([i]) => !atlas.isArms(i))),
  };
  type Part = Clue['steps'][number]['do'][number];
  const isOpen = (part: Part) => [armed, bare].some((who) => isOpenTo(part, who));
  // Ways through the Wilderness are only looked for by whoever goes there.
  const isNextTo = (spots: Spot[], who: Traveller) =>
    spots.some((s) =>
      inWilderness(s)
        ? atlas.route(LUMBRIDGE, s, who)?.short === 0
        : atlas.reaches(LUMBRIDGE, s, who),
    );
  /** Whether there is a way to where something of a step is done. */
  function isOpenTo({ go, talk, kill, at }: Part, who: Traveller): boolean {
    const name = talk ?? kill;
    if (name) {
      const homes = at ? [at] : world.spawns.filter((s) => s.creature.name === name);
      return (
        atlas.nearest(LUMBRIDGE, homes, who).length > 0 ||
        homes.some((s) => inWilderness(s) && (atlas.route(LUMBRIDGE, s, who)?.short ?? 9) <= 2)
      );
    }
    if (!at) return true;
    const { x, z, level } = at;
    if (go) {
      return isNextTo(
        [0, 1, -1].flatMap((dx) => [0, 1, -1].map((dz) => ({ x: x + dx, z: z + dz, level }))),
        who,
      );
    }
    return world.scenery
      .filter((s) => s.x === x && s.z === z && s.level === level && s.type.name)
      .some((s) =>
        isNextTo(
          [...world.closed.around(s)].map((t) => ({ ...t, level })),
          who,
        ),
      );
  }
  for (const { key, steps, guardian, never } of clues) {
    if (NEVER.includes(key) !== (never !== null)) {
      problems.push(`${key}: ${never ?? 'nothing says that nobody can do it'}`);
    }
    // The guardian comes to where somebody digs.
    const parts = steps.flatMap((s) => s.do).filter((d) => !guardian || d.kill !== guardian.name);
    const shut = parts.filter((d) => !isOpen(d));
    if (never && shut.length === 0) problems.push(`${key}: there is a way after all`);
    if (never) continue;
    for (const { at, talk, kill, interact } of shut) {
      const where = at ? `${at.x},${at.z},${at.level}` : 'anywhere';
      problems.push(`${key}: there is no way to ${talk ?? kill ?? interact ?? 'dig'} at ${where}`);
    }
  }
  for (const key of NEVER) if (!known.has(key)) problems.push(`There is no ${key}`);
  for (const [tier, least] of Object.entries(LEAST) as [ClueTier, number][]) {
    const { worth = 0 } = atlas.rewards[tier] ?? {};
    if (worth < least) problems.push(`The reward of ${tier} trails is only worth ${worth}`);
  }
  return problems;
}

const anybody = (): Traveller => ({ combat: 126, levels: {}, items: { Coins: 10_000 } });
