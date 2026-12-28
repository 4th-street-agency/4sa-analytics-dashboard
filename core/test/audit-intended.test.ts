import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audit, PAGE_LIMIT } from '../server/audit.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

async function setup(over = {}) {
  const { q } = await newDb();
  const env = makeEnv(q, { MONID_API_KEY: 'monid_test_key', ...over });
  const cookie = await signIn(env);
  const call = async (method: string, query = '', body?: unknown, h: Record<string, string> = {}) => {
    const headers: Record<string, string> = { origin: SITE, cookie, ...h };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await audit(new Request(`${SITE}/admin/api/ai/audit${query}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: res.status, body: await res.json() as any };
  };
  return { q, env, call };
}
const finished = (q: any, domain: string) => q(
  `INSERT INTO a_audits (domain, status, step, progress, result, created_by, created_at, finished_at) VALUES ($1::text, 'done', 'report', 100, $2::jsonb, 'person@sample.test', now(), now()) RETURNING id`,
  [domain, JSON.stringify({ v: 2, kind: 'site', label: 'This site', name: 'Sample Co', names: [], country: 'US', tries: {}, errors: {}, ai: {},
    report: { score: 72, grade: 'C', formulaVersion: 2, pillars: [], headline: [
      { kind: 'no-llms-txt', severity: 'warn', message: 'No llms.txt file', pageCount: 0, pages: [], truncated: false },
      { kind: 'blocked-crawler', severity: 'fail', message: 'GPTBot is blocked', pageCount: 0, pages: [], truncated: false }], signals: null,
      ai: { ran: false, skipped: null, prompts: [], engines: [], byEngine: [], answered: 0, failed: 0, mentionRate: null, citationRate: null, topCompetitors: [], score: null, grade: null, capped: null, findings: [] },
      pagesGraded: 0, pagesFailed: 0, discovered: 0, speedMeasured: 0, notes: [], costMicro: 0 } })]).then((r: any[]) => Number(r[0].id));

test('the list says what an audit can cost', async () => {
  const { q, call } = await setup();
  for (const [i, t] of ['one', 'two'].entries()) await q(`INSERT INTO a_prompts (id, text, engines, active, created_by) VALUES ($1::text, $2::text, '{chatgpt,gemini,ai-mode}', true, 'x')`, [`pa1b2c3d4${i}`, `question ${t}`]);
  const L = (await call('GET')).body;
  // The page list (1,000) and PAGE_LIMIT page reads (1,000 each) through Monid, then 2 prompts on 3 engines at price times tries,
  // plus Google AI Mode's one cloro fallback: (5,600 x 2 + 4,800 x 2 + 150 x 3 + 4,800) = 26,050 each.
  assert.equal(PAGE_LIMIT, 150);
  assert.equal(L.estimate.most, (1000 + 150 * 1000 + 2 * 26_050) / 1e6);
  const own = await setup({ FIRECRAWL_API_KEY: 'fc-key' });
  assert.equal((await own.call('GET')).body.estimate.most, 0, 'pages read on the site\'s own Firecrawl cost nothing on Monid, and no prompts yet');
});

test('mark a finding as intended and it holds for the next audit', async () => {
  const { q, call } = await setup();
  const first = await finished(q, 'sample.test');
  const r = await call('POST', '?action=intended', { domain: 'sample.test', kind: 'no-llms-txt', intended: true });
  assert.deepEqual([r.status, r.body], [200, { ok: true, kind: 'no-llms-txt', intended: true }]);
  const second = await finished(q, 'sample.test');
  for (const id of [first, second]) {
    const f = (await call('GET', `?id=${id}`)).body.audit.report.headline;
    assert.equal(f[0].intended.by, 'person@sample.test');
    assert.match(f[0].intended.at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(f[1].intended, null);
  }
  const other = await finished(q, 'rival.test');
  assert.equal((await call('GET', `?id=${other}`)).body.audit.report.headline[0].intended, null, 'another domain is not marked');
  const clear = await call('POST', '?action=intended', { domain: 'www.sample.test', kind: 'no-llms-txt', intended: false });
  assert.equal(clear.status, 200);
  assert.equal((await call('GET', `?id=${first}`)).body.audit.report.headline[0].intended, null);
});

test('an empty kind gives 400', async () => {
  const { call } = await setup();
  assert.equal((await call('POST', '?action=intended', { domain: 'sample.test', kind: '  ', intended: true })).status, 400);
  assert.equal((await call('POST', '?action=intended', { domain: 'sample.test', intended: true })).status, 400);
  assert.equal((await call('POST', '?action=intended', { domain: 'sample.test', kind: 'x' })).status, 400);
});

test('a cross origin POST gives 403', async () => {
  const { call } = await setup();
  assert.equal((await call('POST', '?action=intended', { domain: 'sample.test', kind: 'no-llms-txt', intended: true }, { origin: 'https://evil.example' })).status, 403);
});
