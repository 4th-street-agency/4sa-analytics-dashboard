import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login, logout, me, verify, LOGIN_LIMIT, reviewLanding, safeNext } from '../server/auth.ts';
import { KEY_COOKIE, reviewKey } from '../server/review-key.ts';
import { data } from '../server/data.ts';
import { status } from '../server/status.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, NOW, SECRET, signIn, SITE, type Clock } from './helpers.ts';

let ipN = 0;
const loginReq = (email: string, ip = `198.51.100.${++ipN % 250}`) => new Request(`${SITE}/admin/api/login`, {
  method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': ip }, body: JSON.stringify({ email })
});
const get = (path: string, cookie?: string) => new Request(`${SITE}${path}`, { headers: cookie ? { cookie } : {} });

/** An env whose Resend calls are captured instead of sent. */
function withMail(env: Env) {
  const sent: Array<{ url: string; auth: string | null; body: { to: string[]; from: string; text: string } }> = [];
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), auth: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) });
    return new Response('{"id":"x"}', { status: 200 });
  }) as typeof fetch;
  return { env: { ...env, RESEND_API_KEY: 'test-key-not-real', ADMIN_EMAIL_FROM: 'Dashboard <signin@sample.test>', fetch: fake }, sent };
}
const linkIn = (t: string) => t.match(/https?:\/\/\S+/)![0];

test('auth end to end: request a link, verify once, the session works, a second verify fails', async () => {
  const { q } = await newDb();
  const { env, sent } = withMail(makeEnv(q));

  const res = await login(loginReq('Person@Sample.test'), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, 'https://api.resend.com/emails');
  assert.equal(sent[0]!.auth, 'Bearer test-key-not-real');
  assert.deepEqual(sent[0]!.body.to, ['person@sample.test']);
  const link = linkIn(sent[0]!.body.text);
  assert.ok(link.startsWith(`${SITE}/admin/api/verify?token=`));

  // Only a hash of the token is stored.
  const token = new URL(link).searchParams.get('token')!;
  const stored = await q('SELECT t::text AS s FROM a_tokens t');
  assert.equal(stored.length, 1);
  assert.ok(!String(stored[0]!.s).includes(token), 'raw token is not in the database');

  const v1 = await verify(new Request(link), env);
  assert.equal(v1.status, 303);
  assert.equal(v1.headers.get('location'), '/admin/');
  const setCookie = v1.headers.get('set-cookie')!;
  for (const part of ['a_session=', 'Path=/admin', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=2592000']) assert.ok(setCookie.includes(part), part);
  const cookie = setCookie.split(';')[0]!;
  const sessionToken = cookie.split('=')[1]!;
  assert.ok((await q('SELECT t::text AS s FROM a_sessions t')).every(r => !String(r.s).includes(sessionToken)), 'raw session token is not stored');

  const v2 = await verify(new Request(link), env);
  assert.equal(v2.status, 303, 'a second verify fails');
  assert.equal(v2.headers.get('location'), '/admin/?signin=expired');
  assert.equal(v2.headers.get('set-cookie'), null);

  const meRes = await me(get('/admin/api/me', cookie), env);
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.signedIn, true);
  assert.equal(meBody.email, 'person@sample.test');
  // env names this deploy, so a Preview dashboard reads Preview events
  assert.equal(meBody.env, 'production');
  for (const [VERCEL_ENV, want] of [['preview', 'preview'], [undefined, 'development']] as const) {
    assert.equal((await (await me(get('/admin/api/me', cookie), { ...env, VERCEL_ENV })).json()).env, want, String(VERCEL_ENV));
  }
  assert.deepEqual(meBody.people.map((x: any) => x.email), ['person@sample.test', '@team.sample.test']);
  assert.match(meBody.people[0].lastSignIn, /^Oct 21, 12:00 PM$/);
  assert.equal(meBody.people[1].lastSignIn, '');
  const st = await (await status(get('/admin/api/status', cookie), env)).json();
  assert.deepEqual([st.tracking.ok, st.tracking.lastEventAt, st.database.ok, st.email.ok], [false, null, true, true]);
  assert.equal(st.connections, undefined);
  assert.equal((await data(get('/admin/api/data?p=28', cookie), env)).status, 200);
  assert.equal((await status(get('/admin/api/status', cookie), env)).status, 200);
  const people = await q('SELECT email, last_sign_in FROM a_people');
  assert.equal(people[0]!.email, 'person@sample.test');
  assert.ok(people[0]!.last_sign_in);
});

test('me says canApproveReview for a signed-in person', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  for (const email of ['person@sample.test', 'someone@team.sample.test']) {
    const body = await (await me(get('/admin/api/me', await signIn(env, email)), env)).json();
    assert.equal(body.signedIn, true);
    assert.equal(body.canApproveReview, true, email);
  }
  const out = await me(get('/admin/api/me'), env);
  assert.equal(out.status, 401);
  assert.equal((await out.json()).canApproveReview, undefined, 'a signed-out answer says nothing about approving');
});

