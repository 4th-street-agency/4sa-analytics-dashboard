// Site health: a weekly Firecrawl crawl of the site, technical checks weighted by Search Console impressions, and
// PageSpeed for the pages that earn the most impressions. Ported from the Search Dashboard's health/audit.ts and
// health/pagespeed.ts. One route, /admin/api/content/health (signed in):
//   GET                 200 { ok, configured, running, crawling, lastCrawlAt, pagesCrawled, note, error, counts,
//                       issues, resolved, fixed, pagespeed, mobilePerformance }   (see siteHealth)
//   POST ?action=run    Run now: one batch of the health job under the cron's lease. 200 { ok, more, note };
//                       409 when it is already running or neither MONID_API_KEY nor FIRECRAWL_API_KEY is set
//   503 before the database migration
//
// The checks: broken-page, noindex-with-traffic, missing-title, long-title, duplicate-title, missing-meta-description,
// missing-alt-text. A page with Search Console impressions in the latest 28 days of Search Console data raises the severity (high, medium,
// low), because a fault on a page nobody reaches is housekeeping and the same fault on a page earning impressions
// costs traffic now. Findings are reconciled, not appended: one still present has last_seen moved, one that is gone
// gets resolved_at, and one that comes back is open again with its first sighting kept. The pages of each complete
// crawl, with the status and title it saw, are kept in a_crawl_pages for the Page map (storeCrawl).
//
// The health job (weekly, on with MONID_API_KEY or FIRECRAWL_API_KEY) runs in batches: it starts one Firecrawl crawl of up to 150 pages
// and waits for it up to 120 seconds; a crawl still going is picked up by the next run (its id is in the job's note,
// "Crawl <id> started ..."). Then PageSpeed, mobile and desktop, for the top 10 pages by impressions (or the home
// page), as many as the run has time for; a page measured in the last 20 hours is not measured again. The job says
// more until both are done.
//
// Crawled text is untrusted: it is stored as text, cut short (titles 200 characters, URLs 2,000), and every page that
// shows it escapes it.
import { crawl, CRAWL_TIMEOUT_MS, isHtmlPage, type FcPage } from './firecrawl.ts';
import { registerJob, runJobNow, type Job, type JobContext } from './jobs.ts';
import { configured } from './keys.ts';
import { PAGESPEED_TIMEOUT_MS, run as pagespeed, type Strategy } from './pagespeed.ts';
import { readSettings, siteNotSet } from './prompts.ts';
import { db, guard, hit, json, nowOf, sameOrigin, sessionEmail, signedOut, text, type Env, type Query, type Row } from './shared.ts';

export const CRAWL_LIMIT = 150;
export const PAGESPEED_PAGES = 10;
const TRAFFIC_DAYS = 28;
const PAGESPEED_FRESH_MS = 20 * 3_600_000;
const PAGESPEED_PARALLEL = 4;
const TITLE_MAX = 200;
const URL_MAX = 2000;
const DAY = 86_400_000;

export type Severity = 'high' | 'medium' | 'low';
export type Kind = 'broken-page' | 'noindex-with-traffic' | 'missing-title' | 'long-title' | 'duplicate-title' | 'missing-meta-description' | 'missing-alt-text';
export interface Finding { kind: Kind; severity: Severity; url: string; detail: Record<string, unknown> }

export const KIND_LABEL: Record<Kind, string> = {
  'broken-page': 'Broken page',
  'noindex-with-traffic': 'Hidden from search (noindex)',
  'missing-title': 'No title',
  'long-title': 'Title too long',
  'duplicate-title': 'Same title as another page',
  'missing-meta-description': 'No meta description',
  'missing-alt-text': 'Images without alt text'
};

const cut = (s: string, n: number) => String(s || '').slice(0, n);

/** The key a crawled URL and a Search Console page share: host without www, and the path without a trailing slash. */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '')).toLowerCase();
  } catch { return String(url).replace(/\/+$/, '').toLowerCase(); }
}


/**
 * Search Console impressions per page in the 28 days ending on the newest stored day, by pageKey. Google's data ends
 * about 3 days back, so the window is anchored on the data, not on yesterday. a_gsc_rows holds only the current property.
 */
