// Test helpers: an in-process Postgres (PGlite) with the real schema, an env, and a fake history.
// The fake history lives only here, never in the migration.
import { PGlite } from '@electric-sql/pglite';
import { randomBytes } from 'node:crypto';
// @ts-ignore: plain JS module without types
import { migrate } from '../db/migrate.mjs';
import { browserOf, channelOf, deviceOf } from '../server/classify.ts';
import type { Env, Query } from '../server/shared.ts';

export const NOW = new Date('2026-10-21T17:00:00Z'); // noon in America/Chicago; yesterday there is Oct 20
export const SECRET = randomBytes(32).toString('base64');
export const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  gptbot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
  headless: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/129.0.0.0 Safari/537.36'
};

export async function newDb(): Promise<{ pg: PGlite; q: Query }> {
  const pg = new PGlite();
  const q: Query = async (text, params = []) => (await pg.query(text, params)).rows as Record<string, unknown>[];
  await migrate(q);
  return { pg, q };
}

export interface Clock { now: Date }
export function makeEnv(q: Query, over: Partial<Env> = {}, clock: Clock = { now: new Date(NOW) }): Env {
  return {
    ANALYTICS_SECRET: SECRET,
    ANALYTICS_ALLOWLIST: 'person@sample.test, @team.sample.test',
    ANALYTICS_TIMEZONE: 'America/Chicago',
    VERCEL_ENV: 'production',
    site: { name: 'Sample Co', domain: 'sample.test' },
    db: q,
    now: () => clock.now,
    loginMinMs: 0,
    log: () => {},
    // Every name resolves to a public documentation address, so no test asks a real DNS server. A test of the guard
    // passes its own.
    lookup: async () => [{ address: '203.0.113.10', family: 4 }],
    ...over
  };
}

