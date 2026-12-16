// Shared pieces for the handlers: env, the database client, keyed hashing, responses, rate limits and sessions.
// Handlers are framework free: (request: Request, env: Env) => Promise<Response>.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, randomBytes } from 'node:crypto';
import { neon } from '@neondatabase/serverless';

export type Row = Record<string, unknown>;
/** Runs one parameterized statement and resolves to its rows. */
export type Query = (text: string, params?: unknown[]) => Promise<Row[]>;

export interface SiteConfig {
  name?: string;
  domain?: string;
  timezone?: string;
  color?: string;
}

/** Env names come from docs/mvp-contract.md. The lower-case keys are optional injections for tests and mounts. */
export interface Env {
  DATABASE_URL?: string;
  ANALYTICS_SECRET?: string;
  ANALYTICS_ALLOWLIST?: string;
  RESEND_API_KEY?: string;
  ADMIN_EMAIL_FROM?: string;
  ANALYTICS_TIMEZONE?: string;
  /** Optional: addresses and CIDR ranges whose events are tagged internal. See internal.ts. */
  ANALYTICS_INTERNAL_IPS?: string;
  /** Optional: days a signed-in browser stays signed in without use, 1 to 90. Default 30. See sessionDays(). */
  ANALYTICS_SESSION_DAYS?: string;
  /** Optional: the lead kinds that count as leads, such as "form". Default form, call and email. See data.ts leadKinds. */
  ANALYTICS_LEAD_KINDS?: string;
  /** Optional: the site's own Monid key. Target prompts are checked only when it is set. See prompts.ts. */
  MONID_API_KEY?: string;
  /** Optional: the most target prompt checks may spend in a calendar month, in US dollars. Default 5. */
  ANALYTICS_MONID_MONTHLY_CAP?: string;
  /** Set by Vercel on a project with crons; every call to the cron route (jobs.ts) must carry it. */
  CRON_SECRET?: string;
  // The rollup modules (keys.ts). Each is optional and is the client's own account; its feature is off until set.
  /** Optional: the client's own Google OAuth app, for Connect Search Console. Both are needed. */
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  /** Optional: the client's DataForSEO API login, for keywords, competitors and authority. Both are needed. */
  DATAFORSEO_LOGIN?: string;
  DATAFORSEO_PASSWORD?: string;
  /** Optional: the most DataForSEO calls in a calendar month. Default 200. See spend.ts. */
  ANALYTICS_DATAFORSEO_MONTHLY_CALLS?: string;
  /** Optional: the client's Firecrawl key, for the site health crawl and the AI audit crawl. */
  FIRECRAWL_API_KEY?: string;
  /** Optional: a PageSpeed Insights key. PageSpeed works without one at low volume. */
  PAGESPEED_API_KEY?: string;
  /** Optional: the client's Notion integration token, for pushing briefs. */
  NOTION_TOKEN?: string;
  /** Optional: either one, for the site content index and the tone of AI answers. OpenAI is used when both are set. */
  OPENAI_API_KEY?: string;
  GEMINI_API_KEY?: string;
  /** Optional: a random value; agents send it as a bearer to the per-site MCP endpoint. Refused when unset. */
  ANALYTICS_MCP_KEY?: string;
  VERCEL_ENV?: string;
  /** Set to 1 on the review deploy only (the site's review branch): it is how the core knows it is the review site. See isReviewSite(). */
  ANALYTICS_REVIEW_SITE?: string;
  /** Optional, on Production: the review site's address, where the dashboard sends people to comment on a queued page. */
  ANALYTICS_REVIEW_URL?: string;
  /** Optional, enables the review board: the site's GitHub repository as "owner/name". Same-repo pull requests only. See github.ts. */
  GITHUB_REPO?: string;
  /** Optional, enables the review board: a fine-grained token for that repository (contents, pull requests and deployments). Never logged. */
  GITHUB_TOKEN?: string;
  /** Optional: the secret the repository webhook signs its deliveries with. Deliveries that do not match are refused. Never logged. */
  GITHUB_WEBHOOK_SECRET?: string;
  /** Set by Vercel on a deploy: the commit it was built from. The review site reports it at /admin/api/review/site. */
  VERCEL_GIT_COMMIT_SHA?: string;
  /** Site name and domain for settings.site. The domain falls back to the request host. */
  site?: SiteConfig;
  /** A query function to use instead of connecting to DATABASE_URL (tests use PGlite). */
  db?: Query;
  /** fetch used for the Resend call. Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** DNS used by guarded-fetch.ts to check where a user-influenced URL points. Defaults to dns.lookup. Tests set it. */
  lookup?: (host: string) => Promise<Array<{ address: string; family: number }>>;
  /** Clock. Defaults to the real time. */
  now?: () => Date;
  /** Where the sign-in link goes when email is not set up outside production. Defaults to console.log. */
  log?: (message: string) => void;
  /** Wait used while an async Monid run finishes. Defaults to a timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Minimum time a sign-in request takes, so allowed and unknown addresses answer alike. Default 700 ms. */
  loginMinMs?: number;
  [key: string]: unknown;
}

