import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../server/collect.ts';
import { data } from '../server/data.ts';
import { leads } from '../server/leads.ts';
import { beacon, id, makeEnv, newDb, signIn, SITE } from './helpers.ts';

const TODAY = '?from=2026-10-21&to=2026-10-21';
const pv = (v: number, path = '/contact') => ({ type: 'pageview', visitor: id(v, 'v'), session: id(v, 's'), path, title: 'Page' });
const lead = (v: number, kind: string, target: string) => ({ type: 'lead', visitor: id(v, 'v'), session: id(v, 's'), path: '/contact', title: 'Page', lead_kind: kind, lead_target: target });

async function setup() {
  const { q } = await newDb();
  await q(`INSERT INTO a_funnels (id, name, steps, target, pinned) VALUES ('anylead', 'Any lead', $1::jsonb, 3, false)`, [JSON.stringify([{ kind: 'page', value: '*' }, { kind: 'event', value: 'any_lead' }])]);
  const env = makeEnv(q);
  for (const e of [pv(1), lead(1, 'form', 'contact'), pv(2), lead(2, 'email', 'hello@sample.test'), pv(3), lead(3, 'call', '+16145550123')]) {
    assert.equal((await collect(beacon(e), env)).status, 204);
  }
  const cookie = await signIn(env);
  const read = async () => (await data(new Request(`${SITE}/admin/api/data${TODAY}`, { headers: { cookie } }), env)).json() as Promise<any>;
  const put = (leadId: string, body: unknown, opts: { origin?: string | null; cookie?: string } = {}) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (opts.origin !== null) headers.origin = opts.origin ?? SITE;
    const ck = opts.cookie ?? cookie;
    if (ck) headers.cookie = ck;
    return leads(new Request(`${SITE}/admin/api/leads?id=${leadId}`, { method: 'PUT', headers, body: JSON.stringify(body) }), env);
  };
  return { q, env, read, put };
}

test('removing a lead leaves it out of every lead figure, keeps the event, and restoring counts it again', async () => {
  const { q, read, put } = await setup();
  const before = await read();
  assert.equal(before.leads.total, 3);
  const email = before.leads.log.find((l: any) => l.type === 'Email');
  assert.match(email.id, /^\d+$/);

  const res = await put(email.id, { removed: true, note: '  Share button,   not a lead ' });
  assert.equal(res.status, 200);
  const after = await read();
  assert.equal(after.leads.total, 2);
  assert.equal(after.leads.emails, 0, 'a removed email click is not counted as a click either');
  assert.deepEqual(after.leads.log.map((l: any) => l.type).sort(), ['Call', 'Form']);
  assert.equal(after.traffic.pages.find((r: any) => r[0] === '/contact')[5], 2);
  assert.deepEqual(after.traffic.funnels.find((f: any) => f.name === 'Any lead').steps.map((s: any) => s[1]), [3, 2]);
  assert.equal(after.leads.removed.length, 1);
  assert.deepEqual({ ...after.leads.removed[0], when: undefined, removedWhen: undefined },
    { id: email.id, type: 'Email', page: '/contact', removedBy: 'person@sample.test', note: 'Share button, not a lead', when: undefined, removedWhen: undefined });
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_events WHERE type = 'lead'`))[0]!.n, 3, 'nothing is deleted');

  assert.equal((await put(email.id, { removed: true })).status, 200, 'removing twice is harmless');
  assert.equal((await q(`SELECT note FROM a_lead_removals`))[0]!.note, 'Share button, not a lead', 'and keeps the first record');

  assert.equal((await put(email.id, { removed: false })).status, 200);
  const restored = await read();
  assert.equal(restored.leads.total, 3);
  assert.equal(restored.leads.removed.length, 0);
});

test('the leads route refuses a bad request, another origin, a signed-out caller and an event that is not a lead', async () => {
  const { q, read, put } = await setup();
  const leadId = (await read()).leads.log[0].id;
  const pvId = String((await q(`SELECT id FROM a_events WHERE type = 'pageview' LIMIT 1`))[0]!.id);
  assert.equal((await put(leadId, { removed: true }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await put(leadId, { removed: true }, { cookie: '' })).status, 401);
  assert.equal((await put('abc', { removed: true })).status, 400);
  assert.equal((await put(leadId, { removed: 'yes' })).status, 400);
  assert.equal((await put(leadId, { removed: true, note: 'x'.repeat(201) })).status, 400);
  assert.equal((await put(pvId, { removed: true })).status, 404, 'a pageview is not a lead');
  assert.equal((await put('999999', { removed: true })).status, 404);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_lead_removals`))[0]!.n, 0);
});
