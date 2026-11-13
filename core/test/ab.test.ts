import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { ab, abActive, checkTest, MAX_RUNNING } from '../server/ab.ts';
import { canEditAbTests } from '../server/permissions.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

let q: Query, env: Env, cookie: string;
const clock: Clock = { now: new Date(NOW) };

type Init = { method?: string; body?: unknown; cookie?: string | null; origin?: string | null; type?: string; qs?: string; e?: Env };
function call({ method = 'GET', body, cookie: c = cookie, origin = SITE, type = 'application/json', qs = '', e = env }: Init = {}) {
  const headers: Record<string, string> = { 'content-type': type };
  if (c) headers.cookie = c;
  if (origin) headers.origin = origin;
  return ab(new Request(`${SITE}/admin/api/ab${qs}`, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }), e);
}
const active = (e = env) => abActive(new Request(`${SITE}/admin/api/ab/active`), e);

const VALID = { name: 'Pricing headline', controlPath: '/pricing', variants: [{ label: 'Original' }, { label: 'Shorter headline', path: '/pricing-b' }] };
async function create(body: unknown = VALID) {
  const res = await call({ method: 'POST', body });
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  return (await res.json()).test;
}
const act = (id: string, action: string, body?: unknown) => call({ method: 'POST', qs: `?id=${id}&action=${action}`, body: body ?? {} });

before(async () => {
  ({ q } = await newDb());
  env = makeEnv(q, { ANALYTICS_LEAD_KINDS: 'form,email' }, clock);
  cookie = await signIn(env, 'person@sample.test');
});
beforeEach(async () => {
  clock.now = new Date(NOW);
  await q(`DELETE FROM a_ab_tests`);
  await q(`DELETE FROM a_events`);
  await q(`DELETE FROM a_lead_removals`);
});

test('the edit rule: everyone who can sign in', () => {
  assert.equal(canEditAbTests('person@sample.test'), true);
  assert.equal(canEditAbTests('  '), false);
});

test('signed out is 401 on every route but ab/active', async () => {
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
    const res = await call({ method, cookie: null, body: method === 'GET' || method === 'DELETE' ? undefined : VALID, qs: method === 'POST' ? '' : '?id=abcdefghij' });
    assert.equal(res.status, 401, method);
  }
  assert.equal((await active()).status, 200);
});

test('every write from another site is 403, and nothing is written', async () => {
  const t = await create();
  const cases: Init[] = [
    { method: 'POST', body: VALID },
    { method: 'PUT', qs: `?id=${t.id}`, body: VALID },
    { method: 'DELETE', qs: `?id=${t.id}` },
    { method: 'POST', qs: `?id=${t.id}&action=start`, body: {} }
  ];
  for (const c of cases) {
    assert.equal((await call({ ...c, origin: 'https://evil.example' })).status, 403, c.method);
    assert.equal((await call({ ...c, origin: 'null' })).status, 403, c.method);
  }
  const rows = await q(`SELECT status FROM a_ab_tests`);
  assert.deepEqual(rows.map(r => r.status), ['draft']);
});

test('415 for a body that is not JSON, 413 for a big one, 400 for bad JSON, 405 for other methods', async () => {
  assert.equal((await call({ method: 'POST', type: 'text/plain', body: VALID })).status, 415);
  assert.equal((await call({ method: 'POST', body: JSON.stringify({ ...VALID, pad: 'x'.repeat(9000) }) })).status, 413);
  assert.equal((await call({ method: 'POST', body: '{nope' })).status, 400);
  assert.equal((await call({ method: 'PATCH' })).status, 405);
  assert.equal((await q(`SELECT 1 FROM a_ab_tests`)).length, 0);
});

