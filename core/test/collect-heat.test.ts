import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect, parseHeat } from '../server/collect.ts';
import { beacon, id, makeEnv, newDb, UA } from './helpers.ts';

const click = (over: Record<string, unknown> = {}) => ({ s: '#hero > button:nth-of-type(1)', rx: 0.25, ry: 0.5, x: 0.4, y: 320, h: 2400, ...over });
const heat = (over: Record<string, unknown> = {}) => ({
  type: 'heat', visitor: id(1, 'v'), session: id(1, 's'), path: '/services?utm_source=x#top', pv: id(1, 'p'), device: 'desktop',
  clicks: [click()], scroll: 40, ...over
});
const pageview = (over: Record<string, unknown> = {}) => ({ type: 'pageview', visitor: id(1, 'v'), session: id(1, 's'), path: '/services', title: 'Services', ...over });
const n = async (q: (t: string) => Promise<Record<string, unknown>[]>, table: string) => (await q(`SELECT count(*)::int AS n FROM ${table}`))[0]!.n;

test('heat: a valid beacon stores its clicks and scroll depth, never in a_events', async () => {
  const { q } = await newDb();
  const res = await collect(beacon(heat()), makeEnv(q));
  assert.equal(res.status, 204);
  const rows = await q('SELECT * FROM a_heat_clicks');
  assert.equal(rows.length, 1);
  const r = rows[0]!;
  assert.equal(r.env, 'production');
  assert.equal(r.path, '/services');
  assert.equal(r.device, 'desktop');
  assert.equal(r.selector, '#hero > button:nth-of-type(1)');
  assert.equal(r.rx, 0.25);
  assert.equal(r.ry, 0.5);
  assert.equal(r.px, 0.4);
  assert.equal(r.py, 320);
  assert.equal(r.doc_h, 2400);
  assert.equal(r.is_test, false);
  assert.equal(r.is_internal, false);
  const s = await q('SELECT * FROM a_heat_scroll');
  assert.equal(s.length, 1);
  assert.equal(s[0]!.depth, 40);
  assert.equal(s[0]!.pv, id(1, 'p'));
  assert.equal(s[0]!.path, '/services');
  assert.equal(await n(q, 'a_events'), 0);
});

test('heat: a form field click is stored with null rx and ry', async () => {
  const { q } = await newDb();
  const res = await collect(beacon(heat({ clicks: [{ s: 'form:nth-of-type(1) > input[data-field="email"]', f: 1, x: 0.5, y: 900, h: 2400, rx: 0.3, ry: 0.3 }] })), makeEnv(q));
  assert.equal(res.status, 204);
  const r = (await q('SELECT rx, ry, selector FROM a_heat_clicks'))[0]!;
  assert.equal(r.rx, null);
  assert.equal(r.ry, null);
  assert.equal(r.selector, 'form:nth-of-type(1) > input[data-field="email"]');
});

test('heat: fields are clamped', async () => {
  const { q } = await newDb();
  const res = await collect(beacon(heat({ clicks: [click({ rx: 1.7, ry: -3, x: 9, y: -5, h: 1e12 })], scroll: 250 })), makeEnv(q));
  assert.equal(res.status, 204);
  const r = (await q('SELECT rx, ry, px, py, doc_h FROM a_heat_clicks'))[0]!;
  assert.deepEqual([r.rx, r.ry, r.px, r.py], [1, 0, 1, 0]);
  assert.ok((r.doc_h as number) <= 1_000_000);
  assert.equal((await q('SELECT depth FROM a_heat_scroll'))[0]!.depth, 100);
});

test('heat: 11 clicks in one beacon are refused with 400', async () => {
  const { q } = await newDb();
  const clicks = Array.from({ length: 11 }, (_, i) => click({ y: i }));
  assert.equal((await collect(beacon(heat({ clicks })), makeEnv(q))).status, 400);
  assert.equal(await n(q, 'a_heat_clicks'), 0);
  assert.equal(typeof parseHeat(heat({ clicks: clicks.slice(0, 10) })), 'object');
});

test('heat: a bad selector, device or pv is refused', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  for (const bad of [
    heat({ clicks: [click({ s: 'a[href="javascript:alert(1)"]{}' })] }),
    heat({ clicks: [click({ s: 'div;drop' })] }),
    heat({ clicks: [click({ s: 'x'.repeat(201) })] }),
    heat({ clicks: [click({ s: '' })] }),
    heat({ clicks: [click({ rx: 'left' })] }),
    heat({ clicks: 'lots' }),
    heat({ device: 'watch' }),
    heat({ pv: 'bad id!' }),
    heat({ clicks: undefined, scroll: undefined })
  ]) assert.equal((await collect(beacon(bad), env)).status, 400, JSON.stringify(bad));
  assert.equal(await n(q, 'a_heat_clicks'), 0);
  assert.equal(await n(q, 'a_heat_scroll'), 0);
});

test('heat: an oversize body gets 413', async () => {
  const { q } = await newDb();
  assert.equal((await collect(beacon(heat({ title: 'x'.repeat(5000) })), makeEnv(q))).status, 413);
  assert.equal(await n(q, 'a_heat_clicks'), 0);
});