test('every admin endpoint refuses without a valid session', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  for (const cookie of [undefined, 'a_session=', 'a_session=forged-token-value', 'other=1']) {
    for (const [handler, path] of [[data, '/admin/api/data?p=28'], [status, '/admin/api/status'], [me, '/admin/api/me']] as const) {
      const res = await handler(get(path, cookie), env);
      assert.equal(res.status, 401, `${path} with ${cookie}`);
      assert.equal((await res.json()).signedIn, false);
    }
  }
});

test('an expired token fails, and a session ends after 30 idle days or on logout', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const { env, sent } = withMail(makeEnv(q, {}, clock));

  await login(loginReq('person@sample.test'), env);
  clock.now = new Date(NOW.getTime() + 16 * 60_000);
  const old = await verify(new Request(linkIn(sent[0]!.body.text)), env);
  assert.equal(old.headers.get('location'), '/admin/?signin=expired', 'a token older than 15 minutes fails');
  assert.equal(old.headers.get('set-cookie'), null);

  await login(loginReq('person@sample.test'), env);
  clock.now = new Date(clock.now.getTime() + 14 * 60_000);
  const v = await verify(new Request(linkIn(sent[1]!.body.text)), env);
  assert.equal(v.status, 303, 'a token inside 15 minutes works');
  const cookie = v.headers.get('set-cookie')!.split(';')[0]!;
  assert.equal((await me(get('/admin/api/me', cookie), env)).status, 200);
  clock.now = new Date(clock.now.getTime() + 30 * 86_400_000 + 1000);
  assert.equal((await me(get('/admin/api/me', cookie), env)).status, 401, 'the session ends after 30 days without use');

  clock.now = new Date(NOW);
  await login(loginReq('person@sample.test'), env);
  const v3 = await verify(new Request(linkIn(sent[2]!.body.text)), env);
  const c3 = v3.headers.get('set-cookie')!.split(';')[0]!;
  const out = await logout(new Request(`${SITE}/admin/api/logout`, { method: 'POST', headers: { cookie: c3, origin: SITE } }), env);
  assert.equal(out.status, 200);
  assert.ok(out.headers.get('set-cookie')!.includes('Max-Age=0'));
  assert.equal((await data(get('/admin/api/data', c3), env)).status, 401, 'refused after logout');
});

test('unknown emails get the same response as allowed ones, and no email is sent', async () => {
  const { q } = await newDb();
  const { env, sent } = withMail(makeEnv(q));
  const a = await login(loginReq('person@sample.test'), env);
  const b = await login(loginReq('stranger@elsewhere.example'), env);
  const c = await login(loginReq('someone@team.sample.test'), env); // domain rule
  assert.equal(a.status, b.status);
  assert.equal(await a.text(), await b.text());
  assert.equal(c.status, 200);
  assert.deepEqual(sent.map(s => s.body.to[0]), ['person@sample.test', 'someone@team.sample.test']);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_tokens WHERE email = 'stranger@elsewhere.example'`))[0]!.n, 0);
});

test('login: a granted, an env-allowed and an unknown address get the same status and body', async () => {
  const { q } = await newDb();
  const { env, sent } = withMail(makeEnv(q));
  await q(`INSERT INTO a_access (email, added_by) VALUES ('guest@example.com', 'person@sample.test')`);
  const answers: Array<{ status: number; body: string }> = [];
  for (const email of ['guest@example.com', 'person@sample.test', 'stranger@elsewhere.example']) {
    const res = await login(loginReq(email), env);
    answers.push({ status: res.status, body: await res.text() });
  }
  assert.deepEqual(answers.map(a => a.status), [200, 200, 200]);
  assert.equal(answers[0]!.body, answers[1]!.body);
  assert.equal(answers[1]!.body, answers[2]!.body);
  assert.equal(JSON.parse(answers[0]!.body).ok, true);
  assert.deepEqual(sent.map(s => s.body.to[0]), ['guest@example.com', 'person@sample.test']);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_tokens WHERE email = 'stranger@elsewhere.example'`))[0]!.n, 0);
});

test('login keeps its minimum wait for granted, env-allowed and unknown addresses alike', async () => {
  const { q } = await newDb();
  const { env } = withMail(makeEnv(q, { loginMinMs: 150 }));
  await q(`INSERT INTO a_access (email, added_by) VALUES ('guest@example.com', 'person@sample.test')`);
  for (const email of ['guest@example.com', 'person@sample.test', 'stranger@elsewhere.example']) {
    const started = Date.now();
    assert.equal((await login(loginReq(email), env)).status, 200);
    assert.ok(Date.now() - started >= 145, `${email} waited the minimum`);
  }
});

