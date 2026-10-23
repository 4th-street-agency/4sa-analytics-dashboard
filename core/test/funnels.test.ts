import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { me } from '../server/auth.ts';
import { data } from '../server/data.ts';
import { checkFunnel, funnels, MAX_FUNNELS } from '../server/funnels.ts';
import { canEditFunnels } from '../server/permissions.ts';
import type { Env, Query } from '../server/shared.ts';
import { history, insertAll, makeEnv, newDb, signIn, SITE } from './helpers.ts';

const EDITOR = 'editor@4thstreetagency.com';
const ALLOW = `person@sample.test, @team.sample.test, ${EDITOR}`;
let q: Query, env: Env, team: string, client: string;

type Init = { method?: string; body?: unknown; cookie?: string; origin?: string | null; type?: string; qs?: string };
function call({ method = 'POST', body, cookie = team, origin = SITE, type = 'application/json', qs = '' }: Init = {}) {
  const headers: Record<string, string> = { cookie, 'content-type': type };
  if (origin) headers.origin = origin;
  return funnels(new Request(`${SITE}/admin/api/funnels${qs}`, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }), env);
}
const VALID = {
  name: 'Pricing to call', target: 2.5,
  steps: [{ kind: 'page', value: '*' }, { kind: 'page', value: '/pricing', match: 'is', tgt: 40 }, { kind: 'event', value: 'lead_phone_clicked' }]
};
const saved = async () => (await q(`SELECT id, name, target, pinned, steps FROM a_funnels ORDER BY id`)) as any[];
const liveFunnels = async () => {
  const res = await data(new Request(`${SITE}/admin/api/data?p=28`, { headers: { cookie: team } }), env);
  assert.equal(res.status, 200);
  return (await res.json()).traffic.funnels as any[];
};

before(async () => {
  ({ q } = await newDb());
  await insertAll(q, history());
  env = makeEnv(q, { ANALYTICS_ALLOWLIST: ALLOW });
  team = await signIn(env, EDITOR);
  client = await signIn(env, 'person@sample.test');
});

test('the edit rule: everyone who can sign in, in one place', () => {
  for (const ok of [EDITOR, 'person@sample.test', 'someone@team.sample.test']) assert.equal(canEditFunnels(ok), true, ok);
  assert.equal(canEditFunnels(''), false);
});

test('/me says whether the signed-in person can edit funnels', async () => {
  const ask = async (cookie: string) => (await me(new Request(`${SITE}/admin/api/me`, { headers: { cookie } }), env)).json();
  assert.equal((await ask(team)).canEditFunnels, true);
  assert.equal((await ask(client)).canEditFunnels, true);
});

test('only signed-in people on the same site can write, with JSON bodies', async () => {
  assert.equal((await call({ cookie: 'a_session=nope', body: VALID })).status, 401);
  // A client address writes too: the client has the same access as the team.
  const mine = await call({ cookie: client, body: { ...VALID, name: 'Client funnel' } });
  assert.equal(mine.status, 201);
  const made = (await mine.json()).funnel;
  assert.equal((await call({ method: 'PUT', cookie: client, qs: `?id=${made.id}`, body: { ...VALID, name: 'Client funnel, edited' } })).status, 200);
  assert.equal((await call({ method: 'DELETE', cookie: client, qs: `?id=${made.id}` })).status, 200);
  assert.equal((await call({ origin: 'https://evil.example', body: VALID })).status, 403);
  assert.equal((await call({ type: 'text/plain', body: VALID })).status, 415);
  assert.equal((await call({ type: 'application/x-www-form-urlencoded', body: 'name=x' })).status, 415);
  assert.equal((await call({ body: JSON.stringify({ ...VALID, pad: 'x'.repeat(9000) }) })).status, 413);
  assert.equal((await call({ body: '{not json' })).status, 400);
  assert.equal((await call({ method: 'GET' })).status, 405);
  for (const qs of ['', '?id=', '?id=bad%20id', `?id=${'x'.repeat(41)}`]) assert.equal((await call({ method: 'PUT', body: VALID, qs })).status, 400, qs);
  const rows = await saved();
  assert.equal(rows.length, 1, 'nothing was written');
  assert.equal(rows[0].id, 'default');
});

