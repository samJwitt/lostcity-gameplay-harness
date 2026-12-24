import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { FOLDERS } from './content.ts';

const BLOCK = 512;
const REPOSITORY = 'LostCityRS/Content';

export const contentUrl = (commit: string) =>
  `https://codeload.github.com/${REPOSITORY}/tar.gz/${commit}`;

const text = (block: Uint8Array, from: number, length: number) => {
  const end = block.indexOf(0, from);
  const to = end < 0 || end > from + length ? from + length : end;
  return Buffer.from(block.subarray(from, to)).toString('utf8');
};

/** The files in a tar archive, one after another, without holding all of it. */
export async function* untar(
  chunks: AsyncIterable<Uint8Array>,
  wanted: (name: string) => boolean,
): AsyncGenerator<{ name: string; data: Uint8Array }> {
  let held: Buffer = Buffer.alloc(0);
  const source = chunks[Symbol.asyncIterator]();
  /** The next so many bytes, or null at the end. Skipped ones are not kept. */
  async function take(size: number, keep: boolean): Promise<Buffer | null> {
    const parts: Buffer[] = [];
    let missing = size;
    for (;;) {
      const part = held.subarray(0, missing);
      held = held.subarray(part.length);
      missing -= part.length;
      if (keep) parts.push(part);
      if (missing === 0) return Buffer.concat(parts);
      const { value, done } = await source.next();
      if (done) {
        if (missing === size) return null;
        throw new Error('The archive ends too early.');
      }
      held = Buffer.from(value as Uint8Array);
    }
  }

  let long: string | null = null;
  for (;;) {
    const head = await take(BLOCK, true);
    if (!head || head[0] === 0) return;
    const size = parseInt(text(head, 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size)) throw new Error('This is not a tar archive.');
    const type = String.fromCharCode(head[156]!);
    const prefix = text(head, 345, 155);
    const name: string = long ?? (prefix ? `${prefix}/` : '') + text(head, 0, 100);
    const isFile = type === '0' || type === '\0';
    const keep = type === 'x' || (isFile && wanted(name));
    const data = (await take(size, keep)) ?? Buffer.alloc(0);
    await take((BLOCK - (size % BLOCK)) % BLOCK, false);
    // The header before a file can hold a name that is too long for the file's own.
    if (type === 'x') long = /(?:^|\n)\d+ path=(.+)\n/.exec(data.toString('utf8'))?.[1] ?? null;
    else long = null;
    if (isFile && keep) yield { name, data };
  }
}

/** Get the content at a commit from GitHub: only the folders that are used. */
export async function fetchContent(
  url: string,
  progress: (megabytes: number) => void = () => {},
): Promise<Map<string, Uint8Array>> {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`GitHub answered ${response.status} for the game content.`);
  }
  let got = 0;
  let told = 0;
  const counted = async function* (body: AsyncIterable<Uint8Array>) {
    for await (const chunk of body) {
      got += chunk.length;
      if (got - told > 1_000_000) progress((told = got) / 1_000_000);
      yield chunk;
    }
  };
  // Everything is in one folder that is named after the commit.
  const inside = (name: string) => name.slice(name.indexOf('/') + 1);
  const wanted = (name: string) => FOLDERS.some((f) => inside(name).startsWith(`${f}/`));
  const plain = Readable.from(counted(response.body)).compose(createGunzip());
  const files = new Map<string, Uint8Array>();
  for await (const { name, data } of untar(plain as AsyncIterable<Uint8Array>, wanted)) {
    files.set(inside(name), data);
  }
  if (files.size === 0) throw new Error('The archive holds none of the game content.');
  return files;
}