test('sign-in rate limit trips after 5 per 15 minutes, for an address and for an IP, alike for unknown addresses', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const { env, sent } = withMail(makeEnv(q, {}, clock));
  for (const email of ['person@sample.test', 'stranger@elsewhere.example']) {
    for (let i = 0; i < LOGIN_LIMIT; i++) assert.equal((await login(loginReq(email, `198.51.100.${i}`), env)).status, 200);
    // Past the per-address limit the answer is the same as a sent link, so nobody can lock the owner out; nothing is sent.
    const before = sent.length;
    const res = await login(loginReq(email, '198.51.100.200'), env);
    assert.equal(res.status, 200, `per address limit for ${email}`);
    assert.equal((await res.json()).ok, true);
    assert.equal(sent.length, before, `no email past the per address limit for ${email}`);
  }
  const ip = '203.0.113.99';
  for (let i = 0; i < LOGIN_LIMIT; i++) await login(loginReq(`p${i}@elsewhere.example`, ip), env);
  assert.equal((await login(loginReq('p9@elsewhere.example', ip), env)).status, 429, 'per IP limit');
  clock.now = new Date(NOW.getTime() + 16 * 60_000);
  assert.equal((await login(loginReq('p9@elsewhere.example', ip), env)).status, 200, 'the limit resets after the window');
});

test('without Resend: preview logs the link, production answers 503', async () => {
  const { q } = await newDb();
  const logged: string[] = [];
  const preview = makeEnv(q, { VERCEL_ENV: 'preview', log: m => logged.push(m) });
  assert.equal((await login(loginReq('person@sample.test'), preview)).status, 200);
  assert.equal(logged.length, 1);
  assert.equal((await verify(new Request(linkIn(logged[0]!)), preview)).status, 303);

  const prod = makeEnv(q, { VERCEL_ENV: 'production' });
  const res = await login(loginReq('person@sample.test'), prod);
  assert.equal(res.status, 503);
  assert.match(await res.text(), /RESEND_API_KEY/);
});

