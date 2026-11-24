// Firecrawl (https://docs.firecrawl.dev, API v2): renders pages with JavaScript. Through Monid on MONID_API_KEY by
// default, or on the site's own FIRECRAWL_API_KEY when that is set, which then wins (keys.ts route()).
// Site health crawls the site with it every week and the AI audit reads each page through it.
//   scrape(env, url, { timeoutMs, formats })       one page                       POST /v2/scrape    Monid firecrawl /scrape
//   map(env, url, { limit })                        the URLs of a site            POST /v2/map       Monid firecrawl /map
//   startCrawl(env, url, { limit, formats })        starts a crawl, gives its id   POST /v2/crawl     Monid firecrawl /crawl
//   crawlStatus(env, id)                            its progress, and its pages once it is done   GET /v2/crawl/:id, or for
//                                                   a Monid crawl (id "monid:<run id>") GET /v1/runs/:id
//   crawl(env, url, { limit, id, waitMs })          start (or pick up id) and wait up to waitMs (default 120 seconds)
// Through Monid each call checks the shared Monid cap first and records what it cost (via-monid.ts); a crawl holds its
// whole page limit against the cap when it starts and records its cost once its pages are read.
// Every call goes through env.fetch, so tests answer for Firecrawl and Monid and nothing reaches either. Answers never
// carry a key, and a failed call says why in plain words ({ ok: false, error }), never as an empty result.
import { route } from './keys.ts';
import type { Env } from './shared.ts';
import { look, obj, paidRun } from './via-monid.ts';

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
  /** The content type the page was served with, lowercase and without parameters, when Firecrawl gives one. */
  contentType?: string;
}
export type Fail = { ok: false; error: string; status?: number };

const keyOf = (env: Env) => String(env.FIRECRAWL_API_KEY || '').trim();
const sleepOf = (env: Env) => (env.sleep as ((ms: number) => Promise<void>) | undefined) || ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
const str = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');
/** Every string in a value that may be one string or a list of them (a page with two robots meta tags), joined by commas. */
const all = (v: unknown): string => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').join(', ') : str(v));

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
  if (!key) return { ok: false, error: 'Neither MONID_API_KEY nor FIRECRAWL_API_KEY is set.' };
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

