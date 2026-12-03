// Access granted from the dashboard (a_access): allowed(), sessionEmail() and sign-in links, with and without the table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handoff, login, me, mintHandoff, verify } from '../server/auth.ts';
import { status } from '../server/status.ts';
import { allowed, allowedByEnv, isMissingTable, sessionEmail, type Env, type Query } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

const ALLOWLIST = 'owner@sample.test,@team.sample.test';
const get = (path: string, cookie?: string) => new Request(`${SITE}${path}`, { headers: cookie ? { cookie } : {} });
const grant = (q: Query, email: string, by = 'owner@sample.test') =>
  q(`INSERT INTO a_access (email, added_by) VALUES ($1, $2)`, [email, by]);
const removeGrant = (q: Query, email: string) =>
  q(`UPDATE a_access SET removed_at = now(), removed_by = 'owner@sample.test' WHERE email = $1`, [email]);

async function setup(over: Partial<Env> = {}) {
  const { q } = await newDb();
  return { q, env: makeEnv(q, { ANALYTICS_ALLOWLIST: ALLOWLIST, ...over }) };
}

test('allowed: env exact and domain rules, as before', async () => {
  const { env } = await setup();
  assert.equal(await allowed(env, 'owner@sample.test'), true);
  assert.equal(await allowed(env, 'any@team.sample.test'), true);
  assert.equal(await allowed(env, 'stranger@example.com'), false);
  assert.equal(allowedByEnv(env, 'owner@sample.test'), true);
  assert.equal(allowedByEnv(env, 'any@team.sample.test'), true);
  assert.equal(allowedByEnv(env, 'stranger@example.com'), false);
});

test('allowed: an active grant allows, a removed one does not, a re-grant allows again', async () => {
  const { q, env } = await setup();
  assert.equal(await allowed(env, 'guest@example.com'), false);
  await grant(q, 'guest@example.com');
  assert.equal(await allowed(env, 'guest@example.com'), true);
  assert.equal(allowedByEnv(env, 'guest@example.com'), false, 'a grant is not an env entry');
  await removeGrant(q, 'guest@example.com');
  assert.equal(await allowed(env, 'guest@example.com'), false);
  await q(`UPDATE a_access SET removed_at = NULL, removed_by = NULL, added_by = 'any@team.sample.test' WHERE email = 'guest@example.com'`);
  assert.equal(await allowed(env, 'guest@example.com'), true);
});

test('allowed: uppercase and padded input matches env entries and grants', async () => {
  const { q, env } = await setup();
  await grant(q, 'guest@example.com');
  assert.equal(await allowed(env, ' Guest@Example.com '), true);
  assert.equal(await allowed(env, 'Owner@Sample.test'), true);
  assert.equal(await allowed(env, 'Any@Team.Sample.test'), true);
});

test('allowed: a row in a_people never grants access', async () => {
  const { q, env } = await setup();
  await q(`INSERT INTO a_people (email, added_by, last_sign_in) VALUES ('former@example.com', 'allowlist', now())`);
  assert.equal(await allowed(env, 'former@example.com'), false);
});

test('allowed: a missing a_access table falls back to the env allowlist and does not throw', async () => {
  const { q, env } = await setup();
  await q('DROP TABLE a_access');
  assert.equal(await allowed(env, 'owner@sample.test'), true);
  assert.equal(await allowed(env, 'any@team.sample.test'), true);
  assert.equal(await allowed(env, 'guest@example.com'), false);
});

test('allowed: a database error other than a missing table is not swallowed', async () => {
  const { env } = await setup();
  const broken: Query = async () => { throw Object.assign(new Error('connection refused'), { code: '08006' }); };
  await assert.rejects(allowed({ ...env, db: broken }, 'guest@example.com'), /connection refused/);
  assert.equal(await allowed({ ...env, db: broken }, 'owner@sample.test'), true, 'env people need no query');
});

test('isMissingTable: only Postgres 42P01', () => {
  assert.equal(isMissingTable(Object.assign(new Error('x'), { code: '42P01' })), true);
  assert.equal(isMissingTable(Object.assign(new Error('x'), { code: '42703' })), false);
  assert.equal(isMissingTable(new Error('x')), false);
  assert.equal(isMissingTable(null), false);
  assert.equal(isMissingTable('42P01'), false);
});

test('sessionEmail: a granted person is signed in; removal ends it on the next request', async () => {
  const { q, env } = await setup();
  await grant(q, 'guest@example.com');
  const cookie = await signIn(env, 'guest@example.com');
  assert.ok(cookie.startsWith('a_session='), 'a granted person gets a session');
  assert.equal(await sessionEmail(get('/admin/api/me', cookie), env), 'guest@example.com');
  assert.equal((await me(get('/admin/api/me', cookie), env)).status, 200);
  await removeGrant(q, 'guest@example.com');
  assert.equal(await sessionEmail(get('/admin/api/me', cookie), env), null);
  assert.equal((await me(get('/admin/api/me', cookie), env)).status, 401);
});

