// Connect Search Console, on the client's own Google OAuth app (GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET).
//   GET /admin/api/google/connect    signed in: 302 to Google's consent screen for the read-only Search Console scope,
//                                    with offline access and prompt=consent, so Google always returns a refresh token.
//                                    ?to=settings brings the person back to Settings, Connections instead of Content.
//   GET /admin/api/google/callback   signed in, state checked: exchanges the code, seals the refresh token into
//                                    a_google.grant_sealed, picks the site's property, then 302 to /admin#/content/search
//                                    (or /admin#/settings/connections when Connect started there).
//                                    A refusal goes to the same page with ?google=state|denied|failed|notoken.
//   accessToken(q, env)              a fresh access token from the sealed grant, or null when there is none or Google
//                                    says it was revoked (then a_google.error says so). A Google outage throws.
//   disconnect(q, env)               forgets the grant (DELETE content/search?grant=1 in gsc.ts) and asks Google to revoke it.
//   findProperty(env, token, domain) lists the grant's properties and picks the site's (callback, and a sync with none)
//   storeProperty(q, property)       keeps a property picked from the list (content/search?action=property), no new Connect
//   visibleOf(error)                 the properties a no-match error names, for a page to offer
//   propertyFor(sites, domain)       sc-domain on the bare domain (www. or not), then https, then http URL properties
//   apiOff(status, body)             the stored error when Google says the Search Console API is turned off in the OAuth
//                                    app's Cloud project (403 accessNotConfigured or SERVICE_DISABLED), or null
//   fixOf(error)                     { text, url } for such an error: its words, and the console page that turns the API on
//   needsConnect(error)              true only for an error a new Connect fixes: a revoked or unreadable grant, a 401, a
//                                    permission refusal, a Google user without the property
//
// Security:
//   state     <expiry>.<hmac>, the hmac being keyedHash('oauth') over the session's own hash, the email and the expiry,
//             or <expiry>.<hmac>.s when Connect started on Settings (the s is under the hmac too). Only the session that
//             started Connect can finish it, within 10 minutes. Nothing about it is stored.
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
const SETTINGS_PAGE = '/admin#/settings/connections';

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

/** The property for a domain: sc-domain on the bare domain first (www. or not), then the https URL properties, then http. */
export function propertyFor(sites: string[], domain: string): string | null {
  const d = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''), bare = d.replace(/^www\./, '');
  const want = [`sc-domain:${bare}`, ...['https', 'http'].flatMap(s => [`${s}://${d}/`, `${s}://www.${bare}/`, `${s}://${bare}/`])];
  return [...new Set(want)].find(w => sites.includes(w)) || null;
}

/** The domain a property is for: sc-domain:example.com and https://www.example.com/ are both example.com. */
export function domainOfProperty(property: string): string {
  return property.trim().toLowerCase().replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
}

/** The properties a no-match error lists (findProperty), so a page can offer them to pick from. Empty for any other error. */
export function visibleOf(error: unknown): string[] {
  const m = /^No Search Console property matches Your site, [^ ]+\. This Google user can see (.+?)(?: and \d+ more)?\. Pick one/.exec(typeof error === 'string' ? error : '');
  return m ? m[1]!.split(', ').filter(Boolean) : [];
}

// ---------- State ----------

