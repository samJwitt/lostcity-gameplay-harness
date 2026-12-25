import http from 'node:http';
import net from 'node:net';
import { resolveServer, serverOrigin, type Lookup, type Target } from './server-address.ts';

const CONNECT_TIMEOUT_MS = 15_000;

/**
 * The only code that connects to a game server. The address is checked again for every
 * connection, and the connection goes to the checked address, never to the name.
 */
export class GameServer {
  readonly input: string;
  readonly #lookup: Lookup | undefined;

  constructor(input: string, lookup?: Lookup) {
    this.input = input;
    this.#lookup = lookup;
  }

  resolve(): Promise<Target> {
    return resolveServer(this.input, this.#lookup);
  }

  /** Request a file. Redirects are returned as they are, never followed. */
  async request(path: string, method = 'GET'): Promise<http.IncomingMessage> {
    const target = await this.resolve();
    const origin = serverOrigin(target);
    return new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: target.address,
          family: target.family,
          port: target.port,
          method,
          path,
          agent: false,
          headers: { host: origin.slice('http://'.length), 'accept-encoding': 'identity' },
        },
        resolve,
      );
      request.setTimeout(CONNECT_TIMEOUT_MS, () => request.destroy(new Error('timed out')));
      request.on('error', reject);
      request.end();
    });
  }

  /** Request a small file and read it whole. */
  async read(path: string, limit = 1_000_000): Promise<Buffer> {
    const response = await this.request(path);
    if (response.statusCode !== 200) {
      response.destroy();
      throw new Error(`the server answered ${response.statusCode} for ${path}`);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > limit) throw new Error(`${path} is larger than expected`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  /** Open a raw connection, for the game socket. */
  async connect(): Promise<{ socket: net.Socket; origin: string }> {
    const target = await this.resolve();
    return new Promise((resolve, reject) => {
      const socket = net.connect({
        host: target.address,
        family: target.family,
        port: target.port,
        noDelay: true,
        keepAlive: true,
      });
      socket.setTimeout(CONNECT_TIMEOUT_MS, () => socket.destroy(new Error('timed out')));
      socket.once('error', reject);
      socket.once('connect', () => {
        socket.setTimeout(0);
        socket.off('error', reject);
        resolve({ socket, origin: serverOrigin(target) });
      });
    });
  }
}

export interface ServerInfo {
  nodeId: number;
  members: boolean;
  /** Checksums of the server's data files, to compare with the knowledge pack. */
  checksums: number[];
}

/** The data files in the order of their checksums. The first number stands for nothing. */
const ARCHIVES = [
  ...['', 'title', 'config', 'interface', 'media'],
  ...['versionlist', 'textures', 'wordenc', 'sounds'],
];

/** The data files that are not as they should be, by name. Only those that are expected count. */
export function changedFiles(checksums: number[], expected: Record<string, number>): string[] {
  return Object.keys(expected).filter(
    (name) => checksums[ARCHIVES.indexOf(name)] !== expected[name],
  );
}

/** Read what the client needs to know from the server's own game page. */
export async function readServerInfo(server: GameServer): Promise<ServerInfo> {
  const page = (await server.read('/rs2.cgi')).toString('utf8');
  const args = /new Client\(\s*(\d+)\s*,\s*\w+\s*,\s*(true|false|0|1)\s*\)/.exec(page);
  if (!args) throw new Error('no Lost City game was found at this address');
  const crc = await server.read('/crc1');
  const checksums: number[] = [];
  for (let i = 0; i + 4 <= crc.length; i += 4) checksums.push(crc.readInt32BE(i));
  return { nodeId: Number(args[1]), members: args[2] === 'true' || args[2] === '1', checksums };
}
