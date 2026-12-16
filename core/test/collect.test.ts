import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect, RATE_PER_MINUTE } from '../server/collect.ts';
import { beacon, id, makeEnv, newDb, UA } from './helpers.ts';

const pageview = (over: Record<string, unknown> = {}) => ({ type: 'pageview', visitor: id(1, 'v'), session: id(1, 's'), path: '/services', title: 'Services', ...over });

test('collect accepts a pageview and fills the server-side fields', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const res = await collect(beacon(pageview({ referrer_host: 'google.com', path: '/pricing/?x=1#top' }), { country: 'US' }), env);
  assert.equal(res.status, 204);
  const rows = await q('SELECT * FROM a_events');
  assert.equal(rows.length, 1);
  const r = rows[0]!;
  assert.equal(r.type, 'pageview');
  assert.equal(r.env, 'production');
  assert.equal(r.path, '/pricing');
  assert.equal(r.channel, 'Organic Search');
  assert.equal(r.device, 'Phone');
  assert.equal(r.browser, 'Safari');
  assert.equal(r.country, 'US');
  assert.equal(r.is_test, false);
});

test('collect accepts application/json, engage and lead events exactly as the tracker sends them', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { VERCEL_ENV: 'preview' });
  const base = { visitor: id(2, 'v'), session: id(2, 's'), path: '/contact', title: 'Contact', utm_source: 'Google', utm_medium: 'cpc', utm_campaign: 'Fall', utm_term: 'video agency', utm_content: 'ad1' };
  assert.equal((await collect(beacon({ type: 'engage', ...base, engaged_ms: 12345 }, { type: 'application/json' }), env)).status, 204);
  assert.equal((await collect(beacon({ type: 'lead', ...base, lead_kind: 'email', lead_target: 'hello@sample.test?subject=Hi' }), env)).status, 204);
  assert.equal((await collect(beacon({ type: 'lead', ...base, lead_kind: 'form', lead_target: 'contact-form' }), env)).status, 204);
  const rows = await q('SELECT type, env, engaged_ms, lead_kind, lead_target, utm_source, utm_campaign, channel FROM a_events ORDER BY id');
  assert.deepEqual(rows.map(r => r.type), ['engage', 'lead', 'lead']);
  assert.equal(rows[0]!.engaged_ms, 12345);
  assert.equal(rows[0]!.env, 'preview');
  assert.equal(rows[1]!.lead_target, 'hello@sample.test?subject=Hi');
  assert.equal(rows[0]!.utm_source, 'google');
  assert.equal(rows[0]!.utm_campaign, 'Fall');
  assert.equal(rows[0]!.channel, 'Paid Search');
});

test('a form lead keeps its submission ID, and anything that is not a UUID is dropped without losing the lead', async () => {
  const { q } = await newDb();
  const env = makeEnv(q), ref = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';
  const send = async (over: Record<string, unknown>) => assert.equal((await collect(beacon({ type: 'lead', visitor: id(3, 'v'), session: id(3, 's'), path: '/contact', lead_kind: 'form', lead_target: 'contact', ...over }), env)).status, 204);
  await send({ lead_ref: ref });
  const bad = ['dana@sample.test', '614-555-0123', `${ref}0`, ` ${ref}`, '', 7, null, { a: 1 }, undefined];
  for (const lead_ref of bad) await send({ lead_ref });
  await send({ lead_kind: 'call', lead_ref: ref });
  await send({ lead_kind: 'email', lead_ref: ref });
  assert.equal((await collect(beacon(pageview({ lead_ref: ref })), env)).status, 204);
  const rows = await q('SELECT lead_ref FROM a_events ORDER BY id');
  assert.deepEqual(rows.map(r => r.lead_ref), [ref.toLowerCase(), ...bad.map(() => null), null, null, null]);
});

