import { mkdtemp, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GameServer,
  readServerInfo,
  startProxy,
  type Proxy,
  type ProxyOptions,
} from '../src/index.ts';

const seen: http.IncomingMessage[] = [];
let upstream: http.Server;
let proxy: Proxy;
let address = '127.0.0.1';
let clientDir: string;

let options: ProxyOptions;

beforeAll(async () => {
  upstream = http.createServer((request, response) => {
    seen.push(request);
    if (request.url?.startsWith('/rs2.cgi')) {
      response.end('<script>new Client(10, 1, true);</script>');
    } else if (request.url === '/crc1') response.end(Buffer.from('0000000affffffff', 'hex'));
    else if (request.url === '/away') {
      response.writeHead(302, { location: 'http://example.com/' }).end();
    } else response.writeHead(200, { 'set-cookie': 'a=b' }).end(`file ${request.url}`);
  });
  upstream.on('upgrade', (request, socket) => {
    seen.push(request);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\n\r\n');
    socket.on('error', () => {});
    socket.on('data', (d) => socket.write(`echo ${d}`));
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  clientDir = await mkdtemp(path.join(os.tmpdir(), 'harness-proxy-'));
  await writeFile(path.join(clientDir, 'harness.js'), '// client');

  const { port } = upstream.address() as AddressInfo;
  const server = new GameServer(`game.test:${port}`, async () => [{ address, family: 4 }]);
  const info = await readServerInfo(server);
  expect(info).toEqual({ nodeId: 10, members: true, checksums: [10, -1] });
  options = { port: 0, server, info, clientDir };
  proxy = await startProxy(options);
});

afterAll(async () => {
  await proxy.close();
  upstream.closeAllConnections();
  upstream.close();
});

/** Send a raw request and collect the answer until `until` appears or the socket closes. */
function raw(lines: string[], until?: string, then?: string): Promise<string> {
  const { port } = new URL(proxy.origin);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), '127.0.0.1', () =>
      socket.write(`${lines.join('\r\n')}\r\n\r\n`),
    );
    let text = '';
    let sent = false;
    socket.on('data', (d) => {
      text += d;
      if (then && !sent && text.includes('\r\n\r\n')) {
        sent = true;
        socket.write(then);
      }
      if (until && text.includes(until)) socket.destroy();
    });
    socket.on('close', () => resolve(text));
    socket.on('error', reject);
  });
}

const upgrade = (origin: string) => [
  'GET / HTTP/1.1',
  `Host: ${new URL(proxy.origin).host}`,
  `Origin: ${origin}`,
  'Connection: Upgrade',
  'Upgrade: websocket',
  'Sec-WebSocket-Protocol: binary',
];

describe('proxy', () => {
  it('serves its own page and client, with a strict policy', async () => {
    const page = await fetch(proxy.origin);
    expect(await page.text()).toContain('data-node-id="10" data-members="true"');
    const policy = page.headers.get('content-security-policy')!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain(`connect-src 'self' ws://${new URL(proxy.origin).host};`);
    expect(await (await fetch(`${proxy.origin}/client/harness.js`)).text()).toBe('// client');
  });

  it('tells the client the login key of a server that has its own', async () => {
    const loginKey = { modulus: '7'.repeat(154), exponent: '65537' };
    const own = await startProxy({ ...options, loginKey });
    const text = await (await fetch(own.origin)).text();
    await own.close();
    expect(text).toContain(`data-login-modulus="${loginKey.modulus}" data-login-exponent="65537"`);
    expect(await (await fetch(proxy.origin)).text()).not.toContain('data-login');
  });

  it.each(['/client/client.js', '/client/..%2fsecret', '/client/'])(
    'does not serve %s',
    async (p) => {
      expect((await fetch(proxy.origin + p)).status).toBe(404);
    },
  );

  it('passes other files on, without cookies', async () => {
    const answer = await fetch(`${proxy.origin}/title123?x=1`);
    expect(await answer.text()).toBe('file /title123?x=1');
    expect(answer.headers.get('set-cookie')).toBeNull();
    expect(seen.at(-1)!.headers.host).toMatch(/^game\.test:\d+$/);
  });

  it('refuses redirects', async () => {
    const answer = await fetch(`${proxy.origin}/away`, { redirect: 'manual' });
    expect(answer.status).toBe(502);
    expect(answer.headers.get('location')).toBeNull();
  });

  it('tunnels the game socket under the name of the real server', async () => {
    const text = await raw(upgrade(proxy.origin), 'echo hi', 'hi');
    expect(text).toContain('101 Switching Protocols');
    expect(seen.at(-1)!.headers).toMatchObject({
      'sec-websocket-protocol': 'binary',
      origin: expect.stringMatching(/^http:\/\/game\.test:\d+$/),
    });
  });

  it('refuses other websites and other host names', async () => {
    expect(await raw(upgrade('http://evil.example'))).toContain('403');
    const other = await raw(['GET / HTTP/1.1', 'Host: evil.example', 'Connection: close']);
    expect(other).toContain('403');
    const post = await fetch(proxy.origin, { method: 'POST', body: 'x' });
    expect(post.status).toBe(405);
  });

  it('checks the address again for every connection', async () => {
    const before = seen.length;
    address = '8.8.8.8';
    try {
      expect((await fetch(`${proxy.origin}/crc1`)).status).toBe(502);
      expect(await raw(upgrade(proxy.origin))).toContain('502');
      expect(seen.length).toBe(before);
    } finally {
      address = '127.0.0.1';
    }
  });
});
