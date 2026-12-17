// Suggestions (Workstream 2): the detectors that raise them, the board and the calendar, impact measurement and briefs.
// The tables the detectors read (a_gsc_rows, a_prompt_runs, a_site_issues, a_keyword_targets) are seeded directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectAll, detectJob, raise, MIN_IMPRESSIONS, MIN_POSITION_DROP, RANK_CEILING } from '../server/detect.ts';
import { briefFor, slugOf } from '../server/brief.ts';
import { calendar, createGap, suggestions } from '../server/gaps.ts';
import { MATERIAL_CHANGE, MATERIAL_POSITION, MEASURE_DELAY_DAYS, MIN_IMPRESSIONS as MEASURE_MIN_IMPRESSIONS, measureAfterOf, measureJob, WINDOW_DAYS } from '../server/measure.ts';
import { putBack, removeKeywords } from '../server/removed.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

// ---------- Seeding ----------
/** Search Console rows: one row per day for each day in [from, to], impressions and clicks spread evenly. */
export async function gscDays(q: Query, query: string, page: string, from: string, to: string, impressions: number, position: number, clicks = 0) {
  const days: string[] = [];
  for (let d = new Date(from + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
  const per = Math.floor(impressions / days.length), extra = impressions - per * days.length;
  const cper = Math.floor(clicks / days.length), cextra = clicks - cper * days.length;
  for (const [i, day] of days.entries()) {
    const imp = per + (i < extra ? 1 : 0), cl = cper + (i < cextra ? 1 : 0);
    await q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ($1::date, $2, $3, 'mobile', $4, $5, $6, $7)`,
      [day, query, page, cl, imp, imp ? cl / imp : 0, position]);
  }
}
export async function promptRun(q: Query, promptId: string, engine: string, at: string, r: { ok: boolean; cited?: boolean; error?: string; sources?: unknown; excerpt?: string; brands?: string[] }) {
  await q(`INSERT INTO a_prompt_runs (prompt_id, engine, checked_at, ok, error, cited, named, sources, brands, excerpt, cost_micro)
    VALUES ($1, $2, $3::timestamptz, $4, $5, $6, NULL, $7::jsonb, $8::jsonb, $9, 100)`,
    [promptId, engine, at, r.ok, r.ok ? null : (r.error || 'The engine timed out.'), r.ok ? !!r.cited : null, JSON.stringify(r.sources || []), JSON.stringify(r.brands || []), r.excerpt || null]);
}
export async function prompt(q: Query, id: string, text: string) {
  await q(`INSERT INTO a_prompts (id, text, engines, created_by) VALUES ($1, $2, ARRAY['chatgpt','perplexity'], 'owner@sample.test')`, [id, text]);
}

// The latest Search Console day is Oct 19 (two days before NOW, as Google's data lags). This week is Oct 13 to 19,
// the week before is Oct 6 to 12.
const WEEK = ['2026-10-13', '2026-10-19'] as const, PRIOR = ['2026-10-06', '2026-10-12'] as const;
const kinds = (found: Array<{ kind: string; identity: string }>) => found.map(f => f.identity).sort();

test('the detector thresholds are the Search Dashboard\'s', () => {
  assert.deepEqual([MIN_IMPRESSIONS, MIN_POSITION_DROP, RANK_CEILING], [50, 3, 20]);
});

test('a query that fell 4 places with 60 impressions raises a ranking drop; 2 places or 40 impressions does not', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  await gscDays(q, 'fell four', 'https://sample.test/services', ...PRIOR, 60, 5);
  await gscDays(q, 'fell four', 'https://sample.test/services', ...WEEK, 60, 9);
  await gscDays(q, 'fell two', 'https://sample.test/about', ...PRIOR, 60, 5);
  await gscDays(q, 'fell two', 'https://sample.test/about', ...WEEK, 60, 7);
  await gscDays(q, 'too few', 'https://sample.test/faq', ...PRIOR, 40, 5);
  await gscDays(q, 'too few', 'https://sample.test/faq', ...WEEK, 40, 10);
  const found = await detectAll(q, env);
  assert.deepEqual(kinds(found), ['ranking-drop:fell four']);
  const d = found[0]!;
  assert.equal(d.kind, 'ranking-drop');
  assert.equal(d.path, '/services');
  assert.match(d.title, /"fell four" fell 4\.0 places/);
  assert.match(d.summary, /from 5\.0 to 9\.0/);
  assert.equal((d.evidence as any).query, 'fell four');
  assert.equal((d.evidence as any).impressions, 60);
});

test('a query past position 20 never raises', async () => {
  const { q } = await newDb();
  await gscDays(q, 'deep query', 'https://sample.test/blog', ...PRIOR, 400, 22);
  await gscDays(q, 'deep query', 'https://sample.test/blog', ...WEEK, 400, 35);
  assert.deepEqual(await detectAll(q, makeEnv(q)), []);
});

test('a query with a click rate under half the average at its position raises a low click rate suggestion', async () => {
  const { q } = await newDb();
  const from = '2026-09-22', to = '2026-10-19';
  // The band of positions 1 to 3 averages about 10% across these queries; "low ctr" gets 1 click in 200.
  await gscDays(q, 'healthy one', 'https://sample.test/a', from, to, 400, 2, 60);
  await gscDays(q, 'healthy two', 'https://sample.test/b', from, to, 400, 2.5, 40);
  await gscDays(q, 'low ctr', 'https://sample.test/c', from, to, 200, 2, 1);
  // Under the impressions floor: never raised, however low its click rate.
  await gscDays(q, 'rare', 'https://sample.test/d', from, to, 30, 2, 0);
  const found = await detectAll(q, makeEnv(q));
  assert.deepEqual(kinds(found), ['gsc-hilo:low ctr']);
  const e = found[0]!.evidence as any;
  assert.equal(e.clicks, 1);
  assert.ok(e.baselineCtr > 0.09 && e.ctr < e.baselineCtr / 2, JSON.stringify(e));
  assert.equal(found[0]!.path, '/c');
});

test('citation loss ignores a failed answer between two cited ones', async () => {
  const { q } = await newDb();
  await prompt(q, 'pkeep0001', 'best widget repair near me');
  await promptRun(q, 'pkeep0001', 'chatgpt', '2026-10-10T12:00:00Z', { ok: true, cited: true });
  await promptRun(q, 'pkeep0001', 'chatgpt', '2026-10-15T12:00:00Z', { ok: false });
  await promptRun(q, 'pkeep0001', 'chatgpt', '2026-10-20T12:00:00Z', { ok: true, cited: true });
  // A failed answer after a cited one is no answer, not a loss.
  await promptRun(q, 'pkeep0001', 'perplexity', '2026-10-10T12:00:00Z', { ok: true, cited: true });
  await promptRun(q, 'pkeep0001', 'perplexity', '2026-10-20T12:00:00Z', { ok: false });
  assert.deepEqual(await detectAll(q, makeEnv(q)), []);
  // Cited, then answered without citing: a loss, on that engine only.
  await prompt(q, 'plost0001', 'who repairs widgets');
  await promptRun(q, 'plost0001', 'chatgpt', '2026-10-10T12:00:00Z', { ok: true, cited: true });
  await promptRun(q, 'plost0001', 'chatgpt', '2026-10-15T12:00:00Z', { ok: false });
  await promptRun(q, 'plost0001', 'chatgpt', '2026-10-20T12:00:00Z', { ok: true, cited: false });
  const found = await detectAll(q, makeEnv(q));
  assert.deepEqual(kinds(found), ['citation-loss:plost0001:chatgpt']);
  assert.match(found[0]!.title, /No longer cited on ChatGPT/);
  assert.equal((found[0]!.evidence as any).promptId, 'plost0001');
});

test('three failures in a row raise an engine failure', async () => {
  const { q } = await newDb();
  await prompt(q, 'pfail0001', 'a question');
  await promptRun(q, 'pfail0001', 'perplexity', '2026-10-17T12:00:00Z', { ok: true, cited: false });
  for (const day of ['18', '19', '20']) await promptRun(q, 'pfail0001', 'perplexity', `2026-10-${day}T12:00:00Z`, { ok: false, error: 'Perplexity timed out (504).' });
  // Two failures and then an answer: not raised.
  for (const day of ['17', '18']) await promptRun(q, 'pfail0001', 'chatgpt', `2026-10-${day}T12:00:00Z`, { ok: false });
  await promptRun(q, 'pfail0001', 'chatgpt', '2026-10-19T12:00:00Z', { ok: true, cited: false });
  const found = await detectAll(q, makeEnv(q));
  assert.deepEqual(kinds(found), ['engine-failure:perplexity']);
  assert.equal(found[0]!.priority, 'p1');
  assert.match(found[0]!.summary, /504/);
});

test('high severity site issues and the top 5 open write targets raise suggestions', async () => {
  const { q } = await newDb();
  await q(`INSERT INTO a_site_issues (kind, url, severity, detail) VALUES ('broken-page', 'https://sample.test/old', 'high', '{"status":404}'),
    ('missing-alt', 'https://sample.test/', 'low', '{}'), ('noindex', 'https://sample.test/fixed', 'high', '{}')`);
  await q(`UPDATE a_site_issues SET resolved_at = now() WHERE url = 'https://sample.test/fixed'`);
  // Marked as intended: nobody is asked to fix it.
  await q(`INSERT INTO a_site_issues (kind, url, severity, detail) VALUES ('noindex', 'https://sample.test/private', 'high', '{"ignored":{"by":"a@sample.test","at":"2026-10-18T12:00:00Z"}}')`);
  for (let i = 1; i <= 7; i++) {
    await q(`INSERT INTO a_keyword_targets (keyword, action) VALUES ($1, 'write')`, [`keyword ${i}`]);
    await q(`INSERT INTO a_keywords (keyword, volume) VALUES ($1, $2)`, [`keyword ${i}`, i * 100]);
  }
  await q(`INSERT INTO a_keyword_targets (keyword, action, page) VALUES ('improve me', 'improve', 'https://sample.test/x')`);
  await q(`INSERT INTO a_keyword_targets (keyword, action, status) VALUES ('rejected one', 'write', 'rejected')`);
  await q(`INSERT INTO a_keywords (keyword, volume) VALUES ('improve me', 9000), ('rejected one', 9000)`);
  const found = await detectAll(q, makeEnv(q));
  assert.deepEqual(kinds(found), ['keyword-target:keyword 3', 'keyword-target:keyword 4', 'keyword-target:keyword 5', 'keyword-target:keyword 6',
    'keyword-target:keyword 7', 'site-issue:broken-page:https://sample.test/old']);
  const issue = found.find(f => f.kind === 'site-issue')!;
  assert.equal(issue.path, '/old');
  assert.match(issue.title, /broken page/i);
});

test('the same finding is not raised twice, until its suggestion is closed and 28 days pass', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, {}, clock);
  await gscDays(q, 'fell four', 'https://sample.test/services', ...PRIOR, 60, 5);
  await gscDays(q, 'fell four', 'https://sample.test/services', ...WEEK, 60, 9);
  const run = async () => detectJob.run({ q, env, request: new Request('https://sample.test/admin/api/cron'), deadline: Date.now() + 60_000 });
  const first = await run();
  assert.match(first.note || '', /Raised 1 suggestion/);
  await run();
  const gaps = await q(`SELECT id, kind, status, created_by, evidence->>'identity' AS identity FROM a_gaps`);
  assert.equal(gaps.length, 1, 'raised once');
  assert.deepEqual([gaps[0]!.kind, gaps[0]!.status, gaps[0]!.identity], ['ranking-drop', 'suggested', 'ranking-drop:fell four']);
  const alerts = await q(`SELECT identity, gap_id FROM a_alerts`);
  assert.deepEqual(alerts.map(a => [a.identity, Number(a.gap_id)]), [['ranking-drop:fell four', Number(gaps[0]!.id)]]);
  // Open for 40 days: still not raised again.
  clock.now = new Date(NOW.getTime() + 40 * 86_400_000);
  await run();
  assert.equal((await q(`SELECT id FROM a_gaps`)).length, 1, 'an open suggestion holds its finding');
  // Dismissed today: not for another 28 days.
  await q(`UPDATE a_gaps SET status = 'dismissed', updated_at = $1::timestamptz`, [clock.now.toISOString()]);
  clock.now = new Date(clock.now.getTime() + 27 * 86_400_000);
  await run();
  assert.equal((await q(`SELECT id FROM a_gaps`)).length, 1, 'closed 27 days ago');
  clock.now = new Date(clock.now.getTime() + 2 * 86_400_000);
  await run();
  const after = await q(`SELECT id, status FROM a_gaps ORDER BY id`);
  assert.deepEqual(after.map(g => g.status), ['dismissed', 'suggested'], 'raised again 29 days after it was closed');
  assert.equal(Number((await q(`SELECT gap_id FROM a_alerts`))[0]!.gap_id), Number(after[1]!.id), 'the alert points at the new suggestion');
});

test('an empty site raises nothing', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  assert.deepEqual(await detectAll(q, env), []);
  const r = await raise(q, env, []);
  assert.deepEqual(r, { raised: 0, held: 0 });
  const job = await detectJob.run({ q, env, request: new Request('https://sample.test/admin/api/cron'), deadline: Date.now() + 60_000 });
  assert.equal(job.more, false);
  assert.equal((await q(`SELECT id FROM a_gaps`)).length, 0);
});

// ---------- The board and the calendar (Task 2.2) ----------
type Call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
export function caller(env: Env, cookie: string): Call {
  return async (method, path, body, headers = {}) => {
    const h: Record<string, string> = { cookie, origin: SITE, ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    const req = new Request(`${SITE}/admin/api/${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await (path.startsWith('content/calendar') ? calendar : suggestions)(req, env);
    return { status: res.status, body: await res.json() };
  };
}
const DAY = 86_400_000;

test('a manual suggestion moves through the statuses and publishing sets the measure date 31 days on', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, {}, clock);
  let call = caller(env, await signIn(env));
  const bad = await call('POST', 'content/suggestions', { title: '  ' });
  assert.deepEqual([bad.status, bad.body.ok, bad.body.field], [400, false, 'title']);
  const made = await call('POST', 'content/suggestions', { title: 'A page on widget rental', summary: 'Buyers ask for it.', path: '/widget-rental', priority: 'p1' });
  assert.equal(made.status, 201);
  const g = made.body.gap;
  assert.deepEqual([g.kind, g.status, g.priority, g.path, g.createdBy, g.targetDate], ['manual', 'suggested', 'p1', '/widget-rental', 'person@sample.test', null]);
  const start = await call('PUT', `content/suggestions?id=${g.id}`, { status: 'in_progress', target_date: '2026-11-03' });
  assert.deepEqual([start.status, start.body.gap.status, start.body.gap.targetDate, start.body.gap.publishedAt], [200, 'in_progress', '2026-11-03', null]);
  clock.now = new Date(NOW.getTime() + 2 * DAY);
  call = caller(env, await signIn(env)); // a session lasts 12 hours
  const pub = await call('PUT', `content/suggestions?id=${g.id}`, { status: 'published', published_url: 'https://sample.test/widget-rental' });
  assert.equal(pub.body.gap.status, 'published');
  assert.equal(pub.body.gap.publishedAt, clock.now.toISOString());
  assert.equal(pub.body.gap.measureAfter, new Date(clock.now.getTime() + 31 * DAY).toISOString());
  assert.equal(pub.body.gap.publishedUrl, 'https://sample.test/widget-rental');
  // Saving it as published again keeps the first publish date.
  clock.now = new Date(NOW.getTime() + 5 * DAY);
  call = caller(env, await signIn(env));
  const again = await call('PUT', `content/suggestions?id=${g.id}`, { status: 'published', priority: 'p2' });
  assert.equal(again.body.gap.publishedAt, new Date(NOW.getTime() + 2 * DAY).toISOString());
  assert.equal(again.body.gap.priority, 'p2');
  // Moved back before it was measured: the measure date is cleared, so it is not measured.
  const back = await call('PUT', `content/suggestions?id=${g.id}`, { status: 'in_progress' });
  assert.deepEqual([back.body.gap.status, back.body.gap.publishedAt, back.body.gap.measureAfter], ['in_progress', null, null]);
  const list = await call('GET', 'content/suggestions');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.counts, { suggested: 0, in_progress: 1, published: 0, dismissed: 0 });
  assert.equal(list.body.gaps.length, 1);
  assert.equal(list.body.today, '2026-10-26');
  assert.equal((await call('PUT', 'content/suggestions?id=999', { status: 'published' })).status, 404);
  assert.equal((await call('PUT', `content/suggestions?id=${g.id}`, { status: 'shipped' })).body.field, 'status');
  assert.equal((await call('PUT', `content/suggestions?id=${g.id}`, { target_date: '2026-02-30' })).body.field, 'target_date');
});

