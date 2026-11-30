import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle, ROUTES } from '../server/router.ts';
import * as index from '../server/index.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

// The paths each workstream fills in. Until then each answers 503 Not built yet. BUILT are the ones that have landed:
// signed out, each answers 401 from its own handler. mcp has no browser session: with no ANALYTICS_MCP_KEY set it answers 503.
const BUILT = ['google/connect', 'google/callback', 'content/search', 'content/health', 'ai/audit', 'content/keywords', 'content/competitors',
  'content/suggestions', 'content/calendar', 'mcp', 'agent-keys', 'page-map', 'review', 'review/site', 'handoff',
  'heatmaps', 'ab', 'ab/active'];
const STUBS: string[] = [];

test('known paths reach their handler, unknown paths are 404, and a nested path such as google/callback resolves', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { CRON_SECRET: 'cron-secret-value' });
  const cookie = await signIn(env);
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await handle(new Request(`${SITE}${path}`, init), env);
    return { status: res.status, body: await res.json() as any };
  };
  assert.deepEqual(Object.keys(ROUTES).sort(), ['cron', 'prompts', 'ai/answers', 'content/summary', ...BUILT, ...STUBS].sort(), 'every route the plan names, and no others');
  // ab/active is public on purpose: the edge middleware reads it with no session. review/site and handoff are public too, but answer 404 off the review deploy.
  for (const p of BUILT) assert.equal((await call(`/admin/api/${p}?x=1`)).status, p === 'mcp' ? 503 : p === 'ab/active' ? 200 : p === 'review/site' || p === 'handoff' ? 404 : 401, p);
  for (const p of STUBS) {
    const r = await call(`/admin/api/${p}?x=1`);
    assert.deepEqual([r.status, r.body], [503, { ok: false, message: 'Not built yet.' }], p);
  }
  assert.equal((await call('/admin/api/google/callback?code=abc&state=xyz')).status, 401, 'a nested path resolves');
  const cron = await call('/admin/api/cron', { headers: { authorization: 'Bearer cron-secret-value' } });
  assert.deepEqual([cron.status, cron.body.ok], [200, true], 'cron reaches the job runner');
  assert.equal((await call('/admin/api/cron')).status, 401);
  const pr = await call('/admin/api/prompts', { headers: { cookie } });
  assert.deepEqual([pr.status, pr.body.ok, Array.isArray(pr.body.prompts)], [200, true, true], 'prompts reaches its handler');
  assert.equal((await call('/admin/api/prompts/', { headers: { cookie } })).status, 200, 'a trailing slash is the same path');
  assert.equal((await call('/api/admin/content/health')).status, 401, 'a plain Vercel function behind a rewrite reads the same path');
  for (const p of ['/admin/api/nope', '/admin/api/', '/admin/api/content', '/admin/api/content/search/extra', '/admin/api/constructor', '/admin/api/__proto__', '/other/api/cron', '/x/admin/api/cron']) {
    const r = await call(p);
    assert.deepEqual([r.status, r.body], [404, { ok: false, message: 'No such route.' }], p);
  }
  assert.equal(index.handle, handle, 'index.ts exports handle');
  assert.equal(typeof index.cron, 'function');
});

test('an answer of 500 or more is logged with its message, and secret setting values are taken out', async () => {
  const { redact } = await import('../server/router.ts');
  const env = { MONID_API_KEY: 'mk_live_abcdef123456', ANALYTICS_SECRET: 'zzzzzzzzzzzz', ANALYTICS_TIMEZONE: 'America/Chicago' } as never;
  assert.equal(redact('refused mk_live_abcdef123456 and zzzzzzzzzzzz in America/Chicago', env), 'refused [redacted] and [redacted] in America/Chicago');

  const lines: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  try {
    const saved = ROUTES['content/search'];
    (ROUTES as Record<string, unknown>)['content/search'] = async () => new Response(JSON.stringify({ ok: false, message: 'The sync failed: 403 with key mk_live_abcdef123456' }), { status: 502, headers: { 'content-type': 'application/json' } });
    try {
      const res = await handle(new Request('https://site.test/admin/api/content/search', { method: 'POST' }), env);
      assert.equal(res.status, 502);
    } finally { (ROUTES as Record<string, unknown>)['content/search'] = saved; }
  } finally { console.error = orig; }
  assert.deepEqual(lines, ['analytics: POST content/search answered 502: The sync failed: 403 with key [redacted]']);
});
