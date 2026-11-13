// The Optimize agent tools in mcp.ts: list_ab_tests, get_ab_test, create_ab_test, update_ab_test, start_ab_test,
// stop_ab_test, declare_ab_winner, delete_ab_draft and get_heatmap. They go through ab.ts and heat.ts, as the pages do.
// start_ab_test also reads the variant pages from the live site and refuses a page that is missing, redirects, or is not
// noindex with a canonical link to the original. get_ab_test reports whether visitors are being split (split.ok).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../server/router.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, SITE, type Clock } from './helpers.ts';

const MASTER = 'mcp-key-for-tests-0123456789-abcdefgh';
const AB_TOOLS = ['list_ab_tests', 'get_ab_test', 'create_ab_test', 'update_ab_test', 'start_ab_test', 'stop_ab_test', 'declare_ab_winner', 'delete_ab_draft', 'get_heatmap'];
const GOOD = '<html><head><meta name="robots" content="noindex, follow"><link rel="canonical" href="https://sample.test/pricing"></head><body>B</body></html>';

type Page = { status?: number; body?: string; headers?: Record<string, string> };
function site(pages: Record<string, Page>, calls: string[] = []) {
  return (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    const p = pages[new URL(url).pathname];
    if (!p) return new Response('not found', { status: 404 });
    return new Response(p.body ?? '<html></html>', { status: p.status ?? 200, headers: { 'content-type': 'text/html', ...(p.headers || {}) } });
  }) as typeof fetch;
}

