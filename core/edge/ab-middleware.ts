// A/B split at the edge: a framework-agnostic Vercel Routing Middleware. Install it only while a test runs: copy this
// file to middleware.ts at the site's root in the deploy that adds the variant page, set config.matcher to the test's
// original page, and remove it in the deploy that ends the test (see README.md in this folder). Every request it matches
// pays for one middleware call (about 35 ms measured on a site with no test running), so it never matches the whole site. It has no package dependency and no node: import, so it runs on the Edge runtime.
//
// For a GET or HEAD to a page that is a running test's control path:
//   - a visitor whose cookie _4sa_ab_<test id> names a current variant keeps it (the cookie is left as it is);
//   - anyone else is given a variant at random by the test's weights, and the cookie is set for 90 days;
//   - the control (variant a) is served as is (x-middleware-next: 1); another variant is served from its own path by a
//     rewrite (x-middleware-rewrite), so the address bar keeps the control path and nothing flickers.
// Bots and a request with _4sa_nt in its query (the dashboard's heatmap frame) get the control and no cookie.
// With consentCookie set (sites whose tracker runs with data-consent="required"), a visitor without that cookie set to 1
// gets the control and no cookie, and an assignment cookie from before is removed.
// The running tests come from the dashboard's public /admin/api/ab/active, cached in memory for cacheMs. After that the
// cached tests keep being used while a fresh read runs in the background (handed to the platform's waitUntil), so only
// an instance's very first request waits for the read. Any problem reading it (an error, a status other than 200, bad
// JSON, or no answer within timeoutMs) serves the control with no cookie, so a broken dashboard can never break the site.
// config.runtime pins the Edge runtime: without it Vercel may build the file as a Node function.

export interface ActiveVariant { key: string; path: string; weight: number }
export interface ActiveTest { id: string; path: string; variants: ActiveVariant[] }

export interface MiddlewareOptions {
  /** fetch used for the config. Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Clock in ms. Defaults to Date.now. */
  now?: () => number;
  /** Random numbers in [0, 1) for the weighted pick. Defaults to Math.random. */
  random?: () => number;
  /** How long to wait for the config before serving the control. Default 75 ms. */
  timeoutMs?: number;
  /** How long a config read is kept in memory. Default 30000 ms. */
  cacheMs?: number;
  /** Where the config is read. Default /admin/api/ab/active on the request's own origin. */
  configUrl?: string;
  /** Split only visitors whose cookie of this name is 1, for example '_4sa_consent'. Unset: everyone is split. */
  consentCookie?: string;
}

const COOKIE_PREFIX = '_4sa_ab_';
const COOKIE_MAX_AGE = 7776000; // 90 days
/** A failed config read is tried again after this long, so a dashboard outage does not slow every page view. */
const FAIL_CACHE_MS = 5000;
/** How long past cacheMs a good config may still be used while it is refreshed in the background. */
const STALE_MS = 300000;
const TEST_ID = /^[a-z0-9]{6,16}$/;
const KEY = /^[a-z0-9-]{1,20}$/;

// Known bots, the same list as core/server/classify.ts (copied, because this file must not import server code).
const BOT = new RegExp([
  'bot\\b', 'bot/', 'crawl', 'spider', 'slurp', 'scrape', 'archiver', 'fetcher',
  'gptbot', 'chatgpt-user', 'oai-searchbot', 'claudebot', 'claude-user', 'claude-searchbot', 'claude-web', 'anthropic-ai',
  'perplexitybot', 'perplexity-user', 'ccbot', 'bytespider', 'amazonbot', 'applebot', 'google-extended', 'googleother',
  'google-inspectiontool', 'cohere-ai', 'diffbot', 'youbot', 'meta-externalagent', 'meta-externalfetcher', 'facebookexternalhit',
  'facebookcatalog', 'imagesiftbot', 'timpibot', 'omgili', 'petalbot', 'semrush', 'ahrefs', 'mj12', 'dotbot', 'dataforseo',
  'headlesschrome', 'headless', 'phantomjs', 'puppeteer', 'playwright', 'selenium', 'webdriver', 'electron/',
  'lighthouse', 'chrome-lighthouse', 'pagespeed', 'gtmetrix', 'pingdom', 'uptime', 'statuscake', 'site24x7', 'newrelic',
  'curl/', 'wget', 'python-requests', 'python-urllib', 'aiohttp', 'httpx', 'go-http-client', 'java/', 'okhttp', 'axios',
  'node-fetch', 'undici', 'libwww', 'httpclient', 'postman', 'insomnia', 'embedly', 'quora link preview', 'slackbot',
  'discordbot', 'telegrambot', 'whatsapp', 'skypeuripreview', 'vercel-screenshot', 'vercelbot'
].join('|'), 'i');
const isBot = (ua: string | null) => !ua || ua.length < 20 || BOT.test(ua);

/** Paths the split never touches: the dashboard, APIs, framework folders and files with an extension. */
function skipped(path: string): boolean {
  if (/^\/(admin|api)(\/|$)/.test(path) || path.startsWith('/_')) return true;
  const last = path.slice(path.lastIndexOf('/') + 1);
  return last.includes('.');
}

const cleanPath = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') || '/' : p);