test('dismiss keeps the row', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const call = caller(env, await signIn(env));
  const g = (await call('POST', 'content/suggestions', { title: 'An idea to drop' })).body.gap;
  const del = await call('DELETE', `content/suggestions?id=${g.id}`);
  assert.deepEqual([del.status, del.body.gap.status], [200, 'dismissed']);
  const rows = await q(`SELECT status FROM a_gaps WHERE id = $1`, [g.id]);
  assert.deepEqual(rows.map(r => r.status), ['dismissed']);
  const list = await call('GET', 'content/suggestions');
  assert.equal(list.body.gaps.length, 0);
  assert.deepEqual(list.body.dismissed.map((x: any) => x.id), [g.id]);
  assert.equal(list.body.counts.dismissed, 1);
  const restored = await call('PUT', `content/suggestions?id=${g.id}`, { status: 'suggested' });
  assert.equal(restored.body.gap.status, 'suggested');
});

test('a competitor gap from another workstream keeps its kind and evidence', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const call = caller(env, await signIn(env));
  const made = await call('POST', 'content/suggestions', { kind: 'competitor-gap', title: 'Rivals rank for "widget cost"', evidence: { domain: 'rival.example', keywords: ['widget cost'] } });
  assert.equal(made.status, 201);
  assert.equal(made.body.gap.kind, 'competitor-gap');
  assert.deepEqual(made.body.gap.evidence, { domain: 'rival.example', keywords: ['widget cost'] });
  assert.equal((await call('POST', 'content/suggestions', { kind: 'ranking-drop', title: 'Not from a person' })).body.field, 'kind');
  assert.equal((await call('POST', 'content/suggestions', { title: 'Too much', evidence: { x: 'y'.repeat(9000) } })).body.field, 'evidence');
});

