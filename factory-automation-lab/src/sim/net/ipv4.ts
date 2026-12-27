/**
 * IPv4 addressing helpers: dotted quads, subnet masks, CIDR blocks, host-configuration checks and
 * deterministic example MAC addresses.
 *
 * Addresses travel through the public API as dotted-quad strings (that is what a learner types
 * into a device). Helpers that take such strings never throw on malformed input: they return
 * `null` (or `false` for predicates) so that a lesson can feed them straight from a text field.
 */

/** Media access control address in the canonical form `02:00:00:00:00:0A` (upper-case hex, colons). */
export type Mac = string;

// ------------------------------------------------------------------------------------------
// Dotted quads
// ------------------------------------------------------------------------------------------

/**
 * Parse `a.b.c.d` into an unsigned 32-bit number, or `null` when the text is not a valid dotted
 * quad. Leading zeros (`192.168.01.1`) are rejected because tools disagree on whether they mean
 * octal.
 */
export function parseIp(text: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(text).trim());
  if (!m) return null;
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    const part = m[i];
    if (part.length > 1 && part.startsWith('0')) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

/** Format an unsigned 32-bit number as `a.b.c.d`. */
export function formatIp(n: number): string {
  const u = n >>> 0;
  return `${u >>> 24}.${(u >>> 16) & 255}.${(u >>> 8) & 255}.${u & 255}`;
}

/** True when the text is a valid dotted quad. */
export function isValidIp(text: string): boolean {
  return parseIp(text) !== null;
}

// ------------------------------------------------------------------------------------------
// Masks and prefixes
// ------------------------------------------------------------------------------------------

/** A subnet mask given either as a dotted quad (`255.255.255.0`) or as a prefix length (`24`). */
export type MaskLike = string | number;

/**
 * Prefix length of a subnet mask (`255.255.255.0` → 24), or `null` when the mask is not a run of
 * ones followed by a run of zeros (`255.0.255.0`) or not a dotted quad at all.
 */
export function maskToPrefix(mask: string): number | null {
  const n = parseIp(mask);
  if (n === null) return null;
  const inv = ~n >>> 0;
  // A valid mask inverted is 2^k - 1, so adding one leaves a single bit (or zero for /0).
  if ((inv & (inv + 1)) !== 0) return null;
  let host = 0;
  for (let v = inv; v > 0; v = Math.floor(v / 2)) host++;
  return 32 - host;
}

/** Dotted-quad mask of a prefix length (24 → `255.255.255.0`); `null` outside 0…32. */
export function prefixToMask(prefix: number): string | null {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  return formatIp(prefixBits(prefix));
}

/** True for a contiguous dotted-quad mask. */
export function isValidMask(mask: string): boolean {
  return maskToPrefix(mask) !== null;
}

