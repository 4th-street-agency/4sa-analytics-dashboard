import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login, logout, me, verify, LOGIN_LIMIT } from '../server/auth.ts';
import { data } from '../server/data.ts';
import { status } from '../server/status.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, NOW, SITE, type Clock } from './helpers.ts';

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