export const SITE = 'https://sample.test';
export function beacon(body: unknown, opts: { ua?: string; ip?: string; type?: string; origin?: string; country?: string } = {}): Request {
  const headers: Record<string, string> = {
    'content-type': opts.type ?? 'text/plain;charset=UTF-8',
    'user-agent': opts.ua ?? UA.iphone,
    'x-forwarded-for': opts.ip ?? '203.0.113.7',
    origin: opts.origin ?? SITE
  };
  if (opts.country) headers['x-vercel-ip-country'] = opts.country;
  return new Request(`${SITE}/api/a/collect`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
}

export const id = (n: number, prefix = 'v') => (prefix + n.toString(16)).padEnd(24, '0').slice(0, 24);

// ---------- Fake history ----------
export interface SeedEvent {
  ts: Date; env: string; visitor: string; session: string; type: 'pageview' | 'engage' | 'lead'; path: string; title?: string;
  referrer_host?: string; utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_term?: string;
  lead_kind?: 'form' | 'call' | 'email'; lead_target?: string; engaged_ms?: number; is_test?: boolean; ua: string; country?: string;
}

function rng(seed: number) { let s = seed % 233280; return () => { s = (s * 9301 + 49297) % 233280; return s / 233280; }; }

// Sources a visitor might come from (weights are made up for the test only).
const SOURCES: Array<[number, Partial<SeedEvent>]> = [
  [34, { referrer_host: 'google.com' }],
  [16, { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'spring-promo', utm_term: 'sample service near me' }],
  [6, { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'brand', utm_term: 'sample co' }],
  [20, {}],
  [5, { referrer_host: 'chatgpt.com', utm_source: 'chatgpt.com' }],
  [2, { referrer_host: 'perplexity.ai' }],
  [1, { referrer_host: 'gemini.google.com' }],
  [6, { referrer_host: 'instagram.com' }],
  [4, { referrer_host: 'bing.com' }],
  [3, { referrer_host: 'linkedin.com' }],
  [3, { referrer_host: 'partner.sample.test' }]
];
const PAGES = ['/', '/services', '/services/design', '/work', '/pricing', '/about', '/faq', '/blog'];
const DEVICES: Array<[number, string]> = [[50, UA.iphone], [12, UA.android], [20, UA.mac], [12, UA.win], [3, UA.edge], [3, UA.ipad]];
const COUNTRIES: Array<[number, string | undefined]> = [[90, 'US'], [4, 'CA'], [2, 'GB'], [2, 'IN'], [2, undefined]];

function pick<T>(r: () => number, list: Array<[number, T]>): T {
  const total = list.reduce((a, x) => a + x[0], 0);
  let x = r() * total;
  for (const [w, v] of list) { if ((x -= w) < 0) return v; }
  return list[list.length - 1]![1];
}

/** About 70 days of traffic ending yesterday (Chicago time), with leads of every kind. */
export function history(days = 70, seed = 7): SeedEvent[] {
  const r = rng(seed), out: SeedEvent[] = [];
  let vn = 0, sn = 0;
  const returning: Array<{ visitor: string; ua: string; country?: string }> = [];
  for (let day = days; day >= 1; day--) {
    const dayStart = NOW.getTime() - day * 86_400_000;
    const weekday = new Date(dayStart).getUTCDay();
    const base = weekday === 0 || weekday === 6 ? 14 : 26;
    const n = Math.round(base * (0.7 + 0.6 * r()) * (1 + (days - day) / days * 0.3));
    for (let i = 0; i < n; i++) {
      let who: { visitor: string; ua: string; country?: string };
      if (returning.length > 20 && r() < 0.15) who = returning[Math.floor(r() * returning.length)]!;
      else { who = { visitor: id(++vn, 'v'), ua: pick(r, DEVICES), country: pick(r, COUNTRIES) }; returning.push(who); }
      const src = pick(r, SOURCES);
      const session = id(++sn, 's');
      // dayStart is noon Chicago time; spread visits from 7 AM to 10 PM Chicago time.
      let t = dayStart - 12 * 3_600_000 + Math.floor((7 + r() * 15) * 3_600_000);
      const ev = (e: Partial<SeedEvent>) => out.push({ ts: new Date(t), env: 'production', visitor: who.visitor, session, ua: who.ua, country: who.country, path: '/', ...src, ...e } as SeedEvent);
      const landing = src.utm_medium === 'cpc' ? (r() < 0.6 ? '/services' : '/') : PAGES[Math.floor(r() * PAGES.length)]!;
      const pages = [landing];
      const depth = r() < 0.45 ? 1 : 1 + Math.floor(r() * 4);
      for (let k = 1; k < depth; k++) pages.push(PAGES[Math.floor(r() * PAGES.length)]!);
      const toForm = r() < 0.12;
      if (toForm) pages.push('/contact');
      for (const pg of pages) {
        ev({ type: 'pageview', path: pg, title: 'Sample Co' });
        const ms = Math.floor(2000 + r() * 90_000);
        t += ms;
        ev({ type: 'engage', path: pg, engaged_ms: ms });
        t += 1000;
      }
      const last = pages[pages.length - 1]!;
      if (toForm && r() < 0.45) ev({ type: 'lead', path: '/contact', lead_kind: 'form', lead_target: 'contact-form' });
      else if (r() < 0.025) ev({ type: 'lead', path: last, lead_kind: 'call', lead_target: '+15555550100' });
      else if (r() < 0.015) ev({ type: 'lead', path: last, lead_kind: 'email', lead_target: r() < 0.5 ? 'hello@sample.test?subject=Project' : 'hello@sample.test' });
    }
  }
  return out;
}

const COLS = ['ts', 'env', 'visitor', 'session', 'type', 'path', 'title', 'referrer_host', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term',
  'utm_content', 'channel', 'device', 'browser', 'country', 'lead_kind', 'lead_target', 'engaged_ms', 'is_test'];

/** Bulk insert with the same derived columns collect() would set. */
export async function insertAll(q: Query, events: SeedEvent[]): Promise<void> {
  for (let i = 0; i < events.length; i += 300) {
    const chunk = events.slice(i, i + 300), params: unknown[] = [], rows: string[] = [];
    for (const e of chunk) {
      const vals = [e.ts.toISOString(), e.env, e.visitor, e.session, e.type, e.path, e.title ?? null, e.referrer_host ?? null, e.utm_source ?? null,
        e.utm_medium ?? null, e.utm_campaign ?? null, e.utm_term ?? null, null, channelOf(e), deviceOf(e.ua), browserOf(e.ua), e.country ?? null,
        e.lead_kind ?? null, e.lead_target ?? null, e.engaged_ms ?? null, !!e.is_test];
      rows.push(`(${vals.map(v => { params.push(v); return `$${params.length}`; }).join(', ')})`);
    }
    await q(`INSERT INTO a_events (${COLS.join(', ')}) VALUES ${rows.join(', ')}`, params);
  }
}

/** Signs in through the real handlers and returns the cookie header value. */
export async function signIn(env: Env, email = 'person@sample.test'): Promise<string> {
  const { login, verify } = await import('../server/auth.ts');
  let link = '';
  const e2 = { ...env, RESEND_API_KEY: undefined, VERCEL_ENV: 'preview', log: (m: string) => { link = m.slice(m.indexOf('http')); } };
  await login(new Request(`${SITE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': '198.51.100.' + Math.floor(Math.random() * 250) }, body: JSON.stringify({ email }) }), e2);
  const res = await verify(new Request(link), env);
  const cookie = res.headers.get('set-cookie') || '';
  return cookie.split(';')[0]!;
}

/** Chicago calendar date of a timestamp. */
export const chicagoDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