test('create: a draft with keys a, b, ids of 10 base36 characters, 50/50 by default', async () => {
  const t = await create();
  assert.match(t.id, /^[a-z0-9]{10}$/);
  assert.equal(t.status, 'draft');
  assert.equal(t.goal, 'leads');
  assert.equal(t.controlPath, '/pricing');
  assert.deepEqual(t.variants, [
    { key: 'a', label: 'Original', path: '/pricing', weight: 50 },
    { key: 'b', label: 'Shorter headline', path: '/pricing-b', weight: 50 }
  ]);
  assert.equal(t.createdBy, 'person@sample.test');
  assert.equal(t.startedAt, null); assert.equal(t.stoppedAt, null); assert.equal(t.winner, null);
  assert.equal(t.createdAt, NOW.toISOString());
  const three = checkTest({ name: 'x', controlPath: '/', variants: [{}, { path: '/b' }, { path: '/c' }] });
  assert.ok(three.ok);
  if (three.ok) assert.deepEqual(three.value.variants.map(v => [v.key, v.label, v.weight]), [['a', 'Original', 34], ['b', 'Variant B', 33], ['c', 'Variant C', 33]]);
  const trailing = checkTest({ name: 'x', controlPath: '/pricing/', variants: [{ weight: 30 }, { path: '/pricing-b/', weight: 70 }] });
  assert.ok(trailing.ok);
  if (trailing.ok) { assert.equal(trailing.value.controlPath, '/pricing'); assert.equal(trailing.value.variants[1]!.path, '/pricing-b'); }
});

test('validation: names, paths, weights, variant count, reserved and duplicate paths', () => {
  const v = (variants: unknown[], over: object = {}) => ({ ...VALID, variants, ...over });
  const cases: Array<[unknown, string]> = [
    [null, 'name'],
    [{ ...VALID, name: '' }, 'name'],
    [{ ...VALID, name: 'x'.repeat(81) }, 'name'],
    [{ ...VALID, controlPath: '' }, 'controlPath'],
    [{ ...VALID, controlPath: 'pricing' }, 'controlPath'],
    [{ ...VALID, controlPath: '/pricing?x=1' }, 'controlPath'],
    [{ ...VALID, controlPath: '/pricing#top' }, 'controlPath'],
    [{ ...VALID, controlPath: '/admin' }, 'controlPath'],
    [{ ...VALID, controlPath: '/admin/heatmaps' }, 'controlPath'],
    [{ ...VALID, controlPath: '/api/a/collect' }, 'controlPath'],
    [{ ...VALID, controlPath: '/_next/x' }, 'controlPath'],
    [{ ...VALID, controlPath: '/guide.pdf' }, 'controlPath'],
    [{ ...VALID, controlPath: '//evil.example' }, 'controlPath'],
    [v('nope' as unknown as unknown[]), 'variants'],
    [v([{}]), 'variants'],
    [v([{}, { path: '/b' }, { path: '/c' }, { path: '/d' }]), 'variants'],
    [v([{}, {}]), 'variants.1.path'],
    [v([{}, { path: '/api/b' }]), 'variants.1.path'],
    [v([{}, { path: '/admin/b' }]), 'variants.1.path'],
    [v([{}, { path: '/b?x=1' }]), 'variants.1.path'],
    [v([{}, { path: '/pricing' }]), 'variants.1.path'],
    [v([{}, { path: '/pricing/' }]), 'variants.1.path'],
    [v([{}, { path: '/b' }, { path: '/b' }]), 'variants.2.path'],
    [v([{ path: '/other' }, { path: '/b' }]), 'variants.0.path'],
    [v([{ weight: 60 }, { path: '/b', weight: 30 }]), 'variants'],
    [v([{ weight: 50 }, { path: '/b' }]), 'variants.1.weight'],
    [v([{ weight: 0 }, { path: '/b', weight: 100 }]), 'variants.0.weight'],
    [v([{ weight: 50.5 }, { path: '/b', weight: 49.5 }]), 'variants.0.weight'],
    [v([{ weight: '50' }, { path: '/b', weight: 50 }]), 'variants.0.weight'],
    [v([{ label: 'x'.repeat(41) }, { path: '/b' }]), 'variants.0.label']
  ];
  for (const [body, field] of cases) {
    const r = checkTest(body);
    assert.equal(r.ok, false, JSON.stringify(body));
    if (!r.ok) { assert.equal(r.field, field, JSON.stringify(body)); assert.ok(r.message.length > 5); assert.doesNotMatch(r.message, /[\u2013\u2014]/); }
  }
});

