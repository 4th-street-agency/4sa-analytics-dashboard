// Search Console: Connect on the client's own Google OAuth app (google.ts). Google is never called for real: every
// call goes through env.fetch, which these tests replace with fakeGoogle().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessToken, apiOff, callback, connect, domainOfProperty, fixOf, needsConnect, propertyFor, REVOKED, SCOPE } from '../server/google.ts';
import { search } from '../server/gsc.ts';
import { cron, jobIds, runJobNow } from '../server/jobs.ts';
import { moduleStatus } from '../server/keys.ts';
import { seal, unseal } from '../server/seal.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE, type Clock } from './helpers.ts';

const OAUTH = { GOOGLE_OAUTH_CLIENT_ID: 'client-id-test.apps.example', GOOGLE_OAUTH_CLIENT_SECRET: 'client-secret-test-value' };
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export interface Call { url: string; method: string; form: URLSearchParams | null; json: any; auth: string }
export interface GoogleScript {
  /** What the code exchange answers. Default: an access token and a refresh token. */
  exchange?: () => [number, unknown];
  /** What a refresh answers. Default: a fresh access token. */
  refresh?: () => [number, unknown];
  /** The sites the user can see. */
  sites?: () => [number, unknown];
  /** A Search Analytics query: gets the request body, answers [status, body]. */
  query?: (body: any, property: string) => [number, unknown] | Promise<[number, unknown]>;
  revoke?: () => [number, unknown];
}
export function fakeGoogle(script: GoogleScript, calls: Call[]): typeof fetch {
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input), method = String(init.method || 'GET').toUpperCase();
    const raw = typeof init.body === 'string' ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : '';
    const headers = new Headers(init.headers || {});
    const isForm = (headers.get('content-type') || '').includes('x-www-form-urlencoded') || init.body instanceof URLSearchParams;
    const call: Call = { url, method, form: isForm ? new URLSearchParams(raw) : null, json: !isForm && raw ? JSON.parse(raw) : null, auth: headers.get('authorization') || '' };
    calls.push(call);
    const reply = ([status, body]: [number, unknown]) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url === TOKEN_URL && call.form?.get('grant_type') === 'authorization_code')
      return reply(script.exchange ? script.exchange() : [200, { access_token: 'ya29.access-1', expires_in: 3599, refresh_token: '1//refresh-secret-1', scope: SCOPE, token_type: 'Bearer' }]);
    if (url === TOKEN_URL && call.form?.get('grant_type') === 'refresh_token')
      return reply(script.refresh ? script.refresh() : [200, { access_token: 'ya29.access-2', expires_in: 3599, scope: SCOPE, token_type: 'Bearer' }]);
    if (url.startsWith('https://oauth2.googleapis.com/revoke')) return reply(script.revoke ? script.revoke() : [200, {}]);
    if (url === 'https://searchconsole.googleapis.com/webmasters/v3/sites') return reply(script.sites ? script.sites() : [200, { siteEntry: [] }]);
    const m = /^https:\/\/searchconsole\.googleapis\.com\/webmasters\/v3\/sites\/([^/]+)\/searchAnalytics\/query$/.exec(url);
    if (m && script.query) return reply(await script.query(call.json, decodeURIComponent(m[1]!)));
    return reply([404, { error: { code: 404, message: `No fake for ${method} ${url}` } }]);
  }) as typeof fetch;
}

export async function setup(script: GoogleScript = {}, over: Partial<Env> = {}, clock?: Clock) {
  const { q } = await newDb();
  const calls: Call[] = [];
  const env = makeEnv(q, { ...OAUTH, fetch: fakeGoogle(script, calls), ...over }, clock);
  const cookie = await signIn(env);
  return { q, env, calls, cookie };
}

const get = (path: string, cookie: string | null, extra: Record<string, string> = {}) =>
  new Request(`${SITE}/admin/api/${path}`, { headers: { ...(cookie ? { cookie } : {}), ...extra } });

/** Starts Connect and returns the state Google would send back. */
async function startConnect(env: Env, cookie: string): Promise<string> {
  const res = await connect(get('google/connect', cookie), env);
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!).searchParams.get('state')!;
}
const back = (cookie: string | null, params: Record<string, string>) => get(`google/callback?${new URLSearchParams(params)}`, cookie);
const googleRow = async (q: Query) => (await q(`SELECT property, grant_sealed, granted_by, granted_at, error FROM a_google WHERE id = 1`))[0]!;

/** A stored grant for sc-domain:sample.test, as a finished Connect leaves it. */
export async function connected(q: Query, env: Env, property: string | null = 'sc-domain:sample.test', refresh = '1//refresh-secret-1') {
  await q(`UPDATE a_google SET property = $1::text, grant_sealed = $2::text, granted_by = 'person@sample.test', granted_at = now(), error = NULL WHERE id = 1`, [property, seal(env, refresh)]);
}

// ---------- Task 1.1: Connect Search Console ----------

