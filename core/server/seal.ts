// Sealing: secrets the dashboard has to keep in its own database (the Google refresh token) are stored encrypted,
// with a key derived from ANALYTICS_SECRET, so a copy of the database alone cannot use them.
//   seal(env, plain)    v1.<iv>.<tag>.<data>, each part base64url. AES-256-GCM with a fresh 12 byte IV.
//   unseal(env, sealed) the plain text, or null when anything about it is wrong (another secret, a changed byte).
// The key is HMAC-SHA256(ANALYTICS_SECRET, 'seal'), so it can never match a keyed hash made for another purpose.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { secretKey, type Env } from './shared.ts';

const keyOf = (env: Env): Buffer => createHmac('sha256', secretKey(env)).update('seal').digest();

export function seal(env: Env, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(env), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}

export function unseal(env: Env, sealed: string): string | null {
  const parts = String(sealed || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  // Outside the try: a missing ANALYTICS_SECRET is a setup error the handler reports, not a bad seal.
  const key = keyOf(env);
  try {
    const iv = Buffer.from(parts[1]!, 'base64url'), tag = Buffer.from(parts[2]!, 'base64url'), data = Buffer.from(parts[3]!, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
