// Agent keys: keys the dashboard issues for the MCP endpoint (mcp.ts), so a person never has to read a hosting setting
// back. ANALYTICS_MCP_KEY still works beside them, as the master key.
//   GET    /admin/api/agent-keys           200 { ok, master, keys: [{ id, label, scope, prefix, createdAt, createdBy,
//                                          lastUsedAt, revokedAt }] }, newest first. master says whether ANALYTICS_MCP_KEY
//                                          is set and long enough to work (never its value). The hash is never returned.
//   POST   /admin/api/agent-keys           { label, scope: 'full' | 'read' } -> 201 { ok, key: <the row>, secret }. secret
//                                          is the plaintext key, returned this once and never again.
//   DELETE /admin/api/agent-keys?id=<n>    revokes it (revoked_at). 404 when there is no such key or it is revoked already.
// Signed in only. POST and DELETE come from the dashboard's own page (sameOrigin, 403 otherwise), and POST is JSON only
// (415), so a form on another site cannot send one. Who may manage keys is canManageAgentKeys in permissions.ts.
// 503 before the database migration that adds a_mcp_keys.
//
// A key is "ak_" and 40 base62 characters from crypto random (about 238 bits). Only its SHA-256 hash is stored: the key
// is high entropy, so a slow hash adds nothing. key_prefix is its first 11 characters ("ak_" and 8 more), shown in
// Settings and used to find the row, then the hashes are compared with timingSafeEqual.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { canManageAgentKeys } from './permissions.ts';
import { db, guard, json, nowOf, sameOrigin, sessionEmail, signedOut, text, type Env, type Query, type Row } from './shared.ts';

export const KEY_PREFIX = 'ak_';
export const KEY_BODY = 40;
/** Characters of the key kept in key_prefix: "ak_" and 8 more. */
export const PREFIX_LEN = KEY_PREFIX.length + 8;
/** The shape of a dashboard key. Anything else is never looked up. */
export const KEY_SHAPE = /^ak_[0-9A-Za-z]{40}$/;
/** Unrevoked keys at one time, at most. */
export const KEYS_MAX = 25;
export const LABEL_MAX = 60;
export type Scope = 'full' | 'read';
export const SCOPES: readonly Scope[] = ['full', 'read'];
/** A key's last_used_at is written at most this often. */
export const LAST_USED_MS = 60_000;

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** A new key: "ak_" and 40 base62 characters. Bytes of 248 and up are dropped, so every character is equally likely. */
export function newKey(): string {
  let out = '';
  while (out.length < KEY_BODY) {
    for (const b of randomBytes(64)) {
      if (b >= 248) continue;
      out += BASE62[b % 62];
      if (out.length === KEY_BODY) break;
    }
  }
  return KEY_PREFIX + out;
}

/** SHA-256 of the key, hex. The only form of a key that is stored. */
export const hashKey = (key: string): string => createHash('sha256').update(key).digest('hex');
export const prefixOf = (key: string): string => key.slice(0, PREFIX_LEN);

// Postgres "undefined table": the code runs before the migration that adds a_mcp_keys.
export const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';

export interface KeyMatch { id: number; scope: Scope; label: string; prefix: string }

/**
 * The unrevoked key this bearer value is, or null. A value that is not shaped like a key is never looked up. The row is
 * found by its prefix, then the SHA-256 of the value is compared with each stored hash in constant time, on two
 * 32 byte buffers. Throws what the database throws (the caller decides what a missing table means).
 */
export async function findKey(q: Query, given: string): Promise<KeyMatch | null> {
  if (!KEY_SHAPE.test(given)) return null;
  const rows = await q(`SELECT id, scope, key_hash, label, key_prefix FROM a_mcp_keys WHERE key_prefix = $1::text AND revoked_at IS NULL`, [prefixOf(given)]);
  const want = Buffer.from(hashKey(given), 'hex');
  let found: KeyMatch | null = null;
  for (const r of rows) {
    const have = Buffer.from(String(r.key_hash ?? ''), 'hex');
    if (have.length !== want.length) continue;
    if (timingSafeEqual(have, want) && !found) found = { id: Number(r.id), scope: r.scope === 'read' ? 'read' : 'full', label: String(r.label ?? ''), prefix: String(r.key_prefix ?? '') };
  }
  return found;
}

/** Whether any unrevoked key exists. Throws what the database throws. */
export async function anyKey(q: Query): Promise<boolean> {
  return (await q(`SELECT 1 AS one FROM a_mcp_keys WHERE revoked_at IS NULL LIMIT 1`, [])).length > 0;
}

/** Unrevoked keys, for the Connections row. null before the migration. */
export async function activeKeys(q: Query): Promise<number | null> {
  try { return Number((await q(`SELECT count(*)::int AS n FROM a_mcp_keys WHERE revoked_at IS NULL`, []))[0]?.n ?? 0); }
  catch (err) { if (missingTable(err)) return null; throw err; }
}

