// Agent access (Workstream 6): the per-site MCP endpoint. Every tool is a thin wrapper over a module that already has its
// own tests, so these tests check the protocol, the key, the tool list, that a wrapper does what the page does, and that
// money tools stop where the page stops them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGap } from '../server/gaps.ts';
import { handle } from '../server/router.ts';
import { moduleStatus } from '../server/keys.ts';
import { LOGIN_WRONG } from '../server/dataforseo.ts';
import { record } from '../server/spend.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

const KEY = 'mcp-key-for-tests-0123456789-abcdefgh';
const TOOLS = ['get_client', 'get_client_modules', 'search_queries', 'sync_gsc', 'list_gaps', 'get_gap', 'create_gap', 'update_gap', 'schedule_gap', 'list_calendar',
  'get_content_pipeline', 'push_to_notion', 'inspect_notion_database', 'get_brief', 'research_keywords', 'get_keyword_data', 'list_keyword_targets', 'reject_keyword_target',
  'refresh_keyword_targets', 'get_topic_map', 'suggest_competitors', 'get_war_room', 'refresh_war_room', 'get_domain_authority', 'get_stored_authority',
  'refresh_domain_authority', 'get_site_health', 'run_site_audit', 'list_ai_citations', 'get_prompt_detail', 'add_target_prompts', 'update_target_prompt', 'delete_target_prompt', 'set_prompt_settings', 'run_ai_platform_prompts', 'find_platform_divergence',
  'list_alerts', 'get_client_content', 'index_client_site', 'list_audits', 'get_audit', 'create_audit', 'suggest_audit_prompts',
  'list_ab_tests', 'get_ab_test', 'create_ab_test', 'update_ab_test', 'start_ab_test', 'stop_ab_test', 'declare_ab_winner', 'delete_ab_draft', 'get_heatmap',
  'list_review_comments', 'resolve_review_comment'];
// The tools that can spend money on the site's own accounts. Their descriptions say so.
const PAID = ['research_keywords', 'get_keyword_data', 'refresh_keyword_targets', 'refresh_war_room', 'get_domain_authority', 'refresh_domain_authority', 'run_site_audit',
  'run_ai_platform_prompts', 'index_client_site', 'create_audit', 'suggest_audit_prompts', 'get_client_content', 'get_brief'];

async function setup(over: Partial<Env> = {}) {
  const { q } = await newDb();
  const env = makeEnv(q, { ANALYTICS_MCP_KEY: KEY, ...over });
  return { q, env };
}

async function post(env: Env, body: unknown, key: string | null = KEY, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...extra };
  if (key !== null) headers.authorization = `Bearer ${key}`;
  const res = await handle(new Request(`${SITE}/admin/api/mcp`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }), env);
  const raw = await res.text();
  return { status: res.status, raw, body: raw ? JSON.parse(raw) : null };
}
let nextId = 1;
const rpc = (env: Env, method: string, params?: unknown) => post(env, { jsonrpc: '2.0', id: nextId++, method, ...(params === undefined ? {} : { params }) });
/** Calls one tool and returns the parsed result: { isError, data }. */
async function tool(env: Env, name: string, args: Record<string, unknown> = {}) {
  const r = await rpc(env, 'tools/call', { name, arguments: args });
  assert.equal(r.status, 200, `${name}: ${r.raw}`);
  assert.equal(r.body.error, undefined, `${name} is a tool result, not a protocol error: ${r.raw}`);
  const res = r.body.result;
  assert.equal(res.content[0].type, 'text');
  return { isError: !!res.isError, data: JSON.parse(res.content[0].text) as any };
}

