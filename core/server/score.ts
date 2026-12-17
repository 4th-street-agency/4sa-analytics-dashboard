// The visibility score: one 0 to 100 number a day from three parts, kept in a_scores. Only comparable with the same
// site's own past scores, and not a benchmark. Ported from the Search Dashboard's score/compute.ts and history/queries.ts.
//   search       0.5   how high the site ranks on the queries that get impressions: Search Console, the 28 days ending on
//                      the newest stored day up to that day (max(day) in a_gsc_rows), since Google's data lags about 3 days.
//                      Each query scores (30 - position) / 30 above the floor (POSITION_FLOOR = 30, so position 30 and lower
//                      score 0), weighted by its share of the impressions.
//   ai           0.35  the mean of the points (answers.ts pointsOf) of the latest ok answer for each active prompt and
//                      engine, as of the end of that day. Before 0.23.0 it was the cited share; a day stored then keeps it,
//                      and one in points says so (parts.ai.basis)
//   engagement   0.15  the engaged-visit rate for that day: sessions with two pageviews, 10 seconds engaged or a lead,
//                      the same definition as the Traffic page (data.ts WINDOW_SQL), on the site's own tracking
// A part with no data is left out and the weights renormalize over the parts that remain, so a missing part is never a 0.
// With no parts there is no row. A failed AI answer is "no answer" and is left out of the AI part (answers.ts latestOk).
//   computeScore(q, env, day)   { score, parts } for one day (YYYY-MM-DD in the site's time zone), or null with no data
//   scoreJob                    the `score` job (daily): computes yesterday's row and replaces it if it is already there
//   scoreSummary(q, env)        { score: { day, today, prev28, byDay, aiPointsFrom }, parts } for GET /admin/api/content/summary
//   areaSummary(q, env)         every Content area's line: modules, suggestions, published28, search, health, keywords, audit
//   summary                     the content/summary route handler: scoreSummary and areaSummary together
import { addDays, leadKinds, localDate, timezone, WINDOW_SQL } from './data.ts';
import { latestOk, pointsOf } from './answers.ts';
import { registerJob, type Job, type JobContext } from './jobs.ts';
import { configured } from './keys.ts';
import { OPERATOR } from './removed.ts';
import { db, eventEnv, guard, json, nowOf, sessionEmail, signedOut, text, type Env, type Query, type Row } from './shared.ts';

/** The weights before renormalizing. They sum to 1. */
export const WEIGHTS = { search: 0.5, ai: 0.35, engagement: 0.15 } as const;
/** A query at this position or lower contributes nothing. */
export const POSITION_FLOOR = 30;
export const SEARCH_DAYS = 28;
export const HISTORY_DAYS = 90;

export type PartName = keyof typeof WEIGHTS;
export interface Parts {
  /** value is 0 to 1; weight is the renormalized weight used in the score. */
  search?: { value: number; weight: number; queries: number; impressions: number; position: number };
  /** points is the sum over the answers, and value their mean. A day from before 0.23.0 has neither points nor basis: its value is the cited share. */
  ai?: { value: number; weight: number; cited: number; answers: number; basis?: 'points'; points?: number };
  engagement?: { value: number; weight: number; sessions: number; engaged: number };
}
export interface Computed { score: number; parts: Parts }

const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
const num = (v: unknown) => Number(v ?? 0);
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

async function searchPart(q: Query, day: string): Promise<{ value: number; queries: number; impressions: number; position: number } | null> {
  const r = (await q(
    `WITH e AS (SELECT max(day) AS d FROM a_gsc_rows WHERE day <= $1::date),
     agg AS (
       SELECT query, sum(impressions)::float8 AS imp, sum(position::float8 * impressions) / sum(impressions) AS pos
       FROM a_gsc_rows, e WHERE day > (e.d - $2::int) AND day <= e.d
       GROUP BY query HAVING sum(impressions) > 0)
     SELECT count(*)::int AS queries, coalesce(sum(imp), 0)::float8 AS impressions, coalesce(sum(pos * imp) / nullif(sum(imp), 0), 0)::float8 AS position,
            coalesce(sum(greatest(0, ($3::float8 - least(pos, $3::float8)) / $3::float8) * imp) / nullif(sum(imp), 0), 0)::float8 AS share
     FROM agg`,
    [day, SEARCH_DAYS, POSITION_FLOOR]
  ))[0];
  return r && num(r.impressions) > 0 ? { value: num(r.share), queries: num(r.queries), impressions: num(r.impressions), position: num(r.position) } : null;
}