test('suggestions need a session, same origin writes and JSON, and say when the migration has not run', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const cookie = await signIn(env);
  assert.equal((await caller(env, '')('GET', 'content/suggestions')).status, 401);
  assert.equal((await caller(env, cookie)('POST', 'content/suggestions', { title: 'x x x' }, { origin: 'https://evil.example' })).status, 403);
  const raw = await suggestions(new Request(`${SITE}/admin/api/content/suggestions`, { method: 'POST', headers: { cookie, origin: SITE, 'content-type': 'text/plain' }, body: '{"title":"abc"}' }), env);
  assert.equal(raw.status, 415);
  await q(`DROP TABLE a_gaps`);
  const r = await caller(env, cookie)('GET', 'content/suggestions');
  assert.equal(r.status, 503);
  assert.match(r.body.message, /migration/);
  assert.equal((await caller(env, cookie)('GET', 'content/calendar')).status, 503);
});

test('the router sends content/suggestions and content/calendar to these handlers', async () => {
  const { handle } = await import('../server/router.ts');
  const { q } = await newDb();
  const env = makeEnv(q);
  const cookie = await signIn(env);
  for (const p of ['content/suggestions', 'content/calendar']) {
    assert.equal((await handle(new Request(`${SITE}/admin/api/${p}`), env)).status, 401, `${p} signed out`);
    const res = await handle(new Request(`${SITE}/admin/api/${p}`, { headers: { cookie } }), env);
    assert.deepEqual([res.status, (await res.json() as any).ok], [200, true], p);
  }
});

