// Search Console data, ported from the Search Dashboard's gsc/sync.ts.
//   syncJob   the gsc-sync job (jobs.ts), daily, on when GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are set.
//
// The sync pulls Search Analytics rows by date, query, page and device into a_gsc_rows, final data only, through the
// last final day (3 days back in Pacific time, Google's day). Google revises recent days, so every run re-pulls the
// trailing 7 days and upserts over them.
//   First run   a backfill of 16 months, in 31 day batches, newest first, at most 8 batches a run. It says more until
//               it reaches 16 months, so the cron calls itself again the same day.
//   Daily       the trailing 7 days, plus any days missed while nothing ran (newest first, in 31 day batches).
//   Paging      25,000 rows a request, following startRow until a short page.
//   Pruning     after each run, rows older than 16 months are deleted.
//   Progress    a_google.synced_from and synced_to: the days pulled without a gap, saved after every batch. A failed
//               run keeps what it saved, so the next run carries on from there instead of starting the 16 month
//               backfill again. A Connect that picks another property clears them (google.ts). Upserts make a
//               repeated pull harmless. A gap of more than 120 days starts over. The job's note says the same range,
//               for people: "Synced <property> from <first day> to <last day>."
//   syncNow   POST content/search?action=sync: Sync now on the Search Console page, one batch under the job's lease.
// A Google failure throws, so the run is recorded as failed with Google's message, and the rows already stored stay.
// A 403 that says the Search Console API is turned off in the Cloud project (google.ts apiOff) is also stored as
// a_google.error, with the link that turns it on. A run with no property picked lists the properties again first (the
// listing may have failed at Connect, with the API still off), so turning the API on and selecting Sync now is enough.
// A run that pulls without an error clears a_google.error: whatever it said is out of date once Google answers.
// Rows with Google's anonymized query are stored with query ''.
import { addDays, localDate } from './data.ts';
import { accessToken, apiOff, disconnect, domainOfProperty, findProperty, fixOf, googleMessage, GSC_API, listProperties, needsConnect, propertyDomain, REVOKED, setError,
  storeProperty, visibleOf } from './google.ts';
import { readSettings } from './prompts.ts';
import { keywordMap } from './keyword-map.ts';
import { registerJob, runJobNow, type Job, type JobContext } from './jobs.ts';
import { configured } from './keys.ts';
import { db, guard, json, nowOf, sameOrigin, sessionEmail, signedOut, type Env, type Query, type Row } from './shared.ts';

const GOOGLE_TZ = 'America/Los_Angeles';
const LAG_DAYS = 3;
const RECENT_DAYS = 7;
const BATCH_DAYS = 31;
const BATCHES_PER_RUN = 8;
export const KEEP_MONTHS = 16;
const RESTART_DAYS = 120;
const PAGE_ROWS = 25_000;
const UPSERT_ROWS = 1_000;
/** Time a batch needs, at least, before the job's deadline. */
const BATCH_MS = 30_000;
// The primary key is a btree entry, which Postgres caps near 2,700 bytes, so long text is cut by bytes.
const QUERY_BYTES = 600;
const PAGE_BYTES = 1_800;

const dayRe = /^\d{4}-\d{2}-\d{2}$/;
const minDay = (a: string, b: string) => (a < b ? a : b);
const maxDay = (a: string, b: string) => (a > b ? a : b);

