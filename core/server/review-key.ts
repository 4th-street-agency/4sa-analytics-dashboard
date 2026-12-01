// Review-site key: a rotating cookie value the vercel.json gate checks. Pure helpers, no I/O.
import { createHmac } from 'node:crypto';
import { isReviewSite, secretKey } from './shared.ts';
import type { Env } from './shared.ts';

export const KEY_COOKIE = 'a_review_key';
const MAX_AGE = 43200;

/** key(n) = base64url(HMAC-SHA256(ANALYTICS_SECRET, 'review-key.v1.' + n)). */
export function reviewKey(env: Env, n: number): string {
  return createHmac('sha256', secretKey(env)).update(`review-key.v1.${n}`).digest('base64url');
}

/** Set-Cookie values for generation n. Empty off the review deploy. */
export function keyCookie(env: Env, n: number): string[] {
  if (!isReviewSite(env)) return [];
  return [`${KEY_COOKIE}=${reviewKey(env, n)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MAX_AGE}`];
}

/** Set-Cookie values that remove the key cookie. Empty off the review deploy. */
export function keyClear(env: Env): string[] {
  if (!isReviewSite(env)) return [];
  return [`${KEY_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`];
}