test('removing someone from the allowlist ends their session; bad input is refused', async () => {
  const { q } = await newDb();
  const { env, sent } = withMail(makeEnv(q));
  await login(loginReq('person@sample.test'), env);
  const v = await verify(new Request(linkIn(sent[0]!.body.text)), env);
  const cookie = v.headers.get('set-cookie')!.split(';')[0]!;
  assert.equal((await me(get('/admin/api/me', cookie), { ...env, ANALYTICS_ALLOWLIST: '@team.sample.test' })).status, 401);
  assert.equal((await login(loginReq('not an email'), env)).status, 400);
  const cross = new Request(`${SITE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{"email":"person@sample.test"}' });
  assert.equal((await login(cross, env)).status, 403);
  assert.equal((await login(loginReq('person@sample.test'), { ...env, ANALYTICS_SECRET: 'c2hvcnQ=' })).status, 500, 'a short secret is refused');
});

// ---------- Remembered browsers ----------

async function signedIn(env: Env, sent: Array<{ body: { text: string } }>, email = 'person@sample.test') {
  await login(loginReq(email), env);
  const v = await verify(new Request(linkIn(sent[sent.length - 1]!.body.text)), env);
  return { cookie: v.headers.get('set-cookie')!.split(';')[0]!, header: v.headers.get('set-cookie')! };
}
const DAY = 86_400_000;

test('a signed-in browser stays signed in for 30 days, renewed while it is used', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const { env, sent } = withMail(makeEnv(q, {}, clock));
  const { cookie, header } = await signedIn(env, sent);
  assert.match(header, /Max-Age=2592000/, 'the cookie lasts 30 days');
  assert.match(header, /HttpOnly; Secure; SameSite=Lax/);
  assert.match(header, /Path=\/admin/);

  clock.now = new Date(NOW.getTime() + 12 * 3_600_000);
  const early = await me(get('/admin/api/me', `${cookie}; a_review=1`), env);
  assert.equal(early.status, 200);
  assert.equal(early.headers.get('set-cookie'), null, 'a session under a day old is not rewritten');

  clock.now = new Date(NOW.getTime() + 10 * DAY);
  const renewed = await me(get('/admin/api/me', `${cookie}; a_review=1`), env);
  assert.equal(renewed.status, 200);
  assert.match(renewed.headers.getSetCookie()[0] || '', new RegExp(`^${cookie.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}; Path=/admin; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$`), 'the same session, renewed for 30 days');

  clock.now = new Date(NOW.getTime() + 35 * DAY);
  assert.equal((await me(get('/admin/api/me', cookie), env)).status, 200, 'still signed in past 30 days because it was used on day 10');
  clock.now = new Date(NOW.getTime() + 70 * DAY);
  assert.equal((await me(get('/admin/api/me', cookie), env)).status, 401, 'over 30 days without use ends it');
});

test('ANALYTICS_SESSION_DAYS sets the lifetime from 1 to 90 days; anything else means 30', async () => {
  for (const [value, days] of [['1', 1], ['90', 90], ['91', 30], ['0', 30], ['seven', 30], ['', 30]] as Array<[string, number]>) {
    const { q } = await newDb();
    const clock: Clock = { now: new Date(NOW) };
    const { env, sent } = withMail(makeEnv(q, { ANALYTICS_SESSION_DAYS: value }, clock));
    const { cookie, header } = await signedIn(env, sent);
    assert.match(header, new RegExp(`Max-Age=${days * 86400}$`), `${JSON.stringify(value)} gives ${days} days`);
    clock.now = new Date(NOW.getTime() + days * DAY + 1000);
    assert.equal((await me(get('/admin/api/me', cookie), env)).status, 401);
  }
});

test('Sign out of every browser ends all of that person\'s sessions and no one else\'s', async () => {
  const { q } = await newDb();
  const { env, sent } = withMail(makeEnv(q));
  const a = await signedIn(env, sent), b = await signedIn(env, sent), other = await signedIn(env, sent, 'colleague@team.sample.test');
  const all = (cookie: string, origin = SITE) => logout(new Request(`${SITE}/admin/api/logout?all=1`, { method: 'POST', headers: { cookie, origin } }), env);
  assert.equal((await all(a.cookie, 'https://evil.example')).status, 403);
  const out = await all(a.cookie);
  assert.equal(out.status, 200);
  assert.ok(out.headers.get('set-cookie')!.includes('Max-Age=0'));
  assert.equal((await me(get('/admin/api/me', a.cookie), env)).status, 401);
  assert.equal((await me(get('/admin/api/me', b.cookie), env)).status, 401, 'the other browser is signed out too');
  assert.equal((await me(get('/admin/api/me', other.cookie), env)).status, 200, 'someone else stays signed in');
  assert.equal((await all('')).status, 401, 'signing out everywhere needs a session');
});

// ---------- The review marker ----------
// a_review=1 tells the site's inline loader that this browser has signed in, so it may load the review overlay. It holds
// no secret and is not HttpOnly; the session cookie beside it is unchanged.

const SESSION_SET = /^a_session=[A-Za-z0-9_-]+; Path=\/admin; HttpOnly; Secure; SameSite=Lax; Max-Age=(\d+)$/;
const SESSION_CLEAR = 'a_session=; Path=/admin; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
const MARKER_CLEAR = 'a_review=; Path=/; Max-Age=0; Secure; SameSite=Lax';

test('verify sets a_review on Path=/ with the session\'s max age and no HttpOnly; the session cookie is unchanged', async () => {
  for (const [value, days] of [['', 30], ['7', 7]] as Array<[string, number]>) {
    const { q } = await newDb();
    const { env, sent } = withMail(makeEnv(q, { ANALYTICS_SESSION_DAYS: value }));
    await login(loginReq('person@sample.test'), env);
    const v = await verify(new Request(linkIn(sent[0]!.body.text)), env);
    assert.equal(v.status, 303);
    const cookies = v.headers.getSetCookie();
    assert.equal(cookies.length, 2, JSON.stringify(cookies));
    const m = SESSION_SET.exec(cookies[0]!);
    assert.ok(m, `the session cookie is byte for byte as before: ${cookies[0]}`);
    assert.equal(Number(m![1]), days * 86400);
    assert.equal(cookies[1], `a_review=1; Path=/; Secure; SameSite=Lax; Max-Age=${days * 86400}`);
    assert.ok(!/HttpOnly/i.test(cookies[1]!), 'the marker is readable by the page');
    const session = cookies[0]!.split(';')[0]!;
    assert.equal((await me(get('/admin/api/me', session), env)).status, 200);
    assert.equal((await me(get('/admin/api/me', 'a_review=1'), env)).status, 401, 'the marker alone signs nobody in');
  }
});

test('a failed verify sets neither cookie', async () => {
  const { q } = await newDb();
  const v = await verify(get('/admin/api/verify?token=not-a-real-token'), makeEnv(q));
  assert.equal(v.headers.get('location'), '/admin/?signin=expired');
  assert.deepEqual(v.headers.getSetCookie(), []);
});

test('logout clears a_review beside the session cookie, for this browser and for every browser', async () => {
  const { q } = await newDb();
  const { env, sent } = withMail(makeEnv(q));
  const a = await signedIn(env, sent);
  const one = await logout(new Request(`${SITE}/admin/api/logout`, { method: 'POST', headers: { cookie: a.cookie, origin: SITE } }), env);
  assert.equal(one.status, 200);
  assert.deepEqual(one.headers.getSetCookie(), [SESSION_CLEAR, MARKER_CLEAR]);
  const b = await signedIn(env, sent);
  const all = await logout(new Request(`${SITE}/admin/api/logout?all=1`, { method: 'POST', headers: { cookie: b.cookie, origin: SITE } }), env);
  assert.equal(all.status, 200);
  assert.deepEqual(all.headers.getSetCookie(), [SESSION_CLEAR, MARKER_CLEAR]);
  const cross = await logout(new Request(`${SITE}/admin/api/logout`, { method: 'POST', headers: { cookie: a.cookie, origin: 'https://evil.example' } }), env);
  assert.equal(cross.status, 403);
  assert.deepEqual(cross.headers.getSetCookie(), [], 'a refused logout changes no cookie');
});

test('me clears a_review when it answers 401', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const { env, sent } = withMail(makeEnv(q, {}, clock));
  for (const cookie of [undefined, 'a_review=1', 'a_session=forged-token-value; a_review=1']) {
    const res = await me(get('/admin/api/me', cookie), env);
    assert.equal(res.status, 401);
    assert.deepEqual(res.headers.getSetCookie(), [MARKER_CLEAR], String(cookie));
    assert.equal((await res.json()).signedIn, false, 'the body is unchanged');
  }
  const { cookie } = await signedIn(env, sent);
  clock.now = new Date(NOW.getTime() + 31 * DAY);
  const ended = await me(get('/admin/api/me', `${cookie}; a_review=1`), env);
  assert.equal(ended.status, 401);
  assert.deepEqual(ended.headers.getSetCookie(), [MARKER_CLEAR], 'an ended session clears the marker');
});

test('a 200 from me without the marker sets it, with the session\'s max age', async () => {
  for (const [value, days] of [['', 30], ['7', 7]] as Array<[string, number]>) {
    const { q } = await newDb();
    const clock: Clock = { now: new Date(NOW) };
    const { env, sent } = withMail(makeEnv(q, { ANALYTICS_SESSION_DAYS: value }, clock));
    const { cookie } = await signedIn(env, sent);
    for (const sentCookie of [cookie, `${cookie}; a_review=`, `${cookie}; a_review=0`]) {
      const res = await me(get('/admin/api/me', sentCookie), env);
      assert.equal(res.status, 200);
      assert.deepEqual(res.headers.getSetCookie(), [`a_review=1; Path=/; Secure; SameSite=Lax; Max-Age=${days * 86400}`], sentCookie);
      assert.equal((await res.json()).signedIn, true, 'the body is unchanged');
    }
  }
});

test('a renewal sets the marker again beside the renewed session cookie', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const { env, sent } = withMail(makeEnv(q, {}, clock));
  const { cookie } = await signedIn(env, sent);
  clock.now = new Date(NOW.getTime() + 10 * DAY);
  const renewed = await me(get('/admin/api/me', `${cookie}; a_review=1`), env);
  assert.equal(renewed.status, 200);
  const cookies = renewed.headers.getSetCookie();
  assert.equal(cookies.length, 2, JSON.stringify(cookies));
  assert.equal(cookies[0], `${cookie}; Path=/admin; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`, 'the session cookie, unchanged in form');
  assert.equal(cookies[1], 'a_review=1; Path=/; Secure; SameSite=Lax; Max-Age=2592000');
});

test('a 200 from me with the marker and no renewal writes no cookie', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const { env, sent } = withMail(makeEnv(q, {}, clock));
  const { cookie } = await signedIn(env, sent);
  for (const sentCookie of [`${cookie}; a_review=1`, `a_review=1; ${cookie}`]) {
    clock.now = new Date(NOW.getTime() + 12 * 3_600_000);
    const res = await me(get('/admin/api/me', sentCookie), env);
    assert.equal(res.status, 200);
    assert.deepEqual(res.headers.getSetCookie(), [], sentCookie);
  }
});

// ---------- The review site: where sign-in returns to, and the review key ----------
// The review deploy is the one with ANALYTICS_REVIEW_SITE=1. There, sign-in carries the page the person came from and
// sets the review key (a_review_key) the vercel.json gate reads; everywhere else nothing changes.

const KEY_SET = /^a_review_key=([A-Za-z0-9_-]+); Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200$/;
const KEY_CLEAR = 'a_review_key=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
const keyOf = (res: Response) => res.headers.getSetCookie().find(c => c.startsWith(`${KEY_COOKIE}=`));
const setGen = (q: any, n: number) => q(`INSERT INTO a_review_site (id, key_gen) VALUES (1, $1::int) ON CONFLICT (id) DO UPDATE SET key_gen = EXCLUDED.key_gen`, [n]);
const reviewEnv = (env: Env, over: Partial<Env> = {}): Env => ({ ...env, ANALYTICS_REVIEW_SITE: '1', ...over });
/** A login whose link is logged (preview, no email key), with the body as given. */
async function loggedLink(env: Env, body: Record<string, unknown>): Promise<string> {
  let link = '';
  const e = { ...env, VERCEL_ENV: 'preview', log: (m: string) => { link = m.slice(m.indexOf('http')); } };
  const res = await login(new Request(`${SITE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': `198.51.100.${++ipN % 250}` }, body: JSON.stringify(body)
  }), e);
  assert.equal(res.status, 200);
  return link;
}