/** The same calendar day n months earlier, clamped to the month's last day. */
export function monthsBack(ymd: string, n: number): string {
  const y = +ymd.slice(0, 4), m = +ymd.slice(5, 7) - 1, d = +ymd.slice(8, 10);
  const total = y * 12 + m - n, ny = Math.floor(total / 12), nm = total - ny * 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** The last final day and the oldest day kept. */
export function syncWindow(env: Env): { end: string; floor: string } {
  const end = addDays(localDate(nowOf(env), GOOGLE_TZ), -LAG_DAYS);
  return { end, floor: monthsBack(end, KEEP_MONTHS) };
}

function cutBytes(s: string, max: number): string {
  const b = Buffer.from(s, 'utf8');
  if (b.length <= max) return s;
  return b.subarray(0, max).toString('utf8').replace(/�+$/, '');
}

// ---------- Storing rows ----------

/** Clicks and impressions of one row, at most: far under the int column's range, so rows folded together still fit. */
const MAX_COUNT = 100_000_000;

interface Clean { day: string; query: string; page: string; device: string; clicks: number; impressions: number; pos: number }

/** Google's rows as stored: cleaned, cut, and with duplicate keys after cutting folded into one (sums, weighted position). */
function clean(rows: Row[]): Clean[] {
  const out = new Map<string, Clean>();
  const text = (v: unknown) => String(v ?? '').replace(/\u0000/g, '');
  // A count is a whole number that fits the int column; a broken one (1e20, "x") never fails the whole sync.
  const count = (v: unknown) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(MAX_COUNT, Math.max(0, n)) : 0; };
  for (const r of rows) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    const keys = Array.isArray(r.keys) ? r.keys : [];
    const day = text(keys[0]);
    if (!dayRe.test(day)) continue;
    const c: Clean = {
      day, query: cutBytes(text(keys[1]), QUERY_BYTES), page: cutBytes(text(keys[2]), PAGE_BYTES), device: text(keys[3] || 'unknown').toLowerCase().slice(0, 20),
      clicks: count(r.clicks), impressions: count(r.impressions), pos: Math.min(1000, Math.max(0, Number(r.position) || 0))
    };
    const k = `${c.day}\n${c.query}\n${c.page}\n${c.device}`, had = out.get(k);
    if (!had) { out.set(k, c); continue; }
    const imp = had.impressions + c.impressions;
    had.pos = imp ? (had.pos * had.impressions + c.pos * c.impressions) / imp : had.pos;
    had.clicks += c.clicks; had.impressions = imp;
  }
  return [...out.values()];
}

async function upsert(q: Query, rows: Clean[]): Promise<void> {
  for (let i = 0; i < rows.length; i += UPSERT_ROWS) {
    const chunk = rows.slice(i, i + UPSERT_ROWS), params: unknown[] = [], values: string[] = [];
    for (const r of chunk) {
      const n = params.length;
      params.push(r.day, r.query, r.page, r.device, r.clicks, r.impressions, r.impressions ? r.clicks / r.impressions : 0, r.pos);
      values.push(`($${n + 1}::date, $${n + 2}::text, $${n + 3}::text, $${n + 4}::text, $${n + 5}::int, $${n + 6}::int, $${n + 7}::real, $${n + 8}::real)`);
    }
    await q(
      `INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ${values.join(', ')}
       ON CONFLICT (day, query, page, device) DO UPDATE SET clicks = EXCLUDED.clicks, impressions = EXCLUDED.impressions, ctr = EXCLUDED.ctr, position = EXCLUDED.position`,
      params
    );
  }
}

// ---------- Pulling ----------

interface Pull { q: Query; env: Env; token: string; property: string; deadline: number }

/** One date range, every page of it. False when time ran out part way (the range is pulled again next run). */
async function pullRange(p: Pull, start: string, end: string): Promise<{ done: boolean; rows: number }> {
  const f = p.env.fetch || fetch, url = `${GSC_API}/sites/${encodeURIComponent(p.property)}/searchAnalytics/query`;
  let startRow = 0, rows = 0;
  for (;;) {
    if (startRow && Date.now() + 10_000 > p.deadline) return { done: false, rows };
    const res = await f(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${p.token}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ startDate: start, endDate: end, dimensions: ['date', 'query', 'page', 'device'], rowLimit: PAGE_ROWS, startRow, type: 'web', dataState: 'final' }),
      signal: AbortSignal.timeout(60_000)
    });
    let body: Row = {}, read = false;
    try { body = (await res.json()) as Row; read = !!body && typeof body === 'object' && !Array.isArray(body); } catch { /* not JSON */ }
    if (!res.ok) {
      const off = apiOff(res.status, body || {});
      if (off) { await setError(p.q, off); throw new Error(off); }
      throw new Error(`Search Console answered ${res.status}: ${googleMessage(body || {})}`);
    }
    // A 200 that is not a JSON object (a proxy's HTML page, say) is a failure, never "no rows": read as zero rows, the days
    // would be marked synced and never pulled again.
    if (!read) throw new Error(`Search Console sent an answer that could not be read (${res.status}).`);
    const page = Array.isArray(body?.rows) ? (body.rows as Row[]) : [];
    if (page.length) await upsert(p.q, clean(page));
    rows += page.length;
    if (page.length < PAGE_ROWS) return { done: true, rows };
    startRow += page.length;
  }
}

