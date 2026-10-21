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
import { status } from '../server/status.ts';
import type { Env } from '../server/shared.ts';
import { history, insertAll, makeEnv, newDb, signIn, SITE } from './helpers.ts';

const ADMIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'admin');
const SUBS: Record<string, string[]> = { summary: [], leads: ['all', 'forms', 'calls', 'emails'], traffic: ['sources', 'pages', 'funnels', 'audience'], ai: ['referrals'], settings: ['people', 'connections'] };
const ROUTES: Record<string, (r: Request, e: Env) => Promise<Response>> = { data, status, me, login, logout, verify };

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
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]!).filter(s => /^(config\.js|files\/(admin-data|proto-components|page-[a-z]+)\.js)$/.test(s));
  for (const s of scripts) vm.runInContext(fs.readFileSync(path.join(ADMIN, s), 'utf8'), ctx, { filename: s });
  return ctx;
}

async function buildAll(ctx: any, label: string) {
  const P = ctx.Proto, meInfo = await P.me(), st = await P.status({ force: true });
  assert.equal(meInfo.signedIn, true, `${label}: signed in through /me`);
  assert.ok(Array.isArray(meInfo.people) && meInfo.people.length > 0, `${label}: people come back on /me`);
  assert.deepEqual(plain(st.connections.map((r: any) => r.key)), ['tracking', 'database', 'email']);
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
  const a = await ctx.Proto.login('owner@bloomcreativ.example'), b = await ctx.Proto.login('nobody@else.example');
  assert.deepEqual(plain(a), plain(b));
  assert.deepEqual(plain(a), { ok: true, status: 200 });
});
