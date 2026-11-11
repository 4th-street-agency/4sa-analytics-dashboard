// The two halves against each other: core/admin's real data layer (files/admin-data.js) and page modules run in a VM,
// with fetch wired straight to these handlers over a seeded PGlite database. No mocks of the API shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { login, logout, me, verify } from '../server/auth.ts';
import { data } from '../server/data.ts';
import { funnels } from '../server/funnels.ts';
import { status } from '../server/status.ts';
import type { Env } from '../server/shared.ts';
import { history, insertAll, makeEnv, newDb, signIn, SITE } from './helpers.ts';

const ADMIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'admin');
const SUBS: Record<string, string[]> = { summary: [], leads: ['all', 'forms', 'calls', 'emails'], traffic: ['sources', 'pages', 'funnels', 'audience'], ai: ['referrals', 'map'],
  content: ['map'], settings: ['company', 'search-console', 'platforms', 'connections', 'people'] };
const ROUTES: Record<string, (r: Request, e: Env) => Promise<Response>> = { data, status, me, login, logout, verify, funnels };

// Values from the VM have its own prototypes; compare plain copies.
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

function loadAdmin(env: Env, cookie: string) {
  const ctx: any = vm.createContext({ console, URL, URLSearchParams, Headers, setTimeout, clearTimeout, Intl, Date, Math, JSON });
  ctx.globalThis = ctx;
  ctx.fetch = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url, SITE), route = ROUTES[u.pathname.replace('/admin/api/', '')];
    if (!route) return new Response('not found', { status: 404 });
    const headers = new Headers(init.headers);
    headers.set('cookie', cookie); headers.set('origin', SITE);
    return route(new Request(u, { ...init, headers }), env);
  };
  const html = fs.readFileSync(path.join(ADMIN, 'index.html'), 'utf8');
  // Every page file index.html lists and this tree has (a page a lane has not built yet is left out, as a 404 is).
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]!.replace(/^\/admin\//, '')).filter(s => /^(config\.js|files\/(admin-data|proto-components|proto-map|page-[a-z-]+)\.js)$/.test(s) && fs.existsSync(path.join(ADMIN, s)));
  for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(ADMIN, s), 'utf8'), ctx, { filename: s });
  return ctx;
}

async function buildAll(ctx: any, label: string) {
  const P = ctx.Proto, meInfo = await P.me(), st = await P.status({ force: true });
  assert.equal(meInfo.signedIn, true, `${label}: signed in through /me`);
  assert.ok(Array.isArray(meInfo.people) && meInfo.people.length > 0, `${label}: people come back on /me`);
  assert.deepEqual(plain(st.connections.map((r: any) => r.key)), ['tracking', 'database', 'email', 'timezone', 'internal', 'monid',
    'google', 'dataforseo', 'firecrawl', 'pagespeed', 'notion', 'embeddings', 'mcp', 'cron']);
  // Your site (0.8.1) comes back on status for Settings, Connections.
  assert.equal(typeof st.site.domain, 'string', `${label}: Your site is on status`);
  let runs = 0;
  for (const p of [7, 28, 90]) {
    const d = await P.load(p, null, { force: true });
    assert.equal(d.meta.live, true);
    for (const [group, mod] of Object.entries(P.pages) as Array<[string, any]>) {
      const builders: Array<[string, any]> = [['summary', mod.summary], ...(SUBS[group] || []).map(id => [id, mod.pages[id]] as [string, any])];
      for (const [id, fn] of builders) {
        const out = fn({ p, d, c: P.c, role: 'team', group, page: id === 'summary' ? null : id, query: {}, status: st, me: meInfo });
        runs++;
        assert.equal(typeof out, 'string', `${label} ${group}/${id} p=${p}`);
        for (const bad of ['undefined', 'NaN', '[object Object]', '\u2014', '\u2013', 'Sample data', 'SAMPLE']) {
          assert.ok(!out.includes(bad), `${label} ${group}/${id} p=${p} contains ${JSON.stringify(bad)}`);
        }
      }
    }
  }
  return runs;
}

test('core/admin renders every MVP page from these handlers, on seeded history and on an empty database', async () => {
  const seeded = await newDb();
  await insertAll(seeded.q, history());
  const e1 = makeEnv(seeded.q, { RESEND_API_KEY: undefined });
  const runs1 = await buildAll(loadAdmin(e1, await signIn(e1)), 'seeded');

  const empty = await newDb();
  const e2 = makeEnv(empty.q);
  const runs2 = await buildAll(loadAdmin(e2, await signIn(e2)), 'empty');
  assert.ok(runs1 > 30 && runs1 === runs2);
});

