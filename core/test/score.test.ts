import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobIds, runJobNow } from '../server/jobs.ts';
import { computeScore, POSITION_FLOOR, scoreJob, summary, WEIGHTS } from '../server/score.ts';
import type { Query } from '../server/shared.ts';
import { insertAll, makeEnv, newDb, signIn, SITE, UA, type SeedEvent } from './helpers.ts';

// NOW is Oct 21 at noon in Chicago, so the score day is Oct 20.
const DAY = '2026-10-20';
const CHI = (hhmm: string, day = DAY) => new Date(`${day}T${hhmm}:00-05:00`);

async function addPrompt(q: Query, id: string, text: string, engines = ['chatgpt', 'perplexity', 'ai-mode']) {
  await q(`INSERT INTO a_prompts (id, text, engines, created_by) VALUES ($1, $2, $3::text[], 'person@sample.test')`, [id, text, engines]);
}
let n = 0;
async function addRun(q: Query, promptId: string, engine: string, state: 'cited' | 'miss' | 'failed', checkedAt = '2026-10-19T15:00:00Z') {
  const ok = state !== 'failed';
  await q(`INSERT INTO a_prompt_runs (prompt_id, engine, checked_at, ok, error, cited, named, sources, cost_micro) VALUES ($1, $2, $3::timestamptz, $4, $5, $6, $7, '[]'::jsonb, 0)`,
    [promptId, engine, new Date(new Date(checkedAt).getTime() + (n++) * 1000).toISOString(), ok, ok ? null : 'No answer.', ok ? state === 'cited' : null, ok ? false : null]);
}
const gsc = (q: Query, day: string, query: string, impressions: number, position: number) =>
  q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ($1::date, $2, '/p', 'DESKTOP', 0, $3, 0, $4)`, [day, query, impressions, position]);
let sn = 0;
const session = (visitor: string, pages: number, engagedMs = 0, o: Partial<SeedEvent> = {}): SeedEvent[] => {
  const s = `s${(++sn).toString(16).padStart(8, '0')}`;
  const base = { env: 'production', visitor, session: s, ua: UA.mac, path: '/', ...o };
  const out: SeedEvent[] = [];
  for (let i = 0; i < pages; i++) out.push({ ...base, ts: CHI(`1${i}:00`, (o as { day?: string }).day || DAY), type: 'pageview', path: i ? '/services' : '/' } as SeedEvent);
  if (engagedMs) out.push({ ...base, ts: CHI('13:30', (o as { day?: string }).day || DAY), type: 'engage', engaged_ms: engagedMs } as SeedEvent);
  return out;
};

async function setup() {
  const { q } = await newDb();
  return { q, env: makeEnv(q, { CRON_SECRET: 'cron-secret-value' }) };
}

test('a site with only AI data scores from AI alone, and the weights renormalize', async () => {
  const { q, env } = await setup();
  await addPrompt(q, 'psc1aaaaaaa', 'Who makes the best sample widgets');
  await addRun(q, 'psc1aaaaaaa', 'chatgpt', 'cited');
  await addRun(q, 'psc1aaaaaaa', 'perplexity', 'miss');
  await addRun(q, 'psc1aaaaaaa', 'ai-mode', 'miss');
  const c = (await computeScore(q, env, DAY))!;
  assert.equal(c.score, 33, 'one cited of three latest answers');
  assert.deepEqual(Object.keys(c.parts), ['ai'], 'search and engagement are left out, not scored 0');
  assert.deepEqual(c.parts.ai, { value: 0.3333, weight: 1, cited: 1, answers: 3 });
});

test('no data, no row', async () => {
  const { q, env } = await setup();
  assert.equal(await computeScore(q, env, DAY), null);
  const r = await runJobNow(q, env, new Request(`${SITE}/admin/api/cron`), 'score');
  assert.deepEqual([r.ran, r.error, /no data/i.test(String(r.note))], [true, null, true]);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_scores`, []))[0]!.n, 0);
  // A new site: Search Console connected with 0 rows, and answers that all failed. Still nothing, not a 0.
  await addPrompt(q, 'psc2aaaaaaa', 'Who makes the best sample widgets');
  await addRun(q, 'psc2aaaaaaa', 'chatgpt', 'failed');
  assert.equal(await computeScore(q, env, DAY), null, 'a failed answer is no answer');
  // Search Console rows with no impressions are no data either.
  await gsc(q, '2026-10-18', 'zero', 0, 5);
  assert.equal(await computeScore(q, env, DAY), null);
});

