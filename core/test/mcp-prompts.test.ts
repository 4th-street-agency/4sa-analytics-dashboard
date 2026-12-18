// The target prompt write tools in mcp.ts: add_target_prompts, update_target_prompt, delete_target_prompt and
// set_prompt_settings. They go through the page's own code in prompts.ts, so these tests check that they answer as the
// page does (duplicates, the limit of 50, invalid input, edits, pausing, deleting), record who made the change, spend
// and check nothing, log no arguments, and are refused to a read only key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../server/router.ts';
import { MAX_PROMPTS } from '../server/prompts.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';
import { coreToolProblems } from './core-tools.mjs';

const MASTER = 'mcp-key-for-tests-0123456789-abcdefgh';
const WRITE_TOOLS = ['add_target_prompts', 'update_target_prompt', 'delete_target_prompt', 'set_prompt_settings'];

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
async function tool(env: Env, name: string, args: Record<string, unknown>, key = MASTER) {
  const r = await rpc(env, key, 'tools/call', { name, arguments: args });
  assert.equal(r.error, undefined, `${name}: a tool result`);
  return { isError: !!r.result.isError, data: JSON.parse(r.result.content[0].text) as any };
}
async function agentKey(env: Env, label: string, scope: 'full' | 'read') {
  const cookie = await signIn(env);
  const res = await handle(new Request(`${SITE}/admin/api/agent-keys`, { method: 'POST', headers: { origin: SITE, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ label, scope }) }), env);
  return ((await res.json()) as any).secret as string;
}

test('tools/list has every core tool; the four prompt writes are not read only, and the two deletes are marked destructive', async () => {
  const { env } = await setup();
  const tools = (await rpc(env, MASTER, 'tools/list')).result.tools as any[];
  assert.deepEqual(coreToolProblems(tools.map(t => t.name)), { missing: [], twice: [] });
  for (const name of WRITE_TOOLS) {
    const t = tools.find(x => x.name === name);
    assert.ok(t, name);
    assert.equal(t.annotations.readOnlyHint, false, `${name} writes`);
    assert.match(t.description, /Free\./, `${name} says it is free`);
    assert.ok(!/[\u2013\u2014]/.test(t.description + JSON.stringify(t.inputSchema)), `${name}: no dashes`);
  }
  assert.equal(tools.find(x => x.name === 'delete_target_prompt').annotations.destructiveHint, true);
  assert.deepEqual(tools.filter(x => x.annotations.destructiveHint).map(x => x.name), ['remove_competitor', 'delete_target_prompt', 'delete_ab_draft'], 'only the deletes are destructive');
  assert.match(tools.find(x => x.name === 'add_target_prompts').description, /never runs a check and spends nothing/);
  assert.match(tools.find(x => x.name === 'delete_target_prompt').description, /stops being checked and leaves the Target prompts page\. Its checks still count toward this month's spend\./, 'the page confirm words');
});

test('add_target_prompts adds through the page rules: skips duplicates and invalid ones, records who, checks nothing', async () => {
  const { q, env } = await setup();
  const fullKey = await agentKey(env, 'Content agent', 'full');
  const r = await tool(env, 'add_target_prompts', { prompts: [
    { text: 'Who repairs   garage doors near me?', topic: 'Repair' },
    { text: 'WHO REPAIRS GARAGE DOORS NEAR ME?' },
    { text: 'Hi' },
    { text: 'Best opener for a quiet house?', engines: ['chatgpt', 'copilot'] },
    { text: 'Which engines?', engines: ['perplexity'] },
    { topic: 'No question' }
  ] }, fullKey);
  assert.equal(r.isError, false);
  assert.deepEqual(r.data.added.map((p: any) => [p.text, p.topic, p.engines]), [
    ['Who repairs garage doors near me?', 'Repair', ['chatgpt', 'gemini', 'ai-mode']],
    ['Best opener for a quiet house?', '', ['chatgpt', 'copilot']]
  ], 'spacing collapsed, default engines, engines in menu order');
  assert.deepEqual(r.data.skipped.map((s: any) => [s.index, s.reason]), [[1, 'duplicate'], [2, 'invalid'], [4, 'invalid'], [5, 'invalid']]);
  assert.equal(r.data.skipped[0].message, 'That question is already tracked.', 'the page\'s words');
  assert.match(r.data.skipped[2].message, /^Engines are /, 'a retired engine is refused, as on the page');
  assert.equal(r.data.tracked, 2);
  assert.match(r.data.note, /Nothing was checked/);
  const rows = await q(`SELECT created_by FROM a_prompts`);
  assert.deepEqual(rows.map(x => x.created_by), ['Content agent', 'Content agent'], 'the key\'s name, where the page records the email');
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_prompt_runs`))[0]!.n, 0, 'no check ran');
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_spend`))[0]!.n, 0, 'nothing was spent');
  const again = await tool(env, 'add_target_prompts', { prompts: [{ text: 'who repairs garage doors near me?' }] });
  assert.equal(again.isError, true, 'nothing added is a tool error');
  assert.equal(again.data.error, 'Nothing was added.');
  assert.equal(again.data.skipped[0].reason, 'duplicate');
  const log = await q(`SELECT * FROM a_mcp_calls ORDER BY id`);
  assert.ok(!JSON.stringify(log).includes('garage'), 'no argument is logged');
  assert.deepEqual(log.map(x => x.tool), ['add_target_prompts', 'add_target_prompts']);
  assert.equal((await tool(env, 'add_target_prompts', { prompts: [] })).isError, true, 'at least one');
  assert.equal((await tool(env, 'add_target_prompts', { prompts: ['a string'] })).isError, true, 'objects only');
});

