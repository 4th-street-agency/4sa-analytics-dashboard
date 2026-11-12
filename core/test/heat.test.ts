// Heatmaps API: the route's guards (401, 405, 400, 503 before the migration), the page list, click groups, form field
// clicks, the top elements, scroll bands, the window's day bounds, env, device, test and internal traffic left out, and
// the heat-retention job. Nothing reaches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heatDays, heatmaps, heatRetentionJob, RETENTION_BATCH } from '../server/heat.ts';
import { jobIds } from '../server/jobs.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

// NOW is 2026-10-21 noon in Chicago: the default window is Sep 23 to Oct 20 (Chicago days, UTC-5 in October).
const IN = '2026-10-10T17:00:00Z';

interface Click { ts?: string; env?: string; path?: string; device?: string; s?: string; rx?: number | null; ry?: number | null; px?: number; py?: number; h?: number; test?: boolean; internal?: boolean; n?: number }
async function clicks(q: Query, list: Click[]) {
  for (const c of list) {
    for (let i = 0; i < (c.n ?? 1); i++) {
      await q(`INSERT INTO a_heat_clicks (ts, env, path, device, selector, rx, ry, px, py, doc_h, is_test, is_internal)
        VALUES ($1::timestamptz, $2::text, $3::text, $4::text, $5::text, $6::real, $7::real, $8::real, $9::int, $10::int, $11::bool, $12::bool)`,
        [c.ts ?? IN, c.env ?? 'production', c.path ?? '/', c.device ?? 'desktop', c.s ?? 'main', c.rx === undefined ? 0.5 : c.rx, c.ry === undefined ? 0.5 : c.ry,
          c.px ?? 0.5, c.py ?? 100, c.h ?? 2000, !!c.test, !!c.internal]);
    }
  }
}
let pvn = 0;
interface Scroll { ts?: string; env?: string; path?: string; device?: string; depth: number; test?: boolean; internal?: boolean }
async function scrolls(q: Query, list: Scroll[]) {
  for (const s of list) {
    await q(`INSERT INTO a_heat_scroll (env, pv, ts, path, device, depth, is_test, is_internal) VALUES ($1::text, $2::text, $3::timestamptz, $4::text, $5::text, $6::int, $7::bool, $8::bool)`,
      [s.env ?? 'production', `pv${++pvn}`, s.ts ?? IN, s.path ?? '/', s.device ?? 'desktop', s.depth, !!s.test, !!s.internal]);
  }
}

async function setup(over: Partial<Env> = {}) {
  const { q } = await newDb();
  const env = makeEnv(q, over);
  const cookie = await signIn(env);
  const call = async (query = '', method = 'GET', withCookie = true) => {
    const headers: Record<string, string> = { origin: SITE };
    if (withCookie) headers.cookie = cookie;
    const res = await heatmaps(new Request(`${SITE}/admin/api/heatmaps${query}`, { method, headers }), env);
    const raw = await res.text();
    let body: any = raw;
    try { body = JSON.parse(raw); } catch { /* plain text */ }
    return { status: res.status, body };
  };
  return { q, env, call };
}

test('signed out is 401, a method other than GET is 405', async () => {
  const { call } = await setup();
  const out = await call('', 'GET', false);
  assert.equal(out.status, 401);
  assert.equal(out.body.signedIn, false);
  const post = await call('', 'POST');
  assert.equal(post.status, 405);
  assert.equal(post.body, 'Use GET.');
});

test('a bad device, env, window or path is 400', async () => {
  const { call } = await setup();
  for (const qs of ['?device=watch', '?env=staging', '?p=0', '?from=2026-10-01', '?from=2026-10-10&to=2026-10-01', '?path=services', '?path=' + encodeURIComponent('https://sample.test/x')]) {
    const r = await call(qs);
    assert.equal(r.status, 400, qs);
    assert.equal(r.body.ok, false, qs);
    assert.ok(typeof r.body.message === 'string' && r.body.message.length > 0, qs);
  }
});

