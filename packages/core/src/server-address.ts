import dns from 'node:dns/promises';
import net from 'node:net';

// PLAN.md, section 4.6. Never weaken or bypass this check, not even for testing.
// There is deliberately no setting, environment variable or flag that turns it off.

// Addresses that can only be the user's own machine, home network or VPN.
const allowed = new net.BlockList();
allowed.addSubnet('127.0.0.0', 8, 'ipv4'); // this machine
allowed.addSubnet('10.0.0.0', 8, 'ipv4'); // private networks
allowed.addSubnet('172.16.0.0', 12, 'ipv4');
allowed.addSubnet('192.168.0.0', 16, 'ipv4');
allowed.addSubnet('100.64.0.0', 10, 'ipv4'); // Tailscale and similar
allowed.addSubnet('169.254.0.0', 16, 'ipv4'); // link-local
allowed.addAddress('::1', 'ipv6');
allowed.addSubnet('fc00::', 7, 'ipv6'); // private IPv6
allowed.addSubnet('fe80::', 10, 'ipv6');

// Refused by name whatever they resolve to, subdomains included.
const blockedDomains = ['runescape.com', 'jagex.com', 'lostcity.rs', '2004scape.org'];

export type Target = { hostname: string; port: number; address: string; family: 4 | 6 };
export type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;

export class ServerNotAllowed extends Error {
  override name = 'ServerNotAllowed';
}

export async function resolveServer(
  input: string,
  lookup: Lookup = (h) => dns.lookup(h, { all: true }),
): Promise<Target> {
  let url: URL;
  try {
    url = new URL(input.includes('://') ? input : `http://${input}`);
  } catch {
    throw new ServerNotAllowed('That is not a valid server address.');
  }
  if (url.protocol !== 'http:') throw new ServerNotAllowed('Use an http:// address.');
  if (url.username || url.password) {
    throw new ServerNotAllowed('Remove the user name and password from the address.');
  }

  const hostname = url.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();
  if (blockedDomains.some((d) => hostname === d || hostname.endsWith(`.${d}`))) {
    throw new ServerNotAllowed('This app only plays on a server you host yourself.');
  }

  const found = net.isIP(hostname)
    ? [{ address: hostname, family: net.isIP(hostname) }]
    : await lookup(hostname);
  const own = found.find((a) => allowed.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'));
  if (!own) {
    throw new ServerNotAllowed(
      'This app only plays on a server on your own computer, home network or VPN.',
    );
  }
  // Connect to this address, not to the name, so a later DNS change has no effect.
  return {
    hostname,
    port: Number(url.port || 80),
    address: own.address,
    family: own.family as 4 | 6,
  };
}

/** The host and port of a pasted game link, such as http://myserver:8888/rs2.cgi?lowmem=1. */
export function serverOrigin(target: Target): string {
  const host = target.hostname.includes(':') ? `[${target.hostname}]` : target.hostname;
  return `http://${host}:${target.port}`;
}
