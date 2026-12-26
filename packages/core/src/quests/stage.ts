import type { QuestFacts, Snapshot } from '@harness/protocol';
import type { Player } from '../player.ts';
import { closeWindow } from '../skills/skill.ts';

/** Texts that are this much alike may be the same: the bag changes a line or two. */
const NEARLY = 0.03;
/** Less alike than this, it is some other text. */
const ALIKE = 0.25;
/** Words that follow each other tell more than words alone. */
const RUN = 3;
const WAIT_TICKS = 6;

const plain = (text: string) => text.toLowerCase().replace(/[^a-z\d]+/g, ' ');

function runs(text: string): Set<string> {
  const words = plain(text).trim().split(' ');
  if (words.length < RUN) return new Set([words.join(' ')]);
  return new Set(
    words.slice(RUN - 1).map((_, i) => [words[i], words[i + 1], words[i + 2]].join(' ')),
  );
}

/** How much two texts have in common, from 0 to 1. */
function likeness(x: Set<string>, y: Set<string>): number {
  const both = [...x].filter((r) => y.has(r)).length;
  return both / (x.size + y.size - both);
}

/** How much of a text a page has in it, from 0 to 1, whatever else it says. */
function partOf(text: string, page: string): number {
  const all = runs(text);
  const [own, more] = [plain(text).trim(), runs(page)];
  if (own.split(' ').length < RUN) return own !== '' && plain(page).includes(own) ? 1 : 0;
  return [...all].filter((r) => more.has(r)).length / all.size;
}

/**
 * The stages at which the journal says this. There may be several, because the game does not
 * always write something new. Lines that no known page has tell nothing: some journals write of
 * many things that do not hang together, in more ways than can be listed.
 */
export function stagesFor(quest: QuestFacts, text: string): number[] {
  const pages = quest.stages.map(({ at, texts }) => ({ at, texts: texts.map(runs) }));
  const known = new Set(pages.flatMap((p) => p.texts.flatMap((t) => [...t])));
  const said = new Set([...runs(text)].filter((r) => known.has(r)));
  const scores = pages.map(({ at, texts }) => ({
    at,
    score: Math.max(...texts.map((t) => likeness(t, said))),
  }));
  const best = Math.max(0, ...scores.map((s) => s.score));
  if (best < ALIKE) {
    // Some pages say far more than what the stage alone puts there. That is still in them, and of
    // the stages that this holds for, the one with the most to say is the latest.
    const inIt = quest.stages.flatMap(({ at, texts }) =>
      texts.filter((t) => partOf(t, text) >= 1 - ALIKE).map((t) => ({ at, size: runs(t).size })),
    );
    const most = Math.max(...inIt.map(({ size }) => size));
    return [...new Set(inIt.filter(({ size }) => size === most).map(({ at }) => at))];
  }
  return scores.filter((s) => s.score >= best - NEARLY).map((s) => s.at);
}

/** What the game's list of quests says: by its colours alone, without opening anything. */
export function colourOf(s: Snapshot, name: string): 'not begun' | 'begun' | 'done' | null {
  if (!s.quests) return null;
  if (s.quests.done.includes(name)) return 'done';
  return s.quests.started.includes(name) ? 'begun' : 'not begun';
}

/** Open the page of a quest in the journal, read it and close it again. Null if that fails. */
export async function readJournal(player: Player, name: string): Promise<string | null> {
  await closeWindow(player);
  const { tab } = await player.state();
  await player.send({ do: 'tab', tab: 'quests' });
  await player.next();
  const entry = player.now!.side?.buttons.find((b) => plain(b.text) === plain(name));
  let text: string | null = null;
  if (entry) {
    await player.send({ do: 'press', component: entry.component });
    for (let i = 0; i < WAIT_TICKS && !player.now!.window; i++) await player.next();
    // The lines arrive with the window or just after.
    await player.next();
    text = player.now!.window?.text.join(' ') ?? null;
    await closeWindow(player);
  }
  if (tab !== 'quests') await player.send({ do: 'tab', tab });
  return text;
}

export interface Stage {
  /** The game's numbers for how far the quest may be. */
  at: number[];
  isDone: boolean;
  /** What the journal says, where it was asked. */
  text?: string;
}

/** How far a quest is, or null if that cannot be found out. */
export async function stageOf(player: Player, quest: QuestFacts): Promise<Stage | null> {
  const colour = colourOf(await player.state(), quest.name);
  if (colour === 'done') return { at: [quest.complete], isDone: true };
  if (colour === 'not begun') return { at: [0], isDone: false };
  const text = await readJournal(player, quest.name);
  if (!text) return null;
  const all = stagesFor(quest, text).filter((n) => n !== quest.complete);
  // A few quests have the colour from the first talk on, but count from later.
  const later = all.filter((n) => n !== 0);
  const at = later.length > 0 ? later : all;
  return at.length > 0 ? { at, isDone: false, text } : null;
}
