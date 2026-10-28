import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../server/collect.ts';
import { data, leadKinds } from '../server/data.ts';
import type { Env } from '../server/shared.ts';
import { beacon, id, makeEnv, newDb, signIn, SITE } from './helpers.ts';

const TODAY = '?from=2026-10-21&to=2026-10-21';
const pv = (v: number, path = '/') => ({ type: 'pageview', visitor: id(v, 'v'), session: id(v, 's'), path, title: 'Page' });
const lead = (v: number, kind: string, target: string, path = '/contact') => ({ type: 'lead', visitor: id(v, 'v'), session: id(v, 's'), path, title: 'Page', lead_kind: kind, lead_target: target });

test('ANALYTICS_LEAD_KINDS: kinds by name, plurals read as singular, unknown words ignored, all three when unset or empty', () => {
  const k = (v?: string) => leadKinds({ ANALYTICS_LEAD_KINDS: v } as Env);
  assert.deepEqual(k(undefined), ['form', 'call', 'email']);
  assert.deepEqual(k(''), ['form', 'call', 'email']);
  assert.deepEqual(k('form'), ['form']);
  assert.deepEqual(k('Forms, calls'), ['form', 'call']);
  assert.deepEqual(k('email;form'), ['form', 'email']);
  assert.deepEqual(k('nonsense'), ['form', 'call', 'email']);
});

async function seed() {
  const { q } = await newDb();
  await q(`INSERT INTO a_funnels (id, name, steps, target, pinned) VALUES ('anylead', 'Any lead', $1::jsonb, 3, false)`, [JSON.stringify([{ kind: 'page', value: '*' }, { kind: 'event', value: 'any_lead' }])]);
  const events: Array<[number, Record<string, unknown>[]]> = [
    [1, [pv(1, '/contact'), lead(1, 'form', 'contact')]],
    [2, [pv(2, '/'), lead(2, 'call', '+16145550123', '/')]],
    [3, [pv(3, '/contact'), lead(3, 'email', 'hello@sample.test?subject=Hi')]],
    // A "send this page" share link (mailto:?subject=...) and a bare mailto:, stored by trackers before 0.7.
    [4, [pv(4, '/lp/video'), lead(4, 'email', '?subject=Video%20team&body=Have%20a%20look', '/lp/video')]],
    [5, [pv(5, '/lp/video'), lead(5, 'email', '', '/lp/video')]]
  ];
  return { q, events };
}
async function read(over: Partial<Env>) {
  const { q, events } = await seed();
  const env = makeEnv(q, over);
  for (const [, list] of events) for (const e of list) assert.equal((await collect(beacon(e), env)).status, 204);
  const cookie = await signIn(env);
  const res = await data(new Request(`${SITE}/admin/api/data${TODAY}`, { headers: { cookie } }), env);
  assert.equal(res.status, 200);
  return res.json() as Promise<any>;
}

test('a mailto with no address is a share, never an email lead, on every site', async () => {
  const d = await read({});
  assert.deepEqual(d.leads.kinds, ['form', 'call', 'email']);
  assert.equal(d.leads.emails, 1, 'only the email to an address counts');
  assert.equal(d.leads.total, 3);
  assert.deepEqual(d.leads.log.map((l: any) => l.type).sort(), ['Call', 'Email', 'Form']);
  assert.equal(d.traffic.pages.find((r: any) => r[0] === '/lp/video')?.[5] ?? 0, 0, 'the shared page has no leads');
  const f = d.traffic.funnels.find((x: any) => x.name === 'Any lead');
  assert.deepEqual(f.steps.map((r: any) => r[1]), [5, 3], 'Became a lead (any kind) leaves out the share links');
});

test('with ANALYTICS_LEAD_KINDS=form, only form submits are leads everywhere, and clicks still show as clicks', async () => {
  const d = await read({ ANALYTICS_LEAD_KINDS: 'form' });
  const L = d.leads, T = d.traffic;
  assert.deepEqual(L.kinds, ['form']);
  assert.equal(L.total, 1);
  assert.equal(L.forms, 1); assert.equal(L.calls, 1); assert.equal(L.emails, 1);
  assert.equal(L.byDay.reduce((a: number, b: number) => a + b, 0), 1);
  assert.equal(L.callsByDay.reduce((a: number, b: number) => a + b, 0), 1, 'phone clicks are still counted as clicks');
  assert.deepEqual(L.log.map((l: any) => l.type), ['Form']);
  assert.equal(L.byDevice.reduce((a: number, r: any) => a + r[1], 0), 1);
  assert.equal(L.rate, Math.round(1 / T.visitors * 1000) / 10);
  assert.equal(T.sources.reduce((a: number, r: any) => a + r[2], 0), 1, 'sources credit form leads only');
  assert.equal(T.pages.reduce((a: number, r: any) => a + r[5], 0), 1, 'pages credit form leads only');
  assert.equal(L.callPages.length, 1, 'the Calls page still lists where phone clicks came from');
  // "Became a lead (any kind)" means a form submit here: the phone and email clicks no longer reach it.
  const f = T.funnels.find((x: any) => x.name === 'Any lead');
  assert.deepEqual(f.steps.map((r: any) => r[1]), [5, 1]);
});
