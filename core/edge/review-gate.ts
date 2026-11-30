// Review site gate: a framework-agnostic Vercel Routing Middleware that keeps the review deploy private and unindexed.
// It is never added to main. The review rebuild script (core/bin/review-rebuild.mjs) copies this file into the review
// build as middleware.ts, so production never pays for a middleware call; a site that already has a root middleware
// calls createReviewGate() from it instead (see README.md in this folder). It has no package dependency and no node:
// import, so a copy stands alone and runs on the Edge runtime.
//
// On the review deploy (ANALYTICS_REVIEW_SITE=1) only:
//   - every answer carries x-robots-tag: noindex, nofollow, and /robots.txt answers Disallow: / from here, never the site;
//   - /admin, /admin/..., /api/admin/..., /a.js and /favicon.ico pass, so the sign-in card and the tracker load;
//   - anything else passes only with a good review pass, the a_review_pass cookie the server sets at sign-in and handoff;
//   - without one, a GET or HEAD is sent to the sign-in card (307 /admin/?next=<path and query>) and any other method is
//     401 Sign in to review.
// The pass is v1.<base64url(email)>.<expiry ms>.<base64url(HMAC-SHA256(ANALYTICS_SECRET, 'review-pass.v1.' +
// base64url(email) + '.' + expiry ms))>, checked here with Web Crypto and no database call. The server renews it while the
// session is good and clears it when the session ends.
// The gate fails closed: a path with percent escapes, a backslash, an empty segment or a dot segment never counts as a
// sign-in path, path matching is case sensitive, and a review deploy without ANALYTICS_SECRET lets only the sign-in paths
// through. Off the review deploy every request passes untouched.
// config.runtime pins the Edge runtime: without it Vercel may build the file as a Node function.

export interface ReviewGateOptions {
  /** The signing secret. Defaults to process.env.ANALYTICS_SECRET, read on every request. */
  secret?: () => string | undefined;
  /** Whether this deploy is the review site. Defaults to process.env.ANALYTICS_REVIEW_SITE === '1', read on every request. */
  enabled?: () => boolean;
  /** Clock in ms. Defaults to Date.now. */
  now?: () => number;
}

const PASS_COOKIE = 'a_review_pass';
const PASS_VERSION = 'v1';
const SIGNED_PREFIX = 'review-pass.v1.';
const NOINDEX = 'noindex, nofollow';
const ROBOTS = 'User-agent: *\nDisallow: /\n';
/** A real pass is about 400 characters at most (a 254 character email); anything longer is refused unread. */
const PASS_MAX = 600;
/** How many a_review_pass cookies one request may carry before the rest are ignored. */
const PASS_TRIES = 4;
const EMAIL_MAX = 254;
const B64URL = /^[A-Za-z0-9_-]+$/;
const DIGITS = /^[0-9]{1,15}$/;
/** 32 bytes of HMAC-SHA256 in unpadded base64url. */
const SIG_LENGTH = 43;

// Declared here so a site's type check of the copy does not need Node's types; at run time it is the platform's process.
// The names are written out in full (process.env.NAME) so a bundler that inlines environment values finds them.
declare const process: { env: Record<string, string | undefined> } | undefined;
const envSecret = (): string | undefined => (typeof process === 'undefined' ? undefined : process.env.ANALYTICS_SECRET);
const envReviewSite = (): boolean => (typeof process === 'undefined' ? false : process.env.ANALYTICS_REVIEW_SITE === '1');

function toB64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array | null {
  if (!B64URL.test(s) || s.length % 4 === 1) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

let keyCache: { secret: string; key: Promise<CryptoKey> } | null = null;
function hmacKey(secret: string): Promise<CryptoKey> {
  if (keyCache?.secret !== secret) {
    const key = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    keyCache = { secret, key };
  }
  return keyCache.key;
}

async function sign(secret: string, emailPart: string, expiresPart: string): Promise<string> {
  const data = new TextEncoder().encode(SIGNED_PREFIX + emailPart + '.' + expiresPart);
  return toB64url(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), data)));
}

/** Equal strings of equal length, compared in time that does not depend on where they differ. */
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** A signed review pass for email that ends at expiresMs. Throws when there is no secret, no email or a bad expiry. */
export async function signPass(secret: string, email: string, expiresMs: number): Promise<string> {
  if (!secret) throw new Error('No secret to sign the review pass with.');
  if (!email || email.length > EMAIL_MAX) throw new Error('The review pass needs an email.');
  if (!Number.isSafeInteger(expiresMs) || expiresMs < 0) throw new Error('The review pass needs an expiry in whole ms.');
  const emailPart = toB64url(new TextEncoder().encode(email));
  const expiresPart = String(expiresMs);
  return `${PASS_VERSION}.${emailPart}.${expiresPart}.${await sign(secret, emailPart, expiresPart)}`;
}

