// Heatmaps: where people click on a page and how far down they scroll, from the tracker's heat beacons (collect.ts
// stores them in a_heat_clicks and a_heat_scroll). One route, /admin/api/heatmaps, through the catch-all (router.ts):
//   GET ?p=28 | ?from=YYYY-MM-DD&to=YYYY-MM-DD, &path=/page, &device=desktop|tablet|mobile, &env=production|preview,
//     &labels=1 (name the elements from the live page; production only), signed in. 200 Heat (see heatmaps below). 400 with a plain reason for a bad window, device, env or path. 401 signed
//     out, 405 not GET, 503 before the migration.
// The window is the dashboard's (data.ts windowOf): whole days in the site's time zone. Production only unless ?env=,
// and test and internal traffic are always left out.
//   pages     every path with clicks in the window (all devices), most clicks first, then by path, at most PAGES_MAX, each
//             with devices: its clicks and its views (pageviews with a scroll depth) on desktop, tablet and mobile
//   path      the asked path (no query, no fragment, no trailing slash), else the first page, else null
//   devices   the same counts for that path
//   small     true when the path has fewer than SMALL.views views or SMALL.clicks clicks on the asked device: a hint only
//   names     page when the elements are named from the live page, path when it was not asked for, could not be read for
//             sure (html-tree.ts) or took too much work
//   runningTest  the A/B test running on that path, whose versions' clicks are mixed here, else null
//   clicks    the asked device's clicks on that path, grouped by selector and place inside the element (rx, ry to 2
//             places), with x, y and h the group's average page position for drawing when the selector no longer
//             matches. Form field clicks (rx null) keep only the element, so they group by selector, x to 2 places and
//             y to 10 px. Most clicked first, at most CLICKS_MAX groups. fields counts the form field clicks.
//   elements  the top ELEMENTS_MAX controls with their share of all the page's clicks (3 places): clicks on the parts of
//             one button or link are one row, named and grouped by heat-elements.ts before the list is cut
//   scroll    views: pageviews with a scroll depth; bands: how many reached 25, 50, 75 and 100 percent, and the share;
//             reach: the same for every tenth of the page, with reached and share null when there are no views
//   fallback  always 0 here; the admin page counts the clicks it had to place by page position
// For the agent tool (mcp.ts get_heatmap) only:
//   keptFrom(env, tz)   the first day whose rows are all still stored
//   readPositions(...)  clicks by place on the page: x in whole percent of its width, y to 10 px, at most POSITIONS_MAX
//   compareHeat(...)    another range against a Heat: each control's share and clicks per 100 pageviews, and the reach,
//                       now (the Heat) minus before (the other range). A figure with nothing to work it out from is null,
//                       never 0. names says where its own labels come from.
// Retention: the heat-retention job (daily) deletes rows older than ANALYTICS_HEAT_DAYS (1 to 365, default 90) from
// both tables, RETENTION_BATCH rows a statement, until a batch is short or the run's time is up.
import { addDays, localDate, timezone, windowOf } from './data.ts';
import { siteOrigin } from './gaps.ts';
import { grouped, type HeatElement, type RawRow } from './heat-elements.ts';
import { pageTree } from './heat-page.ts';
import type { PageNode } from './html-tree.ts';
import { registerJob, type Job, type JobContext } from './jobs.ts';
import { db, guard, json, nowOf, sessionEmail, signedOut, text, type Env, type Query } from './shared.ts';

export const PAGES_MAX = 200;
export const CLICKS_MAX = 3000;
export const ELEMENTS_MAX = 20;
export const POSITIONS_MAX = 100;
export const DEFAULT_HEAT_DAYS = 90;
export const RETENTION_BATCH = 5000;
export const DEVICES = ['desktop', 'tablet', 'mobile'] as const;
export const BANDS = [25, 50, 75, 100] as const;
const REACH = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
/** Fewer than either, on one page and device, is a small sample. */
export const SMALL = { views: 100, clicks: 50 };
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
const r1 = (v: number) => Math.round(v * 10) / 10;