test('the calendar month lists target dates in the site time zone', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, {}, clock);
  let call = caller(env, await signIn(env));
  const a = (await call('POST', 'content/suggestions', { title: 'Scheduled for November' })).body.gap;
  const b = (await call('POST', 'content/suggestions', { title: 'Published on Halloween night' })).body.gap;
  const c = (await call('POST', 'content/suggestions', { title: 'Not scheduled yet' })).body.gap;
  const d = (await call('POST', 'content/suggestions', { title: 'Overdue piece' })).body.gap;
  await call('PUT', `content/suggestions?id=${a.id}`, { target_date: '2026-11-03' });
  await call('PUT', `content/suggestions?id=${d.id}`, { target_date: '2026-10-05' });
  // 10 PM on Oct 31 in Chicago is already Nov 1 in UTC: it is on Oct 31 here.
  clock.now = new Date('2026-11-01T03:00:00Z');
  call = caller(env, await signIn(env));
  await call('PUT', `content/suggestions?id=${b.id}`, { status: 'published', target_date: '2026-11-20' });
  clock.now = new Date(NOW);
  call = caller(env, await signIn(env));
  const oct = await call('GET', 'content/calendar?month=2026-10');
  assert.equal(oct.status, 200);
  assert.deepEqual([oct.body.month, oct.body.label, oct.body.prev, oct.body.next, oct.body.today, oct.body.days.length], ['2026-10', 'October 2026', '2026-09', '2026-11', '2026-10-21', 31]);
  const on = (body: any, day: string) => body.days.find((x: any) => x.day === day).gaps.map((g: any) => [g.id, g.dateKind, g.overdue]);
  assert.deepEqual(on(oct.body, '2026-10-31'), [[b.id, 'published', false]]);
  assert.deepEqual(on(oct.body, '2026-10-05'), [[d.id, 'target', true]]);
  const nov = await call('GET', 'content/calendar?month=2026-11');
  assert.deepEqual(on(nov.body, '2026-11-03'), [[a.id, 'target', false]]);
  assert.deepEqual(on(nov.body, '2026-11-20'), [], 'a published piece sits on its publish day, not its target');
  assert.deepEqual(nov.body.unscheduled.map((g: any) => g.id), [c.id]);
  const now = await call('GET', 'content/calendar');
  assert.equal(now.body.month, '2026-10', 'the current month in the site time zone');
  assert.equal((await call('GET', 'content/calendar?month=2026-13')).status, 400);
});

