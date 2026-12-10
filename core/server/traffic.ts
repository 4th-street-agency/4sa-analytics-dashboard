// Traffic and leads for the agent tools get_traffic and list_leads: visitors, sessions, pageviews, calls, form sends and
// email clicks for a window, as a total or by day, page or source, and the leads themselves.
//
// Every query is built on WINDOW from data.ts, so the exclusions match the dashboard: test events, internal traffic,
// removed leads and mailto:? share clicks are left out. Internal traffic is never included here.
// Attribution matches the dashboard too: each visitor counts once, under the source of their first event in the window,
// and their sessions, pageviews and leads are credited to that source.
// No answer carries a visitor id, a session id, an IP or a user agent.
import { addDays, attr, WINDOW, type LeadKind, type Window } from './data.ts';
import type { Query } from './shared.ts';

export type Match = 'is' | 'starts';
export type By = 'total' | 'day' | 'page' | 'source';
export interface Counts { visitors: number; sessions: number; pageviews: number; calls: number; forms: number; emails: number; leads: number; conversions?: number }
export interface TrafficQuery {
  env: string; w: Window; tz: string; kinds: readonly LeadKind[];
  path?: string; match?: Match; conversionPath?: string; conversionMatch?: Match;
}
/** A row: the counts plus its key. day for by day, path for by page, channel, source, medium and campaign for by source. */
export type TrafficRow = Counts & { day?: string; path?: string; channel?: string; source?: string; medium?: string; campaign?: string };

const MAX_ROWS = 100;
const SRC = ['channel', 'referrer_host', 'utm_source', 'utm_medium', 'utm_campaign'] as const;
// The dashboard reads any kind it does not know as a form, so this does too.
const KIND = `CASE WHEN lead_kind IN ('call', 'email') THEN lead_kind ELSE 'form' END`;
const AGG = (inner: string) => `(SELECT coalesce(json_agg(t), '[]'::json) FROM (${inner}) t)`;
const parseJ = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);

/** Parameters follow WINDOW: $1 env, $2 first day, $3 last day, $4 time zone, $5 internal (always false). */
function binder(t: TrafficQuery, from: string, to: string) {
  const params: unknown[] = [t.env, from, to, t.tz, false];
  const bind = (v: unknown, type = 'text') => { params.push(v); return `$${params.length}::${type}`; };
  // A page match on a bound value. In a starts match, % and _ are plain characters, not wildcards.
  const match = (col: string, path: string, how: Match = 'is') => how === 'starts'
    ? `${col} LIKE ${bind(path.replace(/[\\%_]/g, '\\$&') + '%')} ESCAPE '\\'`
    : `${col} = ${bind(path)}`;
  return { params, bind, match };
}

type Raw = Record<string, unknown>;
interface Parts { visitors: Raw[]; sessions: Raw[]; pageviews: Raw[]; leads: Raw[]; conversions: Raw[] }