test('a bad body answers 400 with message and field', async () => {
  const res = await call({ method: 'POST', body: { ...VALID, controlPath: '/admin' } });
  assert.equal(res.status, 400);
  const j = await res.json();
  assert.equal(j.ok, false); assert.equal(j.field, 'controlPath'); assert.equal(typeof j.message, 'string');
});

test('lifecycle: edit and delete only a draft; start, stop, restart, declare a winner', async () => {
  const t = await create();
  const edited = await call({ method: 'PUT', qs: `?id=${t.id}`, body: { ...VALID, name: 'Renamed' } });
  assert.equal(edited.status, 200);
  assert.equal((await edited.json()).test.name, 'Renamed');
  // Winner needs running or stopped.
  assert.equal((await act(t.id, 'winner', { key: 'b' })).status, 409);
  assert.equal((await act(t.id, 'stop')).status, 409);

  clock.now = new Date(NOW.getTime() - 3_600_000);
  const started = await act(t.id, 'start');
  assert.equal(started.status, 200);
  const s = (await started.json()).test;
  assert.equal(s.status, 'running'); assert.equal(s.startedAt, clock.now.toISOString()); assert.equal(s.stoppedAt, null);
  assert.equal((await act(t.id, 'start')).status, 409, 'already running');
  assert.equal((await call({ method: 'PUT', qs: `?id=${t.id}`, body: VALID })).status, 409, 'edit only a draft');
  assert.equal((await call({ method: 'DELETE', qs: `?id=${t.id}` })).status, 409, 'delete only a draft');

  clock.now = new Date(NOW);
  const stopped = (await (await act(t.id, 'stop')).json()).test;
  assert.equal(stopped.status, 'stopped'); assert.equal(stopped.stoppedAt, NOW.toISOString());
  // A restart opens a new run window.
  clock.now = new Date(NOW.getTime() + 60_000);
  const again = (await (await act(t.id, 'start')).json()).test;
  assert.equal(again.startedAt, clock.now.toISOString()); assert.equal(again.stoppedAt, null);

  assert.equal((await act(t.id, 'winner', { key: 'z' })).status, 400);
  assert.equal((await act(t.id, 'winner', {})).status, 400);
  const won = await act(t.id, 'winner', { key: 'b' });
  assert.equal(won.status, 200);
  const w = (await won.json()).test;
  assert.equal(w.status, 'won'); assert.equal(w.winner, 'b'); assert.equal(w.stoppedAt, clock.now.toISOString());
  assert.equal((await act(t.id, 'start')).status, 409, 'a decided test does not restart');
  assert.equal((await act(t.id, 'nope')).status, 400);

  const draft = await create({ ...VALID, controlPath: '/about', variants: [{}, { path: '/about-b' }] });
  assert.equal((await call({ method: 'DELETE', qs: `?id=${draft.id}` })).status, 200);
  assert.equal((await call({ method: 'DELETE', qs: `?id=${draft.id}` })).status, 404);
  assert.equal((await act('zzzzzzzzzz', 'start')).status, 404);
  assert.equal((await call({ qs: '?id=zzzzzzzzzz' })).status, 404);
  assert.equal((await call({ qs: '?id=BAD%20ID' })).status, 400);
});

test('409: a second running test on one page, and more than 5 running', async () => {
  const one = await create();
  const two = await create({ ...VALID, name: 'Other idea', variants: [{}, { path: '/pricing-c' }] });
  assert.equal((await act(one.id, 'start')).status, 200);
  const clash = await act(two.id, 'start');
  assert.equal(clash.status, 409);
  assert.match((await clash.json()).message, /already running on \/pricing/);
  // The unique index catches a race the check missed.
  await q(`UPDATE a_ab_tests SET status = 'stopped' WHERE id = $1`, [one.id]);
  await q(`UPDATE a_ab_tests SET status = 'running' WHERE id = $1`, [one.id]);
  await assert.rejects(q(`UPDATE a_ab_tests SET status = 'running' WHERE id = $1`, [two.id]), /unique|duplicate/i);

  for (let i = 0; i < MAX_RUNNING - 1; i++) {
    const t = await create({ ...VALID, controlPath: `/p${i}`, variants: [{}, { path: `/p${i}-b` }] });
    assert.equal((await act(t.id, 'start')).status, 200, String(i));
  }
  const sixth = await create({ ...VALID, controlPath: '/p9', variants: [{}, { path: '/p9-b' }] });
  const res = await act(sixth.id, 'start');
  assert.equal(res.status, 409);
  assert.match((await res.json()).message, /5 tests are running/);
  const list = await (await call()).json();
  assert.equal(list.maxRunning, 5);
  assert.equal(list.tests.filter((t: any) => t.status === 'running').length, 5);
});