test('connect redirects with offline access, the readonly scope and a state that only this session can use', async () => {
  const { q, env, cookie, calls } = await setup({ sites: () => [200, { siteEntry: [{ siteUrl: 'sc-domain:sample.test', permissionLevel: 'siteOwner' }] }] });
  const res = await connect(get('google/connect', cookie), env);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const to = new URL(res.headers.get('location')!);
  assert.equal(to.origin + to.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const p = to.searchParams;
  assert.equal(p.get('client_id'), OAUTH.GOOGLE_OAUTH_CLIENT_ID);
  assert.equal(p.get('redirect_uri'), `${SITE}/admin/api/google/callback`);
  assert.equal(p.get('response_type'), 'code');
  assert.equal(p.get('scope'), 'https://www.googleapis.com/auth/webmasters.readonly');
  assert.equal(p.get('access_type'), 'offline');
  assert.equal(p.get('prompt'), 'consent');
  assert.ok(!to.toString().includes(OAUTH.GOOGLE_OAUTH_CLIENT_SECRET), 'the secret never leaves the server');
  const state = p.get('state')!;
  assert.match(state, /^[a-z0-9]+\.[0-9a-f]{64}$/);
  assert.ok(!state.includes('person'), 'the state does not carry the email');
  assert.equal(calls.length, 0, 'connect itself calls nobody');

  // Another person, or the same person in another session, cannot finish this Connect.
  const otherPerson = await signIn(env, 'someone@team.sample.test');
  const samePersonElsewhere = await signIn(env);
  for (const c of [otherPerson, samePersonElsewhere]) {
    const r = await callback(back(c, { code: 'code-1', state }), env);
    assert.equal(r.status, 302);
    assert.match(r.headers.get('location')!, /^\/admin#\/content\/search\?google=state$/);
  }
  assert.equal(calls.length, 0, 'a refused state never reaches Google');
  assert.equal((await googleRow(q)).grant_sealed, null);
  // This session can.
  const ok = await callback(back(cookie, { code: 'code-1', state }), env);
  assert.equal(ok.headers.get('location'), '/admin#/content/search');
  assert.ok((await googleRow(q)).grant_sealed);
});

test('connect and callback need sign in and both OAuth settings, and use GET', async () => {
  const { env, cookie } = await setup();
  assert.equal((await connect(get('google/connect', null), env)).status, 401);
  assert.equal((await callback(back(null, { code: 'c', state: 'x.y' }), env)).status, 401);
  assert.equal((await connect(new Request(`${SITE}/admin/api/google/connect`, { method: 'POST', headers: { cookie } }), env)).status, 405);
  for (const missing of ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET']) {
    const res = await connect(get('google/connect', cookie), { ...env, [missing]: undefined });
    assert.equal(res.status, 409);
    const body = await res.json() as any;
    assert.equal(body.ok, false);
    assert.match(body.message, /GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET/);
  }
});

test('callback refuses a bad or expired state', async () => {
  const clock: Clock = { now: new Date('2026-10-21T17:00:00Z') };
  const { q, env, cookie, calls } = await setup({}, {}, clock);
  const state = await startConnect(env, cookie);
  const [exp, mac] = state.split('.') as [string, string];
  const flip = (s: string) => s.slice(0, -1) + (s.at(-1) === '0' ? '1' : '0');
  const bad = [
    '', 'nonsense', `${exp}.`, `.${mac}`, `${exp}.${flip(mac)}`, `${flip(exp)}.${mac}`,
    `${(parseInt(exp, 36) + 60_000).toString(36)}.${mac}`, `${exp}.${mac}.x`, `${exp}.${mac.toUpperCase()}`
  ];
  for (const s of bad) {
    const r = await callback(back(cookie, { code: 'code-1', state: s }), env);
    assert.equal(r.headers.get('location'), '/admin#/content/search?google=state', `state ${JSON.stringify(s)}`);
  }
  // No state at all.
  assert.equal((await callback(back(cookie, { code: 'code-1' }), env)).headers.get('location'), '/admin#/content/search?google=state');
  // Ten minutes later it has expired.
  clock.now = new Date(clock.now.getTime() + 10 * 60_000 + 1000);
  assert.equal((await callback(back(cookie, { code: 'code-1', state }), env)).headers.get('location'), '/admin#/content/search?google=state');
  assert.equal(calls.length, 0);
  assert.equal((await googleRow(q)).grant_sealed, null);
  // Google's own refusal (the person said no) is reported, with a good state, and stores nothing.
  clock.now = new Date('2026-10-21T17:00:00Z');
  const fresh = await startConnect(env, cookie);
  assert.equal((await callback(back(cookie, { error: 'access_denied', state: fresh }), env)).headers.get('location'), '/admin#/content/search?google=denied');
  assert.equal(calls.length, 0);
});

test('callback seals the token and picks the sc-domain property over the URL ones', async () => {
  const { q, env, cookie, calls } = await setup({
    sites: () => [200, { siteEntry: [
      { siteUrl: 'https://www.sample.test/', permissionLevel: 'siteFullUser' },
      { siteUrl: 'https://sample.test/', permissionLevel: 'siteOwner' },
      { siteUrl: 'sc-domain:other.test', permissionLevel: 'siteOwner' },
      { siteUrl: 'sc-domain:sample.test', permissionLevel: 'siteRestrictedUser' }
    ] }]
  });
  const state = await startConnect(env, cookie);
  const res = await callback(back(cookie, { code: 'code-abc', state, scope: SCOPE }), env);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin#/content/search');
  // The exchange: the code, the same redirect URI, the client's own app.
  const ex = calls.find(c => c.url === TOKEN_URL)!;
  assert.equal(ex.method, 'POST');
  assert.deepEqual([ex.form!.get('grant_type'), ex.form!.get('code'), ex.form!.get('redirect_uri'), ex.form!.get('client_id'), ex.form!.get('client_secret')],
    ['authorization_code', 'code-abc', `${SITE}/admin/api/google/callback`, OAUTH.GOOGLE_OAUTH_CLIENT_ID, OAUTH.GOOGLE_OAUTH_CLIENT_SECRET]);
  assert.equal(calls.find(c => c.url.endsWith('/sites'))!.auth, 'Bearer ya29.access-1');
  const row = await googleRow(q);
  assert.equal(row.property, 'sc-domain:sample.test');
  assert.equal(row.granted_by, 'person@sample.test');
  assert.equal(row.error, null);
  assert.ok(row.granted_at);
  assert.ok(!String(row.grant_sealed).includes('refresh-secret'), 'stored sealed, never plain');
  assert.equal(unseal(env, String(row.grant_sealed)), '1//refresh-secret-1');
  // Without the sc-domain property, the https URL property, then the www one.
  const pick = async (entries: string[]) => {
    const s = await setup({ sites: () => [200, { siteEntry: entries.map(siteUrl => ({ siteUrl, permissionLevel: 'siteOwner' })) }] });
    await callback(back(s.cookie, { code: 'c', state: await startConnect(s.env, s.cookie) }), s.env);
    return (await googleRow(s.q)).property;
  };
  assert.equal(await pick(['https://www.sample.test/', 'https://sample.test/']), 'https://sample.test/');
  assert.equal(await pick(['https://www.sample.test/', 'http://sample.test/']), 'https://www.sample.test/');
  // An unverified listing is not access.
  const s2 = await setup({ sites: () => [200, { siteEntry: [{ siteUrl: 'sc-domain:sample.test', permissionLevel: 'siteUnverifiedUser' }] }] });
  await callback(back(s2.cookie, { code: 'c', state: await startConnect(s2.env, s2.cookie) }), s2.env);
  assert.equal((await googleRow(s2.q)).property, null);
});

test('Connect on a Preview address picks the property of the saved site domain, not the address it came to', async () => {
  const { q, env, cookie } = await setup({ sites: () => [200, { siteEntry: [{ siteUrl: 'sc-domain:real-site.test', permissionLevel: 'siteOwner' }] }] }, { site: undefined });
  await q(`UPDATE a_prompt_settings SET domain = 'real-site.test' WHERE id = 1`);
  const state = await startConnect(env, cookie);
  await callback(back(cookie, { code: 'code-abc', state, scope: SCOPE }), env);
  const row = await googleRow(q);
  assert.deepEqual([row.property, row.error], ['sc-domain:real-site.test', null]);
});

test('no matching property stores an error listing what the user can see', async () => {
  const { q, env, cookie } = await setup({ sites: () => [200, { siteEntry: [
    { siteUrl: 'sc-domain:other.test', permissionLevel: 'siteOwner' }, { siteUrl: 'https://third.test/', permissionLevel: 'siteFullUser' }] }] });
  const res = await callback(back(cookie, { code: 'c', state: await startConnect(env, cookie) }), env);
  assert.equal(res.headers.get('location'), '/admin#/content/search');
  const row = await googleRow(q);
  assert.equal(row.property, null);
  assert.ok(row.grant_sealed, 'the grant is kept, so adding access later needs no new Connect');
  assert.equal(row.error, 'No Search Console property matches Your site, sample.test. This Google user can see sc-domain:other.test, https://third.test/. Pick one of them, or set Your site to the domain you track.');
  // Nothing at all.
  const none = await setup({ sites: () => [200, {}] });
  await callback(back(none.cookie, { code: 'c', state: await startConnect(none.env, none.cookie) }), none.env);
  assert.equal((await googleRow(none.q)).error, 'This Google user cannot see any Search Console property. Connect with a user that has access to sample.test.');
  // Listing failed: reported as a failure, not as no access.
  const fail = await setup({ sites: () => [500, { error: { code: 500, message: 'Backend error' } }] });
  await callback(back(fail.cookie, { code: 'c', state: await startConnect(fail.env, fail.cookie) }), fail.env);
  // A Google outage is not fixed by connecting again: Sync now lists the properties again.
  assert.equal((await googleRow(fail.q)).error, 'Search Console did not list the properties (500: Backend error). Select Sync now to try again.');
  // A failed exchange stores nothing.
  const ex = await setup({ exchange: () => [400, { error: 'invalid_grant', error_description: 'Bad Request' }] });
  const r = await callback(back(ex.cookie, { code: 'c', state: await startConnect(ex.env, ex.cookie) }), ex.env);
  assert.equal(r.headers.get('location'), '/admin#/content/search?google=failed');
  assert.equal((await googleRow(ex.q)).grant_sealed, null);
  // No refresh token (Google withholds it on a repeat grant without consent): stored nothing, said so.
  const nt = await setup({ exchange: () => [200, { access_token: 'ya29.x', expires_in: 3599 }] });
  const r2 = await callback(back(nt.cookie, { code: 'c', state: await startConnect(nt.env, nt.cookie) }), nt.env);
  assert.equal(r2.headers.get('location'), '/admin#/content/search?google=notoken');
  assert.equal((await googleRow(nt.q)).grant_sealed, null);
});

test('a new Connect to another property drops the old property\'s rows; the same property keeps them', async () => {
  let site = 'sc-domain:sample.test';
  const { q, env, cookie } = await setup({ sites: () => [200, { siteEntry: [{ siteUrl: site, permissionLevel: 'siteOwner' }] }] });
  await connected(q, env, 'sc-domain:sample.test');
  await q(`INSERT INTO a_gsc_rows VALUES ('2026-10-01', 'q', 'https://sample.test/', 'mobile', 1, 10, 0.1, 3)`);
  await callback(back(cookie, { code: 'c', state: await startConnect(env, cookie) }), env);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_gsc_rows`))[0]!.n), 1);
  await q(`UPDATE a_google SET synced_from = '2025-06-18', synced_to = '2026-10-01' WHERE id = 1`);
  await callback(back(cookie, { code: 'c', state: await startConnect(env, cookie) }), env);
  const synced = async () => Object.values((await q(`SELECT synced_from::text AS f, synced_to::text AS t FROM a_google WHERE id = 1`))[0]!);
  assert.deepEqual(await synced(), ['2025-06-18', '2026-10-01'], 'the same property keeps its sync progress');
  site = 'https://sample.test/';
  await callback(back(cookie, { code: 'c', state: await startConnect(env, cookie) }), env);
  assert.equal((await googleRow(q)).property, 'https://sample.test/');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_gsc_rows`))[0]!.n), 0);
  assert.deepEqual(await synced(), [null, null], 'another property starts its sync over');
});