test('heat: a bot gets 204 and nothing is stored', async () => {
  const { q } = await newDb();
  assert.equal((await collect(beacon(heat(), { ua: UA.gptbot }), makeEnv(q))).status, 204);
  assert.equal(await n(q, 'a_heat_clicks'), 0);
  assert.equal(await n(q, 'a_heat_scroll'), 0);
});

test('heat: another origin is refused with 403', async () => {
  const { q } = await newDb();
  assert.equal((await collect(beacon(heat(), { origin: 'https://spam.example' }), makeEnv(q))).status, 403);
  assert.equal(await n(q, 'a_heat_clicks'), 0);
});

test('heat: an internal device tag stores is_internal, and an internal IP does too', async () => {
  const { q } = await newDb();
  assert.equal((await collect(beacon(heat({ internal: true })), makeEnv(q))).status, 204);
  assert.equal((await collect(beacon(heat({ pv: id(2, 'p') }), { ip: '198.51.100.9' }), makeEnv(q, { ANALYTICS_INTERNAL_IPS: '198.51.100.0/24' }))).status, 204);
  assert.equal((await collect(beacon(heat({ pv: id(3, 'p') })), makeEnv(q))).status, 204);
  const c = await q('SELECT is_internal FROM a_heat_clicks ORDER BY id');
  assert.deepEqual(c.map(r => r.is_internal), [true, true, false]);
  const s = await q('SELECT pv, is_internal FROM a_heat_scroll ORDER BY pv');
  assert.deepEqual(s.map(r => r.is_internal), [true, true, false]);
});

test('heat: the test flag stores is_test', async () => {
  const { q } = await newDb();
  assert.equal((await collect(beacon(heat({ test: true })), makeEnv(q))).status, 204);
  assert.equal((await q('SELECT is_test FROM a_heat_clicks'))[0]!.is_test, true);
  assert.equal((await q('SELECT is_test FROM a_heat_scroll'))[0]!.is_test, true);
});

test('heat: the scroll upsert keeps the deepest share per pageview', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  for (const scroll of [30, 80, 50]) assert.equal((await collect(beacon(heat({ clicks: undefined, scroll })), env)).status, 204);
  const rows = await q('SELECT depth FROM a_heat_scroll');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.depth, 80);
});

test('heat: shares the per-IP rate limit with other events', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const ip = '192.0.2.77';
  for (let i = 0; i < 120; i++) await collect(beacon(pageview(), { ip }), env);
  assert.equal((await collect(beacon(heat(), { ip }), env)).status, 429);
  assert.equal(await n(q, 'a_heat_clicks'), 0);
});

test('before the migration: heat answers 204 and stores nothing, a pageview with ab still stores', async () => {
  const { q } = await newDb();
  await q('DROP TABLE a_heat_clicks');
  await q('DROP TABLE a_heat_scroll');
  await q('ALTER TABLE a_events DROP COLUMN ab');
  const env = makeEnv(q);
  assert.equal((await collect(beacon(heat()), env)).status, 204);
  assert.equal((await collect(beacon(pageview({ ab: { hero01test: 'b' }, internal: true })), env)).status, 204);
  const rows = await q('SELECT type, is_internal FROM a_events');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.is_internal, true, 'the internal columns still fill when only ab is missing');
});

test('before the migration: a heat beacon with only the scroll table missing still stores its clicks', async () => {
  const { q } = await newDb();
  await q('DROP TABLE a_heat_scroll');
  assert.equal((await collect(beacon(heat()), makeEnv(q))).status, 204);
  assert.equal(await n(q, 'a_heat_clicks'), 1);
});

test('ab: stored on pageview and lead; bad entries dropped; at most 5; never on engage', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const ab = { hero01test: 'b', price2026: 'control', BADKEY01: 'x', short: 'a', okid0001: 'Has Space', okid0002: 'x'.repeat(21), okid0003: 7 };
  assert.equal((await collect(beacon(pageview({ ab })), env)).status, 204);
  assert.equal((await collect(beacon({ ...pageview({ ab }), type: 'lead', lead_kind: 'call', lead_target: '+15555550100' }), env)).status, 204);
  assert.equal((await collect(beacon({ ...pageview({ ab }), type: 'engage', engaged_ms: 1000 }), env)).status, 204);
  const many = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`test0${i}aa`, 'v' + i]));
  assert.equal((await collect(beacon(pageview({ ab: many })), env)).status, 204);
  assert.equal((await collect(beacon(pageview({ ab: ['nope'] })), env)).status, 204);
  assert.equal((await collect(beacon(pageview({ ab: { BAD: 'x' } })), env)).status, 204);
  const rows = await q('SELECT type, ab FROM a_events ORDER BY id');
  assert.deepEqual(rows[0]!.ab, { hero01test: 'b', price2026: 'control' });
  assert.deepEqual(rows[1]!.ab, { hero01test: 'b', price2026: 'control' });
  assert.equal(rows[1]!.type, 'lead');
  assert.equal(rows[2]!.ab, null, 'engage never carries ab');
  assert.equal(Object.keys(rows[3]!.ab as object).length, 5);
  assert.equal(rows[4]!.ab, null);
  assert.equal(rows[5]!.ab, null);
});
