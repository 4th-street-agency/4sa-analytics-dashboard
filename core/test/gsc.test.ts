// Search Console: Connect on the client's own Google OAuth app (google.ts). Google is never called for real: every
// call goes through env.fetch, which these tests replace with fakeGoogle().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessToken, callback, connect, REVOKED, SCOPE } from '../server/google.ts';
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
  query?: (body: any, property: string) => [number, unknown];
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
    if (m && script.query) return reply(script.query(call.json, decodeURIComponent(m[1]!)));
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

test('no matching property stores an error listing what the user can see', async () => {
  const { q, env, cookie } = await setup({ sites: () => [200, { siteEntry: [
    { siteUrl: 'sc-domain:other.test', permissionLevel: 'siteOwner' }, { siteUrl: 'https://third.test/', permissionLevel: 'siteFullUser' }] }] });
  const res = await callback(back(cookie, { code: 'c', state: await startConnect(env, cookie) }), env);
  assert.equal(res.headers.get('location'), '/admin#/content/search');
  const row = await googleRow(q);
  assert.equal(row.property, null);
  assert.ok(row.grant_sealed, 'the grant is kept, so adding access later needs no new Connect');
  assert.equal(row.error, 'No Search Console property for sample.test. This Google user can see sc-domain:other.test, https://third.test/. Give it access to sample.test, or connect with a user that has it.');
  // Nothing at all.
  const none = await setup({ sites: () => [200, {}] });
  await callback(back(none.cookie, { code: 'c', state: await startConnect(none.env, none.cookie) }), none.env);
  assert.equal((await googleRow(none.q)).error, 'This Google user cannot see any Search Console property. Connect with a user that has access to sample.test.');
  // Listing failed: reported as a failure, not as no access.
  const fail = await setup({ sites: () => [500, { error: { code: 500, message: 'Backend error' } }] });
  await callback(back(fail.cookie, { code: 'c', state: await startConnect(fail.env, fail.cookie) }), fail.env);
  assert.equal((await googleRow(fail.q)).error, 'Search Console did not list the properties (500: Backend error). Connect Search Console again.');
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
  site = 'https://sample.test/';
  await callback(back(cookie, { code: 'c', state: await startConnect(env, cookie) }), env);
  assert.equal((await googleRow(q)).property, 'https://sample.test/');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_gsc_rows`))[0]!.n), 0);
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
