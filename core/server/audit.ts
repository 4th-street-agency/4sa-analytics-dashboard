// The AI audit: how ready a site is for AI answers. It audits the site's own domain, a competitor's (from
// a_competitors), or any other public domain, labeled "Other site". Ported from the Search Dashboard's audit/run.ts
// with its pillars, labels, weights and AUDIT_FORMULA_VERSION 2; the page checks and site signals are in
// audit-checks.ts, AI visibility in audit-ai.ts. Results stay behind sign-in: there is no public link.
//
// One route, /admin/api/ai/audit (signed in):
//   GET                  the audits, newest first, with what the form needs. 200 { ok, configured, site, competitors, prompts, audits, estimate }
//                        estimate.most is the most one audit of Your site can cost on Monid, in dollars
//   GET ?id=ID           one audit with its report and pages. 200 { ok, audit }; 404 when there is none. Each report.headline finding has
//                        intended: { by, at } or null, from POST ?action=intended below
//   POST ?action=intended { domain, kind, intended }   marks a finding kind as intended for that domain, or clears it, so it holds for
//                        every audit of the domain. 200 { ok, kind, intended }; 400 an empty kind. Stored as an a_alerts row (kind audit-intended).
//   GET ?id=ID&md=1      the report as Markdown. 200 { ok, markdown, filename }
//   POST { domain, prompts? }   queues an audit. 201 { ok, audit }; 400 a domain that is not a public host name;
//                        409 neither MONID_API_KEY nor FIRECRAWL_API_KEY set, or that domain or three audits already waiting
//   POST ?action=run     Run now: one batch of the audit job under the cron's lease. 200 { ok, more, note }; 409 already running
//   503 before the database migration
//
// The audit job (continuous, on with MONID_API_KEY or FIRECRAWL_API_KEY) works through the oldest waiting audit in steps, keeping its
// place in a_audits.result, step and progress, and says more until the audit is done:
//   signals     robots.txt, llms.txt and the sitemap
//   crawl       Firecrawl map, then each page (CONCURRENCY at a time, up to 150) rendered by Firecrawl and fetched
//               plain, graded, and stored in a_audit_pages; a run starts no page in its last 45 seconds
//   pillars     page pillar averages and the findings, collapsed by kind
//   pagespeed   mobile PageSpeed for the first 10 graded pages (or the home page)
//   visibility  the prompts on each engine through Monid, under the monthly Monid cap
//   report      the score: a weighted average over the pillars that have a number
// A step that throws is tried once more on the next run, then its error goes into the report and the audit carries on,
// so a failed crawl still ends with a report on what could be measured.
import { aiBatch, aiStart, parsePrompts, suggestFromHome, summarizeAi, SUGGEST_ENGINE, type AiState, type AiVisibility } from './audit-ai.ts';
import { gradePage, gradeSiteSignals, hostOf, letter, normalDomain, origin, PAGE_PILLAR_LABEL, PAGE_PILLARS, rawFetch,
  type Finding, type PagePillar, type Severity, type SiteSignals } from './audit-checks.ts';
import { isFileUrl, isHtmlPage, map, MONID_MAP_MICRO, MONID_PAGE_MICRO, scrape, type FcPage } from './firecrawl.ts';
import { registerJob, runJobNow, type Job, type JobContext } from './jobs.ts';
import { configured, route as routeOf } from './keys.ts';
import { DEFAULT_ENGINES, engineOf } from './monid.ts';
import { PAGESPEED_TIMEOUT_MS, run as pagespeed } from './pagespeed.ts';
import { capMicro, PREVIEW_HOST, readSettings, siteName as siteNameOf, siteNotSet } from './prompts.ts';
import { reserve, settle, spent } from './spend.ts';
import { db, guard, hit, json, nowOf, sameOrigin, sessionEmail, signedOut, text, type Env, type Query, type Row } from './shared.ts';

/** Bumped to 2 when the performance pillar joined the rubric; a v1 and a v2 score answer slightly different questions. */
export const AUDIT_FORMULA_VERSION = 2;
/** Pages read at once. Gentle on the audited site. */
export const CONCURRENCY = 4;
export const PAGE_LIMIT = 150;
export const PSI_PAGES = 10;
const PSI_PARALLEL = 2;
const PAGE_START_MS = 45_000;
const STEP_MIN_MS = 20_000;
const MAX_WAITING = 3;
const STALE_DAYS = 3;
const MAX_LISTED_PAGES = 40;
const DAY = 86_400_000;

export const SITE_PILLARS = ['aiAccess', 'aiVisibility', 'renderability', 'structuredData', 'answerability', 'performance', 'eeat', 'technical'] as const;
export type SitePillar = (typeof SITE_PILLARS)[number];
export const SITE_PILLAR_LABEL: Record<SitePillar, string> = {
  aiAccess: 'AI crawler access', aiVisibility: 'AI visibility', renderability: 'Machine readability', structuredData: 'Structured data',
  answerability: 'Answerability', performance: 'Speed', eeat: 'Trust signals', technical: 'Technical'
};
/** Access and visibility weigh most: they are the two a conventional SEO audit cannot see. */
export const SITE_WEIGHTS: Record<SitePillar, number> = { aiAccess: 18, aiVisibility: 18, renderability: 16, structuredData: 13, answerability: 13, performance: 12, eeat: 5, technical: 5 };

/** Weighted average over the pillars that have a number; a pillar not measured is left out, never counted as 0. */
export function rollup(scores: Partial<Record<SitePillar, number | null>>): number {
  let total = 0, weight = 0;
  for (const p of SITE_PILLARS) { const v = scores[p]; if (typeof v !== 'number') continue; total += v * SITE_WEIGHTS[p]; weight += SITE_WEIGHTS[p]; }
  return weight === 0 ? 0 : Math.round(total / weight);
}

