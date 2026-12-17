import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobIds, runJobNow } from '../server/jobs.ts';
import { removeKeywords } from '../server/removed.ts';
import { computeScore, POSITION_FLOOR, scoreJob, scoreSummary, summary, WEIGHTS } from '../server/score.ts';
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
  assert.deepEqual(c.parts.ai, { value: 0.3333, weight: 1, cited: 1, answers: 3, basis: 'points', points: 1 });
});

test('the AI part is the mean of the points: a mention counts half, and first place counts as much as a link', async () => {
  const { q, env } = await setup();
  await addPrompt(q, 'psc6aaaaaaa', 'Who makes the best sample widgets', ['chatgpt', 'gemini', 'ai-mode', 'ai-overview', 'copilot']);
  for (const e of ['chatgpt', 'gemini', 'ai-mode', 'ai-overview', 'copilot']) await addRun(q, 'psc6aaaaaaa', e, 'miss');
  const set = (engine: string, to: string) => q(`UPDATE a_prompt_runs SET ${to} WHERE engine = $1`, [engine]);
  await set('chatgpt', `named = true, place = 1`); await set('gemini', `named = true, place = 3`); await set('ai-mode', `named = true`); await set('ai-overview', `cited = true`);
  const c = (await computeScore(q, env, DAY))!;
  assert.deepEqual(c.parts.ai, { value: 0.65, weight: 1, cited: 1, answers: 5, basis: 'points', points: 3.25 });
  assert.equal(c.score, 65);
  // Before the migration there is no place: a named answer is a mention.
  await q(`ALTER TABLE a_prompt_runs DROP COLUMN place, DROP COLUMN picks, DROP COLUMN answer_md`);
  assert.deepEqual((await computeScore(q, env, DAY))!.parts.ai, { value: 0.5, weight: 1, cited: 1, answers: 5, basis: 'points', points: 2.5 });
});

test('scoreSummary says the first stored day whose AI part is in points, and leaves the days before it as they were', async () => {
  const { q, env } = await setup();
  const put = (day: string, ai: unknown) => q(`INSERT INTO a_scores (day, score, parts) VALUES ($1::date, 50, $2::jsonb)`, [day, JSON.stringify(ai ? { ai } : {})]);
  await put('2026-10-16', { value: 0.5, weight: 1, cited: 1, answers: 2 }); await put('2026-10-17', null);
  assert.equal((await scoreSummary(q, env)).score.aiPointsFrom, null);
  await put('2026-10-18', { value: 0.5, weight: 1, cited: 1, answers: 2, basis: 'points', points: 1 });
  await put('2026-10-19', { value: 0.5, weight: 1, cited: 1, answers: 2, basis: 'points', points: 1 });
  assert.equal((await scoreSummary(q, env)).score.aiPointsFrom, '2026-10-18');
  await addPrompt(q, 'psc7aaaaaaa', 'Who makes the best sample widgets'); await addRun(q, 'psc7aaaaaaa', 'chatgpt', 'cited');
  await runJobNow(q, env, new Request(`${SITE}/admin/api/cron`), 'score');
  assert.deepEqual((await q(`SELECT parts FROM a_scores WHERE day = '2026-10-16'`))[0]!.parts, { ai: { value: 0.5, weight: 1, cited: 1, answers: 2 } });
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
  // C is at 40, below the floor (0). The newest Search Console day up to Oct 20 is Oct 19, so the window is the 28 days
  // Sep 22 to Oct 19: rows before it and after the score day do not count.
  await gsc(q, '2026-10-19', 'a', 60, 2); await gsc(q, '2026-10-18', 'a', 40, 4.5);
  await gsc(q, '2026-10-10', 'b', 300, 15); await gsc(q, '2026-10-12', 'c', 50, 40);
  await gsc(q, '2026-09-21', 'd', 1000, 1); await gsc(q, '2026-10-21', 'e', 1000, 1);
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
  assert.deepEqual(full.parts.ai, { value: 0.5, weight: 0.35, cited: 2, answers: 4, basis: 'points', points: 2 });
  assert.deepEqual(full.parts.engagement, { value: 0.5, weight: 0.15, sessions: 4, engaged: 2 });
  // Without any tracked sessions the other two share the weight: (0.5 * s + 0.35 * 0.5) / 0.85.
  await q(`DELETE FROM a_events`, []);
  const two = (await computeScore(q, env, DAY))!;
  assert.equal(two.score, Math.round(((0.5 * search + 0.35 * 0.5) / 0.85) * 100));
  assert.deepEqual([two.parts.search!.weight, two.parts.ai!.weight, two.parts.engagement], [0.5882, 0.4118, undefined]);
  assert.ok(two.score >= 0 && two.score <= 100);
});