test('no key set is 503, a wrong key is 401, and neither touches the database', async () => {
  const { q, env } = await setup();
  const unset = { ...env, ANALYTICS_MCP_KEY: undefined };
  assert.equal((await post(unset, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 503, 'unset: refused, never open');
  assert.equal((await post({ ...env, ANALYTICS_MCP_KEY: '   ' }, { jsonrpc: '2.0', id: 1, method: 'ping' }, '   ')).status, 503, 'a blank key is unset');
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  assert.equal((await post(env, ping, 'wrong-key')).status, 401);
  assert.equal((await post(env, ping, null)).status, 401, 'no header');
  assert.equal((await post(env, ping, KEY.slice(0, -1))).status, 401, 'a prefix of the key');
  assert.equal((await post(env, ping, KEY + 'x')).status, 401, 'the key and more');
  assert.equal((await post(env, ping, '', { authorization: `Basic ${KEY}` })).status, 401, 'another scheme');
  const cookie = await signIn(env);
  const signedIn = await handle(new Request(`${SITE}/admin/api/mcp`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(ping) }), env);
  assert.equal(signedIn.status, 401, 'a browser session is not the key');
  const refused = await post(env, ping, 'wrong-key');
  assert.deepEqual(refused.body.error.code, -32001);
  assert.ok(!refused.raw.includes(KEY), 'the key is never echoed');
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_mcp_calls`))[0]!.n, 0, 'a refused call is not a tool call');
  assert.equal((await post(env, ping)).status, 200, 'the right key');
  // An agent is not a browser: a foreign Origin header does not matter.
  assert.equal((await post(env, ping, KEY, { origin: 'https://elsewhere.test' })).status, 200);
});

test('only POST is answered, after the key', async () => {
  const { env } = await setup();
  for (const method of ['GET', 'DELETE']) {
    const res = await handle(new Request(`${SITE}/admin/api/mcp`, { method, headers: { authorization: `Bearer ${KEY}` } }), env);
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'POST');
  }
  const noKey = await handle(new Request(`${SITE}/admin/api/mcp`, { method: 'GET' }), env);
  assert.equal(noKey.status, 401, 'the key comes first');
});

test('initialize answers the protocol version and server info; initialized and ping work', async () => {
  const { env } = await setup();
  const init = await rpc(env, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.status, 200);
  assert.equal(init.body.jsonrpc, '2.0');
  assert.equal(init.body.id, nextId - 1);
  assert.equal(init.body.result.protocolVersion, '2025-03-26', 'a version we speak is echoed');
  assert.ok(init.body.result.capabilities.tools, 'tools are offered');
  assert.equal(typeof init.body.result.serverInfo.name, 'string');
  assert.equal(typeof init.body.result.serverInfo.version, 'string');
  assert.equal(typeof init.body.result.instructions, 'string');
  const other = await rpc(env, 'initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(other.body.result.protocolVersion, '2025-06-18', 'an unknown version gets the newest we speak');
  const note = await post(env, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.deepEqual([note.status, note.raw], [202, ''], 'a notification has no answer');
  const ping = await rpc(env, 'ping');
  assert.deepEqual(ping.body.result, {});
});

test('tools/list is exactly the planned tools, each with a description and an input schema', async () => {
  const { env } = await setup();
  const r = await rpc(env, 'tools/list');
  const tools = r.body.result.tools as Array<{ name: string; description: string; inputSchema: any; annotations?: any }>;
  assert.deepEqual(tools.map(t => t.name), TOOLS);
  assert.equal(new Set(tools.map(t => t.name)).size, TOOLS.length, 'no tool twice');
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.ok(t.inputSchema.properties && typeof t.inputSchema.properties === 'object', `${t.name} has properties`);
    for (const need of t.inputSchema.required || []) assert.ok(need in t.inputSchema.properties, `${t.name}: ${need} is described`);
    for (const [k, p] of Object.entries<any>(t.inputSchema.properties)) assert.ok(p.description, `${t.name}.${k} has a description`);
    assert.ok(t.description.length > 30, `${t.name} says what it does`);
    assert.ok(!new RegExp('[\\u2013\\u2014]').test(t.description + JSON.stringify(t.inputSchema)), `${t.name}: no dashes`);
    assert.ok(!/clientId|slug/.test(JSON.stringify(t.inputSchema)), `${t.name}: one client per install, so no client argument`);
  }
  for (const name of PAID) assert.match(tools.find(t => t.name === name)!.description, /\bCosts\b|\bCosts a\b|Spends|spends/, `${name} says what it costs`);
  for (const name of ['get_client', 'list_gaps', 'get_gap', 'get_war_room', 'get_topic_map', 'get_stored_authority']) {
    assert.match(tools.find(t => t.name === name)!.description, /Free\./, `${name} says it is free`);
  }
});

test('an unknown tool, an unknown method and a broken request are JSON-RPC errors', async () => {
  const { q, env } = await setup();
  const t = await rpc(env, 'tools/call', { name: 'list_clients', arguments: {} });
  assert.equal(t.status, 200);
  assert.equal(t.body.error.code, -32602);
  assert.match(t.body.error.message, /Unknown tool: list_clients/);
  assert.equal(t.body.result, undefined);
  const m = await rpc(env, 'resources/list');
  assert.equal(m.body.error.code, -32601);
  assert.match(m.body.error.message, /resources\/list/);
  const bad = await post(env, '{not json');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, -32700);
  assert.equal(bad.body.id, null);
  const shape = await post(env, { id: 3, method: 'ping' });
  assert.equal(shape.body.error.code, -32600, 'jsonrpc 2.0 is required');
  const noName = await rpc(env, 'tools/call', { arguments: {} });
  assert.equal(noName.body.error.code, -32602);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_mcp_calls`))[0]!.n, 0, 'an unknown tool is not logged under its made-up name');
  const batch = await post(env, [{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 'b', method: 'nope' }]);
  assert.equal(batch.status, 200);
  assert.deepEqual(batch.body.map((x: any) => [x.id, x.error?.code ?? 'ok']), [['a', 'ok'], ['b', -32601]], 'a batch answers each request and skips notifications');
});

