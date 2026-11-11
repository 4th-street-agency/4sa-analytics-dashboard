// Page map: every live page of the site on one canvas, built from data the dashboard already has, with the site's own
// URL map (a migration's decisions) laid on top when one was imported. Free: no Monid or other paid call. One route,
// /admin/api/page-map, through the catch-all (router.ts):
//   GET                    signed in. 200 PageMap (see pageMap below). 503 before the migration.
//   POST ?action=import    signed in, same origin. Body: JSON { csv, name? }, or the CSV itself as text/csv or
//                          text/plain. Replaces the URL map. 200 { ok, rows, skipped, duplicates }; 400 with a plain
//                          reason for a file that cannot be read; 413 over IMPORT_BYTES or IMPORT_ROWS.
//   DELETE                 signed in, same origin. Removes the URL map. 200 { ok, removed }.
//
// The pages are the union, by path, of four lists, so a page one of them misses still shows and says which listed it:
//   sitemap   Your site's sitemap: the Sitemap lines in its robots.txt, else /sitemap.xml, else /sitemap-index.xml, one
//             level of sitemap index followed. Read through guarded-fetch.ts on Your site's own domain only (www or not),
//             SITEMAP_MS per file, at most SITEMAP_FILES files and SITEMAP_URLS page URLs. A sitemap that cannot be read
//             is said plainly (sitemap.ok false, with the reason), never shown as "no pages".
//   search    the pages in Search Console data in the window
//   visits    the paths the tracker recorded in production in the window (not test, not internal)
//   crawl     the pages of the latest complete site health crawl (a_crawl_pages), and the pages of its open findings
// Paths are normalised as site health does (pageKey, pagesOf): no query string, no fragment, no trailing slash, lower
// case for matching; the crawl already left out pages whose canonical names another page.
// The window is the dashboard's default: the 28 days ending yesterday in the site's time zone. Per page: views and leads
// from the tracker (the counted lead kinds, removed leads left out), Search Console clicks, impressions and average
// position (weighted by impressions) and its top queries, open site health findings (Mark as intended ones left out),
// the status the crawl saw, and the target prompts whose latest answer cites the page.
// Your site still the address the dashboard was opened on, or a preview address: the sitemap is not read and the answer
// says why (site.ok false), as the other pages do. The other lists still show.
import { addDays, leadKinds, localDate, timezone, WINDOW } from './data.ts';
import { guardedFetch } from './guarded-fetch.ts';
import { KIND_LABEL, type Kind } from './health.ts';
import { configured } from './keys.ts';
import { readSettings, siteNotSet } from './prompts.ts';
import { db, guard, hit, json, nowOf, sameOrigin, sessionEmail, signedOut, text, type Env, type Query, type Row } from './shared.ts';
import { searchWindow } from './gsc.ts';

export const DAYS = 28;
export const SITEMAP_URLS = 500;
export const SITEMAP_FILES = 10;
export const SITEMAP_MS = 5_000;
const SITEMAP_BUDGET_MS = 15_000;
const SITEMAP_BYTES = 5_000_000;
/** The most pages one answer lists; the rest are counted in truncated. */
export const PAGE_CAP = 1_000;
export const TOP_QUERIES = 5;
export const IMPORT_BYTES = 1_000_000;
export const IMPORT_ROWS = 5_000;
const URL_MAX = 2000;
const TEXT_MAX = 1000;
const CODE_MAX = 20;
const DECISION_MAX = 40;
const INCOMING_MAX = 20;

export type SourceId = 'sitemap' | 'search' | 'visits' | 'crawl';
const SOURCE_ORDER: SourceId[] = ['sitemap', 'search', 'visits', 'crawl'];
/** Decisions that send the old URL somewhere else: its card goes to the Redirects group. */
export const REDIRECTS = new Set(['retire', 'redirect']);
const DECISION_LABEL: Record<string, string> = { keep: 'Keep', retire: 'Retire', redirect: 'Redirect', review: 'Review', ignore: 'Ignore', new: 'New' };
// Files that are not pages: a sitemap or a crawl can list them, and the map leaves them out.
const ASSET = /\.(pdf|jpe?g|png|gif|svg|webp|avif|zip|xml|json|txt|css|js|mjs|mp4|mov|webm|mp3|ico|woff2?|ttf|gz)$/i;

