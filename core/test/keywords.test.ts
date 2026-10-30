import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, keywordData, lastFailure, KEYWORD_TTL_DAYS, LOGIN_WRONG } from '../server/dataforseo.ts';
import { moduleStatus } from '../server/keys.ts';
import { spent } from '../server/spend.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, NOW, type Clock } from './helpers.ts';

// ---------- A fake DataForSEO ----------
// script maps a path to the reply for it: a function of the request body, or a fixed reply. Every call is recorded.
type Reply = { status?: number; body: unknown };
interface Seen { path: string; auth: string | null; body: any }
const ok = (result: unknown): Reply => ({ body: { status_code: 20000, status_message: 'Ok.', tasks: [{ status_code: 20000, result }] } });
const volumeRow = (keyword: string, search_volume: number | null, cpc: number | null = 1.5) => ({ keyword, search_volume, cpc, competition: 'LOW', competition_index: 20 });

function fakeDfs(script: Record<string, Reply | ((body: any) => Reply)>, seen: Seen[]): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    assert.ok(u.startsWith('https://api.dataforseo.com/v3/'), 'every call goes to the DataForSEO base');
    const path = u.slice('https://api.dataforseo.com/v3'.length), body = JSON.parse(String(init?.body));
    seen.push({ path, auth: new Headers(init?.headers).get('authorization'), body });
    const s = script[path];
    const r = typeof s === 'function' ? s(body) : s || ok([]);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

async function setup(script: Record<string, Reply | ((body: any) => Reply)> = {}, over: Partial<Env> = {}) {
  const { q } = await newDb(), seen: Seen[] = [], clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, { DATAFORSEO_LOGIN: 'login@sample.test', DATAFORSEO_PASSWORD: 'pw-test-value', fetch: fakeDfs(script, seen), ...over }, clock);
  return { q, env, seen, clock };
}

const PATH = '/keywords_data/google_ads/search_volume/live';

test('DataForSEO: Basic auth from the two settings, to the v3 base, and nothing is sent without them', async () => {
  const { q, env, seen } = await setup({ [PATH]: ok([volumeRow('a b', 10)]) });
  const r = await call(q, env, PATH, [{ keywords: ['a b'] }]);
  assert.equal(r.ok, true);
  assert.equal(seen[0]!.auth, 'Basic ' + Buffer.from('login@sample.test:pw-test-value').toString('base64'));
  const none = await call(q, { ...env, DATAFORSEO_PASSWORD: undefined }, PATH, [{}]);
  assert.equal(none.ok === false && /DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD/.test(none.error), true);
  assert.equal(seen.length, 1, 'no call without the settings');
});

test('the 201st call in a month is refused before it is sent', async () => {
  const { q, env, seen } = await setup({ [PATH]: ok([]) });
  for (let i = 0; i < 200; i++) assert.equal((await call(q, env, PATH, [{ keywords: ['x'] }])).ok, true, `call ${i + 1}`);
  assert.equal(seen.length, 200);
  const r = await call(q, env, PATH, [{ keywords: ['x'] }]);
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.capped, true);
  assert.match(r.ok === false ? r.error : '', /monthly limit of 200 DataForSEO calls/);
  assert.equal(seen.length, 200, 'the 201st call never left');
  assert.equal((await spent(q, env, 'dataforseo')).units, 200);
  assert.equal(await lastFailure(q), null, 'reaching the cap is not a failure of the login');
});

test('the limit follows ANALYTICS_DATAFORSEO_MONTHLY_CALLS, and starts over on the 1st in the site time zone', async () => {
  const { q, env, seen, clock } = await setup({ [PATH]: ok([]) }, { ANALYTICS_DATAFORSEO_MONTHLY_CALLS: '3' });
  clock.now = new Date('2026-10-31T23:30:00-05:00');
  for (let i = 0; i < 3; i++) assert.equal((await call(q, env, PATH, [{}])).ok, true);
  assert.equal((await call(q, env, PATH, [{}])).ok, false);
  clock.now = new Date('2026-11-01T06:00:00Z'); // 1 AM on Nov 1 in Chicago
  assert.equal((await call(q, env, PATH, [{}])).ok, true, 'a new month');
  assert.equal(seen.length, 4);
});

