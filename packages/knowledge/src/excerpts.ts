import type { QuestFacts } from '@harness/protocol';
import type { Library } from './runescript.ts';

const TRIGGER = /^(?:op|ap)(?:npc|loc|held|obj)[u\d],([\w:]+)$/;
/** Enough to work a step out from. */
const MOST = 6000;

const tidy = (source: string) =>
  source
    .replace(/<p,\w+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();

export interface Excerpt {
  quest: string;
  /** The name that players see. */
  name: string;
  text: string;
}

/** The parts of the scripts that are about a quest, by what they belong to. */
export function readExcerpts(
  library: Library,
  quests: QuestFacts[],
  nameOf: (key: string) => string | undefined,
): Excerpt[] {
  const texts = new Map<string, Excerpt>();
  // What counts the quest points knows all quests, and says nothing about any of them.
  const knows = (source: string) =>
    quests.filter((q) => new RegExp(`%${q.variable}\\b`).test(source)).length;
  const general = new Set(
    [...library.names()].filter((n) => n.startsWith('proc,') && knows(library.source(n)) > 5),
  );
  for (const script of library.names()) {
    const key = TRIGGER.exec(script)?.[1];
    const name = key && nameOf(key);
    if (!name) continue;
    const parts = [...library.reach(script, 60, (n) => general.has(n))];
    const sources = parts.map((p) => ({ p, source: library.source(p) }));
    for (const quest of quests) {
      const variable = new RegExp(`%${quest.variable}\\b`);
      const about = sources.filter(({ source }) => variable.test(source));
      if (about.length === 0) continue;
      const own = sources.filter(
        ({ p, source }) => p === script || !p.startsWith('proc,') || variable.test(source),
      );
      const id = `${quest.key}:${name}`;
      const before = texts.get(id)?.text ?? '';
      const text = own
        .filter(({ p }) => !before.includes(`[${p}]`))
        .map(({ p, source }) => `[${p}]\n${tidy(source)}`)
        .join('\n');
      texts.set(id, { quest: quest.key, name, text: `${before}\n${text}`.trim().slice(0, MOST) });
    }
  }
  return [...texts.values()];
}