test('sessionEmail: someone dropped from the env allowlist stays out even with an a_people row', async () => {
  const { q, env } = await setup({ ANALYTICS_ALLOWLIST: `${ALLOWLIST},former@sample.test` });
  const cookie = await signIn(env, 'former@sample.test');
  assert.equal(await sessionEmail(get('/admin/api/me', cookie), env), 'former@sample.test');
  const rows = await q(`SELECT added_by FROM a_people WHERE email = 'former@sample.test'`);
  assert.equal(rows[0]?.added_by, 'allowlist', 'signing in wrote an a_people row');
  const dropped = { ...env, ANALYTICS_ALLOWLIST: ALLOWLIST };
  assert.equal(await sessionEmail(get('/admin/api/me', cookie), dropped), null);
  assert.equal(await allowed(dropped, 'former@sample.test'), false);
  assert.equal((await me(get('/admin/api/me', cookie), dropped)).status, 401);
});

test('sessionEmail makes one database call for a signed-in request', async () => {
  const { q, env } = await setup();
  await grant(q, 'guest@example.com');
  const cookie = await signIn(env, 'guest@example.com');
  let calls = 0;
  const counted: Query = (text, params) => { calls++; return q(text, params); };
  assert.equal(await sessionEmail(get('/admin/api/me', cookie), { ...env, db: counted }), 'guest@example.com');
  assert.equal(calls, 1);
});

test('verify: a link minted before removal does not sign in after removal', async () => {
  const { q, env } = await setup();
  await grant(q, 'guest@example.com');
  let link = '';
  const e2 = { ...env, VERCEL_ENV: 'preview', log: (m: string) => { link = m.slice(m.indexOf('http')); } };
  const res = await login(new Request(`${SITE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': '198.51.100.40' },
    body: JSON.stringify({ email: 'guest@example.com' })
  }), e2);
  assert.equal(res.status, 200);
  assert.ok(link.startsWith(`${SITE}/admin/api/verify?token=`), 'a link was made for the granted address');
  await removeGrant(q, 'guest@example.com');
  const v = await verify(new Request(link), env);
  assert.equal(v.status, 303);
  assert.equal(v.headers.get('location'), '/admin/?signin=expired');
  assert.equal(v.headers.get('set-cookie'), null);
});

test('sessionEmail, me, status, login and verify work with the a_access table missing', async () => {
  const { q, env } = await setup();
  await q('DROP TABLE a_access');
  const cookie = await signIn(env, 'owner@sample.test');
  assert.ok(cookie.startsWith('a_session='), 'an env person signs in through login and verify');
  assert.equal(await sessionEmail(get('/admin/api/me', cookie), env), 'owner@sample.test');
  const meRes = await me(get('/admin/api/me', cookie), env);
  assert.equal(meRes.status, 200);
  const body = await meRes.json();
  assert.equal(body.email, 'owner@sample.test');
  assert.deepEqual(body.people.map((p: { email: string }) => p.email), ['owner@sample.test', '@team.sample.test']);
  assert.equal((await status(get('/admin/api/status', cookie), env)).status, 200);
  // A domain rule person too.
  const domainCookie = await signIn(env, 'any@team.sample.test');
  assert.equal(await sessionEmail(get('/admin/api/me', domainCookie), env), 'any@team.sample.test');

  // login answers an unknown address exactly as it answers an env address.
  let links = 0;
  const e2 = { ...env, VERCEL_ENV: 'preview', log: (m: string) => { if (m.includes('http')) links++; } };
  const ask = async (email: string, ip: string) => {
    const res = await login(new Request(`${SITE}/admin/api/login`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': ip },
      body: JSON.stringify({ email })
    }), e2);
    return { status: res.status, body: await res.text() };
  };
  const known = await ask('owner@sample.test', '198.51.100.41');
  assert.equal(links, 1, 'the env address gets a link');
  const unknown = await ask('stranger@example.com', '198.51.100.42');
  assert.equal(links, 1, 'the unknown address gets none');
  assert.equal(known.status, 200);
  assert.deepEqual(unknown, known);

  // me still answers when a_people holds someone the env allowlist does not cover, and leaves them out.
  await q(`INSERT INTO a_people (email, added_by, last_sign_in) VALUES ('former@example.com', 'allowlist', now())`);
  const meAgain = await me(get('/admin/api/me', cookie), env);
  assert.equal(meAgain.status, 200);
  const people = (await meAgain.json()).people.map((p: { email: string }) => p.email);
  assert.ok(!people.includes('former@example.com'), 'a sign-in record alone is never listed');
});

test('handoff: a review link minted for a granted guest before removal is refused after removal', async () => {
  const { q, env } = await setup();
  await grant(q, 'guest@example.com');
  const review = { ...env, ANALYTICS_REVIEW_SITE: '1' };
  const origin = 'https://review.sample.test';
  const works = await mintHandoff(q, env, origin, 'guest@example.com', '/new-guide', env.now!());
  const late = await mintHandoff(q, env, origin, 'guest@example.com', '/new-guide', env.now!());
  const ok = await handoff(new Request(works), review);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('location'), '/new-guide?_4sa_review=1', 'the link works while they are added');

  await removeGrant(q, 'guest@example.com');
  const res = await handoff(new Request(late), review);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/admin/?signin=expired&next=%2Fnew-guide');
  assert.deepEqual(res.headers.getSetCookie(), []);
});