export async function trafficByPage(q: Query, env: Env): Promise<Map<string, number>> {
  const rows = await q(`SELECT page, sum(impressions)::int AS n FROM a_gsc_rows WHERE day > (SELECT max(day) FROM a_gsc_rows) - $1::int GROUP BY page`, [TRAFFIC_DAYS]);
  const out = new Map<string, number>();
  for (const r of rows) { const k = pageKey(String(r.page)); out.set(k, (out.get(k) || 0) + Number(r.n || 0)); }
  return out;
}

// ---------- Reading a page's own words about itself ----------

/** The attributes of one tag, lowercase names. A value may be quoted either way or bare. */
function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    const name = m[1]!.toLowerCase();
    if (name === 'meta' || name === 'img' || name === 'link' || name in out) continue;
    out[name] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}
/** The directives in robots content, as whole words: "max-image-preview:large" holds none, and "none" means noindex. */
const directives = (content: string) => content.toLowerCase().split(/[\s,]+/).filter(Boolean);
/**
 * Whether a page asks to be left out of search, from its robots (or googlebot) meta tags and the robots value the crawler
 * read. Only the directive noindex (or none) counts, as a whole word, in a meta tag whose name is robots or googlebot.
 * An X-Robots-Tag header is not in a Firecrawl result, so only the meta tag is read here. Returns the directives, or null.
 */
