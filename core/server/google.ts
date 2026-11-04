// Connect Search Console, on the client's own Google OAuth app (GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET).
//   GET /admin/api/google/connect    signed in: 302 to Google's consent screen for the read-only Search Console scope,
//                                    with offline access and prompt=consent, so Google always returns a refresh token
//   GET /admin/api/google/callback   signed in, state checked: exchanges the code, seals the refresh token into
//                                    a_google.grant_sealed, picks the site's property, then 302 to /admin#/content/search.
//                                    A refusal goes to the same page with ?google=state|denied|failed|notoken.
//   accessToken(q, env)              a fresh access token from the sealed grant, or null when there is none or Google
//                                    says it was revoked (then a_google.error says so). A Google outage throws.
//   disconnect(q, env)               forgets the grant (DELETE content/search?grant=1 in gsc.ts) and asks Google to revoke it.
//
// Security:
//   state     <expiry>.<hmac>, the hmac being keyedHash('oauth') over the session's own hash, the email and the expiry.
//             Only the session that started Connect can finish it, within 10 minutes. Nothing about it is stored.
//   redirect  https://<request host>/admin/api/google/callback, the same in both steps. Google only accepts a URI
//             registered on the client's app, so Connect works from the domain the Owner registered.
//   grant     the refresh token is sealed with seal() (AES-256-GCM, key from ANALYTICS_SECRET) and never leaves the
//             server: not in a response, a log or an error message.
// Every Google call goes through env.fetch, so tests never call Google.
import { timingSafeEqual } from 'node:crypto';
import { configured } from './keys.ts';
import { seal, unseal } from './seal.ts';
import {
  cookieValue, db, empty, guard, json, keyedHash, nowOf, requestHosts, sessionEmail, SESSION_COOKIE, signedOut,
  type Env, type Query, type Row
} from './shared.ts';

export const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const GSC_API = 'https://searchconsole.googleapis.com/webmasters/v3';
const STATE_MS = 10 * 60_000;
const CALL_MS = 20_000;

export const REVOKED = 'The Google grant was revoked or expired. Connect Search Console again.';
const UNREADABLE = 'The stored Google grant could not be read, which happens when ANALYTICS_SECRET changes. Connect Search Console again.';
const SETTINGS = 'Add GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET, the client\'s own Google OAuth app, in the hosting settings first.';
const PAGE = '/admin#/content/search';

const redirect = (location: string) => empty(302, { location });

/** The callback URI, built the same way in both steps: https, the request's own host. http only for a local host. */
function redirectUri(request: Request): string {
  const u = new URL(request.url);
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(u.host);
  return `${local ? u.protocol : 'https:'}//${u.host}/admin/api/google/callback`;
}

