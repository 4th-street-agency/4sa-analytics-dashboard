import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { collect } from '../server/collect.ts';
import { cmp, data, pts, SMALL } from '../server/data.ts';
import { status } from '../server/status.ts';
import type { Env, Query } from '../server/shared.ts';
import { beacon, chicagoDay, history, id, insertAll, makeEnv, newDb, NOW, signIn, SITE, UA, type SeedEvent } from './helpers.ts';

type D = any;
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const col = (rows: any[][], i: number) => sum(rows.map(r => r[i] as number));

let q: Query, env: Env, cookie: string, seed: SeedEvent[];
const get = async (qs: string, c = cookie, e = env): Promise<D> => {
  const res = await data(new Request(`${SITE}/admin/api/data${qs}`, { headers: { cookie: c } }), e);
  assert.equal(res.status, 200, `status for ${qs}`);
  return res.json();
};

before(async () => {
  ({ q } = await newDb());
  env = makeEnv(q);
  seed = history();
  // Noise that must never count: test events, preview events.
  const t = new Date(NOW.getTime() - 2 * 86_400_000);
  seed.push({ ts: t, env: 'production', visitor: id(1, 'tv'), session: id(1, 'ts'), type: 'pageview', path: '/', ua: UA.iphone, is_test: true });
  seed.push({ ts: t, env: 'production', visitor: id(1, 'tv'), session: id(1, 'ts'), type: 'lead', path: '/contact', lead_kind: 'form', lead_target: 'x', ua: UA.iphone, is_test: true });
  seed.push({ ts: t, env: 'preview', visitor: id(2, 'pv'), session: id(2, 'ps'), type: 'pageview', path: '/', ua: UA.mac });
  await insertAll(q, seed);
  cookie = await signIn(env);
});

/** Counts straight from the seed list, to check the SQL windows independently. */
function expected(p: number) {
  const to = '2026-10-20';
  const from = new Date(Date.parse(to) - (p - 1) * 86_400_000).toISOString().slice(0, 10);
  const inWin = seed.filter(e => e.env === 'production' && !e.is_test && chicagoDay(e.ts) >= from && chicagoDay(e.ts) <= to);
  const kind = (k: string) => inWin.filter(e => e.type === 'lead' && e.lead_kind === k).length;
  return {
    from, forms: kind('form'), calls: kind('call'), emails: kind('email'),
    visitors: new Set(inWin.map(e => e.visitor)).size, sessions: new Set(inWin.map(e => e.session)).size,
    views: inWin.filter(e => e.type === 'pageview').length
  };
}