const refuse = (status: number, message: string) => json({ ok: false, message }, status);
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
const MIGRATE = 'The page map needs the database migration. Run it (INSTALL.md step 3), then reload.';
const cut = (v: unknown, n: number): string => String(v ?? '').trim().slice(0, n);
const num = (v: unknown) => Number(v) || 0;
const r1 = (v: number) => Math.round(v * 10) / 10;

// ---------- Paths ----------

const hostKey = (h: string) => String(h || '').toLowerCase().replace(/^www\./, '').replace(/\.$/, '');

/**
 * The path a URL or a path names, as the site means it: no query string, no fragment, no trailing slash (except "/").
 * With own set, a full URL on another host is null. A path alone is read on any host. Null when it is not a page.
 */
export function pathOf(raw: unknown, own?: string): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let u: URL;
  try { u = new URL(s, 'https://page-map.invalid'); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (own && u.hostname !== 'page-map.invalid' && hostKey(u.hostname) !== hostKey(own)) return null;
  let p = u.pathname || '/';
  if (p.length > 1) p = p.replace(/\/+$/, '') || '/';
  if (p.length > URL_MAX || ASSET.test(p)) return null;
  return p;
}
/** The key two spellings of one page share, the way site health matches pages (pageKey): lower case. */
export const keyOf = (path: string) => path.toLowerCase();

// ---------- The sitemap ----------

export interface SitemapRead { ok: boolean; url: string | null; urls: string[]; files: number; capped: boolean; error: string | null; skipped?: boolean }

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') { const n = e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : ''; }
  return ENT[e.toLowerCase()] ?? m;
});
const locsIn = (xml: string) => [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s][^<\]]*?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map(m => decode(m[1]!.trim()));

/**
 * Your site's sitemap, read on its own domain only. Every fetch goes through guardedFetch, and through a fetch that
 * refuses any other host, so neither a Sitemap line nor a redirect can send the server to another site. See the top of
 * this file for the order and the caps.
 */
export async function readSitemap(env: Env, domain: string): Promise<SitemapRead> {
  const own = hostKey(domain), origin = `https://${own}`, started = Date.now();
  const base = env.fetch || fetch;
  const scoped: Env = { ...env, fetch: (async (input: string | URL | Request, init?: RequestInit) => {
    let h = '';
    try { h = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).hostname; } catch { /* not a URL */ }
    if (hostKey(h) !== own) throw new Error('it redirected to another site');
    return base(input, init);
  }) as typeof fetch };
  const read = async (url: string, accept: string): Promise<{ body: string | null; why: string }> => {
    if (Date.now() - started > SITEMAP_BUDGET_MS) return { body: null, why: 'out of time' };
    try {
      const res = await guardedFetch(scoped, url, { headers: { accept, 'user-agent': 'AnalyticsPageMap/1' }, signal: AbortSignal.timeout(SITEMAP_MS) });
      if (!res) return { body: null, why: 'the address was refused' };
      if (!res.ok) { try { await res.body?.cancel(); } catch { /* nothing to free */ } return { body: null, why: String(res.status) }; }
      return { body: (await res.text()).slice(0, SITEMAP_BYTES), why: '' };
    } catch (err) {
      const m = err instanceof Error ? err.message : '';
      return { body: null, why: /another site/.test(m) ? 'it redirected to another site' : /abort|timeout/i.test(m) ? 'it took too long' : 'no answer' };
    }
  };
  const ownUrl = (u: string) => { try { const x = new URL(u.trim(), origin); return hostKey(x.hostname) === own && /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; } };

  const robots = await read(`${origin}/robots.txt`, 'text/plain');
  const listed = robots.body ? [...new Set([...robots.body.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map(m => ownUrl(m[1]!)).filter((u): u is string => !!u))] : [];
  const queue = listed.length ? listed.slice(0, SITEMAP_FILES) : [`${origin}/sitemap.xml`, `${origin}/sitemap-index.xml`];
  const fallback = !listed.length;
  const out = new Set<string>(), seen = new Set<string>();
  let first: string | null = null, files = 0, capped = false, failed: string | null = null;
  while (queue.length && seen.size < SITEMAP_FILES && !capped) {
    const u = queue.shift()!;
    if (seen.has(u)) continue;
    seen.add(u);
    const r = await read(u, 'application/xml, text/xml');
    if (r.body === null || !/<(urlset|sitemapindex)\b/i.test(r.body)) {
      failed = failed || `The sitemap at ${u} could not be read (${r.body === null ? r.why : 'not a sitemap'}).`;
      continue;
    }
    files++;
    first = first || u;
    if (/<sitemapindex\b/i.test(r.body)) {
      for (const k of locsIn(r.body)) { const x = ownUrl(k); if (x && !seen.has(x)) queue.push(x); }
    } else {
      for (const loc of locsIn(r.body)) {
        const x = ownUrl(loc);
        if (!x || !pathOf(x, own)) continue;
        if (out.size >= SITEMAP_URLS) { capped = true; break; }
        out.add(x);
      }
    }
    // /sitemap.xml and /sitemap-index.xml are alternatives: once one is read, the other is not needed.
    if (fallback && files === 1) { const i = queue.indexOf(`${origin}/sitemap-index.xml`); if (i >= 0 && u === `${origin}/sitemap.xml`) queue.splice(i, 1); }
  }
  if (!files) return { ok: false, url: listed[0] || `${origin}/sitemap.xml`, urls: [], files: 0, capped: false, error: failed || `No sitemap could be read on ${own}.` };
  return { ok: true, url: first, urls: [...out], files, capped, error: null };
}

