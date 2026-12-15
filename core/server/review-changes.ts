// What the review board shows about a pull request: its commits and files from GitHub, cached per head commit, and what
// changed on one of its pages, worked out on Production by comparing the live page with the review site's page.
//   prLog          the commits and files at one head, cached (a_review_pr_log).
//   controlCookie  the core A/B test cookies that pin a page to its control, so a running test never reads as a change.
//   fetchPage      one page through the guarded fetch: 10 seconds, 2 MB, 3 redirects within the host or its bare and www
//                  forms, https kept, never into /admin or a path under it (the review gate sends a missing or old key to
//                  its sign-in there).
//   changesFor     the board panel's answer for a PR, and for one of its pages when a path is given. In this order: a
//                  Shipped card reads its last stored result; off Production nothing is compared; a PR not built at its
//                  head, or a review site with no confirmed build, is not_built; a stored result for (pr, path, head,
//                  build) is answered as is; else both pages are fetched and compared, and ready, new_page and no_change
//                  are stored. A page the PR adds (kind new) is new_page from the review page alone: the live page is not
//                  read, so a live "not found" page answered with 200 never reads as removed blocks. behind is worked out
//                  on every answer (behindNow), never read from the stored row.
// The review key cookie is made here, on the server, and goes only to the review site. It is never logged, answered or
// put in a sentence; error sentences name the site and the reason, never an address.
import { ConfigError, isProduction, type Env, type Query } from './shared.ts';
import { gh, GitHubError } from './github.ts';
import { reviewOrigin } from './auth.ts';
import { guardedFollow } from './guarded-fetch.ts';
import { keyOf, pathOf } from './page-map.ts';
import { blocksOf, compareBlocks, type Block, type Bullet } from './review-blocks.ts';
import { KEY_COOKIE, reviewKey } from './review-key.ts';
import { listBoard, type PrCard } from './review-queue.ts';
import {
  MAX_BULLETS, MAX_LISTED, readChanges, readLastChanges, readLog, saveChanges, saveLog,
  type ChangesKey, type Commit, type FileChange, type PageResult, type PrLog
} from './review-changes-store.ts';

export const PAGE_TIMEOUT_MS = 10_000;
export const PAGE_BYTES = 2_000_000;
export const PAGE_HOPS = 3;

/** The cached log for (pr, head), else GitHub's, saved. Null when GitHub settings are missing or GitHub fails; nothing is saved then. */
export async function prLog(q: Query, env: Env, pr: number, head: string, now: Date): Promise<PrLog | null> {
  const cached = await readLog(q, pr, head);
  if (cached) return cached;
  try {
    const g = gh(env);
    const [commits, files] = await Promise.all([g.prCommits(pr), g.prFiles(pr)]);
    const log: PrLog = { commits: commits.slice(0, MAX_LISTED), commitCount: commits.length, files: files.slice(0, MAX_LISTED), fileCount: files.length };
    await saveLog(q, pr, head, log, now);
    return log;
  } catch (err) {
    if (err instanceof ConfigError || err instanceof GitHubError) return null;
    throw err;
  }
}

// ---------- The page fetch ----------

// The edge middleware's own checks on a test id and a variant key (core/edge/ab-middleware.ts), so a cookie is only ever
// made of values it would accept.
const TEST_ID = /^[a-z0-9]{6,16}$/;
const VARIANT_KEY = /^[a-z0-9-]{1,20}$/;
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && ['42P01', '42703'].includes(String((err as { code?: string }).code));

/** `_4sa_ab_<id>=<control key>` for each running core A/B test on exactly this path (as the middleware matches it), joined
 * with "; ". Empty when there is none, or before the A/B tables exist. */
export async function controlCookie(q: Query, path: string): Promise<string> {
  let rows;
  try {
    rows = await q(`SELECT id, variants FROM a_ab_tests WHERE status = 'running' AND control_path = $1::text ORDER BY id`, [path]);
  } catch (err) {
    if (NOT_MIGRATED(err)) return '';
    throw err;
  }
  const out: string[] = [];
  for (const r of rows) {
    let variants: unknown = r.variants;
    if (typeof variants === 'string') { try { variants = JSON.parse(variants); } catch { variants = null; } }
    const key = Array.isArray(variants) ? (variants[0] as { key?: unknown } | undefined)?.key : undefined;
    const id = String(r.id);
    if (TEST_ID.test(id) && typeof key === 'string' && VARIANT_KEY.test(key)) out.push(`_4sa_ab_${id}=${key}`);
  }
  return out.join('; ');
}

