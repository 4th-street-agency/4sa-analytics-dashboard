// The visibility score: one 0 to 100 number a day from three parts, kept in a_scores. Only comparable with the same
// site's own past scores, and not a benchmark. Ported from the Search Dashboard's score/compute.ts and history/queries.ts.
//   search       0.5   how high the site ranks on the queries that get impressions: Search Console, the 28 days ending that day.
//                      Each query scores (30 - position) / 30 above the floor (POSITION_FLOOR = 30, so position 30 and lower
//                      score 0), weighted by its share of the impressions.
//   ai           0.35  the cited share of the latest ok answer for each active prompt and engine, as of the end of that day
//   engagement   0.15  the engaged-visit rate for that day: sessions with two pageviews, 10 seconds engaged or a lead,
//                      the same definition as the Traffic page (data.ts WINDOW_SQL), on the site's own tracking
// A part with no data is left out and the weights renormalize over the parts that remain, so a missing part is never a 0.
// With no parts there is no row. A failed AI answer is "no answer" and is left out of the AI part (answers.ts latestOk).
//   computeScore(q, env, day)   { score, parts } for one day (YYYY-MM-DD in the site's time zone), or null with no data
//   scoreJob                    the `score` job (daily): computes yesterday's row and replaces it if it is already there
//   scoreSummary(q, env)        { score: { day, today, prev28, byDay }, parts } for GET /admin/api/content/summary
//   summary                     the content/summary route handler; Workstream 7 adds its fields to this answer
import { addDays, leadKinds, localDate, timezone, WINDOW_SQL } from './data.ts';
import { latestOk } from './answers.ts';
import { registerJob, type Job, type JobContext } from './jobs.ts';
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
  ai?: { value: number; weight: number; cited: number; answers: number };
  engagement?: { value: number; weight: number; sessions: number; engaged: number };
}
export interface Computed { score: number; parts: Parts }

const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
const num = (v: unknown) => Number(v ?? 0);
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

async function searchPart(q: Query, day: string): Promise<{ value: number; queries: number; impressions: number; position: number } | null> {
  const r = (await q(
    `WITH agg AS (
       SELECT query, sum(impressions)::float8 AS imp, sum(position::float8 * impressions) / sum(impressions) AS pos
       FROM a_gsc_rows WHERE day > ($1::date - $2::int) AND day <= $1::date
       GROUP BY query HAVING sum(impressions) > 0)
     SELECT count(*)::int AS queries, coalesce(sum(imp), 0)::float8 AS impressions, coalesce(sum(pos * imp) / nullif(sum(imp), 0), 0)::float8 AS position,
            coalesce(sum(greatest(0, ($3::float8 - least(pos, $3::float8)) / $3::float8) * imp) / nullif(sum(imp), 0), 0)::float8 AS share
     FROM agg`,
    [day, SEARCH_DAYS, POSITION_FLOOR]
  ))[0];
  return r && num(r.impressions) > 0 ? { value: num(r.share), queries: num(r.queries), impressions: num(r.impressions), position: num(r.position) } : null;
}

async function aiPart(q: Query, env: Env, day: string): Promise<{ value: number; cited: number; answers: number } | null> {
  const end = (await q(`SELECT ((($1::date) + 1)::timestamp AT TIME ZONE $2::text) AS t`, [day, timezone(env)]))[0]?.t;
  const rows = await latestOk(q, new Date(end as string).toISOString());
  return rows.length ? { value: rows.filter(a => a.cited).length / rows.length, cited: rows.filter(a => a.cited).length, answers: rows.length } : null;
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
  if (ai) parts.ai = { value: round4(ai.value), weight: w('ai'), cited: ai.cited, answers: ai.answers };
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
 * the nearest earlier one within 3 days), a point for each of the last 90 days that has one, and the latest day's parts.
 */
export async function scoreSummary(q: Query, env: Env): Promise<{ score: { day: string | null; today: number | null; prev28: number | null; byDay: Array<{ day: string; score: number }> }; parts: Parts | null }> {
  const since = addDays(localDate(nowOf(env), timezone(env)), -HISTORY_DAYS);
  const rows: Row[] = await q(`SELECT day::text AS day, score, parts FROM a_scores WHERE day >= $1::date ORDER BY day`, [since]);
  const byDay = rows.map(r => ({ day: String(r.day), score: num(r.score) }));
  const last = rows[rows.length - 1];
  if (!last) return { score: { day: null, today: null, prev28: null, byDay }, parts: null };
  const target = addDays(String(last.day), -28);
  const before = (await q(`SELECT score FROM a_scores WHERE day <= $1::date AND day >= ($1::date - 3) ORDER BY day DESC LIMIT 1`, [target]))[0];
  return { score: { day: String(last.day), today: num(last.score), prev28: before ? num(before.score) : null, byDay }, parts: parsed<Parts>(last.parts) };
}

/** GET only, signed in. 200 { ok: true, score: { day, today, prev28, byDay }, parts }. Workstream 7 adds its fields here. */
export async function summary(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    if (!(await sessionEmail(request, env))) return signedOut();
    try {
      return json({ ok: true, ...(await scoreSummary(db(env), env)) });
    } catch (err) {
      if (missingTable(err)) return json({ ok: false, message: 'The content summary needs the database migration. Run it (INSTALL.md step 3), then reload.' }, 503);
      throw err;
    }
  });
}

export default summary;
