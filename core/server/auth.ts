// Magic link sign-in for /admin.
//   POST /admin/api/login        { "email": "...", "next"?: "/path" }  always the same answer for allowed and unknown
//                                addresses. On the review deploy a next is checked (safeNext) and carried in the link.
//   GET  /admin/api/verify?token= single use, 15 minutes; sets the session cookie and redirects to /admin/,
//                                or to /admin/?signin=expired when the link is expired, used or unknown. On the review
//                                deploy a link with &next= goes to safeNext(next) with _4sa_review=1 instead.
//   GET  /admin/api/handoff?token=&next=  the review deploy only, 404 elsewhere. A handoff link minted on the live
//                                dashboard (POST /admin/api/review?action=handoff, review.ts): single use, HANDOFF_MINUTES;
//                                starts a session like verify and redirects to safeNext(next) with _4sa_review=1, or to
//                                /admin/?signin=expired when the token is expired, used, unknown or its person is no
//                                longer allowed. A refused link keeps its page: /admin/?signin=expired&next=<page> when
//                                safeNext(next) is not /.
//   POST /admin/api/logout      ends the session and clears the cookie (and the review key on the review deploy)
//   GET  /admin/api/me           { signedIn: true, email, env, canEditFunnels, canApproveReview, reviewSite, people: Person[] } or 401 { signedIn: false }
//                                env is this deploy (production, preview or development), so the dashboard reads its events;
//                                canApproveReview says whether the review board's approvals and card moves are open to this person;
//                                people is who can sign in, each { email, source: 'hosting' | 'added' | 'domain', lastSignIn,
//                                addedBy?, addedAt? } (people() below). POST and DELETE /admin/api/people change it (people.ts).
// Tokens and sessions are stored only as keyed hashes (HMAC with ANALYTICS_SECRET). A sign-in token is hashed under the
// label token and a handoff token under handoff, so neither can be used as the other. Each is used in one UPDATE, so two
// clicks at once cannot both sign in, and the allowlist is checked again when it is used.
// The review key: on the review deploy (ANALYTICS_REVIEW_SITE=1) only, verify, handoff and every 200 from me (and from
// GET /admin/api/review) set a_review_key on Path=/, HttpOnly, for 12 hours: the key of the current generation
// (a_review_site.key_gen, 0 with no row), which the vercel.json gate compares (review-key.ts). Every 401 from them clears
// it, so signing out or leaving the allowlist ends review access in that browser. It is never set or cleared on any
// other deploy.
// The review marker: sign-in also sets a_review=1 on Path=/ for as long as the session cookie lasts. It is not HttpOnly,
// because the site's inline loader reads it to decide whether to load the review overlay (review.ts). It holds no
// secret and signs nobody in. A 200 from me sets it again, for the session's max age, when the request lacks a_review=1
// or the session was renewed, so it lasts as long as the session. Logout clears it, and so does me whenever it answers
// 401.
import { keyClear, keyCookie } from './review-key.ts';
import {
  allowed, allowedByEnv, clientIp, cookieValue, db, eventEnv, guard, hit, isMissingTable, isProduction, isReviewSite, json, keyedHash, normalEmail, nowOf, randomToken,
  sameOrigin, sessionDays, sessionEmail, SESSION_COOKIE, signedOut, text, type Env, type Query
} from './shared.ts';
import { canApproveReview, canEditFunnels } from './permissions.ts';