function cookieValue(request: Request, name: string): string | null {
  const raw = request.headers.get('cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i >= 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Keeps only well-formed tests; anything else in the config is ignored. Null when the config itself is not usable. */
export function parseActive(raw: unknown): ActiveTest[] | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { tests?: unknown }).tests)) return null;
  const out: ActiveTest[] = [];
  for (const t of (raw as { tests: unknown[] }).tests) {
    if (!t || typeof t !== 'object') continue;
    const o = t as Record<string, unknown>;
    if (typeof o.id !== 'string' || !TEST_ID.test(o.id) || typeof o.path !== 'string' || !o.path.startsWith('/') || !Array.isArray(o.variants)) continue;
    const variants: ActiveVariant[] = [];
    let good = o.variants.length >= 2;
    for (const v of o.variants) {
      const x = v as Record<string, unknown> | null;
      if (!x || typeof x.key !== 'string' || !KEY.test(x.key) || typeof x.path !== 'string' || !x.path.startsWith('/') || x.path.startsWith('//')
        || typeof x.weight !== 'number' || !(x.weight > 0)) { good = false; break; }
      variants.push({ key: x.key, path: x.path, weight: x.weight });
    }
    if (good) out.push({ id: o.id, path: cleanPath(o.path), variants });
  }
  return out;
}

function next(cookie?: string): Response {
  const headers = new Headers({ 'x-middleware-next': '1' });
  if (cookie) headers.set('set-cookie', cookie);
  return new Response(null, { headers });
}
function rewrite(url: string, cookie?: string): Response {
  const headers = new Headers({ 'x-middleware-rewrite': url });
  if (cookie) headers.set('set-cookie', cookie);
  return new Response(null, { headers });
}

function pick(variants: ActiveVariant[], r: number): ActiveVariant {
  const total = variants.reduce((s, v) => s + v.weight, 0);
  let x = r * total;
  for (const v of variants) if ((x -= v.weight) < 0) return v;
  return variants[variants.length - 1]!;
}

/** The platform's request context. Vercel passes it as the second argument; waitUntil keeps a background refresh alive. */
export interface MiddlewareContext { waitUntil?: (promise: Promise<unknown>) => void }

export function createMiddleware(opts: MiddlewareOptions = {}): (request: Request, context?: MiddlewareContext) => Promise<Response> {
  const now = opts.now ?? Date.now;
  const random = opts.random ?? Math.random;
  const timeoutMs = opts.timeoutMs ?? 75;
  const cacheMs = opts.cacheMs ?? 30000;
  let cache: { until: number; tests: ActiveTest[] | null } | null = null;
  let pending: Promise<ActiveTest[] | null> | null = null;

  async function read(url: string): Promise<ActiveTest[] | null> {
    const doFetch = opts.fetch ?? fetch;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => { ctrl.abort(); resolve(null); }, timeoutMs); });
    const load = (async () => {
      try {
        const res = await doFetch(url, { signal: ctrl.signal, headers: { accept: 'application/json' } });
        if (res.status !== 200) return null;
        return parseActive(JSON.parse(await res.text()));
      } catch {
        return null;
      }
    })();
    try {
      return await Promise.race([load, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function active(request: Request, context?: MiddlewareContext): Promise<ActiveTest[] | null> {
    const t = now();
    if (cache && t < cache.until) return cache.tests;
    const stale = cache && cache.tests && t < cache.until + STALE_MS ? cache.tests : null;
    if (!pending) {
      const url = opts.configUrl ?? new URL('/admin/api/ab/active', request.url).toString();
      pending = read(url).then(tests => {
        cache = { until: now() + (tests ? cacheMs : Math.min(cacheMs, FAIL_CACHE_MS)), tests };
        pending = null;
        return tests;
      });
      // A good config that is only a little old is used at once; the refresh finishes in the background.
      if (stale) { try { context?.waitUntil?.(pending); } catch { /* no waitUntil: the refresh still runs */ } }
    }
    return stale ?? pending;
  }

  return async function middleware(request: Request, context?: MiddlewareContext): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') return next();
    let url: URL;
    try { url = new URL(request.url); } catch { return next(); }
    if (skipped(url.pathname)) return next();
    if (url.searchParams.has('_4sa_nt') || isBot(request.headers.get('user-agent'))) return next();
    const tests = await active(request, context);
    if (!tests) return next();
    const path = cleanPath(url.pathname);
    const test = tests.find(t => t.path === path);
    if (!test) return next();

    const name = COOKIE_PREFIX + test.id;
    const had = cookieValue(request, name);
    if (opts.consentCookie && cookieValue(request, opts.consentCookie) !== '1') {
      return next(had === null ? undefined : `${name}=; Path=/; Max-Age=0; SameSite=Lax; Secure`);
    }
    let variant = test.variants.find(v => v.key === had);
    let cookie: string | undefined;
    if (!variant) {
      variant = pick(test.variants, random());
      cookie = `${name}=${variant.key}; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax; Secure`;
    }
    if (variant.key === test.variants[0]!.key || cleanPath(variant.path) === path) return next(cookie);
    const target = new URL(variant.path, url.origin);
    target.search = url.search;
    return rewrite(target.toString(), cookie);
  };
}

export default createMiddleware();

// Set matcher to the original page of each running test, exactly as the site serves it (for example ['/pricing'], or
// ['/pricing', '/pricing/'] on a site with trailing slashes). The placeholder below matches no page, so a copy that was
// not edited costs nothing and splits nothing; the dashboard's test page warns when visitors are not being split.
// Vercel reads this object when it builds, so it must stay a plain literal.
export const config = {
  runtime: 'edge',
  matcher: ['/replace-with-the-test-page']
};
