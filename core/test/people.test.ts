// Settings, People: POST and DELETE /admin/api/people (people.ts) and the sources people() reports (auth.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handoff, login, me, mintHandoff, people, verify, type Person } from '../server/auth.ts';
import { ADDED_MAX, peopleRoute } from '../server/people.ts';
import { handle } from '../server/router.ts';
import { allowed, sessionEmail, type Env, type Query } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

const ALLOWLIST = 'owner@sample.test,@team.sample.test';
const OWNER = 'owner@sample.test';
const DOMAIN_MSG = 'Add one full email address. Domain rules are set in hosting.';
const HOSTING_MSG = 'That address can already sign in. It is set in hosting.';
const ADDED_MSG = 'Added. They can sign in now with that address.';
const FULL_MSG = 'The list is full (200 people). Remove someone first.';
const MIGRATE_MSG = 'Run the database update first (INSTALL step 3).';
const NOT_ADDED_MSG = 'That person was not added here.';
const SELF_MSG = 'You cannot remove yourself.';

async function setup(over: Partial<Env> = {}) {
  const { q } = await newDb();
  const env = makeEnv(q, { ANALYTICS_ALLOWLIST: ALLOWLIST, ...over });
  return { q, env, cookie: await signIn(env, OWNER) };
}

const URL_ = `${SITE}/admin/api/people`;
function post(body: unknown, cookie: string | undefined, headers: Record<string, string> = {}) {
  return new Request(URL_, {
    method: 'POST',
    headers: { origin: SITE, 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}
function del(email: string, cookie: string | undefined, headers: Record<string, string> = {}) {
  return new Request(`${URL_}?email=${encodeURIComponent(email)}`, {
    method: 'DELETE', headers: { origin: SITE, ...(cookie ? { cookie } : {}), ...headers }
  });
}
const get = (path: string, cookie?: string) => new Request(`${SITE}${path}`, { headers: cookie ? { cookie } : {} });
const grant = (q: Query, email: string, by = OWNER, at = '2026-10-20T15:00:00Z') =>
  q(`INSERT INTO a_access (email, added_by, added_at) VALUES ($1, $2, $3::timestamptz)`, [email, by, at]);
const row = async (q: Query, email: string) => (await q(`SELECT * FROM a_access WHERE email = $1`, [email]))[0];
const find = (list: Person[], email: string) => list.find(p => p.email === email);

test('POST adds one address, lowercased and trimmed, and that person can sign in', async () => {
  const { q, env, cookie } = await setup();
  const res = await peopleRoute(post({ email: '  Guest@Example.com ' }, cookie), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.message, ADDED_MSG);
  const added = find(body.people, 'guest@example.com');
  assert.deepEqual(added, { email: 'guest@example.com', source: 'added', lastSignIn: '', addedBy: OWNER, addedAt: 'Oct 21, 12:00 PM' });
  const r = await row(q, 'guest@example.com');
  assert.equal(r?.added_by, OWNER);
  assert.equal(r?.removed_at, null);
  assert.equal(await allowed(env, 'guest@example.com'), true);
  const guest = await signIn(env, 'guest@example.com');
  assert.ok(guest.startsWith('a_session='), 'the added person signs in');
  assert.equal(await sessionEmail(get('/admin/api/me', guest), env), 'guest@example.com');
  assert.equal(find(await people(env), 'guest@example.com')?.lastSignIn, 'Oct 21, 12:00 PM');
});

test('POST goes through the catch-all router at /admin/api/people', async () => {
  const { env, cookie } = await setup();
  const res = await handle(post({ email: 'guest@example.com' }, cookie), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).message, ADDED_MSG);
});

test('POST refuses @domain and malformed input', async () => {
  const { q, env, cookie } = await setup();
  for (const email of ['@example.com', ' @example.com', 'not an email', 'a@b', 'two@example.com,three@example.com', '', 42, null]) {
    const res = await peopleRoute(post({ email }, cookie), env);
    assert.equal(res.status, 400, String(email));
    assert.deepEqual(await res.json(), { ok: false, message: DOMAIN_MSG }, String(email));
  }
  for (const raw of ['{not json', '[]', 'null', '"guest@example.com"']) {
    const res = await peopleRoute(post(raw, cookie), env);
    assert.equal(res.status, 400, raw);
    assert.equal((await res.json()).message, DOMAIN_MSG, raw);
  }
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_access`))[0]?.n, 0);
});

test('POST refuses an address the env allowlist already covers, exact or by domain', async () => {
  const { q, env, cookie } = await setup();
  for (const email of ['owner@sample.test', ' Owner@Sample.test', 'x@team.sample.test']) {
    const res = await peopleRoute(post({ email }, cookie), env);
    assert.equal(res.status, 400, email);
    assert.deepEqual(await res.json(), { ok: false, message: HOSTING_MSG }, email);
  }
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_access`))[0]?.n, 0);
});