test('safeNext keeps site paths and refuses everything else', () => {
  for (const ok of ['/', '/guides/new?x=1', '/guides/new#part', '/a/b/c', '/' + 'a'.repeat(299)]) assert.equal(safeNext(ok), ok, ok);
  const bad: unknown[] = [
    '//evil.sample.test', '/\\evil.sample.test', 'https://evil.sample.test', 'http://evil.sample.test/x', '%2F%2Fevil.sample.test',
    '/%2F%2Fevil.sample.test', '/%5Cevil.sample.test', '/%2f%5cevil.sample.test', '', 'guides', 'javascript:alert(1)', '/' + 'a'.repeat(300),
    '/a\u0000b', '/\t/evil.sample.test', '/\n/evil.sample.test', '/a\\b', '/%E0%A4%A', ' /guides', null, undefined, 42, { toString: () => '/x' }
  ];
  for (const raw of bad) assert.equal(safeNext(raw), '/', JSON.stringify(String(raw)));
  // Whatever it is given, the answer resolves on this site.
  for (const raw of [...bad, '/guides/new?x=1']) assert.equal(new URL(safeNext(raw), 'https://review.sample.test').origin, 'https://review.sample.test');
});

// Dot segments: '/.//evil.sample.test' parses to the path '//evil.sample.test', which a browser reads as another host.
// Every next is resolved first and checked as the path it becomes, so none of these leaves the site.
const REVIEW_HOST = 'https://review.sample.test';
const DOT_TRICKS = [
  '/.//evil.sample.test', '/a/..//evil.sample.test', '/%2e//evil.sample.test', '/./\\evil.sample.test', '/%2e%2e//evil.sample.test',
  '/..//evil.sample.test', '/a/./..//evil.sample.test', '/.\t//evil.sample.test', '/.\n//evil.sample.test', '/\t.//evil.sample.test',
  '/%2E//evil.sample.test', '/.%2e//evil.sample.test', '/%2e./evil.sample.test/..//evil.sample.test', '/a/b/../..//evil.sample.test',
  '/./%2F/evil.sample.test', '/././/evil.sample.test', '/a/.././/evil.sample.test?x=1#y', '/.//evil.sample.test/x?y=1'
];
/** Where a Location built from x takes a browser on the review site. */
const lands = (location: string) => new URL(location, REVIEW_HOST);

