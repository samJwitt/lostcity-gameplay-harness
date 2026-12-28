import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { callItem, CLUE_SCROLL, namesakes } from '@harness/protocol';

/** One `[name]` block of a config file: its settings in order, because some may repeat. */
export interface Config {
  name: string;
  file: string;
  lines: [key: string, value: string][];
}

/** The pinned Content repository on this machine, read as plain text. */
export interface Content {
  /** Names by ID, from `pack/<kind>.pack`. */
  pack(kind: string): Map<number, string>;
  /** All config blocks in files with this extension, by name. */
  configs(extension: string): Map<string, Config>;
  /** All files under `scripts` with this extension. */
  files(extension: string): { file: string; text: string }[];
  /** The map squares, as `50_50`, with their text. */
  maps(): Iterable<{ x: number; z: number; text: string }>;
  /** A file in the `maps` folder, by lines. */
  mapFile(name: string): string[];
}

export const get = (c: Config, key: string): string | undefined =>
  c.lines.findLast(([k]) => k === key)?.[1];
/** The value of a `param=name,value` line. */
export const param = (c: Config, name: string): string | undefined =>
  c.lines.find(([k, v]) => k === 'param' && v.startsWith(`${name},`))?.[1].slice(name.length + 1);

/** The value of a table row's column. */
export const col = (c: Config, name: string) =>
  c.lines.find(([k, v]) => k === 'data' && v.startsWith(`${name},`))?.[1].slice(name.length + 1);
export const cols = (c: Config, name: string) =>
  c.lines
    .filter(([k, v]) => k === 'data' && v.startsWith(`${name},`))
    .map(([, v]) => v.slice(name.length + 1));

export function parseConfigs(text: string, file: string): Config[] {
  const all: Config[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\/\/.*/, '').trim();
    const name = /^\[(.+)\]$/.exec(line)?.[1];
    if (name) all.push({ name, file, lines: [] });
    const at = line.indexOf('=');
    if (!name && at > 0) all.at(-1)?.lines.push([line.slice(0, at), line.slice(at + 1)]);
  }
  return all;
}

const MAP = /^m(\d+)_(\d+)\.jm2$/;
/** Leftovers of the content's own tools and tests, which are not part of the game. */
const NOT_GAME = /^_test\//;

/** The three folders that are used. */
export const FOLDERS = ['maps', 'pack', 'scripts'] as const;

/** Where the content's files come from. */
export interface Files {
  /** All files in one of the folders, at any depth, by their paths in it. */
  list(folder: string): string[];
  read(folder: string, file: string): string;
}

export const filesIn = (dir: string): Files => ({
  list: (folder) => readdirSync(path.join(dir, folder), { recursive: true, encoding: 'utf8' }),
  read: (folder, file) => readFileSync(path.join(dir, folder, file), 'utf8'),
});

/** Files held in memory, by paths such as `maps/m50_50.jm2`. */
export function filesFrom(all: ReadonlyMap<string, Uint8Array | string>): Files {
  const decoder = new TextDecoder();
  return {
    list: (folder) =>
      [...all.keys()]
        .filter((name) => name.startsWith(`${folder}/`))
        .map((name) => name.slice(folder.length + 1)),
    read(folder, file) {
      const found = all.get(`${folder}/${file}`);
      if (found === undefined) throw new Error(`The content has no ${folder}/${file}.`);
      return typeof found === 'string' ? found : decoder.decode(found);
    },
  };
}

export function openContent({ list, read }: Files): Content {
  const names = list('scripts');
  const files = (extension: string) =>
    names
      .filter((n) => n.endsWith(`.${extension}`) && !NOT_GAME.test(n))
      .sort()
      .map((file) => ({ file, text: read('scripts', file) }));
  const pack = (kind: string) =>
    new Map(
      read('pack', `${kind}.pack`)
        .split('\n')
        .filter((line) => line.includes('='))
        .map((line) => [Number(line.slice(0, line.indexOf('='))), line.trim().split('=')[1]!]),
    );
  /** The numbers of the items, which are only looked at if there are clue scrolls. */
  let numbers: Map<string, number> | undefined;
  const numberOf = (key: string) =>
    (numbers ??= new Map([...pack('obj')].map(([id, name]) => [name, id]))).get(key);
  /** What an item goes by here, if the game calls others the same. */
  const ownName = (c: Config): string | undefined => {
    const id = get(c, 'name') === CLUE_SCROLL ? numberOf(c.name) : undefined;
    return id === undefined ? namesakes.get(c.name)?.name : callItem(id, CLUE_SCROLL);
  };
  return {
    files,
    pack,
    configs: (extension) =>
      new Map(
        files(extension).flatMap(({ file, text }) =>
          parseConfigs(text, file).map((c) => {
            const own = extension === 'obj' ? ownName(c) : undefined;
            if (own) c.lines = c.lines.map(([k, v]) => [k, k === 'name' ? own : v]);
            return [c.name, c] as const;
          }),
        ),
      ),
    *maps() {
      for (const name of list('maps').sort()) {
        const square = MAP.exec(name);
        if (square) yield { x: +square[1]!, z: +square[2]!, text: read('maps', name) };
      }
    },
    mapFile: (name) => read('maps', name).split(/\r?\n/),
  };
}