test('list_gaps then update_gap moves a suggestion the way the page does', async () => {
  const { q, env } = await setup();
  const cookie = await signIn(env);
  const a = await createGap(q, env, { title: 'Write about garage door springs', summary: 'People ask.', priority: 'p2' }, 'person@sample.test');
  const b = await createGap(q, env, { title: 'Write about garage door openers', summary: 'People ask.', priority: 'p2' }, 'person@sample.test');
  assert.ok(a.ok && b.ok);

  const listed = await tool(env, 'list_gaps', {});
  assert.equal(listed.isError, false);
  assert.deepEqual(listed.data.gaps.map((g: any) => g.id).sort(), [a.gap.id, b.gap.id].sort());
  assert.equal(listed.data.counts.suggested, 2);
  assert.deepEqual((await tool(env, 'list_gaps', { status: 'in_progress' })).data.gaps, []);

  // The page: PUT content/suggestions?id= with the same body.
  const body = { status: 'published', published_url: 'https://sample.test/springs' };
  const page = await handle(new Request(`${SITE}/admin/api/content/suggestions?id=${a.gap.id}`, {
    method: 'PUT', headers: { cookie, 'content-type': 'application/json', origin: SITE }, body: JSON.stringify(body)
  }), env);
  const pageGap = ((await page.json()) as any).gap;
  const moved = await tool(env, 'update_gap', { gapId: b.gap.id, status: 'published', publishedUrl: 'https://sample.test/springs' });
  assert.equal(moved.isError, false);
  const gap = moved.data.gap;
  assert.equal(gap.status, 'published');
  for (const k of ['status', 'publishedAt', 'measureAfter', 'publishedUrl', 'priority', 'updatedAt'] as const) assert.equal(gap[k], pageGap[k], k);
  assert.ok(gap.measureAfter, 'publishing schedules the measurement, as on the page');
  assert.equal((await tool(env, 'get_gap', { gapId: String(b.gap.id) })).data.gap.status, 'published', 'a number sent as text still works');

  const bad = await tool(env, 'update_gap', { gapId: b.gap.id, path: 'services' });
  assert.equal(bad.isError, true);
  assert.equal(bad.data.error, 'Write the page path the way it appears after the domain, starting with /, such as /services.', 'the page\'s own message');
  assert.equal(bad.data.field, 'path');
  const missing = await tool(env, 'get_gap', { gapId: 9999 });
  assert.deepEqual([missing.isError, missing.data.error], [true, 'That suggestion no longer exists. Reload the page.']);

  const made = await tool(env, 'create_gap', { title: 'Compare spring brands', summary: 'A gap.', priority: 'p1', evidence: { queries: ['spring brands'] } });
  assert.equal(made.isError, false);
  assert.equal(made.data.gap.createdBy, 'Agent access');
  assert.deepEqual(made.data.gap.evidence, { queries: ['spring brands'] });
  const scheduled = await tool(env, 'schedule_gap', { gapId: made.data.gap.id, targetDate: '2026-10-28' });
  assert.equal(scheduled.data.gap.targetDate, '2026-10-28');
  const month = await tool(env, 'list_calendar', { month: '2026-10' });
  const due = month.data.days.find((d: any) => d.day === '2026-10-28');
  assert.deepEqual(due.gaps.map((g: any) => g.id), [made.data.gap.id]);
  assert.equal(due.gaps[0].overdue, false);
  assert.deepEqual(month.data.days.find((d: any) => d.day === '2026-10-21').gaps.map((g: any) => g.dateKind), ['published', 'published'], 'a published suggestion is on its publish day');
  const cleared = await tool(env, 'schedule_gap', { gapId: made.data.gap.id });
  assert.equal(cleared.data.gap.targetDate, null, 'leaving the date out clears it');
  const pipe = await tool(env, 'get_content_pipeline', {});
  assert.deepEqual(pipe.data.counts, { suggested: 1, in_progress: 0, published: 2, dismissed: 0 });
  await tool(env, 'schedule_gap', { gapId: made.data.gap.id, targetDate: '2026-11-03' });
  assert.deepEqual((await tool(env, 'get_content_pipeline', {})).data.next.map((g: any) => [g.id, g.targetDate]), [[made.data.gap.id, '2026-11-03']]);
});