test('add_target_prompts stops at the limit of 50 and says which were over it', async () => {
  const { q, env } = await setup();
  for (let i = 0; i < MAX_PROMPTS - 1; i++) await q(`INSERT INTO a_prompts (id, text, engines, created_by) VALUES ($1, $2, '{chatgpt}', 'x')`, [`pseed${String(i).padStart(4, '0')}`, `Seed question number ${i}`]);
  const r = await tool(env, 'add_target_prompts', { prompts: [{ text: 'One more question fits' }, { text: 'This one is over' }, { text: 'So is this one' }] });
  assert.equal(r.isError, false);
  assert.equal(r.data.added.length, 1);
  assert.deepEqual(r.data.skipped.map((s: any) => s.reason), ['limit', 'limit']);
  assert.match(r.data.skipped[0].message, /already tracks 50 prompts/);
  assert.equal(r.data.tracked, MAX_PROMPTS);
  assert.equal(r.data.added[0].createdBy, 'master key', 'the master key is recorded as the master key');
});

test('update_target_prompt edits, pauses and resumes; a duplicate or a missing prompt is refused', async () => {
  const { q, env } = await setup();
  const add = await tool(env, 'add_target_prompts', { prompts: [{ text: 'First question here', topic: 'One' }, { text: 'Second question here' }] });
  const [a, b] = add.data.added;
  const e = await tool(env, 'update_target_prompt', { promptId: a.id, text: 'First question, edited', topic: '', engines: ['gemini'] });
  assert.equal(e.isError, false);
  assert.deepEqual([e.data.prompt.text, e.data.prompt.topic, e.data.prompt.engines, e.data.prompt.active], ['First question, edited', '', ['gemini'], true]);
  assert.equal((await tool(env, 'update_target_prompt', { promptId: a.id, paused: true })).data.prompt.active, false, 'paused');
  assert.equal((await q(`SELECT active FROM a_prompts WHERE id = $1`, [a.id]))[0]!.active, false);
  assert.equal((await tool(env, 'update_target_prompt', { promptId: a.id, paused: false })).data.prompt.active, true, 'resumed');
  const dup = await tool(env, 'update_target_prompt', { promptId: b.id, text: 'first question, EDITED' });
  assert.deepEqual([dup.isError, dup.data.error], [true, 'That question is already tracked.']);
  const gone = await tool(env, 'update_target_prompt', { promptId: 'pnosuchprompt1', text: 'Anything at all' });
  assert.deepEqual([gone.isError, gone.data.error], [true, 'That prompt no longer exists. Reload the page.']);
  assert.equal((await tool(env, 'update_target_prompt', { promptId: a.id })).isError, true, 'nothing to change');
  assert.equal((await tool(env, 'update_target_prompt', { promptId: a.id, engines: ['nope'] })).data.field, 'engines');
  assert.equal((await tool(env, 'update_target_prompt', { promptId: 'not an id', paused: true })).isError, true, 'the id shape is checked');
});