test('a revoked grant is reported as such, and nothing reads as zero', async () => {
  let revoked = false;
  const { q, env, calls } = await setup({ refresh: () => revoked ? [400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }] : [200, { access_token: 'ya29.fresh', expires_in: 3599 }] });
  await connected(q, env);
  assert.equal(await accessToken(q, env), 'ya29.fresh');
  const r = calls.at(-1)!;
  assert.deepEqual([r.form!.get('grant_type'), r.form!.get('refresh_token'), r.form!.get('client_id'), r.form!.get('client_secret')],
    ['refresh_token', '1//refresh-secret-1', OAUTH.GOOGLE_OAUTH_CLIENT_ID, OAUTH.GOOGLE_OAUTH_CLIENT_SECRET]);
  revoked = true;
  assert.equal(await accessToken(q, env), null);
  const row = await googleRow(q);
  assert.equal(row.error, REVOKED);
  assert.equal(REVOKED, 'The Google grant was revoked or expired. Connect Search Console again.');
  assert.ok(row.grant_sealed, 'kept: the page still knows a property was connected');
  const g = (await moduleStatus(env, q)).find(m => m.key === 'google')!;
  assert.deepEqual([g.ok, g.configured, g.detail], [false, true, REVOKED], 'the Connections row says what is wrong, not "fine" and not "off"');
  // A grant that cannot be opened (ANALYTICS_SECRET changed) is reported too.
  await q(`UPDATE a_google SET grant_sealed = 'v1.bad.bad.bad', error = NULL WHERE id = 1`);
  assert.equal(await accessToken(q, env), null);
  assert.match(String((await googleRow(q)).error), /could not be read/);
  // A Google outage is a failure the caller sees, not a revoked grant.
  const down = await setup({ refresh: () => [503, { error: 'backend_error' }] });
  await connected(down.q, down.env);
  await assert.rejects(accessToken(down.q, down.env), /Google did not refresh the access token \(503/);
  assert.equal((await googleRow(down.q)).error, null);
  // No grant: null, and nothing written.
  const none = await setup();
  assert.equal(await accessToken(none.q, none.env), null);
  assert.equal((await googleRow(none.q)).error, null);
});

// ---------- Task 1.2: the gsc-sync job ----------
// The clock is NOW (2026-10-21, 10 AM in Pacific time, Google's day), so the last final day is Oct 18 and 16 months
// before it is 2025-06-18: 488 days, 16 batches of 31 days, at most 8 backfill batches a run.

const CRON = 'cron-secret-value';
const cronReq = () => new Request(`${SITE}/admin/api/cron`, { headers: { authorization: `Bearer ${CRON}` } });
const runSync = (env: Env) => runJobNow(env.db as Query, env, cronReq(), 'gsc-sync');
const day = (s: string, n: number) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** One row per day of the request, for query "q", so every batch stores something. */
const dailyRows = (body: any, clicks = 2) => {
  const rows = [];
  for (let d = body.startDate; d <= body.endDate; d = day(d, 1)) rows.push({ keys: [d, 'q', 'https://sample.test/', 'MOBILE'], clicks, impressions: 10, ctr: clicks / 10, position: 4.5 });
  return rows;
};
const ranges = (calls: Call[]) => calls.filter(c => c.url.endsWith('/searchAnalytics/query')).map(c => [c.json.startDate, c.json.endDate, c.json.startRow]);
const count = async (q: Query, where = 'true') => Number((await q(`SELECT count(*)::int AS n FROM a_gsc_rows WHERE ${where}`))[0]!.n);