// ---------- Impact measurement (Task 2.3) ----------
// Published Sep 1 (Chicago), measured after Oct 2 (31 days on). Before: the 28 days before publishing, Aug 4 to Aug 31.
// After: the 28 days from the publish day, Sep 1 to Sep 28. The windows never overlap, so each span counts once.
const GOOGLE = { GOOGLE_OAUTH_CLIENT_ID: 'client-id', GOOGLE_OAUTH_CLIENT_SECRET: 'client-secret' };
async function measured(spans: Array<[number, number]>, opts: { path?: string | null; google?: boolean } = {}) {
  const { q } = await newDb();
  const env = makeEnv(q, opts.google === false ? {} : GOOGLE);
  if (opts.google !== false) await q(`UPDATE a_google SET grant_sealed = 'sealed', property = 'sc-domain:sample.test' WHERE id = 1`);
  const page = 'https://sample.test/guide/';
  const [[ib, cb], [ia, ca]] = spans as [[number, number], [number, number]];
  await gscDays(q, 'widget guide', page, '2026-08-04', '2026-08-31', ib, 5, cb);
  await gscDays(q, 'widget guide', page, '2026-09-01', '2026-09-28', ia, 5, ca);
  // Another page's rows never count.
  await gscDays(q, 'other', 'https://sample.test/other', '2026-08-04', '2026-09-28', 5000, 3, 900);
  const id = Number((await q(`INSERT INTO a_gaps (kind, title, summary, status, path, published_at, measure_after, created_by)
    VALUES ('manual', 'A guide', '', 'published', $1, '2026-09-01T17:00:00Z', '2026-10-02T17:00:00Z', 'person@sample.test') RETURNING id`, [opts.path === undefined ? '/guide' : opts.path]))[0]!.id);
  const run = () => measureJob.run({ q, env, request: new Request(`${SITE}/admin/api/cron`), deadline: Date.now() + 60_000 });
  const read = async () => (await q(`SELECT verdict, impact, measured_at FROM a_gaps WHERE id = $1`, [id]))[0]!;
  return { q, env, id, run, read };
}

test('the measurement constants: 28 day windows, measured 31 days after publishing (28 days plus Google\'s 3 day lag)', () => {
  assert.deepEqual([MEASURE_DELAY_DAYS, WINDOW_DAYS, MEASURE_MIN_IMPRESSIONS, MATERIAL_CHANGE, MATERIAL_POSITION], [31, 28, 30, 0.1, 1.0]);
  assert.equal(measureAfterOf(new Date('2026-09-01T17:00:00Z')).toISOString(), '2026-10-02T17:00:00.000Z');
});

test('impact windows: before is the 28 days before publishing, after is the 28 days from publishing, with no overlap', async () => {
  // Every impression and click before publishing is in the before window only; every one from the publish day on is in
  // the after window only. An after window that reached back before the publish day would count before rows twice.
  const m = await measured([[280, 28], [560, 84]]);
  await m.run();
  const impact = (await m.read()).impact as any;
  assert.deepEqual(impact.windows, { before: { from: '2026-08-04', to: '2026-08-31' }, after: { from: '2026-09-01', to: '2026-09-28' } });
  assert.deepEqual([impact.before.impressions, impact.before.clicks], [280, 28]);
  assert.deepEqual([impact.after.impressions, impact.after.clicks], [560, 84]);
});