test('before the migration the route answers 503 with the plain fix, never 500', async () => {
  const { q, call } = await setup();
  await q('DROP TABLE a_heat_clicks');
  await q('DROP TABLE a_heat_scroll');
  const r = await call();
  assert.equal(r.status, 503);
  assert.deepEqual(r.body, { ok: false, message: 'Heatmaps need the database migration. Run it (INSTALL.md step 3), then reload.' });
});

test('a missing column (42703) is also 503', async () => {
  const { q, call } = await setup();
  await q('ALTER TABLE a_heat_clicks DROP COLUMN is_internal');
  const r = await call();
  assert.equal(r.status, 503);
  assert.equal(r.body.ok, false);
});

test('no clicks at all: path is null, everything is empty, scroll has zero shares', async () => {
  const { call } = await setup();
  const r = await call();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    ok: true, from: '2026-09-23', to: '2026-10-20', device: 'desktop', pages: [], path: null, total: 0, fallback: 0, fields: 0, clicks: [], elements: [],
    scroll: { views: 0, bands: [25, 50, 75, 100].map(pct => ({ pct, reached: 0, share: 0 })) }, retentionDays: 90
  });
});

test('pages order by clicks then path; the path defaults to the first; clicks group by selector and rounded place', async () => {
  const { q, call } = await setup();
  await clicks(q, [
    { path: '/services', s: '#cta', rx: 0.501, ry: 0.249, px: 0.4, py: 300, n: 3 },
    { path: '/services', s: '#cta', rx: 0.499, ry: 0.251, px: 0.6, py: 320 },
    { path: '/services', s: 'nav > a:nth-of-type(2)', rx: 0.1, ry: 0.9, n: 2 },
    { path: '/services', s: '#email', rx: null, ry: null, px: 0.333, py: 401 },
    { path: '/services', s: '#email', rx: null, ry: null, px: 0.331, py: 404 },
    { path: '/services', s: '#email', rx: null, ry: null, px: 0.331, py: 520 },
    { path: '/about', s: 'main', n: 2 },
    { path: '/pricing', s: 'main', n: 2 },
    { path: '/', s: 'main', n: 1 }
  ]);
  const r = await call();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.pages, [{ path: '/services', clicks: 9 }, { path: '/about', clicks: 2 }, { path: '/pricing', clicks: 2 }, { path: '/', clicks: 1 }]);
  assert.equal(r.body.path, '/services');
  assert.equal(r.body.total, 9);
  assert.equal(r.body.fields, 3);
  assert.equal(r.body.fallback, 0);
  const cta = r.body.clicks.find((c: any) => c.s === '#cta');
  assert.deepEqual(cta, { s: '#cta', rx: 0.5, ry: 0.25, x: 0.45, y: 305, h: 2000, n: 4 }, 'four clicks round to one place; x, y and h are their averages');
  const fields = r.body.clicks.filter((c: any) => c.s === '#email');
  assert.deepEqual(fields.map((c: any) => [c.rx, c.ry, c.x, c.y, c.n]), [[null, null, 0.33, 400, 2], [null, null, 0.33, 520, 1]], 'field clicks group by x to 2 places and y to 10 px');
  assert.deepEqual(r.body.clicks.map((c: any) => c.n), [4, 2, 2, 1], 'most clicked first');
  assert.deepEqual(r.body.elements, [
    { s: '#cta', count: 4, share: 0.444 }, { s: '#email', count: 3, share: 0.333 }, { s: 'nav > a:nth-of-type(2)', count: 2, share: 0.222 }
  ]);
});

test('an asked path is cleaned: query, fragment and trailing slash go', async () => {
  const { q, call } = await setup();
  await clicks(q, [{ path: '/services', n: 2 }, { path: '/', n: 5 }]);
  const r = await call('?path=' + encodeURIComponent('/services/?utm=x#top'));
  assert.equal(r.status, 200);
  assert.equal(r.body.path, '/services');
  assert.equal(r.body.total, 2);
  const root = await call('?path=/');
  assert.equal(root.body.path, '/');
  assert.equal(root.body.total, 5);
  const none = await call('?path=/nothing-here');
  assert.equal(none.body.path, '/nothing-here', 'an asked path with no clicks stays');
  assert.equal(none.body.total, 0);
});

