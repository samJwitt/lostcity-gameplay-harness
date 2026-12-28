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

/** Those that no way leads to which the router knows, and why (CLUES.md). */
const CUT_OFF: Record<string, string> = {
  trail_clue_medium_sextant006: 'the island at Baxtorian Falls takes a raft and a rope',
  trail_clue_medium_sextant008: 'on Crandor',
  trail_clue_hard_sextant017: 'in the Kharazi Jungle',
  trail_clue_hard_sextant018: 'in the Kharazi Jungle',
  trail_clue_hard_sextant019: 'in the Kharazi Jungle',
  trail_clue_hard_sextant020: 'in the shipyard on Karamja, where the gate is guarded',
  trail_clue_hard_sextant024: "in Gu'Tanoth, behind rocks that are jumped over",
  trail_clue_hard_sextant028: 'inside a ring of the Duel Arena',
  trail_clue_hard_riddle011: 'in the sewers of Varrock, behind a web that only a blade cuts',
};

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
  const asked = links.flatMap((l) => Object.entries(l.items)).filter(([item]) => sold.has(item));
  /** Whoever has done and learned everything, and has bought what ways take. */
  const who: Traveller = {
    ...{ combat: 126, quests: atlas.quests.map((q) => q.name) },
    levels: Object.fromEntries(links.flatMap((l) => Object.keys(l.levels)).map((s) => [s, 99])),
    items: { ...Object.fromEntries(asked), Coins: 10_000 },
  };
  // Ways through the Wilderness are only looked for by whoever goes there.
  const isNextTo = (spots: Spot[]) =>
    spots.some((s) =>
      inWilderness(s)
        ? atlas.route(LUMBRIDGE, s, who)?.short === 0
        : atlas.reaches(LUMBRIDGE, s, who),
    );
  /** Whether there is a way to where something of a step is done. */
  function isOpen({ go, talk, kill, at }: Clue['steps'][number]['do'][number]): boolean {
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
      );
    }
    return world.scenery
      .filter((s) => s.x === x && s.z === z && s.level === level && s.type.name)
      .some((s) => isNextTo([...world.closed.around(s)].map((t) => ({ ...t, level }))));
  }
  for (const { key, steps, guardian } of clues) {
    // The guardian comes to where somebody digs.
    const parts = steps.flatMap((s) => s.do).filter((d) => !guardian || d.kill !== guardian.name);
    const shut = parts.filter((d) => !isOpen(d));
    if (key in CUT_OFF && shut.length === 0) problems.push(`${key}: there is a way after all`);
    if (key in CUT_OFF) continue;
    for (const { at, talk, kill, interact } of shut) {
      const where = at ? `${at.x},${at.z},${at.level}` : 'anywhere';
      problems.push(`${key}: there is no way to ${talk ?? kill ?? interact ?? 'dig'} at ${where}`);
    }
  }
  for (const key of Object.keys(CUT_OFF)) if (!known.has(key)) problems.push(`There is no ${key}`);
  return problems;
}

const anybody = (): Traveller => ({ combat: 126, levels: {}, items: { Coins: 10_000 } });