test('safeNext resolves dot segments, so no next becomes //host', () => {
  for (const raw of DOT_TRICKS) {
    const next = safeNext(raw);
    assert.ok(next.startsWith('/') && !next.startsWith('//') && !next.includes('\\'), `${JSON.stringify(raw)} -> ${next}`);
    assert.equal(lands(next).host, 'review.sample.test', JSON.stringify(raw));
    const landing = reviewLanding(raw);
    assert.equal(lands(landing).host, 'review.sample.test', `${JSON.stringify(raw)} -> ${landing}`);
    assert.ok(!landing.startsWith('//'), `${JSON.stringify(raw)} -> ${landing}`);
  }
  // What comes back is the resolved path, never the raw string, and resolving it again changes nothing.
  assert.equal(safeNext('/a/b/../c?x=1#y'), '/a/c?x=1#y');
  assert.equal(safeNext('/./guides/new'), '/guides/new');
  for (const raw of [...DOT_TRICKS, '/a/b/../c', '/guides/new?x=1#part']) assert.equal(safeNext(safeNext(raw)), safeNext(raw), JSON.stringify(raw));
});

test('reviewLanding(safeNext(x)) stays on the site for every mix of tricky parts', () => {
  const heads = ['', '/', '/a', '/a/b', '/.', '/..', '/%2e', '/%2E%2E', '/.%2e', '/a/.', '/a/..', '/./.', '/\t.', '/.\n'];
  const joins = ['/', '//', '/./', '/../', '\\', '/\\', '/%2f', '/%5c', '/%2e/', '/%2e%2e/', '/./\\'];
  const tails = ['evil.sample.test', 'evil.sample.test/x', 'evil.sample.test?x=1', 'evil.sample.test#y', '@evil.sample.test', ''];
  let n = 0;
  for (const h of heads) for (const j of joins) for (const t of tails) {
    const raw = h + j + t;
    const landing = reviewLanding(safeNext(raw));
    n++;
    assert.equal(lands(landing).host, 'review.sample.test', `${JSON.stringify(raw)} -> ${landing}`);
    assert.ok(landing.startsWith('/') && !landing.startsWith('//') && !landing.includes('\\'), `${JSON.stringify(raw)} -> ${landing}`);
  }
  assert.ok(n > 900, `${n} inputs`);
});

test('verify on the review deploy never sends a dot-segment next off the site', async () => {
  const { q } = await newDb();
  const review = reviewEnv(makeEnv(q));
  let n = 0;
  for (const bad of DOT_TRICKS) {
    // Carried in by the sign-in card, and edited into a link by hand.
    const carried = await loggedLink(review, { email: `d${++n}@team.sample.test`, next: bad });
    const edited = (await loggedLink(review, { email: `d${++n}@team.sample.test` })) + `&next=${encodeURIComponent(bad)}`;
    for (const link of [carried, edited]) {
      const res = await verify(new Request(link), review);
      assert.equal(res.status, 303);
      const location = res.headers.get('location')!;
      assert.equal(lands(location).host, 'review.sample.test', `${JSON.stringify(bad)} -> ${location}`);
      assert.ok(!location.startsWith('//'), `${JSON.stringify(bad)} -> ${location}`);
    }
  }
});