test('a page whose clicks rose 20% with 100 impressions before is improved', async () => {
  // Before: 100 impressions and 20 clicks. After: 100 impressions and 24 clicks.
  const m = await measured([[100, 20], [100, 24]]);
  const r = await m.run();
  assert.match(r.note || '', /Measured 1 suggestion/);
  const g = await m.read(), impact = g.impact as any;
  assert.equal(g.verdict, 'improved');
  assert.deepEqual([impact.before.impressions, impact.before.clicks, impact.after.impressions, impact.after.clicks], [100, 20, 100, 24]);
  assert.deepEqual(impact.windows, { before: { from: '2026-08-04', to: '2026-08-31' }, after: { from: '2026-09-01', to: '2026-09-28' } });
  assert.match(impact.note, /Clicks up 20% \(20 to 24\)/);
});

test('a 5% change is no change', async () => {
  const m = await measured([[100, 20], [100, 21]]);
  await m.run();
  const g = await m.read();
  assert.equal(g.verdict, 'no_change');
  assert.match((g.impact as any).note, /within 10%/);
});

test('under 30 impressions before is inconclusive', async () => {
  const m = await measured([[25, 5], [200, 60]]);
  await m.run();
  const g = await m.read();
  assert.equal(g.verdict, 'inconclusive');
  assert.match((g.impact as any).note, /Only 25 impressions/);
});

test('a measured gap is not measured again', async () => {
  const m = await measured([[100, 20], [100, 24]]);
  await m.run();
  const first = await m.read();
  await m.q(`UPDATE a_gsc_rows SET clicks = 0 WHERE page = 'https://sample.test/guide/'`);
  const again = await m.run();
  const second = await m.read();
  assert.equal(second.verdict, 'improved', 'the verdict is stored once');
  assert.equal(new Date(second.measured_at as string).toISOString(), new Date(first.measured_at as string).toISOString());
  assert.match(again.note || '', /Nothing to measure/);
});

test('measuring waits for Search Console, and a suggestion with no page is inconclusive', async () => {
  const off = await measured([[100, 20], [100, 24]], { google: false });
  const r = await off.run();
  assert.match(r.note || '', /Search Console/);
  assert.equal((await off.read()).verdict, null, 'nothing is judged without Search Console');
  const nopath = await measured([[100, 20], [100, 24]], { path: null });
  await nopath.run();
  const g = await nopath.read();
  assert.equal(g.verdict, 'inconclusive');
  assert.match((g.impact as any).note, /no page/i);
  // Search Console has not sent the last days of the after window yet: wait for them.
  const early = await measured([[100, 20], [100, 24]]);
  await early.q(`DELETE FROM a_gsc_rows WHERE day > '2026-09-18'`);
  await early.q(`UPDATE a_gaps SET measure_after = '2026-10-19T17:00:00Z', published_at = '2026-09-18T17:00:00Z'`);
  await early.run();
  assert.equal((await early.read()).verdict, null, 'waits while Search Console lags');
});

// ---------- Briefs (Task 2.4) ----------
const HEADINGS = ['## 1. Goal', '## 2. Who ranks or is cited now', '## 3. What the answers and results say', '## 4. Brands named', '## 5. The page to build', '## 6. Facts to use', '## 7. Done means'];
const headingsIn = (md: string) => md.split('\n').filter(l => l.startsWith('## '));
const SITEMAP = `<?xml version="1.0"?><urlset><url><loc>https://sample.test/</loc></url><url><loc>https://sample.test/services</loc></url>
  <url><loc>https://sample.test/services/widget-repair</loc></url><url><loc>https://sample.test/about</loc></url><url><loc>https://other.example/widget</loc></url></urlset>`;
/** env.fetch that answers the site's sitemap and records every URL asked for. */
function sitemapFetch(seen: string[], body = SITEMAP, status = 200): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const u = String(input instanceof Request ? input.url : input);
    seen.push(u);
    return u.endsWith('/sitemap.xml') ? new Response(body, { status, headers: { 'content-type': 'application/xml' } }) : new Response('not found', { status: 404 });
  }) as typeof fetch;
}

