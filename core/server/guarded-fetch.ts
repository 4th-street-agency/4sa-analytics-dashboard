// The one fetch for a URL that a user, a site or a sitemap can influence (the audit's plain reads, robots.txt and
// llms.txt, the content index's sitemap and the brief's sitemap), so the server is never sent to its own network.
//   guardedFetch(env, url, init)   a GET through env.fetch with redirect: 'manual', each hop checked before it is
//                                  fetched, at most MAX_HOPS redirects. null when a hop is refused or there are too many.
//   guardedFollow(env, url, init)  the same, with the URL it ended at. init.maxHops lowers the redirect limit, and
//                                  init.follow(from, to) may refuse a hop the address rules allow (null, as a refused hop).
//   allowedUrl(env, url)           why a URL may not be fetched, or null: http or https only, port 80 or 443 only, a
//                                  public host name (audit-checks.ts publicHost), and every address it resolves to public
//   blockedAddress(ip)             true for loopback, 0.0.0.0/8, RFC 1918, link-local, CGNAT, ULA, multicast, reserved
//                                  and the IPv4-mapped, IPv4-compatible and NAT64 forms of those
// DNS: env.lookup when set (tests), else dns.lookup with { all: true }. A name that does not resolve is refused.
// The check and the fetch resolve the name separately, so a name that changes its answer in between (DNS rebinding)
// is not covered here; the platform's own egress rules are the backstop for that.
// Calls to a provider's API (Monid, Firecrawl, DataForSEO, Google, Notion) do not come here: their hosts are fixed.
import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { publicHost } from './audit-checks.ts';
import type { Env } from './shared.ts';

export const MAX_HOPS = 5;
export type Lookup = (host: string) => Promise<Array<{ address: string; family: number }>>;

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['::', 96], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked.addSubnet(net, bits, 'ipv6');

/** True when the address is not one a server may be sent to. See the top of this file. */
export function blockedAddress(ip: string): boolean {
  const a = String(ip || '').replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const v = isIP(a);
  if (v === 4) return blocked.check(a, 'ipv4');
  if (v !== 6) return true;
  if (blocked.check(a, 'ipv6')) return true;
  // IPv4-mapped (::ffff:a.b.c.d or ::ffff:7f00:1): the IPv4 address decides.
  const m = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(a);
  if (m) {
    const v4 = m[1] ?? [parseInt(m[2]!, 16) >> 8, parseInt(m[2]!, 16) & 255, parseInt(m[3]!, 16) >> 8, parseInt(m[3]!, 16) & 255].join('.');
    return blocked.check(v4, 'ipv4');
  }
  return false;
}

const lookupOf = (env: Env): Lookup => (env.lookup as Lookup | undefined) || (host => dnsLookup(host, { all: true, verbatim: true }));

/** Why this URL may not be fetched, or null when it may. */
export async function allowedUrl(env: Env, raw: string): Promise<string | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return 'not a URL'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'not http or https';
  if (u.username || u.password) return 'credentials in the URL';
  if (u.port && u.port !== '80' && u.port !== '443') return 'not port 80 or 443';
  const host = u.hostname.toLowerCase();
  if (!publicHost(host)) return 'not a public host name';
  let addrs: Array<{ address: string }>;
  try { addrs = await lookupOf(env)(host); } catch { return 'the name does not resolve'; }
  if (!addrs.length) return 'the name does not resolve';
  return addrs.some(x => blockedAddress(x.address)) ? 'the name resolves to a private address' : null;
}

/**
 * A GET of a user-influenced URL through env.fetch. Every redirect is followed by hand and checked like the first URL,
 * at most MAX_HOPS of them. null when a hop is refused or the redirects run out; a fetch error is thrown as fetch's is.
 */
export async function guardedFetch(env: Env, url: string, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response | null> {
  return (await guardedFollow(env, url, init))?.res ?? null;
}

export interface FollowInit {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** The most redirects followed, MAX_HOPS when left out. */
  maxHops?: number;
  /** Asked before each redirect is followed; false refuses the hop (null). Every allowed hop is followed when left out. */
  follow?: (from: URL, to: URL) => boolean;
}

/** guardedFetch, and the URL the redirects ended at (the page that answered). */
export async function guardedFollow(env: Env, url: string, init: FollowInit = {}): Promise<{ res: Response; url: string } | null> {
  const f = env.fetch || fetch;
  const hops = init.maxHops ?? MAX_HOPS;
  let target = url;
  for (let hop = 0; hop <= hops; hop++) {
    if (await allowedUrl(env, target)) return null;
    const r = await f(target, { method: 'GET', headers: init.headers, signal: init.signal, redirect: 'manual' });
    const loc = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
    if (!loc) return { res: r, url: target };
    try { await r.body?.cancel(); } catch { /* nothing to free */ }
    let next: URL;
    try { next = new URL(loc, target); } catch { return null; }
    if (init.follow && !init.follow(new URL(target), next)) return null;
    target = next.toString();
  }
  return null;
}