export class ConfigError extends Error {}

// Same rules as connectionString and redact in core/db/migrate.mjs: strip a stray "DATABASE_URL=", "=" or quotes,
// accept only postgres:// or postgresql://, and never let the value or its password reach a log.
export function connectionString(raw: unknown): string | null {
  let s = String(raw ?? '').trim().replace(/^DATABASE_URL\s*=/i, '').replace(/^=+/, '').trim();
  if (s.length > 1 && (s[0] === '"' || s[0] === "'") && s.at(-1) === s[0]) s = s.slice(1, -1).trim();
  return /^postgres(ql)?:\/\/\S+$/i.test(s) ? s : null;
}

export function redact(text: string, raw: unknown): string {
  let out = String(text).replace(/postgres(ql)?:\/\/[^\s'"`)]+/gi, '[connection string]');
  const url = connectionString(raw);
  const secrets = [String(raw ?? '').trim(), url];
  const m = /^[a-z]+:\/\/[^:/@\s]*:([^@\s]+)@/i.exec(url || '');
  if (m?.[1]) {
    secrets.push(m[1]);
    try { secrets.push(decodeURIComponent(m[1])); } catch { /* keep the encoded form only */ }
  }
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('[redacted]');
  return out;
}

/** Setting names whose values are secrets. */
export const SECRET_NAME = /KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL|LOGIN/i;
const SECRET_MIN = 4, PART_MIN = 8;

/**
 * Takes every secret out of a line before it is logged, stored or shown: the value of every setting whose name says
 * it is secret (4 characters or more), in the forms a provider or a driver echoes it (as is, URL encoded, JSON escaped,
 * and a run of 8 or more of its first or last characters), the DataForSEO login and password as Basic auth, the
 * database password and host, any user:password@ in a URL, and any Bearer or Basic credential.
 * Redact the whole line first, then cut it to length, so a secret cut in half is never left behind. Only the first
 * REDACT_MAX characters are kept, so a huge message cannot make this slow; every caller cuts to far less than that.
 */
export const REDACT_MAX = 20_000;
export function redactSecrets(text: string, env: Env | Record<string, unknown> = {}): string {
  let out = redact(String(text).slice(0, REDACT_MAX), env.DATABASE_URL);
  const values: string[] = [];
  const add = (v: string) => { if (v && v.length >= SECRET_MIN && !values.includes(v)) values.push(v); };
  for (const [name, raw] of Object.entries(env)) {
    if (!SECRET_NAME.test(name) || typeof raw !== 'string') continue;
    const v = raw.trim();
    if (v.length < SECRET_MIN) continue;
    add(v); add(encodeURIComponent(v)); add(JSON.stringify(v).slice(1, -1));
  }
  const url = connectionString(env.DATABASE_URL);
  if (url) { try { const u = new URL(url); add(decodeURIComponent(u.password)); add(u.password); add(u.hostname); } catch { /* not a URL */ } }
  const login = String(env.DATAFORSEO_LOGIN ?? '').trim(), password = String(env.DATAFORSEO_PASSWORD ?? '').trim();
  if (login && password) add(Buffer.from(`${login}:${password}`).toString('base64'));
  const whole = [...values].sort((a, b) => b.length - a.length);
  for (const v of whole) out = out.split(v).join('[redacted]');
  // Part of a long secret: the longest run of its first or last characters, 8 or more, that is still in the line.
  for (const v of whole) {
    if (v.length < PART_MIN + 4) continue;
    for (let n = v.length - 1; n >= PART_MIN; n--) {
      const head = v.slice(0, n), tail = v.slice(-n);
      if (out.includes(head)) out = out.split(head).join('[redacted]');
      if (out.includes(tail)) out = out.split(tail).join('[redacted]');
    }
  }
  return out
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:'"`]+:[^\s/@'"`]+@/gi, '$1[redacted]@')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/g, '$1 [redacted]');
}

// A word, a host or a path, never with a full stop at its end: "api.dataforseo.com/v3/x" is one, "Firecrawl." is the name.
const TOKEN = String.raw`[\w/@?=&%#+~-]`;
const providerIn = (name: string) => new RegExp(String.raw`(?:https?://)?(?:${TOKEN}+\.)*${TOKEN}*?${name}${TOKEN}*(?:\.${TOKEN}+)*`, 'gi');
const PROVIDERS: Array<[RegExp, string]> = [[providerIn(String.raw`data[\s-]?for[\s-]?seo`), 'Keyword data'], [providerIn(String.raw`fire[\s-]?crawl`), 'Site crawl']];
const ANY_PROVIDER = /data[\s-]?for[\s-]?seo|fire[\s-]?crawl/i;
/**
 * A message in the words the pages use: a provider named in it, in any case, as a slug, a host or a path, reads as
 * Keyword data or Site crawl, so an error stored by an older version reads like a new one. Every error the pages show
 * from keyword data or the crawls passes through here.
 */
export function ourNames(text: string): string {
  const s = String(text ?? '');
  return ANY_PROVIDER.test(s) ? PROVIDERS.reduce((t, [re, name]) => t.replace(re, name), s) : s;
}

const clients = new Map<string, Query>();
export function db(env: Env): Query {
  if (env.db) return env.db;
  if (!String(env.DATABASE_URL ?? '').trim()) throw new ConfigError('DATABASE_URL is not set.');
  const url = connectionString(env.DATABASE_URL);
  if (!url) throw new ConfigError('DATABASE_URL is not a postgres:// or postgresql:// connection string.');
  let q = clients.get(url);
  if (!q) {
    const sql = neon(url);
    q = async (text, params = []) => (await sql.query(text, params)) as Row[];
    clients.set(url, q);
  }
  return q;
}

export const nowOf = (env: Env): Date => (env.now ? env.now() : new Date());

let keyCache: { raw: string; key: Buffer } | null = null;
export function secretKey(env: Env): Buffer {
  const raw = env.ANALYTICS_SECRET;
  if (!raw) throw new ConfigError('ANALYTICS_SECRET is not set.');
  if (keyCache && keyCache.raw === raw) return keyCache.key;
  const key = Buffer.from(raw, 'base64');
  if (key.length < 32) throw new ConfigError('ANALYTICS_SECRET must be at least 32 random bytes, base64 encoded.');
  keyCache = { raw, key };
  return key;
}

/** Keyed hash (HMAC-SHA256, hex) with a purpose prefix, so a token hash can never match an IP hash. */
export function keyedHash(env: Env, purpose: string, value: string): string {
  return createHmac('sha256', secretKey(env)).update(`${purpose}:${value}`).digest('hex');
}

export const randomToken = (): string => randomBytes(32).toString('base64url');

export function eventEnv(env: Env): string {
  const v = env.VERCEL_ENV;
  return v === 'production' || v === 'preview' ? v : 'development';
}
export const isProduction = (env: Env): boolean => env.VERCEL_ENV === 'production';
/** This deploy is the site's review site: ANALYTICS_REVIEW_SITE=1, never decided by host name. */
export const isReviewSite = (env: Env): boolean => env.ANALYTICS_REVIEW_SITE === '1';

const BASE_HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...BASE_HEADERS, ...headers } });
}
export function text(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...BASE_HEADERS, ...headers } });
}
export function empty(status = 204, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { ...BASE_HEADERS, ...headers } });
}