test('the review key follows the session on the review deploy', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const { env, sent } = withMail(makeEnv(q, {}, clock));
  const { cookie } = await signedIn(env, sent);
  const review = reviewEnv(env);

  const ok = await me(get('/admin/api/me', `${cookie}; a_review=1`), review);
  assert.equal(ok.status, 200);
  const set = KEY_SET.exec(keyOf(ok) || '');
  assert.ok(set, `me sets the key: ${JSON.stringify(ok.headers.getSetCookie())}`);
  assert.equal(set![1], reviewKey(review, 0), 'generation 0 with no a_review_site row');

  // The key follows the generation in a_review_site, and each 200 sets it again.
  await setGen(q, 3);
  const later = KEY_SET.exec(keyOf(await me(get('/admin/api/me', `${cookie}; a_review=1`), review)) || '');
  assert.equal(later![1], reviewKey(review, 3), 'the current generation');
  assert.notEqual(later![1], set![1]);

  for (const c of [undefined, 'a_review_key=anything', `a_session=forged-token-value; a_review=1`]) {
    const out = await me(get('/admin/api/me', c), review);
    assert.equal(out.status, 401);
    assert.deepEqual(out.headers.getSetCookie(), [MARKER_CLEAR, KEY_CLEAR], `signed out clears the key: ${c}`);
  }
  clock.now = new Date(NOW.getTime() + 31 * DAY);
  assert.deepEqual((await me(get('/admin/api/me', cookie), review)).headers.getSetCookie(), [MARKER_CLEAR, KEY_CLEAR], 'an ended session clears it');
  clock.now = new Date(NOW);
  const gone = await me(get('/admin/api/me', cookie), reviewEnv(env, { ANALYTICS_ALLOWLIST: '@team.sample.test' }));
  assert.deepEqual([gone.status, gone.headers.getSetCookie()], [401, [MARKER_CLEAR, KEY_CLEAR]], 'leaving the allowlist clears it');

  for (const flag of [undefined, '', '0', 'true', ' 1']) {
    const plain = { ...env, ANALYTICS_REVIEW_SITE: flag };
    assert.equal(keyOf(await me(get('/admin/api/me', cookie), plain)), undefined, `no key with ANALYTICS_REVIEW_SITE=${JSON.stringify(flag)}`);
    assert.equal(keyOf(await me(get('/admin/api/me'), plain)), undefined, `and no clear either: ${JSON.stringify(flag)}`);
  }
});