test('the first sync backfills newest first in batches and says more until 16 months are in', async () => {
  const { q, env, calls } = await setup({ query: body => [200, { rows: dailyRows(body) }] }, { CRON_SECRET: CRON });
  assert.ok(jobIds().includes('gsc-sync'));
  assert.equal(jobIds().indexOf('gsc-sync'), 0, 'it replaced the stub in its place');
  // Not connected: nothing to do, and not a failure.
  const idle = await runSync(env);
  assert.deepEqual([idle.ran, idle.error, idle.more], [true, null, false]);
  assert.match(String(idle.note), /Not connected/);
  assert.equal(calls.length, 0);
  // That counts as today's run: a Connect made after the day's cron is synced by the next day's cron.
  assert.equal((await (await cron(cronReq(), env)).json() as any).ran.find((r: any) => r.id === 'gsc-sync'), undefined);
  await q(`DELETE FROM a_jobs WHERE id = 'gsc-sync'`);
  await connected(q, env);
  // Through the cron: the first run pulls 8 batches, says more and chains.
  const tick = await cron(cronReq(), env);
  const body = await tick.json() as any;
  const ran = body.ran.find((r: any) => r.id === 'gsc-sync');
  assert.deepEqual([ran.more, ran.error, body.chained], [true, null, true]);
  const first = ranges(calls);
  assert.equal(first.length, 8);
  assert.deepEqual(first[0], ['2026-09-18', '2026-10-18', 0], 'the newest 31 days first');
  assert.deepEqual(first[1], ['2026-08-18', '2026-09-17', 0]);
  for (let i = 1; i < first.length; i++) assert.equal(first[i]![1], day(first[i - 1]![0], -1), 'each batch ends the day before the last one started');
  const req = calls.find(c => c.url.endsWith('/searchAnalytics/query'))!;
  assert.equal(req.url, 'https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Asample.test/searchAnalytics/query');
  assert.equal(req.auth, 'Bearer ya29.access-2');
  assert.deepEqual([req.json.dimensions, req.json.rowLimit, req.json.type, req.json.dataState], [['date', 'query', 'page', 'device'], 25000, 'web', 'final']);
  assert.match(ran.note, /^Synced sc-domain:sample\.test from 2026-02-13 to 2026-10-18\./);
  // The second run re-pulls the trailing 7 days, then finishes the backfill at 16 months.
  calls.length = 0;
  const second = await runSync(env);
  assert.deepEqual([second.more, second.error], [false, null]);
  const r2 = ranges(calls);
  assert.deepEqual(r2[0], ['2026-10-12', '2026-10-18', 0], 'the trailing 7 days, again');
  assert.deepEqual(r2[1], ['2026-01-13', '2026-02-12', 0], 'then on from where the first run stopped');
  assert.equal(r2.at(-1)![0], '2025-06-18', 'the backfill stops at 16 months');
  assert.equal(r2.length, 1 + 8);
  assert.equal(await count(q), 488, 'every day from 2025-06-18 to 2026-10-18');
  assert.equal(await count(q, `day = '2025-06-18'`), 1);
  assert.match(String(second.note), /^Synced sc-domain:sample\.test from 2025-06-18 to 2026-10-18\./);
  // Done: a Run now the same day pulls only the trailing 7 days.
  calls.length = 0;
  await runSync(env);
  assert.deepEqual(ranges(calls), [['2026-10-12', '2026-10-18', 0]]);
});

test('a daily sync re-pulls 7 days and overwrites revised rows', async () => {
  const clock: Clock = { now: new Date('2026-10-21T17:00:00Z') };
  let clicks = 2;
  const { q, env, calls } = await setup({ query: body => [200, { rows: dailyRows(body, clicks) }] }, { CRON_SECRET: CRON }, clock);
  await connected(q, env);
  await runSync(env); await runSync(env);
  assert.equal(await count(q), 488);
  // Next day: Google revised the recent days.
  clock.now = new Date('2026-10-22T17:00:00Z');
  clicks = 5; calls.length = 0;
  const r = await runSync(env);
  assert.deepEqual([r.more, r.error], [false, null]);
  assert.deepEqual(ranges(calls), [['2026-10-13', '2026-10-19', 0]], 'the trailing 7 days through the new last day');
  const rows = await q(`SELECT day::text AS day, clicks FROM a_gsc_rows WHERE day >= '2026-10-11' ORDER BY day`);
  assert.deepEqual(rows.map(x => [x.day, x.clicks]), [['2026-10-11', 2], ['2026-10-12', 2], ['2026-10-13', 5], ['2026-10-14', 5], ['2026-10-15', 5],
    ['2026-10-16', 5], ['2026-10-17', 5], ['2026-10-18', 5], ['2026-10-19', 5]]);
  assert.equal(await count(q, `day = '2025-06-18'`), 0, 'the window moved: the oldest day is pruned');
  // Days missed while nothing ran are pulled, newest first, in 31 day batches.
  clock.now = new Date('2026-12-05T18:00:00Z'); calls.length = 0;
  await runSync(env);
  assert.deepEqual(ranges(calls), [['2026-11-02', '2026-12-02', 0], ['2026-10-20', '2026-11-01', 0]]);
  assert.equal(await count(q, `day BETWEEN '2026-10-20' AND '2026-12-02'`), 44);
});

test('paging follows startRow past 25,000 rows', async () => {
  const page = (start: number, n: number) => Array.from({ length: n }, (_, i) => ({ keys: ['2026-10-18', `query ${start + i}`, 'https://sample.test/', 'DESKTOP'], clicks: 1, impressions: 3, ctr: 0.333, position: 7 }));
  const { q, env, calls } = await setup({ query: body => {
    if (body.endDate !== '2026-10-18') return [200, {}];
    return [200, { rows: body.startRow === 0 ? page(0, 25000) : body.startRow === 25000 ? page(25000, 25000) : page(50000, 10) }];
  } }, { CRON_SECRET: CRON });
  await connected(q, env);
  const r = await runSync(env);
  assert.equal(r.error, null);
  assert.deepEqual(ranges(calls).filter(x => x[1] === '2026-10-18').map(x => x[2]), [0, 25000, 50000]);
  assert.equal(await count(q), 50010);
  assert.equal(await count(q, `device = 'desktop'`), 50010, 'devices are stored in lower case');
});

test('rows older than 16 months are pruned', async () => {
  const { q, env } = await setup({ query: () => [200, { rows: [] }] }, { CRON_SECRET: CRON });
  await connected(q, env);
  for (const d of ['2024-01-01', '2025-06-17', '2025-06-18', '2026-01-01'])
    await q(`INSERT INTO a_gsc_rows VALUES ($1::date, 'q', 'https://sample.test/', 'mobile', 1, 10, 0.1, 3)`, [d]);
  const r = await runSync(env);
  assert.equal(r.error, null);
  assert.deepEqual((await q(`SELECT day::text AS d FROM a_gsc_rows ORDER BY day`)).map(x => x.d), ['2025-06-18', '2026-01-01']);
});