test('a ranking-drop brief names the query, the page, its before and after numbers and the seven headings in order', async () => {
  const { q } = await newDb();
  const seen: string[] = [];
  const env = makeEnv(q, { fetch: sitemapFetch(seen) });
  await gscDays(q, 'widget repair', 'https://sample.test/services', ...PRIOR, 60, 5, 6);
  await gscDays(q, 'widget repair', 'https://sample.test/services', ...WEEK, 60, 9, 2);
  await gscDays(q, 'widget repair prices', 'https://sample.test/services', ...WEEK, 40, 7, 1);
  await raise(q, env, await detectAll(q, env));
  const id = Number((await q(`SELECT id FROM a_gaps`))[0]!.id);
  const md = await briefFor(q, env, id, 'https://sample.test');
  assert.deepEqual(headingsIn(md), HEADINGS);
  assert.match(md, /^# Brief: "widget repair" fell 4\.0 places in Google/);
  assert.match(md, /"widget repair"/);
  assert.match(md, /\/services\b/);
  assert.match(md, /from 5\.0 to 9\.0/);
  assert.match(md, /AGENTS\.md and any other agent instructions/);
  assert.match(md, /no em dashes or en dashes/i);
  assert.match(md, /\/services\/widget-repair/, 'a related page from the sitemap');
  assert.doesNotMatch(md, /other\.example/, 'only this site\'s pages');
  assert.match(md, /widget repair prices/, 'the page\'s other searches');
  assert.ok(seen.includes('https://sample.test/sitemap.xml'), seen.join(', '));
  assert.match(md, /31 days after it is published, Search Console compares the page: the 28 days before publishing against the 28 days from the day it was published\./, 'done means names the windows as measured');
  assert.equal((await q(`SELECT brief_md FROM a_gaps WHERE id = $1`, [id]))[0]!.brief_md, md, 'stored with the suggestion');
});

test('a brief reads the sitemap the robots.txt Sitemap lines name, on this host', async () => {
  const { q } = await newDb();
  const seen: string[] = [];
  const pages = `<?xml version="1.0"?><urlset><url><loc>https://sample.test/services/widget-repair-guide</loc></url><url><loc>https://sample.test/about</loc></url></urlset>`;
  const env = makeEnv(q, { fetch: (async (input: RequestInfo | URL) => {
    const u = String(input instanceof Request ? input.url : input);
    seen.push(u);
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n\nSitemap: https://cdn.other.example/maps/pages.xml\n', { status: 200 });
    if (u === 'https://sample.test/maps/pages.xml') return new Response(pages, { status: 200, headers: { 'content-type': 'application/xml' } });
    return new Response('not found', { status: 404 });
  }) as typeof fetch });
  await gscDays(q, 'widget repair', 'https://sample.test/services', ...PRIOR, 60, 5, 6);
  await gscDays(q, 'widget repair', 'https://sample.test/services', ...WEEK, 60, 9, 2);
  await raise(q, env, await detectAll(q, env));
  const id = Number((await q(`SELECT id FROM a_gaps`))[0]!.id);
  const md = await briefFor(q, env, id, 'https://sample.test');
  assert.match(md, /\/services\/widget-repair-guide/, 'a page from the sitemap robots.txt names');
  assert.ok(seen.includes('https://sample.test/maps/pages.xml'), seen.join(', '));
  assert.ok(!seen.some(u => u.includes('other.example')), 'nothing is fetched from another host');
  assert.ok(!seen.includes('https://sample.test/sitemap.xml'), 'the robots.txt sitemap is used instead of the default path');
});

test('a brief never contains an em or en dash', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { fetch: sitemapFetch([]) });
  await prompt(q, 'pdash0001', 'best widget shop \u2014 near me');
  await promptRun(q, 'pdash0001', 'chatgpt', '2026-10-10T12:00:00Z', { ok: true, cited: true });
  await promptRun(q, 'pdash0001', 'chatgpt', '2026-10-20T12:00:00Z', { ok: true, cited: false, excerpt: 'Open 9\u20135 \u2014 the best \u2013 shops are these.',
    sources: [{ domain: 'rival.example', url: 'https://rival.example/shops', title: 'Shops \u2014 a list' }], brands: ['Rival Shop', 'Other Co'] });
  await raise(q, env, await detectAll(q, env));
  const id = Number((await q(`SELECT id FROM a_gaps`))[0]!.id);
  await q(`UPDATE a_gaps SET title = title || ' \u2014 again', summary = 'Lost \u2013 twice'`);
  const md = await briefFor(q, env, id, 'https://sample.test');
  assert.doesNotMatch(md, /[\u2013\u2014]/);
  assert.deepEqual(headingsIn(md), HEADINGS);
  assert.match(md, /rival\.example/, 'who is cited now');
  assert.match(md, /9 to 5/, 'a range keeps its meaning');
  assert.match(md, /Rival Shop/);
  assert.match(md, /> /, 'the answer is quoted');
});

test('a brief for a gap with no evidence still renders the headings with "Not known yet"', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { fetch: (async () => { throw new Error('offline'); }) as unknown as typeof fetch });
  const g = await createGap(q, env, { title: 'An idea with nothing behind it' }, 'person@sample.test');
  assert.ok(g.ok);
  const md = await briefFor(q, env, g.gap.id, 'https://sample.test');
  assert.deepEqual(headingsIn(md), HEADINGS);
  const sections = md.split('\n## ').slice(1);
  for (const s of sections.slice(1, 6)) assert.match(s, /Not known yet/, s.split('\n')[0]);
  assert.match(md, /## 6\. Facts to use\n\nNot known yet\./);
  await assert.rejects(briefFor(q, env, 9999, 'https://sample.test'), /no longer exists/);
});

test('GET ?id=&brief=1 answers the brief as Markdown with its file name', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { fetch: sitemapFetch([]) });
  const call = caller(env, await signIn(env));
  const g = (await call('POST', 'content/suggestions', { title: 'Repair or replace: a guide!', path: '/repair-or-replace' })).body.gap;
  const r = await call('GET', `content/suggestions?id=${g.id}&brief=1`);
  assert.equal(r.status, 200);
  assert.equal(r.body.filename, 'brief-repair-or-replace-a-guide.md');
  assert.deepEqual(headingsIn(r.body.markdown), HEADINGS);
  assert.match(r.body.markdown, /\/repair-or-replace/);
  assert.equal((await call('GET', 'content/suggestions?id=999&brief=1')).status, 404);
  assert.equal(slugOf('  ', 7), 'suggestion-7');
});

// ---------- Removed and operator queries ----------

