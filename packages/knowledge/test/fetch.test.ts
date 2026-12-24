import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchContent, untar } from '../src/index.ts';

function entry(name: string, data: string, type = '0'): Buffer {
  const head = Buffer.alloc(512);
  head.write(name, 0);
  head.write(Buffer.byteLength(data).toString(8).padStart(11, '0'), 124);
  head.write(type, 156);
  const body = Buffer.alloc(Math.ceil(Buffer.byteLength(data) / 512) * 512);
  body.write(data);
  return Buffer.concat([head, body]);
}
const long = `Content-abc/scripts/${'deep/'.repeat(30)}a.rs2`;
const path = `path=${long}\n`;
const archive = Buffer.concat([
  entry('Content-abc/', '', '5'),
  entry('Content-abc/maps/m1_1.jm2', 'a map'),
  entry('Content-abc/models/big.ob2', 'x'.repeat(2000)),
  entry('pax', `${path.length + 4} ${path}`, 'x'),
  entry('Content-abc/scripts/cut-off', 'long name'),
  entry('Content-abc/pack/loc.pack', '1=door'),
  Buffer.alloc(1024),
]);

let server: Server | null = null;
afterEach(() => server?.close());
async function serve(status: number, body: Buffer): Promise<string> {
  server = createServer((_, response) => response.writeHead(status).end(body));
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

describe('getting the content', () => {
  it('reads an archive in pieces of any size', async () => {
    for (const size of [7, 512, 5000]) {
      const pieces = async function* () {
        for (let i = 0; i < archive.length; i += size) yield archive.subarray(i, i + size);
      };
      const names: string[] = [];
      for await (const { name } of untar(pieces(), (n) => !n.includes('models'))) names.push(name);
      expect(names).toEqual(['Content-abc/maps/m1_1.jm2', long, 'Content-abc/pack/loc.pack']);
    }
  });

  it('keeps only the folders that are used', async () => {
    const files = await fetchContent(await serve(200, gzipSync(archive)));
    expect([...files.keys()].map((n) => n.split('/')[0])).toEqual(['maps', 'scripts', 'pack']);
    expect(Buffer.from(files.get('pack/loc.pack')!).toString()).toBe('1=door');
  });

  it('fails on refusals and on archives that end early', async () => {
    await expect(fetchContent(await serve(404, Buffer.from('no')))).rejects.toThrow('404');
    server!.close();
    const cut = gzipSync(archive.subarray(0, 1200));
    await expect(fetchContent(await serve(200, cut))).rejects.toThrow('ends too early');
  });
});
