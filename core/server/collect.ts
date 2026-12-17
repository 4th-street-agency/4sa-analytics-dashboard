// POST /api/a/collect: one JSON beacon per request from core/tracker/tracker.js.
// Accepts text/plain (sendBeacon) or application/json (fetch keepalive), at most 4 KB.
// Server-side fields: ts, env, country, device, browser, channel. The raw IP is never stored:
// it only feeds a keyed hash used as the rate limit key.
import { browserOf, channelOf, deviceOf, isBot } from './classify.ts';
import { internalReason, type InternalReason } from './internal.ts';
import { clientIp, db, empty, eventEnv, guard, hit, keyedHash, nowOf, REF, sameOrigin, text, type Env, type Query } from './shared.ts';

export const MAX_BYTES = 4096;
export const RATE_PER_MINUTE = 120;
const TYPES = new Set(['pageview', 'engage', 'lead']);
const KINDS = new Set(['form', 'call', 'email']);
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_ENGAGED_MS = 30 * 60 * 1000;
export const MAX_HEAT_CLICKS = 10;
const DEVICES = new Set(['desktop', 'tablet', 'mobile']);
const SELECTOR = /^[A-Za-z0-9_\-#.:\[\]()=" >*]+$/;
const AB_KEY = /^[a-z0-9]{6,16}$/, AB_VALUE = /^[a-z0-9-]{1,20}$/;
const MAX_AB = 5;
const MAX_PX = 1_000_000;

export interface CleanEvent {
  type: string;
  visitor: string;
  session: string;
  path: string | null;
  title: string | null;
  referrer_host: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_term: string | null;
  utm_content: string | null;
  lead_kind: string | null;
  lead_target: string | null;
  /** A form lead's submission ID, which a form entry carries too (lead-entries.ts). Null for every other event. */
  lead_ref: string | null;
  engaged_ms: number | null;
  is_test: boolean;
  /** The tracker's device tag: someone on the team or at the client marked this browser as internal. */
  internal: boolean;
  /** A/B assignments from the edge middleware's cookies, { "<test id>": "<variant key>" }. Pageview and lead only. */
  ab: Record<string, string> | null;
}

export type HeatDevice = 'desktop' | 'tablet' | 'mobile';
/** One click. rx and ry are null for a click in a form field. */
export interface HeatClick { s: string; rx: number | null; ry: number | null; x: number; y: number; h: number }
export interface CleanHeat {
  visitor: string;
  session: string;
  path: string;
  pv: string;
  device: HeatDevice;
  clicks: HeatClick[];
  /** Deepest share of the document seen, 0 to 100, or null when this beacon carries no scroll depth. */
  scroll: number | null;
  is_test: boolean;
  internal: boolean;
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return s ? s.slice(0, max) : null;
};

function cleanPath(v: unknown): string | null {
  const s = str(v, 2048);
  if (!s || !s.startsWith('/')) return null;
  let p = s.split(/[?#]/)[0]!;
  if (p.length > 1) p = p.replace(/\/+$/, '') || '/';
  return p.slice(0, 300);
}
function cleanHost(v: unknown): string | null {
  const s = str(v, 253);
  if (!s) return null;
  const h = s.toLowerCase().replace(/^www\./, '');
  return /^[a-z0-9.-]+(:\d+)?$/.test(h) ? h : null;
}

/** A/B assignments, read leniently: bad entries are dropped, never refused. At most 5. */
function cleanAb(v: unknown): Record<string, string> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (n >= MAX_AB) break;
    if (AB_KEY.test(k) && typeof val === 'string' && AB_VALUE.test(val)) { out[k] = val; n++; }
  }
  return n ? out : null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const share = (v: number) => Math.round(clamp(v, 0, 1) * 1000) / 1000;
const px = (v: number) => Math.round(clamp(v, 0, MAX_PX));

/** Validates one heat beacon (type heat). Returns the clean beacon, or a plain reason it was refused. */
export function parseHeat(input: unknown): CleanHeat | string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Send one JSON object per request.';
  const o = input as Record<string, unknown>;
  if (o.type !== 'heat') return 'Unknown event type.';
  if (typeof o.visitor !== 'string' || !ID.test(o.visitor)) return 'Missing or invalid visitor id.';
  if (typeof o.session !== 'string' || !ID.test(o.session)) return 'Missing or invalid session id.';
  if (typeof o.pv !== 'string' || !ID.test(o.pv)) return 'Missing or invalid pageview id.';
  const path = cleanPath(o.path);
  if (!path) return 'Missing or invalid path.';
  if (typeof o.device !== 'string' || !DEVICES.has(o.device)) return 'A heat event needs device desktop, tablet or mobile.';
  const clicks: HeatClick[] = [];
  if (o.clicks !== undefined) {
    if (!Array.isArray(o.clicks)) return 'clicks must be a list.';
    if (o.clicks.length > MAX_HEAT_CLICKS) return `At most ${MAX_HEAT_CLICKS} clicks per event.`;
    for (const c of o.clicks as unknown[]) {
      if (!c || typeof c !== 'object' || Array.isArray(c)) return 'A click must be an object.';
      const k = c as Record<string, unknown>;
      if (typeof k.s !== 'string' || !k.s || k.s.length > 200 || !SELECTOR.test(k.s)) return 'A click has an invalid selector.';
      const x = num(k.x), y = num(k.y), h = num(k.h);
      if (x === null || y === null || h === null) return 'A click needs x, y and h.';
      let rx: number | null = null, ry: number | null = null;
      if (k.f !== 1) {
        const a = num(k.rx), b = num(k.ry);
        if (a === null || b === null) return 'A click needs rx and ry.';
        rx = share(a); ry = share(b);
      }
      clicks.push({ s: k.s, rx, ry, x: share(x), y: px(y), h: px(h) });
    }
  }
  const sc = num(o.scroll);
  const scroll = sc === null ? null : Math.round(clamp(sc, 0, 100));
  if (!clicks.length && scroll === null) return 'A heat event needs clicks or scroll.';
  return {
    visitor: o.visitor, session: o.session, path, pv: o.pv, device: o.device as HeatDevice, clicks, scroll,
    is_test: o.test === true, internal: o.internal === true
  };
}

/** Validates one beacon. Returns the clean event, or a plain reason it was refused. */
export function parseEvent(input: unknown): CleanEvent | string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Send one JSON object per request.';
  const o = input as Record<string, unknown>;
  const type = typeof o.type === 'string' ? o.type : '';
  if (!TYPES.has(type)) return 'Unknown event type.';
  if (typeof o.visitor !== 'string' || !ID.test(o.visitor)) return 'Missing or invalid visitor id.';
  if (typeof o.session !== 'string' || !ID.test(o.session)) return 'Missing or invalid session id.';
  const path = cleanPath(o.path);
  if (!path) return 'Missing or invalid path.';
  let lead_kind: string | null = null, lead_target: string | null = null, lead_ref: string | null = null, engaged_ms: number | null = null;
  if (type === 'lead') {
    if (typeof o.lead_kind !== 'string' || !KINDS.has(o.lead_kind)) return 'A lead needs lead_kind form, call or email.';
    lead_kind = o.lead_kind;
    lead_target = str(o.lead_target, 200);
    // Not a UUID: the lead is stored without it, so the field cannot carry an address or a name.
    if (lead_kind === 'form' && typeof o.lead_ref === 'string' && REF.test(o.lead_ref)) lead_ref = o.lead_ref.toLowerCase();
  }
  if (type === 'engage') {
    const ms = o.engaged_ms;
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return 'An engage event needs engaged_ms.';
    engaged_ms = Math.min(Math.round(ms), MAX_ENGAGED_MS);
  }
  return {
    type, visitor: o.visitor, session: o.session, path,
    title: str(o.title, 200),
    referrer_host: cleanHost(o.referrer_host),
    utm_source: str(o.utm_source, 100)?.toLowerCase() ?? null,
    utm_medium: str(o.utm_medium, 100)?.toLowerCase() ?? null,
    utm_campaign: str(o.utm_campaign, 100),
    utm_term: str(o.utm_term, 100),
    utm_content: str(o.utm_content, 100),
    lead_kind, lead_target, lead_ref, engaged_ms,
    is_test: o.test === true,
    internal: o.internal === true,
    // Engage events never carry ab: a visit is assigned on its pageview, and converts on its lead.
    ab: type === 'engage' ? null : cleanAb(o.ab)
  };
}