test('a removed or operator query raises no ranking drop and no low click rate finding, and others are found as before', async () => {
  const { q } = await newDb(), env = makeEnv(q);
  for (const query of ['fell one', 'Fell  Two', 'site:other.test']) {
    await gscDays(q, query, 'https://sample.test/services', ...PRIOR, 60, 5, 3);
    await gscDays(q, query, 'https://sample.test/services', ...WEEK, 60, 9, 3);
  }
  const from = '2026-09-22', to = '2026-10-19';
  await gscDays(q, 'healthy one', 'https://sample.test/a', from, to, 400, 2, 60);
  for (const query of ['low one', 'low two', 'cache:sample.test']) await gscDays(q, query, 'https://sample.test/c', from, to, 200, 2, 1);
  const before = await detectAll(q, env);
  assert.deepEqual(kinds(before), ['gsc-hilo:low one', 'gsc-hilo:low two', 'ranking-drop:Fell  Two', 'ranking-drop:fell one'], 'never an operator query');
  const { raised } = await raise(q, env, before);
  assert.equal(raised, 4);
  assert.deepEqual(await removeKeywords(q, env, ['fell two', 'low two']), ['fell two', 'low two']);
  const after = await detectAll(q, env);
  assert.deepEqual(kinds(after), ['gsc-hilo:low one', 'ranking-drop:fell one'], 'only the removed ones leave');
  const of = (found: typeof before, identity: string) => found.find(f => f.identity === identity);
  assert.deepEqual(of(after, 'gsc-hilo:low one'), of(before, 'gsc-hilo:low one'), 'the baseline is over every query, so nothing else changes');
  assert.ok((of(after, 'gsc-hilo:low one')!.evidence as any).baselineCtr > 0.05);
  assert.deepEqual(of(after, 'ranking-drop:fell one'), of(before, 'ranking-drop:fell one'));
  await putBack(q, ['fell two', 'low two']);
  assert.deepEqual(kinds(await detectAll(q, env)), kinds(before));
});

test('a removed query leaves its place among the low click rate findings to the next one', async () => {
  const { q } = await newDb(), env = makeEnv(q);
  await gscDays(q, 'healthy', 'https://sample.test/a', '2026-10-01', '2026-10-01', 90_000, 2, 30_000);
  for (let i = 0; i < 16; i++) await gscDays(q, `low ${String(i).padStart(2, '0')}`, 'https://sample.test/c', '2026-10-01', '2026-10-01', 300 - i, 2, 0);
  assert.equal((await detectAll(q, env)).length, 15);
  await removeKeywords(q, env, ['low 00']);
  const found = kinds(await detectAll(q, env));
  assert.deepEqual([found.length, found.includes('gsc-hilo:low 15'), found.includes('gsc-hilo:low 00')], [15, true, false]);
});

test('an existing suggestion stays when its keyword is removed', async () => {
  const { q } = await newDb(), env = makeEnv(q);
  await gscDays(q, 'fell one', 'https://sample.test/services', ...PRIOR, 60, 5);
  await gscDays(q, 'fell one', 'https://sample.test/services', ...WEEK, 60, 9);
  await raise(q, env, await detectAll(q, env));
  const gaps = () => q(`SELECT id, title, status, evidence FROM a_gaps`, []);
  const was = await gaps();
  assert.equal(was.length, 1);
  await removeKeywords(q, env, ['fell one']);
  assert.deepEqual(await raise(q, env, await detectAll(q, env)), { raised: 0, held: 0 });
  assert.deepEqual(await gaps(), was);
});

test('an operator target left from before raises no suggestion', async () => {
  const { q } = await newDb();
  await q(`INSERT INTO a_keyword_targets (keyword, action) VALUES ('site:a.test walls', 'write'), ('wall cost', 'write')`, []);
  assert.deepEqual(kinds(await detectAll(q, makeEnv(q))), ['keyword-target:wall cost']);
});

test('a page brief does not list a removed query', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { fetch: sitemapFetch([]) });
  await gscDays(q, 'widget repair', 'https://sample.test/services', ...PRIOR, 60, 5, 6);
  await gscDays(q, 'widget repair', 'https://sample.test/services', ...WEEK, 60, 9, 2);
  for (let i = 0; i < 12; i++) await gscDays(q, `widget search ${i}`, 'https://sample.test/services', ...WEEK, 40 - i, 7, 1);
  await gscDays(q, 'site:other.test', 'https://sample.test/services', ...WEEK, 49, 7, 1);
  await raise(q, env, await detectAll(q, env));
  const id = Number((await q(`SELECT id FROM a_gaps`))[0]!.id);
  const before = await briefFor(q, env, id, 'https://sample.test');
  assert.match(before, /"widget search 0"/);
  assert.doesNotMatch(before, /site:other/);
  assert.doesNotMatch(before, /"widget search 9"/, 'ten of them, with widget repair first');
  await removeKeywords(q, env, ['widget search 0', 'widget search 1']);
  const md = await briefFor(q, env, id, 'https://sample.test');
  assert.doesNotMatch(md, /"widget search 0"|"widget search 1"/);
  assert.match(md, /"widget search 10"/, 'the next ones fill the ten');
  assert.match(md, /"widget repair"/, 'and the suggestion keeps its own search');
});