test('a Google error records a failed run and keeps the rows already stored', async () => {
  let fail = false;
  const { q, env, calls } = await setup({ query: body => fail && body.endDate < '2026-09-18'
    ? [500, { error: { code: 500, message: 'Internal error encountered.' } }]
    : [200, { rows: [...dailyRows(body), { keys: [body.endDate, '', 'https://sample.test/', 'TABLET'], clicks: 0, impressions: 4, ctr: 0, position: 9 }] }] }, { CRON_SECRET: CRON });
  await connected(q, env);
  await q(`INSERT INTO a_gsc_rows VALUES ('2025-12-01', 'kept', 'https://sample.test/', 'mobile', 1, 10, 0.1, 3)`);
  fail = true;
  const tick = await cron(cronReq(), env);
  const ran = (await tick.json() as any).ran.find((r: any) => r.id === 'gsc-sync');
  assert.equal(ran.error, 'Search Console answered 500: Internal error encountered.');
  assert.equal(ran.more, false);
  const job = (await q(`SELECT error, last_ok_at FROM a_jobs WHERE id = 'gsc-sync'`))[0]!;
  assert.deepEqual([job.error, job.last_ok_at], ['Search Console answered 500: Internal error encountered.', null], 'a failed run, never "nothing found"');
  assert.equal(await count(q, `query = 'kept'`), 1, 'rows already stored stay');
  assert.equal(await count(q, `day BETWEEN '2026-09-18' AND '2026-10-18' AND query = 'q'`), 31, 'the batch that worked is kept');
  assert.equal(await count(q, `query = '' AND device = 'tablet'`), 1, 'the anonymized query is stored as an empty string');
  const g = (await moduleStatus(env, q)).find(m => m.key === 'google')!;
  assert.deepEqual([g.ok, g.detail], [false, 'Search Console answered 500: Internal error encountered.'], 'the Connections row shows it');
  // The batch that worked is saved as progress, so the next run carries on from it instead of starting the 16 month
  // backfill again: the trailing 7 days, then the batch that failed.
  const kept = (await q(`SELECT synced_from::text AS f, synced_to::text AS t FROM a_google WHERE id = 1`))[0]!;
  assert.deepEqual([kept.f, kept.t], ['2026-09-18', '2026-10-18'], 'progress survives the failed run');
  fail = false; calls.length = 0;
  const next = await runSync(env);
  assert.deepEqual([next.error, next.more], [null, true]);
  assert.deepEqual(ranges(calls).slice(0, 2), [['2026-10-12', '2026-10-18', 0], ['2026-08-18', '2026-09-17', 0]], 'not the newest 31 days again');
  assert.equal(ranges(calls).filter(r => r[0] === '2026-09-18').length, 0);
  // A revoked grant: a failed run that says so, and the rows stay.
  const before = await count(q);
  await connected(q, env, 'sc-domain:sample.test', '1//revoked');
  const revoked = await runSync({ ...env, fetch: fakeGoogle({ refresh: () => [400, { error: 'invalid_grant' }] }, []) });
  assert.deepEqual([revoked.error, revoked.more], [REVOKED, false]);
  assert.equal(await count(q), before);
  // No property picked: the run lists the properties again, and fails naming what it found.
  await q(`UPDATE a_google SET property = NULL, error = 'No Search Console property for sample.test.' WHERE id = 1`);
  const none = 'This Google user cannot see any Search Console property. Connect with a user that has access to sample.test.';
  assert.equal((await runSync(env)).error, none);
  assert.equal((await googleRow(q)).error, none, 'stored where the pages read it');
});

// ---------- Task 1.3: GET content/search ----------
// The last final day is Oct 18, so 28 days is Sep 21 to Oct 18 and the 28 before is Aug 24 to Sep 20.

const page = async (env: Env, cookie: string | null, query = '') => {
  const res = await search(get(`content/search${query}`, cookie), env);
  return { status: res.status, body: await res.json() as any };
};
const SEED: Array<[string, string, string, string, number, number, number]> = [
  // day, query, page, device, clicks, impressions, position
  ['2026-10-18', 'alpha', '/a', 'mobile', 10, 100, 2],
  ['2026-10-10', 'alpha', '/a', 'desktop', 5, 50, 5],
  ['2026-10-05', 'delta', '/d', 'mobile', 1, 40, 3],
  ['2026-10-01', 'beta', '/b', 'mobile', 2, 200, 10],
  ['2026-09-21', '', '/a', 'mobile', 3, 30, 1],
  ['2026-09-20', 'alpha', '/a', 'mobile', 4, 60, 6],
  ['2026-09-05', 'delta', '/d', 'mobile', 0, 80, 9],
  ['2026-09-01', 'gamma', '/c', 'tablet', 0, 10, 30],
  ['2026-08-24', 'beta', '/b', 'desktop', 1, 100, 4],
  ['2026-08-23', 'alpha', '/a', 'mobile', 99, 999, 1]
];
async function seed(q: Query) {
  for (const [d, query, p, dev, c, i, pos] of SEED)
    await q(`INSERT INTO a_gsc_rows VALUES ($1::date, $2::text, $3::text, $4::text, $5::int, $6::int, $7::real, $8::real)`, [d, query, `https://sample.test${p}`, dev, c, i, i ? c / i : 0, pos]);
}

test('the page shape on seeded rows matches hand-computed totals, weighted position and movers', async () => {
  const { q, env, cookie } = await setup();
  await connected(q, env);
  await seed(q);
  await q(`INSERT INTO a_jobs (id, last_ok_at) VALUES ('gsc-sync', '2026-10-21T13:02:00Z')`);
  const { status, body } = await page(env, cookie);
  assert.equal(status, 200);
  assert.deepEqual([body.ok, body.configured, body.connected, body.property, body.error, body.syncing], [true, true, true, 'sc-domain:sample.test', null, false]);
  assert.equal(body.lastSyncAt, '2026-10-21T13:02:00.000Z');
  assert.deepEqual([body.days, body.from, body.to, body.prevFrom, body.prevTo], [28, '2026-09-21', '2026-10-18', '2026-08-24', '2026-09-20']);
  // Totals: the anonymized query counts here. Position is weighted by impressions:
  // (2*100 + 5*50 + 3*40 + 10*200 + 1*30) / 420 = 2600 / 420 = 6.19; before, (6*60 + 9*80 + 30*10 + 4*100) / 250 = 7.12.
  assert.deepEqual(body.totals, { clicks: 21, impressions: 420, ctr: 0.05, position: 6.2, prev: { clicks: 5, impressions: 250, ctr: 0.02, position: 7.1 } });
  assert.equal(body.byDay.length, 28);
  assert.deepEqual([body.byDay[0], body.byDay[10], body.byDay[14], body.byDay[19], body.byDay[27]], [3, 2, 1, 5, 10]);
  assert.equal(body.byDay.reduce((a: number, b: number) => a + b, 0), 21);
  // Queries by impressions, without the anonymized one. positionChange is before minus now: up is positive.
  assert.deepEqual(body.queries, [['beta', 2, 200, 0.01, 10, -6], ['alpha', 15, 150, 0.1, 3, 3], ['delta', 1, 40, 0.025, 3, 6]]);
  // The sixth element is the position change: before minus now, up is positive.
  assert.deepEqual(body.pages, [['https://sample.test/b', 2, 200, 0.01, 10, -6], ['https://sample.test/a', 18, 180, 0.1, 2.7, 3.3], ['https://sample.test/d', 1, 40, 0.025, 3, 6]]);
  assert.deepEqual(body.devices, [['mobile', 16, 370], ['desktop', 5, 50]]);
  // Movers need 50 impressions in both windows: delta (40 now) and gamma (none now) are left out.
  assert.deepEqual(body.movers, { up: [['alpha', 6, 3, 150]], down: [['beta', 4, 10, 200]] });
  // 90 days reaches back to Jul 21, and its own 90 before.
  const n = await page(env, cookie, '?days=90');
  assert.deepEqual([n.body.from, n.body.to, n.body.totals.clicks, n.body.byDay.length, n.body.totals.prev.clicks], ['2026-07-21', '2026-10-18', 125, 90, 0]);
  assert.equal((await page(env, cookie, '?days=365')).body.byDay.length, 365);
  for (const bad of ['7', '30', 'x', '28.0', '-28']) {
    const r = await page(env, cookie, `?days=${bad}`);
    assert.deepEqual([r.status, r.body.ok, r.body.field], [400, false, 'days'], bad);
  }
  // A 300 character query and HTML in a page come back as text: the page escapes them.
  await q(`INSERT INTO a_gsc_rows VALUES ('2026-10-18', $1::text, 'https://sample.test/<b>x</b>', 'mobile', 1, 500, 0.002, 8)`, ['long '.repeat(60)]);
  const long = await page(env, cookie);
  assert.equal(long.body.queries[0][0], 'long '.repeat(60));
  assert.equal(long.body.pages[0][0], 'https://sample.test/<b>x</b>');
});