test('the score is 0 to 100 and matches a hand computation on fixed inputs', async () => {
  const { q, env } = await setup();
  assert.equal(POSITION_FLOOR, 30);
  assert.equal(WEIGHTS.search + WEIGHTS.ai + WEIGHTS.engagement, 1);
  // Search: query A has two days that weigh to position 3 (strength 27/30 = 0.9), B is 300 impressions at 15 (0.5),
  // C is at 40, below the floor (0). Rows outside the 28 days ending Oct 20 do not count.
  await gsc(q, '2026-10-19', 'a', 60, 2); await gsc(q, '2026-10-18', 'a', 40, 4.5);
  await gsc(q, '2026-10-10', 'b', 300, 15); await gsc(q, '2026-10-12', 'c', 50, 40);
  await gsc(q, '2026-09-22', 'd', 1000, 1); await gsc(q, '2026-10-21', 'e', 1000, 1);
  const search = (0.9 * 100 + 0.5 * 300 + 0) / 450;
  // AI: two cited of four latest ok answers. A failed check, an answer after the day, and an older answer do not count.
  await addPrompt(q, 'psc3aaaaaaa', 'Who makes the best sample widgets'); await addPrompt(q, 'psc4aaaaaaa', 'Where to buy sample widgets near me');
  await addRun(q, 'psc3aaaaaaa', 'chatgpt', 'miss', '2026-10-10T15:00:00Z'); await addRun(q, 'psc3aaaaaaa', 'chatgpt', 'cited');
  await addRun(q, 'psc3aaaaaaa', 'perplexity', 'miss'); await addRun(q, 'psc3aaaaaaa', 'perplexity', 'cited', '2026-10-21T06:00:00Z');
  await addRun(q, 'psc4aaaaaaa', 'chatgpt', 'cited'); await addRun(q, 'psc4aaaaaaa', 'perplexity', 'miss');
  await addRun(q, 'psc4aaaaaaa', 'ai-mode', 'failed'); await addRun(q, 'psc4aaaaaaa', 'perplexity', 'failed');
  // Engagement: 2 of 4 sessions on the day are engaged (two pages; 12 seconds). Internal, test and other-day sessions do not count.
  const ev = [...session('v1', 2), ...session('v2', 1, 12_000), ...session('v3', 1, 3_000), ...session('v4', 1),
    ...session('v5', 3).map(e => ({ ...e, is_test: true })), ...session('v6', 3, 0, { day: '2026-10-19' } as Partial<SeedEvent>)];
  await insertAll(q, ev);
  await insertAll(q, session('v7', 3)); await q(`UPDATE a_events SET is_internal = true WHERE visitor = 'v7'`, []);
  const full = (await computeScore(q, env, DAY))!;
  assert.equal(full.score, Math.round((0.5 * search + 0.35 * 0.5 + 0.15 * 0.5) * 100));
  assert.equal(full.score, 52);
  assert.deepEqual(full.parts.search, { value: 0.5333, weight: 0.5, queries: 3, impressions: 450, position: 15.1 });
  assert.deepEqual(full.parts.ai, { value: 0.5, weight: 0.35, cited: 2, answers: 4 });
  assert.deepEqual(full.parts.engagement, { value: 0.5, weight: 0.15, sessions: 4, engaged: 2 });
  // Without any tracked sessions the other two share the weight: (0.5 * s + 0.35 * 0.5) / 0.85.
  await q(`DELETE FROM a_events`, []);
  const two = (await computeScore(q, env, DAY))!;
  assert.equal(two.score, Math.round(((0.5 * search + 0.35 * 0.5) / 0.85) * 100));
  assert.deepEqual([two.parts.search!.weight, two.parts.ai!.weight, two.parts.engagement], [0.5882, 0.4118, undefined]);
  assert.ok(two.score >= 0 && two.score <= 100);
});

