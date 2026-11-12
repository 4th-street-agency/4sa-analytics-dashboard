// Heatmaps: where people click on a page and how far down they scroll, from the tracker's heat beacons (collect.ts
// stores them in a_heat_clicks and a_heat_scroll). One route, /admin/api/heatmaps, through the catch-all (router.ts):
//   GET ?p=28 | ?from=YYYY-MM-DD&to=YYYY-MM-DD, &path=/page, &device=desktop|tablet|mobile, &env=production|preview
//     signed in. 200 Heat (see heatmaps below). 400 with a plain reason for a bad window, device, env or path. 401 signed
//     out, 405 not GET, 503 before the migration.
// The window is the dashboard's (data.ts windowOf): whole days in the site's time zone. Production only unless ?env=,
// and test and internal traffic are always left out.
//   pages     every path with clicks in the window (all devices), most clicks first, then by path, at most PAGES_MAX
//   path      the asked path (no query, no fragment, no trailing slash), else the first page, else null
//   clicks    the asked device's clicks on that path, grouped by selector and place inside the element (rx, ry to 2
//             places), with x, y and h the group's average page position for drawing when the selector no longer
//             matches. Form field clicks (rx null) keep only the element, so they group by selector, x to 2 places and
//             y to 10 px. Most clicked first, at most CLICKS_MAX groups. fields counts the form field clicks.
//   elements  the top ELEMENTS_MAX selectors with their share of all the page's clicks (3 places)
//   scroll    views: pageviews with a scroll depth; bands: how many reached 25, 50, 75 and 100 percent, and the share
//   fallback  always 0 here; the admin page counts the clicks it had to place by page position
// Retention: the heat-retention job (daily) deletes rows older than ANALYTICS_HEAT_DAYS (1 to 365, default 90) from
// both tables, RETENTION_BATCH rows a statement, until a batch is short or the run's time is up.
import { timezone, windowOf } from './data.ts';
import { registerJob, type Job, type JobContext } from './jobs.ts';
import { db, guard, json, nowOf, sessionEmail, signedOut, text, type Env, type Query } from './shared.ts';

export const PAGES_MAX = 200;
export const CLICKS_MAX = 3000;
export const ELEMENTS_MAX = 20;
export const DEFAULT_HEAT_DAYS = 90;
export const RETENTION_BATCH = 5000;
export const DEVICES = ['desktop', 'tablet', 'mobile'] as const;
export const BANDS = [25, 50, 75, 100] as const;
const ENVS = ['production', 'preview', 'development'];
const PATH_MAX = 2000;

const MIGRATE = 'Heatmaps need the database migration. Run it (INSTALL.md step 3), then reload.';
const NOT_MIGRATED = (err: unknown) => {
  const code = !!err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
  return code === '42P01' || code === '42703';
};
const refuse = (status: number, message: string) => json({ ok: false, message }, status);
const num = (v: unknown) => Number(v) || 0;
const nul = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** ANALYTICS_HEAT_DAYS: how many days heat rows are kept, a whole number from 1 to 365. Anything else is 90. */
export function heatDays(env: Env): number {
  const raw = String(env.ANALYTICS_HEAT_DAYS ?? '').trim();
  if (!/^\d+$/.test(raw)) return DEFAULT_HEAT_DAYS;
  const n = Number(raw);
  return n >= 1 && n <= 365 ? n : DEFAULT_HEAT_DAYS;
}

/** The page a path names: no query string, no fragment, no trailing slash (except "/"). Null when it is not a path. */
export function cleanHeatPath(raw: string): string | null {
  let p = raw.split('#')[0]!.split('?')[0]!.trim();
  if (!p.startsWith('/') || p.startsWith('//') || p.length > PATH_MAX) return null;
  if (p.length > 1) p = p.replace(/\/+$/, '') || '/';
  return p;
}

// Parameters: $1 env, $2 first day, $3 last day, $4 time zone. Whole days in the site's time zone, as data.ts counts them.
const WINDOW = `env = $1::text AND NOT is_test AND NOT is_internal
    AND ts >= (($2::date)::timestamp AT TIME ZONE $4::text)
    AND ts < ((($3::date) + 1)::timestamp AT TIME ZONE $4::text)`;
// $5 path, $6 device.
const PAGE = `${WINDOW} AND path = $5::text AND device = $6::text`;

const PAGES_SQL = `SELECT path, count(*)::int AS n FROM a_heat_clicks WHERE ${WINDOW}
  GROUP BY path ORDER BY n DESC, path LIMIT ${PAGES_MAX}`;
// Element clicks group by the place inside the element; form field clicks (rx null) by the page position.
const CLICKS_SQL = `WITH c AS (
    SELECT selector AS s,
      CASE WHEN rx IS NULL THEN NULL ELSE round(rx::numeric, 2) END AS rx,
      CASE WHEN rx IS NULL THEN NULL ELSE round(ry::numeric, 2) END AS ry,
      CASE WHEN rx IS NULL THEN round(px::numeric, 2) END AS fx,
      CASE WHEN rx IS NULL THEN (round(py / 10.0) * 10)::int END AS fy,
      px, py, doc_h
    FROM a_heat_clicks WHERE ${PAGE})
  SELECT s, rx, ry, coalesce(fx, round(avg(px)::numeric, 3)) AS x, coalesce(fy, round(avg(py))::int) AS y, round(avg(doc_h))::int AS h, count(*)::int AS n
  FROM c GROUP BY s, rx, ry, fx, fy
  ORDER BY n DESC, s, rx NULLS LAST, ry NULLS LAST, fx NULLS LAST, fy NULLS LAST LIMIT ${CLICKS_MAX}`;