/** [start, end] in batches of 31 days, newest first, not before floor. */
function batches(start: string, end: string, floor: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let hi = end;
  const lo = maxDay(start, floor);
  while (hi >= lo) {
    const s = maxDay(lo, addDays(hi, -(BATCH_DAYS - 1)));
    out.push([s, hi]);
    hi = addDays(s, -1);
  }
  return out;
}

async function progressOf(q: Query): Promise<{ from: string; to: string } | null> {
  const r = (await q(`SELECT synced_from::text AS f, synced_to::text AS t FROM a_google WHERE id = 1`, []))[0];
  return r?.f && r?.t ? { from: String(r.f), to: String(r.t) } : null;
}

/** Saves the range pulled without a gap, for this property only (a Connect to another one may have happened meanwhile). */
async function saveProgress(q: Query, property: string, from: string, to: string): Promise<void> {
  await q(`UPDATE a_google SET synced_from = $2::date, synced_to = $3::date WHERE id = 1 AND property = $1::text`, [property, from, to]);
}

async function sync({ q, env, request, deadline }: JobContext): Promise<{ more: boolean; note: string }> {
  const g = (await q(`SELECT property, grant_sealed IS NOT NULL AS granted, error FROM a_google WHERE id = 1`, []))[0];
  if (!g?.granted) return { more: false, note: 'Not connected. Connect Search Console on Settings, Connections, or on Content, Search Console.' };
  const token = await accessToken(q, env);
  if (!token) throw new Error(String((await q(`SELECT error FROM a_google WHERE id = 1`, []))[0]?.error || REVOKED));
  if (!g.property) {
    // No property yet: list them again, as Connect did. Found, it is picked and its error cleared; else the reason is stored.
    const found = await findProperty(env, token, await propertyDomain(q, env, request));
    if (!found.property) { await setError(q, found.error!); throw new Error(found.error!); }
    await storeProperty(q, found.property);
    g.property = found.property;
  }
  const property = String(g.property), { end, floor } = syncWindow(env);
  let state = await progressOf(q);
  if (state && state.to < addDays(end, -RESTART_DAYS)) state = null;
  const p: Pull = { q, env, token, property, deadline };
  const room = () => Date.now() + BATCH_MS <= deadline;
  let rows = 0, from: string | null = state ? maxDay(state.from, floor) : null, to: string | null = state ? state.to : null, more = false;

  // Recent days first: the trailing 7, or everything since the last day pulled. A fresh start has no recent part. The
  // saved range moves on only once all of them are in, so it never has a gap.
  if (state && from) {
    for (const [s, e] of batches(minDay(addDays(end, -(RECENT_DAYS - 1)), addDays(state.to, 1)), end, floor)) {
      if (!room()) { more = true; break; }
      const r = await pullRange(p, s, e);
      rows += r.rows;
      if (!r.done) { more = true; break; }
    }
    if (!more) { to = maxDay(state.to, end); await saveProgress(q, property, from, to); }
  }
  // Then the backfill, from the oldest day pulled (or from the last final day) back to 16 months, newest first.
  if (!more) {
    let done = 0;
    for (const [s, e] of batches(floor, from ? addDays(from, -1) : end, floor)) {
      if (done >= BATCHES_PER_RUN || !room()) { more = true; break; }
      const r = await pullRange(p, s, e);
      rows += r.rows;
      if (!r.done) { more = true; break; }
      from = s; to = to || end; done++;
      await saveProgress(q, property, from, to);
    }
  }
  await q(`DELETE FROM a_gsc_rows WHERE day < $1::date`, [floor]);
  // Google answered every pull: an error stored before (the API off, a listing that failed) is out of date now.
  await q(`UPDATE a_google SET error = NULL WHERE id = 1 AND property = $1::text`, [property]);
  const range = from && to ? `Synced ${property} from ${from} to ${to}.` : `Started ${property}.`;
  return { more, note: `${range} ${rows.toLocaleString('en-US')} rows this run.${more ? ' More to pull.' : ''}` };
}