/** One window, grouped by the key of by. Returns the raw groups; merge() turns them into counts. */
async function groups(q: Query, t: TrafficQuery, by: By, from: string, to: string): Promise<Parts> {
  const { params, bind, match } = binder(t, from, to);
  const kinds = bind([...t.kinds], 'text[]');
  const onPath = (col: string) => t.path === undefined ? 'true' : match(col, t.path, t.match);
  const onConv = (col: string) => t.conversionPath === undefined ? 'false' : match(col, t.conversionPath, t.conversionMatch);
  // The key of each group. By source it is the visitor's first event (f), grouped in SQL and named by attr() below.
  const key = (day: string, page: string) => by === 'source' ? SRC.map(c => `f.${c}`).join(', ')
    : by === 'day' ? `${day} AS k` : by === 'page' ? `${page} AS k` : `'' AS k`;
  const grp = by === 'source' ? '1, 2, 3, 4, 5' : '1';
  const f = by === 'source' ? 'JOIN fv f ON f.visitor = x.visitor' : '';
  const sql = `
WITH ev AS (
  SELECT id, ts, visitor, session, type, path, ${SRC.join(', ')}, ${KIND} AS kind,
         ((ts AT TIME ZONE $4::text)::date - $2::date) AS d
  FROM a_events WHERE ${WINDOW}
),
fv AS (SELECT DISTINCT ON (visitor) visitor, session, d, path, ${SRC.join(', ')} FROM ev ORDER BY visitor, ts, id),
se AS (SELECT session, (array_agg(path ORDER BY ts, id) FILTER (WHERE type = 'pageview'))[1] AS entry FROM ev GROUP BY session),
vis AS (
  SELECT fv.*, coalesce(se.entry, fv.path) AS landing FROM fv LEFT JOIN se ON se.session = fv.session
  WHERE ${t.path === undefined ? 'true' : `EXISTS (SELECT 1 FROM ev m WHERE m.visitor = fv.visitor AND m.type = 'pageview' AND ${onPath('m.path')})`}
),
pv AS (SELECT visitor, session, d, path FROM ev WHERE type = 'pageview' AND ${onPath('path')}),
sx AS (
  SELECT session, min(visitor) AS visitor, min(d) AS d FROM ev
  ${t.path === undefined ? '' : 'WHERE session IN (SELECT session FROM pv)'} GROUP BY session
),
ld AS (SELECT visitor, d, path, kind FROM ev WHERE type = 'lead' AND ${onPath('path')}),
cv AS (SELECT visitor, min(d) AS d FROM ev WHERE type = 'pageview' AND ${onConv('path')} GROUP BY visitor)
SELECT json_build_object(
  'visitors', ${AGG(by === 'page'
    ? `SELECT x.path AS k, count(DISTINCT x.visitor)::int AS n FROM pv x GROUP BY 1`
    : `SELECT ${key('x.d', '')}, count(*)::int AS n FROM vis x ${f} GROUP BY ${grp}`)},
  'sessions', ${AGG(by === 'page'
    ? `SELECT x.path AS k, count(DISTINCT x.session)::int AS n FROM pv x GROUP BY 1`
    : `SELECT ${key('x.d', '')}, count(*)::int AS n FROM sx x ${f} GROUP BY ${grp}`)},
  'pageviews', ${AGG(`SELECT ${key('x.d', 'x.path')}, count(*)::int AS n FROM pv x ${f} GROUP BY ${grp}`)},
  'leads', ${AGG(`SELECT ${key('x.d', 'x.path')},
      (count(*) FILTER (WHERE x.kind = 'call'))::int AS calls, (count(*) FILTER (WHERE x.kind = 'form'))::int AS forms,
      (count(*) FILTER (WHERE x.kind = 'email'))::int AS emails, (count(*) FILTER (WHERE x.kind = ANY(${kinds})))::int AS leads
    FROM ld x ${f} GROUP BY ${grp}`)},
  'conversions', ${t.conversionPath === undefined ? `'[]'::json`
    : AGG(`SELECT ${key('c.d', 'x.landing')}, count(*)::int AS n FROM vis x JOIN cv c ON c.visitor = x.visitor ${f} GROUP BY ${grp}`)}
) AS j`;
  const rows = await q(sql, params);
  return parseJ(rows[0]?.j) as Parts;
}

const zero = (conv: boolean): Counts => ({ visitors: 0, sessions: 0, pageviews: 0, calls: 0, forms: 0, emails: 0, leads: 0, ...(conv ? { conversions: 0 } : {}) });
const SEP = '\u0001';

/** Folds the groups into counts per key. By source the key is channel, source, medium and campaign from attr(). */
function merge(p: Parts, by: By, conv: boolean): Map<string, Counts> {
  const out = new Map<string, Counts>();
  const keyOf = (r: Raw) => {
    if (by !== 'source') return String(r.k ?? '');
    const a = attr(r as { channel: string | null; referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null });
    return [a.channel, a.source, a.medium, a.campaign].join(SEP);
  };
  const at = (r: Raw) => { const k = keyOf(r); let c = out.get(k); if (!c) out.set(k, c = zero(conv)); return c; };
  for (const r of p.visitors) at(r).visitors += Number(r.n);
  for (const r of p.sessions) at(r).sessions += Number(r.n);
  for (const r of p.pageviews) at(r).pageviews += Number(r.n);
  for (const r of p.leads) {
    const c = at(r);
    c.calls += Number(r.calls); c.forms += Number(r.forms); c.emails += Number(r.emails); c.leads += Number(r.leads);
  }
  if (conv) for (const r of p.conversions) at(r).conversions! += Number(r.n);
  return out;
}

const totalOf = (m: Map<string, Counts>, conv: boolean) => m.get('') ?? zero(conv);

/** Visitors, sessions, pageviews and leads for the window and the one before it, as a total or by day, page or source.
 *  With path, only visitors who viewed a matching page count, with pageviews, sessions and leads on matching pages.
 *  With conversionPath, conversions counts the visitors with a pageview on that page in the window, credited to their
 *  source by source and to their landing page by page. */