test('a connected property with no rows answers zeros and empty lists, not an error', async () => {
  const { q, env, cookie } = await setup();
  await connected(q, env);
  const { status, body } = await page(env, cookie);
  assert.equal(status, 200);
  assert.deepEqual([body.ok, body.connected, body.error, body.lastSyncAt], [true, true, null, null]);
  assert.deepEqual(body.totals, { clicks: 0, impressions: 0, ctr: 0, position: null, prev: { clicks: 0, impressions: 0, ctr: 0, position: null } });
  assert.deepEqual([body.from, body.to], ['2026-09-21', '2026-10-18']);
  assert.deepEqual(body.byDay, Array(28).fill(0));
  assert.deepEqual([body.queries, body.pages, body.devices, body.movers], [[], [], [], { up: [], down: [] }]);
});

test('content/search: not connected, a failing grant or sync, sign in, and before the migration', async () => {
  const { q, env, cookie } = await setup();
  assert.equal((await page(env, null)).status, 401);
  const off = await page({ ...env, GOOGLE_OAUTH_CLIENT_SECRET: undefined }, cookie);
  assert.deepEqual([off.status, off.body.configured, off.body.connected], [200, false, false]);
  const notYet = await page(env, cookie);
  assert.deepEqual([notYet.body.configured, notYet.body.connected, notYet.body.error], [true, false, null]);
  // A revoked grant still shows the rows already stored, with the error beside them.
  await connected(q, env);
  await seed(q);
  await q(`UPDATE a_google SET error = $1::text WHERE id = 1`, [REVOKED]);
  const rev = await page(env, cookie);
  assert.deepEqual([rev.body.connected, rev.body.error, rev.body.totals.clicks], [true, REVOKED, 21]);
  // A failed sync shows its error when the grant itself is fine.
  await q(`UPDATE a_google SET error = NULL WHERE id = 1`);
  await q(`INSERT INTO a_jobs (id, error, more) VALUES ('gsc-sync', 'Search Console answered 403: User does not have sufficient permission.', true)`);
  const failed = await page(env, cookie);
  assert.deepEqual([failed.body.error, failed.body.syncing], ['Search Console answered 403: User does not have sufficient permission.', true]);
  assert.equal((await search(new Request(`${SITE}/admin/api/content/search`, { method: 'PUT', headers: { cookie } }), env)).status, 405);
  await q(`DROP TABLE a_gsc_rows`);
  const before = await page(env, cookie);
  assert.equal(before.status, 503);
  assert.match(before.body.message, /migration/);
});

test('Sync now: POST content/search?action=sync runs one batch under the job\'s lease, and a second call while it runs does nothing', async () => {
  let release: () => void = () => {};
  let hold = false;
  const { q, env, cookie, calls } = await setup({ query: async (body: any): Promise<[number, unknown]> => {
    if (hold) await new Promise<void>(r => { release = r; });
    return [200, { rows: dailyRows(body) }];
  } }, { CRON_SECRET: CRON });
  const post = (query: string, headers: Record<string, string> = { cookie, origin: SITE }) =>
    search(new Request(`${SITE}/admin/api/content/search${query}`, { method: 'POST', headers }), env).then(async r => ({ status: r.status, body: await r.json() as any }));
  assert.equal((await post('?action=sync', { origin: SITE })).status, 401, 'signed in only');
  const elsewhere = await post('?action=sync', { cookie, origin: 'https://elsewhere.test' });
  assert.deepEqual([elsewhere.status, elsewhere.body.message], [403, 'Sync Search Console from the dashboard page.']);
  assert.equal((await post('?action=other')).status, 400);
  const notConnected = await post('?action=sync');
  assert.deepEqual([notConnected.status, notConnected.body.message], [409, 'Connect Search Console first.']);
  const off = await search(new Request(`${SITE}/admin/api/content/search?action=sync`, { method: 'POST', headers: { cookie, origin: SITE } }), { ...env, GOOGLE_OAUTH_CLIENT_ID: undefined });
  assert.equal(off.status, 409);
  await connected(q, env);
  const first = await post('?action=sync');
  assert.deepEqual([first.status, first.body.ok, first.body.more], [200, true, true]);
  assert.match(first.body.note, /^Synced sc-domain:sample\.test from 2026-02-13 to 2026-10-18\./);
  assert.equal(ranges(calls).length, 8, 'one batch of the job, as the cron runs it');
  const job = (await q(`SELECT lease_until, last_ok_at FROM a_jobs WHERE id = 'gsc-sync'`))[0]!;
  assert.deepEqual([job.lease_until, !!job.last_ok_at], [null, true], 'the lease is let go and the run is recorded');
  // A sync that is still running holds the lease: the second click does nothing and says so.
  hold = true; calls.length = 0;
  const running = post('?action=sync');
  await new Promise(r => setTimeout(r, 50));
  const second = await post('?action=sync');
  assert.deepEqual([second.status, second.body.ok, second.body.message], [409, false, 'A sync is already running. This click did nothing; the page updates when it finishes.']);
  hold = false; release();
  const done = await running;
  assert.equal(done.status, 200);
  assert.equal(ranges(calls).filter(r => r[0] === '2026-10-12').length, 1, 'only the first click pulled');
});

