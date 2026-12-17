// Agent keys (agent-keys.ts and the auth in mcp.ts): keys the dashboard issues beside ANALYTICS_MCP_KEY. These tests
// check what is stored, how a key is compared, revoke, read scope, the last used throttle, the 503 rules (also before
// the migration and with no database), and the admin route's sign-in, same-origin and JSON rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { handle } from '../server/router.ts';
import { KEY_SHAPE, findKey, hashKey, newKey, prefixOf } from '../server/agent-keys.ts';
import { moduleStatus } from '../server/keys.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE, type Clock } from './helpers.ts';
// @ts-ignore: plain JS module without types
import { migrate } from '../db/migrate.mjs';

const MASTER = 'mcp-key-for-tests-0123456789-abcdefgh';
const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };
const LIST = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
const call = (name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } });

async function setup(over: Partial<Env> = {}) {
  const { q } = await newDb();
  const clock: Clock = { now: new Date('2026-10-21T17:00:00Z') };
  const env = makeEnv(q, over, clock);
  const cookie = await signIn(env);
  return { q, env, clock, cookie };
}

async function mcp(env: Env, body: unknown, key: string | null, ip = '198.51.100.30') {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-forwarded-for': ip };
  if (key !== null) headers.authorization = `Bearer ${key}`;
  const res = await handle(new Request(`${SITE}/admin/api/mcp`, { method: 'POST', headers, body: JSON.stringify(body) }), env);
  const raw = await res.text();
  return { status: res.status, raw, body: raw ? JSON.parse(raw) : null };
}

async function admin(env: Env, method: string, init: { cookie?: string; body?: unknown; query?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { origin: SITE, ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers };
  const res = await handle(new Request(`${SITE}/admin/api/agent-keys${init.query || ''}`, { method, headers, body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body) }), env);
  const raw = await res.text();
  let body: any = null;
  try { body = JSON.parse(raw); } catch { /* text */ }
  return { status: res.status, raw, body };
}

const create = async (env: Env, cookie: string, label = 'Laptop agent', scope = 'full') => {
  const r = await admin(env, 'POST', { cookie, body: { label, scope } });
  assert.equal(r.status, 201, r.raw);
  return { secret: r.body.secret as string, key: r.body.key };
};

test('a new key is ak_ and 40 base62 characters, and only its SHA-256 is stored', async () => {
  const { q, env, cookie } = await setup();
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) { const k = newKey(); assert.match(k, KEY_SHAPE); seen.add(k); }
  assert.equal(seen.size, 200, 'no two keys alike');
  const { secret, key } = await create(env, cookie);
  assert.match(secret, /^ak_[0-9A-Za-z]{40}$/);
  assert.equal(key.prefix, secret.slice(0, 11), 'the prefix is ak_ and 8 more characters');
  assert.deepEqual(Object.keys(key).sort(), ['createdAt', 'createdBy', 'id', 'label', 'lastUsedAt', 'prefix', 'revokedAt', 'scope']);
  const rows = await q(`SELECT * FROM a_mcp_keys`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.key_hash, createHash('sha256').update(secret).digest('hex'), 'SHA-256, hex');
  assert.equal(rows[0]!.key_prefix, prefixOf(secret));
  assert.equal(rows[0]!.created_by, 'person@sample.test');
  const stored = JSON.stringify(rows);
  assert.ok(!stored.includes(secret), 'the key itself is in no column');
  assert.ok(!stored.includes(secret.slice(11)), 'nor the part after the prefix');
});

