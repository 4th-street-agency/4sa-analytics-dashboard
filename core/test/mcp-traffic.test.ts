// The two agent tools over traffic.ts: get_traffic and list_leads. Read only, free, no visitor identified, and a bad
// window answers as a tool error with the dashboard's own words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../server/router.ts';
import { leadKinds, timezone, windowOf } from '../server/data.ts';
import { getTraffic } from '../server/traffic.ts';
import { nowOf, type Env, type Query } from '../server/shared.ts';
import { makeEnv, newDb, signIn, NOW, SITE } from './helpers.ts';

const MASTER = 'mcp-key-for-tests-0123456789-abcdefgh';

async function setup() {
  const { q } = await newDb();
  const env = makeEnv(q, { ANALYTICS_MCP_KEY: MASTER });
  return { q, env };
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
async function seed(q: Query) {
  const day = (d: number, h = 15) => new Date(NOW.getTime() - d * 86_400_000 + (h - 17) * 3_600_000).toISOString();
  const ev = (ts: string, visitor: string, type: string, path: string, extra: Record<string, unknown> = {}) =>
    q(`INSERT INTO a_events (ts, env, visitor, session, type, path, is_test, is_internal, utm_source, lead_kind, lead_target) VALUES ($1, 'production', $2, $3, $4, $5, false, false, $6, $7, $8)`,
      [ts, visitor, 's-' + visitor, type, path, extra.utm ?? null, extra.kind ?? null, extra.target ?? null]);
  await ev(day(2), 'v1', 'pageview', '/', { utm: 'newsletter' });
  await ev(day(2, 16), 'v1', 'lead', '/', { kind: 'call', target: 'tel:+15555550100' });
  await ev(day(3), 'v2', 'pageview', '/pricing');
}

test('a read key lists both tools as read only and each call answers ok', async () => {
  const { q, env } = await setup();
  await seed(q);
  const cookie = await signIn(env);
  const made = await handle(new Request(`${SITE}/admin/api/agent-keys`, { method: 'POST', headers: { origin: SITE, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Reader', scope: 'read' }) }), env);
  const secret = ((await made.json()) as any).secret as string;
  const tools = (await rpc(env, secret, 'tools/list')).result.tools as any[];
  for (const name of ['get_traffic', 'list_leads']) {
    const t = tools.find(x => x.name === name);
    assert.ok(t, name);
    assert.equal(t.annotations.readOnlyHint, true, name);
    const r = await tool(env, name, {}, secret);
    assert.equal(r.isError, false, JSON.stringify(r.data));
    assert.equal(r.data.ok, true, name);
  }
});

test('get_traffic by source answers the window, totals, previous and rows, equal to getTraffic', async () => {
  const { q, env } = await setup();
  await seed(q);
  const r = await tool(env, 'get_traffic', { by: 'source', days: 28 });
  assert.equal(r.isError, false, JSON.stringify(r.data));
  for (const k of ['window', 'totals', 'previous', 'rows']) assert.ok(k in r.data, k);
  const tz = timezone(env), w = windowOf(new URL('https://x/?p=28'), nowOf(env), tz);
  assert.ok(typeof w !== 'string');
  const direct = await getTraffic(q, { env: 'production', w: w as any, tz, kinds: leadKinds(env) }, 'source');
  assert.deepEqual(r.data.totals, direct.totals);
  assert.deepEqual(r.data.previous, direct.previous);
  assert.deepEqual(r.data.rows, direct.rows);
  assert.ok(r.data.totals.visitors >= 2);
});

test('bad windows answer a tool error with the dashboard words, and days over 365 is refused by the schema', async () => {
  const { env } = await setup();
  for (const name of ['get_traffic', 'list_leads']) {
    const a = await tool(env, name, { from: '2026-10-10', to: '2026-10-01' });
    assert.deepEqual([a.isError, a.data.error], [true, 'from must be on or before to.'], name);
    const b = await tool(env, name, { from: '2026-10-01', to: '2026-12-01' });
    assert.deepEqual([b.isError, b.data.error], [true, 'to cannot be in the future.'], name);
    const c = await tool(env, name, { from: '2026-10-01' });
    assert.deepEqual([c.isError, c.data.error], [true, 'Use from and to as YYYY-MM-DD.'], name);
  }
  const tools = (await rpc(env, MASTER, 'tools/list')).result.tools as any[];
  const g = tools.find(t => t.name === 'get_traffic'), l = tools.find(t => t.name === 'list_leads');
  assert.equal(g.inputSchema.properties.days.maximum, 365);
  assert.equal(l.inputSchema.properties.days.maximum, 365);
  assert.deepEqual([l.inputSchema.properties.limit.minimum, l.inputSchema.properties.limit.maximum], [1, 500]);
  // The call itself is refused too: arguments are checked against the schema before a tool runs.
  for (const name of ['get_traffic', 'list_leads']) {
    const over = await tool(env, name, { days: 400 });
    assert.equal(over.isError, true, `${name}: 400 days is refused`);
    assert.match(over.data.error, /at most 365/);
  }
  const many = await tool(env, 'list_leads', { limit: 501 });
  assert.equal(many.isError, true, 'list_leads: limit 501 is refused');
});

test('list_leads answers the leads without any visitor id', async () => {
  const { q, env } = await setup();
  await seed(q);
  const r = await tool(env, 'list_leads', { days: 28 });
  assert.equal(r.isError, false, JSON.stringify(r.data));
  assert.equal(r.data.count, 1);
  assert.equal(r.data.leads[0].kind, 'call');
  assert.ok(!JSON.stringify(r.data).includes('v1'));
});

test('descriptions name no vendor, end with Free., and carry no dashes', async () => {
  const { env } = await setup();
  const tools = (await rpc(env, MASTER, 'tools/list')).result.tools as any[];
  for (const name of ['get_traffic', 'list_leads']) {
    const t = tools.find(x => x.name === name);
    assert.ok(!/claude|codex|anthropic|openai|dataforseo|firecrawl/i.test(t.description), name);
    assert.ok(t.description.endsWith('Free.'), name);
    assert.ok(!/[–—]/.test(t.description + JSON.stringify(t.inputSchema)), name);
  }
});

test('INSTRUCTIONS names the A/B tools and the traffic tools', async () => {
  const { env } = await setup();
  const r = await rpc(env, MASTER, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  const i = r.result.instructions as string;
  for (const t of ['list_ab_tests', 'get_ab_test', 'get_traffic', 'list_leads']) assert.ok(i.includes(t), t);
});