const CAPPED = 'The monthly limit of 1 keyword lookup is reached. They start again on the 1st.';
test('a paid tool refuses past its cap with the page\'s own message', async () => {
  const fetched: string[] = [];
  const fetchSpy = (async (url: string | URL | Request) => { fetched.push(String(url)); throw new Error('no call should be made'); }) as typeof fetch;
  const { q, env } = await setup({ DATAFORSEO_LOGIN: 'login@sample.test', DATAFORSEO_PASSWORD: 'pw-test-value', ANALYTICS_DATAFORSEO_MONTHLY_CALLS: '1', fetch: fetchSpy,
    MONID_API_KEY: 'monid-test-value', ANALYTICS_MONID_MONTHLY_CAP: '1' });
  await record(q, env, 'dataforseo', 1, 0);
  await record(q, env, 'monid', 10, 1_000_000);
  await q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ('2026-10-18', 'garage door repair', 'https://sample.test/repair', 'mobile', 10, 200, 0.05, 4)`);
  const cookie = await signIn(env);
  const pageSays = async (path: string, init: RequestInit) => {
    const res = await handle(new Request(`${SITE}/admin/api/${path}`, { ...init, headers: { cookie, 'content-type': 'application/json', origin: SITE } }), env);
    return ((await res.json()) as any).message as string;
  };

  const r = await tool(env, 'research_keywords', { seed: 'garage door' });
  assert.equal(r.isError, true);
  assert.equal(r.data.error, CAPPED);
  assert.equal(r.data.error, await pageSays('content/keywords?action=research', { method: 'POST', body: JSON.stringify({ seed: 'garage door' }) }), 'the same words as the page');

  const k = await tool(env, 'get_keyword_data', { keywords: ['garage door repair'] });
  assert.equal(k.isError, true);
  assert.equal(k.data.error, CAPPED);
  assert.deepEqual(k.data.keywords, [], 'no number is shown as zero');

  const auth = await tool(env, 'refresh_domain_authority', {});
  assert.equal(auth.isError, true);
  assert.equal(auth.data.error, await pageSays('content/competitors?action=authority', { method: 'POST', body: '{}' }), 'authority too');
  const live = await tool(env, 'get_domain_authority', {});
  assert.equal(live.data.error, auth.data.error);

  const refresh = await tool(env, 'refresh_keyword_targets', {});
  assert.equal(refresh.isError, true);
  assert.equal(refresh.data.error, CAPPED);

  await q(`INSERT INTO a_competitors (domain, name, added_by) VALUES ('rival.test', 'Rival', 'person@sample.test')`);
  const war = await tool(env, 'refresh_war_room', {});
  assert.equal(war.isError, true);
  assert.equal(war.data.error, CAPPED);

  const prompts = await tool(env, 'run_ai_platform_prompts', {});
  assert.equal(prompts.isError, true);
  assert.equal(prompts.data.error, 'This month\'s spending cap is reached, so nothing was checked. It resets on the 1st, or raise ANALYTICS_MONID_MONTHLY_CAP.');
  assert.deepEqual(fetched, [], 'nothing was sent to a provider');
});

test('tools whose setting is missing say which setting, in the page\'s words', async () => {
  const { env } = await setup();
  const dfs = 'Add MONID_API_KEY in your hosting settings first.';
  for (const [name, args] of [['research_keywords', { seed: 'garage door' }], ['refresh_keyword_targets', {}], ['refresh_war_room', {}], ['refresh_domain_authority', {}]] as const) {
    const r = await tool(env, name, args);
    assert.deepEqual([name, r.isError, r.data.error], [name, true, dfs]);
  }
  assert.equal((await tool(env, 'run_site_audit', {})).data.error, 'Add MONID_API_KEY in the hosting settings first.');
  assert.equal((await tool(env, 'run_ai_platform_prompts', {})).data.error, 'Add MONID_API_KEY in the hosting settings first. Checks run on the site\'s own Monid account.');
  assert.match((await tool(env, 'create_audit', { domain: 'sample.test' })).data.error, /MONID_API_KEY/);
  assert.match((await tool(env, 'push_to_notion', { gapId: 1 })).data.error, /NOTION_TOKEN/);
  assert.match((await tool(env, 'inspect_notion_database', {})).data.error, /NOTION_TOKEN/);
  assert.match((await tool(env, 'sync_gsc', {})).data.error, /GOOGLE_OAUTH_CLIENT_ID/);
  assert.match((await tool(env, 'index_client_site', {})).data.error, /MONID_API_KEY.*OPENAI_API_KEY or GEMINI_API_KEY/);
  assert.match((await tool(env, 'get_client_content', { query: 'springs' })).data.error, /MONID_API_KEY.*OPENAI_API_KEY or GEMINI_API_KEY/);
  assert.match((await tool(env, 'search_queries', {})).data.error, /GOOGLE_OAUTH_CLIENT_ID/);
});

test('a failed outside call carries error and isError, never an empty success', async () => {
  const bad = (async () => new Response('{}', { status: 401 })) as typeof fetch;
  const { env } = await setup({ DATAFORSEO_LOGIN: 'login@sample.test', DATAFORSEO_PASSWORD: 'wrong-value', fetch: bad });
  const k = await tool(env, 'get_keyword_data', { keywords: ['garage door repair', 'opener'] });
  assert.equal(k.isError, true);
  assert.equal(k.data.error, LOGIN_WRONG);
  assert.equal(k.data.ok, false);
  const r = await tool(env, 'research_keywords', { seed: 'garage door' });
  assert.deepEqual([r.isError, r.data.error], [true, LOGIN_WRONG]);
  const a = await tool(env, 'get_domain_authority', { domains: ['sample.test'] });
  assert.deepEqual([a.isError, a.data.error], [true, LOGIN_WRONG]);
  const raw = await rpc(env, 'tools/call', { name: 'get_keyword_data', arguments: { keywords: ['a b c'] } });
  assert.equal(raw.body.result.isError, true, 'isError is on the MCP result itself');
});

test('arguments are checked against the schema and refused as a tool error', async () => {
  const { env } = await setup();
  const none = await tool(env, 'get_gap', {});
  assert.deepEqual([none.isError, none.data.error], [true, 'gapId is required.']);
  const text = await tool(env, 'get_gap', { gapId: 'abc' });
  assert.deepEqual([text.isError, text.data.error], [true, 'gapId must be a whole number.']);
  const range = await tool(env, 'list_gaps', { limit: 0 });
  assert.match(range.data.error, /limit must be at least 1/);
  const oneOf = await tool(env, 'list_gaps', { status: 'done' });
  assert.match(oneOf.data.error, /status must be one of/);
  const arr = await tool(env, 'get_keyword_data', { keywords: 'one' });
  assert.match(arr.data.error, /keywords must be a list/);
  const nothing = await rpc(env, 'tools/call', { name: 'list_gaps' });
  assert.equal(nothing.body.result.isError, undefined, 'arguments may be left out when none are required');
});

test('the call log keeps the tool, the time and whether it worked, never the arguments', async () => {
  const { q, env } = await setup();
  const marker = 'ZZ-private-marker-4417';
  await tool(env, 'create_gap', { title: `Write about ${marker}`, summary: `Notes ${marker}`, evidence: { secret: marker } });
  await tool(env, 'get_gap', { gapId: 987654 });
  await tool(env, 'get_keyword_data', { keywords: [marker] });
  await tool(env, 'get_gap', { gapId: 'not-a-number' });
  const rows = await q(`SELECT * FROM a_mcp_calls ORDER BY id`);
  assert.deepEqual(Object.keys(rows[0]!).sort(), ['called_at', 'id', 'key_id', 'ok', 'tool'], 'the table has no place for arguments or a key');
  assert.ok(rows.every(r => r.key_id === null), 'the master key is logged as no agent key');
  assert.deepEqual(rows.map(r => [r.tool, r.ok]), [['create_gap', true], ['get_gap', false], ['get_keyword_data', false], ['get_gap', false]]);
  assert.ok(!JSON.stringify(rows).includes(marker), 'no argument value is in the log');
  assert.equal(new Date(rows[0]!.called_at as string).toISOString(), '2026-10-21T17:00:00.000Z', 'the site clock');
  const status = (await moduleStatus(env, q)).find(m => m.key === 'mcp')!;
  assert.match(status.detail, /Last agent call Oct 21, 2026/, 'the Connections row shows the last call');
});

test('get_client and get_client_modules give names and states, never a value', async () => {
  const { q, env } = await setup({ MONID_API_KEY: 'monid-secret-value-1', DATAFORSEO_LOGIN: 'dfs-login-value-2', DATAFORSEO_PASSWORD: 'dfs-password-value-3', NOTION_TOKEN: 'notion-token-value-4' });
  const c = await tool(env, 'get_client', {});
  assert.equal(c.isError, false);
  assert.equal(c.data.name, 'Sample Co');
  assert.equal(c.data.domain, 'sample.test');
  assert.equal(c.data.timezone, 'America/Chicago');
  assert.deepEqual(c.data.settings.brands, []);
  assert.equal(c.data.settings.country, 'US');
  assert.deepEqual(c.data.modules.map((m: any) => m.key), ['monid', 'google', 'keyword_data', 'site_crawl', 'pagespeed', 'notion', 'embeddings', 'mcp']);
  assert.equal(c.data.modules.find((m: any) => m.key === 'keyword_data').settings, 'MONID_API_KEY', 'the setting names');
  const everything = JSON.stringify([c, await tool(env, 'get_client_modules', {})]);
  for (const secret of [KEY, 'monid-secret-value-1', 'dfs-login-value-2', 'dfs-password-value-3', 'notion-token-value-4']) assert.ok(!everything.includes(secret), 'no setting value leaves');
  const m = await tool(env, 'get_client_modules', {});
  const renamed = { dataforseo: 'keyword_data', firecrawl: 'site_crawl' } as Record<string, string>;
  assert.deepEqual(m.data.modules, (await moduleStatus(env, q)).map(r => renamed[r.key] ? { ...r, key: renamed[r.key] } : r), 'the same rows the Connections page shows, with Keyword data and Site crawl keyed as an agent reads them');
  assert.deepEqual(m.data.modules.filter((r: any) => ['keyword_data', 'site_crawl'].includes(r.key)).map((r: any) => [r.name, r.settings]), [['Keyword data', 'MONID_API_KEY'], ['Site crawl', 'MONID_API_KEY']]);
  const others = (rows: any[]) => rows.filter(r => r.key !== 'mcp'); // that row tells the last agent call, which is this test
  assert.deepEqual(others(m.data.modules), others(c.data.modules), 'get_client lists the same rows');
  assert.equal(m.data.spend.dataforseo, undefined, 'spend keeps Monid only');
  assert.deepEqual(m.data.spend.monid, { month: 0, cap: 5 });
});

test('search, keyword, authority, health, citation and audit reads come from stored data', async () => {
  const { q, env } = await setup();
  // Search Console rows: two queries, two windows.
  const row = (day: string, query: string, page: string, clicks: number, impressions: number, position: number) =>
    q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ($1::date, $2, $3, 'mobile', $4, $5, $6, $7)`, [day, query, page, clicks, impressions, clicks / impressions, position]);
  await row('2026-10-18', 'garage door repair', 'https://sample.test/repair', 10, 200, 4);
  await row('2026-10-19', 'garage door repair', 'https://sample.test/repair', 20, 300, 5);
  await row('2026-10-19', 'opener noise', 'https://sample.test/opener', 0, 100, 12);
  await row('2026-09-10', 'garage door repair', 'https://sample.test/repair', 5, 100, 8);
  await q(`UPDATE a_google SET grant_sealed = 'x', property = 'sc-domain:sample.test' WHERE id = 1`);
  const s = await tool({ ...env, GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret' }, 'search_queries', { days: 28 });
  assert.equal(s.isError, false);
  assert.deepEqual(s.data.queries.map((x: any) => [x.query, x.clicks, x.impressions, x.position]), [['garage door repair', 30, 500, 4.6], ['opener noise', 0, 100, 12]]);
  assert.equal(s.data.to, '2026-10-19');
  assert.equal(s.data.queries[0].ctr, 0.06);
  const t = await tool(env, 'search_queries', { view: 'totals' });
  assert.deepEqual([t.data.totals.clicks, t.data.totals.impressions, t.data.totals.prev.clicks], [30, 600, 5]);
  const p = await tool(env, 'search_queries', { view: 'pages', limit: 1 });
  assert.deepEqual(p.data.pages.map((x: any) => x.page), ['https://sample.test/repair']);

  // Keywords: targets, reject, topics.
  await q(`INSERT INTO a_keyword_targets (keyword, action) VALUES ('garage door spring cost', 'write'), ('garage door spring types', 'write'), ('opener noise', 'improve')`);
  await q(`INSERT INTO a_keywords (keyword, volume, difficulty, cpc) VALUES ('garage door spring cost', 900, 20, 2.1), ('garage door spring types', 300, 30, 1.1)`);
  const l = await tool(env, 'list_keyword_targets', {});
  assert.deepEqual(l.data.targets.map((x: any) => x.keyword), ['garage door spring cost', 'garage door spring types', 'opener noise']);
  assert.deepEqual((await tool(env, 'list_keyword_targets', { action: 'improve' })).data.targets.map((x: any) => x.keyword), ['opener noise']);
  assert.deepEqual((await tool(env, 'get_topic_map', {})).data.topics.map((x: any) => x.keywords.length), [2]);
  const rej = await tool(env, 'reject_keyword_target', { keyword: 'Garage Door Spring Types' });
  assert.deepEqual([rej.isError, rej.data.status], [false, 'rejected']);
  assert.equal((await tool(env, 'list_keyword_targets', {})).data.targets.length, 2);
  assert.equal((await tool(env, 'list_keyword_targets', { status: 'rejected' })).data.targets.length, 1);
  assert.equal((await tool(env, 'reject_keyword_target', { keyword: 'not a target' })).data.error, 'That keyword is not in this site\'s search data. Reload the page.');

  // Authority and the war room: stored data only.
  await q(`INSERT INTO a_competitors (domain, name, added_by) VALUES ('rival.test', 'Rival', 'person@sample.test')`);
  await q(`INSERT INTO a_authority (domain, rank, backlinks, referring_domains, fetched_at) VALUES ('sample.test', 12, 340, 40, now())`);
  assert.deepEqual((await tool(env, 'get_stored_authority', {})).data.authority.map((x: any) => [x.domain, x.rank]), [['sample.test', 12]]);
  const war = await tool(env, 'get_war_room', {});
  assert.equal(war.isError, false);
  assert.deepEqual(war.data.competitors.map((c: any) => c.domain), ['rival.test']);
  assert.equal(war.data.site.domain, 'sample.test');
  assert.deepEqual((await tool(env, 'suggest_competitors', {})).data.suggested, []);

  // Health.
  await q(`INSERT INTO a_site_issues (kind, url, severity, detail) VALUES ('broken-page', 'https://sample.test/old', 'high', '{"status":404,"impressions":90}'), ('missing-title', 'https://sample.test/x', 'low', '{}')`);
  const h = await tool(env, 'get_site_health', {});
  assert.deepEqual(h.data.counts, { open: 2, high: 1, medium: 0, low: 1 });
  assert.deepEqual((await tool(env, 'get_site_health', { severity: 'high' })).data.issues.map((i: any) => i.url), ['https://sample.test/old']);

  // AI citations: a failed check is shown with its error and left out of the shares.
  await q(`INSERT INTO a_prompts (id, text, engines, created_by) VALUES ('p1', 'Who repairs garage doors near me?', ARRAY['chatgpt','perplexity'], 'owner@sample.test')`);
  const run = (engine: string, at: string, ok: boolean, cited: boolean | null, sources: unknown, error: string | null = null) =>
    q(`INSERT INTO a_prompt_runs (prompt_id, engine, checked_at, ok, error, cited, named, sources, brands, excerpt) VALUES ('p1', $1, $2::timestamptz, $3, $4, $5, NULL, $6::jsonb, '[]'::jsonb, $7)`,
      [engine, at, ok, error, cited, JSON.stringify(sources), ok ? 'Rival Garage Doors is a good choice.' : null]);
  await run('chatgpt', '2026-10-20T12:00:00Z', true, true, [{ domain: 'sample.test', url: 'https://sample.test/', title: 'Home' }]);
  await run('perplexity', '2026-10-20T12:00:00Z', true, false, [{ domain: 'rival.test', url: 'https://rival.test/', title: 'Rival' }]);
  await run('perplexity', '2026-10-19T12:00:00Z', false, null, [], 'Perplexity timed out (504).');
  const sum = await tool(env, 'list_ai_citations', {});
  assert.deepEqual([sum.data.summary.checks, sum.data.summary.cited, sum.data.summary.citedShare, sum.data.summary.failed], [2, 1, 50, 1], 'the failed call is in neither count');
  assert.equal(sum.data.errors[0].error, 'Perplexity timed out (504).', 'the error field is kept');
  assert.deepEqual((await tool(env, 'list_ai_citations', { view: 'by-platform' })).data.platforms.map((x: any) => [x.engine, x.checks, x.failed, x.cited]), [['chatgpt', 1, 0, 1], ['perplexity', 1, 1, 0]]);
  assert.deepEqual((await tool(env, 'list_ai_citations', { view: 'cited-domains' })).data.domains.map((x: any) => [x.domain, x.answers]), [['rival.test', 1]]);
  assert.equal((await tool(env, 'list_ai_citations', { view: 'by-prompt' })).data.prompts[0].promptId, 'p1');
  const d = await tool(env, 'get_prompt_detail', { promptId: 'p1', includeAnswers: true });
  assert.equal(d.data.prompt.text, 'Who repairs garage doors near me?');
  assert.deepEqual(d.data.runs.map((r: any) => [r.engine, r.state]), [['perplexity', 'absent'], ['chatgpt', 'cited'], ['perplexity', 'none']]);
  assert.equal(d.data.runs[2].error, 'Perplexity timed out (504).');
  assert.match(d.data.runs[0].excerpt, /Rival Garage Doors/);
  assert.deepEqual(d.data.runs.map((r: any) => r.answer), [null, null, null], 'no whole answer on checks stored without one');
  await q(`UPDATE a_prompt_runs SET answer = 'Line one.' || chr(10) || 'Line two.' WHERE engine = 'perplexity' AND ok`);
  const d2 = await tool(env, 'get_prompt_detail', { promptId: 'p1', includeAnswers: true });
  assert.equal(d2.data.runs[0].answer, 'Line one.\nLine two.', 'the newest check per engine carries the whole answer');
  assert.equal((await tool(env, 'get_prompt_detail', { promptId: 'p1' })).data.runs[0].excerpt, undefined, 'answers only when asked for');
  assert.equal((await tool(env, 'get_prompt_detail', { promptId: 'nope' })).data.error, 'That prompt no longer exists. Reload the page.');
  assert.deepEqual((await tool(env, 'find_platform_divergence', {})).data.divergence.map((x: any) => [x.promptId, x.cited, x.notCited]), [['p1', ['chatgpt'], ['perplexity']]]);

  // Alerts and audits.
  await q(`INSERT INTO a_alerts (kind, identity, detail) VALUES ('ranking-drop', 'ranking-drop:garage door repair', '{"from":3,"to":9}')`);
  const al = await tool(env, 'list_alerts', {});
  assert.deepEqual(al.data.alerts.map((a: any) => [a.kind, a.detail.to]), [['ranking-drop', 9]]);
  const au = await tool(env, 'list_audits', {});
  assert.deepEqual([au.isError, au.data.audits], [false, []]);
  assert.equal((await tool(env, 'get_audit', { auditId: 5 })).data.error, 'That audit no longer exists.');
});

test('reject_keyword_target removes a query that is not a target, and puts it back', async () => {
  const { q, env } = await setup();
  const long = 'wall recipes '.repeat(12).trim();
  for (const query of ['wall recipes', long]) await q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ('2026-10-18', $1::text, 'https://sample.test/', 'mobile', 0, 20, 0, 12)`, [query]);
  const status = async () => (await q(`SELECT keyword, status FROM a_keyword_targets ORDER BY keyword`)).map(r => [r.keyword, r.status]);
  assert.deepEqual((await tool(env, 'reject_keyword_target', { keyword: 'Wall  Recipes' })).data, { ok: true, keyword: 'wall recipes', status: 'rejected' });
  assert.deepEqual((await tool(env, 'reject_keyword_target', { keyword: long, status: 'rejected' })).data.keyword, long, 'never cut');
  assert.deepEqual(await status(), [['wall recipes', 'rejected'], [long, 'rejected']]);
  assert.deepEqual((await tool(env, 'list_keyword_targets', {})).data.targets, []);
  // The rows removing made are not targets: flagged removed, with no action, and never an improve target.
  await q(`INSERT INTO a_keyword_targets (keyword, action, page, position, impressions, status) VALUES ('wall paint', 'improve', 'https://sample.test/paint', 14, 30, 'rejected'), ('wall art', 'write', NULL, NULL, NULL, 'open')`);
  for (const status of ['rejected', 'all']) {
    const rows = (await tool(env, 'list_keyword_targets', { status })).data.targets as any[];
    const by = Object.fromEntries(rows.map(x => [x.keyword, x]));
    for (const k of ['wall recipes', long]) assert.deepEqual([by[k].removed, 'action' in by[k], by[k].status], [true, false, 'rejected'], `${status}: ${k}`);
    assert.deepEqual([by['wall paint'].action, 'removed' in by['wall paint']], ['improve', false], `${status}: a rejected target keeps its action`);
  }
  assert.deepEqual((await tool(env, 'list_keyword_targets', { status: 'all', action: 'improve' })).data.targets.map((x: any) => x.keyword), ['wall paint']);
  assert.deepEqual((await tool(env, 'list_keyword_targets', { status: 'rejected', action: 'improve' })).data.total, 1);
  assert.deepEqual((await tool(env, 'list_keyword_targets', {})).data.targets.map((x: any) => x.keyword), ['wall art'], 'open: never a removed one');
  await q(`DELETE FROM a_keyword_targets WHERE keyword IN ('wall paint', 'wall art')`);
  assert.deepEqual((await tool(env, 'reject_keyword_target', { keyword: 'wall recipes', status: 'open' })).data, { ok: true, keyword: 'wall recipes', status: 'open' });
  assert.deepEqual(await status(), [[long, 'rejected']]);
  const again = await tool(env, 'reject_keyword_target', { keyword: 'wall recipes', status: 'open' });
  assert.deepEqual([again.isError, again.data.error], [true, 'That keyword is not in this site\'s search data. Reload the page.']);
  assert.equal(TOOLS.length, 54);
  const tools = (await rpc(env, 'tools/list')).body.result.tools as Array<{ name: string; description: string; inputSchema: any }>;
  const t = tools.find(x => x.name === 'reject_keyword_target')!;
  for (const word of [/keyword map/i, /targets/i, /suggestions/i, /paid refresh/i, /open/i, /puts? it back/i, /Free\./]) assert.match(t.description, word);
  assert.deepEqual(Object.keys(t.inputSchema.properties), ['keyword', 'status'], 'the same inputs');
});

test('search_queries reads Search Console as it is: removing a keyword does not change it', async () => {
  const { q, env } = await setup();
  const row = (query: string, clicks: number, impressions: number) => q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ('2026-10-18', $1::text, 'https://sample.test/', 'mobile', $2::int, $3::int, 0, 2)`, [query, clicks, impressions]);
  await row('healthy', 90, 400); await row('low one', 0, 200); await row('site:other.test', 0, 190);
  const read = async () => Promise.all(['queries', 'totals', 'pages', 'low-ctr'].map(async view => (await tool(env, 'search_queries', { view })).data));
  const before = await read();
  assert.deepEqual(before[3].queries.map((x: any) => x.query), ['low one', 'site:other.test']);
  assert.equal((await tool(env, 'reject_keyword_target', { keyword: 'low one' })).isError, false);
  assert.deepEqual(await read(), before);
});