/** ANALYTICS_HEAT_DAYS: how many days heat rows are kept, a whole number from 1 to 365. Anything else is 90. */
export function heatDays(env: Env): number {
  const raw = String(env.ANALYTICS_HEAT_DAYS ?? '').trim();
  if (!/^\d+$/.test(raw)) return DEFAULT_HEAT_DAYS;
  const n = Number(raw);
  return n >= 1 && n <= 365 ? n : DEFAULT_HEAT_DAYS;
}

/** The first day, in the site's time zone, whose rows are all still stored. The retention job removes rows by the hour they
 * were stored, so the day it has reached is no longer whole. */
export const keptFrom = (env: Env, tz: string): string => addDays(localDate(new Date(nowOf(env).getTime() - heatDays(env) * 86_400_000 - 1), tz), 1);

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

// One column per device, such as c_mobile.
const PER_DEVICE = (as: string) => DEVICES.map(d => `(count(*) FILTER (WHERE device = '${d}'))::int AS ${as}_${d}`).join(', ');
const PAGES_SQL = `WITH c AS (
    SELECT path, count(*)::int AS n, ${PER_DEVICE('c')} FROM a_heat_clicks WHERE ${WINDOW}
    GROUP BY path ORDER BY n DESC, path LIMIT ${PAGES_MAX}),
  v AS (SELECT path, ${PER_DEVICE('v')} FROM a_heat_scroll WHERE ${WINDOW} AND path IN (SELECT path FROM c) GROUP BY path)
  SELECT * FROM c LEFT JOIN v USING (path) ORDER BY n DESC, path`;
// The same counts for one path that is not on the page list. $5 path.
const DEVICES_SQL = `SELECT * FROM (SELECT ${PER_DEVICE('c')} FROM a_heat_clicks WHERE ${WINDOW} AND path = $5::text) c
  CROSS JOIN (SELECT ${PER_DEVICE('v')} FROM a_heat_scroll WHERE ${WINDOW} AND path = $5::text) v`;
const TEST_SQL = `SELECT id, name FROM a_ab_tests WHERE status = 'running' AND control_path = $1::text ORDER BY id LIMIT 1`;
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
const ELEMENTS_SQL = `SELECT selector AS s, (rx IS NULL) AS field, count(*)::int AS n FROM a_heat_clicks WHERE ${PAGE}
  GROUP BY 1, 2 ORDER BY n DESC, 1, 2`;
const POSITIONS_SQL = `SELECT round(px::numeric * 100)::int AS x, (round(py / 10.0) * 10)::int AS y, count(*)::int AS n FROM a_heat_clicks
  WHERE ${PAGE} AND px IS NOT NULL AND py IS NOT NULL GROUP BY 1, 2 ORDER BY n DESC, 2, 1 LIMIT ${POSITIONS_MAX}`;
const SCROLL_SQL = `SELECT count(*)::int AS views, ${[...new Set([...BANDS, ...REACH])].map(b => `(count(*) FILTER (WHERE depth >= ${b}))::int AS b${b}`).join(', ')}
  FROM a_heat_scroll WHERE ${PAGE}`;

export interface HeatClick { s: string; rx: number | null; ry: number | null; x: number; y: number; h: number; n: number }
export type DeviceCount = { clicks: number; views: number };
export type Devices = Record<typeof DEVICES[number], DeviceCount>;
type Reached = Array<{ pct: number; reached: number; share: number }>;
export interface Heat {
  ok: true; from: string; to: string; device: typeof DEVICES[number];
  pages: Array<{ path: string; clicks: number; devices: Devices }>; path: string | null; devices: Devices; total: number; small: boolean;
  names: 'page' | 'path'; runningTest: { id: string; name: string } | null; fallback: 0; fields: number;
  clicks: HeatClick[]; elements: HeatElement[];
  scroll: { views: number; bands: Reached; reach: Array<{ pct: number; reached: number | null; share: number | null }> };
  retentionDays: number;
}