export const syncJob: Job = { id: 'gsc-sync', every: 'daily', enabled: env => configured(env, 'google'), run: sync };
registerJob(syncJob);

// ---------- The Search Console page: GET content/search ----------
// Ported from the Search Dashboard's gsc/queries.ts. Every figure aggregates across the dimensions it is not showing,
// and position is weighted by impressions: a query at #1 on one impression must not offset one at #40 on ten thousand.
//   GET    ?days=28|90|365 (default 28)   signed in
//     200 { ok, configured, connected, property, error, fix, lastSyncAt, syncing, days, from, to, prevFrom, prevTo,
//           totals: { clicks, impressions, ctr, position, prev: { clicks, impressions, ctr, position } },
//           byDay: [clicks, ...] one per day from..to,
//           queries: [[query, clicks, impressions, ctr, position, positionChange]],   top 100 by impressions
//           pages: [[page, clicks, impressions, ctr, position, positionChange]],       top 100 by impressions
//           devices: [[device, clicks, impressions]],
//           movers: { up: [[query, prevPosition, position, impressions]], down: [...] } }
//     ctr is a fraction (0.0526), position one decimal and null with no impressions. positionChange is the position
//     before minus now, so a positive number moved up; null when the query had no impressions before. The window ends on
//     the newest stored day when it is within a week of the last final day, else on the last final day. The anonymized
//     query counts in totals, days, pages and devices, never in queries or movers. Movers need 50 impressions in both
//     windows (the Search Dashboard's floor). error is a_google.error, else the sync's last error: a key that is set
//     but wrong shows here and never reads as zero. fix is { text, url } when the error is the Search Console API being
//     turned off in the Cloud project (google.ts fixOf): the words without the link, and the console page that turns it on.
//     reconnect is true only when a new Connect is the fix (google.ts needsConnect): a token or permission problem.
//     properties lists what the grant can see when none of them is Your site (google.ts visibleOf), to pick from, and
//     siteFromHost says Your site is still only this address (no domain set), so a page can offer the one property.
//   GET    ?view=map  the Keyword map: the same window, by query with topic, top page, 12 week line and source mix (keyword-map.ts)
//   DELETE ?grant=1   signed in, same origin: Disconnect. Forgets the grant and asks Google to revoke it. 200 { ok: true }
//   POST ?action=property  { property, site? }   signed in, same origin: keeps a property this grant can see (listed
//                     again to check), with no new Connect; site: true also sets Your site (Settings, Connections) to its domain.
//                     200 { ok, property, domain }; 400 a property the grant cannot see; 409 not connected
//   POST ?action=sync signed in, same origin: Sync now. One batch of the gsc-sync job under the cron's lease.
//                     200 { ok, more, note }; 409 not set up, not connected, or a sync already running (a second click
//                     while one runs does nothing and says so); 502 with Google's message when the batch failed
// Before the migration: 503 { ok: false, message }.

const DAYS = [28, 90, 365];
const MOVER_FLOOR = 50;
const TOP = 100;
const MOVERS = 10;