export type FetchError = 'timeout' | 'too_big' | 'off_site' | 'sign_in' | 'failed';
/** url: the address the page was read from, after any redirects. Only with a 200. */
export type PageFetch = { status: number; html: string; url?: string } | { error: FetchError };

const siteOfHost = (host: string): string => host.toLowerCase().replace(/^www\./, '');
const isTimeout = (err: unknown): boolean => !!err && typeof err === 'object' && ['TimeoutError', 'AbortError'].includes(String((err as { name?: string }).name));

/** The body as text, or null once it passes PAGE_BYTES (by its declared length, else as it is read; the read is cancelled). */
async function readCapped(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get('content-length'));
  if (declared > PAGE_BYTES) { res.body?.cancel().catch(() => {}); return null; }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > PAGE_BYTES) {
      // Let go without waiting: a cancel can wait on a source that never answers.
      reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * One page for the compare. A redirect is followed only within the same host or between its bare and www forms, never
 * from https to http, and never into /admin (the review gate's sign-in), at most PAGE_HOPS of them. 200 answers the HTML;
 * any other status answers its status with no body read. timeoutMs covers the whole read, PAGE_TIMEOUT_MS when left out.
 * allow, when given, is asked about the first address and each redirect before it is requested; false refuses it.
 */
export async function fetchPage(env: Env, url: string, cookie: string, opts: { timeoutMs?: number; allow?: (url: URL) => boolean } = {}): Promise<PageFetch> {
  const headers: Record<string, string> = { 'user-agent': 'AnalyticsReviewCompare/1', accept: 'text/html' };
  if (cookie) headers.cookie = cookie;
  const refused: { why: FetchError | null } = { why: null };
  const follow = (from: URL, to: URL): boolean => {
    if (siteOfHost(to.hostname) !== siteOfHost(from.hostname) || (from.protocol === 'https:' && to.protocol !== 'https:')) {
      refused.why = 'off_site';
      return false;
    }
    if (to.pathname === '/admin' || to.pathname.startsWith('/admin/')) { refused.why = 'sign_in'; return false; }
    return opts.allow?.(to) ?? true;
  };
  try {
    if (opts.allow && !opts.allow(new URL(url))) return { error: 'failed' };
    const hit = await guardedFollow(env, url, { headers, signal: AbortSignal.timeout(opts.timeoutMs ?? PAGE_TIMEOUT_MS), maxHops: PAGE_HOPS, follow });
    if (!hit) return { error: refused.why ?? 'failed' };
    if (hit.res.status !== 200) { hit.res.body?.cancel().catch(() => {}); return { status: hit.res.status, html: '' }; }
    const html = await readCapped(hit.res);
    return html === null ? { error: 'too_big' } : { status: 200, html, url: hit.url };
  } catch (err) {
    return { error: isTimeout(err) ? 'timeout' : 'failed' };
  }
}

// ---------- The answer ----------

export interface ChangesAnswer {
  /** Left out when no path was asked for; null for a Shipped card with no stored result. */
  page?: PageResult | null;
  commits: Commit[] | null;
  commitCount: number;
  files: FileChange[] | null;
  fileCount: number;
  githubUrl: string;
}

type Site = 'live' | 'review';
const SITE_NAME: Record<Site, string> = { live: 'The live site', review: 'The review site' };
export const OFF_PRODUCTION = 'What changed is worked out on the live dashboard.';
const NO_REVIEW_SITE = "The review site's address is not set, or is not an https address.";
const TOO_MANY_BLOCKS = 'This page has too many blocks to compare.';
const TOO_MANY_CHANGES = 'This page has too many changes to compare.';

function fetchSentence(site: Site, why: FetchError): string {
  const name = SITE_NAME[site];
  switch (why) {
    case 'timeout': return `${name} did not answer within ${PAGE_TIMEOUT_MS / 1000} seconds.`;
    case 'too_big': return `${name} sent a page over ${PAGE_BYTES / 1_000_000} MB, too large to compare.`;
    case 'off_site': return `${name} sent this page to another address, so it was not compared.`;
    case 'sign_in': return `${name} sent this page to its sign-in, so it was not compared. Try again in a moment.`;
    default: return `${name} could not be reached for this page.`;
  }
}

const empty = (state: 'not_built' | 'error', message: string | null): PageResult =>
  ({ state, message, bullets: [], removed: 0, others: [], behind: false, comparedAt: null });

interface CardPage { path: string; kind: 'new' | 'changed' }

/** The card's own spelling of the page asked for, with its kind: one of its pages (any case, any trailing slash), or / on
 * a site-wide card (a changed page). Null for anything else, so nothing but a page of the card is ever fetched. */
function pageOfCard(card: PrCard, raw: string): CardPage | null {
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  const p = pathOf(raw);
  if (!p) return null;
  const hit = card.pages.find(x => keyOf(x.path) === keyOf(p));
  if (hit) return { path: hit.path, kind: hit.kind };
  return card.siteWide && p === '/' ? { path: '/', kind: 'changed' } : null;
}

/** Other PRs in the review build that change this page (an open row for the path with a built head), and every built
 * site-wide PR, lowest number first. Shipped and removed rows are not in the build. */
async function othersOf(q: Query, pr: number, path: string): Promise<number[]> {
  const rows = await q(
    `SELECT DISTINCT pr FROM a_review_queue
     WHERE pr IS NOT NULL AND pr <> $1::int AND built_head IS NOT NULL AND state NOT IN ('shipped', 'removed')
       AND (lower(path) = $2::text OR site_wide) ORDER BY pr`, [pr, keyOf(path)]);
  return rows.map(r => Number(r.pr));
}

/** True when this is Production, its deploy commit (VERCEL_GIT_COMMIT_SHA) is known, the main of the build last confirmed
 * (current_main) is known, and the two differ: the live site has moved past the review site. False otherwise. No GitHub
 * call: it is worked out on every answer from the deploy and the row. */
function behindNow(env: Env, currentMain: string | null): boolean {
  const live = String(env.VERCEL_GIT_COMMIT_SHA ?? '').trim();
  return isProduction(env) && !!live && !!currentMain && live !== currentMain;
}

/** The bullets of a new page: one per h1 and h2 of the review page, nth counted among all its blocks. */
function newPage(after: Block[]): { state: 'new_page'; bullets: Bullet[] } {
  const all = compareBlocks([], after) ?? [];
  return { state: 'new_page', bullets: all.filter((_, i) => after[i]?.what === 'heading' && (after[i]?.level === 1 || after[i]?.level === 2)) };
}

/** Compares the two pages: a sentence when either fetch failed or the page is too long, else the bullets. live is null for
 * a page the PR adds, which is new_page whatever the live site holds there. */
function compare(live: PageFetch | null, review: PageFetch): { state: 'ready' | 'new_page' | 'no_change'; bullets: Bullet[] } | string {
  if (live && 'error' in live) return fetchSentence('live', live.error);
  if (live && live.status !== 200 && live.status !== 404) return `${SITE_NAME.live} answered ${live.status} for this page.`;
  if ('error' in review) return fetchSentence('review', review.error);
  if (review.status !== 200) return `${SITE_NAME.review} answered ${review.status} for this page.`;
  const after = blocksOf(review.html);
  if (!after) return TOO_MANY_BLOCKS;
  if (!live || live.status === 404) return newPage(after);
  const before = blocksOf(live.html);
  if (!before) return TOO_MANY_BLOCKS;
  const bullets = compareBlocks(before, after);
  if (!bullets) return TOO_MANY_CHANGES;
  return { state: bullets.length ? 'ready' : 'no_change', bullets };
}

/** The page part of the answer, in the order set out at the top of this file. behind is set on every answer from the
 * deploy and the row; the stored result keeps the rest. */
async function pageChanges(q: Query, env: Env, card: PrCard, page: CardPage, liveOrigin: string, now: Date): Promise<PageResult | null> {
  const path = page.path;
  const siteRow = async () => (await q(`SELECT sha, key_gen, current_main FROM a_review_site WHERE id = 1`, []))[0];
  const withBehind = (r: PageResult, row: Record<string, unknown> | undefined): PageResult =>
    ({ ...r, behind: behindNow(env, row?.current_main === null || row?.current_main === undefined ? null : String(row.current_main)) });
  if (card.column === 'shipped') {
    const last = await readLastChanges(q, card.pr, path);
    return last && withBehind(last, isProduction(env) ? await siteRow() : undefined);
  }
  if (!isProduction(env)) return empty('error', OFF_PRODUCTION);
  const site = await siteRow();
  const build = site?.sha === null || site?.sha === undefined ? '' : String(site.sha);
  if (card.builtHead !== card.head || !build) return empty('not_built', null);
  const key: ChangesKey = { pr: card.pr, path, head: card.head, build };
  const stored = await readChanges(q, key);
  if (stored) return withBehind(stored, site);
  const origin = reviewOrigin(env);
  if (!origin) return empty('error', NO_REVIEW_SITE);
  const control = await controlCookie(q, path);
  const reviewCookie = [`${KEY_COOKIE}=${reviewKey(env, Number(site?.key_gen ?? 0) || 0)}`, control].filter(Boolean).join('; ');
  const [live, review] = await Promise.all([
    page.kind === 'new' ? Promise.resolve(null) : fetchPage(env, liveOrigin + path, control),
    fetchPage(env, origin + path, reviewCookie)
  ]);
  const done = compare(live, review);
  if (typeof done === 'string') return empty('error', done);
  const bullets = done.bullets.slice(0, MAX_BULLETS);
  const result: PageResult = {
    state: done.state, message: null, bullets, removed: done.bullets.filter(b => b.change === 'removed').length,
    others: await othersOf(q, card.pr, path), behind: false, comparedAt: now.toISOString()
  };
  await saveChanges(q, key, result, now);
  return withBehind(result, site);
}

/**
 * The panel's answer for a PR on the board, and for one of its pages when path is given (see the top of this file). Null
 * when the PR is not on the board, or path is neither one of its pages nor / on a site-wide card. One page compare per
 * call, so an open panel never has more than two page fetches running.
 */
export async function changesFor(q: Query, env: Env, pr: number, path: string | null, liveOrigin: string, now: Date): Promise<ChangesAnswer | null> {
  const card = (await listBoard(q, now)).cards.find(c => c.pr === pr);
  if (!card) return null;
  const page = path === null ? null : pageOfCard(card, path);
  if (path !== null && page === null) return null;
  // A network failure reaching GitHub leaves the change log out, as a GitHub error does; the page part still answers.
  const [log, result] = await Promise.all([
    prLog(q, env, pr, card.head, now).catch((err: unknown) => { if (err instanceof TypeError) return null; throw err; }),
    page === null ? Promise.resolve(null) : pageChanges(q, env, card, page, liveOrigin, now)
  ]);
  const answer: ChangesAnswer = {
    commits: log?.commits ?? null, commitCount: log?.commitCount ?? 0, files: log?.files ?? null, fileCount: log?.fileCount ?? 0, githubUrl: card.url
  };
  if (page !== null) answer.page = result;
  return answer;
}

/**
 * The review deploy's answer to pr=: no fetch of any kind. The page part is null when a path was asked for (the review
 * deploy answers its own page by page=), and the commits and files are the cached log at the card's head, else null.
 * Null when the PR is not on the board.
 */
export async function cachedChanges(q: Query, pr: number, withPage: boolean, now: Date): Promise<ChangesAnswer | null> {
  const card = (await listBoard(q, now)).cards.find(c => c.pr === pr);
  if (!card) return null;
  const log = await readLog(q, pr, card.head);
  const answer: ChangesAnswer = {
    commits: log?.commits ?? null, commitCount: log?.commitCount ?? 0, files: log?.files ?? null, fileCount: log?.fileCount ?? 0, githubUrl: card.url
  };
  if (withPage) answer.page = null;
  return answer;
}