const devicesOf = (r: Record<string, unknown> | undefined): Devices =>
  Object.fromEntries(DEVICES.map(d => [d, { clicks: num(r?.[`c_${d}`]), views: num(r?.[`v_${d}`]) }])) as Devices;
const isSmall = (views: number, clicks: number) => views < SMALL.views || clicks < SMALL.clicks;

function scrollOf(r: Record<string, unknown> | undefined): Heat['scroll'] {
  const views = num(r?.views);
  const at = (list: readonly number[]): Reached => list.map(pct => { const reached = num(r?.[`b${pct}`]); return { pct, reached, share: views ? r3(reached / views) : 0 }; });
  return { views, bands: at(BANDS), reach: views ? at(REACH) : REACH.map(pct => ({ pct, reached: null, share: null })) };
}

/** Every path clicked on a page and device, with its clicks: form field clicks apart, nothing cut. base is env, first day,
 * last day and time zone. */
export async function readElements(q: Query, base: string[], path: string, device: string): Promise<RawRow[]> {
  return (await q(ELEMENTS_SQL, [...base, path, device])).map(r => ({ s: String(r.s), field: r.field === true, n: num(r.n) }));
}

/** The running A/B test on this page. Null when there is none, or before the A/B tables exist. */
async function runningTest(q: Query, path: string): Promise<Heat['runningTest']> {
  try {
    const r = (await q(TEST_SQL, [path]))[0];
    return r ? { id: String(r.id), name: String(r.name) } : null;
  } catch (err) {
    if (NOT_MIGRATED(err)) return null;
    throw err;
  }
}

/** body reads the live page for names, and is asked only when the page has clicks on this device. Null from it is fine. */
export async function readHeat(q: Query, env: Env, envName: string, from: string, to: string, tz: string, device: typeof DEVICES[number], asked: string | null,
  body?: (path: string) => Promise<PageNode | null>): Promise<Heat> {
  const base = [envName, from, to, tz];
  const pages = (await q(PAGES_SQL, base)).map(r => ({ path: String(r.path), clicks: num(r.n), devices: devicesOf(r) }));
  const path = asked ?? pages[0]?.path ?? null;
  const out: Heat = {
    ok: true, from, to, device, pages, path, devices: devicesOf(undefined), total: 0, small: true, names: 'path', runningTest: null,
    fallback: 0, fields: 0, clicks: [], elements: [], scroll: scrollOf(undefined), retentionDays: heatDays(env)
  };
  if (path === null) return out;
  out.devices = pages.find(p => p.path === path)?.devices ?? devicesOf((await q(DEVICES_SQL, [...base, path]))[0]);
  const params = [...base, path, device];
  const [clicks, totals, rows, scroll, test, tree] = await Promise.all([
    q(CLICKS_SQL, params), q(TOTALS_SQL, params), readElements(q, base, path, device), q(SCROLL_SQL, params), runningTest(q, path),
    body && out.devices[device].clicks ? body(path) : null
  ]);
  out.total = num(totals[0]?.total);
  out.fields = num(totals[0]?.fields);
  out.clicks = clicks.map(r => ({ s: String(r.s), rx: nul(r.rx), ry: nul(r.ry), x: num(r.x), y: num(r.y), h: num(r.h), n: num(r.n) }));
  const named = grouped(rows, out.total, tree);
  out.elements = [...named.rows.values()].slice(0, ELEMENTS_MAX);
  out.names = named.used ? 'page' : 'path';
  out.runningTest = test;
  out.scroll = scrollOf(scroll[0]);
  out.small = isSmall(out.scroll.views, out.total);
  return out;
}

// ---------- The agent tool: positions and compare ----------

export async function readPositions(q: Query, envName: string, tz: string, h: Heat): Promise<Array<{ x: number; y: number; n: number }>> {
  if (h.path === null) return [];
  return (await q(POSITIONS_SQL, [envName, h.from, h.to, tz, h.path, h.device])).map(r => ({ x: num(r.x), y: num(r.y), n: num(r.n) }));
}

/** One control in one range. share: of the range's clicks, null when it has none. per100: clicks per 100 pageviews with a
 * scroll depth, null when it has none. */