const refuse = (status: number, message: string, field?: string) => json({ ok: false, message, ...(field ? { field } : {}) }, status);
const r1 = (n: number) => Math.round(n * 10) / 10;
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;
const num = (v: unknown) => Number(v ?? 0) || 0;
const ctrOf = (clicks: number, imp: number) => (imp ? r4(clicks / imp) : 0);
const posOf = (weighted: unknown, imp: number) => (imp ? r1(num(weighted) / imp) : null);

// Postgres "undefined table": the site runs this code before the migration that adds the rollup tables.
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';

export async function search(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    const method = request.method;
    if (method !== 'GET' && method !== 'DELETE' && method !== 'POST') return json({ ok: false, message: 'Use GET, POST or DELETE.' }, 405, { allow: 'GET, POST, DELETE' });
    if (method !== 'GET' && !sameOrigin(request)) return refuse(403, method === 'POST' ? 'Sync Search Console from the dashboard page.' : 'Disconnect Search Console from the dashboard page.');
    if (!(await sessionEmail(request, env))) return signedOut();
    try {
      const action = new URL(request.url).searchParams.get('action');
      return method === 'DELETE' ? await remove(request, env) : method === 'POST' ? (action === 'property' ? await pickProperty(request, env) : await syncNow(request, env)) : await read(request, env);
    } catch (err) {
      if (NOT_MIGRATED(err)) return refuse(503, 'Search Console needs the database migration. Run it (INSTALL.md step 3), then reload.');
      throw err;
    }
  });
}

/** Sync now: one batch of the gsc-sync job, under the same lease as the cron. Also for agents. */
export const syncSearchConsole = (q: Query, env: Env, request: Request) => runJobNow(q, env, request, 'gsc-sync');

async function syncNow(request: Request, env: Env): Promise<Response> {
  if (new URL(request.url).searchParams.get('action') !== 'sync') return refuse(400, 'That is not a Search Console request.');
  if (!configured(env, 'google')) return refuse(409, 'Add GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET in the hosting settings first.');
  const q = db(env);
  const g = (await q(`SELECT property, grant_sealed IS NOT NULL AS granted FROM a_google WHERE id = 1`, []))[0];
  if (!g?.granted) return refuse(409, 'Connect Search Console first.');
  const r = await syncSearchConsole(q, env, request);
  if (!r.ran) return refuse(409, /already running/i.test(String(r.note)) ? 'A sync is already running. This click did nothing; the page updates when it finishes.' : String(r.note));
  if (r.error) return refuse(502, `The sync failed: ${r.error}`);
  return json({ ok: true, more: r.more, note: r.note });
}

/** Keeps a property picked from the list, and with site: true sets Your site to its domain. Google lists them again first. */
async function pickProperty(request: Request, env: Env): Promise<Response> {
  if (!configured(env, 'google')) return refuse(409, 'Add GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET in the hosting settings first.');
  let body: Row = {};
  try { const raw = await request.text(); body = raw.length <= 2048 && raw.trim() ? JSON.parse(raw) as Row : {}; } catch { return refuse(400, 'Send the property as JSON.', 'property'); }
  const want = typeof body?.property === 'string' ? body.property.trim() : '';
  if (!want || want.length > 300) return refuse(400, 'Say which property, as { property }.', 'property');
  const q = db(env);
  const g = (await q(`SELECT grant_sealed IS NOT NULL AS granted FROM a_google WHERE id = 1`, []))[0];
  if (!g?.granted) return refuse(409, 'Connect Search Console first.');
  const token = await accessToken(q, env);
  if (!token) return refuse(409, String((await q(`SELECT error FROM a_google WHERE id = 1`, []))[0]?.error || REVOKED));
  const listed = await listProperties(env, token);
  if (listed.error !== null) { await setError(q, listed.error); return refuse(502, listed.error); }
  if (!listed.sites.includes(want)) return refuse(400, 'That property is not one this Google user can see. Reload the page.', 'property');
  const domain = domainOfProperty(want);
  if (body.site === true) await q(`UPDATE a_prompt_settings SET domain = $1::text WHERE id = 1`, [domain]);
  await storeProperty(q, want);
  return json({ ok: true, property: want, domain });
}