test('disconnect: DELETE content/search?grant=1 clears the grant, same origin only', async () => {
  const { q, env, cookie, calls } = await setup();
  await connected(q, env);
  await seed(q);
  const del = (query: string, headers: Record<string, string>) => search(new Request(`${SITE}/admin/api/content/search${query}`, { method: 'DELETE', headers }), env);
  assert.equal((await del('?grant=1', { origin: SITE })).status, 401);
  assert.equal((await del('?grant=1', { cookie, origin: 'https://elsewhere.test' })).status, 403);
  assert.equal((await del('', { cookie, origin: SITE })).status, 400);
  assert.ok((await googleRow(q)).grant_sealed, 'nothing changed yet');
  const ok = await del('?grant=1', { cookie, origin: SITE });
  assert.deepEqual([ok.status, (await ok.json() as any).ok], [200, true]);
  const row = await googleRow(q);
  assert.deepEqual([row.grant_sealed, row.granted_by, row.error, row.property], [null, null, null, 'sc-domain:sample.test']);
  const revoke = calls.find(c => c.url.startsWith('https://oauth2.googleapis.com/revoke'))!;
  assert.equal(revoke.form!.get('token'), '1//refresh-secret-1', 'Google is asked to revoke it too');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_gsc_rows`))[0]!.n), SEED.length, 'the rows stay');
  assert.equal((await page(env, cookie)).body.connected, false);
});

// ---------- The Search Console API turned off in the Cloud project ----------
// Google's real answer, as a live Preview got it (the project number is a neutral fake). The message is long: the
// activation link in it was cut to "overview?" when only the message was read, so the structured fields are what count.
const PROJECT = '123456789012';
const OFF_MESSAGE = `Google Search Console API has not been used in project ${PROJECT} before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=${PROJECT} then retry. If you enabled this API recently, wait a few minutes for the action to propagate to our systems and retry.`;
const ACTIVATE = `https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=${PROJECT}`;
const API_OFF_403: [number, unknown] = [403, { error: {
  code: 403, message: OFF_MESSAGE, status: 'PERMISSION_DENIED',
  errors: [{ message: OFF_MESSAGE, domain: 'usageLimits', reason: 'accessNotConfigured', extendedHelp: 'https://console.developers.google.com' }],
  details: [
    { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED', domain: 'googleapis.com',
      metadata: { service: 'searchconsole.googleapis.com', consumer: `projects/${PROJECT}`, activationUrl: ACTIVATE, serviceTitle: 'Google Search Console API', containerInfo: PROJECT } },
    { '@type': 'type.googleapis.com/google.rpc.LocalizedMessage', locale: 'en-US', message: OFF_MESSAGE },
    { '@type': 'type.googleapis.com/google.rpc.Help', links: [{ description: 'Google developers console API activation', url: ACTIVATE }] }
  ] } }];
const OFF_TEXT = `Turn on the Google Search Console API in Google Cloud project ${PROJECT}, wait a few minutes, then select Sync now.`;

test('the API turned off: read from Google\'s structured error, with the project kept in the link, and never a reason to connect again', () => {
  const stored = apiOff(API_OFF_403[0], API_OFF_403[1] as Record<string, unknown>)!;
  assert.equal(stored, `${OFF_TEXT} ${ACTIVATE}`);
  assert.deepEqual(fixOf(stored), { text: OFF_TEXT, url: ACTIVATE });
  assert.equal(needsConnect(stored), false, 'turning the API on is the fix, not a new Connect');
  // Only the old errors[] reason and the message: the link is built from the project number in it.
  const bare = apiOff(403, { error: { code: 403, message: OFF_MESSAGE, errors: [{ reason: 'accessNotConfigured' }] } })!;
  assert.equal(fixOf(bare)!.url, `https://console.cloud.google.com/apis/library/searchconsole.googleapis.com?project=${PROJECT}`);
  // A link that is not Google's own console is never used.
  const odd = apiOff(403, { error: { details: [{ reason: 'SERVICE_DISABLED', metadata: { consumer: `projects/${PROJECT}`, activationUrl: 'https://evil.example/?project=' + PROJECT } }] } })!;
  assert.equal(fixOf(odd)!.url, `https://console.cloud.google.com/apis/library/searchconsole.googleapis.com?project=${PROJECT}`);
  // Any other 403 is not this.
  assert.equal(apiOff(403, { error: { code: 403, message: 'User does not have sufficient permission for site.', errors: [{ reason: 'forbidden' }] } }), null);
  assert.equal(apiOff(500, { error: { details: [{ reason: 'SERVICE_DISABLED' }] } }), null);
  // Which errors a new Connect fixes.
  assert.equal(needsConnect(REVOKED), true);
  assert.equal(needsConnect('Search Console answered 403: User does not have sufficient permission for site.'), true);
  assert.equal(needsConnect('Search Console answered 500: Internal error encountered.'), false);
  assert.equal(needsConnect(null), false);
});

test('the API off at Connect: the stored error says to turn it on, and Sync now lists the property again and clears it', async () => {
  let off = true;
  const { q, env, cookie, calls } = await setup({
    sites: () => (off ? API_OFF_403 : [200, { siteEntry: [{ siteUrl: 'sc-domain:sample.test', permissionLevel: 'siteOwner' }] }]),
    query: body => [200, { rows: dailyRows(body) }]
  }, { CRON_SECRET: CRON });
  await callback(back(cookie, { code: 'c', state: await startConnect(env, cookie) }), env);
  let row = await googleRow(q);
  assert.deepEqual([row.property, !!row.grant_sealed, row.error], [null, true, `${OFF_TEXT} ${ACTIVATE}`]);
  let p = await page(env, cookie);
  assert.deepEqual([p.body.connected, p.body.error, p.body.fix, p.body.reconnect], [true, `${OFF_TEXT} ${ACTIVATE}`, { text: OFF_TEXT, url: ACTIVATE }, false]);
  let g = (await moduleStatus(env, q)).find(m => m.key === 'google')!;
  assert.deepEqual([g.ok, g.connected, g.fix, g.reconnect], [false, true, { text: OFF_TEXT, url: ACTIVATE }, false], 'the Connections row carries the same fix');
  // Sync now before it is turned on: still off, said once, the same way.
  const post = () => search(new Request(`${SITE}/admin/api/content/search?action=sync`, { method: 'POST', headers: { cookie, origin: SITE } }), env).then(async r => ({ status: r.status, body: await r.json() as any }));
  const early = await post();
  assert.equal(early.status, 502);
  assert.equal((await googleRow(q)).error, `${OFF_TEXT} ${ACTIVATE}`);
  // Turned on: Sync now picks the property, pulls, and the error is gone, with no new Connect.
  off = false; calls.length = 0;
  const now = await post();
  assert.deepEqual([now.status, now.body.ok], [200, true]);
  row = await googleRow(q);
  assert.deepEqual([row.property, row.error], ['sc-domain:sample.test', null]);
  assert.ok(ranges(calls).length > 0, 'it pulled in the same run');
  p = await page(env, cookie);
  assert.deepEqual([p.body.error, p.body.fix, p.body.reconnect], [null, null, false]);
  g = (await moduleStatus(env, q)).find(m => m.key === 'google')!;
  assert.deepEqual([g.ok, g.fix, g.property, g.account, !!g.lastSyncAt], [true, null, 'sc-domain:sample.test', 'person@sample.test', true]);
});