async function aiPart(q: Query, env: Env, day: string): Promise<{ value: number; cited: number; answers: number; points: number } | null> {
  const end = (await q(`SELECT ((($1::date) + 1)::timestamp AT TIME ZONE $2::text) AS t`, [day, timezone(env)]))[0]?.t;
  const rows = await latestOk(q, new Date(end as string).toISOString());
  const points = rows.reduce((a, r) => a + (pointsOf({ ok: true, ...r }) ?? 0), 0);
  return rows.length ? { value: points / rows.length, cited: rows.filter(a => a.cited).length, answers: rows.length, points } : null;
}

async function engagementPart(q: Query, env: Env, day: string): Promise<{ value: number; sessions: number; engaged: number } | null> {
  const rows = await q(WINDOW_SQL, [eventEnv(env), day, day, timezone(env), false, leadKinds(env)]);
  const j = rows[0]?.j, o = (typeof j === 'string' ? JSON.parse(j) : j) as { sessSrc?: Array<{ n: number; e: number }> } | null;
  const sessions = (o?.sessSrc || []).reduce((a, s) => a + num(s.n), 0), engaged = (o?.sessSrc || []).reduce((a, s) => a + num(s.e), 0);
  return sessions > 0 ? { value: engaged / sessions, sessions, engaged } : null;
}

/** The score for one day, or null when no part has data. Reads only; nothing is stored. */
export async function computeScore(q: Query, env: Env, day: string): Promise<Computed | null> {
  const [search, ai, engagement] = await Promise.all([searchPart(q, day), aiPart(q, env, day), engagementPart(q, env, day)]);
  const have: Array<[PartName, number]> = [];
  if (search) have.push(['search', search.value]);
  if (ai) have.push(['ai', ai.value]);
  if (engagement) have.push(['engagement', engagement.value]);
  if (!have.length) return null;
  const total = have.reduce((a, [n]) => a + WEIGHTS[n], 0);
  const w = (n: PartName) => round4(WEIGHTS[n] / total);
  const sum = have.reduce((a, [n, v]) => a + WEIGHTS[n] * v, 0) / total;
  const parts: Parts = {};
  if (search) parts.search = { value: round4(search.value), weight: w('search'), queries: search.queries, impressions: Math.round(search.impressions), position: Math.round(search.position * 10) / 10 };
  if (ai) parts.ai = { value: round4(ai.value), weight: w('ai'), cited: ai.cited, answers: ai.answers, basis: 'points', points: ai.points };
  if (engagement) parts.engagement = { value: round4(engagement.value), weight: w('engagement'), sessions: engagement.sessions, engaged: engagement.engaged };
  return { score: Math.max(0, Math.min(100, Math.round(sum * 100))), parts };
}

/** Computes one day and stores it, replacing that day's row. Returns the result, or null (and stores nothing) with no data. */
export async function storeScore(q: Query, env: Env, day: string): Promise<Computed | null> {
  const c = await computeScore(q, env, day);
  if (!c) return null;
  await q(
    `INSERT INTO a_scores (day, score, parts) VALUES ($1::date, $2::int, $3::jsonb)
     ON CONFLICT (day) DO UPDATE SET score = EXCLUDED.score, parts = EXCLUDED.parts`,
    [day, c.score, JSON.stringify(c.parts)]
  );
  return c;
}

async function run({ q, env }: JobContext): Promise<{ more: boolean; note: string }> {
  const day = addDays(localDate(nowOf(env), timezone(env)), -1);
  const c = await storeScore(q, env, day);
  return { more: false, note: c ? `${day}: ${c.score}.` : `${day}: no data yet, so no score.` };
}
export const scoreJob: Job = { id: 'score', every: 'daily', enabled: () => true, run };
registerJob(scoreJob);

// ---------- GET /admin/api/content/summary ----------

const parsed = <T>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) as T : v as T);

/**
 * The score side of the summary: the latest score with its day, the score 28 days before it (the row on that day, or
 * the nearest earlier one within 3 days), a point for each of the last 90 days that has one, the first day ever stored
 * whose AI part is in points (null before the first), and the latest day's parts.
 */