test('the key is compared by hash in constant time, after a lookup by prefix', async () => {
  const src = readFileSync(new URL('../server/agent-keys.ts', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('export async function findKey'), src.indexOf('export async function anyKey'));
  assert.match(fn, /WHERE key_prefix = \$1::text AND revoked_at IS NULL/, 'found by prefix, never by the hash in SQL');
  assert.match(fn, /timingSafeEqual\(have, want\)/, 'timingSafeEqual on the two hashes');
  assert.match(fn, /have\.length !== want\.length/, 'only equal-length buffers reach timingSafeEqual');
  assert.ok(!/key_hash\s*(=|===)/.test(fn.replace(/SELECT[^`]*`/, '')), 'no plain comparison of hashes');
  // And it behaves: the right key matches, anything else with its prefix does not.
  const { q, env, cookie } = await setup();
  const { secret, key } = await create(env, cookie);
  assert.deepEqual(await findKey(q, secret), { id: key.id, scope: 'full', label: 'Laptop agent', prefix: secret.slice(0, 11) });
  const flip = secret.slice(0, -1) + (secret.endsWith('a') ? 'b' : 'a');
  assert.equal(await findKey(q, flip), null);
  assert.equal(await findKey(q, secret + 'x'), null, 'a longer value is not a key shape');
  assert.equal(hashKey(secret).length, 64);
});

test('an agent key works, a wrong key with a matching prefix and a revoked key are 401', async () => {
  const { q, env, cookie } = await setup();
  const { secret, key } = await create(env, cookie);
  assert.equal((await mcp(env, PING, secret)).status, 200, 'the agent key lets the agent in');
  const sameprefix = secret.slice(0, 11) + 'x'.repeat(32);
  const wrong = await mcp(env, PING, sameprefix);
  assert.equal(wrong.status, 401, 'same prefix, wrong rest');
  assert.ok(!wrong.raw.includes(secret.slice(0, 11)) && !wrong.raw.includes(secret), 'nothing of the key is echoed');
  assert.equal((await mcp(env, PING, null)).status, 401, 'no header');
  assert.equal((await mcp(env, PING, MASTER)).status, 401, 'no master key is set, so a master-like value is wrong');
  const rv = await admin(env, 'DELETE', { cookie, query: `?id=${key.id}` });
  assert.equal(rv.status, 200, rv.raw);
  assert.ok(rv.body.key.revokedAt, 'revoked_at is set');
  assert.ok((await q(`SELECT revoked_at FROM a_mcp_keys WHERE id = $1`, [key.id]))[0]!.revoked_at);
  // Another key keeps access on, so the revoked one is a 401, not a 503.
  await create(env, cookie, 'Second');
  assert.equal((await mcp(env, PING, secret)).status, 401, 'a revoked key is refused');
  assert.equal((await admin(env, 'DELETE', { cookie, query: `?id=${key.id}` })).status, 404, 'revoking twice says it is gone');
});

test('the master key still works beside agent keys, and the call log names the key id, never the key', async () => {
  const { q, env, cookie } = await setup({ ANALYTICS_MCP_KEY: MASTER });
  const { secret, key } = await create(env, cookie);
  assert.equal((await mcp(env, PING, MASTER)).status, 200, 'master key');
  assert.equal((await mcp(env, PING, secret)).status, 200, 'agent key');
  assert.equal((await mcp(env, call('list_gaps'), MASTER)).status, 200);
  assert.equal((await mcp(env, call('list_gaps'), secret)).status, 200);
  const rows = await q(`SELECT * FROM a_mcp_calls ORDER BY id`);
  assert.deepEqual(rows.map(r => [r.tool, r.key_id === null ? null : Number(r.key_id)]), [['list_gaps', null], ['list_gaps', key.id]]);
  const all = JSON.stringify(rows);
  assert.ok(!all.includes(secret) && !all.includes(MASTER) && !all.includes(hashKey(secret)), 'no key and no hash in the log');
});

test('a read key lists only the read only tools and refuses the others as a tool error', async () => {
  const { q, env, cookie } = await setup({ ANALYTICS_MCP_KEY: MASTER });
  const { secret, key } = await create(env, cookie, 'Reporting', 'read');
  const full = (await mcp(env, LIST, MASTER)).body.result.tools as any[];
  const read = (await mcp(env, LIST, secret)).body.result.tools as any[];
  assert.ok(read.length > 0 && read.length < full.length);
  assert.deepEqual(read.map(t => t.name), full.filter(t => t.annotations.readOnlyHint && t.name !== 'get_lead_entries').map(t => t.name), 'the readOnlyHint tools, in order, without the one that needs a full key');
  assert.ok(read.every(t => t.annotations.readOnlyHint === true));
  const refused = await mcp(env, call('create_gap', { title: 'Should not be made' }), secret);
  assert.equal(refused.status, 200);
  assert.equal(refused.body.error, undefined, 'a tool result, not a protocol error');
  assert.equal(refused.body.result.isError, true);
  assert.deepEqual(JSON.parse(refused.body.result.content[0].text), { ok: false, error: 'This key is read only.' });
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_gaps`))[0]!.n, 0, 'nothing was written');
  const ok = await mcp(env, call('list_gaps'), secret);
  assert.equal(ok.body.result.isError, undefined, 'a read only tool works');
  const viaMaster = await mcp(env, call('create_gap', { title: 'Made with the master key' }), MASTER);
  assert.equal(viaMaster.body.result.isError, undefined, 'the master key is full access');
  const log = await q(`SELECT tool, ok, key_id FROM a_mcp_calls ORDER BY id`);
  assert.deepEqual(log.map(r => [r.tool, r.ok, r.key_id === null ? null : Number(r.key_id)]), [['create_gap', false, key.id], ['list_gaps', true, key.id], ['create_gap', true, null]]);
});

test('last_used_at moves at most once a minute', async () => {
  const { q, env, clock, cookie } = await setup();
  const { secret, key } = await create(env, cookie);
  const last = async () => { const v = (await q(`SELECT last_used_at FROM a_mcp_keys WHERE id = $1`, [key.id]))[0]!.last_used_at; return v ? new Date(v as string).toISOString() : null; };
  assert.equal(await last(), null, 'never used');
  await mcp(env, PING, secret);
  assert.equal(await last(), '2026-10-21T17:00:00.000Z');
  clock.now = new Date('2026-10-21T17:00:40Z');
  await mcp(env, PING, secret);
  assert.equal(await last(), '2026-10-21T17:00:00.000Z', '40 seconds later: not written again');
  clock.now = new Date('2026-10-21T17:01:00Z');
  await mcp(env, PING, secret);
  assert.equal(await last(), '2026-10-21T17:01:00.000Z', 'a minute later: written');
  const listed = (await admin(env, 'GET', { cookie })).body.keys[0];
  assert.equal(listed.lastUsedAt, '2026-10-21T17:01:00.000Z', 'the list shows it');
});

test('503 only when there is no way in: no master key and no unrevoked agent key', async () => {
  const { env, cookie } = await setup();
  const off = await mcp(env, PING, 'anything');
  assert.equal(off.status, 503, 'nothing set');
  assert.match(off.body.error.message, /Agent access is off/);
  const { secret, key } = await create(env, cookie);
  assert.equal((await mcp(env, PING, 'anything')).status, 401, 'an agent key exists, so a wrong one is 401');
  await admin(env, 'DELETE', { cookie, query: `?id=${key.id}` });
  assert.equal((await mcp(env, PING, secret)).status, 503, 'only a revoked key left: off again');
  const short = await mcp({ ...env, ANALYTICS_MCP_KEY: 'x'.repeat(31) }, PING, 'x'.repeat(31));
  assert.equal(short.status, 503, 'a short master key with no agent key is off');
  assert.match(short.body.error.message, /at least 32 characters/);
  const { secret: s2 } = await create(env, cookie);
  assert.equal((await mcp({ ...env, ANALYTICS_MCP_KEY: 'x'.repeat(31) }, PING, 'x'.repeat(31))).status, 401, 'a short master key never works, even when agent keys are on');
  assert.equal((await mcp({ ...env, ANALYTICS_MCP_KEY: 'x'.repeat(31) }, PING, s2)).status, 200);
});

test('before the migration: no 500, the old 503 without a master key, and the master key works and is logged', async () => {
  const { q, env, cookie } = await setup();
  await q(`DROP TABLE a_mcp_keys`);
  await q(`ALTER TABLE a_mcp_calls DROP COLUMN key_id`);
  const shaped = 'ak_' + 'A'.repeat(40);
  for (const key of ['anything', shaped, null]) {
    const r = await mcp(env, PING, key);
    assert.equal(r.status, 503, `no master key: ${key}`);
    assert.match(r.body.error.message, /Agent access is off/);
  }
  const withMaster = { ...env, ANALYTICS_MCP_KEY: MASTER };
  assert.equal((await mcp(withMaster, PING, shaped)).status, 401, 'an agent key shape with no table is just wrong');
  assert.equal((await mcp(withMaster, call('list_gaps'), MASTER)).status, 200, 'the master key works');
  assert.deepEqual((await q(`SELECT tool FROM a_mcp_calls`)).map(r => r.tool), ['list_gaps'], 'and its call is logged without key_id');
  const list = await admin(env, 'GET', { cookie });
  assert.equal(list.status, 503, 'the admin route says it needs the migration');
  assert.match(list.body.message, /need the database migration/);
  assert.equal((await admin(env, 'POST', { cookie, body: { label: 'x', scope: 'full' } })).status, 503);
  const row = (await moduleStatus(withMaster, q)).find(m => m.key === 'mcp')!;
  assert.deepEqual([row.configured, row.keys], [true, null], 'the Connections row still reads the master key');
});

test('with no database at all: 503, never a 500', async () => {
  const env = makeEnv(undefined as never, { db: undefined, DATABASE_URL: undefined });
  for (const key of ['anything', 'ak_' + 'B'.repeat(40)]) assert.equal((await mcp(env, PING, key)).status, 503, String(key));
  assert.equal((await mcp({ ...env, ANALYTICS_MCP_KEY: MASTER }, PING, MASTER)).status, 200, 'the master key needs no database for ping');
});

test('the admin route: signed out is 401, another site is 403, writes are JSON, and the list never has the hash', async () => {
  const { q, env, cookie } = await setup();
  for (const m of ['GET', 'POST', 'DELETE']) {
    const r = await admin(env, m, { body: m === 'POST' ? { label: 'x', scope: 'full' } : undefined, query: m === 'DELETE' ? '?id=1' : '' });
    assert.equal(r.status, 401, `${m} signed out`);
  }
  for (const headers of [{ origin: 'https://elsewhere.test' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }] as Array<Record<string, string>>) {
    assert.equal((await admin(env, 'POST', { cookie, body: { label: 'x', scope: 'full' }, headers })).status, 403, `POST ${JSON.stringify(headers)}`);
    assert.equal((await admin(env, 'DELETE', { cookie, query: '?id=1', headers })).status, 403, `DELETE ${JSON.stringify(headers)}`);
  }
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_mcp_keys`))[0]!.n, 0, 'nothing was made');
  const form = await admin(env, 'POST', { cookie, body: 'label=x&scope=full', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 415, 'a form post is refused');
  assert.equal((await admin(env, 'PUT', { cookie, body: {} })).status, 405);
  const bad = await admin(env, 'POST', { cookie, body: { label: '   ', scope: 'full' } });
  assert.deepEqual([bad.status, bad.body.field], [400, 'label']);
  assert.deepEqual([(await admin(env, 'POST', { cookie, body: { label: 'x'.repeat(61), scope: 'full' } })).body.field], ['label']);
  const sc = await admin(env, 'POST', { cookie, body: { label: 'x', scope: 'admin' } });
  assert.deepEqual([sc.status, sc.body.field], [400, 'scope']);
  assert.equal((await admin(env, 'DELETE', { cookie, query: '?id=abc' })).status, 400);
  const { secret } = await create(env, cookie, 'Reporting', 'read');
  const list = await admin(env, 'GET', { cookie });
  assert.equal(list.status, 200);
  assert.equal(list.body.master, false);
  assert.equal(list.body.keys.length, 1);
  assert.deepEqual(Object.keys(list.body.keys[0]).sort(), ['createdAt', 'createdBy', 'id', 'label', 'lastUsedAt', 'prefix', 'revokedAt', 'scope']);
  assert.deepEqual([list.body.keys[0].label, list.body.keys[0].scope], ['Reporting', 'read']);
  assert.ok(!list.raw.includes(hashKey(secret)), 'never the hash');
  assert.ok(!list.raw.includes(secret), 'never the key after it was made');
  assert.ok(!/hash/i.test(list.raw), 'no hash field at all');
  assert.equal((await admin({ ...env, ANALYTICS_MCP_KEY: MASTER }, 'GET', { cookie })).body.master, true, 'master says only whether the setting works');
  assert.ok(!(await admin({ ...env, ANALYTICS_MCP_KEY: MASTER }, 'GET', { cookie })).raw.includes(MASTER), 'never the master key value');
});