function prefixBits(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

/** Resolve a mask-or-prefix argument to a prefix length, or `null` when it is invalid. */
export function toPrefix(mask: MaskLike): number | null {
  if (typeof mask === 'number') return Number.isInteger(mask) && mask >= 0 && mask <= 32 ? mask : null;
  return maskToPrefix(mask);
}

// ------------------------------------------------------------------------------------------
// Subnets
// ------------------------------------------------------------------------------------------

/** Network address of the subnet that `ip` is in (`192.168.10.37`, `255.255.255.0` → `192.168.10.0`). */
export function networkOf(ip: string, mask: MaskLike): string | null {
  const n = parseIp(ip);
  const p = toPrefix(mask);
  if (n === null || p === null) return null;
  return formatIp((n & prefixBits(p)) >>> 0);
}

/** Directed broadcast address of the subnet that `ip` is in (`…10.37/24` → `192.168.10.255`). */
export function broadcastOf(ip: string, mask: MaskLike): string | null {
  const n = parseIp(ip);
  const p = toPrefix(mask);
  if (n === null || p === null) return null;
  return formatIp(((n & prefixBits(p)) | ~prefixBits(p)) >>> 0);
}

/**
 * True when both addresses are in the same subnet *as seen with this mask*. Two devices with
 * different masks can disagree about this, which is exactly the "wrong mask on one side" fault.
 */
export function sameSubnet(a: string, b: string, mask: MaskLike): boolean {
  const na = networkOf(a, mask);
  return na !== null && na === networkOf(b, mask);
}

export interface HostRange {
  /** Network address (`192.168.10.0`). */
  network: string;
  /** Broadcast address (`192.168.10.255`). */
  broadcast: string;
  /** First address a host may use. */
  first: string;
  /** Last address a host may use. */
  last: string;
  /** Number of usable host addresses (254 for a /24). */
  count: number;
  prefix: number;
}

/**
 * Usable host addresses of the subnet that `ip` is in. The network and broadcast addresses are
 * excluded, except for /31 (RFC 3021 point-to-point links: both addresses are usable) and /32
 * (a single host).
 */
export function hostRange(ip: string, mask: MaskLike): HostRange | null {
  const n = parseIp(ip);
  const p = toPrefix(mask);
  if (n === null || p === null) return null;
  const net = (n & prefixBits(p)) >>> 0;
  const bc = (net | ~prefixBits(p)) >>> 0;
  if (p >= 31) {
    return { network: formatIp(net), broadcast: formatIp(bc), first: formatIp(net), last: formatIp(bc), count: p === 32 ? 1 : 2, prefix: p };
  }
  return { network: formatIp(net), broadcast: formatIp(bc), first: formatIp(net + 1), last: formatIp(bc - 1), count: bc - net - 1, prefix: p };
}

/** RFC 1918 private address: 10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16. */
export function isPrivate(ip: string): boolean {
  const n = parseIp(ip);
  if (n === null) return false;
  return (n >>> 24) === 10 || (n >>> 20) === 0xac1 || (n >>> 16) === 0xc0a8;
}

/**
 * Link-local address 169.254.0.0/16 (RFC 3927). A PC that shows such an address was set to DHCP
 * and found no server, a frequent surprise when a laptop is plugged into a machine network.
 */
export function isLinkLocal(ip: string): boolean {
  const n = parseIp(ip);
  return n !== null && (n >>> 16) === 0xa9fe;
}

// ------------------------------------------------------------------------------------------
// CIDR blocks
// ------------------------------------------------------------------------------------------

export interface Cidr {
  /** The address as written (`192.168.10.37`). */
  ip: string;
  /** Network address of the block (`192.168.10.0`). */
  network: string;
  prefix: number;
  mask: string;
}

/**
 * Parse `192.168.10.0/24`. Host bits may be set (`192.168.10.37/24` is the same block). A bare
 * address without a slash is the single-host block `/32`. Returns `null` for anything else.
 */
export function parseCidr(text: string): Cidr | null {
  const m = /^([^/]+)(?:\/(\d{1,2}))?$/.exec(String(text).trim());
  if (!m) return null;
  const n = parseIp(m[1]);
  const prefix = m[2] === undefined ? 32 : Number(m[2]);
  if (n === null || prefix > 32) return null;
  return { ip: formatIp(n), network: formatIp((n & prefixBits(prefix)) >>> 0), prefix, mask: formatIp(prefixBits(prefix)) };
}

/** True when `ip` lies inside the block (`cidrContains('192.168.10.0/24', '192.168.10.37')`). */
export function cidrContains(cidr: string, ip: string): boolean {
  const c = parseCidr(cidr);
  const n = parseIp(ip);
  if (!c || n === null) return false;
  return ((n & prefixBits(c.prefix)) >>> 0) === parseIp(c.network);
}

// ------------------------------------------------------------------------------------------
// Host configuration check
// ------------------------------------------------------------------------------------------

export type HostConfigIssueCode =
  | 'invalid-ip'
  | 'invalid-mask'
  | 'invalid-gateway'
  | 'ip-reserved'
  | 'ip-is-network-address'
  | 'ip-is-broadcast-address'
  | 'gateway-outside-subnet'
  | 'gateway-equals-ip';

export interface HostConfigIssue {
  code: HostConfigIssueCode;
  /** The setting that has to change. */
  field: 'ip' | 'mask' | 'gateway';
  /** Short English explanation with the offending values. */
  detail: string;
}

/**
 * Check an IP / mask / default-gateway triple the way a careful commissioning engineer would.
 * An empty or omitted gateway means "none" (fine for a device that never leaves its subnet).
 * Returns an empty array when the configuration is sound.
 *
 * ```ts
 * validateHostConfig('192.168.10.255', '255.255.255.0')            // [{ code: 'ip-is-broadcast-address', … }]
 * validateHostConfig('192.168.10.10', '255.255.255.0', '10.20.0.1') // [{ code: 'gateway-outside-subnet', … }]
 * ```
 */
export function validateHostConfig(ip: string, mask: string, gateway?: string | null): HostConfigIssue[] {
  const issues: HostConfigIssue[] = [];
  const n = parseIp(ip);
  const prefix = maskToPrefix(mask);
  const gwText = (gateway ?? '').trim();
  const gw = gwText === '' ? null : parseIp(gwText);
  if (n === null) issues.push({ code: 'invalid-ip', field: 'ip', detail: `"${ip}" is not a dotted-quad IPv4 address` });
  // A host mask of 0.0.0.0 would put the whole Internet on the local wire.
  if (prefix === null || prefix === 0) issues.push({ code: 'invalid-mask', field: 'mask', detail: `"${mask}" is not a contiguous subnet mask` });
  if (gwText !== '' && gw === null) issues.push({ code: 'invalid-gateway', field: 'gateway', detail: `"${gwText}" is not a dotted-quad IPv4 address` });
  if (n === null || prefix === null || prefix === 0) return issues;

  const first = n >>> 24;
  if (first === 0 || first === 127 || first >= 224) {
    const why = first === 0 ? '0.0.0.0/8 means "this network"' : first === 127 ? '127.0.0.0/8 is the loopback range' : '224.0.0.0 and above are multicast or reserved';
    issues.push({ code: 'ip-reserved', field: 'ip', detail: `${formatIp(n)} cannot be assigned to a host: ${why}` });
    return issues;
  }
  const net = (n & prefixBits(prefix)) >>> 0;
  const bc = (net | ~prefixBits(prefix)) >>> 0;
  if (prefix <= 30) {
    if (n === net) issues.push({ code: 'ip-is-network-address', field: 'ip', detail: `${formatIp(n)} is the network address of ${formatIp(net)}/${prefix}` });
    else if (n === bc) issues.push({ code: 'ip-is-broadcast-address', field: 'ip', detail: `${formatIp(n)} is the broadcast address of ${formatIp(net)}/${prefix}` });
  }
  if (gw !== null) {
    if (gw === n) issues.push({ code: 'gateway-equals-ip', field: 'gateway', detail: `the gateway ${formatIp(gw)} is the device's own address` });
    else if (((gw & prefixBits(prefix)) >>> 0) !== net) {
      issues.push({ code: 'gateway-outside-subnet', field: 'gateway', detail: `the gateway ${formatIp(gw)} is not in ${formatIp(net)}/${prefix}, so the device cannot reach it directly` });
    }
  }
  return issues;
}

// ------------------------------------------------------------------------------------------
// MAC addresses
// ------------------------------------------------------------------------------------------

/** Layer-2 broadcast address. */
export const BROADCAST_MAC: Mac = 'FF:FF:FF:FF:FF:FF';

/**
 * Deterministic example MAC address number `n` (1, 2, 3 …): `makeMac(10)` → `02:00:00:00:00:0A`.
 * The first octet `02` has the locally-administered bit set, so the result can never collide with
 * (or advertise) a real vendor's OUI.
 */
export function makeMac(n: number): Mac {
  const u = Math.max(0, Math.floor(n)) >>> 0;
  const b = [0x02, 0x00, u >>> 24, (u >>> 16) & 255, (u >>> 8) & 255, u & 255];
  return b.map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join(':');
}

/**
 * Normalise a MAC address written with colons, dashes, dots or no separator
 * (`02-00-00-00-00-0a`, `0200.0000.000a`) to the canonical form; `null` when it is not 12 hex digits.
 */
export function parseMac(text: string): Mac | null {
  const hex = String(text).trim().replace(/[:\-.\s]/g, '');
  if (!/^[0-9a-fA-F]{12}$/.test(hex)) return null;
  return hex.toUpperCase().replace(/(..)(?=.)/g, '$1:');
}

/** Format a canonical MAC in another common notation: `dash` (Windows) or `dot` (some switch CLIs). */
export function formatMac(mac: Mac, style: 'colon' | 'dash' | 'dot' = 'colon'): string {
  const m = parseMac(mac);
  if (!m) return mac;
  if (style === 'dash') return m.replace(/:/g, '-');
  if (style === 'dot') return m.replace(/:/g, '').toLowerCase().replace(/(....)(?=.)/g, '$1.');
  return m;
}

/** True for the all-ones broadcast address. */
export function isBroadcastMac(mac: Mac): boolean {
  return mac.toUpperCase() === BROADCAST_MAC;
}

/** True for group addresses (broadcast and multicast): the least significant bit of the first octet is 1. */
export function isMulticastMac(mac: Mac): boolean {
  return (parseInt(mac.slice(0, 2), 16) & 1) === 1;
}

/** True when the locally-administered bit (0x02 of the first octet) is set. */
export function isLocallyAdministeredMac(mac: Mac): boolean {
  return (parseInt(mac.slice(0, 2), 16) & 2) === 2;
}
