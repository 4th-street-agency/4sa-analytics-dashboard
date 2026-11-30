// The competitor write tools in mcp.ts: add_competitors and remove_competitor. They go through the Competitors page's
// own addCompetitor and removeCompetitor (competitors.ts), so these tests check that they answer as the page does
// (duplicates, the limit of 20, the own site, invalid input), record the key's name, delete only the removed rival's
// data, and are refused to a read only key. Nothing is paid for and nothing outside is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../server/router.ts';
import { MAX_COMPETITORS } from '../server/competitors.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

const MASTER = 'mcp-key-for-tests-0123456789-abcdefgh';
const TOOLS = ['add_competitors', 'remove_competitor'];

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

test('add_competitors adds, skips with reasons, and counts', async () => {
  const { q, env } = await setup();
  const key = await agentKey(env, 'Research agent', 'full');
  const r = await tool(env, 'add_competitors', { competitors: [
    { domain: 'rival.example', name: 'Rival Co', aliases: ['Rival', 'RivalCo'] },
    { domain: 'other.example' },
    { domain: 'https://www.Rival.example/pricing?x=1' },
    { domain: 'third.example' },
    { domain: 'sample.test' },
    { domain: 'not a domain' }
  ] }, key);
  assert.equal(r.isError, false);
  assert.equal(r.data.added.length, 3);
  assert.deepEqual(r.data.added.map((c: any) => [c.domain, c.name, c.aliases, c.addedBy]), [
    ['rival.example', 'Rival Co', ['Rival', 'RivalCo'], 'Research agent'],
    ['other.example', 'other', [], 'Research agent'],
    ['third.example', 'third', [], 'Research agent']
  ]);
  assert.deepEqual(r.data.skipped.map((s: any) => [s.index, s.reason]), [[2, 'duplicate'], [4, 'own-site'], [5, 'invalid']]);
  assert.equal(r.data.skipped[2].field, 'domain');
  assert.equal(r.data.tracked, 3);
  assert.equal(r.data.most, 20);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_spend`))[0]!.n, 0, 'nothing was spent');
  const again = await tool(env, 'add_competitors', { competitors: [{ domain: 'RIVAL.example' }] });
  assert.deepEqual([again.isError, again.data.error, again.data.skipped[0].reason], [true, 'Nothing was added.', 'duplicate']);
  const master = await tool(env, 'add_competitors', { competitors: [{ domain: 'fourth.example' }] });
  assert.equal(master.data.added[0].addedBy, 'master key');
  const log = await q(`SELECT * FROM a_mcp_calls ORDER BY id`);
  assert.ok(!JSON.stringify(log).includes('rival'), 'no argument is logged');
  assert.equal((await tool(env, 'add_competitors', { competitors: [] })).isError, true, 'at least one');
  assert.equal((await tool(env, 'add_competitors', { competitors: ['a string'] })).isError, true, 'objects only');
});

test('the 20 limit adds until full and skips the rest', async () => {
  const { q, env } = await setup();
  for (let i = 0; i < MAX_COMPETITORS - 2; i++) await q(`INSERT INTO a_competitors (domain, name, aliases, added_by) VALUES ($1, $2, '{}', 'x')`, [`seed${i}.example`, `Seed ${i}`]);
  const r = await tool(env, 'add_competitors', { competitors: [{ domain: 'one.example' }, { domain: 'two.example' }, { domain: 'three.example' }, { domain: 'four.example' }] });
  assert.equal(r.isError, false);
  assert.deepEqual(r.data.added.map((c: any) => c.domain), ['one.example', 'two.example']);
  assert.deepEqual(r.data.skipped.map((s: any) => [s.domain, s.reason]), [['three.example', 'limit'], ['four.example', 'limit']]);
  assert.equal(r.data.tracked, MAX_COMPETITORS);
});

test('a read only key is refused and does not see either tool', async () => {
  const { q, env } = await setup();
  const read = await agentKey(env, 'Reader', 'read');
  const listed = ((await rpc(env, read, 'tools/list')).result.tools as any[]).map(t => t.name);
  for (const name of TOOLS) assert.ok(!listed.includes(name), `${name} is not listed`);
  await q(`INSERT INTO a_competitors (domain, name, aliases, added_by) VALUES ('keep.example', 'Keep', '{}', 'x')`);
  const args: Record<string, Record<string, unknown>> = { add_competitors: { competitors: [{ domain: 'new.example' }] }, remove_competitor: { domain: 'keep.example' } };
  for (const name of TOOLS) {
    const r = await tool(env, name, args[name]!, read);
    assert.deepEqual([r.isError, r.data.error], [true, 'This key is read only.'], name);
  }
  assert.deepEqual((await q(`SELECT domain FROM a_competitors`)).map(r => r.domain), ['keep.example'], 'nothing changed');
});

test('remove_competitor removes one with its snapshots and authority, and leaves the others', async () => {
  const { q, env } = await setup();
  await tool(env, 'add_competitors', { competitors: [{ domain: 'gone.example' }, { domain: 'stays.example' }] });
  for (const d of ['gone.example', 'stays.example']) {
    await q(`INSERT INTO a_competitor_snapshots (domain, organic_keywords, organic_traffic, top_keywords) VALUES ($1, 5, 50, '[]')`, [d]);
    await q(`INSERT INTO a_authority (domain, rank, backlinks, referring_domains) VALUES ($1, 10, 20, 30)`, [d]);
  }
  const r = await tool(env, 'remove_competitor', { domain: 'https://www.Gone.example/' });
  assert.deepEqual([r.isError, r.data.removed], [false, 'gone.example']);
  assert.deepEqual((await q(`SELECT domain FROM a_competitors`)).map(x => x.domain), ['stays.example']);
  assert.deepEqual((await q(`SELECT domain FROM a_competitor_snapshots`)).map(x => x.domain), ['stays.example']);
  assert.deepEqual((await q(`SELECT domain FROM a_authority`)).map(x => x.domain), ['stays.example']);
  const again = await tool(env, 'remove_competitor', { domain: 'gone.example' });
  assert.deepEqual([again.isError, again.data.error], [true, 'That competitor is not on the list.']);
  const nul = await tool(env, 'remove_competitor', { domain: 'a\u0000b' });
  assert.deepEqual([nul.isError, nul.data.error], [true, 'That competitor is not on the list.']);
});

test('tools/list marks remove_competitor destructive and both not read only', async () => {
  const { env } = await setup();
  const tools = (await rpc(env, MASTER, 'tools/list')).result.tools as any[];
  for (const name of TOOLS) {
    const t = tools.find(x => x.name === name);
    assert.ok(t, name);
    assert.equal(t.annotations.readOnlyHint, false, `${name} writes`);
    assert.match(t.description, /Free\./);
    assert.ok(!/[–—]/.test(t.description + JSON.stringify(t.inputSchema)), `${name}: no dashes`);
    for (const [k, p] of Object.entries<any>(t.inputSchema.properties)) assert.ok(p.description, `${name}.${k} has a description`);
  }
  assert.equal(tools.find(x => x.name === 'remove_competitor').annotations.destructiveHint, true);
  assert.equal(tools.find(x => x.name === 'add_competitors').annotations.destructiveHint, undefined);
  assert.match(tools.find(x => x.name === 'remove_competitor').description, /deletes that competitor's keyword data and authority numbers/);
  const names = tools.map(t => t.name);
  assert.ok(names.indexOf('add_competitors') > names.indexOf('get_war_room'), 'next to the war room tools');
});