export async function scoreSummary(q: Query, env: Env): Promise<{ score: { day: string | null; today: number | null; prev28: number | null; byDay: Array<{ day: string; score: number }>; aiPointsFrom: string | null }; parts: Parts | null }> {
  const since = addDays(localDate(nowOf(env), timezone(env)), -HISTORY_DAYS);
  const [rows, first] = await Promise.all([
    q(`SELECT day::text AS day, score, parts FROM a_scores WHERE day >= $1::date ORDER BY day`, [since]),
    q(`SELECT min(day)::text AS day FROM a_scores WHERE parts -> 'ai' ->> 'basis' = 'points'`, [])
  ]);
  const aiPointsFrom = (first[0]?.day as string | null) ?? null;
  const byDay = rows.map(r => ({ day: String(r.day), score: num(r.score) }));
  const last = rows[rows.length - 1];
  if (!last) return { score: { day: null, today: null, prev28: null, byDay, aiPointsFrom }, parts: null };
  const target = addDays(String(last.day), -28);
  const before = (await q(`SELECT score FROM a_scores WHERE day <= $1::date AND day >= ($1::date - 3) ORDER BY day DESC LIMIT 1`, [target]))[0];
  return { score: { day: String(last.day), today: num(last.score), prev28: before ? num(before.score) : null, byDay, aiPointsFrom }, parts: parsed<Parts>(last.parts) };
}

export interface AreaSummary {
  /** Which areas can run: a feature is off, with a locked card naming its setting, until its key is set. */
  modules: { google: { configured: boolean; connected: boolean }; dataforseo: boolean; firecrawl: boolean; notion: boolean; monid: boolean };
  /** Suggestions by status, and the top three open ones: highest priority first, then in progress, then by target date. */
  suggestions: { counts: { suggested: number; in_progress: number; published: number; dismissed: number }; open: number;
    top: Array<{ id: number; title: string; kind: string; priority: string; status: string; targetDate: string | null; path: string | null }> };
  /** What was published and what it did: suggestions published or measured in the last 28 days, newest first, at most 10. */
  published28: Array<{ id: number; title: string; path: string | null; publishedAt: string | null; measureAfter: string | null;
    measuredAt: string | null; verdict: string | null; note: string | null }>;
  /** Search Console clicks in the 28 days ending on the newest stored day, and in the 28 before (null with no rows then). */
  search: { clicks: number; prev: number | null; impressions: number; from: string | null; to: string | null };
  /** Open site health issues and the high severity ones, and when the last crawl finished (null before the first). */
  health: { open: number; high: number; checkedAt: string | null };
  /** Open keyword targets: pages to write and pages to improve. */
  keywords: { write: number; improve: number };
  /** The newest AI audit of the site's own domain (else of any domain), or null before the first. */
  audit: { id: number; domain: string; kind: string; status: string; score: number | null; grade: string | null; finishedAt: string | null } | null;
}

const isoOf = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const numOrNull = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