const TOTALS_SQL = `SELECT count(*)::int AS total, (count(*) FILTER (WHERE rx IS NULL))::int AS fields FROM a_heat_clicks WHERE ${PAGE}`;
const ELEMENTS_SQL = `SELECT selector AS s, count(*)::int AS n FROM a_heat_clicks WHERE ${PAGE}
  GROUP BY selector ORDER BY n DESC, selector LIMIT ${ELEMENTS_MAX}`;
const SCROLL_SQL = `SELECT count(*)::int AS views, ${BANDS.map(b => `(count(*) FILTER (WHERE depth >= ${b}))::int AS b${b}`).join(', ')}
  FROM a_heat_scroll WHERE ${PAGE}`;

export interface HeatClick { s: string; rx: number | null; ry: number | null; x: number; y: number; h: number; n: number }
export interface Heat {
  ok: true; from: string; to: string; device: typeof DEVICES[number];
  pages: Array<{ path: string; clicks: number }>; path: string | null; total: number; fallback: 0; fields: number;
  clicks: HeatClick[]; elements: Array<{ s: string; count: number; share: number }>;
  scroll: { views: number; bands: Array<{ pct: number; reached: number; share: number }> };
  retentionDays: number;
}

export async function readHeat(q: Query, env: Env, envName: string, from: string, to: string, tz: string, device: typeof DEVICES[number], asked: string | null): Promise<Heat> {
  const base = [envName, from, to, tz];
  const pages = (await q(PAGES_SQL, base)).map(r => ({ path: String(r.path), clicks: num(r.n) }));
  const path = asked ?? pages[0]?.path ?? null;
  const empty = { views: 0, bands: BANDS.map(pct => ({ pct, reached: 0, share: 0 })) };
  const out: Heat = { ok: true, from, to, device, pages, path, total: 0, fallback: 0, fields: 0, clicks: [], elements: [], scroll: empty, retentionDays: heatDays(env) };
  if (path === null) return out;
  const params = [...base, path, device];
  const [clicks, totals, elements, scroll] = await Promise.all([q(CLICKS_SQL, params), q(TOTALS_SQL, params), q(ELEMENTS_SQL, params), q(SCROLL_SQL, params)]);
  out.total = num(totals[0]?.total);
  out.fields = num(totals[0]?.fields);
  out.clicks = clicks.map(r => ({ s: String(r.s), rx: nul(r.rx), ry: nul(r.ry), x: num(r.x), y: num(r.y), h: num(r.h), n: num(r.n) }));
  out.elements = elements.map(r => ({ s: String(r.s), count: num(r.n), share: out.total ? r3(num(r.n) / out.total) : 0 }));
  const views = num(scroll[0]?.views);
  out.scroll = { views, bands: BANDS.map(pct => { const reached = num(scroll[0]?.[`b${pct}`]); return { pct, reached, share: views ? r3(reached / views) : 0 }; }) };
  return out;
}

export async function heatmaps(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    if (!(await sessionEmail(request, env))) return signedOut();
    const url = new URL(request.url), tz = timezone(env);
    const envName = url.searchParams.get('env') || 'production';
    if (!ENVS.includes(envName)) return refuse(400, 'env must be production or preview.');
    const device = (url.searchParams.get('device') || 'desktop') as typeof DEVICES[number];
    if (!DEVICES.includes(device)) return refuse(400, 'device must be desktop, tablet or mobile.');
    const w = windowOf(url, nowOf(env), tz);
    if (typeof w === 'string') return refuse(400, w);
    const rawPath = url.searchParams.get('path');
    let asked: string | null = null;
    if (rawPath) {
      asked = cleanHeatPath(rawPath);
      if (asked === null) return refuse(400, 'path must be a page path that starts with /, such as /services.');
    }
    try {
      return json(await readHeat(db(env), env, envName, w.from, w.to, tz, device, asked));
    } catch (err) {
      if (NOT_MIGRATED(err)) return refuse(503, MIGRATE);
      throw err;
    }
  });
}

// ---------- Retention ----------

async function purge(q: Query, table: 'a_heat_clicks' | 'a_heat_scroll', cutoff: string, deadline: number): Promise<{ removed: number; more: boolean }> {
  let removed = 0;
  for (;;) {
    const rows = await q(
      `DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM ${table} WHERE ts < $1::timestamptz LIMIT ${RETENTION_BATCH}) RETURNING 1 AS x`,
      [cutoff]
    );
    removed += rows.length;
    if (rows.length < RETENTION_BATCH) return { removed, more: false };
    if (Date.now() >= deadline) return { removed, more: true };
  }
}

export const heatRetentionJob: Job = {
  id: 'heat-retention',
  every: 'daily',
  enabled: () => true,
  async run({ q, env, deadline }: JobContext) {
    const days = heatDays(env);
    const cutoff = new Date(nowOf(env).getTime() - days * 86_400_000).toISOString();
    try {
      const c = await purge(q, 'a_heat_clicks', cutoff, deadline);
      if (c.more) return { more: true, note: `Removed ${c.removed} clicks older than ${days} days so far. More to remove.` };
      const s = await purge(q, 'a_heat_scroll', cutoff, deadline);
      return { more: s.more, note: `Removed ${c.removed} clicks and ${s.removed} scroll rows older than ${days} days.${s.more ? ' More to remove.' : ''}` };
    } catch (err) {
      if (NOT_MIGRATED(err)) return { more: false, note: 'Waiting for the database migration (INSTALL.md step 3).' };
      throw err;
    }
  }
};
registerJob(heatRetentionJob);