test('POST of an address already added is a no-op with the success answer', async () => {
  const { q, env, cookie } = await setup();
  await grant(q, 'guest@example.com', 'first@team.sample.test');
  const before = await row(q, 'guest@example.com');
  const res = await peopleRoute(post({ email: 'GUEST@example.com' }, cookie), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.message, ADDED_MSG);
  assert.equal(body.people.filter((p: Person) => p.email === 'guest@example.com').length, 1);
  assert.deepEqual(await row(q, 'guest@example.com'), before, 'the first grant keeps its adder and date');
});

test('POST at the cap answers 409; a removed row does not count; an active address is still a no-op', async () => {
  const { q, env, cookie } = await setup();
  assert.equal(ADDED_MAX, 200);
  await q(`INSERT INTO a_access (email, added_by) SELECT 'p' || g || '@example.com', 'owner@sample.test' FROM generate_series(1, 200) g`);
  await q(`INSERT INTO a_access (email, added_by, removed_by, removed_at) VALUES ('gone@example.com', 'owner@sample.test', 'owner@sample.test', now())`);

  let res = await peopleRoute(post({ email: 'new@example.com' }, cookie), env);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { ok: false, message: FULL_MSG });
  res = await peopleRoute(post({ email: 'gone@example.com' }, cookie), env);
  assert.equal(res.status, 409, 'adding a removed person back counts against the cap');
  assert.notEqual((await row(q, 'gone@example.com'))?.removed_at, null);

  res = await peopleRoute(post({ email: 'p7@example.com' }, cookie), env);
  assert.equal(res.status, 200, 'an address already active is not refused at the cap');

  await q(`UPDATE a_access SET removed_at = now(), removed_by = 'owner@sample.test' WHERE email = 'p1@example.com'`);
  res = await peopleRoute(post({ email: 'new@example.com' }, cookie), env);
  assert.equal(res.status, 200);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_access WHERE removed_at IS NULL`))[0]?.n, 200);
});

test('POST guards: 401 signed out, 403 cross-site Origin, 415 not JSON, 413 over 1 KB, 405 GET', async () => {
  const { q, env, cookie } = await setup();
  const signedOut = await peopleRoute(post({ email: 'guest@example.com' }, undefined), env);
  assert.equal(signedOut.status, 401);
  assert.equal((await signedOut.json()).signedIn, false);
  assert.equal((await peopleRoute(post({ email: 'guest@example.com' }, undefined, { origin: 'https://other.example.com' }), env)).status, 401,
    'the session is checked first');
  assert.equal((await peopleRoute(post({ email: 'guest@example.com' }, 'a_session=not-a-real-token'), env)).status, 401);

  const crossSite: Array<Record<string, string>> = [{ origin: 'https://other.example.com' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }];
  for (const headers of crossSite) {
    const res = await peopleRoute(post({ email: 'guest@example.com' }, cookie, headers), env);
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.deepEqual(await res.json(), { ok: false, message: 'Change people from the dashboard page.' });
    const d = await peopleRoute(del('guest@example.com', cookie, headers), env);
    assert.equal(d.status, 403, `DELETE ${JSON.stringify(headers)}`);
  }

  assert.equal((await peopleRoute(post({ email: 'guest@example.com' }, cookie, { 'content-type': 'text/plain' }), env)).status, 415);
  assert.equal((await peopleRoute(post('email=guest@example.com', cookie, { 'content-type': 'application/x-www-form-urlencoded' }), env)).status, 415);
  const big = await peopleRoute(post({ email: 'guest@example.com', pad: 'x'.repeat(1024) }, cookie), env);
  assert.equal(big.status, 413);
  assert.equal((await big.json()).ok, false);
  // 1 KB is counted in bytes: 400 three-byte characters are 1200 bytes.
  assert.equal((await peopleRoute(post({ email: 'guest@example.com', pad: '€'.repeat(400) }, cookie), env)).status, 413);

  for (const method of ['GET', 'PUT', 'PATCH']) {
    const res = await peopleRoute(new Request(URL_, { method, headers: { cookie, origin: SITE } }), env);
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'POST, DELETE');
  }
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_access`))[0]?.n, 0, 'no guarded request wrote a row');
});