/** Every area's line on the Content summary, in one read each. Reads only. */
export async function areaSummary(q: Query, env: Env): Promise<AreaSummary> {
  const since = new Date(nowOf(env).getTime() - SEARCH_DAYS * 86_400_000).toISOString();
  const [google, statuses, top, published, newest, issues, healthJob, targets, audits] = await Promise.all([
    q(`SELECT grant_sealed IS NOT NULL AS granted FROM a_google WHERE id = 1`, []).then(r => r[0]),
    q(`SELECT status, count(*)::int AS n FROM a_gaps GROUP BY status`, []),
    q(`SELECT id, title, kind, priority, status, target_date::text AS target_date, path FROM a_gaps WHERE status IN ('suggested', 'in_progress')
       ORDER BY priority, CASE status WHEN 'in_progress' THEN 0 ELSE 1 END, coalesce(target_date, '9999-12-31'::date), created_at DESC, id DESC LIMIT 3`, []),
    q(`SELECT id, title, path, published_at, measure_after, measured_at, verdict, impact ->> 'note' AS note FROM a_gaps
       WHERE status = 'published' AND (published_at >= $1::timestamptz OR measured_at >= $1::timestamptz)
       ORDER BY coalesce(measured_at, published_at) DESC, id DESC LIMIT 10`, [since]),
    q(`SELECT max(day)::text AS d FROM a_gsc_rows`, []).then(r => (r[0]?.d as string | null) ?? null),
    q(`SELECT count(*)::int AS open, count(*) FILTER (WHERE severity = 'high')::int AS high FROM a_site_issues WHERE resolved_at IS NULL AND detail -> 'ignored' IS NULL`, []).then(r => r[0]),
    q(`SELECT last_ok_at FROM a_jobs WHERE id = 'health'`, []).then(r => r[0]),
    q(`SELECT count(*) FILTER (WHERE action = 'write')::int AS write, count(*) FILTER (WHERE action = 'improve')::int AS improve FROM a_keyword_targets WHERE status = 'open' AND keyword !~* $1::text`, [OPERATOR]).then(r => r[0]),
    q(`SELECT id, domain, status, result ->> 'kind' AS kind, result -> 'report' ->> 'score' AS score, result -> 'report' ->> 'grade' AS grade, finished_at
       FROM a_audits ORDER BY (result ->> 'kind' = 'site') DESC NULLS LAST, id DESC LIMIT 1`, [])
  ]);
  const counts = { suggested: 0, in_progress: 0, published: 0, dismissed: 0 };
  for (const r of statuses) if (Object.prototype.hasOwnProperty.call(counts, String(r.status))) counts[String(r.status) as keyof typeof counts] = num(r.n);
  let search: AreaSummary['search'] = { clicks: 0, prev: null, impressions: 0, from: null, to: null };
  if (newest) {
    const from = addDays(newest, -(SEARCH_DAYS - 1)), prevFrom = addDays(from, -SEARCH_DAYS);
    const t = (await q(
      `SELECT coalesce(sum(clicks) FILTER (WHERE day >= $1::date), 0)::int AS c, coalesce(sum(impressions) FILTER (WHERE day >= $1::date), 0)::int AS i,
         coalesce(sum(clicks) FILTER (WHERE day < $1::date), 0)::int AS pc, count(*) FILTER (WHERE day < $1::date)::int AS prows
       FROM a_gsc_rows WHERE day BETWEEN $2::date AND $3::date`, [from, prevFrom, newest]))[0] || {};
    search = { clicks: num(t.c), prev: num(t.prows) ? num(t.pc) : null, impressions: num(t.i), from, to: newest };
  }
  const a = audits[0];
  return {
    modules: { google: { configured: configured(env, 'google'), connected: !!google?.granted }, dataforseo: configured(env, 'dataforseo'),
      firecrawl: configured(env, 'firecrawl'), notion: configured(env, 'notion'), monid: configured(env, 'monid') },
    suggestions: { counts, open: counts.suggested + counts.in_progress, top: top.map(r => ({ id: num(r.id), title: String(r.title), kind: String(r.kind), priority: String(r.priority),
      status: String(r.status), targetDate: (r.target_date as string) ?? null, path: (r.path as string) ?? null })) },
    published28: published.map(r => ({ id: num(r.id), title: String(r.title), path: (r.path as string) ?? null, publishedAt: isoOf(r.published_at), measureAfter: isoOf(r.measure_after),
      measuredAt: isoOf(r.measured_at), verdict: (r.verdict as string) ?? null, note: (r.note as string) ?? null })),
    search,
    health: { open: num(issues?.open), high: num(issues?.high), checkedAt: isoOf(healthJob?.last_ok_at) },
    keywords: { write: num(targets?.write), improve: num(targets?.improve) },
    audit: a ? { id: num(a.id), domain: String(a.domain), kind: String(a.kind || 'other'), status: String(a.status), score: numOrNull(a.score), grade: (a.grade as string) ?? null, finishedAt: isoOf(a.finished_at) } : null
  };
}

/**
 * GET only, signed in. 200 { ok: true, score: { day, today, prev28, byDay, aiPointsFrom }, parts, modules, suggestions, published28,
 * search, health, keywords, audit } (scoreSummary and areaSummary). 503 before the migration.
 */
export async function summary(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    if (!(await sessionEmail(request, env))) return signedOut();
    try {
      const q = db(env);
      const [score, areas] = await Promise.all([scoreSummary(q, env), areaSummary(q, env)]);
      return json({ ok: true, ...score, ...areas });
    } catch (err) {
      if (missingTable(err)) return json({ ok: false, message: 'The content summary needs the database migration. Run it (INSTALL.md step 3), then reload.' }, 503);
      throw err;
    }
  });
}

export default summary;