test('delete_target_prompt removes it from the page and keeps its checks; set_prompt_settings changes the schedule and records who', async () => {
  const { q, env } = await setup();
  const p = (await tool(env, 'add_target_prompts', { prompts: [{ text: 'A question to delete' }] })).data.added[0];
  await q(`INSERT INTO a_prompt_runs (prompt_id, engine, ok, cost_micro) VALUES ($1, 'chatgpt', true, 5600)`, [p.id]);
  const d = await tool(env, 'delete_target_prompt', { promptId: p.id });
  assert.deepEqual([d.isError, d.data.deleted], [false, p.id]);
  const row = (await q(`SELECT deleted_at, active FROM a_prompts WHERE id = $1`, [p.id]))[0]!;
  assert.ok(row.deleted_at && row.active === false, 'deleted as the page deletes');
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_prompt_runs WHERE prompt_id = $1`, [p.id]))[0]!.n, 1, 'its checks stay, so the spend does not drop');
  assert.deepEqual((await tool(env, 'delete_target_prompt', { promptId: p.id })).data.error, 'That prompt no longer exists. Reload the page.');
  const readd = await tool(env, 'add_target_prompts', { prompts: [{ text: 'A question to delete' }] });
  assert.equal(readd.data.added.length, 1, 'the same question can be tracked anew');

  const key = await agentKey(env, 'Scheduler', 'full');
  const s = await tool(env, 'set_prompt_settings', { cadence: 'daily', brands: ['Sample Co', 'SampleCo'], country: 'ca' }, key);
  assert.equal(s.isError, false);
  assert.deepEqual([s.data.settings.cadence, s.data.settings.brands, s.data.settings.country], ['daily', ['Sample Co', 'SampleCo'], 'CA']);
  assert.equal((await q(`SELECT updated_by FROM a_prompt_settings WHERE id = 1`))[0]!.updated_by, 'Scheduler');
  assert.equal((await tool(env, 'set_prompt_settings', { cadence: 'off' })).data.settings.cadence, 'off');
  assert.equal((await tool(env, 'set_prompt_settings', { domain: 'not a domain' })).data.field, 'domain', 'the page\'s domain rule');
  assert.equal((await tool(env, 'set_prompt_settings', {})).isError, true, 'nothing to change');
});

test('a read only key does not see the prompt writes and is refused them', async () => {
  const { q, env } = await setup();
  const read = await agentKey(env, 'Reader', 'read');
  const listed = ((await rpc(env, read, 'tools/list')).result.tools as any[]).map(t => t.name);
  for (const name of WRITE_TOOLS) assert.ok(!listed.includes(name), `${name} is not listed`);
  await q(`INSERT INTO a_prompts (id, text, engines, created_by) VALUES ('pkeepme12345', 'Kept question', '{chatgpt}', 'x')`);
  const args: Record<string, Record<string, unknown>> = {
    add_target_prompts: { prompts: [{ text: 'Should not be added' }] }, update_target_prompt: { promptId: 'pkeepme12345', paused: true },
    delete_target_prompt: { promptId: 'pkeepme12345' }, set_prompt_settings: { cadence: 'daily' }
  };
  for (const name of WRITE_TOOLS) {
    const r = await tool(env, name, args[name]!, read);
    assert.deepEqual([r.isError, r.data.error], [true, 'This key is read only.'], name);
  }
  assert.deepEqual((await q(`SELECT text, active, deleted_at FROM a_prompts`)).map(r => [r.text, r.active, r.deleted_at]), [['Kept question', true, null]], 'nothing changed');
  assert.equal((await q(`SELECT cadence FROM a_prompt_settings WHERE id = 1`))[0]!.cadence, 'weekly');
});

test('get_client names the site from the first brand name when the route passes no site, as the INSTALL.md route files do', async () => {
  const { q } = await newDb();
  const plain = makeEnv(q, { ANALYTICS_MCP_KEY: MASTER, site: undefined });
  assert.equal((await tool(plain, 'get_client', {})).data.name, null, 'no site and no brand names: null, never a made-up name');
  await q(`UPDATE a_prompt_settings SET brand_names = '{"Sample Co","SampleCo"}' WHERE id = 1`);
  assert.equal((await tool(plain, 'get_client', {})).data.name, 'Sample Co', 'the first brand name on Settings, Company');
  const named = makeEnv(q, { ANALYTICS_MCP_KEY: MASTER, site: { name: 'Route Name' } });
  assert.equal((await tool(named, 'get_client', {})).data.name, 'Route Name', 'a route that passes site.name still wins');
});

test('get_prompt_detail gives the place and the picks, and the formatted answer when asked; list_ai_citations the recommended first share', async () => {
  const { q, env } = await setup();
  await q(`INSERT INTO a_prompts (id, text, engines, created_by) VALUES ('pplace123456', 'Who repairs garage doors', '{chatgpt,gemini,ai-mode}', 'x')`);
  const add = (engine: string, picks: unknown, place: number | null) => q(`INSERT INTO a_prompt_runs (prompt_id, engine, checked_at, ok, cited, named, sources, brands, excerpt, answer, answer_md, picks, place)
    VALUES ('pplace123456', $1, '2026-10-20T13:00:00Z', true, false, true, '[]', '[]', 'Sample Co.', 'Sample Co.', '**Sample Co.**', $2::jsonb, $3::int)`, [engine, picks && JSON.stringify(picks), place]);
  await add('chatgpt', [null, 'Sample Co'], 2); await add('gemini', ['Sample Co'], 1); await add('ai-mode', [], null);
  const detail = async (args: Record<string, unknown> = {}) => Object.fromEntries((await tool(env, 'get_prompt_detail', { promptId: 'pplace123456', ...args })).data.runs.map((r: any) => [r.engine, r]));
  const plain = await detail();
  assert.deepEqual([plain.chatgpt.place, plain.chatgpt.picks, plain['ai-mode'].place, plain['ai-mode'].picks], [2, [null, 'Sample Co'], null, []]);
  assert.ok(!('answerMarkdown' in plain.chatgpt) && !('answer' in plain.chatgpt), 'answers only when asked for');
  assert.equal((await detail({ includeAnswers: true })).chatgpt.answerMarkdown, '**Sample Co.**');
  const note = (await tool(env, 'get_prompt_detail', { promptId: 'pplace123456' })).data.note;
  assert.doesNotMatch(note, /Only the first 600 characters/); assert.match(note, /excerpt is the first 600 characters/);
  const summary = async () => (await tool(env, 'list_ai_citations', {})).data.summary;
  assert.deepEqual((await summary()).recommended, { first: 1, of: 2, firstShare: 50 }, 'the answer that recommends nobody is left out');
  await q(`ALTER TABLE a_prompt_runs DROP COLUMN answer_md, DROP COLUMN picks, DROP COLUMN place`);
  const r = (await detail({ includeAnswers: true })).chatgpt;
  assert.deepEqual([r.place, r.picks, r.answerMarkdown, r.answer], [null, null, null, 'Sample Co.']);
  assert.deepEqual((await summary()).recommended, { first: 0, of: 0, firstShare: null });
});