function sessionHash(request: Request, env: Env): string {
  return keyedHash(env, 'session', cookieValue(request, SESSION_COOKIE) || '');
}
/** Where Connect started: '' for the Search Console page, 's' for Settings. */
type Back = '' | 's';
function stateMac(env: Env, request: Request, email: string, exp: string, back: Back = ''): string {
  return keyedHash(env, 'oauth', `${sessionHash(request, env)}\n${email}\n${exp}${back ? `\n${back}` : ''}`);
}
function makeState(env: Env, request: Request, email: string, back: Back = ''): string {
  const exp = (nowOf(env).getTime() + STATE_MS).toString(36);
  return `${exp}.${stateMac(env, request, email, exp, back)}${back ? `.${back}` : ''}`;
}
const STATE = /^([0-9a-z]{1,12})\.([0-9a-f]{64})(?:\.(s))?$/;
/** The page a callback goes back to. Read before the state is checked, so a refusal lands where Connect started. */
const backOf = (state: string): string => (STATE.exec(state)?.[3] === 's' ? SETTINGS_PAGE : PAGE);
function stateOk(env: Env, request: Request, email: string, state: string): boolean {
  const m = STATE.exec(state);
  if (!m) return false;
  const want = Buffer.from(stateMac(env, request, email, m[1]!, (m[3] || '') as Back)), got = Buffer.from(m[2]!);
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
      scope: SCOPE, access_type: 'offline', prompt: 'consent',
      state: makeState(env, request, email, new URL(request.url).searchParams.get('to') === 'settings' ? 's' : '')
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
    const url = new URL(request.url), back = backOf(url.searchParams.get('state') || ''), refused = (why: string) => redirect(`${back}?google=${why}`);
    // The state is checked before anything else, so a forged callback never reaches Google or the database.
    if (!stateOk(env, request, email, url.searchParams.get('state') || '')) return refused('state');
    if (url.searchParams.get('error')) return refused('denied');
    const code = url.searchParams.get('code') || '';
    if (!code || code.length > 2048) return refused('failed');
    // Google not answering, or not in time, is the same as a refused exchange: back to the page with ?google=failed.
    const ex = await call(env, TOKEN_URL, form(env, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(request) })).catch(() => null);
    if (!ex || ex.status !== 200 || typeof ex.body.access_token !== 'string') return refused('failed');
    if (typeof ex.body.refresh_token !== 'string' || !ex.body.refresh_token) return refused('notoken');
    const q = db(env);
    // The grant is kept even when the properties cannot be listed now; Sync now lists them again.
    const { property, error } = await findProperty(env, String(ex.body.access_token), await propertyDomain(q, env, request))
      .catch(() => ({ property: null, error: 'Search Console did not answer when the properties were listed. Select Sync now to try again.' }));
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
    return redirect(back);
  });
}

/** The domain whose property Connect and Sync look for. The domain saved on the Target prompts page wins, so a Connect
 *  from a Preview address looks for the real site. */
export async function propertyDomain(q: Query, env: Env, request: Request): Promise<string> {
  const saved = await q(`SELECT domain FROM a_prompt_settings WHERE id = 1`, []).catch(err => { if (NOT_MIGRATED(err)) return []; throw err; });
  return String(saved[0]?.domain || '').trim() || siteDomain(env, request);
}

