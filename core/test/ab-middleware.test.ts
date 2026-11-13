import { test } from 'node:test';
import assert from 'node:assert/strict';
import middleware, { config, createMiddleware } from '../edge/ab-middleware.ts';
import { mulberry32 } from '../server/ab-stats.ts';
import { UA } from './helpers.ts';

const SITE = 'https://sample.test';
const ACTIVE = {
  tests: [
    { id: 'abc123def0', path: '/pricing', variants: [{ key: 'a', path: '/pricing', weight: 50 }, { key: 'b', path: '/pricing-b', weight: 50 }] },
    { id: 'zzz999yyy8', path: '/', variants: [{ key: 'a', path: '/', weight: 20 }, { key: 'b', path: '/home-b', weight: 30 }, { key: 'c', path: '/home-c', weight: 50 }] }
  ]
};

type Fetch = typeof fetch;
function okFetch(body: unknown = ACTIVE, status = 200) {
  const calls: string[] = [];
  const f = (async (input: RequestInfo | URL) => {
    calls.push(String(input instanceof Request ? input.url : input));
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as Fetch;
  return { f, calls };
}
function req(path: string, opts: { method?: string; cookie?: string; ua?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': opts.ua ?? UA.iphone };
  if (opts.cookie) headers.cookie = opts.cookie;
  return new Request(SITE + path, { method: opts.method ?? 'GET', headers });
}
const isNext = (r: Response) => r.headers.get('x-middleware-next') === '1' && !r.headers.get('x-middleware-rewrite');
const cookieOf = (r: Response) => r.headers.get('set-cookie');

test('exports: a default middleware, and a placeholder matcher that matches no real page until a site sets its test page', () => {
  assert.equal(typeof middleware, 'function');
  assert.deepEqual(config.matcher, ['/replace-with-the-test-page'], 'an unedited copy costs nothing and splits nothing');
});

test('a new visitor gets a weighted variant, a cookie, and a rewrite for B with the query kept', async () => {
  const { f, calls } = okFetch();
  const mw = createMiddleware({ fetch: f, random: () => 0.75 });
  const r = await mw(req('/pricing?utm_source=x'));
  assert.equal(r.headers.get('x-middleware-rewrite'), `${SITE}/pricing-b?utm_source=x`);
  assert.equal(r.headers.get('x-middleware-next'), null);
  assert.equal(cookieOf(r), '_4sa_ab_abc123def0=b; Path=/; Max-Age=7776000; SameSite=Lax; Secure');
  assert.deepEqual(calls, [`${SITE}/admin/api/ab/active`]);
  const a = await createMiddleware({ fetch: f, random: () => 0.1 })(req('/pricing/'));
  assert.ok(isNext(a));
  assert.equal(cookieOf(a), '_4sa_ab_abc123def0=a; Path=/; Max-Age=7776000; SameSite=Lax; Secure');
});

test('stickiness: a valid cookie keeps its variant, and the cookie is left alone (no Set-Cookie)', async () => {
  const { f } = okFetch();
  const mw = createMiddleware({ fetch: f, random: () => 0 });
  const r = await mw(req('/pricing', { cookie: 'other=1; _4sa_ab_abc123def0=b' }));
  assert.equal(r.headers.get('x-middleware-rewrite'), `${SITE}/pricing-b`);
  assert.equal(cookieOf(r), null);
  const a = await mw(req('/pricing', { cookie: '_4sa_ab_abc123def0=a' }));
  assert.ok(isNext(a));
  assert.equal(cookieOf(a), null);
});

test('a cookie naming a removed variant is reassigned', async () => {
  const { f } = okFetch();
  const mw = createMiddleware({ fetch: f, random: () => 0.1 });
  for (const bad of ['d', 'B', '', 'b%20', '../x']) {
    const r = await mw(req('/pricing', { cookie: `_4sa_ab_abc123def0=${bad}` }));
    assert.ok(isNext(r), bad);
    assert.equal(cookieOf(r), '_4sa_ab_abc123def0=a; Path=/; Max-Age=7776000; SameSite=Lax; Secure', bad);
  }
});

test('weights: 10,000 seeded requests land within 2% of 20/30/50', async () => {
  const { f } = okFetch();
  const mw = createMiddleware({ fetch: f, random: mulberry32(99) });
  const n = 10000, seen: Record<string, number> = { a: 0, b: 0, c: 0 };
  for (let i = 0; i < n; i++) {
    const c = cookieOf(await mw(req('/')))!;
    seen[/=([a-z])/.exec(c)![1]!]!++;
  }
  for (const [k, w] of Object.entries({ a: 0.2, b: 0.3, c: 0.5 })) assert.ok(Math.abs(seen[k]! / n - w) < 0.02, `${k} ${seen[k]}`);
});

test('a bot and _4sa_nt get control with no cookie, and the config is not even read', async () => {
  const { f, calls } = okFetch();
  const mw = createMiddleware({ fetch: f, random: () => 0.9 });
  for (const ua of [UA.gptbot, UA.headless, 'curl/8.4.0', '']) {
    const r = await mw(req('/pricing', { ua }));
    assert.ok(isNext(r)); assert.equal(cookieOf(r), null);
  }
  for (const p of ['/pricing?_4sa_nt=1', '/pricing?a=1&_4sa_nt']) {
    const r = await mw(req(p));
    assert.ok(isNext(r)); assert.equal(cookieOf(r), null);
  }
  assert.equal(calls.length, 0);
});

test('a broken config gives control with no cookie: reject, non-200, bad JSON, wrong shape', async () => {
  const broken: Fetch[] = [
    (async () => { throw new Error('offline'); }) as Fetch,
    okFetch(ACTIVE, 500).f,
    okFetch(ACTIVE, 404).f,
    okFetch('{not json').f,
    okFetch({ tests: 'nope' }).f,
    okFetch(null).f
  ];
  for (const f of broken) {
    const r = await createMiddleware({ fetch: f, random: () => 0.9 })(req('/pricing'));
    assert.ok(isNext(r)); assert.equal(cookieOf(r), null);
  }
});

test('a config fetch that never answers gives control within about the timeout', async () => {
  let aborted = false;
  const hang = ((_u: unknown, init?: RequestInit) => new Promise<Response>((_res, rej) => {
    init?.signal?.addEventListener('abort', () => { aborted = true; rej(new Error('aborted')); });
  })) as Fetch;
  const mw = createMiddleware({ fetch: hang, random: () => 0.9, timeoutMs: 40 });
  const t0 = performance.now();
  const r = await mw(req('/pricing'));
  const took = performance.now() - t0;
  assert.ok(isNext(r)); assert.equal(cookieOf(r), null);
  assert.ok(took >= 35 && took < 250, `took ${took} ms`);
  assert.ok(aborted, 'the fetch was aborted');
  // The default timeout is 75 ms.
  const t1 = performance.now();
  await createMiddleware({ fetch: hang })(req('/pricing'));
  const took2 = performance.now() - t1;
  assert.ok(took2 >= 70 && took2 < 300, `default took ${took2} ms`);
});

test('the config is cached in memory: no refetch within cacheMs, a refetch after', async () => {
  const { f, calls } = okFetch();
  let now = 1_000_000;
  const mw = createMiddleware({ fetch: f, now: () => now, random: () => 0.1, cacheMs: 30000 });
  await Promise.all([mw(req('/pricing')), mw(req('/'))]);
  await mw(req('/pricing'));
  now += 29_999;
  await mw(req('/pricing'));
  assert.equal(calls.length, 1);
  now += 2;
  await mw(req('/pricing'));
  assert.equal(calls.length, 2);
});

test('a failed config read is retried after a short pause, not on every request', async () => {
  let n = 0, now = 0;
  const f = (async () => { n++; throw new Error('down'); }) as Fetch;
  const mw = createMiddleware({ fetch: f, now: () => now });
  await mw(req('/pricing')); await mw(req('/pricing'));
  assert.equal(n, 1);
  now += 5001;
  await mw(req('/pricing'));
  assert.equal(n, 2);
});

test('a custom configUrl is used', async () => {
  const { f, calls } = okFetch();
  await createMiddleware({ fetch: f, configUrl: 'https://dash.sample.test/admin/api/ab/active' })(req('/pricing'));
  assert.deepEqual(calls, ['https://dash.sample.test/admin/api/ab/active']);
});

test('admin, api, framework and asset paths, POST and pages with no test are never touched', async () => {
  const { f, calls } = okFetch();
  const mw = createMiddleware({ fetch: f, random: () => 0.9 });
  for (const p of ['/admin', '/admin/heatmaps', '/api/a/collect', '/_next/data.json', '/_astro/x', '/pricing.png', '/files/report.pdf']) {
    const r = await mw(req(p));
    assert.ok(isNext(r), p); assert.equal(cookieOf(r), null, p);
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const r = await mw(req('/pricing', { method }));
    assert.ok(isNext(r), method); assert.equal(cookieOf(r), null, method);
  }
  assert.equal(calls.length, 0, 'no config read for paths it never splits');
  const r = await mw(req('/about'));
  assert.ok(isNext(r)); assert.equal(cookieOf(r), null);
  const head = await mw(req('/pricing', { method: 'HEAD' }));
  assert.equal(head.headers.get('x-middleware-rewrite'), `${SITE}/pricing-b`);
});

test('a malformed test entry is skipped, the good ones still work', async () => {
  const { f } = okFetch({ tests: [
    { id: 'BAD ID', path: '/pricing', variants: [{ key: 'a', path: '/pricing', weight: 50 }, { key: 'b', path: '/x', weight: 50 }] },
    { id: 'abc123def0', path: '/pricing', variants: [{ key: 'a', path: '/pricing', weight: 50 }, { key: 'b', path: 'https://evil.example/', weight: 50 }] },
    ACTIVE.tests[1]
  ] });
  const mw = createMiddleware({ fetch: f, random: () => 0.9 });
  const p = await mw(req('/pricing'));
  assert.ok(isNext(p)); assert.equal(cookieOf(p), null);
  const home = await mw(req('/'));
  assert.equal(home.headers.get('x-middleware-rewrite'), `${SITE}/home-c`);
});

test('config pins the Edge runtime, so Vercel does not build the middleware as a Node function', () => {
  assert.equal((config as { runtime?: string }).runtime, 'edge');
});

test('a stale config is used at once while a refresh runs in the background, handed to waitUntil', async () => {
  let now = 0, n = 0, release: (() => void) | null = null;
  const f = (async () => {
    n++;
    if (n === 1) return new Response(JSON.stringify(ACTIVE), { status: 200 });
    await new Promise<void>(r => { release = r; });
    return new Response(JSON.stringify({ tests: [] }), { status: 200 });
  }) as Fetch;
  const waited: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { waited.push(p); } };
  const mw = createMiddleware({ fetch: f, now: () => now, random: () => 0.75, cacheMs: 30000, timeoutMs: 10_000 });
  assert.ok((await mw(req('/pricing'), ctx)).headers.get('x-middleware-rewrite'));
  now += 30_001;
  const t0 = performance.now();
  const r = await mw(req('/pricing'), ctx);
  assert.ok(performance.now() - t0 < 50, 'the stale request did not wait for the refresh');
  assert.ok(r.headers.get('x-middleware-rewrite'), 'the stale config still splits');
  assert.equal(n, 2); assert.equal(waited.length, 1);
  await mw(req('/pricing'), ctx);
  assert.equal(n, 2, 'one refresh at a time'); assert.equal(waited.length, 1);
  release!(); await waited[0];
  assert.ok(isNext(await mw(req('/pricing'), ctx)), 'the refreshed config (no tests) applies');
});

test('a stale config is not used forever: past five minutes the request waits for a fresh read', async () => {
  const { f, calls } = okFetch();
  let now = 0;
  const mw = createMiddleware({ fetch: f, now: () => now, random: () => 0.75, cacheMs: 30000 });
  await mw(req('/pricing'));
  now += 30_000 + 300_001;
  const waited: Promise<unknown>[] = [];
  await mw(req('/pricing'), { waitUntil: p => { waited.push(p); } });
  assert.equal(calls.length, 2); assert.equal(waited.length, 0);
});

test('a failed refresh ends the stale period: the next request gets the control', async () => {
  let now = 0, n = 0;
  const f = (async () => { n++; if (n === 1) return new Response(JSON.stringify(ACTIVE), { status: 200 }); throw new Error('down'); }) as Fetch;
  const mw = createMiddleware({ fetch: f, now: () => now, random: () => 0.75 });
  await mw(req('/pricing'));
  now += 30_001;
  await mw(req('/pricing'));
  await new Promise(r => setTimeout(r, 5));
  assert.ok(isNext(await mw(req('/pricing'))));
});

test('consentCookie: no consent gives the control with no cookie and removes an old assignment; consent splits as usual', async () => {
  const { f } = okFetch();
  const mw = createMiddleware({ fetch: f, random: () => 0.75, consentCookie: '_4sa_consent' });
  const none = await mw(req('/pricing'));
  assert.ok(isNext(none));
  assert.equal(cookieOf(none), null);
  const withdrawn = await mw(req('/pricing', { cookie: '_4sa_ab_abc123def0=b; _4sa_consent=0' }));
  assert.ok(isNext(withdrawn), 'an old assignment is not used without consent');
  assert.equal(cookieOf(withdrawn), '_4sa_ab_abc123def0=; Path=/; Max-Age=0; SameSite=Lax; Secure');
  const yes = await mw(req('/pricing', { cookie: '_4sa_consent=1' }));
  assert.equal(yes.headers.get('x-middleware-rewrite'), `${SITE}/pricing-b`);
  assert.equal(cookieOf(yes), '_4sa_ab_abc123def0=b; Path=/; Max-Age=7776000; SameSite=Lax; Secure');
  const kept = await mw(req('/pricing', { cookie: '_4sa_consent=1; _4sa_ab_abc123def0=a' }));
  assert.ok(isNext(kept));
  assert.equal(cookieOf(kept), null);
});