// ---------- The URL map (CSV) ----------

/** Rows of cells from CSV text: commas, quoted values with commas, quotes ("") and line breaks, CRLF or LF. */
export function parseCsv(textIn: string): string[][] | { error: string } {
  const src = textIn.replace(/^﻿/, ''), rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, line = 1, started = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else { if (ch === '\n') line++; cell += ch; }
      continue;
    }
    if (ch === '"') { if (cell === '') { quoted = true; started = line; } else cell += ch; }
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; line++; }
    else if (ch !== '\r') cell += ch;
  }
  if (quoted) return { error: `A quoted value that starts on line ${started} never ends. Check the quotes in the file.` };
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

type Field = 'old_url' | 'new_url' | 'decision' | 'reason' | 'notes' | 'status_code' | 'live_status' | 'redirect_target' | 'has_clicks' | 'has_backlinks';
/** Header names each field accepts, after lower case and anything but letters and digits made "_". */
export const ALIASES: Record<Field, string[]> = {
  old_url: ['old_url', 'old', 'old_path', 'from', 'from_url', 'source', 'source_url', 'url'],
  new_url: ['new_url', 'new', 'new_path', 'to', 'to_url', 'destination'],
  decision: ['decision', 'action'],
  reason: ['reason'],
  notes: ['notes', 'note', 'comment', 'comments'],
  status_code: ['status_code', 'status', 'old_status'],
  live_status: ['live_status'],
  redirect_target: ['redirect_target', 'redirect', 'redirect_to', 'target'],
  has_clicks: ['has_clicks'],
  has_backlinks: ['has_backlinks']
};
const headerKey = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

export interface MapRow { row: number; oldUrl: string; oldPath: string; newUrl: string | null; decision: string | null; reason: string | null; notes: string | null;
  statusCode: string | null; liveStatus: string | null; redirectTarget: string | null; hasClicks: string | null; hasBacklinks: string | null }

