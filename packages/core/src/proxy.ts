import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { LoginKey } from './config.ts';
import type { GameServer, ServerInfo } from './game-server.ts';

const types: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
};

/** Files of the harness's own client build. Nothing else is read from disk. */
const clientFiles = ['harness.js', 'ondemandworker.js', 'page.css', 'tinymidipcm.wasm'];

/** The music samples are not in the client's repository, so they come from the game server. */
const serverClientFiles = ['/client/SCC1_Florestan.sf2'];

export interface ProxyOptions {
  /** Keep this fixed: the client's cache is stored per address and port. 0 = any, for tests. */
  port: number;
  server: GameServer;
  info: ServerInfo;
  clientDir: string;
  /** Leave out to use the client's own. */
  loginKey?: LoginKey | null;
}

export interface Proxy {
  origin: string;
  close(): Promise<void>;
}

const keyData = (key: LoginKey) =>
  ` data-login-modulus="${key.modulus}" data-login-exponent="${key.exponent}"`;

const page = (info: ServerInfo, key: LoginKey | null) => `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Game</title>
<link rel="stylesheet" href="/client/page.css">
</head>
<body data-node-id="${info.nodeId}" data-members="${info.members}"${key ? keyData(key) : ''}>
<canvas id="canvas" width="765" height="503"></canvas>
<canvas id="overlay" width="765" height="503"></canvas>
<div id="shield"></div>
<script type="module" src="/client/harness.js"></script>
</body>
</html>
`;

/** Serve the harness's client on this computer, and pass everything else to the game server. */
export async function startProxy(options: ProxyOptions): Promise<Proxy> {
  const { server: game, info, clientDir, loginKey = null } = options;
  const tunnels = new Set<Duplex>();
  let host = '';

  const policy = () =>
    [
      "default-src 'none'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "worker-src 'self'",
      "style-src 'self'",
      "img-src 'self' data: blob:",
      `connect-src 'self' ws://${host}`,
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; ');

  // Another website in a browser on this computer must not be able to use the proxy.
  const isOurs = (request: http.IncomingMessage) =>
    request.headers.host === host &&
    (!request.headers.origin || request.headers.origin === `http://${host}`);

  function send(
    response: http.ServerResponse,
    status: number,
    type: string,
    body: string | Buffer,
  ) {
    response.writeHead(status, {
      'content-type': type,
      'content-security-policy': policy(),
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    });
    response.end(body);
  }

  async function handle(request: http.IncomingMessage, response: http.ServerResponse) {
    if (!isOurs(request)) return send(response, 403, 'text/plain', 'Refused');
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return send(response, 405, 'text/plain', 'Refused');
    }
    const url = request.url ?? '/';
    const { pathname } = new URL(url, `http://${host}`);
    if (pathname === '/') {
      return send(response, 200, 'text/html; charset=utf-8', page(info, loginKey));
    }
    if (pathname.startsWith('/client/') && !serverClientFiles.includes(pathname)) {
      const name = pathname.slice('/client/'.length);
      if (!clientFiles.includes(name)) return send(response, 404, 'text/plain', 'Not found');
      const body = await readFile(path.join(clientDir, name));
      return send(response, 200, types[path.extname(name)]!, body);
    }

    const answer = await game.request(url, request.method);
    const status = answer.statusCode ?? 502;
    if (status >= 300 && status < 400) {
      answer.destroy();
      return send(response, 502, 'text/plain', 'The game server sent a redirect, which is refused');
    }
    response.writeHead(status, {
      'content-type': answer.headers['content-type'] ?? 'application/octet-stream',
      ...(answer.headers['content-length'] && {
        'content-length': answer.headers['content-length'],
      }),
      'content-security-policy': policy(),
      'x-content-type-options': 'nosniff',
    });
    answer.on('error', () => response.destroy());
    response.on('close', () => answer.destroy());
    answer.pipe(response);
  }

  const local = http.createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (response.headersSent) response.destroy();
      else send(response, 502, 'text/plain', `No answer from the game server: ${message(error)}`);
    });
  });

  local.on('upgrade', (request, client, head) => {
    client.on('error', () => client.destroy());
    if (!isOurs(request) || !request.headers.origin) {
      client.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n');
      return;
    }
    game.connect().then(
      ({ socket, origin }) => {
        if (client.destroyed) return void socket.destroy();
        // Send the server the names it would see from its own page.
        const lines = [`GET ${request.url} HTTP/1.1`, `Host: ${origin.slice('http://'.length)}`];
        for (let i = 0; i < request.rawHeaders.length; i += 2) {
          const name = request.rawHeaders[i]!;
          if (/^(host|cookie)$/i.test(name)) continue;
          lines.push(`${name}: ${/^origin$/i.test(name) ? origin : request.rawHeaders[i + 1]}`);
        }
        socket.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (head.length > 0) socket.write(head);
        for (const [from, to] of [
          [socket, client],
          [client, socket],
        ] as const) {
          tunnels.add(from);
          from.on('error', () => to.destroy());
          from.on('close', () => {
            tunnels.delete(from);
            to.destroy();
          });
          from.pipe(to);
        }
      },
      () => client.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n'),
    );
  });

  await new Promise<void>((resolve, reject) => {
    local.once('error', reject);
    local.listen(options.port, '127.0.0.1', resolve);
  });
  const address = local.address();
  host = `127.0.0.1:${typeof address === 'object' && address ? address.port : options.port}`;

  return {
    origin: `http://${host}`,
    close: () =>
      new Promise((resolve) => {
        for (const tunnel of tunnels) tunnel.destroy();
        local.close(() => resolve());
        local.closeAllConnections();
      }),
  };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