test('ab/active: running tests only, the public shape, cache header, and no names', async () => {
  const draft = await create({ ...VALID, name: 'Secret draft name', controlPath: '/draft', variants: [{}, { path: '/draft-b' }] });
  const run = await create({ ...VALID, name: 'Secret running name', variants: [{ label: 'Secret label', weight: 30 }, { path: '/pricing-b', weight: 70 }] });
  await act(run.id, 'start');
  const res = await active();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');
  const raw = await res.text();
  assert.deepEqual(JSON.parse(raw), { tests: [{ id: run.id, path: '/pricing', variants: [{ key: 'a', path: '/pricing', weight: 30 }, { key: 'b', path: '/pricing-b', weight: 70 }] }] });
  assert.doesNotMatch(raw, /Secret|name|label|leads|visitors/);
  assert.ok(!raw.includes(draft.id));
  assert.equal((await abActive(new Request(`${SITE}/admin/api/ab/active`, { method: 'POST' }), env)).status, 405);
});

// ---------- Results ----------
let evId = 0;
async function ev(ts: Date, visitor: string, type: 'pageview' | 'lead', abv: Record<string, string> | null, o: { env?: string; is_test?: boolean; is_internal?: boolean; kind?: string; target?: string } = {}) {
  const rows = await q(
    `INSERT INTO a_events (ts, env, visitor, session, type, path, lead_kind, lead_target, is_test, is_internal, ab)
     VALUES ($1, $2, $3, $4, $5, '/pricing', $6, $7, $8, $9, $10::jsonb) RETURNING id`,
    [ts.toISOString(), o.env ?? 'production', visitor, 's' + (++evId), type, type === 'lead' ? (o.kind ?? 'form') : null,
      type === 'lead' ? (o.target ?? 'contact') : null, !!o.is_test, !!o.is_internal, abv ? JSON.stringify(abv) : null]
  );
  return rows[0]!.id;
}
const DAY = 86_400_000;

