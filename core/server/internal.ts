// Internal traffic: the team's and the client's own visits, tagged so every figure can leave them out.
// Two sources: the tracker's device tag (internal: true in the event), and ANALYTICS_INTERNAL_IPS, a list of
// single addresses and CIDR ranges, IPv4 and IPv6, separated by commas, semicolons or spaces.
// The address is compared when the event arrives and then dropped. Only the tag and its reason are stored.
import type { Env } from './shared.ts';

export type InternalReason = 'device' | 'ip';
interface Rule { v: 4 | 6; net: bigint; bits: number }

function v4(s: string): bigint | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = (n << 8n) | BigInt(Number(p));
  }
  return n;
}

function v6(s: string): bigint | null {
  let head = s, tail = '';
  const dbl = s.indexOf('::');
  if (dbl !== -1) {
    if (s.indexOf('::', dbl + 1) !== -1) return null;
    head = s.slice(0, dbl); tail = s.slice(dbl + 2);
  }
  const groups = (x: string): number[] | null => {
    if (!x) return [];
    const out: number[] = [];
    const parts = x.split(':');
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      if (i === parts.length - 1 && p.includes('.')) {
        const four = v4(p);
        if (four === null) return null;
        out.push(Number(four >> 16n), Number(four & 0xffffn));
      } else if (/^[0-9a-f]{1,4}$/i.test(p)) out.push(parseInt(p, 16));
      else return null;
    }
    return out;
  };
  const a = groups(head), b = groups(tail);
  if (!a || !b) return null;
  const fill = 8 - a.length - b.length;
  if (dbl === -1 ? fill !== 0 : fill < 1) return null;
  let n = 0n;
  for (const g of [...a, ...new Array<number>(dbl === -1 ? 0 : fill).fill(0), ...b]) n = (n << 16n) | BigInt(g);
  return n;
}

const MAPPED = 0xffffn << 32n;

/** An address as a number. IPv4-mapped IPv6 (::ffff:1.2.3.4) counts as the IPv4 address. */
export function ipValue(raw: string): { v: 4 | 6; n: bigint } | null {
  let s = String(raw || '').trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) s = s.replace(/:\d+$/, '');
  if (s.includes(':')) {
    const n = v6(s);
    if (n === null) return null;
    return n >> 32n === MAPPED >> 32n ? { v: 4, n: n & 0xffffffffn } : { v: 6, n };
  }
  const n = v4(s);
  return n === null ? null : { v: 4, n };
}

/** Parses ANALYTICS_INTERNAL_IPS. Entries that are not an address or range are returned as invalid, never guessed. */
export function internalRules(raw: unknown): { rules: Rule[]; invalid: string[] } {
  const rules: Rule[] = [], invalid: string[] = [];
  for (const entry of String(raw ?? '').split(/[,;\s]+/).filter(Boolean)) {
    const [addr, len, extra] = entry.split('/');
    const ip = ipValue(addr || '');
    const max = ip?.v === 4 ? 32 : 128;
    const bits = len === undefined ? max : /^\d{1,3}$/.test(len) ? Number(len) : -1;
    if (!ip || extra !== undefined || bits < 0 || bits > max) { invalid.push(entry); continue; }
    const shift = BigInt(max - bits);
    rules.push({ v: ip.v, net: (ip.n >> shift) << shift, bits });
  }
  return { rules, invalid };
}

let ruleCache: { raw: string; parsed: ReturnType<typeof internalRules> } | null = null;
const cachedRules = (env: Env) => {
  const raw = String(env.ANALYTICS_INTERNAL_IPS ?? '');
  if (!ruleCache || ruleCache.raw !== raw) ruleCache = { raw, parsed: internalRules(raw) };
  return ruleCache.parsed;
};

export function ipIsInternal(ip: string, env: Env): boolean {
  const { rules } = cachedRules(env);
  if (!rules.length) return false;
  const a = ipValue(ip);
  if (!a) return false;
  const max = a.v === 4 ? 32 : 128;
  return rules.some(r => r.v === a.v && ((a.n >> BigInt(max - r.bits)) << BigInt(max - r.bits)) === r.net);
}

/** Why an event is internal, or null. The device tag wins over an address match. */
export function internalReason(deviceTag: boolean, ip: string, env: Env): InternalReason | null {
  if (deviceTag) return 'device';
  return ipIsInternal(ip, env) ? 'ip' : null;
}

/** For Settings > Connections: how many rules are set and which entries could not be read. Never the addresses. */
export function internalStatus(env: Env, visitors28: number): { ok: boolean; rules: number; invalid: number; visitors28: number; detail: string } {
  const { rules, invalid } = cachedRules(env);
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = [
    rules.length ? `${count(rules.length, 'address rule', 'address rules')} in ANALYTICS_INTERNAL_IPS.` : 'No address rules. Devices are tagged when someone signs in here or opens /?internal=1.',
    invalid.length ? `${count(invalid.length, 'entry', 'entries')} could not be read and ${invalid.length === 1 ? 'is' : 'are'} ignored. Use single addresses or ranges such as 192.0.2.0/24.` : '',
    `${count(visitors28, 'internal visitor', 'internal visitors')} in the last 28 days.`
  ];
  return { ok: !invalid.length, rules: rules.length, invalid: invalid.length, visitors28, detail: parts.filter(Boolean).join(' ') };
}