/** The settings of the request being answered (router.ts handle sets it), so guard() can redact them by name. */
export const envScope = new AsyncLocalStorage<Env>();

/** Turns a missing or broken setting into a plain 500 that names the setting, never its value. */
export async function guard(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ConfigError) return text(`The analytics server is not set up: ${err.message}`, 500);
    // Errors from the database driver or a provider can quote a setting, so every secret is taken out before logging.
    console.error(redactSecrets(`analytics: ${err instanceof Error ? err.name + ': ' + err.message : 'unknown error'}`, { ...process.env, ...envScope.getStore() }).slice(0, 2000));
    return text('Something went wrong on the analytics server.', 500);
  }
}

/** The client IP from the platform headers. Used only to build a keyed hash, never stored. */
export function clientIp(request: Request): string {
  const h = request.headers;
  const fwd = h.get('x-forwarded-for') || h.get('x-vercel-forwarded-for') || '';
  return fwd.split(',')[0]!.trim() || h.get('x-real-ip') || 'unknown';
}

/** Hosts this request may come from: the URL host and the forwarded host, without www. */
export function requestHosts(request: Request): Set<string> {
  const out = new Set<string>();
  const add = (v: string | null) => { if (v) out.add(v.split(',')[0]!.trim().toLowerCase().replace(/^www\./, '')); };
  try { add(new URL(request.url).host); } catch { /* ignore */ }
  add(request.headers.get('host'));
  add(request.headers.get('x-forwarded-host'));
  return out;
}
/**
 * False when the browser says the request came from another site: an Origin for another host, Origin: null (a sandboxed
 * frame, a data: or file: page, or a redirect from another site), or Sec-Fetch-Site: cross-site. Every browser sends
 * Origin on a POST, PUT or DELETE fetch, Safari included, so the dashboard's own writes always carry this host. A request
 * with neither header (not from a browser) still needs a session cookie for every write.
 */
