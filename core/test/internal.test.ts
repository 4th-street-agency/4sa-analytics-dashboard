import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../server/collect.ts';
import { data } from '../server/data.ts';
import { internalRules, ipIsInternal, ipValue } from '../server/internal.ts';
import { status } from '../server/status.ts';
import type { Env } from '../server/shared.ts';
import { beacon, id, makeEnv, newDb, signIn, SITE } from './helpers.ts';

const TODAY = '?from=2026-10-21&to=2026-10-21';
const pv = (v: number, path = '/', over: Record<string, unknown> = {}) => ({ type: 'pageview', visitor: id(v, 'v'), session: id(v, 's'), path, title: 'Page', ...over });
const lead = (v: number, over: Record<string, unknown> = {}) => ({ type: 'lead', visitor: id(v, 'v'), session: id(v, 's'), path: '/contact', title: 'Contact', lead_kind: 'form', lead_target: 'contact', ...over });

test('address rules: single addresses and CIDR ranges, IPv4 and IPv6, with unreadable entries reported, never guessed', () => {
  const { rules, invalid } = internalRules('203.0.113.7, 198.51.100.0/24; 2001:db8::/32 2001:db8:1::5 10.0.0.0/33 nonsense 1.2.3 ::ffff:192.0.2.9');
  assert.equal(rules.length, 5);
  assert.deepEqual(invalid, ['10.0.0.0/33', 'nonsense', '1.2.3']);
  const env = { ANALYTICS_INTERNAL_IPS: '203.0.113.7, 198.51.100.0/24; 2001:db8::/32 ::ffff:192.0.2.9' } as Env;
  for (const ip of ['203.0.113.7', '198.51.100.1', '198.51.100.255', '2001:db8:abcd::1', '2001:DB8::', '::ffff:203.0.113.7', '192.0.2.9', '[2001:db8::2]', '203.0.113.7:443'])
    assert.equal(ipIsInternal(ip, env), true, ip);
  for (const ip of ['203.0.113.8', '198.51.101.1', '2001:db9::1', 'unknown', '', '::1'])
    assert.equal(ipIsInternal(ip, env), false, ip);
  assert.equal(ipIsInternal('203.0.113.7', {} as Env), false, 'no rules, nothing matches');
  assert.equal(ipValue('1:2:3:4:5:6:7:8')?.v, 6);
  assert.equal(ipValue('1:2:3:4:5:6:7:8:9'), null);
  assert.equal(ipValue('1::2::3'), null);
});

test('collect tags device and address matches, stores only the tag, and a tagged device tags its own earlier visits', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { ANALYTICS_INTERNAL_IPS: '203.0.113.0/24' });
  // Visitor 1 browses untagged from an outside address, then tags the device: its earlier pageview is tagged too.
  assert.equal((await collect(beacon(pv(1), { ip: '192.0.2.50' }), env)).status, 204);
  assert.equal((await collect(beacon(pv(2), { ip: '192.0.2.51' }), env)).status, 204);
  assert.equal((await collect(beacon(pv(1, '/about', { internal: true }), { ip: '192.0.2.50' }), env)).status, 204);
  // Visitor 3 comes from an office address in the range.
  assert.equal((await collect(beacon(pv(3), { ip: '203.0.113.40' }), env)).status, 204);
  const rows = await q(`SELECT visitor, path, is_internal, internal_reason FROM a_events ORDER BY id`);
  assert.deepEqual(rows.map(r => [r.visitor, r.path, r.is_internal, r.internal_reason]), [
    [id(1, 'v'), '/', true, 'device'],
    [id(2, 'v'), '/', false, null],
    [id(1, 'v'), '/about', true, 'device'],
    [id(3, 'v'), '/', true, 'ip']
  ]);
  const all = JSON.stringify(await q(`SELECT * FROM a_events`));
  assert.ok(!all.includes('203.0.113.40') && !all.includes('192.0.2.50'), 'no address is stored');
  // A non-boolean flag is not a tag.
  await collect(beacon(pv(4, '/', { internal: 'yes' }), { ip: '192.0.2.60' }), env);
  assert.equal((await q(`SELECT is_internal FROM a_events WHERE visitor = $1`, [id(4, 'v')]))[0]!.is_internal, false);
});

