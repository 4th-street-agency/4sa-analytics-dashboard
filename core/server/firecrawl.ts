// Firecrawl (https://docs.firecrawl.dev, API v2): renders pages with JavaScript, on the site's own FIRECRAWL_API_KEY.
// Site health crawls the site with it every week and the AI audit reads each page through it.
//   scrape(env, url, { timeoutMs, formats })       one page                       POST /v2/scrape
//   map(env, url, { limit })                        the URLs of a site            POST /v2/map
//   startCrawl(env, url, { limit, formats })        starts a crawl, gives its id   POST /v2/crawl
//   crawlStatus(env, id)                            its progress, and its pages once it is done   GET /v2/crawl/:id
//   crawl(env, url, { limit, id, waitMs })          start (or pick up id) and wait up to waitMs (default 120 seconds)
// Every call goes through env.fetch, so tests answer for Firecrawl and nothing reaches it. Answers never carry the key,
// and a failed call says why in plain words ({ ok: false, error }), never as an empty result.
import type { Env } from './shared.ts';

export const FIRECRAWL = 'https://api.firecrawl.dev/v2';
export const CRAWL_TIMEOUT_MS = 120_000;
const CALL_TIMEOUT_MS = 30_000;
const POLL_MS = 3_000;
/** Kept from each page: enough for every check, never the whole of a very large page. */
const HTML_MAX = 600_000;
const TEXT_MAX = 200_000;

export interface FcPage {
  url: string;
  status: number | null;
  html: string;
  markdown: string;
  title: string;
  meta: { description: string; robots: string };
  links: string[];
}
export type Fail = { ok: false; error: string; status?: number };

const keyOf = (env: Env) => String(env.FIRECRAWL_API_KEY || '').trim();
const sleepOf = (env: Env) => (env.sleep as ((ms: number) => Promise<void>) | undefined) || ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
const str = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

function why(status: number, body: unknown): string {
  if (status === 401 || status === 403) return `Firecrawl refused the key (${status}). Check FIRECRAWL_API_KEY.`;
  if (status === 402) return 'The Firecrawl account is out of credits (402).';
  if (status === 429) return 'Firecrawl is limiting this key (429). Try again later.';
  const msg = body && typeof body === 'object' ? str((body as Record<string, unknown>).error) : '';
  return `Firecrawl answered ${status}${msg ? ': ' + msg.replace(/\s+/g, ' ').slice(0, 120) : ''}.`;
}

/** One JSON call to Firecrawl. path is under /v2, or a full URL Firecrawl gave (a crawl's next page). */
async function call(env: Env, method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<{ ok: true; body: Record<string, unknown> } | Fail> {
  const key = keyOf(env);
  if (!key) return { ok: false, error: 'FIRECRAWL_API_KEY is not set.' };
  const url = path.startsWith('https://') ? path : `${FIRECRAWL}${path}`;
  // The key goes only to Firecrawl, even when a next link points somewhere else.
  if (!url.startsWith(FIRECRAWL + '/')) return { ok: false, error: 'Firecrawl sent a link outside its API, so it was not followed.' };
  const f = env.fetch || fetch;
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), Math.max(1000, timeoutMs));
  try {
    const r = await f(url, { method, signal: ac.signal, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' },
      body: method === 'POST' ? JSON.stringify(body) : undefined });
    let b: unknown = null;
    try { b = await r.json(); } catch { /* no JSON */ }
    if (!r.ok) return { ok: false, error: why(r.status, b), status: r.status };
    if (!b || typeof b !== 'object') return { ok: false, error: 'Firecrawl sent an answer that could not be read.' };
    return { ok: true, body: b as Record<string, unknown> };
  } catch {
    return { ok: false, error: 'Firecrawl did not answer in time.' };
  } finally { clearTimeout(t); }
}

