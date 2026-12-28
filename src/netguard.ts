// Address policy for the URL mode: only public unicast addresses are fetched. The check runs on the
// URL host, on every DNS answer and on every redirect target, and the checked address is the one the
// socket connects to (see fetch.ts). No Node.js import: the same policy is used by hosts that fetch
// with their own transport, such as a Cloudflare Worker (see core.ts).

export class BlockedAddressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedAddressError';
  }
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

const V4_BLOCKED: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

const V4_OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const V4_RE = new RegExp(`^(?:${V4_OCTET}\\.){3}${V4_OCTET}$`);

/**
 * IP version of a literal: 4, 6, or 0 when the string is neither. Dotted-quad IPv4 without leading
 * zeros, and IPv6 with at most one "::", hex groups of one to four digits, an optional dotted-quad
 * tail and an optional zone. test/core.test.ts compares the answers with node:net isIP.
 */
export function ipVersion(s: string): 0 | 4 | 6 {
  if (V4_RE.test(s)) return 4;
  if (!s.includes(':')) return 0;
  let addr = s;
  const zone = addr.indexOf('%');
  if (zone >= 0) {
    if (!/^[0-9a-zA-Z.:-]+$/.test(addr.slice(zone + 1))) return 0;
    addr = addr.slice(0, zone);
  }
  if (!/^[0-9a-fA-F:.]+$/.test(addr)) return 0;
  const lastColon = addr.lastIndexOf(':');
  const tail = addr.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (!V4_RE.test(tail)) return 0;
    addr = addr.slice(0, lastColon + 1) + '0:0';
  }
  if (addr.includes('.')) return 0;
  const halves = addr.split('::');
  if (halves.length > 2) return 0;
  const groups = (h: string) => (h === '' ? [] : h.split(':'));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  for (const g of [...head, ...rest]) if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return 0;
  const count = head.length + rest.length;
  if (halves.length === 1) return count === 8 ? 6 : 0;
  return count <= 7 ? 6 : 0;
}

export function isPublicIPv4(ip: string): boolean {
  // Only a literal as ipVersion reads it can be public: the arithmetic below would read 0177.0.0.1 as 177.0.0.1,
  // while other software reads it as 127.0.0.1.
  if (!V4_RE.test(ip)) return false;
  const n = ipv4ToInt(ip);
  for (const [base, bits] of V4_BLOCKED) {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    if (((n & mask) >>> 0) === ((ipv4ToInt(base) & mask) >>> 0)) return false;
  }
  return true;
}

/**
 * The dotted quad at the end of s, or null: what /(\d+\.\d+\.\d+\.\d+)$/ captured up to 0.2.1, found in one
 * pass. That expression took time quadratic in a run of digits (CodeQL js/polynomial-redos), and
 * isPublicIPv6 is exported, so a caller can hand it any string. Of the run of digits and dots at the end
 * of s, the match is the last four dot-separated parts, when there are at least four and none is empty.
 */
function trailingDottedQuad(s: string): string | null {
  let i = s.length;
  while (i > 0) {
    const c = s.charCodeAt(i - 1);
    if ((c >= 0x30 && c <= 0x39) || c === 0x2e) i--;
    else break;
  }
  const parts = s.slice(i).split('.');
  if (parts.length < 4) return null;
  const quad = parts.slice(-4);
  return quad.every((p) => p !== '') ? quad.join('.') : null;
}

