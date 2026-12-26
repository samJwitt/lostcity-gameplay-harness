import { get, parseConfigs, type Content } from './content.ts';

/** How a quest is known to the game's scripts. */
export interface QuestVariable {
  /** As the list in the game shows it. */
  name: string;
  /** What the variable is when the quest is done. */
  complete: string;
  /** It is only a part of the quest: nothing is known of it but how it is at the end. */
  isPart?: true;
}

/**
 * Variables that hold how far a part of a quest is, which has to be done before the end. Doors that
 * ask for them stand open afterwards.
 */
const PARTS: Record<string, { key: string; complete: string }> = {
  // Finding the secret way, for the doors of the sherpa.
  death_map: { key: 'death', complete: 'death_scouted_area' },
};

const LISTED = /send_quest_progress_colour\(questlist:(\w+),\s*%(\w+),\s*\^(\w+)\)/g;

/** The names of the quests by their keys in the list, such as `cook`. */
export function questNames(content: Pick<Content, 'files'>): Map<string, string> {
  const list = content.files('if').find(({ file }) => file.endsWith('questlist.if'));
  return new Map(
    parseConfigs(list?.text ?? '', 'questlist.if')
      .filter((c) => get(c, 'buttontype') === 'normal' && get(c, 'text'))
      .map((c) => [c.name, get(c, 'text')!]),
  );
}

/** The variables that hold how far a quest is, by their names. */
export function questVariables(content: Pick<Content, 'files'>): Map<string, QuestVariable> {
  const names = questNames(content);
  const all = new Map<string, QuestVariable>();
  for (const { text } of content.files('rs2')) {
    for (const [, key, variable, complete] of text.matchAll(LISTED)) {
      const name = names.get(key!);
      if (name && !all.has(variable!)) all.set(variable!, { name, complete: complete! });
    }
  }
  return all;
}

/** The variables for parts of quests. */
export function partVariables(content: Pick<Content, 'files'>): Map<string, QuestVariable> {
  const names = questNames(content);
  return new Map(
    Object.entries(PARTS).flatMap(([variable, { key, complete }]) => {
      const name = names.get(key);
      return name ? [[variable, { name, complete, isPart: true }]] : [];
    }),
  );
}