/** The properties this grant can see, or the error to store when Google would not list them. */
export async function listProperties(env: Env, token: string): Promise<{ sites: string[]; error: null } | { sites: null; error: string }> {
  const listed = await call(env, `${GSC_API}/sites`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  if (listed.status !== 200) return { sites: null, error: apiOff(listed.status, listed.body)
    || (listed.status === 401 || listed.status === 403
      ? `Search Console did not list the properties (${listed.status}: ${googleMessage(listed.body)}). Connect Search Console again.`
      : `Search Console did not list the properties (${listed.status}: ${googleMessage(listed.body)}). Select Sync now to try again.`) };
  // Only objects are entries: a null or a number in the list is left out instead of throwing.
  const entries = (Array.isArray(listed.body.siteEntry) ? listed.body.siteEntry as unknown[] : []).filter((s): s is Row => !!s && typeof s === 'object' && !Array.isArray(s));
  return { sites: entries.filter(s => typeof s.siteUrl === 'string' && s.permissionLevel !== 'siteUnverifiedUser').map(s => String(s.siteUrl)), error: null };
}

/**
 * Lists the properties this grant can see and picks the one for domain (Your site), or says plainly why there is none.
 * When the user can see properties but none is Your site, the advice is to pick one of them or set Your site: on a
 * Preview, Your site is often still the preview address, which no property is for.
 */
export async function findProperty(env: Env, token: string, domain: string): Promise<{ property: string | null; error: string | null }> {
  const listed = await listProperties(env, token);
  if (listed.error !== null) return { property: null, error: listed.error };
  const sites = listed.sites, property = propertyFor(sites, domain);
  if (property) return { property, error: null };
  return { property: null, error: sites.length
    ? `No Search Console property matches Your site, ${domain}. This Google user can see ${sites.slice(0, 10).join(', ')}${sites.length > 10 ? ` and ${sites.length - 10} more` : ''}. Pick one of them, or set Your site to the domain you track.`
    : `This Google user cannot see any Search Console property. Connect with a user that has access to ${domain}.` };
}

/**
 * Stores the property picked for this grant, as a Connect does: another property drops the old rows and starts its sync
 * from the beginning. The error is cleared. The caller has checked that the grant can see it.
 */
export async function storeProperty(q: Query, property: string): Promise<void> {
  const before = (await q(`SELECT property FROM a_google WHERE id = 1`, []))[0]?.property ?? null;
  if (before && before !== property) await q(`DELETE FROM a_gsc_rows`, []);
  await q(`UPDATE a_google SET error = NULL, property = $1::text,
      synced_from = CASE WHEN property IS DISTINCT FROM $1::text THEN NULL ELSE synced_from END,
      synced_to = CASE WHEN property IS DISTINCT FROM $1::text THEN NULL ELSE synced_to END
    WHERE id = 1`, [property]);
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

export async function setError(q: Query, message: string): Promise<void> {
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

// ---------- The Search Console API turned off ----------
// A Google Cloud project has each API off until someone turns it on. With the Search Console API off, every call answers
// 403 with reason accessNotConfigured (errors[]) and SERVICE_DISABLED (details[], an ErrorInfo whose metadata carries the
// activationUrl and the project as consumer "projects/<number>"). That is a setup step, not "no data" and not a reason to
// connect again, so it is stored as the error with a link to the page that turns it on. The structured fields are read,
// never the message text, which googleMessage() cuts short (and with it the link's ?project= part).

export const API_OFF = 'Turn on the Google Search Console API';
const LIBRARY = 'https://console.cloud.google.com/apis/library/searchconsole.googleapis.com';
// Only Google's own console is ever linked to, whatever the error carries.
const CONSOLE_URL = /^https:\/\/console\.(?:cloud|developers)\.google\.com\/[^\s"'<>]*$/;
const asRow = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {});
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map(asRow) : []);

/** The project number, from the ErrorInfo's consumer ("projects/N") or containerInfo, else from Google's message. */
function projectOf(e: Row): string {
  for (const d of rows(e.details)) {
    const m = asRow(d.metadata);
    const n = /^projects\/(\d{1,30})$/.exec(String(m.consumer || ''))?.[1] || (/^\d{1,30}$/.test(String(m.containerInfo || '')) ? String(m.containerInfo) : '');
    if (n) return n;
  }
  return /project (\d{1,30})\b/.exec(String(e.message || ''))?.[1] || '';
}

/** The console page that turns the API on: the error's own activation link when it is Google's console and names the
 *  project, else one built from the project number. */
function activationUrl(e: Row, project: string): string {
  const details = rows(e.details);
  const links = [
    ...details.map(d => String(asRow(d.metadata).activationUrl || '')),
    ...details.flatMap(d => rows(d.links).map(l => String(l.url || '')))
  ].filter(u => CONSOLE_URL.test(u) && (!project || u.includes(`project=${project}`)));
  if (links[0]) return links[0];
  return project ? `${LIBRARY}?project=${project}` : LIBRARY;
}

/** The error to store when Google says the Search Console API is turned off, or null for any other answer. */
export function apiOff(status: number, body: Row): string | null {
  if (status !== 403) return null;
  const e = asRow(body.error);
  const off = rows(e.errors).some(x => x.reason === 'accessNotConfigured') || rows(e.details).some(x => x.reason === 'SERVICE_DISABLED')
    || /has not been used in project \d+ before or it is disabled/.test(String(e.message || ''));
  if (!off) return null;
  const project = projectOf(e);
  return `${API_OFF} in ${project ? `Google Cloud project ${project}` : 'your Google Cloud project'}, wait a few minutes, then select Sync now. ${activationUrl(e, project)}`;
}

/** For an error apiOff() wrote: its words and the console link, so a page can show the link as a link. Else null. */
export function fixOf(error: unknown): { text: string; url: string } | null {
  const s = typeof error === 'string' ? error : '';
  if (!s.startsWith(API_OFF)) return null;
  const m = /\s(https:\/\/\S+)$/.exec(s);
  return m && CONSOLE_URL.test(m[1]!) ? { text: s.slice(0, m.index).trim(), url: m[1]! } : null;
}

/** Whether a new Connect is what fixes this error: a token or permission problem. A turned off API or an outage is not. */
export function needsConnect(error: unknown): boolean {
  const s = typeof error === 'string' ? error : '';
  if (!s || fixOf(s)) return false;
  return s === REVOKED || s === UNREADABLE || /invalid_grant|\b401\b|sufficient permission|PERMISSION_DENIED|Connect Search Console again|connect with a user/i.test(s);
}