/** The pass's email, or null for a bad shape, a bad signature or an expiry at or before nowMs. Never throws. */
export async function readPass(secret: string, value: string, nowMs: number): Promise<string | null> {
  try {
    if (!secret || typeof value !== 'string' || value.length > PASS_MAX) return null;
    const parts = value.split('.');
    if (parts.length !== 4) return null;
    const [version, emailPart, expiresPart, sig] = parts as [string, string, string, string];
    if (version !== PASS_VERSION || !B64URL.test(emailPart) || !DIGITS.test(expiresPart)) return null;
    if (sig.length !== SIG_LENGTH || !B64URL.test(sig)) return null;
    if (!sameString(sig, await sign(secret, emailPart, expiresPart))) return null;
    if (Number(expiresPart) <= nowMs) return null;
    const bytes = fromB64url(emailPart);
    if (!bytes) return null;
    const email = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!email || email.length > EMAIL_MAX || /[\u0000-\u001f\u007f]/.test(email)) return null;
    return email;
  } catch {
    return null;
  }
}

/** Every a_review_pass value in the cookie header, the first PASS_TRIES of them. */
function passValues(request: Request): string[] {
  const raw = request.headers.get('cookie');
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0 || part.slice(0, i).trim() !== PASS_COOKIE) continue;
    out.push(part.slice(i + 1).trim());
    if (out.length >= PASS_TRIES) break;
  }
  return out;
}

async function hasPass(request: Request, secret: string | undefined, nowMs: number): Promise<boolean> {
  if (!secret) return false;
  for (const value of passValues(request)) if (await readPass(secret, value, nowMs)) return true;
  return false;
}

/**
 * The sign-in card, the dashboard API and the tracker. Exact, case sensitive matches on the normalised path only: a path
 * with a percent escape, a backslash, an empty segment or a dot segment is never public, whatever the rest says.
 */
function isPublic(path: string): boolean {
  if (/[%\\]/.test(path) || path.includes('//') || /\/\.{1,2}(\/|$)/.test(path)) return false;
  return path === '/admin' || path === '/a.js' || path === '/favicon.ico' || path.startsWith('/admin/') || path.startsWith('/api/admin/');
}

function headers(extra: Record<string, string> = {}): Headers {
  return new Headers({ 'x-robots-tag': NOINDEX, ...extra });
}
const pass = (h: Headers) => { h.set('x-middleware-next', '1'); return new Response(null, { headers: h }); };

export function createReviewGate(opts: ReviewGateOptions = {}): (request: Request) => Promise<Response> {
  const secretOf = opts.secret ?? envSecret;
  const enabled = opts.enabled ?? envReviewSite;
  const now = opts.now ?? Date.now;

  return async function reviewGate(request: Request): Promise<Response> {
    if (!enabled()) return new Response(null, { headers: { 'x-middleware-next': '1' } });
    let url: URL;
    try { url = new URL(request.url); } catch { return new Response(null, { status: 307, headers: headers({ location: '/admin/' }) }); }
    const path = url.pathname;
    const read = request.method === 'GET' || request.method === 'HEAD';

    if (path === '/robots.txt' && read) {
      return new Response(request.method === 'HEAD' ? null : ROBOTS, {
        status: 200,
        headers: headers({ 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      });
    }
    if (isPublic(path)) return pass(headers());
    if (await hasPass(request, secretOf(), now())) return pass(headers());

    if (read) {
      // A path that is not a plain site path (it would start with //) is not remembered; the sign-in card checks next again.
      const back = path.startsWith('/') && !path.startsWith('//') ? path + url.search : '/';
      return new Response(null, {
        status: 307,
        headers: headers({ location: `/admin/?next=${encodeURIComponent(back)}`, 'cache-control': 'no-store' })
      });
    }
    return new Response('Sign in to review.', {
      status: 401,
      headers: headers({ 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    });
  };
}

export default createReviewGate();

// The matcher runs the gate on every path except Vercel's own /_vercel/ routes, so prerendered pages and static files
// are gated at request time too. Vercel reads this object when it builds, so it must stay a plain literal.
export const config = {
  matcher: ['/((?!_vercel/).*)'],
  runtime: 'edge'
};