export type AuditKind = 'site' | 'competitor' | 'other';
export interface HeadlineFinding extends Finding { pageCount: number; pages: Array<{ url: string; note?: string }>; truncated: boolean }
interface Result {
  v: number; kind: AuditKind; label: string; name: string; names: string[]; country: string;
  tries: Record<string, number>; errors: Record<string, string>;
  signals?: SiteSignals;
  crawl?: { urls: string[]; next: number; graded: number; failed: number; lastError: string | null };
  pages?: { averages: Partial<Record<PagePillar, number>>; count: number; headline: HeadlineFinding[] };
  psi?: { urls: string[]; next: number; scores: Record<string, number | null>; errors: string[] };
  ai: AiState;
  report?: Report;
}
export interface Report {
  score: number; grade: string; formulaVersion: number;
  pillars: Array<{ id: SitePillar; label: string; weight: number; score: number | null }>;
  headline: HeadlineFinding[]; signals: SiteSignals | null; ai: AiVisibility;
  pagesGraded: number; pagesFailed: number; discovered: number; speedMeasured: number;
  notes: string[]; costMicro: number;
}

const STEPS = ['signals', 'crawl', 'pillars', 'pagespeed', 'visibility', 'report'] as const;
type Step = (typeof STEPS)[number];
const STEP_NAME: Record<Step, string> = { signals: 'site signals', crawl: 'crawl', pillars: 'page grading', pagespeed: 'PageSpeed', visibility: 'AI visibility', report: 'report' };

const parse = (v: unknown): Result => (typeof v === 'string' ? JSON.parse(v) : v) as Result;
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const msgOf = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, 300);
const depthOf = (url: string) => { try { const p = new URL(url).pathname.replace(/^\/|\/$/g, ''); return p ? p.split('/').length : 0; } catch { return 0; } };
const SKIP = /\/wp-json\/|\/feed\/?$|\/cdn-cgi\//i;