test('a cached keyword under 30 days is not fetched again, an older one is', async () => {
  const { q, env, seen, clock } = await setup({ [PATH]: body => ok(body[0].keywords.map((k: string) => volumeRow(k, 900))) });
  await q(`INSERT INTO a_keywords (keyword, volume, difficulty, cpc, fetched_at) VALUES ('fresh one', 120, 30, 2.5, $1::timestamptz), ('old one', 50, 10, 1, $2::timestamptz)`,
    [new Date(NOW.getTime() - 29 * 86_400_000).toISOString(), new Date(NOW.getTime() - (KEYWORD_TTL_DAYS + 1) * 86_400_000).toISOString()]);
  const first = await keywordData(q, env, ['Fresh One', 'old one', 'new one']);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.body[0].keywords.sort(), ['new one', 'old one'], 'only the missing and the expired are asked for');
  assert.equal(first.rows.get('fresh one')!.volume, 120, 'the cached number is used as it was');
  assert.equal(first.rows.get('fresh one')!.difficulty, 30);
  assert.equal(first.rows.get('old one')!.volume, 900, 'the expired number is replaced');
  assert.equal(first.calls, 1);
  const again = await keywordData(q, env, ['fresh one', 'old one', 'new one']);
  assert.equal(seen.length, 1, 'now all three are cached');
  assert.equal(again.calls, 0);
  clock.now = new Date(NOW.getTime() + 31 * 86_400_000);
  await keywordData(q, env, ['new one']);
  assert.equal(seen.length, 2, 'after 30 days it is fetched again');
});

test('a keyword Google Ads has no number for is cached as having none, not shown as zero', async () => {
  const { q, env, seen } = await setup({ [PATH]: ok([volumeRow('known', 300)]) });
  const r = await keywordData(q, env, ['known', 'unknown']);
  assert.equal(r.rows.get('known')!.volume, 300);
  assert.equal(r.rows.get('unknown')!.volume, null);
  await keywordData(q, env, ['unknown']);
  assert.equal(seen.length, 1);
});

test('a 401 from DataForSEO is reported as the login being wrong, kept for the Connections row, and cleared by the next good call', async () => {
  let wrong = true;
  const { q, env } = await setup({ [PATH]: () => wrong ? { status: 401, body: { status_code: 40100, status_message: 'Authentication failed.' } } : ok([volumeRow('k', 5)]) });
  const r = await call(q, env, PATH, [{}]);
  assert.deepEqual(r, { ok: false, error: LOGIN_WRONG, login: true });
  assert.match(LOGIN_WRONG, /login/);
  const row = (await q(`SELECT error, last_run_at FROM a_jobs WHERE id = 'dataforseo'`, []))[0]!;
  assert.equal(row.error, LOGIN_WRONG);
  assert.ok(row.last_run_at);
  const mod = (await moduleStatus(env, q)).find(m => m.key === 'dataforseo')!;
  assert.equal(mod.ok, false, 'the row is not green');
  assert.equal(mod.detail, LOGIN_WRONG);
  assert.doesNotMatch(JSON.stringify(mod), /pw-test-value/);
  assert.equal((await spent(q, env, 'dataforseo')).units, 1, 'a refused call was still sent');
  wrong = false;
  assert.equal((await call(q, env, PATH, [{}])).ok, true);
  assert.equal(await lastFailure(q), null, 'a good call clears it');
  assert.equal((await moduleStatus(env, q)).find(m => m.key === 'dataforseo')!.ok, true);
});

test('a keyword lookup that fails gives the reason and the cached rows, never an empty answer', async () => {
  const { q, env } = await setup({ [PATH]: { status: 401, body: {} } });
  await q(`INSERT INTO a_keywords (keyword, volume, fetched_at) VALUES ('cached', 70, $1::timestamptz)`, [NOW.toISOString()]);
  const r = await keywordData(q, env, ['cached', 'other']);
  assert.equal(r.error, LOGIN_WRONG);
  assert.equal(r.rows.get('cached')!.volume, 70);
  assert.equal(r.rows.has('other'), false, 'a failed lookup is no answer, not zero');
});

test('errors in the body of a 200, a bad status and a timeout are failures with a plain reason', async () => {
  const bodies: Reply[] = [
    { body: { status_code: 40501, status_message: 'Invalid Field: keywords.' } },
    { body: { status_code: 20000, tasks: [{ status_code: 40204, status_message: 'Access denied. Visit Subscriptions page to activate your subscription.' }] } },
    { status: 500, body: { status_message: 'Internal error' } }
  ];
  const { q, env } = await setup({ [PATH]: () => bodies.shift()! });
  const a = await call(q, env, PATH, [{}]), b = await call(q, env, PATH, [{}]), c = await call(q, env, PATH, [{}]);
  assert.match(a.ok === false ? a.error : '', /40501.*Invalid Field/);
  assert.match(b.ok === false ? b.error : '', /40204.*Subscriptions/);
  assert.match(c.ok === false ? c.error : '', /answered 500/);
  const t = await setup();
  const slow = { ...t.env, fetch: (async () => { throw new DOMException('aborted', 'AbortError'); }) as unknown as typeof fetch };
  const r = await call(t.q, slow, PATH, [{}]);
  assert.equal(r.ok, false);
  assert.match(await lastFailure(t.q) || '', /could not be reached|did not answer/);
});