// Firecrawl writes each frame's document into rawHtml at the frame's place, under a div that says what it was:
// <div ... data-original-tag="iframe"><!DOCTYPE html><html>...</html></div> (seen on real runs, direct and through Monid).
// It merges the frame's meta tags into metadata too, so a Turnstile frame's "noindex, nofollow" reads as the page's own.
const FRAME_DOC = /data-original-tag=["']?i?frame["']?[^>]*>\s*(?:<!doctype[^>]*>\s*)?(?=<html\b)/gi;
/** Comments and text-only elements are stepped over whole, so an "</html>" inside a script does not end a document. */
const DOC_EDGE = /<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>|<(\/?)html\b[^>]*>/gi;
/** Where the document that starts at `from` ends (after its own </html>), or -1 when it never closes. */
function docEnd(html: string, from: number): number {
  let depth = 0;
  DOC_EDGE.lastIndex = from;
  for (let m = DOC_EDGE.exec(html); m; m = DOC_EDGE.exec(html)) {
    if (m[2] === undefined) continue;
    depth += m[2] ? -1 : 1;
    if (depth === 0) return DOC_EDGE.lastIndex;
  }
  return -1;
}
/** The page's HTML without the documents of its frames. A frame document that never closes is left as it came. */
export function withoutFrames(html: string): string {
  let out = '', at = 0;
  FRAME_DOC.lastIndex = 0;
  for (let m = FRAME_DOC.exec(html); m; m = FRAME_DOC.exec(html)) {
    const start = FRAME_DOC.lastIndex, end = docEnd(html, start);
    if (end < 0) continue;
    out += html.slice(at, start);
    at = FRAME_DOC.lastIndex = end;
  }
  return at ? out + html.slice(at) : html;
}
/** The content of every robots meta tag in some HTML, joined by commas. */
const robotsIn = (html: string): string => [...html.matchAll(/<meta\b[^>]*>/gi)].map(m => m[0])
  .filter(t => /\sname\s*=\s*["']?robots(?=["'\s/>])/i.test(t))
  .map(t => { const c = /\scontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(t); return c?.[1] ?? c?.[2] ?? c?.[3] ?? ''; })
  .filter(Boolean).join(', ');

/** The address of a file rather than a page, by its extension. */
const FILE_PATH = /\.(xml|txt|json|csv|md|rss|atom|webmanifest|pdf|docx?|xlsx?|pptx?|zip|css|js|jpe?g|png|gif|svg|webp|avif|ico|woff2?|mp4|mp3)$/i;
export function isFileUrl(url: string): boolean {
  try { return FILE_PATH.test(new URL(url).pathname); } catch { return FILE_PATH.test(url.replace(/[?#].*$/, '')); }
}
/**
 * Whether a page is an HTML page. A crawl also returns the sitemap, robots.txt and files it found, which hold no title
 * or description to check. The content type decides when there is one, else the address and an XML declaration.
 */
export function isHtmlPage(p: FcPage): boolean {
  if (p.contentType) return /^(text\/html|application\/xhtml\+xml)$/.test(p.contentType);
  return !isFileUrl(p.url) && !(/^\s*<\?xml\b/i.test(p.html) && !/<html\b/i.test(p.html));
}

/** A page from a scrape or a crawl, or null when Firecrawl sent nothing usable for it. */
export function pageOf(d: unknown, fallbackUrl = ''): FcPage | null {
  if (!d || typeof d !== 'object') return null;
  const o = d as Record<string, unknown>, m = (o.metadata && typeof o.metadata === 'object' ? o.metadata : {}) as Record<string, unknown>;
  const url = str(m.sourceURL) || str(m.url) || fallbackUrl;
  if (!/^https?:\/\//i.test(url)) return null;
  const status = Number(m.statusCode);
  // With a frame in the page, its merged robots value is not the page's: the page's own tags are read instead.
  const raw = str(o.rawHtml) || str(o.html), html = withoutFrames(raw);
  const contentType = str(m.contentType).split(';')[0]!.trim().toLowerCase();
  return {
    url: url.slice(0, 2000),
    status: Number.isFinite(status) && status > 0 ? status : null,
    html: html.slice(0, HTML_MAX),
    markdown: str(o.markdown).slice(0, TEXT_MAX),
    title: str(m.title).replace(/\s+/g, ' ').trim(),
    meta: { description: str(m.description).replace(/\s+/g, ' ').trim(), robots: html === raw ? all(m.robots) : robotsIn(html) },
    links: Array.isArray(o.links) ? (o.links as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 500) : [],
    ...(contentType ? { contentType } : {})
  };
}

// ---------- Through Monid ----------
// Monid's listed Firecrawl prices, in micro dollars: a scrape or a map is one call, a crawl is billed per page.
export const MONID_SCRAPE_MICRO = 1_000;
export const MONID_MAP_MICRO = 1_000;
export const MONID_PAGE_MICRO = 1_000;
/** A crawl started through Monid has this id: the prefix tells crawlStatus to ask Monid for the run. */
export const MONID_CRAWL = 'monid:';
const RUN_ID = /^[A-Za-z0-9_-]{4,80}$/;

// UNVERIFIED until a real paid run: Monid publishes no output schema for Firecrawl. Each reader below takes Firecrawl's
// raw answer when the output looks like it ({ success, data } for a scrape, { links } for a map, { status, data: [...] }
// for a crawl) and otherwise the unwrapped form (the page itself, a bare list of links or of pages).
/** The page in a Monid scrape's output. */
export function monidScrapePage(output: unknown): unknown {
  const o = obj(output);
  if (Array.isArray(output)) return output[0];
  if (!o) return null;
  if (obj(o.data)) return o.data;
  return o;
}
/** The links in a Monid map's output. */
export function monidMapLinks(output: unknown): unknown[] {
  if (Array.isArray(output)) return output;
  const o = obj(output);
  if (!o) return [];
  if (Array.isArray(o.links)) return o.links;
  const d = o.data;
  if (Array.isArray(d)) return d;
  return obj(d) && Array.isArray(obj(d)!.links) ? obj(d)!.links as unknown[] : [];
}
/** The pages in a finished Monid crawl's output, and whether Firecrawl said the crawl failed. */
export function monidCrawlPages(output: unknown): { failed: boolean; pages: unknown[] } {
  if (Array.isArray(output)) return { failed: false, pages: output };
  const o = obj(output);
  if (!o) return { failed: false, pages: [] };
  const failed = o.status === 'failed' || o.status === 'cancelled' || o.success === false;
  for (const k of ['data', 'pages', 'results']) if (Array.isArray(o[k])) return { failed, pages: o[k] as unknown[] };
  const d = obj(o.data);
  return { failed, pages: d && Array.isArray(d.data) ? d.data as unknown[] : [] };
}

export async function scrape(env: Env, url: string, { timeoutMs = 60_000, formats = ['markdown', 'rawHtml', 'links'] }: { timeoutMs?: number; formats?: string[] } = {}): Promise<{ ok: true; page: FcPage } | Fail> {
  const input = { url, formats, onlyMainContent: false, timeout: Math.min(120_000, Math.max(5000, timeoutMs - 2000)) };
  let data: unknown;
  if (route(env, 'firecrawl') === 'monid') {
    const r = await paidRun(env, { provider: 'firecrawl', endpoint: '/scrape', input, label: 'Firecrawl', holdMicro: MONID_SCRAPE_MICRO, priceMicro: MONID_SCRAPE_MICRO, timeoutMs });
    if (!r.ok) return { ok: false, error: r.error };
    data = monidScrapePage(r.output);
  } else {
    const r = await call(env, 'POST', '/scrape', input, timeoutMs);
    if (!r.ok) return r;
    data = r.body.data;
  }
  const page = pageOf(data, url);
  return page ? { ok: true, page } : { ok: false, error: 'Firecrawl sent no page.' };
}

export async function map(env: Env, url: string, { limit = 150, timeoutMs = CALL_TIMEOUT_MS * 2 }: { limit?: number; timeoutMs?: number } = {}): Promise<{ ok: true; urls: string[] } | Fail> {
  let links: unknown[];
  if (route(env, 'firecrawl') === 'monid') {
    const r = await paidRun(env, { provider: 'firecrawl', endpoint: '/map', input: { url, limit }, label: 'Firecrawl', holdMicro: MONID_MAP_MICRO, priceMicro: MONID_MAP_MICRO, timeoutMs });
    if (!r.ok) return { ok: false, error: r.error };
    links = monidMapLinks(r.output);
  } else {
    const r = await call(env, 'POST', '/map', { url, limit }, timeoutMs);
    if (!r.ok) return r;
    links = Array.isArray(r.body.links) ? r.body.links as unknown[] : [];
  }
  const urls = links.map(l => (typeof l === 'string' ? l : l && typeof l === 'object' ? str((l as Record<string, unknown>).url) : '')).filter(u => /^https?:\/\//i.test(u));
  return { ok: true, urls };
}

export async function startCrawl(env: Env, url: string, { limit = 150, formats = ['rawHtml'] }: { limit?: number; formats?: string[] } = {}): Promise<{ ok: true; id: string } | Fail> {
  const input = { url, limit, scrapeOptions: { formats, onlyMainContent: false } };
  if (route(env, 'firecrawl') === 'monid') {
    // The whole page limit is held against the cap and recorded as the crawl's cost now, once; crawlStatus records nothing.
    const r = await paidRun(env, { provider: 'firecrawl', endpoint: '/crawl', input, label: 'Firecrawl', holdMicro: MONID_PAGE_MICRO * limit, priceMicro: 0, timeoutMs: CALL_TIMEOUT_MS, wait: false });
    if (!r.ok && r.kind !== 'pending') return { ok: false, error: r.error };
    // A run that finished at once is read by crawlStatus all the same, from Monid's copy of it.
    return r.runId && RUN_ID.test(r.runId) ? { ok: true, id: MONID_CRAWL + r.runId } : { ok: false, error: 'Firecrawl did not start the crawl.' };
  }
  const r = await call(env, 'POST', '/crawl', input, CALL_TIMEOUT_MS);
  if (!r.ok) return r;
  const id = str(r.body.id);
  return /^[A-Za-z0-9-]{6,80}$/.test(id) ? { ok: true, id } : { ok: false, error: 'Firecrawl did not start the crawl.' };
}

export interface CrawlState { ok: true; status: 'scraping' | 'completed' | 'failed'; total: number; completed: number; pages: FcPage[] }

/** A crawl started through Monid: one look at its run. Records nothing: its cost was recorded once, when it started (via-monid.ts paidRun). */
async function monidCrawlStatus(env: Env, runId: string): Promise<CrawlState | Fail> {
  if (!RUN_ID.test(runId)) return { ok: false, error: 'That crawl id is not one Monid gave.', status: 404 };
  const r = await look(env, runId, CALL_TIMEOUT_MS, 'Firecrawl');
  if (!r.ok) {
    // Still going, or a look that did not say (monid.ts lost): the crawl keeps its id and is looked at again later, so a
    // run that may still be billing is never started over.
    if (r.kind === 'pending' || r.kind === 'lost') return { ok: true, status: 'scraping', total: 0, completed: 0, pages: [] };
    return { ok: false, error: r.error, ...(r.http === 404 ? { status: 404 } : {}) };
  }
  const got = monidCrawlPages(r.output), pages: FcPage[] = [];
  for (const d of got.pages) { const p = pageOf(d); if (p) pages.push(p); }
  if (got.failed && !pages.length) return { ok: true, status: 'failed', total: 0, completed: 0, pages: [] };
  return { ok: true, status: 'completed', total: pages.length, completed: pages.length, pages };
}

/** A crawl's progress. Its pages are read (following next, page by page) only once it has completed. */
export async function crawlStatus(env: Env, id: string): Promise<CrawlState | Fail> {
  if (id.startsWith(MONID_CRAWL)) return monidCrawlStatus(env, id.slice(MONID_CRAWL.length));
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
    // A crawl Firecrawl (or Monid) no longer has (Firecrawl keeps them for 24 hours): start again.
    if (!st.ok && st.status === 404 && id && crawlId === id) return crawl(env, url, { limit, waitMs: Math.max(0, until - Date.now()), formats });
    if (!st.ok) return st;
    if (st.status === 'failed') return { ok: false, error: 'Firecrawl could not finish the crawl.' };
    if (st.status === 'completed') return { ok: true, done: true, id: crawlId, pages: st.pages.slice(0, limit) };
    if (polls <= 0 || Date.now() + POLL_MS > until) return { ok: true, done: false, id: crawlId, total: st.total, completed: st.completed };
    await sleepOf(env)(POLL_MS);
  }
}