test('a Firecrawl audit is queued and read back through the tools', async () => {
  const { env } = await setup({ FIRECRAWL_API_KEY: 'fc-test-value' });
  const made = await tool(env, 'create_audit', { domain: 'https://www.Sample.test/', prompts: ['Who repairs garage doors?'] });
  assert.equal(made.isError, false);
  assert.equal(made.data.audit.domain, 'sample.test');
  assert.equal(made.data.audit.status, 'queued');
  const again = await tool(env, 'create_audit', { domain: 'sample.test' });
  assert.deepEqual([again.isError, again.data.field], [true, 'domain'], 'the page\'s own refusal for a second audit of the same domain');
  assert.equal((await tool(env, 'create_audit', { domain: 'not a domain' })).data.error, 'Enter a public domain, for example example.com.');
  const list = await tool(env, 'list_audits', { domain: 'sample.test' });
  assert.deepEqual(list.data.audits.map((a: any) => a.id), [made.data.audit.id]);
  assert.deepEqual((await tool(env, 'list_audits', { domain: 'other.test' })).data.audits, []);
  const one = await tool(env, 'get_audit', { auditId: made.data.audit.id });
  assert.equal(one.data.audit.status, 'queued');
  const md = await tool(env, 'get_audit', { auditId: made.data.audit.id, format: 'markdown' });
  assert.match(md.data.markdown, /# AI audit: sample\.test/);
});