/** Moves last_used_at to now when it is older than a minute. The condition is in the statement, so two calls at once
 * write once. A write that fails never fails the call. */
export async function touchKey(q: Query, env: Env, id: number): Promise<void> {
  const now = nowOf(env);
  try {
    await q(`UPDATE a_mcp_keys SET last_used_at = $2::timestamptz WHERE id = $1::bigint AND (last_used_at IS NULL OR last_used_at <= $3::timestamptz)`,
      [id, now.toISOString(), new Date(now.getTime() - LAST_USED_MS).toISOString()]);
  } catch { /* the call still stands */ }
}

// ---------- The route ----------

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const shape = (r: Row) => ({
  id: Number(r.id), label: String(r.label), scope: r.scope === 'read' ? 'read' : 'full', prefix: String(r.key_prefix),
  createdAt: iso(r.created_at), createdBy: String(r.created_by), lastUsedAt: iso(r.last_used_at), revokedAt: iso(r.revoked_at)
});
const COLS = 'id, label, scope, key_prefix, created_at, created_by, last_used_at, revoked_at';
const refuse = (status: number, message: string, field?: string) => json({ ok: false, message, ...(field ? { field } : {}) }, status);
/** Whether ANALYTICS_MCP_KEY is set and long enough to work (mcp.ts KEY_MIN). Never its value. */
export const masterOn = (env: Env) => String(env.ANALYTICS_MCP_KEY ?? '').trim().length >= 32;

export async function agentKeys(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    try {
      return await route(request, env);
    } catch (err) {
      if (missingTable(err)) return refuse(503, 'Agent keys need the database migration. Run it (INSTALL.md step 3), then reload.');
      throw err;
    }
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const method = request.method;
  if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') return text('Use GET, POST or DELETE.', 405, { allow: 'GET, POST, DELETE' });
  if (method !== 'GET' && !sameOrigin(request)) return refuse(403, 'Manage agent keys from the dashboard page.');
  const email = await sessionEmail(request, env);
  if (!email) return signedOut();
  const q = db(env);
  if (method === 'GET') {
    const rows = await q(`SELECT ${COLS} FROM a_mcp_keys ORDER BY created_at DESC, id DESC LIMIT 200`, []);
    return json({ ok: true, master: masterOn(env), keys: rows.map(shape) });
  }
  if (!canManageAgentKeys(email)) return refuse(403, 'You cannot manage agent keys.');
  if (method === 'DELETE') {
    const id = Number(new URL(request.url).searchParams.get('id'));
    if (!Number.isSafeInteger(id) || id < 1) return refuse(400, 'Say which key, as ?id=.');
    const rows = await q(`UPDATE a_mcp_keys SET revoked_at = $2::timestamptz WHERE id = $1::bigint AND revoked_at IS NULL RETURNING ${COLS}`, [id, nowOf(env).toISOString()]);
    return rows.length ? json({ ok: true, key: shape(rows[0]!) }) : refuse(404, 'That key is gone or already revoked. Reload the page.');
  }
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return refuse(415, 'Send application/json.');
  let body: Record<string, unknown> = {};
  try {
    const raw = JSON.parse((await request.text()).slice(0, 10_000));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return refuse(400, 'Send the request as a JSON object.');
    body = raw as Record<string, unknown>;
  } catch { return refuse(400, 'Send the request as a JSON object.'); }
  const label = typeof body.label === 'string' ? body.label.replace(/\s+/g, ' ').trim() : '';
  if (!label) return refuse(400, 'Give the key a name, such as who or what will use it.', 'label');
  if (label.length > LABEL_MAX) return refuse(400, `Keep the name to ${LABEL_MAX} characters or fewer.`, 'label');
  if (!SCOPES.includes(body.scope as Scope)) return refuse(400, 'Pick Full or Read only.', 'scope');
  const live = Number((await q(`SELECT count(*)::int AS n FROM a_mcp_keys WHERE revoked_at IS NULL`, []))[0]?.n ?? 0);
  if (live >= KEYS_MAX) return refuse(409, `There are already ${KEYS_MAX} agent keys. Revoke one you no longer use first.`);
  const secret = newKey();
  const rows = await q(
    `INSERT INTO a_mcp_keys (label, scope, key_hash, key_prefix, created_at, created_by) VALUES ($1::text, $2::text, $3::text, $4::text, $5::timestamptz, $6::text) RETURNING ${COLS}`,
    [label, body.scope, hashKey(secret), prefixOf(secret), nowOf(env).toISOString(), email]
  );
  return json({ ok: true, key: shape(rows[0]!), secret }, 201);
}

export default agentKeys;
