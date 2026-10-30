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
//   Progress    kept in the job's note: "Synced <property> from <first day> to <last day>." A failed run clears the
//               note (jobs.ts), and so does a new property; with no note the next run starts the backfill again,
//               newest first. Upserts make a repeated pull harmless. A gap of more than 120 days also starts over.
// A Google failure throws, so the run is recorded as failed with Google's message, and the rows already stored stay.
// Rows with Google's anonymized query are stored with query ''.
import { addDays, localDate } from './data.ts';
import { accessToken, googleMessage, GSC_API, REVOKED } from './google.ts';
import { registerJob, type Job, type JobContext } from './jobs.ts';
import { configured } from './keys.ts';
import { nowOf, type Env, type Query, type Row } from './shared.ts';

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

interface Clean { day: string; query: string; page: string; device: string; clicks: number; impressions: number; pos: number }

/** Google's rows as stored: cleaned, cut, and with duplicate keys after cutting folded into one (sums, weighted position). */
function clean(rows: Row[]): Clean[] {
  const out = new Map<string, Clean>();
  const text = (v: unknown) => String(v ?? '').replace(/\u0000/g, '');
  for (const r of rows) {
    const keys = Array.isArray(r.keys) ? r.keys : [];
    const day = text(keys[0]);
    if (!dayRe.test(day)) continue;
    const c: Clean = {
      day, query: cutBytes(text(keys[1]), QUERY_BYTES), page: cutBytes(text(keys[2]), PAGE_BYTES), device: text(keys[3] || 'unknown').toLowerCase().slice(0, 20),
      clicks: Math.max(0, Math.round(Number(r.clicks) || 0)), impressions: Math.max(0, Math.round(Number(r.impressions) || 0)), pos: Number(r.position) || 0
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
    let body: Row = {};
    try { body = (await res.json()) as Row; } catch { /* not JSON */ }
    if (!res.ok) throw new Error(`Search Console answered ${res.status}: ${googleMessage(body || {})}`);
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

const NOTE = /^Synced (\S+) from (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})\./;

async function progressOf(q: Query, property: string): Promise<{ from: string; to: string } | null> {
  const note = String((await q(`SELECT note FROM a_jobs WHERE id = 'gsc-sync'`, []))[0]?.note || '');
  const m = NOTE.exec(note);
  return m && m[1] === property ? { from: m[2]!, to: m[3]! } : null;
}

async function sync({ q, env, deadline }: JobContext): Promise<{ more: boolean; note: string }> {
  const g = (await q(`SELECT property, grant_sealed IS NOT NULL AS granted, error FROM a_google WHERE id = 1`, []))[0];
  if (!g?.granted) return { more: false, note: 'Not connected. Connect Search Console on Content, Search Console.' };
  if (!g.property) throw new Error(String(g.error || 'No Search Console property is picked. Connect Search Console again.'));
  const token = await accessToken(q, env);
  if (!token) throw new Error(String((await q(`SELECT error FROM a_google WHERE id = 1`, []))[0]?.error || REVOKED));
  const property = String(g.property), { end, floor } = syncWindow(env);
  let state = await progressOf(q, property);
  if (state && state.to < addDays(end, -RESTART_DAYS)) state = null;
  const p: Pull = { q, env, token, property, deadline };
  const room = () => Date.now() + BATCH_MS <= deadline;
  let rows = 0, from: string | null = state ? maxDay(state.from, floor) : null, to: string | null = state ? state.to : null, more = false;

  // Recent days first: the trailing 7, or everything since the last day pulled. A fresh start has no recent part.
  if (state) {
    for (const [s, e] of batches(minDay(addDays(end, -(RECENT_DAYS - 1)), addDays(state.to, 1)), end, floor)) {
      if (!room()) { more = true; break; }
      const r = await pullRange(p, s, e);
      rows += r.rows;
      if (!r.done) { more = true; break; }
    }
    if (!more) to = maxDay(state.to, end);
  }
  // Then the backfill, from the oldest day pulled (or from the last final day) back to 16 months.
  if (!more) {
    let done = 0;
    for (const [s, e] of batches(floor, from ? addDays(from, -1) : end, floor)) {
      if (done >= BATCHES_PER_RUN || !room()) { more = true; break; }
      const r = await pullRange(p, s, e);
      rows += r.rows;
      if (!r.done) { more = true; break; }
      from = s; to = to || end; done++;
    }
  }
  await q(`DELETE FROM a_gsc_rows WHERE day < $1::date`, [floor]);
  const range = from && to ? `Synced ${property} from ${from} to ${to}.` : `Started ${property}.`;
  return { more, note: `${range} ${rows.toLocaleString('en-US')} rows this run.${more ? ' More to pull.' : ''}` };
}

export const syncJob: Job = { id: 'gsc-sync', every: 'daily', enabled: env => configured(env, 'google'), run: sync };
registerJob(syncJob);