test('the API off during a sync: stored as the error, and the next good sync clears it', async () => {
  let off = true;
  const { q, env } = await setup({ query: body => (off ? API_OFF_403 : [200, { rows: dailyRows(body) }]) }, { CRON_SECRET: CRON });
  await connected(q, env);
  const failed = await runSync(env);
  assert.equal(failed.error, `${OFF_TEXT} ${ACTIVATE}`, 'the job says the same words');
  assert.equal((await googleRow(q)).error, `${OFF_TEXT} ${ACTIVATE}`);
  let g = (await moduleStatus(env, q)).find(m => m.key === 'google')!;
  assert.deepEqual([g.ok, g.detail, g.fix!.url], [false, `${OFF_TEXT} ${ACTIVATE}`, ACTIVATE]);
  off = false;
  const ok = await runSync(env);
  assert.equal(ok.error, null);
  assert.equal((await googleRow(q)).error, null);
  g = (await moduleStatus(env, q)).find(m => m.key === 'google')!;
  assert.deepEqual([g.ok, g.fix], [true, null], 'status shows no error');
});

test('Connect from Settings comes back to Settings, and its state cannot be changed to say otherwise', async () => {
  const { env, cookie } = await setup({ sites: () => [200, { siteEntry: [{ siteUrl: 'sc-domain:sample.test', permissionLevel: 'siteOwner' }] }] });
  const res = await connect(get('google/connect?to=settings', cookie), env);
  const state = new URL(res.headers.get('location')!).searchParams.get('state')!;
  assert.match(state, /\.s$/);
  const done = await callback(back(cookie, { code: 'c', state }), env);
  assert.equal(done.headers.get('location'), '/admin#/settings/connections');
  const denied = await callback(back(cookie, { error: 'access_denied', state }), env);
  assert.equal(denied.headers.get('location'), '/admin#/settings/connections?google=denied');
  // A Settings mark added to a Content state fails the check: the mark is under the hmac.
  const plain = await startConnect(env, cookie);
  const forged = await callback(back(cookie, { code: 'c', state: plain + '.s' }), env);
  assert.equal(forged.headers.get('location'), '/admin#/settings/connections?google=state');
  const content = await callback(back(cookie, { code: 'c', state: plain }), env);
  assert.equal(content.headers.get('location'), '/admin#/content/search');
});

// ---------- Picking a property, and Your site on a Preview ----------

test('propertyFor: sc-domain on the bare domain for www. or not, then https, then http URL properties', () => {
  assert.equal(propertyFor(['sc-domain:sample.test'], 'www.sample.test'), 'sc-domain:sample.test', 'Your site with www. still finds the domain property');
  assert.equal(propertyFor(['https://www.sample.test/', 'sc-domain:sample.test'], 'sample.test'), 'sc-domain:sample.test', 'the domain property first');
  assert.equal(propertyFor(['https://sample.test/'], 'www.sample.test'), 'https://sample.test/');
  assert.equal(propertyFor(['http://www.sample.test/'], 'sample.test'), 'http://www.sample.test/', 'an old http property');
  assert.equal(propertyFor(['https://www.sample.test/', 'http://sample.test/'], 'sample.test'), 'https://www.sample.test/', 'https before http');
  assert.equal(propertyFor(['sc-domain:other.test'], 'sample.test'), null);
  assert.equal(domainOfProperty('sc-domain:sample.test'), 'sample.test');
  assert.equal(domainOfProperty('https://www.sample.test/'), 'sample.test');
});

test('on a Preview, a Google user whose properties are not Your site is offered them to pick, with no new Connect', async () => {
  const preview = 'my-branch-abc123.vercel.app';
  const { q, env, cookie } = await setup({
    sites: () => [200, { siteEntry: [{ siteUrl: 'sc-domain:sample.test', permissionLevel: 'siteOwner' }, { siteUrl: 'https://unverified.test/', permissionLevel: 'siteUnverifiedUser' }] }],
    query: body => [200, { rows: dailyRows(body) }]
  }, { site: undefined, CRON_SECRET: CRON });
  const at = (path: string, init: RequestInit = {}) => new Request(`https://${preview}/admin/api/${path}`, init);
  // Connect from the preview address: Your site is that address, which no property is for.
  const res = await connect(new Request(`https://${preview}/admin/api/google/connect`, { headers: { cookie } }), env);
  const state = new URL(res.headers.get('location')!).searchParams.get('state')!;
  await callback(new Request(`https://${preview}/admin/api/google/callback?${new URLSearchParams({ code: 'c', state })}`, { headers: { cookie } }), env);
  const error = `No Search Console property matches Your site, ${preview}. This Google user can see sc-domain:sample.test. Pick one of them, or set Your site to the domain you track.`;
  assert.equal((await googleRow(q)).error, error);
  assert.doesNotMatch(error, /Give it access/, 'never asks to give access to a preview address');
  const p = await (await search(at('content/search', { headers: { cookie } }), env)).json() as any;
  assert.deepEqual([p.properties, p.siteFromHost, p.reconnect, p.fix], [['sc-domain:sample.test'], true, false, null], 'the one property to offer, and not a reason to connect again');
  const g = (await moduleStatus(env, q)).find(m => m.key === 'google')!;
  assert.deepEqual([g.properties, g.siteFromHost], [['sc-domain:sample.test'], true], 'Settings offers the same');
  const pick = (body: unknown, origin = `https://${preview}`) => search(at('content/search?action=property', { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env)
    .then(async r => ({ status: r.status, body: await r.json() as any }));
  assert.equal((await pick({ property: 'sc-domain:sample.test' }, 'https://elsewhere.test')).status, 403);
  const bad = await pick({ property: 'sc-domain:not-listed.test' });
  assert.deepEqual([bad.status, bad.body.field], [400, 'property']);
  assert.equal((await pick({ property: 'https://unverified.test/' })).status, 400, 'an unverified one is not offered or kept');
  // One click: the property, and its domain as Your site.
  const ok = await pick({ property: 'sc-domain:sample.test', site: true });
  assert.deepEqual([ok.status, ok.body.property, ok.body.domain], [200, 'sc-domain:sample.test', 'sample.test']);
  const row = await googleRow(q);
  assert.deepEqual([row.property, row.error, !!row.grant_sealed], ['sc-domain:sample.test', null, true], 'kept with the stored grant; the error is gone');
  assert.equal((await q(`SELECT domain FROM a_prompt_settings WHERE id = 1`))[0]!.domain, 'sample.test', 'Your site is set too');
  const after = await (await search(at('content/search', { headers: { cookie } }), env)).json() as any;
  assert.deepEqual([after.error, after.properties, after.siteFromHost], [null, [], false]);
  assert.equal((await runSync(env)).error, null, 'and it syncs');
});

test('changing Your site, then Sync now, finds the property: no reconnect', async () => {
  const { q, env } = await setup({ sites: () => [200, { siteEntry: [{ siteUrl: 'sc-domain:sample.test', permissionLevel: 'siteOwner' }] }], query: body => [200, { rows: dailyRows(body) }] }, { CRON_SECRET: CRON });
  await connected(q, env, null);
  await q(`UPDATE a_google SET error = 'No Search Console property matches Your site, my-branch.vercel.app. This Google user can see sc-domain:sample.test. Pick one of them, or set Your site to the domain you track.' WHERE id = 1`);
  await q(`UPDATE a_prompt_settings SET domain = 'www.sample.test' WHERE id = 1`);
  assert.equal((await runSync(env)).error, null);
  const row = await googleRow(q);
  assert.deepEqual([row.property, row.error], ['sc-domain:sample.test', null]);
});