async function setup(pages: Record<string, Page> = { '/pricing': {}, '/pricing-b': { body: GOOD } }) {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const calls: string[] = [];
  const env = makeEnv(q, { ANALYTICS_MCP_KEY: MASTER, now: () => clock.now, fetch: site(pages, calls) } as Partial<Env>);
  return { q, env, clock, calls };
}
let n = 1;
async function rpc(env: Env, key: string, method: string, params?: unknown) {
  const res = await handle(new Request(`${SITE}/admin/api/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: n++, method, ...(params === undefined ? {} : { params }) }) }), env);
  return await res.json() as any;
}
async function tool(env: Env, name: string, args: Record<string, unknown> = {}, key = MASTER) {
  const r = await rpc(env, key, 'tools/call', { name, arguments: args });
  assert.equal(r.error, undefined, `${name}: a tool result`);
  return { isError: !!r.result.isError, data: JSON.parse(r.result.content[0].text) as any };
}
const TEST = { name: 'Pricing headline', controlPath: '/pricing', variants: [{}, { path: '/pricing-b' }] };
async function pageview(q: Query, ts: Date, visitor: string, abv: Record<string, string> | null, path = '/pricing') {
  await q(`INSERT INTO a_events (ts, env, visitor, session, type, path, is_test, is_internal, ab) VALUES ($1, 'production', $2, $3, 'pageview', $4, false, false, $5::jsonb)`,
    [ts.toISOString(), visitor, 's-' + visitor + ts.getTime(), path, abv ? JSON.stringify(abv) : null]);
}

test('tools/list has the nine Optimize tools; writes are not read only, delete_ab_draft is destructive, start reads the site', async () => {
  const { env } = await setup();
  const tools = (await rpc(env, MASTER, 'tools/list')).result.tools as any[];
  for (const name of AB_TOOLS) assert.ok(tools.find(t => t.name === name), name);
  const by = (x: string) => tools.find(t => t.name === x);
  for (const name of ['list_ab_tests', 'get_ab_test', 'get_heatmap']) assert.equal(by(name).annotations.readOnlyHint, true, name);
  for (const name of ['create_ab_test', 'update_ab_test', 'start_ab_test', 'stop_ab_test', 'declare_ab_winner', 'delete_ab_draft']) assert.equal(by(name).annotations.readOnlyHint, false, name);
  assert.equal(by('delete_ab_draft').annotations.destructiveHint, true);
  assert.equal(by('start_ab_test').annotations.openWorldHint, true);
  for (const name of AB_TOOLS) assert.ok(!/[–—]/.test(by(name).description + JSON.stringify(by(name).inputSchema)), `${name}: no dashes`);
});

test('create_ab_test makes a draft, by the agent, with the middleware matcher for only that page', async () => {
  const { env } = await setup();
  const r = await tool(env, 'create_ab_test', TEST);
  assert.equal(r.isError, false, JSON.stringify(r.data));
  const t = r.data.test;
  assert.deepEqual([t.status, t.controlPath, t.variants.map((v: any) => [v.key, v.path, v.weight])], ['draft', '/pricing', [['a', '/pricing', 50], ['b', '/pricing-b', 50]]]);
  assert.equal(t.createdBy, 'master key');
  assert.deepEqual(r.data.setup.middleware.config, { runtime: 'edge', matcher: ['/pricing', '/pricing/'] });
  assert.equal(r.data.setup.variantPages[0].path, '/pricing-b');
  const bad = await tool(env, 'create_ab_test', { ...TEST, variants: [{}, { path: '/pricing' }] });
  assert.equal(bad.isError, true);
  assert.match(bad.data.error, /own page/);
  assert.equal(bad.data.field, 'variants.1.path');
});

test('start_ab_test refuses until the variant page is live, noindex and canonical to the original, then starts it', async () => {
  const pages: Record<string, Page> = { '/pricing': {}, '/pricing-b': { body: '<html><head><title>B</title></head></html>' } };
  const { env, calls } = await setup(pages);
  const id = (await tool(env, 'create_ab_test', TEST)).data.test.id;
  let r = await tool(env, 'start_ab_test', { testId: id });
  assert.equal(r.isError, true);
  assert.match(r.data.error, /not ready/);
  assert.equal(r.data.problems.length, 2, JSON.stringify(r.data.problems));
  assert.ok(r.data.problems.some((p: string) => /not noindex/.test(p)) && r.data.problems.some((p: string) => /canonical/.test(p)));
  assert.ok(calls.includes('https://sample.test/pricing-b'), 'the live page was read from the site\'s own domain');

  pages['/pricing-b'] = { status: 404 };
  r = await tool(env, 'start_ab_test', { testId: id });
  assert.ok(r.data.problems.some((p: string) => /answers 404/.test(p)));

  pages['/pricing-b'] = { body: '<html><head><link href="/other" rel="canonical"></head></html>', headers: { 'x-robots-tag': 'noindex' } };
  r = await tool(env, 'start_ab_test', { testId: id });
  assert.deepEqual(r.data.problems, ['/pricing-b needs <link rel="canonical"> pointing to /pricing (it points to /other).']);

  pages['/pricing-b'] = { body: GOOD };
  r = await tool(env, 'start_ab_test', { testId: id });
  assert.equal(r.isError, false, JSON.stringify(r.data));
  assert.equal(r.data.test.status, 'running');
  assert.equal((await tool(env, 'list_ab_tests')).data.tests[0].status, 'running');
});

test('get_ab_test: split.ok turns false when visitors to the original page are not being given a version', async () => {
  const { q, env, clock } = await setup();
  const id = (await tool(env, 'create_ab_test', TEST)).data.test.id;
  assert.equal((await tool(env, 'start_ab_test', { testId: id })).isError, false);
  const later = new Date(NOW.getTime() + 3_600_000);
  for (let i = 0; i < 4; i++) await pageview(q, later, 'u' + i, null);
  clock.now = new Date(NOW.getTime() + 7_200_000);
  let r = await tool(env, 'get_ab_test', { testId: id });
  assert.deepEqual(r.data.results.split, { assigned: 0, unassigned: 4, ok: true }, 'fewer than 5 is not yet a warning');
  await pageview(q, later, 'u4', null, '/pricing/');
  r = await tool(env, 'get_ab_test', { testId: id });
  assert.deepEqual(r.data.results.split, { assigned: 0, unassigned: 5, ok: false }, 'the trailing slash path counts as the page');
  for (let i = 0; i < 6; i++) await pageview(q, later, 'a' + i, { [id]: i % 2 ? 'a' : 'b' });
  await pageview(q, later, 'other', null, '/about');
  r = await tool(env, 'get_ab_test', { testId: id });
  assert.deepEqual(r.data.results.split, { assigned: 6, unassigned: 5, ok: true }, 'most visitors split, other pages ignored');
  for (let i = 0; i < 10; i++) await pageview(q, later, 'late' + i, { consent: 'late' });
  r = await tool(env, 'get_ab_test', { testId: id });
  assert.deepEqual(r.data.results.split, { assigned: 6, unassigned: 5, ok: true }, 'pageviews served before consent are not counted either way');
  assert.deepEqual(r.data.setup.middleware.config.matcher, ['/pricing', '/pricing/']);
});

test('update, stop, declare winner and delete follow the page rules', async () => {
  const { env } = await setup({ '/pricing': {}, '/pricing-b': { body: GOOD }, '/pricing-c': { body: GOOD } });
  const id = (await tool(env, 'create_ab_test', TEST)).data.test.id;
  let r = await tool(env, 'update_ab_test', { testId: id, ...TEST, variants: [{ weight: 40 }, { path: '/pricing-b', weight: 30 }, { path: '/pricing-c', weight: 30 }] });
  assert.equal(r.isError, false, JSON.stringify(r.data));
  assert.deepEqual(r.data.test.variants.map((v: any) => v.weight), [40, 30, 30]);
  assert.match((await tool(env, 'stop_ab_test', { testId: id })).data.error, /Only a running test/);
  assert.equal((await tool(env, 'start_ab_test', { testId: id })).isError, false);
  assert.match((await tool(env, 'update_ab_test', { testId: id, ...TEST })).data.error, /Only a draft/);
  assert.match((await tool(env, 'delete_ab_draft', { testId: id })).data.error, /Only a draft/);
  r = await tool(env, 'stop_ab_test', { testId: id });
  assert.equal(r.data.test.status, 'stopped');
  assert.match(r.data.next, /remove middleware\.ts/i);
  assert.equal((await tool(env, 'declare_ab_winner', { testId: id, key: 'd' })).isError, true, 'key is a, b or c');
  r = await tool(env, 'declare_ab_winner', { testId: id, key: 'c' });
  assert.deepEqual([r.data.test.status, r.data.test.winner], ['won', 'c']);
  const draft = (await tool(env, 'create_ab_test', { ...TEST, name: 'Another' })).data.test.id;
  assert.deepEqual((await tool(env, 'delete_ab_draft', { testId: draft })).data, { ok: true, deleted: draft });
  assert.match((await tool(env, 'get_ab_test', { testId: draft })).data.error, /no A\/B test/);
});

test('a read only key reads tests and heatmaps but cannot create or start', async () => {
  const { env } = await setup();
  const { signIn } = await import('./helpers.ts');
  const cookie = await signIn(env);
  const res = await handle(new Request(`${SITE}/admin/api/agent-keys`, { method: 'POST', headers: { origin: SITE, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'reader', scope: 'read' }) }), env);
  const key = ((await res.json()) as any).secret as string;
  assert.equal((await tool(env, 'list_ab_tests', {}, key)).isError, false);
  assert.equal((await tool(env, 'get_heatmap', {}, key)).isError, false);
  assert.equal((await tool(env, 'create_ab_test', TEST, key)).data.error, 'This key is read only.');
});

test('get_heatmap: the most clicked elements and scroll bands for a page and device', async () => {
  const { q, env } = await setup();
  const day = new Date(NOW.getTime() - 2 * 86_400_000).toISOString();
  for (const [s, n] of [['#hero-cta', 3], ['nav > a:nth-of-type(2)', 1]] as const) {
    for (let i = 0; i < n; i++) await q(`INSERT INTO a_heat_clicks (ts, env, path, device, selector, rx, ry, px, py, doc_h) VALUES ($1, 'production', '/pricing', 'desktop', $2, 0.5, 0.5, 0.4, 300, 2000)`, [day, s]);
  }
  const r = await tool(env, 'get_heatmap', { path: '/pricing', device: 'desktop', days: 7 });
  assert.equal(r.isError, false, JSON.stringify(r.data));
  assert.deepEqual([r.data.path, r.data.clicks, r.data.elements[0].s, r.data.elements[0].count], ['/pricing', 4, '#hero-cta', 3]);
  assert.deepEqual(r.data.scroll.bands.map((b: any) => b.pct), [25, 50, 75, 100]);
  assert.match((await tool(env, 'get_heatmap', { path: 'pricing' })).data.error, /starts with \//);
});