/** A page from a scrape or a crawl, or null when Firecrawl sent nothing usable for it. */
export function pageOf(d: unknown, fallbackUrl = ''): FcPage | null {
  if (!d || typeof d !== 'object') return null;
  const o = d as Record<string, unknown>, m = (o.metadata && typeof o.metadata === 'object' ? o.metadata : {}) as Record<string, unknown>;
  const url = str(m.sourceURL) || str(m.url) || fallbackUrl;
  if (!/^https?:\/\//i.test(url)) return null;
  const status = Number(m.statusCode);
  return {
    url: url.slice(0, 2000),
    status: Number.isFinite(status) && status > 0 ? status : null,
    html: (str(o.rawHtml) || str(o.html)).slice(0, HTML_MAX),
    markdown: str(o.markdown).slice(0, TEXT_MAX),
    title: str(m.title).replace(/\s+/g, ' ').trim(),
    meta: { description: str(m.description).replace(/\s+/g, ' ').trim(), robots: str(m.robots) },
    links: Array.isArray(o.links) ? (o.links as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 500) : []
  };
}

export async function scrape(env: Env, url: string, { timeoutMs = 60_000, formats = ['markdown', 'rawHtml', 'links'] }: { timeoutMs?: number; formats?: string[] } = {}): Promise<{ ok: true; page: FcPage } | Fail> {
  const r = await call(env, 'POST', '/scrape', { url, formats, onlyMainContent: false, timeout: Math.max(5000, timeoutMs - 2000) }, timeoutMs);
  if (!r.ok) return r;
  const page = pageOf(r.body.data, url);
  return page ? { ok: true, page } : { ok: false, error: 'Firecrawl sent no page.' };
}

export async function map(env: Env, url: string, { limit = 150, timeoutMs = CALL_TIMEOUT_MS * 2 }: { limit?: number; timeoutMs?: number } = {}): Promise<{ ok: true; urls: string[] } | Fail> {
  const r = await call(env, 'POST', '/map', { url, limit }, timeoutMs);
  if (!r.ok) return r;
  const links = Array.isArray(r.body.links) ? r.body.links as unknown[] : [];
  const urls = links.map(l => (typeof l === 'string' ? l : l && typeof l === 'object' ? str((l as Record<string, unknown>).url) : '')).filter(u => /^https?:\/\//i.test(u));
  return { ok: true, urls };
}

export async function startCrawl(env: Env, url: string, { limit = 150, formats = ['rawHtml'] }: { limit?: number; formats?: string[] } = {}): Promise<{ ok: true; id: string } | Fail> {
  const r = await call(env, 'POST', '/crawl', { url, limit, scrapeOptions: { formats, onlyMainContent: false } }, CALL_TIMEOUT_MS);
  if (!r.ok) return r;
  const id = str(r.body.id);
  return /^[A-Za-z0-9-]{6,80}$/.test(id) ? { ok: true, id } : { ok: false, error: 'Firecrawl did not start the crawl.' };
}

export interface CrawlState { ok: true; status: 'scraping' | 'completed' | 'failed'; total: number; completed: number; pages: FcPage[] }

/** A crawl's progress. Its pages are read (following next, page by page) only once it has completed. */
export async function crawlStatus(env: Env, id: string): Promise<CrawlState | Fail> {
  const first = await call(env, 'GET', `/crawl/${encodeURIComponent(id)}`, null, CALL_TIMEOUT_MS);
  if (!first.ok) return first;
  const b = first.body, status = str(b.status);
  const out: CrawlState = { ok: true, status: status === 'completed' ? 'completed' : status === 'failed' || status === 'cancelled' ? 'failed' : 'scraping',
    total: Number(b.total) || 0, completed: Number(b.completed) || 0, pages: [] };
  if (out.status !== 'completed') return out;
  let body: Record<string, unknown> | null = b;
  for (let i = 0; body && i < 40; i++) {
    for (const d of Array.isArray(body.data) ? body.data as unknown[] : []) { const p = pageOf(d); if (p) out.pages.push(p); }
    const next = str(body.next);
    if (!next) break;
    const r = await call(env, 'GET', next, null, CALL_TIMEOUT_MS);
    if (!r.ok) return r;
    body = r.body;
  }
  return out;
}

/**
 * Starts a crawl, or picks up the crawl id (a crawl a run before this one started), and waits up to waitMs for it.
 * done: false with the id and its progress when it is still going, so the caller can pick it up next run.
 */
export async function crawl(env: Env, url: string, { limit = 150, id, waitMs = CRAWL_TIMEOUT_MS, formats }: { limit?: number; id?: string; waitMs?: number; formats?: string[] } = {}):
  Promise<{ ok: true; done: true; id: string; pages: FcPage[] } | { ok: true; done: false; id: string; total: number; completed: number } | Fail> {
  const until = Date.now() + Math.max(0, waitMs);
  let crawlId = id || '';
  if (!crawlId) {
    const s = await startCrawl(env, url, { limit, formats });
    if (!s.ok) return s;
    crawlId = s.id;
  }
  // At most one look per POLL_MS of the wait, so a test's instant sleep cannot spin.
  for (let polls = Math.ceil(Math.max(0, waitMs) / POLL_MS); ; polls--) {
    const st = await crawlStatus(env, crawlId);
    // A crawl Firecrawl no longer has (they are kept for 24 hours): start again.
    if (!st.ok && st.status === 404 && id && crawlId === id) return crawl(env, url, { limit, waitMs: Math.max(0, until - Date.now()), formats });
    if (!st.ok) return st;
    if (st.status === 'failed') return { ok: false, error: 'Firecrawl could not finish the crawl.' };
    if (st.status === 'completed') return { ok: true, done: true, id: crawlId, pages: st.pages.slice(0, limit) };
    if (polls <= 0 || Date.now() + POLL_MS > until) return { ok: true, done: false, id: crawlId, total: st.total, completed: st.completed };
    await sleepOf(env)(POLL_MS);
  }
}