/** A URL map file read into rows, or the plain reason it cannot be. */
export function readMap(csv: string): { rows: MapRow[]; skipped: number; duplicates: number } | { error: string; status: number } {
  if (Buffer.byteLength(csv, 'utf8') > IMPORT_BYTES) return { error: `The file is larger than ${IMPORT_BYTES / 1_000_000} MB. Split it, or leave out columns the map does not use.`, status: 413 };
  const parsed = parseCsv(csv);
  if (!Array.isArray(parsed)) return { error: parsed.error, status: 400 };
  const [header, ...body] = parsed;
  if (!header) return { error: 'The file is empty.', status: 400 };
  const at: Partial<Record<Field, number>> = {}, keys = header.map(headerKey);
  for (const f of Object.keys(ALIASES) as Field[]) for (const a of ALIASES[f]) { const i = keys.indexOf(a); if (i >= 0 && at[f] === undefined && !Object.values(at).includes(i)) { at[f] = i; break; } }
  if (at.old_url === undefined) return { error: 'The file has no old_url column. The first line must name the columns, with old_url (or old, from or url) among them.', status: 400 };
  if (!body.length) return { error: 'The file has a header line and no rows.', status: 400 };
  if (body.length > IMPORT_ROWS) return { error: `The file has ${body.length.toLocaleString('en-US')} rows. The most a URL map can hold is ${IMPORT_ROWS.toLocaleString('en-US')}.`, status: 413 };
  const get = (cells: string[], f: Field, n: number) => { const i = at[f]; const v = i === undefined ? '' : cut(cells[i], n); return v || null; };
  const rows: MapRow[] = [], seen = new Set<string>();
  let skipped = 0, duplicates = 0;
  body.forEach((cells, i) => {
    const oldUrl = get(cells, 'old_url', URL_MAX), oldPath = oldUrl ? pathOf(oldUrl) : null;
    if (!oldUrl || !oldPath) { skipped++; return; }
    if (seen.has(keyOf(oldPath))) { duplicates++; return; }
    seen.add(keyOf(oldPath));
    const decision = get(cells, 'decision', DECISION_MAX);
    rows.push({ row: i + 1, oldUrl, oldPath, newUrl: get(cells, 'new_url', URL_MAX), decision: decision ? decision.toLowerCase() : null, reason: get(cells, 'reason', TEXT_MAX),
      notes: get(cells, 'notes', TEXT_MAX), statusCode: get(cells, 'status_code', CODE_MAX), liveStatus: get(cells, 'live_status', CODE_MAX),
      redirectTarget: get(cells, 'redirect_target', URL_MAX), hasClicks: get(cells, 'has_clicks', CODE_MAX), hasBacklinks: get(cells, 'has_backlinks', CODE_MAX) });
  });
  if (!rows.length) return { error: 'No row has an old URL the map can read. Each row needs an old_url such as /about or https://example.com/about.', status: 400 };
  return { rows, skipped, duplicates };
}

async function storeMap(q: Query, env: Env, email: string, rows: MapRow[]): Promise<void> {
  const col = <K extends keyof MapRow>(k: K) => rows.map(r => r[k]);
  // One statement, so the old map is never half replaced.
  await q(
    `WITH gone AS (DELETE FROM a_page_map RETURNING 1)
     INSERT INTO a_page_map (row_no, old_url, old_path, new_url, decision, reason, notes, status_code, live_status, redirect_target, has_clicks, has_backlinks, imported_by, imported_at)
     SELECT x.n, x.o, x.op, x.nu, x.d, x.r, x.no, x.sc, x.ls, x.rt, x.hc, x.hb, $13::text, $14::timestamptz
     FROM unnest($1::int[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[])
       AS x(n, o, op, nu, d, r, no, sc, ls, rt, hc, hb)`,
    [col('row'), col('oldUrl'), col('oldPath'), col('newUrl'), col('decision'), col('reason'), col('notes'), col('statusCode'), col('liveStatus'),
      col('redirectTarget'), col('hasClicks'), col('hasBacklinks'), email, nowOf(env).toISOString()]
  );
}

// ---------- The answer ----------

export interface Migration { oldUrl: string; decision: string | null; label: string | null; redirect: boolean; target: string | null; targetLive: boolean;
  code: string | null; reason: string | null; notes: string | null; statusCode: string | null; liveStatus: string | null; hasClicks: string | null; hasBacklinks: string | null; row: number }