test('the Connections row is on with agent keys alone, and counts them', async () => {
  const { q, env, cookie } = await setup();
  let row = (await moduleStatus(env, q)).find(m => m.key === 'mcp')!;
  assert.deepEqual([row.configured, row.keys], [false, 0]);
  await create(env, cookie);
  await create(env, cookie, 'Second', 'read');
  row = (await moduleStatus(env, q)).find(m => m.key === 'mcp')!;
  assert.deepEqual([row.configured, row.ok, row.keys], [true, true, 2]);
  assert.match(row.detail, /^2 agent keys\. No agent has called yet\.$/);
  row = (await moduleStatus({ ...env, ANALYTICS_MCP_KEY: MASTER }, q)).find(m => m.key === 'mcp')!;
  assert.match(row.detail, /^2 agent keys and ANALYTICS_MCP_KEY\./);
  assert.ok(!JSON.stringify(row).includes(MASTER));
});

test('the migration adds a_mcp_keys and a_mcp_calls.key_id, runs twice, and refuses an unknown scope', async () => {
  const { q } = await newDb();
  await q(`INSERT INTO a_mcp_keys (label, scope, key_hash, key_prefix, created_by) VALUES ('kept', 'read', 'h1', 'ak_aaaaaaaa', 'x')`);
  await migrate(q);
  await migrate(q);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_mcp_keys`))[0]!.n, 1, 'a second run keeps the rows');
  const cols = await q(`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'a_mcp_calls' AND column_name = 'key_id'`);
  assert.deepEqual(cols.map(c => [c.column_name, c.data_type, c.is_nullable]), [['key_id', 'bigint', 'YES']]);
  await assert.rejects(q(`INSERT INTO a_mcp_keys (label, scope, key_hash, key_prefix, created_by) VALUES ('x', 'admin', 'h2', 'ak_bbbbbbbb', 'x')`));
  await assert.rejects(q(`INSERT INTO a_mcp_keys (label, scope, key_hash, key_prefix, created_by) VALUES ('x', 'full', 'h1', 'ak_cccccccc', 'x')`), 'one row per hash');
  const sql = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');
  const tail = sql.slice(sql.indexOf('-- Agent keys (0.8.1)'));
  for (const stmt of tail.split(/;\s*$/m).map(x => x.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean)) {
    assert.match(stmt, /^(CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS|ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS)/, `idempotent: ${stmt.slice(0, 60)}`);
  }
});
