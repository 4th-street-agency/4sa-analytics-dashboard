import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect, RATE_PER_MINUTE } from '../server/collect.ts';
import { beacon, id, makeEnv, newDb, UA } from './helpers.ts';

const pageview = (over: Record<string, unknown> = {}) => ({ type: 'pageview', visitor: id(1, 'v'), session: id(1, 's'), path: '/commercial-videos', title: 'Commercial videos', ...over });

test('collect accepts a pageview and fills the server-side fields', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const res = await collect(beacon(pageview({ referrer_host: 'google.com', path: '/portfolio/?x=1#top' }), { country: 'US' }), env);
  assert.equal(res.status, 204);
  const rows = await q('SELECT * FROM a_events');
  assert.equal(rows.length, 1);
  const r = rows[0]!;
  assert.equal(r.type, 'pageview');
  assert.equal(r.env, 'production');
  assert.equal(r.path, '/portfolio');
  assert.equal(r.channel, 'Organic Search');
  assert.equal(r.device, 'Phone');
  assert.equal(r.browser, 'Safari');
  assert.equal(r.country, 'US');
  assert.equal(r.is_test, false);
});

test('collect accepts application/json, engage and lead events exactly as the tracker sends them', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { VERCEL_ENV: 'preview' });
  const base = { visitor: id(2, 'v'), session: id(2, 's'), path: '/get-started', title: 'Get started', utm_source: 'Google', utm_medium: 'cpc', utm_campaign: 'Fall', utm_term: 'video agency', utm_content: 'ad1' };
  assert.equal((await collect(beacon({ type: 'engage', ...base, engaged_ms: 12345 }, { type: 'application/json' }), env)).status, 204);
  assert.equal((await collect(beacon({ type: 'lead', ...base, lead_kind: 'email', lead_target: 'hello@bloom.example?subject=Hi' }), env)).status, 204);
  assert.equal((await collect(beacon({ type: 'lead', ...base, lead_kind: 'form', lead_target: 'get-started' }), env)).status, 204);
  const rows = await q('SELECT type, env, engaged_ms, lead_kind, lead_target, utm_source, utm_campaign, channel FROM a_events ORDER BY id');
  assert.deepEqual(rows.map(r => r.type), ['engage', 'lead', 'lead']);
  assert.equal(rows[0]!.engaged_ms, 12345);
  assert.equal(rows[0]!.env, 'preview');
  assert.equal(rows[1]!.lead_target, 'hello@bloom.example?subject=Hi');
  assert.equal(rows[0]!.utm_source, 'google');
  assert.equal(rows[0]!.utm_campaign, 'Fall');
  assert.equal(rows[0]!.channel, 'Paid Search');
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
    [new Request('https://bloomcreativ.com/api/a/collect'), 405]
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
