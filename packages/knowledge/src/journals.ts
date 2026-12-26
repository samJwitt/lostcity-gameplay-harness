import type { JournalStage, QuestFacts } from '@harness/protocol';
import { get, type Content } from './content.ts';
import { questNames, questVariables } from './quests.ts';
import type { Host, Library, Value } from './runescript.ts';

/** The most pages to have written for one stage. */
const MOST_PAGES = 200;

/** What a page of the journal says, without its colours and line ends. */
export const plainText = (text: string): string =>
  text
    .replace(/@\w{3}@/g, '')
    .replace(/\\n|\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** What the journal says of a quest, for a character as far as `get` says, and with this bag. */
export function journalText(
  library: Library,
  key: string,
  read: (variable: string) => Value,
  count: (item: string) => number,
  bit: (n: number) => boolean = () => false,
): string | null {
  let said: string | null = null;
  const host: Host = {
    get: read,
    set: () => {},
    command(name, args) {
      if (name === 'inv_total') return args[0] === 'inv' ? count(String(args[1])) : 0;
      if (name === 'map_members') return true;
      if (name === 'stat' || name === 'stat_base') return 1;
      return undefined;
    },
    own(name, args) {
      if (name === 'command,testbit') return nothing(Number(bit(Number(args[1]))));
      const [, helper] = /^proc,(\w+)$/.exec(name) ?? [];
      const told = helper && args.length === 0 ? read(`~${helper}`) : 0;
      if (told) return nothing(told);
      if (name === 'proc,quest_journal') said = plainText(String(args[1] ?? ''));
      else if (!/^proc,(send_quest|music|if_|quest_journal)/.test(name)) return undefined;
      return nothing();
    },
  };
  try {
    // A journal never waits.
    const run = library.run(`if_button,questlist:${key}`, [], host);
    for (let step = run.next(); !step.done; step = run.next(0));
  } catch {
    return null;
  }
  return said;
}

// eslint-disable-next-line require-yield
function* nothing(...values: Value[]): Generator<never, Value[], number> {
  return values;
}

/** Every page that is written for a stage, whatever the bits are that the journal looks at. */
export function* pagesOf(
  write: (bit: (n: number) => boolean) => string | null,
): Generator<string | null> {
  yield write(() => true);
  const tried: { n: number; is: boolean }[] = [];
  for (let i = 0; i < MOST_PAGES; i++) {
    const asked: typeof tried = [];
    yield write((n) => {
      const known = asked.find((b) => b.n === n);
      if (known) return known.is;
      asked.push({ n, is: tried[asked.length]?.is ?? false });
      return asked.at(-1)!.is;
    });
    // The next time, the last one that was not set is, and all before it are as they were.
    while (asked.at(-1)?.is) asked.pop();
    if (asked.length === 0) return;
    asked.at(-1)!.is = true;
    tried.splice(0, Infinity, ...asked);
  }
}

const number = (library: Library, text: string): number | null => {
  const value = text.startsWith('^') ? library.constant(text.slice(1)) : Number(text);
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
};

/** What a script tells apart where it switches by a variable, without the switches inside that. */
export function casesOf(source: string, variable: string): string[] {
  const starts = source.matchAll(new RegExp(`switch_int\\s*\\(\\s*%${variable}\\s*\\)\\s*{`, 'g'));
  return [...starts].flatMap(({ 0: start, index }) => {
    const cases: string[] = [];
    let depth = 1;
    // What is in quotes may have anything in it.
    const rest = source.slice(index + start.length);
    for (const [part, list] of rest.matchAll(/"[^"]*"|[{}]|\bcase\s+([^:]+):/g)) {
      if (part === '{') depth++;
      else if (part === '}' && --depth === 0) break;
      else if (list && depth === 1) cases.push(...list.split(',').map((c) => c.trim()));
    }
    return cases;
  });
}

/**
 * What a page compares each variable with, but for one, and how these can go together. First comes
 * how all are at the beginning. For those that it only looks at in parts, `elsewhere` tells what
 * other scripts compare them with. A variable of which a little script reads a part, such as
 * `~death_get_map`, goes by the name of that script.
 */
function sidesOf(
  library: Library,
  key: string,
  but: string,
  elsewhere: (variable: string) => number[],
): Map<string, number>[] {
  const known = new Map<string, Set<number>>();
  const source = library.source(`if_button,questlist:${key}`);
  for (const [, read, text] of source.matchAll(/(%\w+|~\w+)\s*(?:[<>]=?|[=!])\s*(\^\w+|\d+)/g)) {
    const name = read!.replace('%', '');
    const value = number(library, text!);
    if (name === but || value === null) continue;
    known.set(name, (known.get(name) ?? new Set([0])).add(value));
  }
  // Some variables hold several things that are so or not, each by itself.
  for (const [, name, text] of source.matchAll(/testbit\(%(\w+), *(\^\w+|\d+)\)/g)) {
    const bit = number(library, text!);
    if (name === but || bit === null) continue;
    known.set(name!, (known.get(name!) ?? new Set([0])).add(2 ** bit));
  }
  // Others hold a number in some of their bits.
  const word = '(\\^\\w+|\\d+)';
  const range = `getbit_range\\(%(\\w+), *${word}, *${word}\\) *([<>]=?|[=!]) *${word}`;
  for (const [, name, first, , sign, text] of source.matchAll(new RegExp(range, 'g'))) {
    const [from, value] = [number(library, first!), number(library, text!)];
    if (name === but || from === null || value === null) continue;
    const other = sign === '>' ? value + 1 : value;
    known.set(name!, (known.get(name!) ?? new Set([0])).add(other * 2 ** from));
  }
  for (const [, name] of source.matchAll(/%(\w+)/g)) {
    if (name !== but && !known.has(name!)) known.set(name!, new Set([0, ...elsewhere(name!)]));
  }
  // What is only asked whether it is still as at the beginning can be otherwise.
  for (const values of known.values()) if (values.size === 1) values.add(1);
  let all = [new Map<string, number>()];
  for (const [name, values] of known) {
    if (all.length * values.size > MOST_PAGES) continue;
    all = all.flatMap((side) => [...values].map((v) => new Map([...side, [name, v]])));
  }
  return all;
}

/**
 * All quests of the game's list: what tells how far each of them is, and what it gives. The
 * journal's texts are found by having the game's own scripts write them for every stage.
 */
export function readQuests(content: Content, library: Library): QuestFacts[] {
  const names = questNames(content);
  const variables = questVariables(content);
  const objs = content.configs('obj');
  const itemName = (key: string) =>
    get(objs.get(key) ?? { name: key, file: '', lines: [] }, 'name');
  const scripts = [...library.names()];
  const quests: QuestFacts[] = [];
  /** The values that the scripts compare a variable with, whole or in part. */
  const compared = (variable: string): number[] => {
    // How far another quest is has its own pages.
    if (variables.has(variable)) return [];
    const use = new RegExp(`%${variable}\\b[^;{&|]*?[<>=!]\\s*(\\^\\w+|\\d+)`, 'g');
    const all = scripts.flatMap((s) => [...library.source(s).matchAll(use)].map((m) => m[1]!));
    return [...new Set(all.map((text) => number(library, text)))].filter((n) => n !== null);
  };
  for (const [key, name] of names) {
    const found = [...variables].find(([, quest]) => quest.name === name);
    if (!found) continue;
    const [variable, quest] = found;
    const complete = number(library, `^${quest.complete}`) ?? number(library, quest.complete);
    if (complete === null) continue;
    const values = new Set([0, complete]);
    const counted = new Set<number>();
    const uses = new RegExp(`%${variable}\\s*(?:[<>]=?|[=!])\\s*(\\^\\w+|\\d+)`, 'g');
    const counts = new RegExp(`%${variable}\\s*=\\s*add\\(\\s*%${variable}\\s*,\\s*1\\s*\\)`);
    for (const script of scripts) {
      const source = library.source(script);
      if (!source.includes(`%${variable}`)) continue;
      const all = [...source.matchAll(uses)].map((m) => m[1]!);
      all.push(...casesOf(source, variable));
      // What is counted up one by one, such as votes, may be at any number.
      if (counts.test(source)) for (let n = 1; n < complete; n++) counted.add(n);
      for (const text of all) {
        const value = number(library, text.trim());
        if (value !== null && value >= 0 && value <= complete) values.add(value);
      }
    }
    const sides = sidesOf(library, key, variable, compared);
    const written = [...new Set([...values, ...counted])]
      .sort((a, b) => a - b)
      .map((at) => {
        const pages = sides.map((side) => {
          const read = (v: string) => (v === variable ? at : (side.get(v) ?? 0));
          return [0, 100]
            .flatMap((n) => [...pagesOf((bit) => journalText(library, key, read, () => n, bit))])
            .filter((t) => t !== null && t !== '');
        });
        return { at, usual: pages[0] ?? [], pages: new Set(pages.flat() as string[]) };
      });
    // Of what is counted, only those matter that the journal tells apart.
    const all = written.filter(
      ({ at, usual }, i) =>
        values.has(at) ||
        !written.some((w, j) => (j < i || values.has(w.at)) && w.usual.join() === usual.join()),
    );
    // Of what depends on other things too, a page that is there at any stage says nothing. The
    // others count for all of the stages at which they are.
    const isUsual = (text: string) => all.some(({ usual }) => usual.includes(text));
    const under = all.filter(({ at }) => at > 0 && at < complete);
    const isAnywhere = (text: string) =>
      under.length > 1 && under.every(({ pages }) => pages.has(text));
    const stages: JournalStage[] = all.flatMap(({ at, pages }) => {
      const texts = [...pages].filter((t) => isUsual(t) || !isAnywhere(t));
      return texts.length > 0 ? [{ at, texts }] : [];
    });
    const ends = scripts.filter((s) => library.source(s).includes(`questlist:${key},`));
    const end = ends.find((s) => /~send_quest_complete2?\(/.test(library.source(s))) ?? '';
    const source = library.source(end);
    const xp: Record<string, number> = {};
    for (const [, skill, tenths] of source.matchAll(/stat_advance\((\w+), *(\d+)\)/g)) {
      xp[skill!] = (xp[skill!] ?? 0) + Number(tenths) / 10;
    }
    const items: Record<string, number> = {};
    for (const [, item, count] of source.matchAll(/inv_add\(inv, *(\w+), *(\d+)\)/g)) {
      const called = itemName(item!) ?? item!;
      items[called] = (items[called] ?? 0) + Number(count);
    }
    const points = /questlist:\w+, *[^;]*?\^(\w+_questpoints)/.exec(source)?.[1];
    quests.push({
      ...{ key, name, variable, complete, stages, xp, items },
      points: number(library, `^${points ?? `${key}_questpoints`}`) ?? 0,
    });
  }
  return quests;
}