for (const p of [7, 28]) {
  test(`data totals add up for p=${p}`, async () => {
    const d = await get(`?p=${p}`), L = d.leads, T = d.traffic, A = d.ai, x = expected(p);
    assert.equal(d.p, p);
    assert.equal(d.meta.live, true);
    assert.equal(d.meta.to, '2026-10-20');
    assert.equal(d.meta.from, x.from);
    assert.equal(d.buckets, p);
    // Leads come only from lead events, per kind.
    assert.deepEqual([L.forms, L.calls, L.emails], [x.forms, x.calls, x.emails]);
    assert.equal(L.total, L.forms + L.calls + L.emails);
    assert.equal(L.prev.total, L.prev.forms + L.prev.calls + L.prev.emails);
    assert.equal(L.log.length, L.total);
    assert.equal(sum(L.byDay), L.total);
    assert.equal(sum(L.formsByDay), L.forms); assert.equal(sum(L.callsByDay), L.calls); assert.equal(sum(L.emailsByDay), L.emails);
    assert.equal(col(L.byDevice, 1), L.total);
    assert.equal(sum(L.callsByHour), L.calls);
    assert.equal(col(L.callPages, 1), L.calls); assert.equal(col(L.emailPages, 1), L.emails); assert.equal(col(L.emailAddresses, 1), L.emails);
    assert.ok(L.log.every((l: any, i: number) => !i || L.log[i - 1].t >= l.t), 'log newest first');
    assert.ok(L.log.every((l: any) => l.day >= 0 && l.day < p), 'log rows inside the period');
    // Visitors and their splits.
    assert.equal(T.visitors, x.visitors);
    assert.equal(T.sessions, x.sessions);
    assert.equal(T.views, x.views);
    assert.equal(col(T.sources, 1), T.visitors, 'sources sum to visitors');
    assert.equal(col(T.sources, 2), L.total, 'source leads sum to leads');
    assert.equal(col(T.channels, 1), T.visitors); assert.equal(col(T.channels, 3), L.total);
    assert.equal(col(T.mediums, 1), T.visitors); assert.equal(col(T.mediums, 2), L.total);
    assert.equal(sum(T.byDay), T.visitors); assert.equal(sum(T.sessionsByDay), T.sessions);
    assert.equal(col(T.deviceVisitors, 1), T.visitors); assert.equal(col(T.devices, 1), 100);
    assert.equal(col(T.browsers, 1), 100);
    assert.ok(col(T.countries, 1) <= T.visitors);
    assert.equal(col(T.pages, 1), T.views, 'page views sum to views');
    assert.equal(col(T.pages, 5), L.total, 'page leads sum to leads');
    assert.ok(T.sessions >= T.visitors);
    assert.equal(T.newVsReturning[0][1] + T.newVsReturning[1][1], 100);
    // Funnel: starts with visitors and never grows.
    const f = T.funnels[0];
    assert.equal(f.pinned, true);
    assert.deepEqual(f.steps.map((s: any) => s[0]), ['Visited the site', 'Viewed /contact', 'Sent the form']);
    assert.equal(f.steps[0][1], T.visitors);
    assert.ok(f.steps.every((s: any, i: number) => !i || s[1] <= f.steps[i - 1][1]));
    assert.ok(f.steps[2][1] <= L.forms);
    // AI answers.
    const ai = T.channels.find((c: any) => c[0] === 'AI answers') || ['AI answers', 0, 0, 0];
    assert.equal(A.visits, ai[1]); assert.equal(A.leads, ai[3]);
    assert.equal(col(A.platforms, 1), A.visits); assert.equal(col(A.platforms, 3), A.leads);
    assert.equal(sum(A.byDay), A.visits); assert.equal(col(A.landings, 1), A.visits);
    assert.deepEqual(A.platforms.map((r: any) => r[0]), ['ChatGPT', 'Perplexity', 'Claude', 'Gemini', 'Copilot']);
    // Groups and fields outside the MVP are left out.
    assert.equal(d.search, undefined); assert.equal(d.improve, undefined);
    assert.equal(A.crawlers, undefined); assert.equal(A.reads, undefined);
    assert.deepEqual(Object.keys(d.settings), ['site']);
    assert.equal(d.settings.site.name, 'Sample Co');
    if (p === 28 && process.env.SAMPLE_OUT) {
      mkdirSync(dirname(process.env.SAMPLE_OUT), { recursive: true });
      writeFileSync(process.env.SAMPLE_OUT, JSON.stringify(d, null, 2));
    }
  });
}

test('deltas follow the prototype, with the small flag under 20 in either period', async () => {
  assert.deepEqual(cmp(30, 20), ['up', 'Up 10']);
  assert.deepEqual(cmp(30, 20, 'pct'), ['up', 'Up 50%']);
  assert.deepEqual(cmp(30, 20, 'both'), ['up', 'Up 10, 50%']);
  assert.deepEqual(cmp(20, 20), ['flat', 'Flat']);
  assert.deepEqual(cmp(19, 40), ['down', 'Down 21', 'small']);
  assert.deepEqual(cmp(40, 19, 'pct'), ['up', 'Up 111%', 'small']);
  assert.deepEqual(cmp(5, 0), ['up', 'Up 5', 'small']);
  assert.deepEqual(pts(58, 60), ['down', 'Down 2 pts']);
  let small = 0, big = 0;
  for (const p of [7, 28]) {
    const d = await get(`?p=${p}`), L = d.leads, T = d.traffic, A = d.ai;
    const pairs: Array<[any, number, number]> = [[L.dTotal, L.total, L.prev.total], [L.dForms, L.forms, L.prev.forms], [L.dCalls, L.calls, L.prev.calls],
      [L.dEmails, L.emails, L.prev.emails], [T.dVisitors, T.visitors, T.prevVisitors], [A.dVisits, A.visits, null as any]];
    for (const [pair, cur, prev] of pairs) {
      assert.ok(['up', 'down', 'flat'].includes(pair[0]));
      if (prev === null) continue;
      const isSmall = cur < SMALL || prev < SMALL;
      assert.equal(pair[2] === 'small', isSmall, `small flag for ${cur} vs ${prev}`);
      if (isSmall) small++; else big++;
    }
  }
  assert.ok(small > 0 && big > 0, 'the seed exercises both cases');
});