export interface Incoming { from: string; decision: string | null; label: string | null; code: string | null }
export interface MapPage {
  path: string; title: string | null; live: boolean; sources: SourceId[]; notInSitemap: boolean;
  views: number; leads: number; clicks: number; impressions: number; position: number | null; status: number | null;
  issues: { count: number; items: Array<{ kind: string; label: string; severity: string }> };
  cited: { answers: number; prompts: string[] };
  queries: Array<{ query: string; clicks: number; impressions: number; position: number | null }>;
  migration: Migration | null; incoming: Incoming[]; incomingMore: number;
}
export interface PageMap {
  ok: true;
  site: { domain: string; ok: boolean; message: string | null };
  window: { from: string; to: string; days: number };
  sitemap: { ok: boolean; url: string | null; files: number; capped: boolean; error: string | null; skipped?: boolean; count: number };
  search: { connected: boolean; through: string | null; from: string; to: string };
  crawl: { pages: number; checkedAt: string | null };
  map: { rows: number; importedAt: string | null; importedBy: string | null; notLive: number } | null;
  counts: { pages: number; notInSitemap: number; withIssues: number; redirects: number; notLive: number };
  pages: MapPage[];
  truncated: number;
}

const labelOf = (d: string | null) => (d ? DECISION_LABEL[d] || d : null);
const codeOf = (r: Row, redirect: boolean, decision: string | null): string | null => {
  for (const v of [r.live_status, r.status_code]) { const s = String(v ?? '').trim(); if (/^3\d\d$/.test(s)) return s; }
  // A retire is a permanent redirect (301) by definition; any other redirect without a code is not given one.
  return redirect && decision === 'retire' ? '301' : null;
};

interface Acc {
  path: string; sources: Set<SourceId>; views: number; leads: number; clicks: number; impressions: number; w: number;
  crawlTitle: string | null; trackTitle: string | null; status: number | null;
  issues: Array<{ kind: string; label: string; severity: string; statusCode?: number }>; cited: Set<string>; answers: number;
  queries: Map<string, { c: number; i: number; w: number }>; migration: Migration | null; incoming: Incoming[];
}