export async function getTraffic(q: Query, t: TrafficQuery, by: By): Promise<{
  window: { from: string; to: string; prevFrom: string; prevTo: string }; totals: Counts; previous: Counts; rows: TrafficRow[];
}> {
  const { w } = t, conv = t.conversionPath !== undefined;
  const [cur, prev, split] = await Promise.all([
    groups(q, t, 'total', w.from, w.to),
    groups(q, t, 'total', w.prevFrom, w.prevTo),
    by === 'total' ? null : groups(q, t, by, w.from, w.to)
  ]);
  const totals = totalOf(merge(cur, 'total', conv), conv), previous = totalOf(merge(prev, 'total', conv), conv);
  let rows: TrafficRow[] = [];
  if (split) {
    const m = merge(split, by, conv);
    if (by === 'day') {
      // Every local day of the window, oldest first, with zeros for a day with nothing.
      rows = Array.from({ length: w.p }, (_, i) => ({ day: addDays(w.from, i), ...(m.get(String(i)) ?? zero(conv)) }));
    } else {
      rows = [...m.entries()]
        .sort((a, b) => b[1].visitors - a[1].visitors || b[1].leads - a[1].leads || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .slice(0, MAX_ROWS)
        .map(([k, c]) => {
          if (by === 'page') return { path: k, ...c };
          const [channel, source, medium, campaign] = k.split(SEP) as [string, string, string, string];
          return { channel, source, medium, campaign, ...c };
        });
    }
  }
  return { window: { from: w.from, to: w.to, prevFrom: w.prevFrom, prevTo: w.prevTo }, totals, previous, rows };
}

export interface Lead {
  at: string; kind: string; counted: boolean; page: string; landing: string; channel: string; source: string; medium: string;
  campaign: string; keyword: string; device: string; target: string;
}

/** Every lead in the window, newest first, up to limit. counted says whether the site counts that kind as a lead.
 *  source, channel, medium, campaign and keyword are the visitor's first event in the window; landing is the first
 *  page of the lead's own visit. The target is the number, the address (without ?subject) or the form's name. */
export async function listLeads(q: Query, t: TrafficQuery, kind: 'call' | 'form' | 'email' | undefined, limit: number): Promise<{
  count: number; cut: boolean; leads: Lead[];
}> {
  const { params, bind, match } = binder(t, t.w.from, t.w.to);
  const where = [`l.type = 'lead'`];
  if (kind) where.push(`l.kind = ${bind(kind)}`);
  if (t.path !== undefined) where.push(match('l.path', t.path, t.match));
  const lim = bind(Math.max(0, Math.floor(limit)), 'int');
  const sql = `
WITH ev AS (
  SELECT id, ts, visitor, session, type, path, device, lead_target, ${SRC.join(', ')}, utm_term, ${KIND} AS kind
  FROM a_events WHERE ${WINDOW}
),
fv AS (SELECT DISTINCT ON (visitor) visitor, ${SRC.join(', ')}, utm_term FROM ev ORDER BY visitor, ts, id),
ld AS (
  SELECT l.id, l.ts, l.session, l.path, l.kind, l.lead_target, l.device, ${SRC.map(c => `f.${c}`).join(', ')}, f.utm_term
  FROM ev l JOIN fv f ON f.visitor = l.visitor WHERE ${where.join(' AND ')}
)
SELECT json_build_object(
  'count', (SELECT count(*)::int FROM ld),
  'leads', (SELECT coalesce(json_agg(t ORDER BY t.ts DESC, t.id DESC), '[]'::json) FROM (
    SELECT l.id, l.ts, to_char(l.ts AT TIME ZONE $4::text, 'YYYY-MM-DD HH24:MI') AS local, l.path, l.kind, l.lead_target, l.device,
      ${SRC.map(c => `l.${c}`).join(', ')}, l.utm_term,
      coalesce((SELECT e.path FROM ev e WHERE e.session = l.session AND e.type = 'pageview' ORDER BY e.ts, e.id LIMIT 1), l.path) AS landing
    FROM ld l ORDER BY l.ts DESC, l.id DESC LIMIT ${lim}) t)
) AS j`;
  const j = parseJ((await q(sql, params))[0]?.j) as { count: number; leads: Raw[] };
  const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  const leads = j.leads.map((r): Lead => {
    const a = attr(r as { channel: string | null; referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null });
    const k = s(r.kind);
    return {
      at: s(r.local), kind: k, counted: (t.kinds as readonly string[]).includes(k), page: s(r.path), landing: s(r.landing),
      channel: a.channel, source: a.source, medium: a.medium, campaign: a.campaign, keyword: s(r.utm_term), device: s(r.device),
      target: k === 'email' ? s(r.lead_target).split('?')[0]!.trim().toLowerCase() : s(r.lead_target)
    };
  });
  return { count: j.count, cut: j.count > leads.length, leads };
}