test('device, env, test and internal rows are kept apart', async () => {
  const { q, call } = await setup();
  await clicks(q, [
    { s: 'a', n: 3 },
    { s: 'b', device: 'mobile', n: 2 },
    { s: 'c', device: 'tablet', n: 1 },
    { s: 'd', env: 'preview', n: 4 },
    { s: 'e', test: true, n: 5 },
    { s: 'f', internal: true, n: 6 }
  ]);
  await scrolls(q, [{ depth: 50 }, { depth: 80, device: 'mobile' }, { depth: 80, env: 'preview' }, { depth: 90, test: true }, { depth: 90, internal: true }]);
  const desk = await call();
  assert.equal(desk.body.device, 'desktop');
  assert.deepEqual(desk.body.elements.map((e: any) => e.s), ['a']);
  assert.equal(desk.body.total, 3);
  assert.equal(desk.body.scroll.views, 1);
  assert.deepEqual(desk.body.pages, [{ path: '/', clicks: 6 }], 'the page list counts every device, production only, not test or internal');
  const mob = await call('?device=mobile');
  assert.deepEqual([mob.body.device, mob.body.total, mob.body.elements[0].s, mob.body.scroll.views], ['mobile', 2, 'b', 1]);
  const tab = await call('?device=tablet');
  assert.deepEqual([tab.body.total, tab.body.scroll.views], [1, 0]);
  const prev = await call('?env=preview');
  assert.deepEqual([prev.body.total, prev.body.elements[0].s, prev.body.scroll.views], [4, 'd', 1]);
});

test('the window counts whole days in the site time zone', async () => {
  const { q, call } = await setup();
  await clicks(q, [
    { s: 'first', ts: '2026-09-23T05:00:00Z' },   // Sep 23 00:00 Chicago: in
    { s: 'before', ts: '2026-09-23T04:59:59Z' },  // Sep 22: out
    { s: 'last', ts: '2026-10-21T04:59:59Z' },    // Oct 20 23:59:59 Chicago: in
    { s: 'today', ts: '2026-10-21T05:00:00Z' }    // Oct 21, today: out
  ]);
  const r = await call();
  assert.deepEqual(r.body.elements.map((e: any) => e.s).sort(), ['first', 'last']);
  const one = await call('?from=2026-10-20&to=2026-10-20');
  assert.deepEqual([one.body.from, one.body.to], ['2026-10-20', '2026-10-20']);
  assert.deepEqual(one.body.elements.map((e: any) => e.s), ['last']);
});

test('scroll bands: depths 10, 30, 60 and 100 reach 25% 3 of 4, 50% 2 of 4, 75% 1 of 4, 100% 1 of 4', async () => {
  const { q, call } = await setup();
  await clicks(q, [{ path: '/services' }]);
  await scrolls(q, [10, 30, 60, 100].map(depth => ({ path: '/services', depth })));
  await scrolls(q, [{ path: '/about', depth: 100 }]);
  const r = await call();
  assert.equal(r.body.path, '/services');
  assert.deepEqual(r.body.scroll, { views: 4, bands: [
    { pct: 25, reached: 3, share: 0.75 }, { pct: 50, reached: 2, share: 0.5 }, { pct: 75, reached: 1, share: 0.25 }, { pct: 100, reached: 1, share: 0.25 }
  ] });
});

test('the click list stops at 3000 groups', async () => {
  const { q, call } = await setup();
  await q(`INSERT INTO a_heat_clicks (ts, env, path, device, selector, rx, ry, px, py, doc_h)
    SELECT $1::timestamptz, 'production', '/', 'desktop', 'el' || g, 0.5, 0.5, 0.5, 10, 100 FROM generate_series(1, 3100) g`, [IN]);
  const r = await call();
  assert.equal(r.body.total, 3100);
  assert.equal(r.body.clicks.length, 3000);
  assert.equal(r.body.elements.length, 20);
});

