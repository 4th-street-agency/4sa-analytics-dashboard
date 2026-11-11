import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: plain JS module without types
import * as R2 from '../admin/fixtures/round2.mjs';
import { audit } from '../server/audit.ts';
import { search } from '../server/gsc.ts';
import { seal } from '../server/seal.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';
import { addPrompt, addRun, setup } from './r2-helpers.ts';

// Every key path of the fixtures the UI lanes code against must exist in the real answer with the same JSON type. A real
// value may be null where the situation has nothing (no tone read yet, no error); a key may never be missing. Objects keyed
// by an id (wins, sources, checks) are compared by their first value, and arrays by their first element.
const KEYED = new Set(['wins', 'sources', 'checks']);
const kind = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
function drift(want: unknown, got: unknown, path: string, out: string[]): void {
  if (want === null || want === undefined) return;
  if (got === null) return;
  if (kind(want) !== kind(got)) { out.push(`${path}: fixture ${kind(want)}, real ${kind(got)}`); return; }
  if (Array.isArray(want)) { if (want.length) { if (!(got as unknown[]).length) out.push(`${path}: the real answer is empty`); else drift(want[0], (got as unknown[])[0], `${path}[0]`, out); } return; }
  if (typeof want === 'object') {
    const w = want as Record<string, unknown>, g = got as Record<string, unknown>;
    if (KEYED.has(path.split('.').pop() || '')) {
      const wv = Object.values(w)[0], gv = Object.values(g)[0];
      if (wv !== undefined) { if (gv === undefined) out.push(`${path}: the real answer is empty`); else drift(wv, gv, `${path}.*`, out); }
      return;
    }
    for (const k of Object.keys(w)) { if (!(k in g)) out.push(`${path}.${k}: missing in the real answer`); else drift(w[k], g[k], `${path}.${k}`, out); }
  }
}
const check = (want: unknown, got: unknown, name: string) => { const out: string[] = []; drift(want, got, name, out); assert.deepEqual(out, [], `${name} drifted from its fixture`); };

test('every round 2 answer matches its fixture: prompts', async () => {
  const t = await setup();
  const { q, call } = t;
  await call('PUT', '?action=settings', { brands: 'Sample Co' });
  await q(`INSERT INTO a_competitors (domain, name, added_by) VALUES ('rival.example', 'Rival Co', 'person@sample.test')`);
  await q(`INSERT INTO a_keywords (keyword, volume) VALUES ('video production', 5400)`);
  await addPrompt(q, 'pa1b2c3d4e', 'Who makes the best corporate videos near me', { topic: 'Video' });
  const own = [{ domain: 'sample.test', url: 'https://sample.test/services', title: 'S' }, { domain: 'rival.example', url: 'https://rival.example/a', title: 'R' }];
  await addRun(q, 'pa1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z', { cited: true, named: true, position: 1, sources: own });
  await addRun(q, 'pa1b2c3d4e', 'gemini', '2026-10-20T13:00:00Z', { named: true, sources: own.slice(1) });
  await addRun(q, 'pa1b2c3d4e', 'ai-mode', '2026-10-20T13:00:00Z', { ok: false, error: 'Google AI Mode answered with an error (503).' });
  await addPrompt(q, 'pb1b2c3d4e', 'Best video production company in Columbus', { topic: 'Video' });
  for (const e of ['chatgpt', 'gemini']) await addRun(q, 'pb1b2c3d4e', e, '2026-10-20T13:00:00Z', { sources: own.slice(1) });
  await q(`INSERT INTO a_alerts (kind, identity, detail) VALUES ('prompt-win', 'prompt-win:pb1b2c3d4e:https://rival.example/a', $1::jsonb)`,
    [JSON.stringify({ promptId: 'pb1b2c3d4e', winnerUrl: 'https://rival.example/a', gaps: ['FAQ answers the question'], action: 'Answer the question in the FAQ', target: '/faq', cost: 0.00215, at: '2026-10-20T13:00:00.000Z', dismissed: null })]);
  const real = (await call('GET')).body;
  check(R2.promptsLive(), real, 'prompts');
  check(R2.promptsMany(6), real, 'promptsMany');
  assert.ok(real.losing.length >= 1 && real.losing[0].volume === 5400);
});