test('login on the review deploy carries next into the link, and verify returns to it with the key', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const review = reviewEnv(env);

  const link = await loggedLink(review, { email: 'person@sample.test', next: '/new-guide' });
  assert.match(link, /^https:\/\/sample\.test\/admin\/api\/verify\?token=[A-Za-z0-9_-]+&next=%2Fnew-guide$/);
  const v = await verify(new Request(link), review);
  assert.equal(v.status, 303);
  assert.equal(v.headers.get('location'), '/new-guide?_4sa_review=1');
  const cookies = v.headers.getSetCookie();
  assert.equal(cookies.length, 3, JSON.stringify(cookies));
  assert.ok(SESSION_SET.test(cookies[0]!), cookies[0]);
  assert.equal(cookies[1], 'a_review=1; Path=/; Secure; SameSite=Lax; Max-Age=2592000');
  const key = KEY_SET.exec(cookies[2]!);
  assert.ok(key, cookies[2]);
  assert.equal(key![1], reviewKey(review, 0));

  // A next that is not a site path is carried as /, and lands on the home page. Each try is its own team address, so the
  // per-address sign-in limit does not stop the links.
  let n = 0;
  for (const bad of ['//evil.sample.test', 'https://evil.sample.test', '/\\evil.sample.test', '%2F%2Fevil.sample.test', '/%2F%2Fevil.sample.test', 'javascript:alert(1)']) {
    const l = await loggedLink(review, { email: `p${++n}@team.sample.test`, next: bad });
    assert.ok(l.endsWith('&next=%2F'), l);
    assert.equal((await verify(new Request(l), review)).headers.get('location'), '/?_4sa_review=1', bad);
    // And a link edited by hand to carry one is sent home too.
    const edited = (await loggedLink(review, { email: `p${++n}@team.sample.test` })) + `&next=${encodeURIComponent(bad)}`;
    assert.equal((await verify(new Request(edited), review)).headers.get('location'), '/?_4sa_review=1', `edited ${bad}`);
  }

  // A form post carries next too.
  let formLink = '';
  await login(new Request(`${SITE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: SITE, 'x-forwarded-for': '198.51.100.251' },
    body: 'email=person%40sample.test&next=%2Fguides%2Fnew' }), { ...review, VERCEL_ENV: 'preview', log: m => { formLink = m.slice(m.indexOf('http')); } });
  assert.ok(formLink.endsWith('&next=%2Fguides%2Fnew'), formLink);

  // Without next, sign-in on the review site opens the dashboard as before, with the key.
  const plainLink = await loggedLink(review, { email: `p${++n}@team.sample.test` });
  assert.ok(!plainLink.includes('next='), plainLink);
  const home = await verify(new Request(plainLink), review);
  assert.equal(home.headers.get('location'), '/admin/');
  assert.ok(KEY_SET.test(keyOf(home) || ''), 'the key is set');

  // Off the review deploy: next is neither carried nor followed, and there is no key.
  const live = await loggedLink(env, { email: `p${++n}@team.sample.test`, next: '/new-guide' });
  assert.ok(!live.includes('next='), live);
  const lv = await verify(new Request(`${live}&next=%2Fnew-guide`), env);
  assert.equal(lv.headers.get('location'), '/admin/');
  assert.equal(keyOf(lv), undefined);
  assert.equal(lv.headers.getSetCookie().length, 2);
});

test('the review key is derived from this deploy\'s secret', async () => {
  const { q } = await newDb();
  const review = reviewEnv(makeEnv(q));
  const v = await verify(new Request(await loggedLink(review, { email: 'person@sample.test', next: '/x' })), review);
  const value = KEY_SET.exec(keyOf(v) || '')![1]!;
  assert.notEqual(reviewKey({ ...review, ANALYTICS_SECRET: Buffer.alloc(32, 7).toString('base64') }, 0), value, 'another secret gives another key');
  assert.ok(!value.includes(SECRET), 'the secret is not in the key');
});

test('me says whether this deploy is the review site', async () => {
  const { q } = await newDb();
  const { env, sent } = withMail(makeEnv(q, {}, { now: new Date(NOW) }));
  const { cookie } = await signedIn(env, sent);
  assert.equal((await (await me(get('/admin/api/me', cookie), env)).json()).reviewSite, false, 'the live site says false');
  assert.equal((await (await me(get('/admin/api/me', cookie), reviewEnv(env))).json()).reviewSite, true, 'the review site says true');
});

test('logout on the review deploy clears the review key at once, for this browser and for every browser', async () => {
  const { q } = await newDb();
  const { env, sent } = withMail(makeEnv(q));
  const review = reviewEnv(env);
  const out = (cookie: string, all = false) =>
    logout(new Request(`${SITE}/admin/api/logout${all ? '?all=1' : ''}`, { method: 'POST', headers: { cookie, origin: SITE } }), review);
  const a = await signedIn(env, sent);
  const one = await out(`${a.cookie}; a_review_key=${reviewKey(review, 0)}`);
  assert.equal(one.status, 200);
  assert.deepEqual(one.headers.getSetCookie(), [SESSION_CLEAR, MARKER_CLEAR, KEY_CLEAR]);
  const b = await signedIn(env, sent);
  assert.deepEqual((await out(b.cookie, true)).headers.getSetCookie(), [SESSION_CLEAR, MARKER_CLEAR, KEY_CLEAR], 'every browser');
  const gone = await out('a_session=no-such-session', true);
  assert.deepEqual([gone.status, gone.headers.getSetCookie()], [401, [MARKER_CLEAR, KEY_CLEAR]], 'already signed out');
  const cross = await logout(new Request(`${SITE}/admin/api/logout`, { method: 'POST', headers: { cookie: a.cookie, origin: 'https://evil.example' } }), review);
  assert.deepEqual([cross.status, cross.headers.getSetCookie()], [403, []], 'a refused logout changes no cookie');
});

test('the gate sends /admin/?next=%2F<page>, as Vercel compiles it, and the visitor lands back on the page', async () => {
  const { q } = await newDb();
  const review = reviewEnv(makeEnv(q));
  // The sign-in card reads next with URLSearchParams, which decodes it, and sends that with the email.
  let n = 0;
  for (const [gate, page] of [['/admin/?next=%2Fblog/post', '/blog/post'], ['/admin/?next=/blog/post', '/blog/post'], ['/admin/?next=%2Fnew-guide', '/new-guide']] as const) {
    const next = new URL(gate, SITE).searchParams.get('next')!;
    assert.equal(next, page, gate);
    const link = await loggedLink(review, { email: `g${++n}@team.sample.test`, next });
    assert.equal((await verify(new Request(link), review)).headers.get('location'), `${page}?_4sa_review=1`, gate);
  }
  // A link carrying Vercel's form unchanged lands on the page too.
  const raw = (await loggedLink(review, { email: `g${++n}@team.sample.test` })) + '&next=%2Fblog/post';
  assert.equal((await verify(new Request(raw), review)).headers.get('location'), '/blog/post?_4sa_review=1');
});