/** The site's domain without www: the configured one, else the request host. */
export function siteDomain(env: Env, request: Request): string {
  const own = String(env.site?.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  return own || [...requestHosts(request)][0] || '';
}

/** sc-domain first, then the https URL property, then the www one. */
export function propertyFor(sites: string[], domain: string): string | null {
  for (const want of [`sc-domain:${domain}`, `https://${domain}/`, `https://www.${domain}/`]) if (sites.includes(want)) return want;
  return null;
}

// ---------- State ----------

function sessionHash(request: Request, env: Env): string {
  return keyedHash(env, 'session', cookieValue(request, SESSION_COOKIE) || '');
}
function stateMac(env: Env, request: Request, email: string, exp: string): string {
  return keyedHash(env, 'oauth', `${sessionHash(request, env)}\n${email}\n${exp}`);
}
function makeState(env: Env, request: Request, email: string): string {
  const exp = (nowOf(env).getTime() + STATE_MS).toString(36);
  return `${exp}.${stateMac(env, request, email, exp)}`;
}
function stateOk(env: Env, request: Request, email: string, state: string): boolean {
  const m = /^([0-9a-z]{1,12})\.([0-9a-f]{64})$/.exec(state);
  if (!m) return false;
  const want = Buffer.from(stateMac(env, request, email, m[1]!)), got = Buffer.from(m[2]!);
  if (!timingSafeEqual(want, got)) return false;
  const exp = parseInt(m[1]!, 36), now = nowOf(env).getTime();
  return exp > now && exp <= now + STATE_MS;
}

// ---------- Google calls ----------

async function call(env: Env, url: string, init: RequestInit): Promise<{ status: number; body: Row }> {
  const f = env.fetch || fetch;
  const res = await f(url, { ...init, signal: AbortSignal.timeout(CALL_MS) });
  let body: Row = {};
  try { body = (await res.json()) as Row; } catch { /* not JSON */ }
  return { status: res.status, body: body && typeof body === 'object' ? body : {} };
}
const form = (env: Env, extra: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
  body: new URLSearchParams({ client_id: String(env.GOOGLE_OAUTH_CLIENT_ID).trim(), client_secret: String(env.GOOGLE_OAUTH_CLIENT_SECRET).trim(), ...extra }).toString()
});
/** Google's own words for an error, short and on one line, never a token. */
export function googleMessage(body: Row): string {
  const e = body.error as Row | string | undefined;
  const text = typeof e === 'object' && e ? String(e.message || e.status || '') : String(body.error_description || e || '');
  return text.replace(/\s+/g, ' ').trim().slice(0, 200) || 'no message';
}

// ---------- Handlers ----------

export async function connect(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return json({ ok: false, message: 'Use GET.' }, 405, { allow: 'GET' });
    const email = await sessionEmail(request, env);
    if (!email) return signedOut();
    if (!configured(env, 'google')) return json({ ok: false, message: SETTINGS }, 409);
    const p = new URLSearchParams({
      client_id: String(env.GOOGLE_OAUTH_CLIENT_ID).trim(), redirect_uri: redirectUri(request), response_type: 'code',
      scope: SCOPE, access_type: 'offline', prompt: 'consent', state: makeState(env, request, email)
    });
    return redirect(`${AUTH_URL}?${p}`);
  });
}

// Postgres "undefined table": the code runs before the migration that adds a_google.
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';

