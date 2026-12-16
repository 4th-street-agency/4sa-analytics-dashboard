// GET /admin/api/data?p=28 or ?from=YYYY-MM-DD&to=YYYY-MM-DD (signed in only). Optional &env=preview.
// Returns the shape of Proto.data(p) in prototype/files/proto-data.js for the MVP groups (leads, traffic,
// ai without crawlers and page reads, settings.site) plus meta. Every count comes from a_events, test events
// excluded, for whole calendar days in ANALYTICS_TIMEZONE. The previous window is the same length, just before.
//
// Attribution: each visitor counts once, under the source of their first event in the window. Their leads in
// the window are credited to that same source, so sources, channels and mediums each sum to visitors and leads.
import { AI_NAMES, aiPlatform, mediumOf, sourceOf } from './classify.ts';
import { entriesForLeads } from './lead-entries.ts';
import { ConfigError, db, guard, json, nowOf, requestHosts, sessionEmail, signedOut, text, type Env, type Query, type Row } from './shared.ts';

export const SMALL = 20;
const DEFAULT_TZ = 'America/Chicago';
const DEVICES = ['Phone', 'Desktop', 'Tablet'];
const KIND_NAME: Record<string, string> = { form: 'Form', call: 'Call', email: 'Email' };
const EVENT_KIND: Record<string, string | null> = { lead_form_submitted: 'form', lead_phone_clicked: 'call', lead_email_clicked: 'email', any_lead: null };
/** The lead events a funnel step can use. */
export const FUNNEL_EVENTS = Object.keys(EVENT_KIND);
const EVENT_LABEL: Record<string, string> = { lead_form_submitted: 'Sent the form', lead_phone_clicked: 'Tapped the phone number', lead_email_clicked: 'Tapped an email link', any_lead: 'Became a lead (any kind)' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---------- Helpers ported from proto-data.js, so pairs and splits behave the same ----------
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const fmt = (x: number) => x.toLocaleString('en-US');
export type Delta = [string, string] | [string, string, 'small'];

/** Change against the previous period from the two counts, with the small sample flag under 20 in either period. */
export function cmp(cur: number, prev: number, mode: 'n' | 'pct' | 'both' = 'n'): Delta {
  const diff = cur - prev;
  let pair: [string, string];
  if (!diff) pair = ['flat', 'Flat'];
  else {
    const word = diff > 0 ? 'Up ' : 'Down ', pc = prev ? Math.abs(diff) / prev * 100 : null;
    const pcs = pc === null ? '' : Math.max(0.1, pc < 10 ? Math.round(pc * 10) / 10 : Math.round(pc)) + '%';
    const t = mode === 'pct' && pcs ? word + pcs : mode === 'both' && pcs ? `${word}${fmt(Math.abs(diff))}, ${pcs}` : word + fmt(Math.abs(diff));
    pair = [diff > 0 ? 'up' : 'down', t];
  }
  return cur < SMALL || prev < SMALL ? [pair[0], pair[1], 'small'] : pair;
}
export function pts(cur: number, prev: number, unit = ' pts', lowerIsBetter = false): Delta {
  const diff = Math.round((cur - prev) * 10) / 10;
  if (!diff) return ['flat', 'Flat'];
  const good = lowerIsBetter ? diff < 0 : diff > 0;
  return [good ? 'up' : 'down', (diff > 0 ? 'Up ' : 'Down ') + Math.abs(diff) + unit];
}
/** Largest remainder: parts always add up to the total. */
export function alloc(total: number, weights: number[]): number[] {
  const w = weights.map(x => Math.max(0, +x || 0)), ws = sum(w);
  if (!ws || total <= 0) return w.map(() => 0);
  const raw = w.map(x => x / ws * total), out = raw.map(Math.floor);
  let rest = total - sum(out);
  raw.map((x, i) => [x - out[i]!, i] as [number, number]).sort((a, b) => b[0] - a[0] || a[1] - b[1])
    .forEach(([, i]) => { if (rest > 0 && w[i]! > 0) { out[i]!++; rest--; } });
  return out;
}
const clock = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
function secsDelta(cur: number, prev: number): Delta {
  const d = Math.round(cur / 1000) - Math.round(prev / 1000);
  if (!d) return ['flat', 'Flat'];
  const a = Math.abs(d), t = a >= 60 ? `${Math.floor(a / 60)}m ${a % 60}s` : `${a}s`;
  return [d > 0 ? 'up' : 'down', (d > 0 ? 'Up ' : 'Down ') + t];
}
const rate1 = (a: number, b: number) => b ? Math.round(a / b * 1000) / 10 : 0;
const pct0 = (a: number, b: number) => b ? Math.round(a / b * 100) : 0;

// ---------- Dates (YYYY-MM-DD strings, calendar days in the site's time zone) ----------
const DAY_MS = 86_400_000;
const toDay = (s: string) => Date.parse(s + 'T00:00:00Z');
const ofDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => ofDay(toDay(s) + n * DAY_MS);
export const daysBetween = (a: string, b: string) => Math.round((toDay(b) - toDay(a)) / DAY_MS);
export function localDate(now: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
const validDay = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && ofDay(toDay(s)) === s;
const shortDay = (s: string) => `${MONTHS[+s.slice(5, 7) - 1]} ${+s.slice(8, 10)}`;

/** For /status: whether ANALYTICS_TIMEZONE is set to a real zone, and the zone days are counted in. Never throws. */
export function timezoneStatus(env: Env): { ok: boolean; zone: string; detail: string } {
  const set = String(env.ANALYTICS_TIMEZONE || '').trim();
  if (!set) return { ok: false, zone: DEFAULT_TZ, detail: `Not set. Days are counted in ${DEFAULT_TZ} until ANALYTICS_TIMEZONE is set.` };
  try { new Intl.DateTimeFormat('en-US', { timeZone: set }); } catch { return { ok: false, zone: DEFAULT_TZ, detail: 'ANALYTICS_TIMEZONE is not a valid IANA time zone, such as America/Chicago. The data pages will not load until it is fixed.' }; }
  return { ok: true, zone: set, detail: `Days are counted in ${set}.` };
}

/** The lead kinds a site counts as leads. Every kind is still recorded; the others show as clicks, not leads. */
export const LEAD_KINDS = ['form', 'call', 'email'] as const;
export type LeadKind = typeof LEAD_KINDS[number];
/** ANALYTICS_LEAD_KINDS, for example "form" or "form,call". Plurals are read as singular and unknown words are ignored.
 *  Unset, or with no kind in it, all three count. */
export function leadKinds(env: Env): LeadKind[] {
  const words = new Set(String(env.ANALYTICS_LEAD_KINDS ?? '').toLowerCase().split(/[,;\s]+/).map(x => x.replace(/s$/, '')));
  const out = LEAD_KINDS.filter(k => words.has(k));
  return out.length ? out : [...LEAD_KINDS];
}

export function timezone(env: Env): string {
  const tz = env.ANALYTICS_TIMEZONE || DEFAULT_TZ;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { throw new ConfigError('ANALYTICS_TIMEZONE is not a valid IANA time zone.'); }
  return tz;
}

export interface Window { p: number; from: string; to: string; prevFrom: string; prevTo: string; today: string; yesterday: string }
/** Reads p or from/to. Returns the window or a plain reason it was refused. */
export function windowOf(url: URL, now: Date, tz: string): Window | string {
  const today = localDate(now, tz), yesterday = addDays(today, -1);
  const f = url.searchParams.get('from'), t = url.searchParams.get('to');
  let from: string, to: string;
  if (f !== null || t !== null) {
    if (!validDay(f) || !validDay(t)) return 'Use from and to as YYYY-MM-DD.';
    if (f > t) return 'from must be on or before to.';
    if (t > today) return 'to cannot be in the future.';
    from = f; to = t;
    if (daysBetween(from, to) + 1 > 365) return 'Pick 365 days or fewer.';
  } else {
    const raw = url.searchParams.get('p');
    const p = raw === null || raw === '' ? 28 : Number(raw);
    if (!Number.isInteger(p) || p < 1 || p > 365) return 'p must be a whole number of days from 1 to 365.';
    to = yesterday; from = addDays(to, -(p - 1));
  }
  const p = daysBetween(from, to) + 1;
  const prevTo = addDays(from, -1), prevFrom = addDays(prevTo, -(p - 1));
  return { p, from, to, prevFrom, prevTo, today, yesterday };
}

// ---------- SQL. Parameters: $1 env, $2 first day, $3 last day, $4 time zone, $5 include internal traffic, $6 counted lead kinds. ----------
// Internal traffic (the team's and the client's own visits) is left out unless $5 is true.
// A mailto link with no address before the "?" (mailto:?subject=...) shares the page; it never reached the business,
// so it is not an email lead and is left out of every read, including rows stored before the tracker skipped them.
// A lead someone removed in the dashboard (a_lead_removals) is left out the same way, until it is restored.
export const DAYS = `ts >= (($2::date)::timestamp AT TIME ZONE $4::text)
    AND ts < ((($3::date) + 1)::timestamp AT TIME ZONE $4::text)`;
export const WINDOW = `env = $1::text AND NOT is_test AND (NOT is_internal OR $5::bool)
    AND ${DAYS}
    AND NOT (type = 'lead' AND lead_kind = 'email' AND btrim(split_part(coalesce(lead_target, ''), '?', 1)) = '')
    AND NOT (type = 'lead' AND id IN (SELECT event_id FROM a_lead_removals))`;
// The removed leads in the window, newest first, so they can be restored. $1 env, $2 to $4 as above, $5 internal.
const REMOVED_SQL = `SELECT e.id, to_char(e.ts AT TIME ZONE $4::text, 'YYYY-MM-DD HH24:MI') AS local, e.path, e.lead_kind,
    r.removed_by, to_char(r.removed_at AT TIME ZONE $4::text, 'YYYY-MM-DD HH24:MI') AS removed_local, r.note
  FROM a_lead_removals r JOIN a_events e ON e.id = r.event_id
  WHERE e.env = $1::text AND NOT e.is_test AND (NOT e.is_internal OR $5::bool) AND e.type = 'lead' AND ${DAYS.replace(/\bts\b/g, 'e.ts')}
  ORDER BY e.ts DESC, e.id DESC LIMIT 200`;

const AGG = (inner: string) => `(SELECT coalesce(json_agg(t), '[]'::json) FROM (${inner}) t)`;

export const WINDOW_SQL = `
WITH ev AS (
  SELECT id, ts, visitor, session, type, path, referrer_host, utm_source, utm_medium, utm_campaign, utm_term,
         channel, device, browser, country, lead_kind, lead_target, engaged_ms,
         ((ts AT TIME ZONE $4::text)::date - $2::date) AS d
  FROM a_events WHERE ${WINDOW}
),
ss AS (
  SELECT session,
    (array_agg(d ORDER BY ts, id))[1] AS d,
    (array_agg(channel ORDER BY ts, id))[1] AS channel,
    (array_agg(referrer_host ORDER BY ts, id))[1] AS referrer_host,
    (array_agg(utm_source ORDER BY ts, id))[1] AS utm_source,
    (array_agg(path ORDER BY ts, id) FILTER (WHERE type = 'pageview'))[1] AS entry,
    (array_agg(path ORDER BY ts DESC, id DESC) FILTER (WHERE type = 'pageview'))[1] AS exit,
    count(*) FILTER (WHERE type = 'pageview') AS pv,
    coalesce(sum(engaged_ms) FILTER (WHERE type = 'engage'), 0) AS ems,
    bool_or(type = 'lead') AS lead
  FROM ev GROUP BY session
),
se AS (SELECT *, (pv >= 2 OR ems >= 10000 OR lead) AS engaged FROM ss),
fv AS (
  SELECT DISTINCT ON (visitor) visitor, session, d, path, channel, referrer_host, utm_source, utm_medium, utm_campaign, utm_term,
         device, browser, country
  FROM ev ORDER BY visitor, ts, id
),
fvl AS (SELECT fv.*, coalesce(se.entry, fv.path) AS landing FROM fv LEFT JOIN se ON se.session = fv.session),
ld AS (
  SELECT l.id, l.ts, l.d, to_char(l.ts AT TIME ZONE $4::text, 'YYYY-MM-DD HH24:MI') AS local, l.path, l.lead_kind, l.lead_target, l.device,
         a.channel, a.referrer_host, a.utm_source, a.utm_medium, a.utm_campaign, a.utm_term, coalesce(s.entry, l.path) AS landing
  FROM ev l JOIN fv a ON a.visitor = l.visitor LEFT JOIN se s ON s.session = l.session
  WHERE l.type = 'lead'
)
SELECT json_build_object(
  'src', ${AGG(`SELECT channel, referrer_host, utm_source, utm_medium, utm_campaign, count(*)::int AS n FROM fv GROUP BY 1, 2, 3, 4, 5`)},
  'days', ${AGG(`SELECT d, channel, count(*)::int AS n FROM fv GROUP BY 1, 2`)},
  'devices', ${AGG(`SELECT device AS k, count(*)::int AS n FROM fv GROUP BY 1`)},
  'browsers', ${AGG(`SELECT browser AS k, count(*)::int AS n FROM fv GROUP BY 1`)},
  'countries', ${AGG(`SELECT country AS k, count(*)::int AS n FROM fv WHERE country IS NOT NULL GROUP BY 1`)},
  'aiLand', ${AGG(`SELECT landing AS k, count(*)::int AS n FROM fvl WHERE channel = 'AI answers' GROUP BY 1`)},
  'sessDays', ${AGG(`SELECT d, count(*)::int AS n FROM se GROUP BY 1`)},
  'sessSrc', ${AGG(`SELECT channel, referrer_host, utm_source, count(*)::int AS n, (count(*) FILTER (WHERE engaged))::int AS e, sum(ems)::float8 AS ems FROM se GROUP BY 1, 2, 3`)},
  'pages', ${AGG(`SELECT path, (count(*) FILTER (WHERE type = 'pageview'))::int AS views,
      (count(DISTINCT visitor) FILTER (WHERE type = 'pageview'))::int AS visitors,
      coalesce(sum(engaged_ms) FILTER (WHERE type = 'engage'), 0)::float8 AS ems,
      (count(*) FILTER (WHERE type = 'lead' AND lead_kind = ANY($6::text[])))::int AS leads
    FROM ev WHERE path IS NOT NULL GROUP BY 1`)},
  'entries', ${AGG(`SELECT entry AS k, count(*)::int AS n FROM se WHERE entry IS NOT NULL GROUP BY 1`)},
  'exits', ${AGG(`SELECT exit AS k, count(*)::int AS n FROM se WHERE exit IS NOT NULL GROUP BY 1`)},
  'views', (SELECT count(*)::int FROM ev WHERE type = 'pageview'),
  'newVisitors', (SELECT count(*)::int FROM fv WHERE NOT EXISTS (
      SELECT 1 FROM a_events o WHERE o.env = $1::text AND NOT o.is_test AND (NOT o.is_internal OR $5::bool) AND o.visitor = fv.visitor
        AND o.ts < (($2::date)::timestamp AT TIME ZONE $4::text))),
  'leads', (SELECT coalesce(json_agg(t ORDER BY t.ts DESC, t.id DESC), '[]'::json) FROM ld t)
) AS j`;

interface Src { channel: string | null; referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; n: number }
interface KN { k: string | null; n: number }
interface LeadRow {
  id: number; ts: string; d: number; local: string; path: string | null; lead_kind: string; lead_target: string | null; device: string | null;
  channel: string | null; referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null;
  utm_term: string | null; landing: string | null;
}
interface WindowData {
  src: Src[]; days: Array<{ d: number; channel: string | null; n: number }>; devices: KN[]; browsers: KN[]; countries: KN[]; aiLand: KN[];
  sessDays: Array<{ d: number; n: number }>; sessSrc: Array<{ channel: string | null; referrer_host: string | null; utm_source: string | null; n: number; e: number; ems: number }>;
  pages: Array<{ path: string; views: number; visitors: number; ems: number; leads: number }>; entries: KN[]; exits: KN[];
  views: number; newVisitors: number; leads: LeadRow[];
}

const parseJ = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);

async function windowData(q: Query, envName: string, from: string, to: string, tz: string, internal: boolean, kinds: LeadKind[]): Promise<WindowData> {
  const rows = await q(WINDOW_SQL, [envName, from, to, tz, internal, kinds]);
  return parseJ(rows[0]?.j) as WindowData;
}

export interface FunnelStep { kind: 'page' | 'event'; value: string; match?: 'is' | 'starts'; tgt?: number }
export const stepName = (st: FunnelStep) => st.kind === 'event' ? (EVENT_LABEL[st.value] || st.value)
  : st.value === '*' ? 'Visited the site' : `Viewed ${st.value}${st.match === 'starts' ? ' pages' : ''}`;

/** Visitors who reach each step in order inside the window. Every value is a bound parameter. "Became a lead (any kind)"
 *  means a lead of a kind the site counts. */
export function funnelQuery(steps: FunnelStep[], base: unknown[], kinds: readonly LeadKind[] = LEAD_KINDS): { sql: string; params: unknown[] } {
  const params = [...base];
  const bind = (v: unknown) => { params.push(v); return `$${params.length}::text`; };
  const cond = (st: FunnelStep): string => {
    if (st.kind === 'page') {
      if (st.value === '*') return 'true';
      const p = bind(st.value);
      return st.match === 'starts' ? `e.type = 'pageview' AND left(e.path, length(${p})) = ${p}` : `e.type = 'pageview' AND e.path = ${p}`;
    }
    if (!(st.value in EVENT_KIND)) return 'false';
    const kind = EVENT_KIND[st.value];
    if (kind) return `e.type = 'lead' AND e.lead_kind = ${bind(kind)}`;
    params.push([...kinds]);
    return `e.type = 'lead' AND e.lead_kind = ANY($${params.length}::text[])`;
  };
  const ctes = [`ev AS (SELECT visitor, ts, type, path, lead_kind FROM a_events WHERE ${WINDOW})`];
  steps.forEach((st, i) => {
    ctes.push(i === 0
      ? `s0 AS (SELECT e.visitor, min(e.ts) AS t FROM ev e WHERE ${cond(st)} GROUP BY e.visitor)`
      : `s${i} AS (SELECT e.visitor, min(e.ts) AS t FROM ev e JOIN s${i - 1} p ON p.visitor = e.visitor WHERE ${cond(st)} AND e.ts >= p.t GROUP BY e.visitor)`);
  });
  const sql = `WITH ${ctes.join(',\n')} SELECT json_build_array(${steps.map((_, i) => `(SELECT count(*)::int FROM s${i})`).join(', ')}) AS j`;
  return { sql, params };
}

async function funnels(q: Query, envName: string, w: Window, tz: string, internal: boolean, kinds: LeadKind[]) {
  const defs = await q(`SELECT id, name, steps, target, pinned FROM a_funnels ORDER BY pinned DESC, id`, []);
  return Promise.all(defs.map(async (f: Row) => {
    const steps = (parseJ(f.steps) as FunnelStep[]).slice(0, 6);
    let counts: number[] = steps.map(() => 0);
    if (steps.length) {
      const { sql, params } = funnelQuery(steps, [envName, w.from, w.to, tz, internal], kinds);
      counts = parseJ((await q(sql, params))[0]?.j) as number[];
    }
    return {
      id: String(f.id), name: String(f.name), pinned: !!f.pinned, target: Number(f.target),
      // The saved definition, for the funnel editor. steps below are the counted rows.
      stepDefs: steps,
      steps: steps.map((st, i) => {
        const row: Array<string | number> = [stepName(st), Number(counts[i] || 0)];
        if (i && typeof st.tgt === 'number') row.push(st.tgt);
        return row;
      })
    };
  }));
}

// ---------- Building the Proto.data shape ----------
export interface Attr { channel: string; source: string; medium: string; campaign: string; referrer: string; platform: string | null }
export function attr(r: { channel: string | null; referrer_host: string | null; utm_source: string | null; utm_medium?: string | null; utm_campaign?: string | null }): Attr {
  const channel = r.channel || 'Unassigned';
  return {
    channel,
    source: sourceOf(channel, r),
    medium: mediumOf(channel, r),
    campaign: r.utm_campaign || '',
    referrer: r.referrer_host || '',
    platform: channel === 'AI answers' ? aiPlatform(r) : null
  };
}

function tally<T>(rows: T[], key: (r: T) => string, n: (r: T) => number = () => 1): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) { const k = key(r); if (k) m.set(k, (m.get(k) || 0) + n(r)); }
  return m;
}
const desc = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));