export function sameOrigin(request: Request): boolean {
  if ((request.headers.get('sec-fetch-site') || '').trim().toLowerCase() === 'cross-site') return false;
  const origin = request.headers.get('origin');
  if (origin !== null && origin.trim().toLowerCase() === 'null') return false;
  if (!origin) return true;
  try {
    return requestHosts(request).has(new URL(origin).host.toLowerCase().replace(/^www\./, ''));
  } catch {
    return false;
  }
}

/** Fixed-window counter. Returns the count after this hit; the caller compares it with its limit. */
export async function hit(q: Query, key: string, windowMs: number, now: Date): Promise<number> {
  const start = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const rows = await q(
    `INSERT INTO a_rate (key, window_start, count) VALUES ($1::text, $2::timestamptz, 1)
     ON CONFLICT (key, window_start) DO UPDATE SET count = a_rate.count + 1
     RETURNING count`,
    [key, start.toISOString()]
  );
  return Number(rows[0]?.count ?? 0);
}

export const SESSION_COOKIE = 'a_session';
/** How long a signed-in browser stays signed in without being used: ANALYTICS_SESSION_DAYS, 1 to 90, default 30.
 * Each visit to the dashboard renews it (see me() in auth.ts), so a browser in regular use stays signed in. */
export function sessionDays(env: Env): number {
  const n = Number(String(env.ANALYTICS_SESSION_DAYS ?? '').trim());
  return Number.isInteger(n) && n >= 1 && n <= 90 ? n : 30;
}

export function cookieValue(request: Request, name: string): string | null {
  const raw = request.headers.get('cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}

// Allowlist rule, the same as src/core/allowlist.ts (copied so core/ has no build step).
const HOST_LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const LOCAL_PART = /^[a-z0-9._%+'-]+$/;
function validHost(host: string): boolean {
  const labels = host.split('.');
  return labels.length >= 2 && labels.every(l => HOST_LABEL.test(l)) && /^[a-z]{2,}$/.test(labels[labels.length - 1] ?? '');
}
export function normalEmail(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 254) return null;
  const email = raw.trim().toLowerCase();
  const parts = email.split('@');
  if (parts.length !== 2) return null;
  const [local, domain] = parts as [string, string];
  if (!LOCAL_PART.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  return validHost(domain) ? email : null;
}
/** True when ANALYTICS_ALLOWLIST lets this address in, by an exact entry or an @domain rule. */
export function allowedByEnv(env: Env, email: string): boolean {
  const domain = email.split('@')[1];
  for (const token of String(env.ANALYTICS_ALLOWLIST || '').split(/[,;\s]+/)) {
    const entry = token.trim().toLowerCase();
    if (!entry) continue;
    if (entry.startsWith('@') ? entry.slice(1) === domain : entry === email) return true;
  }
  return false;
}

/** A submission ID: a UUID, any version, any case. Stored in lower case. Anything else is refused, so the field cannot carry
 * an address or a name. Used by the collector and by lead-entries.ts. */
export const REF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for the Postgres error a query gets when its table does not exist yet (the migration has not run). */
export function isMissingTable(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '42P01';
}

/**
 * True when this address may sign in: the env allowlist first (no query), else an active grant in a_access. Before the
 * migration has made a_access, only the env allowlist counts. A row in a_people never grants anything.
 */
export async function allowed(env: Env, email: string, q?: Query): Promise<boolean> {
  const address = email.trim().toLowerCase();
  if (allowedByEnv(env, address)) return true;
  try {
    const rows = await (q ?? db(env))(`SELECT 1 FROM a_access WHERE email = $1::text AND removed_at IS NULL`, [address]);
    return rows.length > 0;
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

/**
 * The signed-in email for this request, or null. Expired sessions, people removed from the allowlist and people whose
 * grant was removed get null. One query reads the session and the grant; before the migration it reads the session only.
 */
export async function sessionEmail(request: Request, env: Env): Promise<string | null> {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token || token.length > 100) return null;
  const q = db(env), params = [keyedHash(env, 'session', token), nowOf(env).toISOString()];
  let rows: Row[];
  try {
    rows = await q(
      `SELECT s.email, EXISTS (SELECT 1 FROM a_access a WHERE a.email = s.email AND a.removed_at IS NULL) AS granted
       FROM a_sessions s WHERE s.hash = $1::text AND s.expires_at > $2::timestamptz`,
      params
    );
  } catch (err) {
    if (!isMissingTable(err)) throw err;
    rows = await q(`SELECT email FROM a_sessions WHERE hash = $1::text AND expires_at > $2::timestamptz`, params);
  }
  const email = rows[0]?.email;
  if (typeof email !== 'string') return null;
  return allowedByEnv(env, email) || rows[0]?.granted === true ? email : null;
}

export const signedOut = (): Response => json({ signedIn: false, error: 'Sign in to see this.' }, 401);