export function noindexOf(html: string, crawlerRobots: string): string | null {
  const found: string[] = [];
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrsOf(m[0]), name = (a.name || '').toLowerCase();
    if (name === 'robots' || name === 'googlebot') found.push(a.content || '');
  }
  if (crawlerRobots) found.push(crawlerRobots);
  const all = found.flatMap(directives);
  return all.includes('noindex') || all.includes('none') ? [...new Set(all)].join(', ') : null;
}
/** Images with no alt attribute at all. alt="" is how a decorative image says so, and is correct. */
export function imagesWithoutAlt(html: string): { images: number; missingAlt: number } {
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map(m => attrsOf(m[0]));
  return { images: imgs.length, missingAlt: imgs.filter(a => !('alt' in a)).length };
}
/** A page's address without its query string or fragment, as the page itself. */
const bareUrl = (url: string): string => { try { const u = new URL(url); u.search = ''; u.hash = ''; return u.toString(); } catch { return String(url).replace(/[?#].*$/, ''); } };
/** The rel=canonical address on this site, without query or fragment, or null. */
function canonicalOf(p: FcPage): string | null {
  for (const m of (p.html || '').matchAll(/<link\b[^>]*>/gi)) {
    const a = attrsOf(m[0]);
    if (!/(^|\s)canonical(\s|$)/i.test(a.rel || '') || !a.href) continue;
    try {
      const u = new URL(a.href, p.url), me = new URL(p.url);
      return u.hostname.replace(/^www\./, '') === me.hostname.replace(/^www\./, '') ? bareUrl(u.toString()) : null;
    } catch { return null; }
  }
  return null;
}
/**
 * One entry per page, as the site means it: a query string or a fragment is not a different page (/contact?size=176 is
 * /contact), and a page whose rel=canonical names another address on this site is a copy of that one and is left out.
 * A sitemap, robots.txt or a file is not a page and is left out too. An address that came back an error is kept, whatever
 * it is, so a broken page is still found.
 */
export function pagesOf(pages: FcPage[]): FcPage[] {
  const groups = new Map<string, FcPage[]>();
  for (const p of pages) {
    const url = bareUrl(p.url), key = pageKey(url);
    if (p.status === null || p.status < 400) {
      if (!isHtmlPage(p)) continue;
      const canon = canonicalOf(p);
      if (canon && pageKey(canon) !== key) continue;
    }
    (groups.get(key) || groups.set(key, []).get(key)!).push(p);
  }
  // The address with no query string is the page itself; a copy with one only stands in when it is the only one.
  return [...groups.values()].map(g => { const p = g.find(x => bareUrl(x.url) === x.url) || g[0]!; return { ...p, url: bareUrl(p.url) }; });
}

/** The checks for one page. titlesSeen collects titles so duplicates can be found once every page is in. */
export function analysePage(page: FcPage, impressions: number, titlesSeen: Map<string, string[]>): Finding[] {
  const out: Finding[] = [], url = cut(page.url, URL_MAX), traffic = impressions > 0;
  if (page.status !== null && page.status >= 400) {
    out.push({ kind: 'broken-page', severity: traffic ? 'high' : 'medium', url, detail: { statusCode: page.status, impressions } });
    return out;
  }
  const html = page.html || '', noindex = noindexOf(html, page.meta.robots || '');
  if (noindex) {
    // Almost always an accident, and it takes the page out of search without a sound. A page that means it is marked intended.
    out.push({ kind: 'noindex-with-traffic', severity: traffic ? 'high' : 'low', url, detail: { impressions, robots: cut(noindex, 100) } });
  }
  const title = (page.title || '').trim();
  if (!title) out.push({ kind: 'missing-title', severity: traffic ? 'medium' : 'low', url, detail: { impressions } });
  else {
    const k = title.toLowerCase(), seen = titlesSeen.get(k) || [];
    seen.push(url); titlesSeen.set(k, seen);
    if (title.length > 65) out.push({ kind: 'long-title', severity: 'low', url, detail: { title: cut(title, TITLE_MAX), length: title.length } });
  }
  if (!(page.meta.description || '').trim()) out.push({ kind: 'missing-meta-description', severity: traffic ? 'medium' : 'low', url, detail: { impressions } });
  // Only an image with no alt attribute at all: alt="" marks a decorative image and is right.
  const { images, missingAlt } = imagesWithoutAlt(html);
  if (missingAlt > 0) out.push({ kind: 'missing-alt-text', severity: 'low', url, detail: { images, missingAlt } });
  return out;
}

/** Every finding for a crawl, duplicates included, one per kind and URL. A page Firecrawl could not read is skipped. */
export function findIssues(pages: FcPage[], traffic: Map<string, number>): Finding[] {
  const titles = new Map<string, string[]>(), out: Finding[] = [];
  pages = pagesOf(pages);
  for (const p of pages) {
    if (p.status === null && !p.html) continue;
    out.push(...analysePage(p, traffic.get(pageKey(p.url)) || 0, titles));
  }
  for (const [, urls] of titles) {
    const unique = [...new Set(urls)];
    if (unique.length < 2) continue;
    for (const url of unique) out.push({ kind: 'duplicate-title', severity: 'medium', url, detail: { title: cut(titleOf(pages, url), TITLE_MAX), sharedWith: unique.filter(u => u !== url).slice(0, 10).map(u => cut(u, 500)) } });
  }
  const seen = new Set<string>();
  return out.filter(f => { const k = f.kind + ' ' + f.url; if (seen.has(k)) return false; seen.add(k); return true; });
}
const titleOf = (pages: FcPage[], url: string) => (pages.find(p => cut(p.url, URL_MAX) === url)?.title || '').trim();

/**
 * Folds one complete crawl into a_site_issues: present findings are upserted (last_seen moves, resolved_at clears),
 * and every open finding this crawl did not see is resolved. Never called with an empty crawl.
 */
export async function reconcile(q: Query, env: Env, findings: Finding[]): Promise<{ found: number; resolved: number }> {
  const at = nowOf(env).toISOString();
  if (findings.length) {
    await q(
      `INSERT INTO a_site_issues (kind, url, severity, detail, first_seen, last_seen, resolved_at)
       SELECT x.k, x.u, x.s, x.d::jsonb, $5::timestamptz, $5::timestamptz, NULL FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS x(k, u, s, d)
       ON CONFLICT (kind, url) DO UPDATE SET severity = EXCLUDED.severity, last_seen = EXCLUDED.last_seen, resolved_at = NULL,
         detail = CASE WHEN a_site_issues.detail -> 'ignored' IS NULL THEN EXCLUDED.detail
                       ELSE EXCLUDED.detail || jsonb_build_object('ignored', a_site_issues.detail -> 'ignored') END`,
      [findings.map(f => f.kind), findings.map(f => f.url), findings.map(f => f.severity), findings.map(f => JSON.stringify(f.detail)), at]
    );
  }
  const gone = await q(`UPDATE a_site_issues SET resolved_at = $1::timestamptz WHERE resolved_at IS NULL AND last_seen < $1::timestamptz RETURNING id`, [at]);
  return { found: findings.length, resolved: gone.length };
}

/**
 * Keeps the pages of one complete crawl in a_crawl_pages (the Page map reads them): each page with the status and title
 * the crawl saw, and every page this crawl did not see goes. Before the migration that adds the table it does nothing,
 * so the health job keeps working.
 */
export async function storeCrawl(q: Query, env: Env, pages: FcPage[]): Promise<void> {
  const at = nowOf(env).toISOString(), seen = new Map<string, FcPage>();
  for (const p of pages) { const u = cut(p.url, URL_MAX); if (u && !seen.has(u)) seen.set(u, p); }
  try {
    if (seen.size) {
      await q(`INSERT INTO a_crawl_pages (url, status, title, seen_at) SELECT x.u, x.s, x.t, $4::timestamptz FROM unnest($1::text[], $2::int[], $3::text[]) AS x(u, s, t)
         ON CONFLICT (url) DO UPDATE SET status = EXCLUDED.status, title = EXCLUDED.title, seen_at = EXCLUDED.seen_at`,
      [[...seen.keys()], [...seen.values()].map(p => p.status), [...seen.values()].map(p => cut((p.title || '').trim(), TITLE_MAX) || null), at]);
    }
    await q(`DELETE FROM a_crawl_pages WHERE seen_at < $1::timestamptz`, [at]);
  } catch (err) {
    if (!NOT_MIGRATED(err)) throw err;
  }
}

// ---------- PageSpeed ----------

/** The pages to measure: the top 10 by Search Console impressions in 28 days, else the home page. */
async function pagespeedTargets(q: Query, env: Env, domain: string): Promise<string[]> {
  const rows = await q(`SELECT page FROM a_gsc_rows WHERE day > (SELECT max(day) FROM a_gsc_rows) - $1::int GROUP BY page ORDER BY sum(impressions) DESC, page LIMIT $2::int`, [TRAFFIC_DAYS, PAGESPEED_PAGES]);
  return rows.length ? rows.map(r => String(r.page)) : [`https://${domain}/`];
}

/** Measures what is left (both strategies for each target) while the run has time for a full PageSpeed call. */
async function pagespeedBatch(q: Query, env: Env, domain: string, deadline: number): Promise<{ total: number; measured: number; left: number }> {
  const urls = await pagespeedTargets(q, env, domain);
  const fresh = await q(`SELECT url, strategy FROM a_pagespeed WHERE taken_at > $1::timestamptz AND url = ANY($2::text[])`,
    [new Date(nowOf(env).getTime() - PAGESPEED_FRESH_MS).toISOString(), urls]);
  const done = new Set(fresh.map(r => `${r.url} ${r.strategy}`));
  const todo: Array<[string, Strategy]> = [];
  for (const u of urls) for (const s of ['mobile', 'desktop'] as Strategy[]) if (!done.has(`${u} ${s}`)) todo.push([u, s]);
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      if (deadline - Date.now() < PAGESPEED_TIMEOUT_MS + 5000) return;
      const [url, strategy] = todo[next++]!;
      const r = await pagespeed(env, url, strategy, { timeoutMs: Math.min(PAGESPEED_TIMEOUT_MS, deadline - Date.now() - 2000) });
      const v = r.ok ? r.vitals : null;
      await q(`INSERT INTO a_pagespeed (url, strategy, taken_at, performance, lcp_ms, cls, inp_ms, error) VALUES ($1::text, $2::text, $3::timestamptz, $4::int, $5::int, $6::real, $7::int, $8::text)`,
        [cut(url, URL_MAX), strategy, nowOf(env).toISOString(), v?.performance ?? null, v?.lcpMs ?? null, v?.cls ?? null, v?.tbtMs ?? null, r.ok ? null : r.error]);
      done.add(`${url} ${strategy}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PAGESPEED_PARALLEL, todo.length) }, worker));
  const measured = urls.filter(u => done.has(`${u} mobile`) && done.has(`${u} desktop`)).length;
  return { total: urls.length, measured, left: todo.length - todo.filter(([u, s]) => done.has(`${u} ${s}`)).length };
}

// ---------- The job ----------

// A Firecrawl crawl id, or a Monid one ("monid:" and the run id).
const CRAWL_NOTE = /^Crawl ((?:monid:[A-Za-z0-9_-]{4,80})|[A-Za-z0-9-]{6,80}) started\./;
const CHECKED_NOTE = /^Checked [^.]*\./;

async function runHealth({ q, env, request, deadline }: JobContext): Promise<{ more: boolean; note: string }> {
  const s = await readSettings(q, env, request);
  if (!s.domain) throw new Error('The site\'s domain is not known. Set it on AI search, Target prompts.');
  // A crawl of the address the dashboard was opened on (a Preview, say) pays to read the wrong site: refused before any spend.
  const unset = siteNotSet(s, 'crawled');
  if (unset) throw new Error(unset);
  const prev = (await q(`SELECT more, note FROM a_jobs WHERE id = 'health'`, []))[0];
  const prevNote = String(prev?.note || '');
  const crawlId = prev?.more ? CRAWL_NOTE.exec(prevNote)?.[1] : undefined;
  let checked = prev?.more && !crawlId ? (CHECKED_NOTE.exec(prevNote)?.[0] || '') : '';
  if (!checked) {
    const r = await crawl(env, `https://${s.domain}/`, { limit: CRAWL_LIMIT, id: crawlId, waitMs: Math.max(0, Math.min(CRAWL_TIMEOUT_MS, deadline - Date.now() - 30_000)) });
    if (!r.ok) throw new Error(r.error);
    if (!r.done) return { more: true, note: `Crawl ${r.id} started. ${r.completed.toLocaleString('en-US')} of ${r.total.toLocaleString('en-US')} pages read so far.` };
    const read = r.pages.filter(p => p.status !== null || p.html);
    // An empty crawl would resolve every open issue at once, so it is a failed run instead.
    const list = pagesOf(read);
    if (!list.length) throw new Error('The crawl found no pages. The site may be blocking Firecrawl, or the domain may be wrong.');
    const findings = findIssues(read, await trafficByPage(q, env));
    const { resolved } = await reconcile(q, env, findings);
    await storeCrawl(q, env, list);
    checked = `Checked ${list.length.toLocaleString('en-US')} pages: ${findings.length.toLocaleString('en-US')} ${findings.length === 1 ? 'finding' : 'findings'}, ${resolved.toLocaleString('en-US')} resolved.`;
  }
  const ps = await pagespeedBatch(q, env, s.domain, deadline);
  return { more: ps.left > 0, note: `${checked} PageSpeed ${ps.measured} of ${ps.total} pages measured.` };
}

export const healthJob: Job = { id: 'health', every: 'weekly', enabled: env => configured(env, 'firecrawl'), run: runHealth };
registerJob(healthJob);

// ---------- Reading ----------

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const SEV_ORDER = `CASE severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END`;

export interface Issue { kind: string; label: string; url: string; severity: Severity; impressions: number | null; detail: Record<string, unknown>; firstSeen: string | null; lastSeen: string | null; resolvedAt: string | null;
  /** Marked as intended by someone on the team: kept, but left out of the counts. */
  ignored?: { by: string; at: string } | null }
export interface SpeedRow { performance: number | null; lcpMs: number | null; cls: number | null; tbtMs: number | null; takenAt: string | null; error: string | null }
export interface HealthView {
  ok: true; configured: boolean; running: boolean; crawling: boolean; more: boolean;
  lastCrawlAt: string | null; lastRunAt: string | null; pagesCrawled: number | null; note: string | null; error: string | null;
  counts: { open: number; high: number; medium: number; low: number };
  issues: Issue[]; ignored: Issue[]; resolved: number; fixed: Issue[];
  pagespeed: Array<{ url: string; mobile: SpeedRow | null; desktop: SpeedRow | null }>;
  mobilePerformance: number | null;
}

const issueOut = (r: Row): Issue => {
  const detail = (typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail || {}) as Record<string, unknown>;
  const imp = Number(detail.impressions);
  const ig = detail.ignored as { by?: unknown; at?: unknown } | undefined;
  return { kind: String(r.kind), label: KIND_LABEL[r.kind as Kind] || String(r.kind), url: String(r.url), severity: (['high', 'medium', 'low'].includes(String(r.severity)) ? r.severity : 'low') as Severity,
    impressions: Number.isFinite(imp) ? imp : null, detail, firstSeen: iso(r.first_seen), lastSeen: iso(r.last_seen), resolvedAt: iso(r.resolved_at),
    ignored: ig && typeof ig === 'object' ? { by: String(ig.by ?? ''), at: String(ig.at ?? '') } : null };
};
const speedOut = (r: Row | undefined): SpeedRow | null => !r ? null : {
  performance: r.performance == null ? null : Number(r.performance), lcpMs: r.lcp_ms == null ? null : Number(r.lcp_ms),
  cls: r.cls == null ? null : Math.round(Number(r.cls) * 1000) / 1000, tbtMs: r.inp_ms == null ? null : Number(r.inp_ms), takenAt: iso(r.taken_at), error: r.error ? String(r.error) : null
};

/** What the Site health page shows. Also for agents (get_site_health). */
export async function siteHealth(q: Query, env: Env): Promise<HealthView> {
  const now = nowOf(env);
  const [job, open, counts, resolved, fixed, speed, ignored] = await Promise.all([
    q(`SELECT lease_until, last_run_at, last_ok_at, more, note, error FROM a_jobs WHERE id = 'health'`, []).then(r => r[0]),
    q(`SELECT kind, url, severity, detail, first_seen, last_seen, resolved_at FROM a_site_issues WHERE resolved_at IS NULL AND detail -> 'ignored' IS NULL
       ORDER BY ${SEV_ORDER}, (detail->>'impressions')::numeric DESC NULLS LAST, url, kind LIMIT 500`, []),
    q(`SELECT severity, count(*)::int AS n FROM a_site_issues WHERE resolved_at IS NULL AND detail -> 'ignored' IS NULL GROUP BY severity`, []),
    q(`SELECT count(*)::int AS n FROM a_site_issues WHERE resolved_at >= $1::timestamptz`, [new Date(now.getTime() - TRAFFIC_DAYS * DAY).toISOString()]),
    q(`SELECT kind, url, severity, detail, first_seen, last_seen, resolved_at FROM a_site_issues WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC, url LIMIT 10`, []),
    q(`SELECT DISTINCT ON (url, strategy) url, strategy, taken_at, performance, lcp_ms, cls, inp_ms, error FROM a_pagespeed
       WHERE taken_at >= $1::timestamptz ORDER BY url, strategy, taken_at DESC`, [new Date(now.getTime() - 30 * DAY).toISOString()]),
    q(`SELECT kind, url, severity, detail, first_seen, last_seen, resolved_at FROM a_site_issues WHERE resolved_at IS NULL AND detail -> 'ignored' IS NOT NULL ORDER BY url, kind LIMIT 200`, [])
  ]);
  const by = (sev: string) => Number(counts.find(r => r.severity === sev)?.n ?? 0);
  const note = job?.note ? String(job.note) : null;
  const pages = new Map<string, { mobile?: Row; desktop?: Row }>();
  for (const r of speed) { const e = pages.get(String(r.url)) || {}; e[r.strategy === 'desktop' ? 'desktop' : 'mobile'] = r; pages.set(String(r.url), e); }
  const pagespeed = [...pages.entries()].map(([url, e]) => ({ url, mobile: speedOut(e.mobile), desktop: speedOut(e.desktop) }));
  const mobile = pagespeed.map(p => p.mobile?.performance).filter((n): n is number => typeof n === 'number');
  const checkedNote = note && CHECKED_NOTE.test(note) ? note : null;
  return {
    ok: true,
    configured: configured(env, 'firecrawl'),
    running: !!job?.lease_until && new Date(job.lease_until as string) > now,
    crawling: !!job?.more && !!note && CRAWL_NOTE.test(note),
    more: !!job?.more,
    lastCrawlAt: checkedNote ? iso(job?.last_ok_at) : null,
    lastRunAt: iso(job?.last_run_at),
    pagesCrawled: checkedNote ? Number(/^Checked ([\d,]+) pages/.exec(checkedNote)?.[1]?.replace(/,/g, '') ?? NaN) || 0 : null,
    note, error: job?.error ? String(job.error) : null,
    counts: { open: by('high') + by('medium') + by('low'), high: by('high'), medium: by('medium'), low: by('low') },
    issues: open.map(issueOut), ignored: ignored.map(issueOut), resolved: Number(resolved[0]?.n ?? 0), fixed: fixed.map(issueOut),
    pagespeed, mobilePerformance: mobile.length ? Math.round(mobile.reduce((a, b) => a + b, 0) / mobile.length) : null
  };
}

/** Run now: one batch of the health job, under the same lease as the cron. Also for agents (run_site_audit). */
export const runSiteAudit = (q: Query, env: Env, request: Request) => runJobNow(q, env, request, 'health');

// ---------- The route ----------

const refuse = (status: number, message: string) => json({ ok: false, message }, status);
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';

export async function health(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    try {
      return await route(request, env);
    } catch (err) {
      if (NOT_MIGRATED(err)) return refuse(503, 'Site health needs the database migration. Run it (INSTALL.md step 3), then reload.');
      throw err;
    }
  });
}

/**
 * Mark a finding as intended (a page that is noindex on purpose, say) or bring it back. Stored on the finding's own
 * detail (detail.ignored: who and when), so it needs no new column, survives the next crawl (reconcile keeps it) and
 * leaves the open counts. The finding is kept, so it can be restored.
 */
async function markIssue(request: Request, env: Env, q: Query, email: string, ignore: boolean): Promise<Response> {
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return refuse(415, 'Send application/json.');
  let body: Record<string, unknown> = {};
  try { const raw = JSON.parse(await request.text()); if (raw && typeof raw === 'object' && !Array.isArray(raw)) body = raw as Record<string, unknown>; } catch { return refuse(400, 'Send the request as a JSON object.'); }
  const kind = String(body.kind ?? ''), url = String(body.url ?? '');
  if (!(kind in KIND_LABEL)) return refuse(400, 'Say which kind of finding, as kind.');
  if (!url || url.length > URL_MAX) return refuse(400, 'Say which page, as url.');
  const at = nowOf(env).toISOString();
  const rows = ignore
    ? await q(`UPDATE a_site_issues SET detail = detail || jsonb_build_object('ignored', jsonb_build_object('by', $3::text, 'at', $4::text)) WHERE kind = $1::text AND url = $2::text AND resolved_at IS NULL RETURNING id`, [kind, url, email, at])
    : await q(`UPDATE a_site_issues SET detail = detail - 'ignored' WHERE kind = $1::text AND url = $2::text RETURNING id`, [kind, url]);
  return rows.length ? json({ ok: true, kind, url, ignored: ignore }) : refuse(404, 'That finding is no longer open. Reload the page.');
}

async function route(request: Request, env: Env): Promise<Response> {
  const method = request.method, action = new URL(request.url).searchParams.get('action') || '';
  if (method !== 'GET' && method !== 'POST') return text('Use GET or POST.', 405, { allow: 'GET, POST' });
  if (method === 'POST' && !sameOrigin(request)) return refuse(403, 'Run site health from the dashboard page.');
  const email = await sessionEmail(request, env);
  if (!email) return signedOut();
  const q = db(env);
  if (method === 'GET') return json(await siteHealth(q, env));
  if (action === 'ignore' || action === 'restore') return markIssue(request, env, q, email, action === 'ignore');
  if (action !== 'run') return refuse(400, 'That is not a site health request.');
  if (!configured(env, 'firecrawl')) return refuse(409, 'Add MONID_API_KEY in the hosting settings first, or FIRECRAWL_API_KEY to crawl on your own Firecrawl account.');
  if (await hit(q, 'health-run', 3_600_000, nowOf(env)) > 12) return refuse(429, 'Run now was used 12 times in the last hour. Try again later.');
  const r = await runSiteAudit(q, env, request);
  if (!r.ran) return refuse(409, /already running/i.test(String(r.note)) ? 'A site health check is already running. This click did nothing; the page updates when it finishes.' : String(r.note));
  if (r.error) return json({ ok: false, message: `The check failed: ${r.error}` }, 502);
  return json({ ok: true, more: r.more, note: r.note });
}

export default health;