/** 'Oct 20, 3:30 PM' for a local 'YYYY-MM-DD HH24:MI', with the year when it is not endYear. */
export function whenText(local: string, endYear: string): string {
  const [date, time] = local.split(' ') as [string, string];
  const h = +time.slice(0, 2), m = time.slice(3, 5);
  return `${shortDay(date)}${date.slice(0, 4) !== endYear ? ', ' + date.slice(0, 4) : ''}, ${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
}

let regionNames: Intl.DisplayNames | null = null;
const countryName = (cc: string) => {
  try { regionNames = regionNames || new Intl.DisplayNames(['en'], { type: 'region' }); return regionNames.of(cc) || cc; } catch { return cc; }
};

export function build(w: Window, tz: string, cur: WindowData, prev: WindowData, kinds: readonly LeadKind[] = LEAD_KINDS) {
  const p = w.p, unit = p > 60 ? 'week' : 'day', buckets = p > 60 ? Math.ceil(p / 7) : p;
  // d counts days from the window start; the prototype's day counts back from the last day.
  const bucketOf = (d: number) => { const day = p - 1 - d; return p > 60 ? Math.ceil(p / 7) - 1 - Math.floor(day / 7) : p - 1 - day; };
  const series = <T>(rows: T[], d: (r: T) => number, n: (r: T) => number = () => 1) => {
    const out = new Array(buckets).fill(0);
    for (const r of rows) { const b = bucketOf(d(r)); if (b >= 0 && b < buckets) out[b] += n(r); }
    return out as number[];
  };

  // ---- Leads, from lead events only ----
  // Every recorded form submit, phone click and email click (E), and the leads: the ones of a kind this site counts (L).
  // forms, calls and emails always count their own events; total, the log, sources, pages, devices and AI count leads.
  const kindOf: Record<string, LeadKind> = { Form: 'form', Call: 'call', Email: 'email' };
  const leadsOf = (W: WindowData) => W.leads.map(l => ({ ...l, a: attr(l), type: KIND_NAME[l.lead_kind] || 'Form' }));
  const E = leadsOf(cur), EP = leadsOf(prev);
  const counted = (l: { type: string }) => kinds.includes(kindOf[l.type]!);
  const L = E.filter(counted), LP = EP.filter(counted);
  const count = (list: typeof L, t: string) => list.filter(l => l.type === t).length;
  const forms = count(E, 'Form'), calls = count(E, 'Call'), emails = count(E, 'Email');
  const pForms = count(EP, 'Form'), pCalls = count(EP, 'Call'), pEmails = count(EP, 'Email');
  const total = L.length, prevTotal = LP.length;
  const formsByDay = series(E.filter(l => l.type === 'Form'), l => l.d);
  const callsByDay = series(E.filter(l => l.type === 'Call'), l => l.d);
  const emailsByDay = series(E.filter(l => l.type === 'Email'), l => l.d);
  const address = (t: string | null) => (t || '').split('?')[0]!.trim().toLowerCase();
  const callList = E.filter(l => l.type === 'Call'), mailList = E.filter(l => l.type === 'Email');
  const callsPhone = callList.filter(l => l.device === 'Phone').length;

  // ---- Visitors, each under the source of their first event in the window ----
  const visitorsOf = (W: WindowData) => sum(W.src.map(s => s.n));
  const visitors = visitorsOf(cur), prevVisitors = visitorsOf(prev);
  const srcRows = cur.src.map(s => ({ ...s, a: attr(s) }));
  const sessionsOf = (W: WindowData) => sum(W.sessSrc.map(s => s.n));
  const sessions = sessionsOf(cur), prevSessions = sessionsOf(prev);
  const engagedOf = (W: WindowData) => pct0(sum(W.sessSrc.map(s => s.e)), sessionsOf(W));
  const avgMsOf = (W: WindowData) => sessionsOf(W) ? sum(W.sessSrc.map(s => s.ems)) / sessionsOf(W) : 0;
  const engaged = engagedOf(cur), avgMs = avgMsOf(cur);

  const group = (key: (a: Attr) => string) => {
    const v = tally(srcRows, r => key(r.a), r => r.n), l = tally(L, r => key(r.a));
    const names = new Set([...v.keys(), ...l.keys()]);
    return [...names].map(name => [name, v.get(name) || 0, l.get(name) || 0] as [string, number, number])
      .sort((a, b) => b[1] - a[1] || b[2] - a[2] || (a[0] < b[0] ? -1 : 1));
  };
  const sessByChannel = new Map<string, { n: number; e: number }>();
  const sessByPlatform = new Map<string, { n: number; e: number }>();
  for (const s of cur.sessSrc) {
    const a = attr(s);
    const add = (m: Map<string, { n: number; e: number }>, k: string) => { const x = m.get(k) || { n: 0, e: 0 }; x.n += s.n; x.e += s.e; m.set(k, x); };
    add(sessByChannel, a.channel);
    if (a.platform) add(sessByPlatform, a.platform);
  }
  const engagedRate = (m: Map<string, { n: number; e: number }>, k: string) => { const x = m.get(k); return x ? pct0(x.e, x.n) : 0; };

  const entries = new Map(cur.entries.map(r => [r.k || '', r.n])), exits = new Map(cur.exits.map(r => [r.k || '', r.n]));
  const pages = cur.pages.filter(r => r.views > 0 || r.leads > 0)
    .sort((a, b) => b.views - a.views || b.leads - a.leads || (a.path < b.path ? -1 : 1)).slice(0, 100)
    .map(r => [r.path, r.views, r.visitors, clock(r.views ? r.ems / r.views : 0), r.views ? Math.min(100, Math.round((exits.get(r.path) || 0) / r.views * 100)) : 0,
      r.leads, entries.get(r.path) || 0, exits.get(r.path) || 0]);

  const devCount = (W: WindowData) => DEVICES.map(x => W.devices.find(r => r.k === x)?.n || 0);
  const devCur = devCount(cur), devPrev = devCount(prev);
  const devShare = alloc(100, devCur), devShareP = alloc(100, devPrev);

  const browserRows = desc(tally(cur.browsers, r => r.k || 'Other', r => r.n));
  const named = browserRows.filter(([n]) => n !== 'Other').slice(0, 5);
  const otherN = visitors - sum(named.map(r => r[1]));
  const bNames = named.map(r => r[0]).concat(otherN > 0 ? ['Other'] : []);
  const bShares = alloc(100, named.map(r => r[1]).concat(otherN > 0 ? [otherN] : []));

  const newShare = visitors ? alloc(100, [cur.newVisitors, visitors - cur.newVisitors])[0]! : 0;

  // ---- AI answers ----
  const aiVisitsOf = (W: WindowData) => sum(W.src.filter(s => s.channel === 'AI answers').map(s => s.n));
  const aiVisits = aiVisitsOf(cur), pAiVisits = aiVisitsOf(prev);
  const aiLeads = L.filter(l => l.a.channel === 'AI answers').length, pAiLeads = LP.filter(l => l.a.channel === 'AI answers').length;
  const platVisits = tally(srcRows.filter(r => r.a.platform), r => r.a.platform!, r => r.n);
  const platLeads = tally(L.filter(l => l.a.platform), l => l.a.platform!);

  return {
    p, label: `${p} ${p === 1 ? 'day' : 'days'}`, unit, buckets, end: w.to,
    freshness: w.to === w.yesterday ? 'Through yesterday.' : w.to === w.today ? 'Through today so far.' : `Through ${shortDay(w.to)}.`,
    leads: {
      // The kinds this site counts as leads (ANALYTICS_LEAD_KINDS). The others are clicks, outside total.
      kinds: [...kinds],
      total, forms, calls, emails,
      prev: { total: prevTotal, forms: pForms, calls: pCalls, emails: pEmails },
      dTotal: cmp(total, prevTotal, 'both'), dForms: cmp(forms, pForms), dCalls: cmp(calls, pCalls), dEmails: cmp(emails, pEmails),
      byDay: series(L, l => l.d), formsByDay, callsByDay, emailsByDay,
      rate: rate1(total, visitors), ratePrev: rate1(prevTotal, prevVisitors),
      byDevice: DEVICES.map(x => [x, L.filter(l => l.device === x).length]),
      // Every lead in the period, newest first. source, channel, medium, campaign and keyword are the visitor's
      // attribution (their first event in the period); landing is the first page of the lead's own visit.
      log: L.map(l => {
        const [date, time] = l.local.split(' ') as [string, string];
        return {
          id: String(l.id), when: whenText(l.local, w.to.slice(0, 4)), t: Date.parse(l.ts), day: p - 1 - l.d, hour: +time.slice(0, 2), min: +time.slice(3, 5),
          date, type: l.type, page: l.path || '', source: l.a.source, channel: l.a.channel, medium: l.a.medium, campaign: l.a.campaign,
          keyword: l.utm_term || '', device: l.device || '', landing: l.landing || l.path || '', address: l.type === 'Email' ? address(l.lead_target) : ''
        };
      }),
      callsByHour: Array.from({ length: 24 }, (_, h) => callList.filter(l => +l.local.slice(11, 13) === h).length),
      callPages: desc(tally(callList, l => l.path || '')),
      callsFromPhones: calls ? Math.round(callsPhone / calls * 100) : 0, callsPhone,
      emailAddresses: desc(tally(mailList, l => address(l.lead_target) || '(no address)')),
      emailPages: desc(tally(mailList, l => l.path || ''))
    },
    traffic: {
      visitors, prevVisitors, sessions, views: cur.views, engaged, avgTime: clock(avgMs), newShare,
      dVisitors: cmp(visitors, prevVisitors, 'pct'), dSessions: cmp(sessions, prevSessions, 'pct'),
      dEngaged: pts(engaged, engagedOf(prev)), dAvgTime: secsDelta(avgMs, avgMsOf(prev)),
      byDay: series(cur.days, r => r.d, r => r.n), sessionsByDay: series(cur.sessDays, r => r.d, r => r.n),
      channels: group(a => a.channel).map(([name, v, l]) => [name, v, engagedRate(sessByChannel, name), l]),
      sources: group(a => a.source),
      mediums: group(a => a.medium),
      campaigns: group(a => a.campaign),
      referrers: group(a => a.referrer),
      // page, views, visitors, avg time, exit rate %, leads, entries, exits
      pages,
      devices: DEVICES.map((x, i) => [x, devShare[i], pts(devShare[i]!, devShareP[i]!)]),
      deviceVisitors: DEVICES.map((x, i) => [x, devCur[i]]),
      countries: desc(tally(cur.countries, r => r.k || '', r => r.n)).slice(0, 10).map(([cc, n]) => [countryName(cc), n]),
      newVsReturning: [['New', newShare], ['Returning', visitors ? 100 - newShare : 0]],
      browsers: bNames.map((n, i) => [n, bShares[i]])
    },
    ai: {
      visits: aiVisits, leads: aiLeads,
      dVisits: cmp(aiVisits, pAiVisits), dLeads: cmp(aiLeads, pAiLeads),
      byDay: series(cur.days.filter(r => r.channel === 'AI answers'), r => r.d, r => r.n),
      // platform, visits, engaged rate %, leads
      platforms: AI_NAMES.map(name => [name, platVisits.get(name) || 0, engagedRate(sessByPlatform, name), platLeads.get(name) || 0]),
      landings: desc(tally(cur.aiLand, r => r.k || '', r => r.n))
    }
  };
}

export async function data(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    if (!(await sessionEmail(request, env))) return signedOut();
    const url = new URL(request.url), tz = timezone(env), now = nowOf(env);
    const envParam = url.searchParams.get('env') || 'production';
    if (!['production', 'preview', 'development'].includes(envParam)) return json({ error: 'env must be production or preview.' }, 400);
    const w = windowOf(url, now, tz);
    if (typeof w === 'string') return json({ error: w }, 400);
    // ?internal=1 counts the team's and the client's own visits too. Off by default.
    const internal = url.searchParams.get('internal') === '1';
    const q = db(env), kinds = leadKinds(env);
    const [cur, prev, fun, last, hidden, removed, entries] = await Promise.all([
      windowData(q, envParam, w.from, w.to, tz, internal, kinds),
      windowData(q, envParam, w.prevFrom, w.prevTo, tz, internal, kinds),
      funnels(q, envParam, w, tz, internal, kinds),
      q(`SELECT max(ts) AS t FROM a_events WHERE env = $1::text AND NOT is_test`, [envParam]),
      q(`SELECT count(DISTINCT visitor)::int AS visitors, (count(*) FILTER (WHERE type = 'lead' AND lead_kind = ANY($5::text[])))::int AS leads
         FROM a_events WHERE ${WINDOW.replace('(NOT is_internal OR $5::bool)', 'is_internal')}`, [envParam, w.from, w.to, tz, kinds]),
      q(REMOVED_SQL, [envParam, w.from, w.to, tz, internal]),
      entriesForLeads(q, envParam, w, tz, now)
    ]);
    const d = build(w, tz, cur, prev, kinds);
    const year = w.to.slice(0, 4);
    // Who sent the form, on the leads a form entry belongs to (lead-entries.ts). The other leads have no entry key.
    const named = <T extends { id: string }>(l: T) => { const entry = entries.byLead.get(l.id); return entry ? { ...l, entry } : l; };
    // Leads removed in the dashboard, with who removed them, so the lead log can restore them.
    const removedLeads = removed.map(r => ({
      id: String(r.id), when: whenText(String(r.local), year), type: KIND_NAME[String(r.lead_kind)] || 'Form', page: String(r.path || ''),
      removedBy: String(r.removed_by), removedWhen: whenText(String(r.removed_local), year), note: r.note ? String(r.note) : ''
    }));
    const lastT = last[0]?.t;
    const host = [...requestHosts(request)][0] || '';
    const site = { name: env.site?.name || env.site?.domain || host, domain: env.site?.domain || host, timezone: tz, ...(env.site?.color ? { color: env.site.color } : {}) };
    return json({
      ...d,
      leads: { ...d.leads, log: d.leads.log.map(named), removed: removedLeads.map(named), entries: entries.any, entryCleanup: entries.cleanup },
      traffic: { ...d.traffic, funnels: fun },
      settings: { site },
      meta: {
        live: true, env: envParam, from: w.from, to: w.to, prevFrom: w.prevFrom, prevTo: w.prevTo,
        lastEventAt: lastT ? new Date(lastT as string).toISOString() : null, unit: d.unit, buckets: d.buckets,
        // Internal visitors and leads in this period, whether or not they are counted above.
        internal: { included: internal, visitors: Number(hidden[0]?.visitors || 0), leads: Number(hidden[0]?.leads || 0) }
      }
    });
  });
}

export default data;