/** Expands an IPv6 address into 8 16-bit groups. Returns null when it cannot be parsed. */
export function expandIPv6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  // The same literals as ipVersion, so a tail such as 012.0.0.1 is not read as a decimal quad. The zone is cut first.
  if (ipVersion(s) !== 6) return null;
  // Embedded IPv4 tail, for example ::ffff:127.0.0.1.
  const v4 = trailingDottedQuad(s);
  if (v4) {
    const n = ipv4ToInt(v4);
    s = s.slice(0, -v4.length) + ((n >>> 16) & 0xffff).toString(16) + ':' + (n & 0xffff).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  // "::" stands for at least one group of zeros, so a full eight groups next to "::" is not an address.
  if (fill < 0 || (halves.length === 1 && fill !== 0) || (halves.length === 2 && fill < 1)) return null;
  const parts = [...head, ...Array(fill).fill('0'), ...tail];
  // Every group is one to four hexadecimal digits, matched in full; parseInt alone would take a valid prefix.
  if (parts.length !== 8 || parts.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return parts.map((g) => parseInt(g, 16));
}

export function isPublicIPv6(ip: string): boolean {
  const g = expandIPv6(ip);
  if (!g) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const allZeroTo = (k: number) => g.slice(0, k).every((x) => x === 0);
  if (allZeroTo(8)) return false; // ::
  if (allZeroTo(7) && g7 === 1) return false; // ::1
  if (allZeroTo(5) && g5 === 0xffff) return isPublicIPv4(v4FromGroups(g6, g7)); // ::ffff:a.b.c.d
  // ::ffff:0:a.b.c.d is the IPv4-translated range (RFC 2765 SIIT, ::ffff:0:0:0/96); like the mapped form it carries an IPv4
  // address in the last 32 bits, so that address decides.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return isPublicIPv4(v4FromGroups(g6, g7));
  if (allZeroTo(6)) return isPublicIPv4(v4FromGroups(g6, g7)); // ::a.b.c.d (deprecated compatible)
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPublicIPv4(v4FromGroups(g6, g7)); // 64:ff9b::/96 NAT64
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return false; // 64:ff9b:1::/48 local NAT64
  if ((g0 & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return false; // fe80::/10 link local
  if ((g0 & 0xffc0) === 0xfec0) return false; // fec0::/10 site local (deprecated)
  if ((g0 & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return false; // documentation
  // Teredo, 2001::/32, carries a server address and a client address and is a tunnel, not a place for a web server.
  // The registry gives its global reachability as N/A, so the whole block is refused.
  if (g0 === 0x2001 && g1 === 0) return false;
  if (g0 === 0x2001 && g1 < 0x0200) return ietfProtocolAssignmentIsPublic(g); // 2001::/23 IETF protocol assignments
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return false; // 3fff::/20 documentation
  if (g0 === 0x5f00) return false; // 5f00::/16 SRv6 SIDs
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 1) return false; // 100:0:0:1::/64 dummy prefix
  if (g0 === 0x2002) return isPublicIPv4(v4FromGroups(g1, g2)); // 6to4
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return false; // 100::/64 discard
  // Only 2000::/3 is global unicast space that the IANA has allocated, so it is the one block that is public unless a
  // check above refused it. Every other block is reserved or special, and a form such as 0:1::1 or 8000::1, which the
  // deny list of up to 0.2.38 let through, has no route on the internet.
  return (g0 & 0xe000) === 0x2000;
}

/**
 * 2001::/23 is not globally reachable except for the blocks the IANA IPv6 Special-Purpose Address Registry marks
 * Globally Reachable True (read 2026-09-27, registry updated 2025-10-09): 2001:1::1, 2001:1::2 and 2001:1::3,
 * 2001:3::/32, 2001:4:112::/48, 2001:20::/28 and 2001:30::/28. Teredo, 2001::/32, is refused before this. Up to
 * 0.2.11 the whole block passed, benchmarking 2001:2::/48 among it, and so did 3fff::/20, 5f00::/16 and
 * 100:0:0:1::/64 (found by an outside review 2026-09-26).
 */
function ietfProtocolAssignmentIsPublic(g: number[]): boolean {
  const [, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  if (g1 === 1 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 >= 1 && g7 <= 3) return true;
  if (g1 === 3) return true;
  if (g1 === 4 && g2 === 0x0112) return true;
  if ((g1 & 0xfff0) === 0x0020 || (g1 & 0xfff0) === 0x0030) return true;
  return false;
}

function v4FromGroups(hi: number, lo: number): string {
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

export function isPublicAddress(ip: string): boolean {
  const v = ipVersion(ip);
  if (v === 4) return isPublicIPv4(ip);
  if (v === 6) return isPublicIPv6(ip);
  return false;
}

/**
 * Throws when the host name itself is a non-public literal or a local name. The argument is the host name as the URL
 * parser writes it, `url.hostname` of a parsed `URL`: the parser has already turned a literal in another notation, such
 * as 2130706433, 0x7f.0.0.1 or 127.1, into dotted decimal. A string that did not go through the parser is not read
 * that way here. The package's own fetch passes `url.hostname` and then checks every resolved address with
 * assertPublicResolved, and a caller that fetches on its own does the same.
 */
// The last label of a name that is never fetched: the loopback and local-network names, the reserved and special-use
// names and the onion names. It is the list of the hosted validator and of the validator package (isValidPublicHost),
// 0.2.45: up to 0.2.44 this package blocked localhost, .local, .internal and .home.arpa only. A bare label counts too,
// and so does home.arpa through arpa.
const LOCAL_NAME_LABELS: ReadonlySet<string> = new Set(['localhost', 'localdomain', 'local', 'internal', 'home', 'lan', 'corp', 'test', 'invalid', 'arpa', 'onion']);

export function assertPublicHost(hostname: string): void {
  // Every trailing dot goes, so localhost.. and foo.localhost.. are read as localhost and foo.localhost (0.2.45, R5.3).
  // An index scan and not /\.+$/: that pattern rescans a run of dots from every dot in it and is quadratic when the
  // run is followed by another character (CodeQL js/polynomial-redos, code scanning alert 8, 0.2.46).
  let h = hostname.toLowerCase();
  let end = h.length;
  while (end > 0 && h.charCodeAt(end - 1) === 0x2e) end -= 1;
  h = h.slice(0, end);
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h === '' || LOCAL_NAME_LABELS.has(h.slice(h.lastIndexOf('.') + 1))) {
    throw new BlockedAddressError(`Host "${hostname}" is a local name and is not fetched.`);
  }
  if (ipVersion(h) !== 0 && !isPublicAddress(h)) {
    throw new BlockedAddressError(`Address ${h} is not a public address and is not fetched.`);
  }
}

export function assertPublicResolved(hostname: string, address: string): void {
  if (!isPublicAddress(address)) {
    throw new BlockedAddressError(`Host "${hostname}" resolves to ${address}, which is not a public address and is not fetched.`);
  }
}