export async function callback(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return json({ ok: false, message: 'Use GET.' }, 405, { allow: 'GET' });
    const email = await sessionEmail(request, env);
    if (!email) return signedOut();
    if (!configured(env, 'google')) return json({ ok: false, message: SETTINGS }, 409);
    const url = new URL(request.url), refused = (why: string) => redirect(`${PAGE}?google=${why}`);
    // The state is checked before anything else, so a forged callback never reaches Google or the database.
    if (!stateOk(env, request, email, url.searchParams.get('state') || '')) return refused('state');
    if (url.searchParams.get('error')) return refused('denied');
    const code = url.searchParams.get('code') || '';
    if (!code || code.length > 2048) return refused('failed');
    const ex = await call(env, TOKEN_URL, form(env, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(request) }));
    if (ex.status !== 200 || typeof ex.body.access_token !== 'string') return refused('failed');
    if (typeof ex.body.refresh_token !== 'string' || !ex.body.refresh_token) return refused('notoken');
    const q = db(env);
    // The domain saved on the Target prompts page wins, so a Connect from a Preview address looks for the real site.
    const saved = await q(`SELECT domain FROM a_prompt_settings WHERE id = 1`, []).catch(err => { if (NOT_MIGRATED(err)) return []; throw err; });
    const domain = String(saved[0]?.domain || '').trim() || siteDomain(env, request);
    const listed = await call(env, `${GSC_API}/sites`, { headers: { authorization: `Bearer ${ex.body.access_token}`, accept: 'application/json' } });
    let property: string | null = null, error: string | null = null;
    if (listed.status !== 200) error = `Search Console did not list the properties (${listed.status}: ${googleMessage(listed.body)}). Connect Search Console again.`;
    else {
      const entries = Array.isArray(listed.body.siteEntry) ? (listed.body.siteEntry as Row[]) : [];
      const sites = entries.filter(s => typeof s.siteUrl === 'string' && s.permissionLevel !== 'siteUnverifiedUser').map(s => String(s.siteUrl));
      property = propertyFor(sites, domain);
      if (!property) error = sites.length
        ? `No Search Console property for ${domain}. This Google user can see ${sites.slice(0, 10).join(', ')}${sites.length > 10 ? ` and ${sites.length - 10} more` : ''}. Give it access to ${domain}, or connect with a user that has it.`
        : `This Google user cannot see any Search Console property. Connect with a user that has access to ${domain}.`;
    }
    try {
      // Rows belong to one property. A Connect that picks another one drops the old rows, so they never mix.
      const before = (await q(`SELECT property FROM a_google WHERE id = 1`, []))[0]?.property ?? null;
      if (property && before && before !== property) await q(`DELETE FROM a_gsc_rows`, []);
      await q(
        // Another property starts its sync from the beginning (gsc.ts keeps how far it got in synced_from and synced_to).
        `UPDATE a_google SET property = coalesce($1::text, property), grant_sealed = $2::text, granted_by = $3::text, granted_at = $4::timestamptz, error = $5::text,
           synced_from = CASE WHEN $1::text IS NOT NULL AND property IS DISTINCT FROM $1::text THEN NULL ELSE synced_from END,
           synced_to = CASE WHEN $1::text IS NOT NULL AND property IS DISTINCT FROM $1::text THEN NULL ELSE synced_to END
         WHERE id = 1`,
        [property, seal(env, ex.body.refresh_token), email, nowOf(env).toISOString(), error]
      );
    } catch (err) {
      if (NOT_MIGRATED(err)) return json({ ok: false, message: 'Search Console needs the database migration. Run it (INSTALL.md step 3), then connect again.' }, 503);
      throw err;
    }
    return redirect(PAGE);
  });
}

/**
 * A fresh access token, or null: no grant, a grant that cannot be unsealed, or Google's invalid_grant (revoked or
 * expired). The last two set a_google.error. Any other failure throws, so a job records a failed run.
 */
export async function accessToken(q: Query, env: Env): Promise<string | null> {
  const row = (await q(`SELECT grant_sealed FROM a_google WHERE id = 1`, []))[0];
  if (!row?.grant_sealed) return null;
  const refresh = unseal(env, String(row.grant_sealed));
  if (!refresh) { await setError(q, UNREADABLE); return null; }
  const r = await call(env, TOKEN_URL, form(env, { grant_type: 'refresh_token', refresh_token: refresh }));
  if (r.status === 200 && typeof r.body.access_token === 'string') return r.body.access_token;
  if (r.status === 400 && r.body.error === 'invalid_grant') { await setError(q, REVOKED); return null; }
  throw new Error(`Google did not refresh the access token (${r.status}: ${googleMessage(r.body)}).`);
}

async function setError(q: Query, message: string): Promise<void> {
  await q(`UPDATE a_google SET error = $1::text WHERE id = 1`, [message]);
}

/** Forgets the grant and its error, keeps the property and the rows. Asks Google to revoke the token, best effort. */
export async function disconnect(q: Query, env: Env): Promise<void> {
  const row = (await q(`UPDATE a_google g SET grant_sealed = NULL, granted_by = NULL, granted_at = NULL, error = NULL
    FROM (SELECT grant_sealed FROM a_google WHERE id = 1) old WHERE g.id = 1 RETURNING old.grant_sealed`, []))[0];
  const refresh = row?.grant_sealed ? unseal(env, String(row.grant_sealed)) : null;
  if (!refresh) return;
  try {
    await call(env, REVOKE_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refresh }).toString() });
  } catch { /* the grant is gone from this site either way */ }
}