test('validation refuses bad funnels in plain words and names the field', async () => {
  const step = (s: object) => ({ ...VALID, steps: [{ kind: 'page', value: '*' }, s] });
  const cases: Array<[unknown, string]> = [
    [[], 'name'],
    [{ ...VALID, name: '' }, 'name'],
    [{ ...VALID, name: '   ' }, 'name'],
    [{ ...VALID, name: 'x'.repeat(81) }, 'name'],
    [{ ...VALID, name: 'bad\u0007name' }, 'name'],
    [{ ...VALID, name: 7 }, 'name'],
    [{ ...VALID, target: 0 }, 'target'],
    [{ ...VALID, target: 0.01 }, 'target'],
    [{ ...VALID, target: 101 }, 'target'],
    [{ ...VALID, target: '3' }, 'target'],
    [{ ...VALID, target: null }, 'target'],
    [{ ...VALID, steps: undefined }, 'steps'],
    [{ ...VALID, steps: [{ kind: 'page', value: '*' }] }, 'steps'],
    [{ ...VALID, steps: Array.from({ length: 7 }, (_, i) => ({ kind: 'page', value: '/p' + i })) }, 'steps'],
    [step({ kind: 'page', value: '*' }), 'steps.1.value'],
    [step({ kind: 'page', value: 'contact' }), 'steps.1.value'],
    [step({ kind: 'page', value: '' }), 'steps.1.value'],
    [step({ kind: 'page', value: '/a b' }), 'steps.1.value'],
    [step({ kind: 'page', value: '/a?x=1' }), 'steps.1.value'],
    [step({ kind: 'page', value: '/a#top' }), 'steps.1.value'],
    [step({ kind: 'page', value: '/' + 'x'.repeat(300) }), 'steps.1.value'],
    [step({ kind: 'page', value: '/a', match: 'contains' }), 'steps.1.match'],
    [step({ kind: 'event', value: 'drop table' }), 'steps.1.value'],
    [step({ kind: 'event', value: 'lead_form_submitted', tgt: 0 }), 'steps.1.tgt'],
    [step({ kind: 'event', value: 'lead_form_submitted', tgt: 101 }), 'steps.1.tgt'],
    [step({ kind: 'event', value: 'lead_form_submitted', tgt: 12.5 }), 'steps.1.tgt'],
    [step({ kind: 'event', value: 'lead_form_submitted', tgt: '30' }), 'steps.1.tgt'],
    [step({ kind: 'sql', value: '/a' }), 'steps.1.kind'],
    [{ ...VALID, steps: [{ kind: 'page', value: '/a' }, { kind: 'page', value: '/a', match: 'is' }] }, 'steps.1.value'],
    [{ ...VALID, steps: [{ kind: 'page', value: '*' }, null] }, 'steps.1.value']
  ];
  for (const [body, field] of cases) {
    const res = await call({ body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 120));
    const b = await res.json();
    assert.equal(b.ok, false);
    assert.equal(b.field, field, JSON.stringify(body).slice(0, 120));
    assert.ok(typeof b.message === 'string' && b.message.length > 5 && !/[\u2013\u2014]/.test(b.message), b.message);
  }
  assert.equal((await saved()).length, 1, 'nothing was written');
});

test('checkFunnel cleans what it keeps', () => {
  const r = checkFunnel({ name: '  Visit   to quote ', target: 3.04, steps: [{ kind: 'page', value: ' * ', tgt: 50 }, { kind: 'page', value: '/quote', match: 'starts', tgt: 30, extra: 1 }, { kind: 'event', value: 'any_lead', tgt: null }] });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.value.name, 'Visit to quote');
  assert.equal(r.value.target, 3);
  assert.deepEqual(r.value.steps, [{ kind: 'page', value: '*', match: 'is' }, { kind: 'page', value: '/quote', match: 'starts', tgt: 30 }, { kind: 'event', value: 'any_lead' }]);
});

