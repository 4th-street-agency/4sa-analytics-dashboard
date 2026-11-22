// Magic link sign-in for /admin.
//   POST /admin/api/login        { "email": "..." }  always the same answer for allowed and unknown addresses
//   GET  /admin/api/verify?token= single use, 15 minutes; sets the session cookie and redirects to /admin/,
//                                or to /admin/?signin=expired when the link is expired, used or unknown
//   POST /admin/api/logout       ends the session and clears the cookie
//   GET  /admin/api/me           { signedIn: true, email, env, canEditFunnels, people: [{ email, lastSignIn }] } or 401 { signedIn: false }
//                                env is this deploy (production, preview or development), so the dashboard reads its events
// Tokens and sessions are stored only as keyed hashes (HMAC with ANALYTICS_SECRET).
// The review marker: sign-in also sets a_review=1 on Path=/ for as long as the session cookie lasts. It is not HttpOnly,
// because the site's inline loader reads it to decide whether to load the review overlay (review.ts). It holds no
// secret and signs nobody in. A 200 from me sets it again, for the session's max age, when the request lacks a_review=1
// or the session was renewed, so it lasts as long as the session. Logout clears it, and so does me whenever it answers
// 401.
import {
  allowed, clientIp, cookieValue, db, eventEnv, guard, hit, isProduction, json, keyedHash, normalEmail, nowOf, randomToken,
  sameOrigin, sessionDays, sessionEmail, SESSION_COOKIE, signedOut, text, type Env
} from './shared.ts';
import { canEditFunnels } from './permissions.ts';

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
function withCookies(res: Response, ...cookies: string[]): Response {
  const headers = new Headers(res.headers);
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function readEmail(request: Request): Promise<unknown> {
  const raw = (await request.text()).slice(0, 2000);
  const type = (request.headers.get('content-type') || '').toLowerCase();
  if (type.includes('application/x-www-form-urlencoded')) return new URLSearchParams(raw).get('email');
  try { return (JSON.parse(raw) as { email?: unknown }).email; } catch { return null; }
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
    const raw = await readEmail(request);
    const email = normalEmail(raw);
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

    if (allowed(env, email)) {
      const token = randomToken();
      await q(`INSERT INTO a_tokens (hash, email, expires_at) VALUES ($1::text, $2::text, $3::timestamptz)`,
        [keyedHash(env, 'token', token), email, new Date(now.getTime() + TOKEN_MINUTES * 60_000).toISOString()]);
      const link = `${new URL(request.url).origin}/admin/api/verify?token=${encodeURIComponent(token)}`;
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

export async function verify(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return text('Use GET.', 405, { allow: 'GET' });
    const token = new URL(request.url).searchParams.get('token') || '';
    if (!token || token.length > 100) return failed();
    const q = db(env), now = nowOf(env);
    // One statement marks the token used, so two clicks at once cannot both sign in.
    const rows = await q(
      `UPDATE a_tokens SET used_at = $2::timestamptz
       WHERE hash = $1::text AND used_at IS NULL AND expires_at > $2::timestamptz
       RETURNING email`,
      [keyedHash(env, 'token', token), now.toISOString()]
    );
    const email = rows[0]?.email;
    if (typeof email !== 'string' || !allowed(env, email)) return failed();
    const session = randomToken();
    await q(`INSERT INTO a_sessions (hash, email, created_at, expires_at) VALUES ($1::text, $2::text, $3::timestamptz, $4::timestamptz)`,
      [keyedHash(env, 'session', session), email, now.toISOString(), new Date(now.getTime() + sessionDays(env) * DAY_MS).toISOString()]);
    await q(
      `INSERT INTO a_people (email, added_at, added_by, last_sign_in) VALUES ($1::text, $2::timestamptz, 'allowlist', $2::timestamptz)
       ON CONFLICT (email) DO UPDATE SET last_sign_in = EXCLUDED.last_sign_in`,
      [email, now.toISOString()]
    );
    const maxAge = sessionDays(env) * 86400;
    return withCookies(redirect('/admin/', { 'set-cookie': sessionCookie(session, maxAge) }), markerCookie(maxAge));
  });
}

/** Who can sign in: each allowlist entry, then people who signed in through a domain rule, with their last sign-in. */
export async function people(env: Env): Promise<Array<{ email: string; lastSignIn: string }>> {
  const entries = [...new Set(String(env.ANALYTICS_ALLOWLIST || '').split(/[,;\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean))];
  const rows = await db(env)(`SELECT email, last_sign_in FROM a_people WHERE last_sign_in IS NOT NULL ORDER BY last_sign_in DESC`, []);
  const tz = env.ANALYTICS_TIMEZONE || 'America/Chicago';
  const last = new Map<string, string>();
  for (const r of rows) {
    if (typeof r.email !== 'string' || !allowed(env, r.email) || !r.last_sign_in) continue;
    let when = '';
    try { when = new Date(r.last_sign_in as string).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz }); } catch { /* left blank */ }
    last.set(r.email, when);
  }
  const out = entries.map(e => ({ email: e, lastSignIn: e.startsWith('@') ? '' : last.get(e) || '' }));
  for (const [email, when] of last) if (!entries.includes(email)) out.push({ email, lastSignIn: when });
  return out;
}

// POST /admin/api/logout ends this browser's session. With ?all=1 it ends every session of the person signed in,
// on every browser (signed in only).
export async function logout(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'POST') return text('Use POST.', 405, { allow: 'POST' });
    if (!sameOrigin(request)) return json({ ok: false, message: 'Sign out from the dashboard page.' }, 403);
    const q = db(env);
    if (new URL(request.url).searchParams.get('all') === '1') {
      const email = await sessionEmail(request, env);
      if (!email) return withCookies(signedOut(), MARKER_CLEAR);
      await q(`DELETE FROM a_sessions WHERE email = $1::text`, [email]);
      return withCookies(json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) }), MARKER_CLEAR);
    }
    const token = cookieValue(request, SESSION_COOKIE);
    if (token && token.length <= 100) await q(`DELETE FROM a_sessions WHERE hash = $1::text`, [keyedHash(env, 'session', token)]);
    return withCookies(json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) }), MARKER_CLEAR);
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
    if (!email) return withCookies(signedOut(), MARKER_CLEAR);
    const body = { signedIn: true, email, env: eventEnv(env), canEditFunnels: canEditFunnels(email), people: await people(env), sessionDays: sessionDays(env) };
    const renewed = await renew(request, env);
    const res = json(body, 200, renewed);
    // The marker follows the session: set when this browser lacks it (signed in before the marker existed, or it was
    // cleared), and set again with each renewal, so it never ends before the session does.
    const hasMarker = cookieValue(request, REVIEW_MARKER) === '1';
    return renewed['set-cookie'] || !hasMarker ? withCookies(res, markerCookie(sessionDays(env) * 86400)) : res;
  });
}