test('heatDays reads ANALYTICS_HEAT_DAYS as a whole number from 1 to 365, else 90', () => {
  const at = (v: unknown) => heatDays({ ANALYTICS_HEAT_DAYS: v } as Env);
  assert.equal(heatDays({} as Env), 90);
  assert.equal(at('30'), 30);
  assert.equal(at(' 365 '), 365);
  assert.equal(at('1'), 1);
  for (const bad of ['0', '366', '2.5', 'ninety', '', '-5']) assert.equal(at(bad), 90, bad);
});

test('retentionDays in the answer follows ANALYTICS_HEAT_DAYS', async () => {
  const { call } = await setup({ ANALYTICS_HEAT_DAYS: '30' });
  assert.equal((await call()).body.retentionDays, 30);
});

test('heat-retention is registered and deletes rows older than ANALYTICS_HEAT_DAYS from both tables, in batches', async () => {
  assert.ok(jobIds().includes('heat-retention'));
  assert.equal(heatRetentionJob.every, 'daily');
  assert.equal(heatRetentionJob.enabled({} as Env), true);
  const { q, env } = await setup({ ANALYTICS_HEAT_DAYS: '30' });
  const old = '2026-09-01T12:00:00Z', fresh = '2026-10-01T12:00:00Z'; // 50 and 20 days before NOW
  const n = RETENTION_BATCH + 7;
  await q(`INSERT INTO a_heat_clicks (ts, env, path, device, selector) SELECT $1::timestamptz, 'production', '/', 'desktop', 'x' FROM generate_series(1, ${n})`, [old]);
  await clicks(q, [{ ts: fresh, n: 3 }]);
  await scrolls(q, [{ ts: old, depth: 10 }, { ts: old, depth: 20 }, { ts: fresh, depth: 30 }]);
  const req = new Request(`${SITE}/admin/api/cron`);
  const r = await heatRetentionJob.run({ q, env, request: req, deadline: Date.now() + 60_000 });
  assert.equal(r.more, false);
  assert.match(String(r.note), new RegExp(`${n} clicks and 2 scroll rows older than 30 days`));
  assert.deepEqual((await q('SELECT count(*)::int AS n FROM a_heat_clicks'))[0], { n: 3 });
  assert.deepEqual((await q('SELECT count(*)::int AS n FROM a_heat_scroll'))[0], { n: 1 });
});

test('heat-retention stops at the deadline and says more', async () => {
  const { q, env } = await setup();
  const old = '2026-06-01T12:00:00Z'; // older than 90 days
  await q(`INSERT INTO a_heat_clicks (ts, env, path, device, selector) SELECT $1::timestamptz, 'production', '/', 'desktop', 'x' FROM generate_series(1, ${RETENTION_BATCH + 10})`, [old]);
  await scrolls(q, [{ ts: old, depth: 10 }]);
  const r = await heatRetentionJob.run({ q, env, request: new Request(`${SITE}/admin/api/cron`), deadline: Date.now() - 1 });
  assert.equal(r.more, true);
  assert.deepEqual((await q('SELECT count(*)::int AS n FROM a_heat_clicks'))[0], { n: 10 }, 'one batch ran');
  const again = await heatRetentionJob.run({ q, env, request: new Request(`${SITE}/admin/api/cron`), deadline: Date.now() + 60_000 });
  assert.equal(again.more, false);
  assert.deepEqual((await q('SELECT count(*)::int AS n FROM a_heat_clicks'))[0], { n: 0 });
  assert.deepEqual((await q('SELECT count(*)::int AS n FROM a_heat_scroll'))[0], { n: 0 });
});

test('heat-retention before the migration does nothing and says why', async () => {
  const { q, env } = await setup();
  await q('DROP TABLE a_heat_clicks');
  await q('DROP TABLE a_heat_scroll');
  const r = await heatRetentionJob.run({ q, env, request: new Request(`${SITE}/admin/api/cron`), deadline: Date.now() + 60_000 });
  assert.equal(r.more, false);
  assert.match(String(r.note), /migration/);
});
