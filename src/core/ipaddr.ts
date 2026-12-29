// SPDX-License-Identifier: GPL-3.0-or-later
//
// The ipaddr filter. Its behavior follows Jinjava's IpAddrFilter
// (Apache-2.0); this is an independent implementation.
//
//   "1.2.3.4"|ipaddr              true / false: is it an IPv4 or IPv6 address?
//   "1.2.3.4/24"|ipaddr("network") and prefix, netmask, broadcast, gateway, address,
//                                  public, private
//   list|ipaddr(...)               keeps the items that pass, or their results

import { ExpressionAbort } from './errors.ts';
import { isDict, setOwn } from './runtime.ts';

const IP4 = /^(([01]?\d\d?|2[0-4]\d|25[0-5])\.){3}([01]?\d\d?|2[0-4]\d|25[0-5])$/;
const IP6 = /^(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$/;
const IP6_COMPRESSED = /^((?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?)::((?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?)$/;
export const IPADDR_FUNCTIONS = ['prefix', 'netmask', 'address', 'broadcast', 'network', 'gateway', 'public', 'private'];

const valid6 = (s: string) => IP6.test(s) || IP6_COMPRESSED.test(s);
/** Which addresses each filter takes. */
const VALID = { ipaddr: (s: string) => IP4.test(s) || valid6(s), ipv4: (s: string) => IP4.test(s), ipv6: valid6 };
export type IpFilter = keyof typeof VALID;

/** Thrown for a bad argument; a list drops the item, a single value aborts. */
class BadArgument extends Error {}

function v4ToInt(s: string): number {
  return s.split('.').reduce((n, p) => n * 256 + Number(p), 0);
}
const intToV4 = (n: number) => [24, 16, 8, 0].map((b) => Math.floor(n / 2 ** b) % 256).join('.');

function v6ToBig(s: string): bigint {
  const [head, tail] = s.includes('::') ? s.split('::') : [s, undefined];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return groups.reduce((n, g) => (n << 16n) | BigInt(parseInt(g, 16)), 0n);
}

/** RFC 5952 form, as Java's IPv6Address.toString writes it. */
function bigToV6(n: bigint): string {
  const g = Array.from({ length: 8 }, (_, i) => Number((n >> BigInt((7 - i) * 16)) & 0xffffn));
  let best = -1, bestLen = 1;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = g.map((x) => x.toString(16));
  if (best < 0) return hex.join(':');
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}

function isPrivate(ip: string, v4: boolean): boolean {
  if (v4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const n = v6ToBig(ip);
  const top10 = n >> 118n;
  return top10 === 0x3fbn /* fec0::/10 site-local */ || top10 === 0x3fan /* fe80::/10 link-local */ || n === 1n /* ::1 */;
}

function value(item: unknown, fn: string | null, validIp: (s: string) => boolean): unknown {
  if (typeof item !== 'string') return null;
  const full = item.trim();
  if (!fn) return validIp(full);
  let parts = full.split('/');
  if (parts.length === 1 && (fn.toLowerCase() === 'public' || fn.toLowerCase() === 'private')) parts = [parts[0], '0'];
  if (parts.length > 2) return null;
  const ip = parts[0];
  if (!validIp(ip)) return null;
  if (fn.toLowerCase() === 'address') return ip;
  if (parts.length !== 2) return null;
  if (!/^[-+]?\d+$/.test(parts[1])) throw new BadArgument(`"${parts[1]}" isn't a number`);
  const prefix = Number(parts[1]);
  const v4 = IP4.test(ip);
  if (fn === 'prefix') return prefix;
  if (fn === 'public') return !isPrivate(ip, v4);
  if (fn === 'private') return isPrivate(ip, v4);
  if (!IPADDR_FUNCTIONS.includes(fn)) throw new BadArgument(`"${fn}" isn't one of ${IPADDR_FUNCTIONS.join(', ')}`);
  if (v4) {
    if (prefix < 0 || prefix > 32) throw new BadArgument(`"${full}" isn't a valid CIDR range`);
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    const net = (v4ToInt(ip) & mask) >>> 0;
    const bcast = (net | (~mask >>> 0)) >>> 0;
    switch (fn) {
      case 'netmask': return intToV4(mask);
      case 'network': return intToV4(net);
      case 'broadcast': return intToV4(bcast);
      // Commons Net's SubnetUtils: the first usable host (none for /31 and /32).
      case 'gateway': return intToV4(bcast - net > 1 ? net + 1 : 0);
    }
  }
  if (prefix < 0 || prefix > 128) throw new BadArgument(`"${full}" isn't a valid IPv6 network`);
  const all = (1n << 128n) - 1n;
  const mask = prefix === 0 ? 0n : (all << BigInt(128 - prefix)) & all;
  const net = v6ToBig(ip) & mask;
  switch (fn) {
    case 'netmask': return bigToV6(mask);
    case 'network': return bigToV6(net);
    case 'broadcast': return bigToV6(net | (~mask & all));
    case 'gateway': return bigToV6(net + 1n);
  }
  return null;
}

export function ipaddr(input: unknown, fnArg: unknown, filter: IpFilter = 'ipaddr'): unknown {
  const validIp = VALID[filter];
  if (input === null || input === undefined) return false;
  const fn = fnArg === undefined || fnArg === null || String(fnArg).trim() === '' ? null : String(fnArg).trim();
  const filterItem = (item: unknown): string | null => {
    let v: unknown;
    try { v = value(item, fn, validIp); } catch (e) { if (e instanceof BadArgument) return null; throw e; }
    if (typeof v === 'string' || typeof v === 'number') return String(v);
    if (v === true) return item as string;
    return null;
  };
  if (Array.isArray(input) || input instanceof Set) return [...input].map(filterItem).filter((x) => x !== null);
  if (isDict(input)) {
    // A dict keeps the entries whose value passes.
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input)) { const kept = filterItem(v); if (kept !== null) setOwn(out, k, kept); }
    return out;
  }
  if (typeof input === 'string') {
    try { return value(input, fn, validIp); } catch (e) {
      if (e instanceof BadArgument) throw new ExpressionAbort(`${filter}: ${e.message}`);
      throw e;
    }
  }
  return false;
}