test('test events and preview events are excluded from every figure', async () => {
  const before = await get('?p=28');
  // Add more test events inside the window, including leads, through the real collect handler.
  const e2 = { ...env, now: () => new Date(NOW.getTime() - 86_400_000) };
  for (const [type, extra] of [['pageview', {}], ['lead', { lead_kind: 'call', lead_target: '+15550000' }], ['lead', { lead_kind: 'form', lead_target: 'f' }]] as const) {
    const res = await collect(beacon({ type, visitor: id(77, 'tv'), session: id(77, 'ts'), path: '/contact', title: 'T', test: true, ...extra }), e2);
    assert.equal(res.status, 204);
  }
  const after = await get('?p=28');
  assert.deepEqual(after, before);
  const preview = await get('?p=28&env=preview');
  assert.equal(preview.meta.env, 'preview');
  assert.equal(preview.traffic.visitors, 1);
  assert.equal(preview.leads.total, 0);
  await q(`DELETE FROM a_events WHERE visitor = $1`, [id(77, 'tv')]);
});

test('status warns when the time zone is missing or not a real zone', async () => {
  const ask = async (e: Env) => (await status(new Request(`${SITE}/admin/api/status`, { headers: { cookie } }), e)).json();
  assert.deepEqual((await ask(env)).timezone, { ok: true, zone: 'America/Chicago', detail: 'Days are counted in America/Chicago.' });
  const unset = (await ask({ ...env, ANALYTICS_TIMEZONE: undefined })).timezone;
  assert.equal(unset.ok, false);
  assert.match(unset.detail, /Not set\. .*ANALYTICS_TIMEZONE/);
  const typo = (await ask({ ...env, ANALYTICS_TIMEZONE: 'America/Chicgo' })).timezone;
  assert.equal(typo.ok, false);
  assert.match(typo.detail, /not a valid IANA time zone/);
});

test('leads per kind, from lead events sent through collect', async () => {
  const { q: q2 } = await newDb();
  const clock = { now: new Date('2026-10-20T20:30:00Z') }; // 3:30 PM Chicago, yesterday
  const e2 = makeEnv(q2, {}, clock);
  const send = (body: Record<string, unknown>, ua = UA.iphone) => collect(beacon({ visitor: id(5, 'v'), session: id(5, 's'), path: '/contact', title: 'Contact', ...body }, { ua }), e2);
  await send({ type: 'pageview', referrer_host: 'chatgpt.com', utm_source: 'chatgpt.com' });
  await send({ type: 'lead', lead_kind: 'form', lead_target: 'contact-form', referrer_host: 'chatgpt.com', utm_source: 'chatgpt.com' });
  await send({ type: 'lead', lead_kind: 'form', lead_target: 'contact-form', visitor: id(6, 'v'), session: id(6, 's') }, UA.mac);
  for (const [n, ua] of [[7, UA.iphone], [8, UA.android], [9, UA.mac]] as const) {
    await send({ type: 'pageview', path: '/pricing', visitor: id(n, 'v'), session: id(n, 's') }, ua);
    await send({ type: 'lead', path: '/pricing', lead_kind: 'call', lead_target: '+15555550100', visitor: id(n, 'v'), session: id(n, 's') }, ua);
  }
  await send({ type: 'lead', path: '/faq', lead_kind: 'email', lead_target: 'hello@sample.test?subject=Quote', visitor: id(10, 'v'), session: id(10, 's') });
  await send({ type: 'lead', path: '/faq', lead_kind: 'email', lead_target: 'hello@sample.test', visitor: id(10, 'v'), session: id(10, 's') });
  clock.now = new Date(NOW);
  const c2 = await signIn(e2);
  const d = await get('?p=7', c2, e2), L = d.leads;
  assert.deepEqual([L.total, L.forms, L.calls, L.emails], [7, 2, 3, 2]);
  assert.deepEqual([L.callsPhone, L.callsFromPhones], [2, 67]);
  assert.equal(L.callsByHour[15], 3);
  assert.deepEqual(L.callPages, [['/pricing', 3]]);
  assert.deepEqual(L.emailPages, [['/faq', 2]]);
  assert.deepEqual(L.emailAddresses, [['hello@sample.test', 2]]);
  assert.deepEqual(L.byDevice, [['Phone', 5], ['Desktop', 2], ['Tablet', 0]]);
  assert.equal(L.formsByDay[6], 2);
  assert.deepEqual(L.dTotal, ['up', 'Up 7', 'small']);
  const chat = L.log.find((l: any) => l.source === 'ChatGPT');
  assert.equal(chat.type, 'Form'); assert.equal(chat.channel, 'AI answers'); assert.equal(chat.landing, '/contact');
  assert.match(chat.when, /^Oct 20, 3:30 PM$/);
  assert.equal(d.ai.leads, 1);
  assert.equal(d.ai.visits, 1);
  assert.deepEqual(d.traffic.funnels[0].steps.map((s: any) => s[1]), [6, 1, 1], 'the form without a page view of /contact does not count');
});