test('the search part ends on the newest Search Console day, not on the score day', async () => {
  const { q, env } = await setup();
  // Google's data lags: the newest stored day is Oct 17, three days before the score day. The window is the 28 days
  // Sep 20 to Oct 17, so the row on Sep 20 counts and the one on Sep 19 does not. Ending on Oct 20 would drop Sep 20 to 22.
  await gsc(q, '2026-10-17', 'recent', 100, 3);
  await gsc(q, '2026-09-20', 'oldest day in the window', 200, 15);
  await gsc(q, '2026-09-19', 'just outside', 5000, 1);
  const c = (await computeScore(q, env, DAY))!;
  assert.deepEqual([c.parts.search!.queries, c.parts.search!.impressions], [2, 300]);
  assert.equal(c.parts.search!.value, Math.round(((0.9 * 100 + 0.5 * 200) / 300) * 10_000) / 10_000);
  // A later day stored after the score day never pulls the window forward.
  await gsc(q, '2026-10-21', 'tomorrow', 999, 1);
  assert.deepEqual((await computeScore(q, env, DAY))!.parts.search!.impressions, 300);
});

test('removing weak keywords does not raise the score', async () => {
  const { q, env } = await setup();
  await gsc(q, '2026-10-17', 'strong', 100, 2);
  await gsc(q, '2026-10-17', 'weak one', 300, 28);
  await gsc(q, '2026-10-17', 'site:other.test', 200, 25);
  const before = await computeScore(q, env, DAY);
  assert.deepEqual(await removeKeywords(q, env, ['weak one', 'site:other.test']), ['site:other.test', 'weak one']);
  assert.deepEqual(await computeScore(q, env, DAY), before);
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
  const fresh = (await call()).body;
  assert.deepEqual([fresh.ok, fresh.score, fresh.parts], [true, { day: null, today: null, prev28: null, byDay: [], aiPointsFrom: null }, null], 'a new site has no score yet');
  const put = (day: string, score: number, parts: unknown = {}) => q(`INSERT INTO a_scores (day, score, parts) VALUES ($1::date, $2, $3::jsonb)`, [day, score, JSON.stringify(parts)]);
  await put('2026-09-20', 41); await put('2026-10-10', 55); await put('2026-10-20', 60, { ai: { value: 0.6, weight: 1, cited: 3, answers: 5 } });
  const r = (await call()).body;
  assert.equal(r.ok, true);
  assert.deepEqual(r.score, { day: '2026-10-20', today: 60, prev28: 41, byDay: [{ day: '2026-09-20', score: 41 }, { day: '2026-10-10', score: 55 }, { day: '2026-10-20', score: 60 }], aiPointsFrom: null },
    'the nearest row up to 3 days before the 28th day back');
  assert.deepEqual(r.parts, { ai: { value: 0.6, weight: 1, cited: 3, answers: 5 } });
  await q(`DELETE FROM a_scores WHERE day = '2026-09-20'`, []);
  assert.equal((await call()).body.score.prev28, null, 'nothing near 28 days back is null, not 0');
  await q(`DROP TABLE a_scores`, []);
  assert.equal((await call()).status, 503, 'before the migration it says so');
});

test('GET content/summary on a new site: every area is there, empty, nothing is a 0 that means unknown, and no key is set', async () => {
  const { q, env } = await setup();
  const cookie = await signIn(env);
  const res = await summary(new Request(`${SITE}/admin/api/content/summary`, { headers: { cookie } }), env);
  const b = await res.json() as any;
  assert.equal(res.status, 200);
  assert.deepEqual(b.modules, { google: { configured: false, connected: false }, dataforseo: false, firecrawl: false, notion: false, monid: false });
  assert.deepEqual(b.suggestions, { counts: { suggested: 0, in_progress: 0, published: 0, dismissed: 0 }, open: 0, top: [] });
  assert.deepEqual(b.published28, []);
  assert.deepEqual(b.search, { clicks: 0, prev: null, impressions: 0, from: null, to: null }, 'no Search Console day: no window, and no previous figure');
  assert.deepEqual(b.health, { open: 0, high: 0, checkedAt: null }, 'never crawled');
  assert.deepEqual(b.keywords, { write: 0, improve: 0 });
  assert.equal(b.audit, null);
  assert.ok(!JSON.stringify(b).includes('NaN'));
});