test('core/admin sees a signed-out answer as signed out, and login answers alike for any address', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { VERCEL_ENV: 'preview' });
  const ctx = loadAdmin(env, 'a_session=not-a-session');
  assert.equal((await ctx.Proto.me()).signedIn, false);
  await assert.rejects(ctx.Proto.load(28, null, { force: true }), (e: any) => e.status === 401);
  const a = await ctx.Proto.login('person@sample.test'), b = await ctx.Proto.login('nobody@else.example');
  assert.deepEqual(plain(a), plain(b));
  assert.deepEqual(plain(a), { ok: true, status: 200 });
});

test('core/admin creates, edits and deletes a funnel through these handlers, for everyone signed in', async () => {
  const { q } = await newDb();
  await insertAll(q, history());
  const env = makeEnv(q, { ANALYTICS_ALLOWLIST: 'person@sample.test, editor@sample.test' });
  const page = (ctx: any, meInfo: any, d: any) => ctx.Proto.pages.traffic.pages.funnels({ p: 28, d, c: ctx.Proto.c, role: 'team', group: 'traffic', page: 'funnels', query: {}, status: null, me: meInfo });

  const team = loadAdmin(env, await signIn(env, 'editor@sample.test')), P = team.Proto;
  const meT = await P.me();
  assert.equal(meT.canEditFunnels, true);
  assert.equal(P.meNow().canEditFunnels, true);
  const steps = [{ kind: 'page', value: '*' }, { kind: 'page', value: '/pricing', match: 'is', tgt: 35 }, { kind: 'event', value: 'lead_phone_clicked' }];
  const made = plain(await P.saveFunnel({ name: 'Pricing to call', target: 2, steps }));
  assert.equal(made.ok, true); assert.equal(made.status, 201);
  const id = made.funnel.id;
  const bad = plain(await P.saveFunnel({ name: 'x', target: 2, steps: [steps[0], { kind: 'page', value: 'pricing' }] }));
  assert.deepEqual([bad.ok, bad.status, bad.field], [false, 400, 'steps.1.value']);
  assert.match(bad.message, /starts with \//);

  let d = await P.load(28, null, { force: true });
  let html = page(team, meT, d);
  assert.ok(html.includes('Pricing to call') && html.includes(`data-funnel-edit="${id}"`) && html.includes('data-funnel-new'), 'the new funnel is listed with Edit');
  const f = d.traffic.funnels.find((x: any) => x.id === id);
  assert.deepEqual(plain(f.stepDefs), [{ kind: 'page', value: '*', match: 'is' }, { kind: 'page', value: '/pricing', match: 'is', tgt: 35 }, { kind: 'event', value: 'lead_phone_clicked' }]);

  const edited = plain(await P.saveFunnel({ name: 'Pricing to any lead', target: 3, steps: [steps[0], { kind: 'event', value: 'any_lead' }] }, id));
  assert.deepEqual([edited.ok, edited.status, edited.funnel.name], [true, 200, 'Pricing to any lead']);
  d = await P.load(28, null, { force: true });
  assert.deepEqual(plain(d.traffic.funnels.find((x: any) => x.id === id).steps.map((s: any) => s[0])), ['Visited the site', 'Became a lead (any kind)']);

  const gone = plain(await P.deleteFunnel(id));
  assert.deepEqual([gone.ok, gone.status], [true, 200]);
  d = await P.load(28, null, { force: true });
  assert.deepEqual(plain(d.traffic.funnels.map((x: any) => x.id)), ['default']);

  // The client has the same access as the team: the same controls, and the server lets them write.
  const client = loadAdmin(env, await signIn(env, 'person@sample.test'));
  const meC = await client.Proto.me();
  assert.equal(meC.canEditFunnels, true);
  const mine = plain(await client.Proto.saveFunnel({ name: 'Client funnel', target: 2, steps }));
  assert.deepEqual([mine.ok, mine.status], [true, 201]);
  html = page(client, meC, await client.Proto.load(28, null, { force: true }));
  assert.ok(html.includes('data-funnel-new') && html.includes(`data-funnel-edit="${mine.funnel.id}"`), 'a client sees the same edit controls');
  assert.ok(html.includes('Visit to form'));
  assert.equal(plain(await client.Proto.deleteFunnel(mine.funnel.id)).status, 200);
});