/** What the page shows. See the top of this file. */
export async function pageMap(q: Query, env: Env, request: Request): Promise<PageMap> {
  // The two new tables first: before the migration this throws the missing-table error the route turns into a 503.
  const [mapRows, crawlRows] = await Promise.all([
    q(`SELECT row_no, old_url, old_path, new_url, decision, reason, notes, status_code, live_status, redirect_target, has_clicks, has_backlinks, imported_by, imported_at
       FROM a_page_map ORDER BY row_no, id`, []),
    q(`SELECT url, status, title, seen_at FROM a_crawl_pages ORDER BY url`, [])
  ]);
  const tz = timezone(env), today = localDate(nowOf(env), tz), to = addDays(today, -1), from = addDays(to, -(DAYS - 1));
  const s = await readSettings(q, env, request);
  const own = hostKey(s.domain), unset = !own ? 'Your site is not set, so there is no sitemap to read. Set Your site to the domain you track in Settings, Connections.' : siteNotSet(s, 'read');
  // Search Console uses the window Content > Search Console shows (its data lags about 3 days), so the numbers match.
  const sw = await searchWindow(q, env, DAYS);
  const [sitemap, gsc, newest, google, queries, tracked, issues, runs] = await Promise.all([
    unset ? Promise.resolve<SitemapRead>({ ok: false, url: null, urls: [], files: 0, capped: false, error: unset, skipped: true }) : readSitemap(env, own),
    q(`SELECT page, sum(clicks)::int AS c, sum(impressions)::int AS i, sum(position::float8 * impressions) AS w FROM a_gsc_rows
       WHERE day BETWEEN $1::date AND $2::date GROUP BY page`, [sw.from, sw.to]),
    q(`SELECT max(day)::text AS d FROM a_gsc_rows WHERE day BETWEEN $1::date AND $2::date`, [sw.from, sw.to]),
    q(`SELECT grant_sealed IS NOT NULL AS granted FROM a_google WHERE id = 1`, []),
    q(`SELECT page, query, c, i, w FROM (
         SELECT page, query, sum(clicks)::int AS c, sum(impressions)::int AS i, sum(position::float8 * impressions) AS w,
           row_number() OVER (PARTITION BY page ORDER BY sum(clicks) DESC, sum(impressions) DESC, query) AS n
         FROM a_gsc_rows WHERE day BETWEEN $1::date AND $2::date AND query <> '' GROUP BY page, query) t
       WHERE n <= $3::int`, [sw.from, sw.to, TOP_QUERIES]),
    q(`SELECT path, (count(*) FILTER (WHERE type = 'pageview'))::int AS views,
         (count(*) FILTER (WHERE type = 'lead' AND lead_kind = ANY($6::text[])))::int AS leads,
         (array_agg(title ORDER BY ts DESC) FILTER (WHERE type = 'pageview' AND coalesce(title, '') <> ''))[1] AS title
       FROM a_events WHERE ${WINDOW} AND path IS NOT NULL GROUP BY path
       HAVING count(*) FILTER (WHERE type IN ('pageview', 'lead')) > 0
       ORDER BY views DESC, path LIMIT 5000`, ['production', from, to, tz, false, leadKinds(env)]),
    q(`SELECT kind, url, severity, detail FROM a_site_issues WHERE resolved_at IS NULL AND detail -> 'ignored' IS NULL ORDER BY url, kind`, []),
    q(`SELECT DISTINCT ON (r.prompt_id, r.engine) r.prompt_id, r.engine, r.ok, r.cited, r.sources, p.text
       FROM a_prompt_runs r JOIN a_prompts p ON p.id = r.prompt_id AND p.deleted_at IS NULL AND p.active
       ORDER BY r.prompt_id, r.engine, r.checked_at DESC, r.id DESC`, [])
  ]);

  const pages = new Map<string, Acc>();
  // A full URL must be on Your site; with no domain known, any host is read by its path.
  const pathFor = (u: unknown) => pathOf(u, own || undefined);
  const at = (path: string): Acc => {
    const k = keyOf(path);
    let a = pages.get(k);
    if (!a) {
      a = { path, sources: new Set(), views: 0, leads: 0, clicks: 0, impressions: 0, w: 0, crawlTitle: null, trackTitle: null, status: null, issues: [], cited: new Set(), answers: 0, queries: new Map(), migration: null, incoming: [] };
      pages.set(k, a);
    }
    return a;
  };

  for (const u of sitemap.urls) { const p = pathFor(u); if (p) at(p).sources.add('sitemap'); }
  for (const r of gsc) {
    const p = pathFor(r.page); if (!p) continue;
    const a = at(p);
    if (num(r.i) > 0 || num(r.c) > 0) a.sources.add('search');
    a.clicks += num(r.c); a.impressions += num(r.i); a.w += num(r.w);
  }
  for (const r of queries) {
    const p = pathFor(r.page); if (!p) continue;
    const a = pages.get(keyOf(p)); if (!a) continue;
    const e = a.queries.get(String(r.query)) || { c: 0, i: 0, w: 0 };
    e.c += num(r.c); e.i += num(r.i); e.w += num(r.w); a.queries.set(String(r.query), e);
  }
  for (const r of tracked) {
    const p = pathOf(r.path); if (!p) continue;
    const a = at(p);
    a.sources.add('visits'); a.views += num(r.views); a.leads += num(r.leads);
    if (!a.trackTitle && r.title) a.trackTitle = cut(r.title, 200);
  }
  for (const r of crawlRows) {
    const p = pathFor(r.url); if (!p) continue;
    const a = at(p);
    a.sources.add('crawl');
    if (r.status != null) a.status = Number(r.status);
    if (r.title && !a.crawlTitle) a.crawlTitle = cut(r.title, 200);
  }
  for (const r of issues) {
    const p = pathFor(r.url); if (!p) continue;
    // An open finding comes from the latest complete crawl (reconcile resolves the rest), so its page was crawled.
    const a = at(p);
    a.sources.add('crawl');
    const detail = (typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail || {}) as Record<string, unknown>;
    const kind = String(r.kind);
    a.issues.push({ kind, label: KIND_LABEL[kind as Kind] || kind, severity: String(r.severity || 'low') });
    if (kind === 'broken-page' && a.status === null && Number.isFinite(Number(detail.statusCode))) a.status = Number(detail.statusCode);
  }
  const answersByPage = new Map<string, number>();
  for (const r of runs) {
    if (!r.ok || !r.cited) continue;
    let srcs: Array<{ domain?: string; url?: string }> = [];
    try { srcs = (typeof r.sources === 'string' ? JSON.parse(r.sources) : r.sources) || []; } catch { srcs = []; }
    const hit = new Set<string>();
    for (const src of Array.isArray(srcs) ? srcs : []) {
      if (!own || !src || typeof src.url !== 'string') continue;
      const d = hostKey(String(src.domain || ''));
      if (d !== own && !d.endsWith('.' + own)) continue;
      let p: string | null = null;
      try { p = pathOf(new URL(src.url).pathname); } catch { p = null; }
      if (p) hit.add(keyOf(p));
    }
    for (const k of hit) {
      const a = pages.get(k); if (!a) continue;
      a.answers++; if (a.cited.size < 3) a.cited.add(cut(r.text, 300));
      answersByPage.set(k, (answersByPage.get(k) || 0) + 1);
    }
  }

  // The URL map on top. A row's own page gets its decision; the page it sends people to gets "was <old path>".
  const live = (k: string) => { const a = pages.get(k); return !!a && a.sources.size > 0; };
  let notLive = 0;
  for (const r of mapRows) {
    const oldPath = pathOf(r.old_path) || '/', decision = r.decision ? String(r.decision) : null, redirect = !!decision && REDIRECTS.has(decision);
    const targetRaw = (r.redirect_target as string | null) || (r.new_url as string | null);
    const target = targetRaw ? pathOf(targetRaw) : null;
    const code = codeOf(r, redirect, decision);
    if (!live(keyOf(oldPath))) notLive++;
    const a = at(oldPath);
    if (a.migration) continue;
    a.migration = { oldUrl: cut(r.old_url, URL_MAX), decision, label: labelOf(decision), redirect, target: target && keyOf(target) !== keyOf(oldPath) ? target : null,
      targetLive: !!target && live(keyOf(target)), code, reason: (r.reason as string) || null, notes: (r.notes as string) || null,
      statusCode: (r.status_code as string) || null, liveStatus: (r.live_status as string) || null, hasClicks: (r.has_clicks as string) || null, hasBacklinks: (r.has_backlinks as string) || null, row: num(r.row_no) };
    if (target && keyOf(target) !== keyOf(oldPath) && live(keyOf(target))) pages.get(keyOf(target))!.incoming.push({ from: oldPath, decision, label: labelOf(decision), code });
  }

  const out: MapPage[] = [...pages.values()].map(a => {
    const isLive = a.sources.size > 0;
    const qs = [...a.queries.entries()].map(([query, e]) => ({ query, clicks: e.c, impressions: e.i, position: e.i ? r1(e.w / e.i) : null }))
      .sort((x, y) => y.clicks - x.clicks || y.impressions - x.impressions || x.query.localeCompare(y.query)).slice(0, TOP_QUERIES);
    return {
      path: a.path, title: a.crawlTitle || a.trackTitle || null, live: isLive, sources: SOURCE_ORDER.filter(x => a.sources.has(x)),
      notInSitemap: sitemap.ok && isLive && !a.sources.has('sitemap'),
      views: a.views, leads: a.leads, clicks: a.clicks, impressions: a.impressions, position: a.impressions ? r1(a.w / a.impressions) : null, status: a.status,
      issues: { count: a.issues.length, items: a.issues }, cited: { answers: a.answers, prompts: [...a.cited] }, queries: qs,
      migration: a.migration, incoming: a.incoming.slice(0, INCOMING_MAX), incomingMore: Math.max(0, a.incoming.length - INCOMING_MAX)
    };
  });
  // Over the cap: the URL map's rows and the pages people reach first, then the rest by path.
  out.sort((x, y) => Number(!!y.migration) - Number(!!x.migration) || (y.views + y.clicks) - (x.views + x.clicks) || x.path.localeCompare(y.path, 'en', { numeric: true }));
  const kept = out.slice(0, PAGE_CAP).sort((x, y) => x.path.localeCompare(y.path, 'en', { numeric: true }));
  const first = mapRows[0];
  const seenAt = crawlRows.map(r => new Date(r.seen_at as string).getTime()).filter(Number.isFinite);
  return {
    ok: true,
    site: { domain: own, ok: !unset, message: unset },
    window: { from, to, days: DAYS },
    sitemap: { ok: sitemap.ok, url: sitemap.url, files: sitemap.files, capped: sitemap.capped, error: sitemap.error, ...(sitemap.skipped ? { skipped: true } : {}), count: sitemap.urls.length },
    search: { connected: configured(env, 'google') && !!google[0]?.granted, through: (newest[0]?.d as string) || null, from: sw.from, to: sw.to },
    crawl: { pages: crawlRows.length, checkedAt: seenAt.length ? new Date(Math.max(...seenAt)).toISOString() : null },
    map: first ? { rows: mapRows.length, importedAt: new Date(first.imported_at as string).toISOString(), importedBy: String(first.imported_by || '') || null, notLive } : null,
    counts: {
      pages: kept.filter(p => p.live).length, notInSitemap: kept.filter(p => p.notInSitemap).length, withIssues: kept.filter(p => p.issues.count > 0).length,
      redirects: kept.filter(p => p.migration?.redirect).length, notLive: kept.filter(p => !p.live).length
    },
    pages: kept,
    truncated: out.length - kept.length
  };
}