export interface Part { count: number; share: number | null; per100: number | null }
export interface HeatCompare {
  from: string; to: string; clicks: number; views: number; small: boolean; names: 'page' | 'path';
  elements: Array<{ s: string; label: string; labelExact: boolean; now: Part; before: Part; sharePoints: number | null; per100: number | null }>;
  reach: Array<{ pct: number; now: number | null; before: number | null; points: number | null }>;
}

/** now's page and device in another range, and the changes: every control in the top ELEMENTS_MAX of either range. body
 * is asked once, so both ranges are grouped and named from one read of the page. Null when now has no page. */
export async function compareHeat(q: Query, envName: string, tz: string, now: Heat, before: { from: string; to: string },
  body?: (path: string) => Promise<PageNode | null>): Promise<HeatCompare | null> {
  const { path, device } = now;
  if (path === null) return null;
  const base = [envName, before.from, before.to, tz];
  const [rowsNow, rowsBefore, scrolled] = await Promise.all([readElements(q, [envName, now.from, now.to, tz], path, device), readElements(q, base, path, device), q(SCROLL_SQL, [...base, path, device])]);
  const tree = body && (rowsNow.length || rowsBefore.length) ? await body(path) : null;
  const side = (rows: RawRow[], scroll: Heat['scroll'], page: PageNode | null) => {
    const clicks = rows.reduce((a, r) => a + r.n, 0);
    return { clicks, scroll, ...grouped(rows, clicks, page) };
  };
  type Side = ReturnType<typeof side>;
  const both = (page: PageNode | null) => [side(rowsNow, now.scroll, page), side(rowsBefore, scrollOf(scrolled[0]), page)] as const;
  let [a, b] = both(tree);
  // Rows line up only when both ranges are grouped the same way.
  if (tree && !(a.used && b.used)) [a, b] = both(null);
  const rate = (n: number, of: number, per: number) => (of ? n / of * per : null);
  const change = (x: number | null, y: number | null) => (x === null || y === null ? null : r1(x - y));
  const part = (x: Side, count: number): Part => {
    const share = rate(count, x.clicks, 1), per100 = rate(count, x.scroll.views, 100);
    return { count, share: share === null ? null : r3(share), per100: per100 === null ? null : r1(per100) };
  };
  const top = new Set([a, b].flatMap(x => [...x.rows.keys()].slice(0, ELEMENTS_MAX)));
  const elements = [...top].map(key => {
    const n = a.rows.get(key), o = b.rows.get(key), e = (n?.labelExact ? n : o?.labelExact ? o : n ?? o) as HeatElement;
    const x = n?.count ?? 0, y = o?.count ?? 0;
    return {
      s: e.s, label: e.label, labelExact: e.labelExact, now: part(a, x), before: part(b, y),
      sharePoints: change(rate(x, a.clicks, 100), rate(y, b.clicks, 100)), per100: change(rate(x, a.scroll.views, 100), rate(y, b.scroll.views, 100))
    };
  }).sort((x, y) => y.now.count - x.now.count || y.before.count - x.before.count || (x.s < y.s ? -1 : 1));
  const reach = a.scroll.reach.map((x, i) => {
    const w = x.reached ?? 0, y = b.scroll.reach[i]?.reached ?? 0, n = rate(w, a.scroll.views, 1), o = rate(y, b.scroll.views, 1);
    return { pct: x.pct, now: n === null ? null : r3(n), before: o === null ? null : r3(o), points: change(rate(w, a.scroll.views, 100), rate(y, b.scroll.views, 100)) };
  });
  return { from: before.from, to: before.to, clicks: b.clicks, views: b.scroll.views, small: isSmall(b.scroll.views, b.clicks), names: a.used ? 'page' : 'path', elements, reach };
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
      const q = db(env);
      const body = url.searchParams.get('labels') === '1' && envName === 'production'
        ? (path: string) => pageTree(q, env, siteOrigin(request, env), path, nowOf(env)) : undefined;
      return json(await readHeat(q, env, envName, w.from, w.to, tz, device, asked, body));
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
