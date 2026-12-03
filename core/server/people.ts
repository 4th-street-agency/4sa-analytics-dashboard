// Settings, People: add and remove people who sign in by an exact address granted here (a_access), signed in only.
//   POST   /admin/api/people          { "email": "..." }  grants that address. 200 { ok: true, message, people }
//   DELETE /admin/api/people?email=                       removes a grant made here. 200 { ok: true, people }
// people is the list me returns (auth.ts people()). A refused request answers { ok: false, message }:
//   400 not one full address (an @domain entry included), or an address the env allowlist already lets in;
//   400 removing yourself; 404 removing an address not granted here (env entries included);
//   409 ADDED_MAX people already added; 503 the a_access table is not there yet (the migration has not run).
// Checks run in this order: the method (405), the review site (403 "Change people on the live dashboard."), the
// session (401), the same site (403), for POST application/json (415) and at most 1 KB (413), the input, then the
// database. Adding an address already granted changes nothing and answers as an add. Neither sends email.
// a_access rows are never deleted: a removal sets removed_by and removed_at, and adding again clears them.
// A removal also deletes their sessions and unused sign-in and handoff links (a_sessions, a_tokens), so adding them again
// revives none of them, and revokes every agent key they made (a_mcp_keys), so their agents lose access with them.
import { people } from './auth.ts';
import {
  allowedByEnv, db, guard, isMissingTable, isReviewSite, json, normalEmail, nowOf, sameOrigin, sessionEmail, signedOut, type Env
} from './shared.ts';

export const ADDED_MAX = 200;
const BODY_MAX = 1024;

const refused = (message: string, status: number, headers: Record<string, string> = {}) => json({ ok: false, message }, status, headers);
const notOneAddress = () => refused('Add one full email address. Domain rules are set in hosting.', 400);
const notAdded = () => refused('That person was not added here.', 404);
const needsMigration = () => refused('Run the database update first (INSTALL step 3).', 503);

/** The address in a POST body, or null when it is not one full address (an @domain entry is never one). */
async function readEmail(request: Request): Promise<{ ok: true; email: string | null } | { ok: false; res: Response }> {
  const type = (request.headers.get('content-type') || '').toLowerCase();
  if (!type.startsWith('application/json')) return { ok: false, res: refused('Send the address as application/json.', 415) };
  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf8') > BODY_MAX) return { ok: false, res: refused('That request is too large.', 413) };
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return { ok: true, email: null }; }
  const value = body && typeof body === 'object' && !Array.isArray(body) ? (body as { email?: unknown }).email : undefined;
  if (typeof value !== 'string' || value.trim().startsWith('@')) return { ok: true, email: null };
  return { ok: true, email: normalEmail(value) };
}

async function add(request: Request, env: Env, by: string): Promise<Response> {
  const read = await readEmail(request);
  if (!read.ok) return read.res;
  const email = read.email;
  if (!email) return notOneAddress();
  if (allowedByEnv(env, email)) return refused('That address can already sign in. It is set in hosting.', 400);
  const q = db(env);
  // The cap is checked in the same statement as the write, with no gap between them.
  // A removed address comes back as an add; an active one is left as it is.
  const wrote = await q(
    `INSERT INTO a_access (email, added_by, added_at)
     SELECT $1::text, $2::text, $3::timestamptz
     WHERE (SELECT count(*) FROM a_access WHERE removed_at IS NULL) < $4::int
     ON CONFLICT (email) DO UPDATE SET added_by = EXCLUDED.added_by, added_at = EXCLUDED.added_at, removed_by = NULL, removed_at = NULL
     WHERE a_access.removed_at IS NOT NULL
     RETURNING email`,
    [email, by, nowOf(env).toISOString(), ADDED_MAX]
  );
  // Nothing written: an address already active is the no-op success (even at the cap), else the list is full.
  if (!wrote[0] && !(await q(`SELECT 1 FROM a_access WHERE email = $1::text AND removed_at IS NULL`, [email]))[0]) {
    return refused(`The list is full (${ADDED_MAX} people). Remove someone first.`, 409);
  }
  return json({ ok: true, message: 'Added. They can sign in now with that address.', people: await people(env) });
}

async function remove(request: Request, env: Env, by: string): Promise<Response> {
  const email = normalEmail(new URL(request.url).searchParams.get('email') ?? '');
  if (email === by) return refused('You cannot remove yourself.', 400);
  // Env entries and domain rules are changed only in hosting, so they are never removed here.
  if (!email || allowedByEnv(env, email)) return notAdded();
  const q = db(env), now = nowOf(env).toISOString();
  const rows = await q(
    `UPDATE a_access SET removed_by = $2::text, removed_at = $3::timestamptz
     WHERE email = $1::text AND removed_at IS NULL RETURNING email`,
    [email, by, now]
  );
  if (!rows[0]) return notAdded();
  // Removal signs them out of every browser and cancels their unused sign-in and handoff links, so adding them again
  // later does not bring those back.
  await q(`DELETE FROM a_sessions WHERE email = $1::text`, [email]);
  await q(`DELETE FROM a_tokens WHERE email = $1::text AND used_at IS NULL`, [email]);
  // Removal ends all of their access, so the agent keys they made stop working too. No a_mcp_keys table means no keys.
  try {
    await q(`UPDATE a_mcp_keys SET revoked_at = $2::timestamptz WHERE created_by = $1::text AND revoked_at IS NULL`, [email, now]);
  } catch (err) {
    if (!isMissingTable(err)) throw err;
  }
  return json({ ok: true, people: await people(env) });
}

export async function peopleRoute(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    const method = request.method;
    if (method !== 'POST' && method !== 'DELETE') return refused('Use POST or DELETE.', 405, { allow: 'POST, DELETE' });
    // People are changed only on the live dashboard, never on the review site.
    if (isReviewSite(env)) return refused('Change people on the live dashboard.', 403);
    const email = await sessionEmail(request, env);
    if (!email) return signedOut();
    if (!sameOrigin(request)) return refused('Change people from the dashboard page.', 403);
    try {
      return method === 'POST' ? await add(request, env, email) : await remove(request, env, email);
    } catch (err) {
      if (isMissingTable(err)) return needsMigration();
      throw err;
    }
  });
}