test('create, edit and delete, as seen by /admin/api/data', async () => {
  const res = await call({ body: VALID });
  assert.equal(res.status, 201);
  const made = (await res.json()).funnel;
  assert.match(made.id, /^f[0-9a-z]+$/);
  assert.equal(made.pinned, false, 'the default stays pinned');
  assert.deepEqual([made.name, made.target, made.stepDefs.length], ['Pricing to call', 2.5, 3]);

  let list = await liveFunnels();
  assert.deepEqual(list.map(f => f.id), ['default', made.id], 'pinned first, then oldest first');
  const f = list[1];
  assert.deepEqual(f.steps.map((s: any) => s[0]), ['Visited the site', 'Viewed /pricing', 'Tapped the phone number']);
  assert.equal(f.steps[1][2], 40, 'the step target override comes back');
  assert.equal(f.steps[0][1], list[0].steps[0][1], 'step 1 is every visitor');
  assert.ok(f.steps.every((s: any, i: number) => !i || s[1] <= f.steps[i - 1][1]));
  assert.deepEqual(f.stepDefs, [{ kind: 'page', value: '*', match: 'is' }, { kind: 'page', value: '/pricing', match: 'is', tgt: 40 }, { kind: 'event', value: 'lead_phone_clicked' }]);
  assert.ok(list[0].stepDefs.length === 3, 'the default funnel carries its definition too');

  // Names are unique, ignoring case.
  assert.equal((await call({ body: { ...VALID, name: 'pricing TO call' } })).status, 409);
  assert.equal((await call({ method: 'PUT', qs: '?id=default', body: { ...VALID, name: 'Pricing to call' } })).status, 409);

  // Edit: same name is fine, steps and target change, pinned is kept.
  const edit = { name: 'Pricing to call', target: 4, steps: [{ kind: 'page', value: '/pricing', match: 'starts' }, { kind: 'event', value: 'any_lead', tgt: 12 }] };
  const up = await call({ method: 'PUT', qs: `?id=${made.id}`, body: edit });
  assert.equal(up.status, 200);
  assert.deepEqual((await up.json()).funnel.stepDefs, [{ kind: 'page', value: '/pricing', match: 'starts' }, { kind: 'event', value: 'any_lead', tgt: 12 }]);
  list = await liveFunnels();
  assert.deepEqual(list[1].steps.map((s: any) => s[0]), ['Viewed /pricing pages', 'Became a lead (any kind)']);
  assert.equal(list[1].target, 4);
  assert.equal((await call({ method: 'PUT', qs: '?id=fnothere', body: edit })).status, 404);

  // Delete the pinned default: the oldest left takes the pin.
  assert.equal((await call({ method: 'DELETE', qs: '?id=default' })).status, 200);
  list = await liveFunnels();
  assert.deepEqual(list.map(x => [x.id, x.pinned]), [[made.id, true]]);
  assert.equal((await call({ method: 'DELETE', qs: '?id=default' })).status, 404);
  assert.equal((await call({ method: 'DELETE', qs: `?id=${made.id}` })).status, 200);
  assert.deepEqual(await liveFunnels(), []);

  // With no funnels left, the next one made is pinned.
  const again = await call({ body: VALID });
  assert.equal((await again.json()).funnel.pinned, true);
});

test('values are stored as given, never run as SQL, and a site keeps at most the limit', async () => {
  const name = `x'); DROP TABLE a_funnels; --`;
  const res = await call({ body: { ...VALID, name, steps: [{ kind: 'page', value: "/a'b" }, { kind: 'page', value: '/c', match: 'starts' }] } });
  assert.equal(res.status, 201);
  const list = await liveFunnels();
  const f = list.find(x => x.name === name);
  assert.ok(f, 'the odd name round trips');
  assert.equal(f.stepDefs[0].value, "/a'b");
  let n = (await saved()).length;
  while (n < MAX_FUNNELS) { assert.equal((await call({ body: { ...VALID, name: `Funnel ${n}` } })).status, 201); n++; }
  const full = await call({ body: { ...VALID, name: 'One too many' } });
  assert.equal(full.status, 409);
  assert.match((await full.json()).message, new RegExp(`${MAX_FUNNELS} funnels`));
  assert.equal((await saved()).length, MAX_FUNNELS);
});
