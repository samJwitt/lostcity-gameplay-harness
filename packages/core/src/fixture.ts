import type { PlayerRecord } from './player.ts';

/**
 * Make a recording fit for the repository: other players are left out, and every name given,
 * and the character's own, becomes a made-up one.
 */
export function cleanRecording(lines: string[], names: string[] = []): string[] {
  const entries = lines
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as PlayerRecord & { at?: number });
  const others = new Set<string>();
  const own = new Set(names);
  for (const { snapshot } of entries) {
    if (!snapshot) continue;
    own.add(snapshot.me.name);
    for (const player of snapshot.players) others.add(player.name);
  }
  const start = entries[0]?.at ?? 0;
  const replace = (text: string) => {
    // Longest first, so that a name inside another one does not leave a part behind.
    const all = [...[...own].map((n) => [n, 'Player']), ...[...others].map((n) => [n, 'Someone'])]
      .filter(([name]) => name)
      .sort((a, b) => b[0]!.length - a[0]!.length);
    return all.reduce((t, [name, by]) => t.replace(new RegExp(pattern(name!), 'gi'), by!), text);
  };
  return entries.map(({ at, ...entry }) => {
    if (entry.snapshot) entry.snapshot = { ...entry.snapshot, players: [] };
    const time = at === undefined ? {} : { at: at - start };
    return replace(JSON.stringify({ ...time, ...entry }));
  });
}

/** The game shows underscores in names as spaces. Only whole words count. */
const pattern = (name: string) =>
  `(?<![a-z0-9])${name
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/[ _]/g, '[ _]')}(?![a-z0-9])`;