async function readLimited(request: Request): Promise<string | null> {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const COLS = `ts, env, visitor, session, type, path, title, referrer_host, utm_source, utm_medium, utm_campaign,
       utm_term, utm_content, channel, device, browser, country, lead_kind, lead_target, engaged_ms, is_test`;
const VALS = `$1::timestamptz, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::text, $10::text, $11::text,
       $12::text, $13::text, $14::text, $15::text, $16::text, $17::text, $18::text, $19::text, $20::int, $21::bool`;
// Postgres "undefined column": the site runs this code before the 0.6.0 migration added the internal columns.
const missingColumn = (err: unknown) => (err as { code?: string })?.code === '42703' || /is_internal|internal_reason/.test(String((err as Error)?.message));
// "undefined table" or "undefined column": the heat tables and a_events.ab arrive with the Optimize migration.
const missingSchema = (err: unknown) => { const c = (err as { code?: string })?.code; return c === '42P01' || c === '42703'; };

export async function insertEvent(q: Query, e: CleanEvent, extra: { ts: Date; env: string; channel: string; device: string; browser: string; country: string | null; internal?: InternalReason | null }): Promise<void> {
  const params = [extra.ts.toISOString(), extra.env, e.visitor, e.session, e.type, e.path, e.title, e.referrer_host, e.utm_source, e.utm_medium,
    e.utm_campaign, e.utm_term, e.utm_content, extra.channel, extra.device, extra.browser, extra.country, e.lead_kind, e.lead_target,
    e.engaged_ms, e.is_test];
  const tagged = [...params, !!extra.internal, extra.internal || null];
  // ab came with the Optimize migration and lead_ref with 0.22.0. While one is missing the event keeps the other, then goes in
  // without either, so a site that has not migrated yet loses only what it has no room for.
  const ab = e.ab && { col: 'ab', cast: 'jsonb', v: JSON.stringify(e.ab) }, ref = e.lead_ref && { col: 'lead_ref', cast: 'text', v: e.lead_ref };
  for (const cols of ab && ref ? [[ab, ref], [ab], [ref]] : ab ? [[ab]] : ref ? [[ref]] : []) {
    try {
      await q(`INSERT INTO a_events (${COLS}, is_internal, internal_reason, ${cols.map(c => c.col).join(', ')})
               VALUES (${VALS}, $22::bool, $23::text, ${cols.map((c, i) => `$${24 + i}::${c.cast}`).join(', ')})`, [...tagged, ...cols.map(c => c.v)]);
      return;
    } catch (err) {
      if (!missingSchema(err)) throw err;
    }
  }
  try {
    await q(`INSERT INTO a_events (${COLS}, is_internal, internal_reason) VALUES (${VALS}, $22::bool, $23::text)`, tagged);
  } catch (err) {
    // Keep counting real visits until the migration runs: store the event without its internal tag.
    if (!missingColumn(err)) throw err;
    await q(`INSERT INTO a_events (${COLS}) VALUES (${VALS})`, params);
  }
}

/** Stores a heat beacon: its clicks, and its scroll depth (the deepest per pageview wins). Before the Optimize
 *  migration the tables are missing and the beacon is dropped without an error. */
export async function insertHeat(q: Query, h: CleanHeat, extra: { ts: Date; env: string; internal?: InternalReason | null }): Promise<void> {
  const ts = extra.ts.toISOString(), internal = !!extra.internal;
  const quiet = (err: unknown) => { if (!missingSchema(err)) throw err; };
  if (h.clicks.length) {
    const params: unknown[] = [ts, extra.env, h.path, h.device, h.is_test, internal];
    const rows = h.clicks.map(c => {
      const at = params.length;
      params.push(c.s, c.rx, c.ry, c.x, c.y, c.h);
      return `($1::timestamptz, $2::text, $3::text, $4::text, $${at + 1}::text, $${at + 2}::real, $${at + 3}::real, $${at + 4}::real, $${at + 5}::int, $${at + 6}::int, $5::bool, $6::bool)`;
    });
    await q(`INSERT INTO a_heat_clicks (ts, env, path, device, selector, rx, ry, px, py, doc_h, is_test, is_internal) VALUES ${rows.join(', ')}`, params).catch(quiet);
  }
  if (h.scroll !== null) {
    await q(`INSERT INTO a_heat_scroll (env, pv, ts, path, device, depth, is_test, is_internal)
             VALUES ($1::text, $2::text, $3::timestamptz, $4::text, $5::text, $6::int, $7::bool, $8::bool)
             ON CONFLICT (env, pv) DO UPDATE SET depth = GREATEST(a_heat_scroll.depth, EXCLUDED.depth)`,
      [extra.env, h.pv, ts, h.path, h.device, h.scroll, h.is_test, internal]).catch(quiet);
  }
}

export async function collect(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'POST') return text('Use POST.', 405, { allow: 'POST' });
    const type = (request.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'text/plain' && type !== 'application/json') return text('Send text/plain or application/json.', 415);
    if (!sameOrigin(request)) return text('Events are only accepted from this site.', 403);
    const body = await readLimited(request);
    if (body === null) return text('Event is larger than 4 KB.', 413);
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { return text('Event is not valid JSON.', 400); }
    const ua = request.headers.get('user-agent') || '';
    // Bots get the same empty 204 as a stored event and nothing is written.
    if (isBot(ua)) return empty(204);
    const isHeat = !!parsed && typeof parsed === 'object' && (parsed as { type?: unknown }).type === 'heat';
    const ev = isHeat ? parseHeat(parsed) : parseEvent(parsed);
    if (typeof ev === 'string') return text(ev, 400);

    const q = db(env), now = nowOf(env);
    const count = await hit(q, `collect:${keyedHash(env, 'ip', clientIp(request))}`, 60_000, now);
    if (count > RATE_PER_MINUTE) return text('Too many events. Slow down.', 429, { 'retry-after': '60' });
    // Old rate rows are cleared now and then, so the table stays small.
    if (Math.random() < 0.01) await q(`DELETE FROM a_rate WHERE window_start < $1::timestamptz`, [new Date(now.getTime() - 86_400_000).toISOString()]);

    const internal = internalReason(ev.internal, clientIp(request), env);
    // Heat never goes to a_events, so it counts in no visit, lead or engagement figure.
    if (!('type' in ev)) {
      await insertHeat(q, ev, { ts: now, env: eventEnv(env), internal });
      return empty(204);
    }
    const cc = (request.headers.get('x-vercel-ip-country') || '').toUpperCase();
    await insertEvent(q, ev, {
      ts: now,
      env: eventEnv(env),
      channel: channelOf(ev),
      device: deviceOf(ua),
      browser: browserOf(ua),
      country: /^[A-Z]{2}$/.test(cc) && cc !== 'XX' ? cc : null,
      internal
    });
    // A tagged device also tags its own earlier visits (same visitor id, this deploy), so the visits made
    // before the tag was set drop out too. Only that visitor's rows; an address match never reaches back.
    if (internal === 'device') {
      await q(`UPDATE a_events SET is_internal = true, internal_reason = 'device' WHERE env = $1::text AND visitor = $2::text AND NOT is_internal`, [eventEnv(env), ev.visitor])
        .catch(err => { if (!missingColumn(err)) throw err; });
    }
    return empty(204);
  });
}

export default collect;