async function remove(request: Request, env: Env): Promise<Response> {
  if (new URL(request.url).searchParams.get('grant') !== '1') return refuse(400, 'Say what to remove, as ?grant=1.');
  await disconnect(db(env), env);
  return json({ ok: true });
}

/** The Search Console window every page shows: days ending on the newest stored day when it is within a week of the last
 *  final day, else on the last final day. Content > Search Console and the Page map both use it, so their numbers match. */
export async function searchWindow(q: Query, env: Env, days: number): Promise<{ from: string; to: string }> {
  const { end } = syncWindow(env);
  const newest = (await q(`SELECT max(day)::text AS d FROM a_gsc_rows WHERE day <= $1::date`, [end]))[0]?.d as string | null;
  const to = newest && newest >= addDays(end, -(RECENT_DAYS - 1)) ? newest : end;
  return { from: addDays(to, -(days - 1)), to };
}

async function read(request: Request, env: Env): Promise<Response> {
  const raw = new URL(request.url).searchParams.get('days');
  const days = raw === null ? 28 : DAYS.find(d => String(d) === raw);
  if (!days) return refuse(400, 'days is 28, 90 or 365.', 'days');
  const q = db(env);
  const [g, job] = await Promise.all([
    q(`SELECT property, grant_sealed IS NOT NULL AS granted, error FROM a_google WHERE id = 1`, []).then(r => r[0] || {}),
    q(`SELECT last_ok_at, error, more FROM a_jobs WHERE id = 'gsc-sync'`, []).then(r => r[0] || {})
  ]);
  const { from, to } = await searchWindow(q, env, days);
  const prevTo = addDays(from, -1), prevFrom = addDays(prevTo, -(days - 1));
  const error = ((g as Row).error as string) || ((job as Row).error as string) || null;
  const site = await readSettings(q, env, request).catch(() => null);
  const base = {
    ok: true, configured: configured(env, 'google'), connected: !!(g as Row).granted, property: ((g as Row).property as string) || null,
    error, fix: fixOf(error), reconnect: needsConnect(error), properties: visibleOf(error), siteFromHost: site?.domainFrom === 'host',
    lastSyncAt: (job as Row).last_ok_at ? new Date((job as Row).last_ok_at as string).toISOString() : null, syncing: !!(job as Row).more,
    days, from, to, prevFrom, prevTo
  };
  if (new URL(request.url).searchParams.get('view') === 'map') return json(await keywordMap(q, env, request, base));
  const range = [from, to, prevFrom];
  const [tot, byDay, queries, pages, devices, movers] = await Promise.all([
    q(`SELECT coalesce(sum(clicks) FILTER (WHERE day >= $1::date), 0)::int AS c, coalesce(sum(impressions) FILTER (WHERE day >= $1::date), 0)::int AS i,
         sum(position::float8 * impressions) FILTER (WHERE day >= $1::date) AS w,
         coalesce(sum(clicks) FILTER (WHERE day < $1::date), 0)::int AS pc, coalesce(sum(impressions) FILTER (WHERE day < $1::date), 0)::int AS pi,
         sum(position::float8 * impressions) FILTER (WHERE day < $1::date) AS pw
       FROM a_gsc_rows WHERE day BETWEEN $3::date AND $2::date`, range),
    q(`SELECT day::text AS d, sum(clicks)::int AS c FROM a_gsc_rows WHERE day BETWEEN $1::date AND $2::date GROUP BY day`, [from, to]),
    q(`SELECT query, coalesce(sum(clicks) FILTER (WHERE day >= $1::date), 0)::int AS c, coalesce(sum(impressions) FILTER (WHERE day >= $1::date), 0)::int AS i,
         sum(position::float8 * impressions) FILTER (WHERE day >= $1::date) AS w,
         coalesce(sum(impressions) FILTER (WHERE day < $1::date), 0)::int AS pi, sum(position::float8 * impressions) FILTER (WHERE day < $1::date) AS pw
       FROM a_gsc_rows WHERE day BETWEEN $3::date AND $2::date AND query <> ''
       GROUP BY query HAVING coalesce(sum(impressions) FILTER (WHERE day >= $1::date), 0) > 0
       ORDER BY i DESC, c DESC, query LIMIT ${TOP}`, range),
    q(`SELECT page, coalesce(sum(clicks) FILTER (WHERE day >= $1::date), 0)::int AS c, coalesce(sum(impressions) FILTER (WHERE day >= $1::date), 0)::int AS i,
         sum(position::float8 * impressions) FILTER (WHERE day >= $1::date) AS w,
         coalesce(sum(impressions) FILTER (WHERE day < $1::date), 0)::int AS pi, sum(position::float8 * impressions) FILTER (WHERE day < $1::date) AS pw
       FROM a_gsc_rows WHERE day BETWEEN $3::date AND $2::date GROUP BY page HAVING coalesce(sum(impressions) FILTER (WHERE day >= $1::date), 0) > 0
       ORDER BY i DESC, c DESC, page LIMIT ${TOP}`, range),
    q(`SELECT device, sum(clicks)::int AS c, sum(impressions)::int AS i FROM a_gsc_rows WHERE day BETWEEN $1::date AND $2::date
       GROUP BY device HAVING sum(impressions) > 0 ORDER BY c DESC, i DESC, device`, [from, to]),
    q(`SELECT query, sum(impressions) FILTER (WHERE day >= $1::date)::int AS i, sum(position::float8 * impressions) FILTER (WHERE day >= $1::date) AS w,
         sum(impressions) FILTER (WHERE day < $1::date)::int AS pi, sum(position::float8 * impressions) FILTER (WHERE day < $1::date) AS pw
       FROM a_gsc_rows WHERE day BETWEEN $3::date AND $2::date AND query <> ''
       GROUP BY query HAVING sum(impressions) FILTER (WHERE day >= $1::date) >= ${MOVER_FLOOR} AND sum(impressions) FILTER (WHERE day < $1::date) >= ${MOVER_FLOOR}`, range)
  ]);
  const t = tot[0] || {};
  const clicksOn = new Map(byDay.map(r => [String(r.d), num(r.c)]));
  const moved = movers.map(r => {
    const i = num(r.i), pos = r1(num(r.w) / i), prev = r1(num(r.pw) / num(r.pi));
    return { row: [String(r.query), prev, pos, i] as [string, number, number, number], change: r1(prev - pos) };
  });
  const top = (list: typeof moved, dir: 1 | -1) => list.filter(m => m.change * dir > 0)
    .sort((a, b) => (b.change - a.change) * dir || b.row[3] - a.row[3] || a.row[0].localeCompare(b.row[0])).slice(0, MOVERS).map(m => m.row);
  return json({
    ...base,
    totals: {
      clicks: num(t.c), impressions: num(t.i), ctr: ctrOf(num(t.c), num(t.i)), position: posOf(t.w, num(t.i)),
      prev: { clicks: num(t.pc), impressions: num(t.pi), ctr: ctrOf(num(t.pc), num(t.pi)), position: posOf(t.pw, num(t.pi)) }
    },
    byDay: Array.from({ length: days }, (_, k) => clicksOn.get(addDays(from, k)) || 0),
    queries: queries.map(r => {
      const i = num(r.i), pi = num(r.pi), pos = posOf(r.w, i)!;
      return [String(r.query), num(r.c), i, ctrOf(num(r.c), i), pos, pi ? r1(posOf(r.pw, pi)! - pos) : null];
    }),
    pages: pages.map(r => {
      const i = num(r.i), pi = num(r.pi), pos = posOf(r.w, i)!;
      return [String(r.page), num(r.c), i, ctrOf(num(r.c), i), pos, pi ? r1(posOf(r.pw, pi)! - pos) : null];
    }),
    devices: devices.map(r => [String(r.device), num(r.c), num(r.i)]),
    movers: { up: top(moved, 1), down: top(moved, -1) }
  });
}