test('a database without the newest columns still stores the lead with everything it has room for', async () => {
  const ref = '3f2504e0-4f89-41d3-9a0c-0305e82c3301', ab = { abcdef1234: 'b' };
  const lead = { type: 'lead', visitor: id(4, 'v'), session: id(4, 's'), path: '/contact', lead_kind: 'form', lead_target: 'contact', internal: true, ab, lead_ref: ref };
  const without = async (...cols: string[]) => {
    const { q } = await newDb();
    for (const c of cols) await q(`ALTER TABLE a_events DROP COLUMN ${c}`);
    assert.equal((await collect(beacon(lead), makeEnv(q))).status, 204);
    const rows = await q('SELECT * FROM a_events');
    assert.equal(rows.length, 1, `without ${cols.join()}`);
    const { ab: a, lead_ref: r, is_internal: i, lead_target: t } = rows[0]!;
    return { ab: a, lead_ref: r, is_internal: i, lead_target: t };
  };
  const all = { ab, lead_ref: ref, is_internal: true, lead_target: 'contact' };
  assert.deepEqual(await without(), all);
  assert.deepEqual(await without('lead_ref'), { ...all, lead_ref: undefined }, 'before 0.22.0 the A/B assignment is kept');
  assert.deepEqual(await without('ab'), { ...all, ab: undefined });
  assert.deepEqual(await without('ab', 'lead_ref'), { ...all, ab: undefined, lead_ref: undefined });
  assert.deepEqual(await without('is_internal', 'internal_reason', 'ab', 'lead_ref'), { ab: undefined, lead_ref: undefined, is_internal: undefined, lead_target: 'contact' });
});

test('collect accepts a Global Privacy Control event where the visitor equals the session', async () => {
  const { q } = await newDb();
  const sid = id(9, 's');
  assert.equal((await collect(beacon(pageview({ visitor: sid, session: sid })), makeEnv(q))).status, 204);
  assert.equal((await q('SELECT count(*)::int AS n FROM a_events'))[0]!.n, 1);
});

test('collect stores a test event with is_test and answers 204', async () => {
  const { q } = await newDb();
  const res = await collect(beacon(pageview({ test: true })), makeEnv(q));
  assert.equal(res.status, 204);
  assert.equal((await q('SELECT is_test FROM a_events'))[0]!.is_test, true);
});

test('collect drops bots (AI crawlers, headless browsers, no user agent) without storing anything', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  for (const ua of [UA.gptbot, UA.headless, '', 'curl/8.4.0', 'Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)', 'Mozilla/5.0 (compatible; PerplexityBot/1.0)']) {
    const res = await collect(beacon(pageview(), { ua }), env);
    assert.equal(res.status, 204, `status for ${ua || 'empty UA'}`);
  }
  assert.equal((await q('SELECT count(*)::int AS n FROM a_events'))[0]!.n, 0);
});

test('collect refuses oversize bodies', async () => {
  const { q } = await newDb();
  const res = await collect(beacon(pageview({ title: 'x'.repeat(5000) })), makeEnv(q));
  assert.equal(res.status, 413);
  assert.equal((await q('SELECT count(*)::int AS n FROM a_events'))[0]!.n, 0);
});

test('collect refuses garbage', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const cases: Array<[Request, number]> = [
    [beacon('{not json'), 400],
    [beacon([pageview()]), 400],
    [beacon('"just a string"'), 400],
    [beacon(pageview({ visitor: undefined })), 400],
    [beacon(pageview({ visitor: 'bad id!' })), 400],
    [beacon(pageview({ session: '' })), 400],
    [beacon(pageview({ type: 'click' })), 400],
    [beacon(pageview({ path: 'https://evil.example/' })), 400],
    [beacon({ ...pageview(), type: 'lead', lead_kind: 'sms' }), 400],
    [beacon({ ...pageview(), type: 'engage', engaged_ms: 'lots' }), 400],
    [beacon(pageview(), { type: 'application/x-www-form-urlencoded' }), 415],
    [beacon(pageview(), { origin: 'https://spam.example' }), 403],
    [new Request('https://sample.test/api/a/collect'), 405]
  ];
  for (const [req, status] of cases) assert.equal((await collect(req, env)).status, status);
  assert.equal((await q('SELECT count(*)::int AS n FROM a_events'))[0]!.n, 0);
});

test('collect rate limits per IP at 120 events a minute and never stores the raw IP', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const ip = '192.0.2.44';
  for (let i = 0; i < RATE_PER_MINUTE; i++) assert.equal((await collect(beacon(pageview(), { ip }), env)).status, 204);
  assert.equal((await collect(beacon(pageview(), { ip }), env)).status, 429);
  assert.equal((await collect(beacon(pageview(), { ip: '192.0.2.45' }), env)).status, 204, 'another IP is not limited');
  assert.equal((await q('SELECT count(*)::int AS n FROM a_events'))[0]!.n, RATE_PER_MINUTE + 1);
  for (const table of ['a_events', 'a_rate']) {
    const rows = await q(`SELECT t::text AS s FROM ${table} t`);
    assert.ok(rows.every(r => !String(r.s).includes(ip) && !String(r.s).includes('192.0.2.45')), `${table} holds no raw IP`);
  }
});