test('custom from and to, weekly buckets past 60 days, and refused periods', async () => {
  const d = await get('?from=2026-10-01&to=2026-10-14');
  assert.deepEqual([d.p, d.meta.from, d.meta.to, d.meta.prevFrom, d.meta.prevTo], [14, '2026-10-01', '2026-10-14', '2026-09-17', '2026-09-30']);
  const w = await get('?p=90');
  assert.equal(w.unit, 'week'); assert.equal(w.buckets, 13); assert.equal(w.traffic.byDay.length, 13);
  assert.equal(sum(w.traffic.byDay), w.traffic.visitors);
  for (const qs of ['?p=0', '?p=400', '?p=abc', '?from=2026-10-10', '?from=2026-10-10&to=2026-10-01', '?from=2026-02-30&to=2026-03-01', '?from=2026-10-01&to=2026-12-01', '?env=staging']) {
    const res = await data(new Request(`${SITE}/admin/api/data${qs}`, { headers: { cookie } }), env);
    assert.equal(res.status, 400, qs);
  }
});

test('the migration is idempotent and seeds the default funnel once', async () => {
  // @ts-ignore: plain JS module without types
  const { migrate, defaultFunnel, DEFAULT_FUNNEL } = await import('../db/migrate.mjs');
  const r1 = await migrate(q), r2 = await migrate(q);
  assert.equal(r1.seededFunnels, 0, 'already seeded by newDb');
  assert.equal(r2.seededFunnels, 0);
  assert.equal((await q('SELECT count(*)::int AS n FROM a_funnels'))[0]!.n, 1);
  // ANALYTICS_DEFAULT_FUNNEL: optional, checked, with the generic default when unset.
  assert.equal(defaultFunnel(undefined), DEFAULT_FUNNEL);
  const custom = defaultFunnel('{"name":"Visit to quote","target":5,"steps":[{"kind":"page","value":"*"},{"kind":"page","value":"/quote","match":"starts"},{"kind":"event","value":"any_lead"}]}');
  assert.deepEqual([custom.name, custom.target, custom.steps.length, custom.steps[1].match], ['Visit to quote', 5, 3, 'starts']);
  for (const bad of ['{', '[]', '{"steps":[{"kind":"page","value":"*"}]}', '{"steps":[{"kind":"page","value":"/a"},{"kind":"page","value":"*"}]}', '{"steps":[{"kind":"page","value":"*"},{"kind":"event","value":"drop table"}]}', '{"target":0}']) {
    assert.throws(() => defaultFunnel(bad), /ANALYTICS_DEFAULT_FUNNEL/, bad);
  }
  const fresh = await newDb();
  await fresh.q('DELETE FROM a_funnels');
  assert.equal((await migrate(fresh.q, { funnel: custom })).seededFunnels, 1);
  assert.equal((await fresh.q('SELECT name FROM a_funnels'))[0]!.name, 'Visit to quote');
});