test('GET content/summary on a full site: suggestions with the top three, published with verdicts, search against the 28 days before, health, keywords, audit', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret', DATAFORSEO_LOGIN: 'l', DATAFORSEO_PASSWORD: 'p', FIRECRAWL_API_KEY: 'fc', NOTION_TOKEN: 'nt', MONID_API_KEY: 'mk' });
  const cookie = await signIn(env);
  await q(`UPDATE a_google SET grant_sealed = 'sealed', property = 'sc-domain:sample.test' WHERE id = 1`);
  const gap = (title: string, o: Record<string, unknown> = {}) => q(`INSERT INTO a_gaps (kind, title, summary, priority, status, target_date, path, published_at, measure_after, measured_at, verdict, impact, created_by, created_at)
    VALUES ('manual', $1, '', $2, $3, $4::date, $5, $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10::jsonb, 'person@sample.test', $11::timestamptz)`,
    [title, o.priority || 'p2', o.status || 'suggested', o.target || null, o.path || null, o.pub || null, o.after || null, o.measured || null, o.verdict || null, o.note ? JSON.stringify({ note: o.note }) : null, o.created || '2026-10-01T12:00:00Z']);
  await gap('Low priority idea', { priority: 'p3' });
  await gap('Medium, scheduled', { priority: 'p2', target: '2026-11-02' });
  await gap('Medium, in progress', { priority: 'p2', status: 'in_progress' });
  await gap('High priority', { priority: 'p1' });
  await gap('Dropped', { status: 'dismissed' });
  await gap('Published last week', { status: 'published', path: '/new', pub: '2026-10-14T12:00:00Z', after: '2026-11-14T12:00:00Z' });
  await gap('Measured this month', { status: 'published', path: '/old', pub: '2026-09-01T12:00:00Z', after: '2026-10-02T12:00:00Z', measured: '2026-10-03T12:00:00Z', verdict: 'improved', note: 'Clicks up 20% (20 to 24).' });
  await gap('Long ago', { status: 'published', pub: '2026-06-01T12:00:00Z', after: '2026-07-02T12:00:00Z', measured: '2026-07-03T12:00:00Z', verdict: 'no_change' });
  // Search Console: newest day Oct 18. The 28 days Sep 21 to Oct 18 have 30 clicks; the 28 before, 20.
  await gsc(q, '2026-10-18', 'a', 100, 3); await q(`UPDATE a_gsc_rows SET clicks = 30`);
  await q(`INSERT INTO a_gsc_rows VALUES ('2026-09-01', 'b', '/p', 'MOBILE', 20, 80, 0.25, 5), ('2026-08-23', 'c', '/p', 'MOBILE', 99, 99, 1, 1)`);
  await q(`INSERT INTO a_site_issues (kind, url, severity) VALUES ('broken-page', 'https://sample.test/a', 'high'), ('missing-title', 'https://sample.test/b', 'medium'),
    ('long-title', 'https://sample.test/c', 'high')`);
  await q(`UPDATE a_site_issues SET resolved_at = now() WHERE url = 'https://sample.test/c'`);
  // Marked as intended on the Site health page: out of both counts here too.
  await q(`INSERT INTO a_site_issues (kind, url, severity, detail) VALUES ('noindex', 'https://sample.test/d', 'high', '{"ignored":{"by":"a@sample.test","at":"2026-10-18T12:00:00Z"}}')`);
  await q(`INSERT INTO a_jobs (id, last_ok_at) VALUES ('health', '2026-10-19T08:00:00Z')`);
  await q(`INSERT INTO a_keyword_targets (keyword, action, status) VALUES ('w1', 'write', 'open'), ('w2', 'write', 'open'), ('i1', 'improve', 'open'), ('w3', 'write', 'rejected'),
    ('site:a.test w4', 'write', 'open'), ('inurl:i2', 'improve', 'open')`); // a search operator is no target, even one stored before
  await q(`INSERT INTO a_audits (domain, status, result, created_by, finished_at) VALUES ('sample.test', 'done', '{"kind":"site","report":{"score":71,"grade":"C"}}', 'x', '2026-10-10T12:00:00Z'),
    ('rival.example', 'done', '{"kind":"competitor","report":{"score":80,"grade":"B"}}', 'x', '2026-10-12T12:00:00Z')`);
  const b = await (await summary(new Request(`${SITE}/admin/api/content/summary`, { headers: { cookie } }), env)).json() as any;
  assert.deepEqual(b.modules, { google: { configured: true, connected: true }, dataforseo: true, firecrawl: true, notion: true, monid: true });
  assert.deepEqual(b.suggestions.counts, { suggested: 3, in_progress: 1, published: 3, dismissed: 1 });
  assert.equal(b.suggestions.open, 4);
  assert.deepEqual(b.suggestions.top.map((g: any) => g.title), ['High priority', 'Medium, in progress', 'Medium, scheduled'], 'priority first, then in progress, then the date');
  assert.deepEqual(b.published28.map((g: any) => [g.title, g.verdict, g.note]), [['Published last week', null, null], ['Measured this month', 'improved', 'Clicks up 20% (20 to 24).']],
    'published or measured in the last 28 days, newest first; the one waiting has no verdict yet');
  assert.equal(b.published28[0].measureAfter, '2026-11-14T12:00:00.000Z');
  assert.deepEqual(b.search, { clicks: 30, prev: 20, impressions: 100, from: '2026-09-21', to: '2026-10-18' });
  assert.deepEqual(b.health, { open: 2, high: 1, checkedAt: '2026-10-19T08:00:00.000Z' });
  assert.deepEqual(b.keywords, { write: 2, improve: 1 });
  assert.deepEqual(b.audit, { id: b.audit.id, domain: 'sample.test', kind: 'site', status: 'done', score: 71, grade: 'C', finishedAt: '2026-10-10T12:00:00.000Z' }, 'the site\'s own audit before a newer competitor one');
});
