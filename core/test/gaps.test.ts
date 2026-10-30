// Suggestions (Workstream 2): the detectors that raise them, the board and the calendar, impact measurement and briefs.
// The tables the detectors read (a_gsc_rows, a_prompt_runs, a_site_issues, a_keyword_targets) are seeded directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectAll, detectJob, raise, MIN_IMPRESSIONS, MIN_POSITION_DROP, RANK_CEILING } from '../server/detect.ts';
import type { Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, type Clock } from './helpers.ts';

// ---------- Seeding ----------
/** Search Console rows: one row per day for each day in [from, to], impressions and clicks spread evenly. */
export async function gscDays(q: Query, query: string, page: string, from: string, to: string, impressions: number, position: number, clicks = 0) {
  const days: string[] = [];
  for (let d = new Date(from + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
  const per = Math.floor(impressions / days.length), extra = impressions - per * days.length;
  const cper = Math.floor(clicks / days.length), cextra = clicks - cper * days.length;
  for (const [i, day] of days.entries()) {
    const imp = per + (i < extra ? 1 : 0), cl = cper + (i < cextra ? 1 : 0);
    await q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ($1::date, $2, $3, 'MOBILE', $4, $5, $6, $7)`,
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
  await prompt(q, 'pkeep0001', 'best video wall installer');
  await promptRun(q, 'pkeep0001', 'chatgpt', '2026-10-10T12:00:00Z', { ok: true, cited: true });
  await promptRun(q, 'pkeep0001', 'chatgpt', '2026-10-15T12:00:00Z', { ok: false });
  await promptRun(q, 'pkeep0001', 'chatgpt', '2026-10-20T12:00:00Z', { ok: true, cited: true });
  // A failed answer after a cited one is no answer, not a loss.
  await promptRun(q, 'pkeep0001', 'perplexity', '2026-10-10T12:00:00Z', { ok: true, cited: true });
  await promptRun(q, 'pkeep0001', 'perplexity', '2026-10-20T12:00:00Z', { ok: false });
  assert.deepEqual(await detectAll(q, makeEnv(q)), []);
  // Cited, then answered without citing: a loss, on that engine only.
  await prompt(q, 'plost0001', 'who installs led walls');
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
