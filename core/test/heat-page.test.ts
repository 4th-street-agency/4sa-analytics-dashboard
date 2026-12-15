// heat-page.ts: the live page read for heatmap names. It is read once in a while, never waited on for long, and any
// answer but the page itself is null, never an error. Nothing reaches the network: fetch and lookup are stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CACHE_MAX, CACHE_MS, clearPageCache, MISS_MS, pageTree } from '../server/heat-page.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, NOW, SITE } from './helpers.ts';

type Answer = () => Response | Promise<Response>;
const page = (body: string) => () => new Response(`<!doctype html><html><body>${body}</body></html>`, { headers: { 'content-type': 'text/html' } });
const to = (location: string, status: number) => () => new Response('', { status, headers: { location } });
const never = () => new Promise<never>(() => {});
const { q } = await newDb();

function setup(pages: Record<string, Answer>, over: Partial<Env> = {}) {
  clearPageCache();
  const calls: string[] = [], cookies: Array<string | undefined> = [];
  const env = makeEnv(q, {
    fetch: (async (input: any, init: any = {}) => {
      calls.push(String(input));
      cookies.push(init.headers?.cookie);
      return (pages[new URL(String(input)).pathname] ?? (() => new Response('no', { status: 404 })))();
    }) as typeof fetch, ...over
  });
  return { calls, cookies, env, read: (path: string, ms = 0) => pageTree(q, env, SITE, path, new Date(NOW.getTime() + ms)) };
}
const tags = (t: Awaited<ReturnType<typeof pageTree>>) => t?.kids.map(k => (typeof k === 'string' ? k : k.tag));

test('a page is read once in 10 minutes', async () => {
  const s = setup({ '/work': page('<a>Go</a>') });
  assert.deepEqual(tags(await s.read('/work')), ['a']);
  assert.deepEqual(tags(await s.read('/work', CACHE_MS - 1)), ['a']);
  assert.equal(s.calls.length, 1);
  await s.read('/work', CACHE_MS);
  assert.deepEqual(s.calls, [`${SITE}/work`, `${SITE}/work`]);
});

test('two reads at the same moment are one fetch', async () => {
  const s = setup({ '/work': page('<a>Go</a>') });
  const [a, b] = await Promise.all([s.read('/work'), s.read('/work')]);
  assert.ok(a && a === b);
  assert.equal(s.calls.length, 1);
});

test('a redirect to another page gives null: no names are taken from it', async () => {
  const s = setup({ '/old': to('/new', 301), '/new': page('<a>New page</a>') });
  assert.equal(await s.read('/old'), null);
});

test('a redirect that only adds a slash is read', async () => {
  const s = setup({ '/work': to('/work/', 308), '/work/': page('<a>Go</a>') });
  assert.deepEqual(tags(await s.read('/work')), ['a']);
});

test('404, a thrown error, a 5 MB page, another site and a sign-in give null, and are not asked again within a minute', async () => {
  const s = setup({
    '/boom': () => { throw new TypeError('no network'); }, '/big': () => new Response('x'.repeat(5_000_000)), '/away': to('https://other.test/away', 302),
    '/locked': to('/admin/login', 302), '/many': page('<i></i>'.repeat(20_001))
  });
  for (const path of ['/gone', '/boom', '/big', '/away', '/locked', '/many']) {
    const before = s.calls.length;
    assert.equal(await s.read(path), null, path);
    assert.equal(await s.read(path, MISS_MS - 1), null, path);
    assert.equal(s.calls.length, before + 1, `${path}: one fetch`);
    await s.read(path, MISS_MS);
    assert.equal(s.calls.length, before + 2, `${path}: asked again after a minute`);
  }
});

test('/admin, /api and anything under them are never fetched, however they are written', async () => {
  const s = setup({});
  for (const path of ['/admin', '/admin/x', '/api/x', '/api', '/Admin/x', '/a/../admin/x', '/%61dmin/x', '/a/..//api/x']) assert.equal(await s.read(path), null, path);
  assert.equal(s.calls.length, 0);
  await s.read('/administration');
  assert.equal(s.calls.length, 1, 'a page that only starts with the same letters is read');
});

test('a path that is /admin or /api under any spelling, or cannot be read cleanly, is never fetched', async () => {
  const s = setup({});
  for (const path of ['/%61dmin/%zz', '/a%2f..%2fadmin', '/%2561dmin', '/%252561dmin/x', '/API/x', '/%41PI', '/admin%2fx', '/x/%2e%2e/admin', '/x%5c..%5capi%5cy', '/.%2fadmin', '//admin', '/%2fadmin', '/admin%00', '/ok/%zz', '/ok%', '/ok/%ff', `/${'%25'.repeat(1)}${'25'.repeat(12)}61dmin`]) assert.equal(await s.read(path), null, path);
  assert.deepEqual(s.calls, []);
  for (const path of ['/administration', '/apiary', '/blog/admin', '/caf%C3%A9']) await s.read(path);
  assert.equal(s.calls.length, 4, 'other pages are read');
});

test('a redirect to /admin or /api is refused before it is asked for', async () => {
  for (const at of ['/api/x', '/API/x', '/Admin/x', '/%61dmin', '/admin%2fx', '/x/%2e%2e/api', '/%zz']) {
    const s = setup({ '/work': to(at, 302) });
    assert.equal(await s.read('/work'), null, at);
    assert.deepEqual(s.calls, [`${SITE}/work`], at);
  }
  const s = setup({ '/work': to('/work/', 308), '/work/': to('/api/x', 302) });
  assert.equal(await s.read('/work'), null);
  assert.equal(s.calls.length, 2, 'the second hop is checked too');
});

test('two paths that cannot be written as a page are not the same page', async () => {
  const s = setup({ '//b': to(`${SITE}//other`, 302), '//other': page('<a>Other</a>') });
  assert.equal(await s.read('/a/..//b'), null);
});

test('a page that never answers gives null in about 4 seconds, wherever it hangs', async () => {
  const s = setup({ '/hang': never, '/half': () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('<body><a>')); } })) });
  const dns = makeEnv(q, { lookup: never, fetch: (async () => new Response('')) as unknown as typeof fetch });
  const start = Date.now();
  assert.deepEqual(await Promise.all([s.read('/hang'), s.read('/half'), pageTree(q, dns, SITE, '/dns', NOW)]), [null, null, null]);
  const took = Date.now() - start;
  assert.ok(took >= 3500 && took < 5000, `${took} ms`);
});

test('a running A/B test is read as its original page, and a database that fails gives null', async () => {
  const s = setup({ '/pricing': page('<a>A</a>') });
  await q(`INSERT INTO a_ab_tests (id, name, control_path, variants, status, created_by) VALUES ('abcdef1234', 'T', '/pricing', '[{"key":"a"},{"key":"b"}]', 'running', 'x')`);
  await s.read('/pricing');
  assert.deepEqual(s.cookies, ['_4sa_ab_abcdef1234=a']);
  clearPageCache();
  assert.equal(await pageTree(async () => { throw new Error('down'); }, s.env, SITE, '/pricing', NOW), null);
});

test('the oldest page is dropped first when the memory is full', async () => {
  const s = setup(Object.fromEntries(Array.from({ length: CACHE_MAX + 1 }, (_, i) => [`/p${i}`, page('<a>x</a>')])));
  for (let i = 0; i <= CACHE_MAX; i++) await s.read(`/p${i}`);
  const before = s.calls.length;
  await s.read('/p1');
  assert.equal(s.calls.length, before, 'the second page is still kept');
  await s.read('/p0');
  assert.equal(s.calls.length, before + 1, 'the first is read again');
});
