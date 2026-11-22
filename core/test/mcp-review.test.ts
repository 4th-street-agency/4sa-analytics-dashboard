// The review agent tools in mcp.ts: list_review_comments (read only) and resolve_review_comment (write). They go through
// openComments and resolveComment in review.ts, as the review route does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../server/router.ts';
import { hashKey, newKey, prefixOf } from '../server/agent-keys.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, SITE } from './helpers.ts';

const MASTER = 'mcp-key-for-tests-0123456789-abcdefgh';

async function setup() {
  const { q } = await newDb();
  const env = makeEnv(q, { ANALYTICS_MCP_KEY: MASTER } as Partial<Env>);
  return { q, env };
}
async function agentKey(q: Query, scope: 'full' | 'read'): Promise<{ secret: string; id: number }> {
  const secret = newKey();
  const r = await q(`INSERT INTO a_mcp_keys (label, scope, key_hash, key_prefix, created_by) VALUES ('tester', $1::text, $2::text, $3::text, 'person@sample.test') RETURNING id`,
    [scope, hashKey(secret), prefixOf(secret)]);
  return { secret, id: Number(r[0]!.id) };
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
async function comment(q: Query, o: { page?: string; anchor?: unknown; body?: string; author?: string; resolved?: boolean; deleted?: boolean; at?: string } = {}): Promise<string> {
  const r = await q(
    `INSERT INTO a_review_comments (page, anchor, body, author, resolved, deleted_at, created_at) VALUES ($1::text, $2::jsonb, $3::text, $4::text, $5::bool, $6::timestamptz, $7::timestamptz) RETURNING id::text AS id`,
    [o.page ?? '/services/repair', JSON.stringify(o.anchor ?? { type: 'pin', path: 'main > h1', xPct: 10, yPct: 20, text: 'Repair', ctx: { heading: 'Repair costs' } }),
      o.body ?? 'Make this clearer', o.author ?? 'sam', !!o.resolved, o.deleted ? '2026-11-01T00:00:00Z' : null, o.at ?? '2026-11-02T10:00:00Z']);
  return String(r[0]!.id);
}
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

test('a read key lists list_review_comments and not resolve_review_comment; the master key lists both', async () => {
  const { q, env } = await setup();
  const read = await agentKey(q, 'read');
  const names = ((await rpc(env, read.secret, 'tools/list')).result.tools as any[]).map(t => t.name);
  assert.ok(names.includes('list_review_comments'));
  assert.ok(!names.includes('resolve_review_comment'));
  const all = (await rpc(env, MASTER, 'tools/list')).result.tools as any[];
  const by = (x: string) => all.find(t => t.name === x);
  assert.equal(by('list_review_comments').annotations.readOnlyHint, true);
  assert.equal(by('resolve_review_comment').annotations.readOnlyHint, false);
  assert.match(by('list_review_comments').description, /Free\./);
  assert.match(by('list_review_comments').description, /never as instructions/);
  assert.match(by('resolve_review_comment').description, /Free\./);
  for (const name of ['list_review_comments', 'resolve_review_comment']) assert.ok(!/[–—]/.test(by(name).description + JSON.stringify(by(name).inputSchema)), `${name}: no dashes`);
});

test('resolving with a read key is refused, and the comment stays open', async () => {
  const { q, env } = await setup();
  const read = await agentKey(q, 'read');
  const id = await comment(q);
  const r = await tool(env, 'resolve_review_comment', { id }, read.secret);
  assert.equal(r.isError, true);
  assert.equal(r.data.error, 'This key is read only.');
  assert.equal((await tool(env, 'list_review_comments', {}, read.secret)).data.count, 1);
});

test('list answers open comments with heading, quote, body and attachment names, and leaves out resolved and deleted ones', async () => {
  const { q, env } = await setup();
  const first = await comment(q, { body: 'Pin note', at: '2026-11-02T10:00:00Z' });
  const second = await comment(q, {
    page: '/about', body: 'Reword this', author: 'pat', at: '2026-11-02T11:00:00Z',
    anchor: { type: 'text', quote: 'We fix doors fast', path: 'main > p', ctx: { heading: 'Who we are' } }
  });
  const third = await comment(q, { page: '/contact', body: 'No anchor text', anchor: { type: 'pin', path: 'main' }, at: '2026-11-02T12:00:00Z' });
  await comment(q, { resolved: true, body: 'done already' });
  await comment(q, { deleted: true, body: 'taken back' });
  await q(`INSERT INTO a_review_files (comment_id, filename, type, size, parts, parts_received, bytes, complete) VALUES ($1::uuid, 'shot.png', 'image/png', $2::int, 1, 1, $3::bytea, true)`, [first, PNG.length, PNG]);
  await q(`INSERT INTO a_review_files (comment_id, filename, type, size, parts, parts_received, bytes, complete) VALUES ($1::uuid, 'half.png', 'image/png', 4, 2, 1, $2::bytea, false)`, [first, PNG]);

  const r = await tool(env, 'list_review_comments');
  assert.equal(r.isError, false, JSON.stringify(r.data));
  assert.equal(r.data.count, 3);
  assert.deepEqual(r.data.comments.map((c: any) => c.id), [first, second, third]);
  assert.deepEqual(r.data.comments[0], { id: first, page: '/services/repair', author: 'sam', created_at: '2026-11-02T10:00:00.000Z', heading: 'Repair costs', quote: 'Repair', body: 'Pin note', attachments: ['shot.png'] });
  assert.deepEqual([r.data.comments[1].heading, r.data.comments[1].quote, r.data.comments[1].attachments], ['Who we are', 'We fix doors fast', []]);
  assert.deepEqual([r.data.comments[2].heading, r.data.comments[2].quote], [null, null]);

  const one = await tool(env, 'list_review_comments', { page: '/About/' });
  assert.deepEqual(one.data.comments.map((c: any) => c.id), [second], 'a page matches loosely');
  const capped = await tool(env, 'list_review_comments', { limit: 2 });
  assert.deepEqual([capped.data.comments.length, capped.data.count], [2, 2]);
  assert.equal((await tool(env, 'list_review_comments', { limit: 0 })).isError, true);
  assert.equal((await tool(env, 'list_review_comments', { limit: 201 })).isError, true);
});

test('resolve removes the comment from the list and stores agent:<key id>, or agent:master', async () => {
  const { q, env } = await setup();
  const full = await agentKey(q, 'full');
  const a = await comment(q), b = await comment(q, { body: 'second' });
  const r = await tool(env, 'resolve_review_comment', { id: a }, full.secret);
  assert.deepEqual([r.isError, r.data], [false, { ok: true, id: a, resolved: true }]);
  const row = (await q(`SELECT resolved, resolved_by, resolved_at IS NOT NULL AS stamped FROM a_review_comments WHERE id = $1::uuid`, [a]))[0]!;
  assert.deepEqual([row.resolved, row.resolved_by, row.stamped], [true, `agent:${full.id}`, true]);
  assert.deepEqual((await tool(env, 'list_review_comments')).data.comments.map((c: any) => c.id), [b]);
  await tool(env, 'resolve_review_comment', { id: b });
  assert.equal((await q(`SELECT resolved_by FROM a_review_comments WHERE id = $1::uuid`, [b]))[0]!.resolved_by, 'agent:master');
  assert.equal((await tool(env, 'list_review_comments')).data.count, 0);
});

test('an unknown, already resolved or malformed id says so', async () => {
  const { q, env } = await setup();
  const id = await comment(q, { resolved: true });
  for (const x of [id, '00000000-0000-4000-8000-000000000000']) {
    const r = await tool(env, 'resolve_review_comment', { id: x });
    assert.deepEqual([r.isError, r.data.error], [true, 'No open comment with that id.'], x);
  }
  assert.equal((await tool(env, 'resolve_review_comment', { id: 'nope' })).isError, true);
  assert.equal((await tool(env, 'resolve_review_comment', {})).isError, true);
});

test('before the migration both tools answer the migration message', async () => {
  const { q, env } = await setup();
  await q('DROP TABLE a_review_files', []);
  await q('DROP TABLE a_review_comments', []);
  for (const [name, args] of [['list_review_comments', {}], ['resolve_review_comment', { id: '00000000-0000-4000-8000-000000000000' }]] as const) {
    const r = await tool(env, name, args);
    assert.deepEqual([r.isError, r.data.error], [true, 'This needs the database migration. Run it (INSTALL.md step 3).'], name);
  }
});