export const TOKEN_MINUTES = 15;
export const LOGIN_LIMIT = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const SENT = 'If that address can sign in, a sign-in link is on its way. It works once, for 15 minutes.';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const DAY_MS = 86_400_000;
function sessionCookie(value: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${value}; Path=/admin; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
export const REVIEW_MARKER = 'a_review';
const markerCookie = (maxAge: number) => `${REVIEW_MARKER}=1; Path=/; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const MARKER_CLEAR = `${REVIEW_MARKER}=; Path=/; Max-Age=0; Secure; SameSite=Lax`;

/** The same response with more set-cookie headers. Appended to a fresh Headers, so every cookie is its own header. */
export function withCookies(res: Response, ...cookies: string[]): Response {
  if (!cookies.length) return res;
  const headers = new Headers(res.headers);
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

// ---------- The review site ----------

export const HANDOFF_MINUTES = 2;
const NEXT_MAX = 300;
const NEXT_BASE = 'https://next.invalid';

/** One leading /, never // or a backslash, no control character, at most NEXT_MAX characters. */
function plainPath(s: string): boolean {
  return s.length <= NEXT_MAX && s.startsWith('/') && !s.startsWith('//') && !s.includes('\\') && !/[\u0000-\u001f\u007f]/.test(s);
}
/** s resolved against the fixed base: its path, query and hash when it stays on the base, else null. */
function resolved(s: string): string | null {
  try {
    const u = new URL(s, NEXT_BASE);
    return u.origin === NEXT_BASE ? u.pathname + u.search + u.hash : null;
  } catch {
    return null;
  }
}
/**
 * Where to send someone after sign-in or handoff: a path on this site, or / for anything else. The value is resolved
 * first, so its dot segments are gone ('/.//x', '/a/..//x' and '/%2e//x' all become '//x'), and every check is made on
 * what it resolved to: it passes plainPath, and still does after one round of percent decoding and resolving again, so
 * an escaped //host or \ is refused too. The raw value must pass plainPath as well, because resolving drops tabs and
 * newlines and turns a backslash into /. The answer is the resolved path with its query and hash, never the raw string,
 * so a Location built from it is the path a browser goes to.
 */
export function safeNext(raw: unknown): string {
  if (typeof raw !== 'string' || !raw || !plainPath(raw)) return '/';
  const out = resolved(raw);
  if (out === null || !plainPath(out)) return '/';
  let once: string;
  try { once = decodeURIComponent(out); } catch { return '/'; }
  const again = plainPath(once) ? resolved(once) : null;
  return again !== null && plainPath(again) ? out : '/';
}
/** A safe next with _4sa_review=1 added, so the review overlay loads on the page. Its query and fragment are kept.
 * safeNext's answer is already resolved, so its path here is the same path. Exported for the tests. */
export function reviewLanding(next: string): string {
  const u = new URL(safeNext(next), NEXT_BASE);
  u.searchParams.set('_4sa_review', '1');
  return u.pathname + u.search + u.hash;
}

/** The key generation now in force: a_review_site.key_gen, 0 when there is no row. Read only on the review deploy, so
 * the live site never touches the table. */
async function keyGen(q: Query): Promise<number> {
  const r = (await q(`SELECT key_gen FROM a_review_site WHERE id = 1`, []))[0];
  return Number(r?.key_gen ?? 0) || 0;
}
/** The review key cookie for the current generation, on the review deploy only; none elsewhere. */
export async function reviewKeyCookies(q: Query, env: Env): Promise<string[]> {
  return isReviewSite(env) ? keyCookie(env, await keyGen(q)) : [];
}

/** The review site's root from ANALYTICS_REVIEW_URL: an https address with no user or password, or null. */
export function reviewOrigin(env: Env): string | null {
  const raw = String(env.ANALYTICS_REVIEW_URL ?? '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * A handoff link for email to the review site, landing on next. The token is random, works once, for HANDOFF_MINUTES,
 * and is stored only as keyedHash(env, 'handoff', token), so a sign-in token can never be used as one and the other way
 * round. The caller has checked the review address (reviewOrigin) and the session.
 */
export async function mintHandoff(q: Query, env: Env, origin: string, email: string, next: string, now: Date): Promise<string> {
  const token = randomToken();
  await q(`INSERT INTO a_tokens (hash, email, expires_at) VALUES ($1::text, $2::text, $3::timestamptz)`,
    [keyedHash(env, 'handoff', token), email, new Date(now.getTime() + HANDOFF_MINUTES * 60_000).toISOString()]);
  return `${origin}/admin/api/handoff?token=${encodeURIComponent(token)}&next=${encodeURIComponent(safeNext(next))}`;
}

async function readLogin(request: Request): Promise<{ email: unknown; next: unknown }> {
  const raw = (await request.text()).slice(0, 2000);
  const type = (request.headers.get('content-type') || '').toLowerCase();
  if (type.includes('application/x-www-form-urlencoded')) {
    const p = new URLSearchParams(raw);
    return { email: p.get('email'), next: p.get('next') };
  }
  try {
    const b = JSON.parse(raw) as { email?: unknown; next?: unknown };
    return { email: b?.email, next: b?.next };
  } catch { return { email: null, next: null }; }
}

async function sendLink(env: Env, email: string, link: string): Promise<void> {
  const key = env.RESEND_API_KEY, from = env.ADMIN_EMAIL_FROM;
  if (!key || !from) {
    // Only reached outside production (production refuses earlier). The link is for local and preview testing.
    (env.log || console.log)(`analytics: sign-in link for ${email} (email is not set up here): ${link}`);
    return;
  }
  const doFetch = env.fetch || fetch;
  const res = await doFetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [email],
      subject: 'Your dashboard sign-in link',
      text: `Use this link to sign in to your dashboard:\n\n${link}\n\nIt works once, for 15 minutes. If you did not ask for it, you can ignore this email.`,
      html: `<p>Use this link to sign in to your dashboard:</p><p><a href="${link}">Sign in</a></p><p>It works once, for 15 minutes. If you did not ask for it, you can ignore this email.</p>`
    })
  }).catch(() => null);
  if (!res || !res.ok) console.error(`analytics: Resend did not accept the sign-in email (status ${res ? res.status : 'no response'}).`);
}

export async function login(request: Request, env: Env): Promise<Response> {
  const started = Date.now();
  const res = await guard(async () => {
    if (request.method !== 'POST') return text('Use POST.', 405, { allow: 'POST' });
    if (isProduction(env) && (!env.RESEND_API_KEY || !env.ADMIN_EMAIL_FROM)) {
      return text('Sign-in by email is not set up yet. Add RESEND_API_KEY and ADMIN_EMAIL_FROM to the site settings.', 503);
    }
    if (!sameOrigin(request)) return json({ ok: false, message: 'Sign in from the dashboard page.' }, 403);
    const q = db(env), now = nowOf(env);
    const body = await readLogin(request);
    const email = normalEmail(body.email);
    if (!email) return json({ ok: false, message: 'Enter a valid email address.' }, 400);

    // 5 per 15 minutes per IP (refused) and per address (answered as sent, but no email goes). The address is hashed, so
    // a_rate holds no emails.
    const [byIp, byEmail] = await Promise.all([
      hit(q, `login:ip:${keyedHash(env, 'ip', clientIp(request))}`, LOGIN_WINDOW_MS, now),
      hit(q, `login:email:${keyedHash(env, 'email', email)}`, LOGIN_WINDOW_MS, now)
    ]);
    if (byIp > LOGIN_LIMIT) {
      return json({ ok: false, message: 'Too many sign-in requests. Wait 15 minutes and try again.' }, 429, { 'retry-after': '900' });
    }
    // Over the per-address limit: the answer is the same as when a link is sent, and nothing is sent. A refusal here would
    // let anyone lock the owner out of the sign-in form by asking for links to their address from other IPs.
    if (byEmail > LOGIN_LIMIT) return json({ ok: true, message: SENT });

    if (await allowed(env, email, q)) {
      const token = randomToken();
      await q(`INSERT INTO a_tokens (hash, email, expires_at) VALUES ($1::text, $2::text, $3::timestamptz)`,
        [keyedHash(env, 'token', token), email, new Date(now.getTime() + TOKEN_MINUTES * 60_000).toISOString()]);
      // On the review site the link carries the page the person came from (the sign-in card sends it), checked here.
      const back = isReviewSite(env) && typeof body.next === 'string' && body.next ? `&next=${encodeURIComponent(safeNext(body.next))}` : '';
      const link = `${new URL(request.url).origin}/admin/api/verify?token=${encodeURIComponent(token)}${back}`;
      await sendLink(env, email, link);
      // Housekeeping: drop tokens and sessions that ended more than a day ago.
      const old = new Date(now.getTime() - 86_400_000).toISOString();
      await q(`DELETE FROM a_tokens WHERE expires_at < $1::timestamptz`, [old]);
      await q(`DELETE FROM a_sessions WHERE expires_at < $1::timestamptz`, [old]);
    }
    return json({ ok: true, message: SENT });
  });
  // Allowed and unknown addresses take about the same time, so timing does not tell them apart.
  const wait = (env.loginMinMs ?? 700) - (Date.now() - started);
  if (wait > 0) await sleep(wait);
  return res;
}

const redirect = (location: string, headers: Record<string, string> = {}) => new Response(null, {
  status: 303, headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...headers }
});
// The sign-in card reads ?signin=expired and says the link expired or was already used.
const failed = () => redirect('/admin/?signin=expired');
// A refused handoff keeps the page the person was going to, when it is a page (not /), so the card can bring them back.
const failedHandoff = (next: string | null) => {
  const page = safeNext(next);
  return redirect(page === '/' ? '/admin/?signin=expired' : `/admin/?signin=expired&next=${encodeURIComponent(page)}`);
};

/**
 * Uses a token in one statement, so two clicks at once cannot both sign in: the email when the token, hashed under
 * label, is unused, unexpired and its person is still allowed; else null.
 */
async function useToken(q: Query, env: Env, label: 'token' | 'handoff', token: string, now: Date): Promise<string | null> {
  if (!token || token.length > 100) return null;
  const rows = await q(
    `UPDATE a_tokens SET used_at = $2::timestamptz
     WHERE hash = $1::text AND used_at IS NULL AND expires_at > $2::timestamptz
     RETURNING email`,
    [keyedHash(env, label, token), now.toISOString()]
  );
  const email = rows[0]?.email;
  return typeof email === 'string' && await allowed(env, email, q) ? email : null;
}

/** Starts a session for email: the session row and last sign-in, then the set-cookie values to send: the session, the
 * review marker, and on the review deploy the review key. */
export async function startSession(q: Query, env: Env, email: string, now: Date): Promise<string[]> {
  const session = randomToken();
  await q(`INSERT INTO a_sessions (hash, email, created_at, expires_at) VALUES ($1::text, $2::text, $3::timestamptz, $4::timestamptz)`,
    [keyedHash(env, 'session', session), email, now.toISOString(), new Date(now.getTime() + sessionDays(env) * DAY_MS).toISOString()]);
  await q(
    `INSERT INTO a_people (email, added_at, added_by, last_sign_in) VALUES ($1::text, $2::timestamptz, 'allowlist', $2::timestamptz)
     ON CONFLICT (email) DO UPDATE SET last_sign_in = EXCLUDED.last_sign_in`,
    [email, now.toISOString()]
  );
  const maxAge = sessionDays(env) * 86400;
  return [sessionCookie(session, maxAge), markerCookie(maxAge), ...await reviewKeyCookies(q, env)];
}

export async function verify(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    const params = new URL(request.url).searchParams;
    const q = db(env), now = nowOf(env);
    const email = await useToken(q, env, 'token', params.get('token') || '', now);
    if (!email) return failed();
    // On the review site a link that carries next goes back to that page with the overlay on; any other goes to /admin/.
    const next = isReviewSite(env) ? params.get('next') : null;
    return withCookies(redirect(next !== null ? reviewLanding(next) : '/admin/'), ...await startSession(q, env, email, now));
  });
}

/**
 * GET /admin/api/handoff?token=&next= on the review deploy only (404 elsewhere, and the token is left alone). Uses a
 * handoff token like verify uses a sign-in token, starts a session with the review key, and sends the person to next
 * with the overlay on. A used, expired or unknown token, or a person no longer allowed, goes to the sign-in card.
 */
export async function handoff(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (!isReviewSite(env)) return json({ ok: false, message: 'No such route.' }, 404);
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    const params = new URL(request.url).searchParams;
    const q = db(env), now = nowOf(env);
    const email = await useToken(q, env, 'handoff', params.get('token') || '', now);
    if (!email) return failedHandoff(params.get('next'));
    return withCookies(redirect(reviewLanding(params.get('next') ?? '/')), ...await startSession(q, env, email, now));
  });
}

/** One entry on Settings, People. source says where the access comes from: hosting (ANALYTICS_ALLOWLIST, an @domain
 * entry included), added (granted on Settings, People, with who added it and when) or domain (signed in through an
 * @domain rule). lastSignIn, and addedAt for added people, are dates in ANALYTICS_TIMEZONE, '' when not known. */
export type Person = { email: string; source: 'hosting' | 'added' | 'domain'; lastSignIn: string; addedBy?: string; addedAt?: string };

/**
 * Who can sign in: each allowlist entry, then each active grant newest first, then the other people who signed in
 * through a domain rule. An address the allowlist covers is listed only for the allowlist, so it has no Remove. Two
 * queries; before the migration the grants are left out and nothing throws.
 */
export async function people(env: Env): Promise<Person[]> {
  const entries = [...new Set(String(env.ANALYTICS_ALLOWLIST || '').split(/[,;\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean))];
  const q = db(env);
  const tz = env.ANALYTICS_TIMEZONE || 'America/Chicago';
  const when = (v: unknown): string => {
    if (!v) return '';
    try { return new Date(v as string).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz }); } catch { return ''; }
  };
  const [signIns, grants] = await Promise.all([
    q(`SELECT email, last_sign_in FROM a_people WHERE last_sign_in IS NOT NULL ORDER BY last_sign_in DESC`, []),
    q(`SELECT email, added_by, added_at FROM a_access WHERE removed_at IS NULL ORDER BY added_at DESC, email`, [])
      .catch((err: unknown) => { if (isMissingTable(err)) return []; throw err; })
  ]);
  const last = new Map<string, string>();
  for (const r of signIns) if (typeof r.email === 'string') last.set(r.email, when(r.last_sign_in));

  const out: Person[] = entries.map(e => ({ email: e, source: 'hosting', lastSignIn: e.startsWith('@') ? '' : last.get(e) || '' }));
  const listed = new Set(entries);
  for (const r of grants) {
    if (typeof r.email !== 'string' || listed.has(r.email) || allowedByEnv(env, r.email)) continue;
    listed.add(r.email);
    out.push({ email: r.email, source: 'added', lastSignIn: last.get(r.email) || '', addedBy: String(r.added_by ?? ''), addedAt: when(r.added_at) });
  }
  for (const [email, lastSignIn] of last) {
    if (listed.has(email) || !allowedByEnv(env, email)) continue;
    listed.add(email);
    out.push({ email, source: 'domain', lastSignIn });
  }
  return out;
}

// POST /admin/api/logout ends this browser's session. With ?all=1 it ends every session of the person signed in,
// on every browser (signed in only). On the review deploy every answer here also clears the review key (keyClear), so
// signing out ends review access in this browser at once; elsewhere keyClear is empty.
export async function logout(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'POST') return text('Use POST.', 405, { allow: 'POST' });
    if (!sameOrigin(request)) return json({ ok: false, message: 'Sign out from the dashboard page.' }, 403);
    const q = db(env);
    if (new URL(request.url).searchParams.get('all') === '1') {
      const email = await sessionEmail(request, env);
      if (!email) return withCookies(signedOut(), MARKER_CLEAR, ...keyClear(env));
      await q(`DELETE FROM a_sessions WHERE email = $1::text`, [email]);
      return withCookies(json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) }), MARKER_CLEAR, ...keyClear(env));
    }
    const token = cookieValue(request, SESSION_COOKIE);
    if (token && token.length <= 100) await q(`DELETE FROM a_sessions WHERE hash = $1::text`, [keyedHash(env, 'session', token)]);
    return withCookies(json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) }), MARKER_CLEAR, ...keyClear(env));
  });
}

// A session in use is renewed for another full lifetime once it is a day old, so a browser that keeps opening the
// dashboard stays signed in. One write a day at most; the cookie is reissued with the same token. A session is never
// renewed once it is SESSION_MAX_DAYS old, so a stolen cookie cannot be kept alive for ever: it ends at most one
// lifetime after that, and the person signs in again by email.
export const SESSION_MAX_DAYS = 90;
async function renew(request: Request, env: Env): Promise<Record<string, string>> {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token || token.length > 100) return {};
  const now = nowOf(env), days = sessionDays(env);
  const rows = await db(env)(
    `UPDATE a_sessions SET expires_at = $3::timestamptz
     WHERE hash = $1::text AND expires_at > $2::timestamptz AND expires_at < $4::timestamptz AND created_at > $5::timestamptz RETURNING hash`,
    [keyedHash(env, 'session', token), now.toISOString(), new Date(now.getTime() + days * DAY_MS).toISOString(), new Date(now.getTime() + (days - 1) * DAY_MS).toISOString(),
      new Date(now.getTime() - SESSION_MAX_DAYS * DAY_MS).toISOString()]
  );
  return rows.length ? { 'set-cookie': sessionCookie(token, days * 86400) } : {};
}

export async function me(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    const email = await sessionEmail(request, env);
    if (!email) return withCookies(signedOut(), MARKER_CLEAR, ...keyClear(env));
    const body = { signedIn: true, email, env: eventEnv(env), canEditFunnels: canEditFunnels(email), canApproveReview: canApproveReview(email), people: await people(env), sessionDays: sessionDays(env), reviewSite: isReviewSite(env) };
    const renewed = await renew(request, env);
    const res = json(body, 200, renewed);
    // The marker follows the session: set when this browser lacks it (signed in before the marker existed, or it was
    // cleared), and set again with each renewal, so it never ends before the session does.
    const hasMarker = cookieValue(request, REVIEW_MARKER) === '1';
    const marked = renewed['set-cookie'] || !hasMarker ? withCookies(res, markerCookie(sessionDays(env) * 86400)) : res;
    // On the review site the key is set again on every 200, so it lasts 12 hours from the last time the overlay asked.
    return withCookies(marked, ...await reviewKeyCookies(db(env), env));
  });
}