test('every round 2 answer matches its fixture: keyword map', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { GOOGLE_OAUTH_CLIENT_ID: 'client-id-test.apps.example', GOOGLE_OAUTH_CLIENT_SECRET: 'client-secret-test-value' });
  const cookie = await signIn(env);
  await q(`UPDATE a_google SET property = 'sc-domain:sample.test', grant_sealed = $1::text, granted_by = 'person@sample.test', granted_at = now() WHERE id = 1`, [seal(env, '1//refresh')]);
  const row = (day: string, query: string, page: string, c: number, i: number, p: number) => q(`INSERT INTO a_gsc_rows VALUES ($1::date, $2::text, $3::text, 'desktop', $4::int, $5::int, 0.1, $6::real)`, [day, query, `https://sample.test${page}`, c, i, p]);
  await row('2026-10-05', 'display wall installation dayton', '/services/installation', 12, 200, 4);
  await row('2026-09-10', 'display wall installation dayton', '/services/installation', 1, 100, 6);
  await row('2026-10-06', 'display wall installation columbus', '/services/installation', 1, 100, 8);
  await q(`INSERT INTO a_events (ts, env, visitor, session, type, path, referrer_host) VALUES ('2026-10-05T15:00:00Z', 'production', 'v1', 's1', 'pageview', '/services/installation', 'chatgpt.com')`);
  const ask = async (url: string) => { const r = await search(new Request(`${SITE}/admin/api/content/search${url}`, { headers: { cookie } }), env); return await r.json() as any; };
  const real = await ask('?view=map');
  check(R2.mapAnswer(), real, 'map');
  check(R2.mapEmpty(), await (async () => { const o = await newDb(); const e = makeEnv(o.q, {}); const c = await signIn(e); const r = await search(new Request(`${SITE}/admin/api/content/search?view=map`, { headers: { cookie: c } }), e); return await r.json(); })(), 'mapEmpty');
  assert.deepEqual(Object.keys(R2.mapOff()).sort(), Object.keys(R2.mapEmpty()).sort());
});

test('every round 2 answer matches its fixture: audit', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { MONID_API_KEY: 'monid_test_key' });
  const cookie = await signIn(env);
  await q(`INSERT INTO a_competitors (domain, name, added_by) VALUES ('rival.test', 'Rival Co', 'person@sample.test')`);
  await q(`INSERT INTO a_prompts (id, text, engines, active, created_by) VALUES ('pa1b2c3d4e', 'question', '{chatgpt}', true, 'x')`);
  const report = R2.auditReport().audit.report;
  const id = Number((await q(`INSERT INTO a_audits (domain, status, step, progress, result, created_by, created_at, finished_at, cost_micro) VALUES ('sample.test', 'done', 'report', 100, $1::jsonb, 'person@sample.test', now(), now(), 120000) RETURNING id`,
    [JSON.stringify({ v: 2, kind: 'site', label: 'This site', name: 'Sample Co', names: [], country: 'US', tries: {}, errors: {}, ai: {}, report })]))[0]!.id);
  await q(`INSERT INTO a_alerts (kind, identity, detail) VALUES ('audit-intended', 'audit-intended:sample.test:no-llms-txt', '{"by":"person@sample.test","at":"2026-10-20T10:00:00.000Z"}')`);
  const get = async (qs: string) => (await audit(new Request(`${SITE}/admin/api/ai/audit${qs}`, { headers: { cookie } }), env)).json() as Promise<any>;
  check(R2.auditList(), await get(''), 'auditList');
  check(R2.auditReport(), await get(`?id=${id}`), 'auditReport');
});

test('no fixture string contains an em or en dash', () => {
  const all = [R2.promptsLive(), R2.promptsMany(50), R2.mapAnswer(), R2.mapMany(50), R2.mapEmpty(), R2.mapOff(), R2.auditList(), R2.auditReport(), R2.shapes()];
  const json = JSON.stringify(all);
  assert.equal(new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']').test(json), false);
});