test('results: counted visitors and leads per variant, with test, internal, other env, removed and uncounted kinds left out', async () => {
  const t = await create();
  const start = new Date(NOW.getTime() - 10 * DAY);
  clock.now = start;
  await act(t.id, 'start');
  clock.now = new Date(NOW);
  const id = t.id, A = { [id]: 'a' }, B = { [id]: 'b' };
  const at = (d: number) => new Date(start.getTime() + d * DAY + 3_600_000);

  // Variant a: 4 visitors (one with two pageviews), 1 lead visitor.
  for (const v of ['a1', 'a2', 'a3', 'a4']) await ev(at(0), v, 'pageview', A);
  await ev(at(2), 'a1', 'pageview', A);
  await ev(at(2), 'a1', 'lead', A);
  await ev(at(3), 'a1', 'lead', A); // the same visitor twice counts once
  // Variant b: 3 visitors on day 1, 1 on day 4; 2 lead visitors.
  for (const v of ['b1', 'b2', 'b3']) await ev(at(1), v, 'pageview', B);
  await ev(at(4), 'b4', 'pageview', B);
  await ev(at(1), 'b1', 'lead', B);
  await ev(at(4), 'b4', 'lead', B, { kind: 'email', target: 'hello@sample.test' });
  // Left out of everything:
  await ev(at(1), 'x-test', 'pageview', B, { is_test: true });
  await ev(at(1), 'x-int', 'pageview', B, { is_internal: true });
  await ev(at(1), 'x-int', 'lead', B, { is_internal: true });
  await ev(at(1), 'x-prev', 'pageview', B, { env: 'preview' });
  await ev(new Date(start.getTime() - DAY), 'x-before', 'pageview', B);
  await ev(at(1), 'x-none', 'pageview', null);
  await ev(at(1), 'x-other', 'pageview', { othertest01: 'b' });
  await ev(at(1), 'x-gone', 'pageview', { [id]: 'z' }); // a key that is not a variant
  // Visitors who count but whose leads do not:
  await ev(at(2), 'b2', 'lead', B, { kind: 'call' }); // call is not a counted kind here
  const removed = await ev(at(2), 'b3', 'lead', B);
  await q(`INSERT INTO a_lead_removals (event_id, removed_by) VALUES ($1, 'person@sample.test')`, [removed]);
  await ev(at(2), 'a2', 'lead', A, { kind: 'email', target: '?subject=Share' }); // a share link, not a lead

  const res = await call({ qs: `?id=${id}` });
  assert.equal(res.status, 200);
  const { ok, test: tt, results } = await res.json();
  assert.equal(ok, true);
  assert.equal(tt.id, id);
  const byKey = Object.fromEntries(results.variants.map((v: any) => [v.key, v]));
  assert.equal(byKey.a.visitors, 4); assert.equal(byKey.a.leads, 1); assert.equal(byKey.a.rate, 0.25);
  assert.equal(byKey.b.visitors, 4); assert.equal(byKey.b.leads, 2); assert.equal(byKey.b.rate, 0.5);
  assert.equal(byKey.a.label, 'Original'); assert.equal(byKey.b.path, '/pricing-b');
  assert.equal(byKey.a.lift, null);
  assert.ok(byKey.b.lift.low < byKey.b.lift.mean && byKey.b.lift.mean < byKey.b.lift.high);
  assert.ok(Math.abs(byKey.a.pBest + byKey.b.pBest - 1) < 1e-9);
  assert.ok(byKey.b.pBest > byKey.a.pBest);
  assert.equal(results.days, 10);
  assert.equal(results.verdict.state, 'keep-running');
  assert.deepEqual(results.verdict.missing, ['Original needs 96 more visitors', 'Shorter headline needs 96 more visitors', 'No variant is 95% likely to be best yet']);

  // Daily cumulative series in the site's time zone, from the start day to today.
  assert.equal(results.daily.length, 11);
  assert.equal(results.daily[0].day, '2026-10-11');
  assert.equal(results.daily.at(-1).day, '2026-10-21');
  const d = (day: string) => results.daily.find((x: any) => x.day === day);
  assert.deepEqual(d('2026-10-11'), { day: '2026-10-11', a: { visitors: 4, leads: 0 }, b: { visitors: 0, leads: 0 } });
  assert.deepEqual(d('2026-10-12').b, { visitors: 3, leads: 1 });
  assert.deepEqual(d('2026-10-13').a, { visitors: 4, leads: 1 });
  assert.deepEqual(d('2026-10-15').b, { visitors: 4, leads: 2 });
  assert.deepEqual(results.daily.at(-1), { day: '2026-10-21', a: { visitors: 4, leads: 1 }, b: { visitors: 4, leads: 2 } });

  // ?env=preview counts preview only.
  const prev = await (await call({ qs: `?id=${id}&env=preview` })).json();
  assert.equal(prev.results.variants.find((v: any) => v.key === 'b').visitors, 1);
  assert.equal((await call({ qs: `?id=${id}&env=staging` })).status, 400);

  // Stopping closes the window: later events do not count.
  await act(id, 'stop');
  clock.now = new Date(NOW.getTime() + DAY);
  await ev(new Date(NOW.getTime() + 3_600_000), 'late', 'pageview', B);
  const after = await (await call({ qs: `?id=${id}` })).json();
  assert.equal(after.results.variants.find((v: any) => v.key === 'b').visitors, 4);
  assert.equal(after.results.days, 10);

  // The list carries each test's leader.
  const list = await (await call()).json();
  const row = list.tests.find((x: any) => x.id === id);
  assert.equal(row.leader.key, 'b'); assert.equal(row.leader.label, 'Shorter headline');
  assert.ok(row.leader.pBest > 0.5);
});