// ---------- The route ----------

async function importMap(request: Request, env: Env, q: Query, email: string): Promise<Response> {
  const type = (request.headers.get('content-type') || '').toLowerCase();
  const declared = Number(request.headers.get('content-length') || 0);
  // JSON adds a little to the file, so the request may be a bit over the file's own cap.
  if (declared > IMPORT_BYTES * 2 + 10_000) return refuse(413, `The file is larger than ${IMPORT_BYTES / 1_000_000} MB.`);
  let raw: string;
  try { raw = await request.text(); } catch { return refuse(400, 'The file could not be read. Try again.'); }
  if (raw.length > IMPORT_BYTES * 2 + 10_000) return refuse(413, `The file is larger than ${IMPORT_BYTES / 1_000_000} MB.`);
  let csv: string;
  if (type.startsWith('application/json')) {
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return refuse(400, 'Send the file as JSON { csv }.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof (body as { csv?: unknown }).csv !== 'string') return refuse(400, 'Send the file as JSON { csv }.');
    csv = (body as { csv: string }).csv;
  } else if (type.startsWith('text/csv') || type.startsWith('text/plain')) csv = raw;
  else return refuse(415, 'Send the CSV file as text/csv, or as JSON { csv }.');
  if (await hit(q, 'page-map-import', 3_600_000, nowOf(env)) > 30) return refuse(429, 'A URL map was imported 30 times in the last hour. Try again later.');
  const r = readMap(csv);
  if ('error' in r) return refuse(r.status, r.error);
  await storeMap(q, env, email, r.rows);
  return json({ ok: true, rows: r.rows.length, skipped: r.skipped, duplicates: r.duplicates });
}

async function route(request: Request, env: Env): Promise<Response> {
  const method = request.method, action = new URL(request.url).searchParams.get('action') || '';
  if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') return text('Use GET, POST or DELETE.', 405, { allow: 'GET, POST, DELETE' });
  if (method !== 'GET' && !sameOrigin(request)) return refuse(403, 'Change the URL map from the dashboard page.');
  const email = await sessionEmail(request, env);
  if (!email) return signedOut();
  const q = db(env);
  if (method === 'GET') return json(await pageMap(q, env, request));
  if (method === 'DELETE') {
    const gone = await q(`DELETE FROM a_page_map RETURNING id`, []);
    return json({ ok: true, removed: gone.length });
  }
  if (action !== 'import') return refuse(400, 'That is not a page map request.');
  return importMap(request, env, q, email);
}

export async function pageMapRoute(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    try {
      return await route(request, env);
    } catch (err) {
      if (NOT_MIGRATED(err)) return refuse(503, MIGRATE);
      throw err;
    }
  });
}

export default pageMapRoute;