test('DELETE guards: 401 signed out', async () => {
  const { q, env } = await setup();
  await grant(q, 'guest@example.com');
  assert.equal((await peopleRoute(del('guest@example.com', undefined), env)).status, 401);
  assert.equal((await row(q, 'guest@example.com'))?.removed_at, null);
});

test('POST and DELETE answer 503 with the table missing', async () => {
  const { q, env, cookie } = await setup();
  await q('DROP TABLE a_access');
  const p = await peopleRoute(post({ email: 'guest@example.com' }, cookie), env);
  assert.equal(p.status, 503);
  assert.deepEqual(await p.json(), { ok: false, message: MIGRATE_MSG });
  const d = await peopleRoute(del('guest@example.com', cookie), env);
  assert.equal(d.status, 503);
  assert.deepEqual(await d.json(), { ok: false, message: MIGRATE_MSG });
  // The input rules still answer first, and the env people keep working.
  assert.equal((await peopleRoute(post({ email: '@example.com' }, cookie), env)).status, 400);
  assert.equal((await peopleRoute(post({ email: 'x@team.sample.test' }, cookie), env)).status, 400);
  const meRes = await me(get('/admin/api/me', cookie), env);
  assert.equal(meRes.status, 200);
});

test('DELETE removes an added person and ends their session', async () => {
  const { q, env, cookie } = await setup();
  await grant(q, 'guest@example.com');
  const guest = await signIn(env, 'guest@example.com');
  assert.equal(await sessionEmail(get('/admin/api/me', guest), env), 'guest@example.com');

  const res = await peopleRoute(del(' Guest@Example.com', cookie), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.ok(Array.isArray(body.people));
  assert.equal(find(body.people, 'guest@example.com'), undefined, 'gone from the list');
  const r = await row(q, 'guest@example.com');
  assert.equal(r?.removed_by, OWNER);
  assert.ok(r?.removed_at, 'removed_at is set');
  assert.equal(await sessionEmail(get('/admin/api/me', guest), env), null);
  assert.equal((await me(get('/admin/api/me', guest), env)).status, 401);

  const again = await peopleRoute(del('guest@example.com', cookie), env);
  assert.equal(again.status, 404, 'a second remove finds no active grant');
  assert.equal((await again.json()).message, NOT_ADDED_MSG);
});

test('DELETE refuses env entries, unknown addresses and yourself', async () => {
  const { q, env, cookie } = await setup();
  for (const email of ['person@sample.test', 'stranger@example.com', 'any@team.sample.test', '@team.sample.test', 'not an email', '']) {
    const res = await peopleRoute(del(email, cookie), env);
    assert.equal(res.status, 404, email);
    assert.deepEqual(await res.json(), { ok: false, message: NOT_ADDED_MSG }, email);
  }
  const noParam = await peopleRoute(new Request(URL_, { method: 'DELETE', headers: { cookie, origin: SITE } }), env);
  assert.equal(noParam.status, 404);

  await grant(q, 'guest@example.com');
  const guest = await signIn(env, 'guest@example.com');
  const self = await peopleRoute(del('GUEST@example.com', guest), env);
  assert.equal(self.status, 400);
  assert.deepEqual(await self.json(), { ok: false, message: SELF_MSG });
  assert.equal((await row(q, 'guest@example.com'))?.removed_at, null, 'still granted');
  const ownerSelf = await peopleRoute(del(OWNER, cookie), env);
  assert.equal(ownerSelf.status, 400);
  assert.equal((await ownerSelf.json()).message, SELF_MSG);
});

test('self-remove is refused before the database is touched', async () => {
  const { q, env } = await setup();
  await grant(q, 'guest@example.com');
  const guest = await signIn(env, 'guest@example.com');
  const seen: string[] = [];
  const counted: Query = (text, params) => { seen.push(text); return q(text, params); };
  const res = await peopleRoute(del('guest@example.com', guest), { ...env, db: counted });
  assert.equal(res.status, 400);
  assert.equal(seen.length, 1, 'only the session lookup ran');
  assert.match(seen[0]!, /a_sessions/);
});

test('remove then add again: active, new added_by, removed fields cleared', async () => {
  const { q, env, cookie } = await setup();
  await grant(q, 'guest@example.com', 'first@team.sample.test');
  assert.equal((await peopleRoute(del('guest@example.com', cookie), env)).status, 200);
  assert.equal(await allowed(env, 'guest@example.com'), false);

  const second = await signIn(env, 'second@team.sample.test');
  const later = { ...env, now: () => new Date('2026-10-22T20:30:00Z') };
  const res = await peopleRoute(post({ email: 'guest@example.com' }, second), later);
  assert.equal(res.status, 200);
  const r = await row(q, 'guest@example.com');
  assert.equal(r?.added_by, 'second@team.sample.test');
  assert.equal(new Date(r?.added_at as string).toISOString(), '2026-10-22T20:30:00.000Z');
  assert.equal(r?.removed_by, null);
  assert.equal(r?.removed_at, null);
  assert.equal(await allowed(env, 'guest@example.com'), true);
  const listed = find((await res.json()).people, 'guest@example.com');
  assert.equal(listed?.addedBy, 'second@team.sample.test');
  assert.equal(listed?.addedAt, 'Oct 22, 3:30 PM');
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_access`))[0]?.n, 1, 'one row, history kept in place');
});

test('people(): hosting, then added newest first, then domain sign-ins; an address in env and granted shows once as hosting', async () => {
  const { q, env, cookie } = await setup({ ANALYTICS_ALLOWLIST: `${ALLOWLIST},both@sample.test` });
  await grant(q, 'older@example.com', OWNER, '2026-10-18T15:00:00Z');
  await grant(q, 'newer@example.com', 'any@team.sample.test', '2026-10-20T15:00:00Z');
  await grant(q, 'both@sample.test', OWNER, '2026-10-19T15:00:00Z');
  await grant(q, 'removed@example.com', OWNER, '2026-10-19T16:00:00Z');
  await q(`UPDATE a_access SET removed_at = now(), removed_by = 'owner@sample.test' WHERE email = 'removed@example.com'`);
  await signIn(env, 'newer@example.com');
  await signIn(env, 'any@team.sample.test');
  // Signed in once, then left the allowlist: never listed.
  await q(`INSERT INTO a_people (email, added_by, last_sign_in) VALUES ('former@example.com', 'allowlist', now())`);

  const list = await people(env);
  assert.deepEqual(list.map(p => [p.email, p.source]), [
    ['owner@sample.test', 'hosting'],
    ['@team.sample.test', 'hosting'],
    ['both@sample.test', 'hosting'],
    ['newer@example.com', 'added'],
    ['older@example.com', 'added'],
    ['any@team.sample.test', 'domain']
  ]);
  assert.deepEqual(find(list, 'owner@sample.test'), { email: 'owner@sample.test', source: 'hosting', lastSignIn: 'Oct 21, 12:00 PM' });
  assert.deepEqual(find(list, '@team.sample.test'), { email: '@team.sample.test', source: 'hosting', lastSignIn: '' });
  assert.deepEqual(find(list, 'both@sample.test'), { email: 'both@sample.test', source: 'hosting', lastSignIn: '' });
  assert.deepEqual(find(list, 'newer@example.com'),
    { email: 'newer@example.com', source: 'added', lastSignIn: 'Oct 21, 12:00 PM', addedBy: 'any@team.sample.test', addedAt: 'Oct 20, 10:00 AM' });
  assert.deepEqual(find(list, 'older@example.com'),
    { email: 'older@example.com', source: 'added', lastSignIn: '', addedBy: OWNER, addedAt: 'Oct 18, 10:00 AM' });
  assert.deepEqual(find(list, 'any@team.sample.test'), { email: 'any@team.sample.test', source: 'domain', lastSignIn: 'Oct 21, 12:00 PM' });

  // The granted address that is also in hosting cannot be removed here.
  const d = await peopleRoute(del('both@sample.test', cookie), env);
  assert.equal(d.status, 404);
  assert.equal((await d.json()).message, NOT_ADDED_MSG);
  assert.equal((await row(q, 'both@sample.test'))?.removed_at, null);

  // me carries the same list.
  const body = await (await me(get('/admin/api/me', cookie), env)).json();
  assert.deepEqual(body.people, list);
});

test('people() uses one query for sign-ins and one for grants', async () => {
  const { q, env } = await setup();
  for (let i = 0; i < 5; i++) await grant(q, `g${i}@example.com`);
  let calls = 0;
  const counted: Query = (text, params) => { calls++; return q(text, params); };
  await people({ ...env, db: counted });
  assert.equal(calls, 2);
});

test('people() with the table missing lists hosting and domain entries and does not throw', async () => {
  const { q, env, cookie } = await setup();
  await signIn(env, 'any@team.sample.test');
  await q('DROP TABLE a_access');
  const list = await people(env);
  assert.deepEqual(list.map(p => [p.email, p.source]), [
    ['owner@sample.test', 'hosting'],
    ['@team.sample.test', 'hosting'],
    ['any@team.sample.test', 'domain']
  ]);
  const meRes = await me(get('/admin/api/me', cookie), env);
  assert.equal(meRes.status, 200);
  assert.deepEqual((await meRes.json()).people, list);
});

test('DELETE revokes the agent keys the removed person made; keys made by others stay live', async () => {
  const { q, env, cookie } = await setup();
  await grant(q, 'guest@example.com');
  const guest = await signIn(env, 'guest@example.com');
  const makeKey = async (who: string, label: string) => {
    const res = await handle(new Request(`${SITE}/admin/api/agent-keys`, {
      method: 'POST', headers: { origin: SITE, cookie: who, 'content-type': 'application/json' }, body: JSON.stringify({ label, scope: 'full' })
    }), env);
    assert.equal(res.status, 201);
    return (await res.json()).secret as string;
  };
  const tools = async (key: string) => (await handle(new Request(`${SITE}/admin/api/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.31', authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  }), env)).status;
  const guestKey = await makeKey(guest, 'Guest agent');
  const ownerKey = await makeKey(cookie, 'Owner agent');
  assert.equal(await tools(guestKey), 200, 'the guest key works while they are added');

  assert.equal((await peopleRoute(del('guest@example.com', cookie), env)).status, 200);
  assert.equal(await tools(guestKey), 401, 'the removed person\'s key no longer works');
  assert.equal(await tools(ownerKey), 200, 'a key made by someone else stays live');
  const keys = await q(`SELECT created_by, revoked_at FROM a_mcp_keys ORDER BY id`);
  assert.equal(keys[0]?.created_by, 'guest@example.com');
  assert.equal(new Date(keys[0]?.revoked_at as string).toISOString(), '2026-10-21T17:00:00.000Z');
  assert.equal(keys[1]?.revoked_at, null);
});

test('DELETE still removes when the a_mcp_keys table is missing', async () => {
  const { q, env, cookie } = await setup();
  await grant(q, 'guest@example.com');
  await q('DROP TABLE a_mcp_keys');
  const res = await peopleRoute(del('guest@example.com', cookie), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  assert.notEqual((await row(q, 'guest@example.com'))?.removed_at, null);
});


// A sign-in link for email, minted by the real login route and not used yet.
async function linkFor(env: Env, email: string): Promise<string> {
  let link = '';
  const e2 = { ...env, RESEND_API_KEY: undefined, VERCEL_ENV: 'preview', log: (m: string) => { link = m.slice(m.indexOf('http')); } };
  await login(new Request(`${SITE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': '198.51.100.77' }, body: JSON.stringify({ email })
  }), e2);
  assert.ok(link.startsWith(`${SITE}/admin/api/verify?token=`), 'a link was minted');
  return link;
}

test('remove then add again: the old session stays signed out', async () => {
  const { env, cookie } = await setup();
  assert.equal((await peopleRoute(post({ email: 'guest@example.com' }, cookie), env)).status, 200);
  const guest = await signIn(env, 'guest@example.com');
  assert.equal(await sessionEmail(get('/admin/api/me', guest), env), 'guest@example.com');

  assert.equal((await peopleRoute(del('guest@example.com', cookie), env)).status, 200);
  assert.equal((await peopleRoute(post({ email: 'guest@example.com' }, cookie), env)).status, 200);
  assert.equal(await allowed(env, 'guest@example.com'), true, 'added again');
  assert.equal(await sessionEmail(get('/admin/api/me', guest), env), null, 'the cookie from before the removal stays dead');
  assert.equal((await me(get('/admin/api/me', guest), env)).status, 401);
  const fresh = await signIn(env, 'guest@example.com');
  assert.equal(await sessionEmail(get('/admin/api/me', fresh), env), 'guest@example.com', 'a new sign-in works');
});

test('remove then add again: a sign-in link and a handoff link minted before the removal stay dead', async () => {
  const { q, env, cookie } = await setup();
  await grant(q, 'guest@example.com');
  const signinLink = await linkFor(env, 'guest@example.com');
  const review = { ...env, ANALYTICS_REVIEW_SITE: '1' };
  const handoffLink = await mintHandoff(q, env, 'https://review.sample.test', 'guest@example.com', '/new-guide', env.now!());
  const otherLink = await linkFor(env, 'other@team.sample.test');

  assert.equal((await peopleRoute(del('guest@example.com', cookie), env)).status, 200);
  assert.equal((await peopleRoute(post({ email: 'guest@example.com' }, cookie), env)).status, 200);

  const v = await verify(new Request(signinLink), env);
  assert.equal(v.status, 303);
  assert.equal(v.headers.get('location'), '/admin/?signin=expired');
  assert.deepEqual(v.headers.getSetCookie(), []);
  const h = await handoff(new Request(handoffLink), review);
  assert.equal(h.status, 303);
  assert.equal(h.headers.get('location'), '/admin/?signin=expired&next=%2Fnew-guide');
  assert.deepEqual(h.headers.getSetCookie(), []);
  assert.equal((await verify(new Request(otherLink), env)).headers.get('location'), '/admin/', 'someone else\'s link still works');
});

test('DELETE ends every session of the removed person and leaves other people signed in', async () => {
  const { q, env, cookie } = await setup();
  await grant(q, 'guest@example.com');
  await signIn(env, 'guest@example.com');
  await signIn(env, 'guest@example.com');
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_sessions WHERE email = 'guest@example.com'`))[0]?.n, 2);
  assert.equal((await peopleRoute(del('guest@example.com', cookie), env)).status, 200);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_sessions WHERE email = 'guest@example.com'`))[0]?.n, 0);
  assert.equal(await sessionEmail(get('/admin/api/me', cookie), env), OWNER, 'the owner stays signed in');
});

test('POST at the cap holds when another add lands between the check and the write', async () => {
  const { q, env, cookie } = await setup();
  await q(`INSERT INTO a_access (email, added_by) SELECT 'p' || g || '@example.com', 'owner@sample.test' FROM generate_series(1, 199) g`);
  // Another request adds the 200th person just before this request writes.
  let raced = false;
  const racing: Query = async (text, params) => {
    if (!raced && /INSERT INTO a_access/.test(text)) {
      raced = true;
      await q(`INSERT INTO a_access (email, added_by) VALUES ('racer@example.com', 'owner@sample.test')`);
    }
    return q(text, params);
  };
  const res = await peopleRoute(post({ email: 'new@example.com' }, cookie), { ...env, db: racing });
  assert.equal(raced, true);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { ok: false, message: FULL_MSG });
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_access WHERE removed_at IS NULL`))[0]?.n, 200);
  assert.equal(await row(q, 'new@example.com'), undefined);
});

test('the review site refuses POST and DELETE before the session, and writes nothing', async () => {
  const { q, env, cookie } = await setup();
  await grant(q, 'guest@example.com');
  const review = { ...env, ANALYTICS_REVIEW_SITE: '1' };
  for (const c of [cookie, undefined]) {
    const p = await peopleRoute(post({ email: 'new@example.com' }, c), review);
    assert.equal(p.status, 403);
    assert.deepEqual(await p.json(), { ok: false, message: 'Change people on the live dashboard.' });
    const d = await peopleRoute(del('guest@example.com', c), review);
    assert.equal(d.status, 403);
    assert.deepEqual(await d.json(), { ok: false, message: 'Change people on the live dashboard.' });
  }
  assert.equal((await peopleRoute(new Request(URL_, { method: 'GET', headers: { cookie, origin: SITE } }), review)).status, 405, 'the method check comes first');
  assert.equal(await row(q, 'new@example.com'), undefined);
  assert.equal((await row(q, 'guest@example.com'))?.removed_at, null);
});
