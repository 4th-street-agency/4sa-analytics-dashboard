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
  for (const part of ['a_session=', 'Path=/admin', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=43200']) assert.ok(setCookie.includes(part), part);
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

test('an expired token fails, and a session ends after 12 hours or on logout', async () => {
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
  clock.now = new Date(clock.now.getTime() + 12 * 3_600_000 + 1000);
  assert.equal((await me(get('/admin/api/me', cookie), env)).status, 401, 'the session ends after 12 hours');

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
  const { env } = withMail(makeEnv(q, {}, clock));
  for (const email of ['person@sample.test', 'stranger@elsewhere.example']) {
    for (let i = 0; i < LOGIN_LIMIT; i++) assert.equal((await login(loginReq(email), env)).status, 200);
    const res = await login(loginReq(email), env);
    assert.equal(res.status, 429, `per address limit for ${email}`);
    assert.match((await res.json()).message, /Too many/);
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