test('results: a big clear test is a winner, and a draft has empty results with no leader', async () => {
  const t = await create();
  const start = new Date(NOW.getTime() - 8 * DAY);
  clock.now = start; await act(t.id, 'start'); clock.now = new Date(NOW);
  const params: unknown[] = [], rows: string[] = [];
  const add = (visitor: string, type: string, key: string) => {
    const vals = [new Date(start.getTime() + DAY).toISOString(), 'production', visitor, 's-' + visitor, type, '/pricing', type === 'lead' ? 'form' : null, JSON.stringify({ [t.id]: key })];
    rows.push(`(${vals.map(v => { params.push(v); return `$${params.length}`; }).join(', ')})`);
  };
  for (let i = 0; i < 300; i++) { add(`va${i}`, 'pageview', 'a'); if (i < 15) add(`va${i}`, 'lead', 'a'); }
  for (let i = 0; i < 300; i++) { add(`vb${i}`, 'pageview', 'b'); if (i < 45) add(`vb${i}`, 'lead', 'b'); }
  await q(`INSERT INTO a_events (ts, env, visitor, session, type, path, lead_kind, ab) VALUES ${rows.join(', ')}`, params);
  const { results } = await (await call({ qs: `?id=${t.id}` })).json();
  assert.deepEqual(results.verdict, { state: 'winner', winner: 'b', missing: [] });

  const draft = await create({ ...VALID, controlPath: '/d', variants: [{}, { path: '/d-b' }] });
  const dr = await (await call({ qs: `?id=${draft.id}` })).json();
  assert.equal(dr.results.days, 0);
  assert.deepEqual(dr.results.daily, []);
  assert.ok(dr.results.variants.every((v: any) => v.visitors === 0 && v.leads === 0 && v.rate === 0));
  const list = await (await call()).json();
  assert.equal(list.tests.find((x: any) => x.id === draft.id).leader, null);
});

test('before the migration: 503 in plain words, and ab/active answers no tests with the same caching', async () => {
  const fresh = await newDb();
  const e2 = makeEnv(fresh.q, {}, clock);
  const c2 = await signIn(e2, 'person@sample.test');
  await fresh.q(`DROP TABLE a_ab_tests`);
  const msg = 'A/B tests need the database migration. Run it (INSTALL.md step 3), then reload.';
  for (const init of [{}, { qs: '?id=abcdefghij' }, { method: 'POST', body: VALID }, { method: 'POST', qs: '?id=abcdefghij&action=start', body: {} }, { method: 'PUT', qs: '?id=abcdefghij', body: VALID }, { method: 'DELETE', qs: '?id=abcdefghij' }] as Init[]) {
    const res = await call({ ...init, cookie: c2, e: e2 });
    assert.equal(res.status, 503, JSON.stringify(init));
    assert.deepEqual(await res.json(), { ok: false, message: msg });
  }
  const a = await active(e2);
  assert.equal(a.status, 200);
  assert.equal(a.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');
  assert.deepEqual(await a.json(), { tests: [] });
  // No database set up at all (a site installed before its accounts exist): still no tests, not a 500.
  const bare = await abActive(new Request(`${SITE}/admin/api/ab/active`), { DATABASE_URL: '' } as any);
  assert.equal(bare.status, 200);
  assert.deepEqual(await bare.json(), { tests: [] });

  // The table is there but a_events.ab is not: results answer 503 too.
  const f2 = await newDb();
  const e3 = makeEnv(f2.q, {}, clock);
  const c3 = await signIn(e3, 'person@sample.test');
  const made = await (await call({ method: 'POST', body: VALID, cookie: c3, e: e3 })).json();
  assert.equal((await call({ method: 'POST', qs: `?id=${made.test.id}&action=start`, body: {}, cookie: c3, e: e3 })).status, 200);
  await f2.q(`ALTER TABLE a_events DROP COLUMN ab`);
  const r = await call({ qs: `?id=${made.test.id}`, cookie: c3, e: e3 });
  assert.equal(r.status, 503);
});
