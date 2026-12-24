import { describe, expect, it } from 'vitest';
import { resolveServer, ServerNotAllowed, serverOrigin, type Lookup } from '../src/index.ts';

const noLookup: Lookup = async (host) => {
  throw new Error(`looked up ${host}`);
};
const answers =
  (...addresses: string[]): Lookup =>
  async () =>
    addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

describe('addresses', () => {
  it.each([
    // each allowed range, first and last address
    ...['127.0.0.0', '127.0.0.1', '127.255.255.255'],
    ...['10.0.0.0', '10.255.255.255'],
    ...['172.16.0.0', '172.31.255.255'],
    ...['192.168.0.0', '192.168.255.255'],
    ...['100.64.0.0', '100.127.255.255'],
    ...['169.254.0.0', '169.254.255.255'],
    ...['[::1]', '[fc00::]', '[fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]'],
    ...['[fe80::]', '[febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff]'],
    // the same addresses in disguise
    ...['2130706433', '0x7f.1', '0300.0250.1.1', '[::ffff:192.168.1.5]'],
  ])('allows %s', async (host) => {
    await expect(resolveServer(`${host}:8888`, noLookup)).resolves.toMatchObject({ port: 8888 });
  });

  it.each([
    // one step outside each range
    ...['126.255.255.255', '128.0.0.0', '9.255.255.255', '11.0.0.0'],
    ...['172.15.255.255', '172.32.0.0', '192.167.255.255', '192.169.0.0'],
    ...['100.63.255.255', '100.128.0.0', '169.253.255.255', '169.255.0.0'],
    ...['[::]', '[::2]', '[fbff:ffff::]', '[fe00::]', '[fe7f:ffff::]', '[fec0::]'],
    // public addresses, plain and in disguise
    ...['8.8.8.8', '0.0.0.0', '255.255.255.255', '134744072', '0x08080808', '010.8.8.8'],
    ...['[2606:4700:4700::1111]', '[::ffff:8.8.8.8]', '[::ffff:808:808]', '[64:ff9b::7f00:1]'],
  ])('refuses %s', async (host) => {
    await expect(resolveServer(host, noLookup)).rejects.toThrow(ServerNotAllowed);
  });
});

describe('names', () => {
  it.each([
    ...['runescape.com', 'www.runescape.com', 'RuneScape.COM', 'oldschool.runescape.com.'],
    ...['runescape.com..', 'jagex.com', 'play.jagex.com', 'lostcity.rs', 'w1.LostCity.rs'],
    ...['2004scape.org', 'world1.2004scape.org:8888', 'http://2004scape.org/rs2.cgi'],
    'http://ｒunescape.com', // full-width r, which the URL parser turns into a plain one
  ])('refuses %s even when it points to this computer', async (host) => {
    await expect(resolveServer(host, answers('127.0.0.1'))).rejects.toThrow(ServerNotAllowed);
  });

  it('allows a name that only looks similar, if it is private', async () => {
    const target = await resolveServer('myrunescape.com.lan', answers('192.168.1.5'));
    expect(target.address).toBe('192.168.1.5');
  });

  it('refuses names with only public addresses', async () => {
    const lookup = answers('8.8.8.8', '2606:4700:4700::1111');
    await expect(resolveServer('game.example', lookup)).rejects.toThrow(ServerNotAllowed);
  });

  it('connects to the private address when a name has both kinds', async () => {
    const target = await resolveServer('game.example', answers('8.8.8.8', '10.0.0.7'));
    expect(target).toMatchObject({ address: '10.0.0.7', family: 4 });
  });

  it('checks again each time, so a name that moves to a public address is refused', async () => {
    let address = '10.0.0.7';
    const lookup: Lookup = async () => [{ address, family: 4 }];
    await expect(resolveServer('game.example', lookup)).resolves.toMatchObject({ address });
    address = '8.8.8.8';
    await expect(resolveServer('game.example', lookup)).rejects.toThrow(ServerNotAllowed);
  });
});

describe('links', () => {
  it('uses only the host and port of a pasted game link', async () => {
    const target = await resolveServer(
      'http://MyServer:8888/rs2.cgi?lowmem=1',
      answers('100.100.1.2'),
    );
    expect(target).toEqual({ hostname: 'myserver', port: 8888, address: '100.100.1.2', family: 4 });
    expect(serverOrigin(target)).toBe('http://myserver:8888');
    expect(serverOrigin(await resolveServer('[::1]'))).toBe('http://[::1]:80');
  });

  it.each(['', 'https://10.0.0.1', 'file:///etc/passwd', 'http://me:pw@10.0.0.1', 'http://'])(
    'refuses "%s"',
    async (input) => {
      await expect(resolveServer(input, noLookup)).rejects.toThrow(ServerNotAllowed);
    },
  );
});