test('failed answers are left out of the AI part', async () => {
  const { q, env } = await setup();
  await addPrompt(q, 'psc5aaaaaaa', 'Who makes the best sample widgets');
  await addRun(q, 'psc5aaaaaaa', 'chatgpt', 'cited');
  await addRun(q, 'psc5aaaaaaa', 'perplexity', 'failed');
  await addRun(q, 'psc5aaaaaaa', 'ai-mode', 'failed');
  await addRun(q, 'psc5aaaaaaa', 'chatgpt', 'failed');   // the newest check failed: the earlier ok answer stands
  const c = (await computeScore(q, env, DAY))!;
  assert.deepEqual([c.score, c.parts.ai!.answers, c.parts.ai!.cited], [100, 1, 1], 'a dead engine does not drag the score down');
});

test('the score job computes yesterday, replaces its own row, and runs daily', async () => {
  const { q, env } = await setup();
  assert.ok(jobIds().includes('score'));
  assert.deepEqual([scoreJob.id, scoreJob.every, scoreJob.enabled(env)], ['score', 'daily', true]);
  await insertAll(q, [...session('v1', 2), ...session('v2', 1)]);
  const req = new Request(`${SITE}/admin/api/cron`);
  const r = await runJobNow(q, env, req, 'score');
  assert.deepEqual([r.ran, r.error, r.more], [true, null, false]);
  assert.deepEqual((await q(`SELECT day::text AS day, score FROM a_scores`, [])).map(x => [x.day, x.score]), [[DAY, 50]]);
  await insertAll(q, session('v3', 2));
  await q(`UPDATE a_jobs SET lease_until = NULL`, []);
  await runJobNow(q, env, req, 'score');
  assert.deepEqual((await q(`SELECT day::text AS day, score FROM a_scores`, [])).map(x => [x.day, x.score]), [[DAY, 67]], 'one row for the day, replaced');
});

test('GET content/summary: today, the score 28 days earlier, the days, and the parts', async () => {
  const { q, env } = await setup();
  const cookie = await signIn(env);
  const call = async (cookieValue: string | null = cookie, method = 'GET') => {
    const res = await summary(new Request(`${SITE}/admin/api/content/summary`, { method, headers: cookieValue ? { cookie: cookieValue } : {} }), env);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  assert.equal((await call(null)).status, 401);
  assert.equal((await call(cookie, 'POST')).status, 405);
  assert.deepEqual((await call()).body, { ok: true, score: { day: null, today: null, prev28: null, byDay: [] }, parts: null }, 'a new site has no score yet');
  const put = (day: string, score: number, parts: unknown = {}) => q(`INSERT INTO a_scores (day, score, parts) VALUES ($1::date, $2, $3::jsonb)`, [day, score, JSON.stringify(parts)]);
  await put('2026-09-20', 41); await put('2026-10-10', 55); await put('2026-10-20', 60, { ai: { value: 0.6, weight: 1, cited: 3, answers: 5 } });
  const r = (await call()).body;
  assert.equal(r.ok, true);
  assert.deepEqual(r.score, { day: '2026-10-20', today: 60, prev28: 41, byDay: [{ day: '2026-09-20', score: 41 }, { day: '2026-10-10', score: 55 }, { day: '2026-10-20', score: 60 }] },
    'the nearest row up to 3 days before the 28th day back');
  assert.deepEqual(r.parts, { ai: { value: 0.6, weight: 1, cited: 3, answers: 5 } });
  await q(`DELETE FROM a_scores WHERE day = '2026-09-20'`, []);
  assert.equal((await call()).body.score.prev28, null, 'nothing near 28 days back is null, not 0');
  await q(`DROP TABLE a_scores`, []);
  assert.equal((await call()).status, 503, 'before the migration it says so');
});