/** The URLs to grade: same host only, no assets, home page first, then shallowest first. */
export function pagesToGrade(urls: string[], domain: string, limit = PAGE_LIMIT): string[] {
  const root = origin(domain);
  const unique = [...new Set(urls.filter(u => hostOf(u) === domain && !isFileUrl(u) && !SKIP.test(u) && u.length <= 500).map(u => u.replace(/#.*$/, '').replace(/\/$/, '') || u))];
  unique.sort((a, b) => depthOf(a) - depthOf(b) || a.length - b.length || a.localeCompare(b));
  return (unique.some(u => hostOf(u) === domain && depthOf(u) === 0) ? unique : [root, ...unique]).slice(0, limit);
}

function stepLabel(step: string | null, r: Result | null, status: string): string {
  if (status === 'queued') return 'Waiting to start';
  if (status === 'done') return 'Done';
  if (status === 'failed') return 'Stopped';
  switch (step) {
    case 'crawl': return r?.crawl ? `Reading pages, ${r.crawl.next} of ${r.crawl.urls.length}` : 'Finding the site\'s pages';
    case 'pillars': return 'Grading pages';
    case 'pagespeed': return r?.psi ? `Measuring page speed, ${r.psi.next} of ${r.psi.urls.length}` : 'Measuring page speed';
    case 'visibility': return r ? `Asking AI engines, ${r.ai.results.length} of ${r.ai.prompts.length * r.ai.engines.length} answers` : 'Asking AI engines';
    case 'report': return 'Writing the report';
    default: return 'Reading robots.txt, llms.txt and the sitemap';
  }
}
function progressOf(step: Step, r: Result): number {
  const part = (a: number, b: number) => (b ? a / b : 1);
  switch (step) {
    case 'signals': return 2;
    case 'crawl': return 5 + Math.round(65 * (r.crawl ? part(r.crawl.next, r.crawl.urls.length) : 0));
    case 'pillars': return 71;
    case 'pagespeed': return 72 + Math.round(8 * (r.psi ? part(r.psi.next, r.psi.urls.length) : 0));
    case 'visibility': return 80 + Math.round(17 * part(r.ai.results.length, r.ai.prompts.length * r.ai.engines.length));
    default: return 98;
  }
}

// ---------- The steps ----------

interface Run { q: Query; env: Env; deadline: number; id: number; domain: string; r: Result; cost: number }
const left = (x: Run) => x.deadline - Date.now();

async function stepSignals(x: Run): Promise<boolean> {
  x.r.signals = await gradeSiteSignals(x.env, x.domain);
  return true;
}

async function stepCrawl(x: Run): Promise<boolean> {
  const { q, env, r } = x;
  if (!r.crawl) {
    const m = await map(env, origin(x.domain) + '/', { limit: PAGE_LIMIT });
    if (!m.ok) throw new Error(`The site's pages could not be listed: ${m.error}`);
    r.crawl = { urls: pagesToGrade(m.urls, x.domain), next: 0, graded: 0, failed: 0, lastError: null };
  }
  const c = r.crawl;
  // A page already stored (a run that stopped mid batch) is not read again.
  const have = new Set((await q(`SELECT url FROM a_audit_pages WHERE audit_id = $1::bigint`, [x.id])).map(row => String(row.url)));
  const worker = async () => {
    while (c.next < c.urls.length) {
      if (left(x) < PAGE_START_MS) return;
      const url = c.urls[c.next++]!;
      if (have.has(url)) continue;
      const s = await scrape(env, url, { timeoutMs: Math.max(10_000, Math.min(60_000, left(x) - 15_000)) });
      if (!s.ok) { c.failed++; c.lastError = s.error; continue; }
      // A sitemap or a file with no telling address: there is nothing on it to grade.
      if (!isHtmlPage(s.page)) continue;
      const raw = await rawFetch(env, url);
      const g = gradePage(s.page, raw);
      const pillars = { scores: g.pillars, title: s.page.title.slice(0, 200), status: s.page.status, words: g.wordCount, schema: g.schemaTypes.slice(0, 12).map(t => t.slice(0, 60)),
        js: g.rendersWithoutJs, findings: g.findings.slice(0, 30).map(f => [f.kind, f.severity, f.message.slice(0, 300)]) };
      await q(`INSERT INTO a_audit_pages (audit_id, url, pillars, score) VALUES ($1::bigint, $2::text, $3::jsonb, $4::int)`, [x.id, url, JSON.stringify(pillars), g.score]);
      have.add(url); c.graded++;
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (c.next < c.urls.length) return false;
  if (!c.graded) throw new Error(`None of the ${c.urls.length} pages could be read${c.lastError ? `: ${c.lastError}` : ''}. The site may be blocking automated requests.`);
  return true;
}

async function stepPillars(x: Run): Promise<boolean> {
  const rows = await x.q(`SELECT url, pillars, score FROM a_audit_pages WHERE audit_id = $1::bigint ORDER BY id`, [x.id]);
  const pages = rows.map(row => ({ url: String(row.url), p: (typeof row.pillars === 'string' ? JSON.parse(row.pillars) : row.pillars) as { scores: Record<PagePillar, number>; findings: Array<[string, Severity, string]> } }));
  const averages: Partial<Record<PagePillar, number>> = {};
  if (pages.length) for (const k of PAGE_PILLARS) averages[k] = Math.round(pages.reduce((s, pg) => s + Number(pg.p.scores?.[k] || 0), 0) / pages.length);
  const byKind = new Map<string, { f: Finding; count: number; pages: Array<{ url: string; note?: string }> }>();
  for (const pg of pages) for (const [kind, severity, message] of pg.p.findings || []) {
    const e = byKind.get(kind);
    if (e) { e.count++; if (e.pages.length < MAX_LISTED_PAGES) e.pages.push({ url: pg.url, note: message }); }
    else byKind.set(kind, { f: { kind, severity, message }, count: 1, pages: [{ url: pg.url, note: message }] });
  }
  // The count is always stated, so one page's finding never reads as the whole site.
  const headline = [...byKind.values()].map(({ f, count, pages: ps }) => ({ ...f, message: `${count} page${count === 1 ? '' : 's'}: ${f.message}`, pageCount: count, pages: ps, truncated: count > ps.length }));
  x.r.pages = { averages, count: pages.length, headline };
  return true;
}

async function stepPagespeed(x: Run): Promise<boolean> {
  const { q, env, r } = x;
  if (!r.psi) {
    const graded = (await q(`SELECT url FROM a_audit_pages WHERE audit_id = $1::bigint ORDER BY id`, [x.id])).map(row => String(row.url));
    const urls = graded.sort((a, b) => depthOf(a) - depthOf(b) || a.length - b.length).slice(0, PSI_PAGES);
    r.psi = { urls: urls.length ? urls : [origin(x.domain) + '/'], next: 0, scores: {}, errors: [] };
  }
  const ps = r.psi;
  const worker = async () => {
    while (ps.next < ps.urls.length) {
      if (left(x) < PAGESPEED_TIMEOUT_MS + 5000) return;
      const url = ps.urls[ps.next++]!;
      const v = await pagespeed(env, url, 'mobile', { timeoutMs: Math.min(PAGESPEED_TIMEOUT_MS, left(x) - 2000) });
      ps.scores[url] = v.ok ? v.vitals.performance : null;
      if (!v.ok && ps.errors.length < 5 && !ps.errors.includes(v.error)) ps.errors.push(v.error);
    }
  };
  await Promise.all(Array.from({ length: PSI_PARALLEL }, worker));
  return ps.next >= ps.urls.length;
}

async function stepVisibility(x: Run): Promise<boolean> {
  return aiBatch(x.q, x.env, x.r.ai, { domain: x.domain, names: x.r.names, country: x.r.country }, x.deadline, micro => { x.cost += micro; });
}

const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

function compose(x: Run, costMicro: number): Report {
  const r = x.r, ai = summarizeAi(r.ai, x.domain, r.name);
  const speeds = Object.values(r.psi?.scores || {}).filter((v): v is number => typeof v === 'number');
  const avg = r.pages?.averages || {};
  const scores: Partial<Record<SitePillar, number | null>> = {
    aiAccess: r.signals ? r.signals.score : null, aiVisibility: ai.score,
    renderability: avg.renderability ?? null, structuredData: avg.structuredData ?? null, answerability: avg.answerability ?? null,
    performance: speeds.length ? Math.round(speeds.reduce((a, b) => a + b, 0) / speeds.length) : null,
    eeat: avg.eeat ?? null, technical: avg.technical ?? null
  };
  const notes: string[] = [], site: Finding[] = [];
  for (const step of STEPS) if (r.errors[step]) {
    const what = step === 'crawl' ? ' Page pillars are left out of the score.' : step === 'signals' ? ' AI crawler access is left out of the score.' : '';
    notes.push(`The ${STEP_NAME[step]} step failed: ${r.errors[step]!.replace(/\.$/, '')}.${what}`);
  }
  if (r.crawl && r.crawl.failed) notes.push(`${r.crawl.failed} of ${r.crawl.urls.length} pages could not be read and are not graded.`);
  if (r.psi && !speeds.length) site.push({ kind: 'no-pagespeed', severity: 'low', message: `No page returned a PageSpeed score${r.psi.errors[0] ? ` (${r.psi.errors[0].replace(/\.$/, '')})` : ''}. Speed is left out of the score.` });
  const headline: HeadlineFinding[] = [...ai.findings, ...(r.signals?.findings || []), ...site].map((f): HeadlineFinding => ({ ...f, pageCount: 0, pages: [], truncated: false }))
    .concat(r.pages?.headline || [])
    .sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.pageCount - a.pageCount)
    .slice(0, 12);
  const score = rollup(scores);
  return {
    score, grade: letter(score), formulaVersion: AUDIT_FORMULA_VERSION,
    pillars: SITE_PILLARS.map(id => ({ id, label: SITE_PILLAR_LABEL[id], weight: SITE_WEIGHTS[id], score: typeof scores[id] === 'number' ? scores[id] as number : null })),
    headline, signals: r.signals || null, ai,
    pagesGraded: r.pages?.count ?? 0, pagesFailed: r.crawl?.failed ?? 0, discovered: r.crawl?.urls.length ?? 0, speedMeasured: speeds.length,
    notes, costMicro
  };
}

const RUN_STEP: Record<Exclude<Step, 'report'>, (x: Run) => Promise<boolean>> = { signals: stepSignals, crawl: stepCrawl, pillars: stepPillars, pagespeed: stepPagespeed, visibility: stepVisibility };

async function save(x: Run, status: string, step: string, extra: { error?: string | null; finished?: boolean } = {}): Promise<void> {
  const progress = status === 'done' ? 100 : progressOf(step as Step, x.r);
  await x.q(
    `UPDATE a_audits SET status = $2::text, step = $3::text, progress = $4::int, result = $5::jsonb, cost_micro = cost_micro + $6::bigint,
       error = $7::text, finished_at = CASE WHEN $8::bool THEN $9::timestamptz ELSE finished_at END WHERE id = $1::bigint`,
    [x.id, status, step, progress, JSON.stringify(x.r), x.cost, extra.error ?? null, !!extra.finished, nowOf(x.env).toISOString()]
  );
  x.cost = 0;
}

/** Runs one audit's steps until it is done or the run is short of time. True when the audit is finished. */
async function advance(ctx: JobContext, row: Row): Promise<boolean> {
  const x: Run = { q: ctx.q, env: ctx.env, deadline: ctx.deadline, id: Number(row.id), domain: String(row.domain), r: parse(row.result), cost: 0 };
  let step = (STEPS as readonly string[]).includes(String(row.step)) ? row.step as Step : 'signals';
  if (row.status === 'queued') await save(x, 'running', step);
  for (;;) {
    if (step === 'report') {
      const stored = Number((await x.q(`SELECT cost_micro FROM a_audits WHERE id = $1::bigint`, [x.id]))[0]?.cost_micro ?? 0);
      const report = compose(x, stored + x.cost);
      if (!report.pillars.some(p => p.score !== null)) {
        await save(x, 'failed', step, { error: 'Nothing could be measured. The site may be unreachable, or blocking automated requests.', finished: true });
        return true;
      }
      x.r.report = report;
      await save(x, 'done', 'report', { finished: true });
      return true;
    }
    if (left(x) < STEP_MIN_MS) { await save(x, 'running', step); return false; }
    let done = false;
    try { done = await RUN_STEP[step](x); }
    catch (err) {
      x.r.tries[step] = (x.r.tries[step] || 0) + 1;
      if (x.r.tries[step]! < 2) { await save(x, 'running', step); return false; }
      x.r.errors[step] = msgOf(err);
      done = true;
    }
    if (!done) { await save(x, 'running', step); return false; }
    step = STEPS[STEPS.indexOf(step) + 1]!;
    await save(x, 'running', step);
  }
}

async function runAudits(ctx: JobContext): Promise<{ more: boolean; note: string }> {
  const { q, env } = ctx, now = nowOf(env);
  await q(`UPDATE a_audits SET status = 'failed', error = 'It stopped before finishing. Run it again.', finished_at = $1::timestamptz
           WHERE status IN ('queued', 'running') AND created_at < $2::timestamptz`, [now.toISOString(), new Date(now.getTime() - STALE_DAYS * DAY).toISOString()]);
  let note = 'No audit is waiting.';
  for (;;) {
    const row = (await q(`SELECT id, domain, status, step, result, cost_micro FROM a_audits WHERE status IN ('queued', 'running') ORDER BY id LIMIT 1`, []))[0];
    if (!row) return { more: false, note };
    const finished = await advance(ctx, row);
    const after = (await q(`SELECT step, status, result FROM a_audits WHERE id = $1::bigint`, [row.id]))[0];
    note = `Audit ${String(row.id)} of ${String(row.domain)}: ${stepLabel(after ? String(after.step) : null, after ? parse(after.result) : null, String(after?.status || ''))}.`;
    if (!finished) return { more: true, note };
    if (ctx.deadline - Date.now() < 60_000) {
      const waiting = Number((await q(`SELECT count(*)::int AS n FROM a_audits WHERE status IN ('queued', 'running')`, []))[0]?.n ?? 0);
      return { more: waiting > 0, note };
    }
  }
}

export const auditJob: Job = { id: 'audit', every: 'continuous', enabled: env => configured(env, 'firecrawl'), run: runAudits };
registerJob(auditJob);

// ---------- Creating and reading ----------

type Out<T> = { ok: true; value: T } | { ok: false; status: number; message: string; field?: string };

/** Queues an audit. Also for agents (create_audit). by is who asked. */
export async function createAudit(q: Query, env: Env, request: Request, input: { domain: unknown; prompts?: unknown; by: string }): Promise<Out<AuditSummary>> {
  const domain = normalDomain(input.domain);
  if (!domain) return { ok: false, status: 400, message: 'Enter a public domain, for example example.com.', field: 'domain' };
  if (!configured(env, 'firecrawl')) return { ok: false, status: 409, message: 'Add MONID_API_KEY in the hosting settings first, or FIRECRAWL_API_KEY to read pages on your own Firecrawl account.' };
  let prompts: string[] | null = null;
  if (input.prompts !== undefined && input.prompts !== null) {
    if (typeof input.prompts !== 'string' && !(Array.isArray(input.prompts) && input.prompts.every(p => typeof p === 'string'))) return { ok: false, status: 400, message: 'List the prompts as text, one per line.', field: 'prompts' };
    prompts = parsePrompts(Array.isArray(input.prompts) ? input.prompts.join('\n') : input.prompts);
  }
  const waiting = await q(`SELECT domain FROM a_audits WHERE status IN ('queued', 'running')`, []);
  if (waiting.some(w => w.domain === domain)) return { ok: false, status: 409, message: 'An audit of that domain is already running. It shows below.', field: 'domain' };
  if (waiting.length >= MAX_WAITING) return { ok: false, status: 409, message: `${MAX_WAITING} audits are already waiting. Start this one when one of them is done.` };
  if (await hit(q, 'audit-create', 3_600_000, nowOf(env)) > 20) return { ok: false, status: 429, message: 'Twenty audits were started in the last hour. Try again later.' };
  const s = await readSettings(q, env, request);
  // Auditing a preview address, or Your site while it is still only the address the dashboard was opened on, pays to
  // read the wrong site: refused before anything is queued.
  if (PREVIEW_HOST.test(domain)) return { ok: false, status: 400, message: `${domain} is a preview address. Audit the domain you track instead.`, field: 'domain' };
  if (domain === s.domain && siteNotSet(s, 'audited')) return { ok: false, status: 409, message: siteNotSet(s, 'audited')!, field: 'domain' };
  const comp = (await q(`SELECT domain, name, aliases FROM a_competitors WHERE domain = $1::text OR domain = $2::text`, [domain, 'www.' + domain]))[0];
  const kind: AuditKind = domain === s.domain ? 'site' : comp ? 'competitor' : 'other';
  const ownName = siteNameOf(env, s) || '';
  const names = kind === 'site' ? [ownName, ...s.brands, domain] : kind === 'competitor' ? [String(comp!.name), ...((comp!.aliases as string[]) || []), domain] : [domain];
  const label = kind === 'site' ? 'This site' : kind === 'competitor' ? String(comp!.name) : 'Other site';
  const name = kind === 'site' ? (ownName || domain) : kind === 'competitor' ? String(comp!.name) : domain;
  if (!prompts) prompts = (await q(`SELECT text FROM a_prompts WHERE active AND deleted_at IS NULL ORDER BY created_at, id LIMIT 30`, [])).map(r => String(r.text));
  const result: Result = { v: AUDIT_FORMULA_VERSION, kind, label, name, names: [...new Set(names.map(n => n.trim()).filter(n => n.length >= 2))].slice(0, 10),
    country: s.country, tries: {}, errors: {}, ai: aiStart(prompts, DEFAULT_ENGINES) };
  const row = (await q(
    `INSERT INTO a_audits (domain, status, step, progress, result, created_by, created_at) VALUES ($1::text, 'queued', 'signals', 0, $2::jsonb, $3::text, $4::timestamptz)
     RETURNING id, domain, status, step, progress, result, cost_micro, created_by, created_at, finished_at, error`,
    [domain, JSON.stringify(result), input.by, nowOf(env).toISOString()]
  ))[0]!;
  return { ok: true, value: summaryOf(row) };
}

export interface AuditSummary {
  id: number; domain: string; kind: AuditKind; label: string; status: string; step: string; progress: number;
  score: number | null; grade: string | null; createdAt: string | null; createdBy: string; finishedAt: string | null; error: string | null; cost: number;
}
function summaryOf(row: Row): AuditSummary {
  const r = row.result ? parse(row.result) : null, status = String(row.status);
  return { id: Number(row.id), domain: String(row.domain), kind: r?.kind || 'other', label: r?.label || 'Other site', status, step: stepLabel(row.step ? String(row.step) : null, r, status),
    progress: Number(row.progress || 0), score: r?.report ? r.report.score : null, grade: r?.report ? r.report.grade : null, createdAt: iso(row.created_at), createdBy: String(row.created_by || ''),
    finishedAt: iso(row.finished_at), error: row.error ? String(row.error) : null, cost: Number(row.cost_micro || 0) / 1e6 };
}

/**
 * The most one audit of Your site can cost on Monid, in dollars: the page list, up to PAGE_LIMIT page reads (when pages are
 * read through Monid), and every target prompt (up to 25) on each default engine at its price times its tries.
 */
export function auditMost(env: Env, prompts: number): number {
  const reads = routeOf(env, 'firecrawl') === 'monid' ? MONID_MAP_MICRO + PAGE_LIMIT * MONID_PAGE_MICRO : 0;
  const visibility = prompts * DEFAULT_ENGINES.reduce((a, e) => { const x = engineOf(e); return a + (x ? x.priceMicro * x.tries : 0); }, 0);
  return Math.round((reads + visibility) / 100) / 1e4;
}

/** The audits, newest first, and what the form needs. Also for agents (list_audits). */
export async function listAudits(q: Query, env: Env, request: Request) {
  const [s, rows, comps, prompts, monid] = await Promise.all([
    readSettings(q, env, request),
    q(`SELECT id, domain, status, step, progress, result, cost_micro, created_by, created_at, finished_at, error FROM a_audits ORDER BY id DESC LIMIT 50`, []),
    q(`SELECT domain, name FROM a_competitors ORDER BY name, domain LIMIT 50`, []),
    q(`SELECT count(*)::int AS n FROM a_prompts WHERE active AND deleted_at IS NULL`, []),
    spent(q, env, 'monid')
  ]);
  return {
    ok: true as const,
    configured: { firecrawl: configured(env, 'firecrawl'), monid: configured(env, 'monid') },
    site: { domain: s.domain },
    competitors: comps.map(c => ({ domain: String(c.domain).replace(/^www\./, ''), name: String(c.name) })),
    prompts: Math.min(Number(prompts[0]?.n ?? 0), 25),
    engines: DEFAULT_ENGINES.map(e => engineOf(e)?.label || e),
    spend: { month: monid.micro / 1e6, cap: capMicro(env) / 1e6 },
    estimate: { most: auditMost(env, Math.min(Number(prompts[0]?.n ?? 0), 25)) },
    audits: rows.map(summaryOf)
  };
}

export interface AuditPage { url: string; title: string; status: number | null; score: number; grade: string; scores: Partial<Record<PagePillar, number>>; words: number; js: boolean | null; speed: number | null }
export type AuditDetail = AuditSummary & { report: Report | null; pages: AuditPage[]; pillarLabels: Record<string, string> };

/** One audit with its report and pages, or null. Also for agents (get_audit). */
export async function getAudit(q: Query, id: number): Promise<AuditDetail | null> {
  const row = (await q(`SELECT id, domain, status, step, progress, result, cost_micro, created_by, created_at, finished_at, error FROM a_audits WHERE id = $1::bigint`, [id]))[0];
  if (!row) return null;
  const r = parse(row.result), pages = await q(`SELECT url, pillars, score FROM a_audit_pages WHERE audit_id = $1::bigint ORDER BY score, url LIMIT 200`, [id]);
  return { ...summaryOf(row), report: r?.report || null, pillarLabels: { ...PAGE_PILLAR_LABEL },
    pages: pages.map(p => {
      const d = (typeof p.pillars === 'string' ? JSON.parse(p.pillars) : p.pillars) as Record<string, unknown>;
      const sp = r?.psi?.scores?.[String(p.url)];
      return { url: String(p.url), title: String(d.title || ''), status: d.status == null ? null : Number(d.status), score: Number(p.score), grade: letter(Number(p.score)),
        scores: (d.scores || {}) as Partial<Record<PagePillar, number>>, words: Number(d.words || 0), js: d.js == null ? null : !!d.js, speed: typeof sp === 'number' ? sp : null };
    }) };
}

/** Prompts proposed from a domain's home page, through one Monid call. Suggestions only. Also for agents (suggest_audit_prompts). */
export async function suggestAuditPrompts(q: Query, env: Env, request: Request, rawDomain: unknown) {
  const { prompts, understanding, locality, error } = await suggestFromSite(q, env, request, rawDomain);
  return { prompts, understanding, locality, error };
}

// The pages a business puts in front of buyers: what it sells and where. A link from the home page whose path says so is
// read for Suggest prompts, ahead of the rest.
const KEY_PATH = /(service|product|solution|what-we-do|offer|pricing|industr|location|area|about|work|portfolio|case)/i;

/** Up to n pages the home page links to on its own site, one or two levels down, the ones that look like a business's key pages first. */
export function keyPages(home: FcPage, domain: string, n: number): string[] {
  const abs = (l: string) => { try { return new URL(l, home.url).href.replace(/#.*$/, '').replace(/\?.*$/, ''); } catch { return ''; } };
  const own = [...new Set(home.links.map(abs))].filter(u => /^https?:\/\//.test(u) && hostOf(u) === domain && !SKIP.test(u) && u.length <= 500)
    .map(u => u.replace(/\/$/, '')).filter(u => { const d = depthOf(u); return d >= 1 && d <= 2; });
  const unique = [...new Set(own)];
  const rank = (u: string) => (KEY_PATH.test(new URL(u).pathname) ? 0 : 1) * 10 + depthOf(u);
  return unique.sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b)).slice(0, Math.max(0, n));
}

/**
 * The suggester behind the AI audit's prompt suggestions and Suggest prompts on Target prompts: reads the home page
 * (through Monid unless FIRECRAWL_API_KEY is set), and with morePages up to that many key pages it links to, then asks
 * one AI engine for count prompts (suggestFromHome). A key page that cannot be read is left out. pages is how many pages
 * were read in all.
 */
export async function suggestFromSite(q: Query, env: Env, request: Request, rawDomain: unknown, opts: { count?: number; morePages?: number } = {}) {
  const none = (error: string) => ({ prompts: [] as string[], understanding: null as string | null, locality: '', error, pages: 0 });
  const domain = normalDomain(rawDomain);
  if (!domain) return none('Enter a public domain, for example example.com.');
  if (!configured(env, 'firecrawl')) return none('Add MONID_API_KEY (or FIRECRAWL_API_KEY) to read the home page.');
  if (!String(env.MONID_API_KEY || '').trim()) return none('Add MONID_API_KEY to suggest prompts.');
  // The answer's hold is taken first, in one statement against the shared cap, so requests that cannot be answered are
  // refused before they pay for any page read. The page reads then hold their own price as they run (via-monid.ts).
  const engine = engineOf(SUGGEST_ENGINE)!;
  const hold = await reserve(q, env, 'monid', 1, engine.priceMicro * engine.tries);
  if (!hold) return none('The monthly Monid cap (ANALYTICS_MONID_MONTHLY_CAP) is reached, so no prompts were suggested.');
  const home = await scrape(env, origin(domain) + '/');
  if (!home.ok || !home.page.markdown.trim()) {
    await settle(q, hold, 0, 0);
    return none('The home page could not be read, so there is nothing to base suggestions on.');
  }
  const urls = keyPages(home.page, domain, opts.morePages ?? 0);
  const more = (await Promise.all(urls.map(u => scrape(env, u, { timeoutMs: 30_000, formats: ['markdown'] })))).flatMap(r => (r.ok && r.page.markdown.trim() ? [r.page] : []));
  const s = await suggestFromHome(q, env, home.page, (await readSettings(q, env, request)).country, { count: opts.count, more, hold });
  return { ...s, pages: 1 + more.length };
}

// ---------- The report as Markdown ----------

const mdText = (s: unknown) => String(s ?? '').replace(/[<>]/g, ch => (ch === '<' ? '&lt;' : '&gt;')).replace(/\s+/g, ' ').trim();
const mdCell = (s: unknown) => mdText(s).replace(/\|/g, '\\|');
const pct = (n: number | null) => (n == null ? 'Not measured' : `${Math.round(n * 100)}%`);
const SEV_WORD: Record<Severity, string> = { high: 'High', medium: 'Medium', low: 'Low' };

export function auditMarkdown(a: AuditDetail): string {
  const R = a.report, out: string[] = [];
  const when = a.finishedAt ? new Date(a.finishedAt).toISOString().slice(0, 10) : '';
  out.push(`# AI audit: ${mdText(a.domain)}`, '', `${mdText(a.label)}. Audited ${when}. Formula version ${AUDIT_FORMULA_VERSION}.`, '');
  if (!R) { out.push(a.error ? `This audit stopped: ${mdText(a.error)}` : 'This audit is not finished yet.'); return out.join('\n') + '\n'; }
  out.push(`**Overall score: ${R.score} of 100 (${R.grade})**`, '', `${R.pagesGraded} pages graded${R.pagesFailed ? `, ${R.pagesFailed} could not be read` : ''}. A pillar that could not be measured is left out of the score, not counted as zero.`, '');
  out.push('## Pillars', '', '| Pillar | Score | Weight |', '| --- | --- | --- |');
  for (const p of R.pillars) out.push(`| ${p.label} | ${p.score == null ? 'Not measured' : p.score} | ${p.weight} |`);
  out.push('', '## Top findings', '');
  if (!R.headline.length) out.push('Nothing to fix was found.');
  for (const f of R.headline) {
    out.push(`- **${SEV_WORD[f.severity]}.** ${mdText(f.message)}`);
    for (const pg of f.pages.slice(0, 10)) out.push(`  - ${mdText(pg.url)}`);
    if (f.pages.length > 10 || f.truncated) out.push(`  - and ${f.pageCount - Math.min(10, f.pages.length)} more`);
  }
  const ai = R.ai;
  out.push('', '## AI visibility', '');
  if (!ai.ran) out.push(mdText(ai.skipped || 'Not measured.'));
  else {
    out.push(`Named in ${pct(ai.mentionRate)} and cited in ${pct(ai.citationRate)} of ${ai.answered} answers. ${ai.failed ? `${ai.failed} calls failed and are left out.` : ''}`.trim(), '');
    out.push('| Engine | Answered | Failed | Named | Cited |', '| --- | --- | --- | --- | --- |');
    for (const b of ai.byEngine) out.push(`| ${mdCell(b.label)} | ${b.answered} | ${b.failed} | ${pct(b.answered ? b.mentionRate : null)} | ${pct(b.answered ? b.citationRate : null)} |`);
    if (ai.topCompetitors.length) out.push('', `Cited instead: ${ai.topCompetitors.map(c => `${mdText(c.domain)} (${c.times})`).join(', ')}.`);
    const notes = ai.findings.filter(f => ['ai-check-capped', 'partial-ai-check', 'prompts-over-limit'].includes(f.kind));
    if (notes.length) out.push('', ...notes.map(f => `- ${mdText(f.message)}`));
    out.push('', '### Transcripts');
    for (const p of ai.prompts) {
      out.push('', `#### ${mdText(p.prompt)}`, '', `**${mdText(p.label)}:** ${!p.ok ? `No answer (${mdText(p.error)})` : `${p.citedOwnSite ? 'Cited' : 'Not cited'}, ${p.mentioned ? 'named' : 'not named'}`}`);
      if (p.ok && p.excerpt) out.push('', `> ${mdText(p.excerpt)}${p.excerptTruncated ? '...' : ''}`);
      if (p.ok && p.citedDomains.length) out.push('', `Sources: ${p.citedDomains.map(mdText).join(', ')}`);
    }
  }
  out.push('', '## Pages', '', `| Page | Score | ${PAGE_PILLARS.map(k => PAGE_PILLAR_LABEL[k]).join(' | ')} | Speed |`, `| --- | --- | ${PAGE_PILLARS.map(() => '---').join(' | ')} | --- |`);
  for (const pg of a.pages) out.push(`| ${mdCell(pg.url)} | ${pg.score} | ${PAGE_PILLARS.map(k => pg.scores[k] ?? '').join(' | ')} | ${pg.speed ?? ''} |`);
  if (R.notes.length) { out.push('', '## Notes', ''); for (const n of R.notes) out.push(`- ${mdText(n)}`); }
  return out.join('\n') + '\n';
}

// ---------- The route ----------

const refuse = (status: number, message: string, field?: string) => json({ ok: false, message, ...(field ? { field } : {}) }, status);
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
const RUN_MS = 120_000;

export async function audit(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    try {
      return await route(request, env);
    } catch (err) {
      if (NOT_MIGRATED(err)) return refuse(503, 'The AI audit needs the database migration. Run it (INSTALL.md step 3), then reload.');
      throw err;
    }
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const method = request.method, url = new URL(request.url), action = url.searchParams.get('action') || '';
  if (method !== 'GET' && method !== 'POST') return text('Use GET or POST.', 405, { allow: 'GET, POST' });
  if (method === 'POST' && !sameOrigin(request)) return refuse(403, 'Run audits from the dashboard page.');
  const email = await sessionEmail(request, env);
  if (!email) return signedOut();
  const q = db(env);
  if (method === 'GET') {
    const raw = url.searchParams.get('id');
    if (raw === null) return json(await listAudits(q, env, request));
    if (!/^\d{1,15}$/.test(raw)) return refuse(400, 'Say which audit, as ?id=.');
    const a = await getAudit(q, Number(raw));
    if (!a) return refuse(404, 'That audit no longer exists.');
    await markIntended(q, a);
    if (url.searchParams.get('md') === '1') return json({ ok: true, markdown: auditMarkdown(a), filename: `ai-audit-${a.domain}-${(a.finishedAt || a.createdAt || '').slice(0, 10)}.md` });
    return json({ ok: true, audit: a });
  }
  if (action === 'run') {
    if (!configured(env, 'firecrawl')) return refuse(409, 'Add MONID_API_KEY in the hosting settings first, or FIRECRAWL_API_KEY to read pages on your own Firecrawl account.');
    const r = await runJobNow(q, env, request, 'audit', RUN_MS);
    if (!r.ran) return refuse(409, /already running/i.test(String(r.note)) ? 'The audit is already running. This page updates as it goes.' : String(r.note));
    if (r.error) return json({ ok: false, message: `The audit run failed: ${r.error}` }, 502);
    return json({ ok: true, more: r.more, note: r.note });
  }
  if (action === 'intended') return intended(request, q, email, nowOf(env));
  if (action) return refuse(400, 'That is not an audit request.');
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return refuse(415, 'Send application/json.');
  const raw = await request.text();
  if (raw.length > 16_384) return refuse(413, 'That request is too large.');
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw) as Record<string, unknown>; } catch { return refuse(400, 'The request is not valid JSON.', 'domain'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse(400, 'Send the audit as a JSON object.', 'domain');
  const c = await createAudit(q, env, request, { domain: body.domain, prompts: body.prompts, by: email });
  return c.ok ? json({ ok: true, audit: c.value }, 201) : refuse(c.status, c.message, c.field);
}

const intendedId = (domain: string, kind: string) => `audit-intended:${domain}:${kind}`;
const domainKey = (s: string) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '');

/** Adds intended: { by, at } or null to each finding of an audit's report, from the rows marked for its domain. */
async function markIntended(q: Query, a: AuditDetail): Promise<void> {
  if (!a.report) return;
  const domain = domainKey(a.domain);
  const rows = await q(`SELECT identity, detail FROM a_alerts WHERE kind = 'audit-intended' AND starts_with(identity, $1::text)`, [intendedId(domain, '')]).catch(err => { if (NOT_MIGRATED(err)) return [] as Row[]; throw err; });
  const by = new Map(rows.map(r => [String(r.identity), (typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail) as { by?: string; at?: string }]));
  for (const f of a.report.headline) {
    const d = by.get(intendedId(domain, f.kind));
    (f as HeadlineFinding & { intended?: unknown }).intended = d ? { by: String(d.by || ''), at: String(d.at || '') } : null;
  }
}

async function intended(request: Request, q: Query, email: string, now: Date): Promise<Response> {
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return refuse(415, 'Send application/json.');
  const raw = await request.text();
  if (raw.length > 4096) return refuse(413, 'That request is too large.');
  let b: Record<string, unknown>;
  try { b = JSON.parse(raw) as Record<string, unknown>; } catch { return refuse(400, 'The request is not valid JSON.', 'kind'); }
  const kind = b && typeof b.kind === 'string' ? b.kind.trim().slice(0, 80) : '', domain = b && typeof b.domain === 'string' ? domainKey(b.domain).slice(0, 253) : '';
  if (!kind || /[:\s]/.test(kind)) return refuse(400, 'Say which finding, as kind.', 'kind');
  if (!domain) return refuse(400, 'Say which domain.', 'domain');
  if (typeof b.intended !== 'boolean') return refuse(400, 'intended must be true or false.', 'intended');
  if (b.intended) {
    const at = now.toISOString();
    await q(`INSERT INTO a_alerts (kind, identity, detected_at, detail) VALUES ('audit-intended', $1::text, $2::timestamptz, $3::jsonb)
             ON CONFLICT (identity) DO UPDATE SET detected_at = EXCLUDED.detected_at, detail = EXCLUDED.detail`, [intendedId(domain, kind), at, JSON.stringify({ by: email, at })]);
  } else await q(`DELETE FROM a_alerts WHERE identity = $1::text AND kind = 'audit-intended'`, [intendedId(domain, kind)]);
  return json({ ok: true, kind, intended: b.intended });
}

export default audit;