test('figures, leads and funnels leave internal traffic out by default and count it with internal=1', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { ANALYTICS_INTERNAL_IPS: '203.0.113.0/24' });
  const cookie = await signIn(env);
  // Two real visitors (one sends the form), the owner on a tagged device (sends the form), and staff at the office.
  await collect(beacon(pv(1), { ip: '192.0.2.1' }), env);
  await collect(beacon(pv(2), { ip: '192.0.2.2' }), env);
  await collect(beacon(pv(2, '/contact'), { ip: '192.0.2.2' }), env);
  await collect(beacon(lead(2), { ip: '192.0.2.2' }), env);
  await collect(beacon(pv(3, '/', { internal: true }), { ip: '192.0.2.3' }), env);
  await collect(beacon(pv(3, '/contact', { internal: true }), { ip: '192.0.2.3' }), env);
  await collect(beacon(lead(3, { internal: true }), { ip: '192.0.2.3' }), env);
  await collect(beacon(pv(4), { ip: '203.0.113.9' }), env);
  const get = async (qs: string) => {
    const res = await data(new Request(`${SITE}/admin/api/data${qs}`, { headers: { cookie } }), env);
    assert.equal(res.status, 200);
    return res.json() as Promise<any>;
  };
  const out = await get(TODAY), inc = await get(TODAY + '&internal=1');
  assert.equal(out.traffic.visitors, 2);
  assert.equal(inc.traffic.visitors, 4);
  assert.equal(out.leads.total, 1, 'the owner\'s own form send is not a lead');
  assert.equal(inc.leads.total, 2);
  assert.deepEqual(out.traffic.funnels[0].steps.map((s: any) => s[1]), [2, 1, 1]);
  assert.deepEqual(inc.traffic.funnels[0].steps.map((s: any) => s[1]), [4, 2, 2]);
  assert.deepEqual(out.meta.internal, { included: false, visitors: 2, leads: 1 });
  assert.deepEqual(inc.meta.internal, { included: true, visitors: 2, leads: 1 });
});

test('status reports the rule count, unreadable entries and recent internal visitors, never the addresses', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { ANALYTICS_INTERNAL_IPS: '203.0.113.0/24, 198.51.100.7, not-an-ip' });
  const cookie = await signIn(env);
  await collect(beacon(pv(1), { ip: '198.51.100.7' }), env);
  await collect(beacon(pv(2, '/', { internal: true }), { ip: '192.0.2.2' }), env);
  await collect(beacon(pv(3), { ip: '192.0.2.3' }), env);
  const res = await status(new Request(`${SITE}/admin/api/status`, { headers: { cookie } }), env);
  const s: any = await res.json();
  assert.equal(s.internal.rules, 2);
  assert.equal(s.internal.invalid, 1);
  assert.equal(s.internal.ok, false, 'an unreadable entry asks for a check');
  assert.equal(s.internal.visitors28, 2);
  const body = JSON.stringify(s);
  assert.ok(!body.includes('203.0.113') && !body.includes('198.51.100.7') && !body.includes('not-an-ip'), body);
  const clean = await status(new Request(`${SITE}/admin/api/status`, { headers: { cookie } }), makeEnv(q));
  const c: any = await clean.json();
  assert.equal(c.internal.ok, true);
  assert.equal(c.internal.rules, 0);
});

test('before the migration adds the internal columns, collect still stores every event (without the tag)', async () => {
  const { q } = await newDb();
  await q(`ALTER TABLE a_events DROP COLUMN is_internal`);
  await q(`ALTER TABLE a_events DROP COLUMN internal_reason`);
  const env = makeEnv(q, { ANALYTICS_INTERNAL_IPS: '203.0.113.0/24' });
  assert.equal((await collect(beacon(pv(1), { ip: '203.0.113.5' }), env)).status, 204);
  assert.equal((await collect(beacon(pv(2, '/', { internal: true }), { ip: '192.0.2.5' }), env)).status, 204);
  assert.equal((await collect(beacon(lead(3), { ip: '192.0.2.6' }), env)).status, 204);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_events`))[0]!.n, 3);
});
