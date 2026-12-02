// The review queue: pages waiting for the client's review, and the review site's last build. Stored in the site's own
// database (a_review_queue, a_review_site). The review route (review.ts) and the agent tools (mcp.ts) both go through
// these functions, so a person and an agent get the same checks and the same words when something is refused.
//   listQueue      the open rows, oldest first, each with its open review comment count and its approval state, plus
//                  the review site's facts.
//   queuePage      adds a page, or updates the open row of the same path (one open row per path, whatever the case or
//                  trailing slash). Answers the row, or a plain sentence saying what is wrong.
//   unqueuePage    marks the open row removed.
//   approveQueued  the client's approval of the queued version, kept with the page branch's commit it was given on.
//   recordBuild    the rebuild script's report: moves rows to on_review_site, clash or shipped and records the build.
// The review board (one row per pull request and page, path '' for a PR with no page):
//   syncPrs        upserts PR snapshots: open rows, shipped when merged (pages set live, approvals at the merged head
//                  copied to the sign-off), removed when closed unmerged or, given the full open list, no longer open.
//   listBoard      PR cards in their columns (open PRs, and PRs merged in the last 14 days), and the review site's facts.
//   approvePage    the client's approval of one page of a PR, kept with the PR head it was given on.
//   setReasons     the build engine's word on why a PR is not on the review site, and the head it built for each.
// Approval belongs to the queue row, not to the page path. A page shipped with an approval on its current version gets
// that approval copied to the live record (a_review_signoff) and its status set to live.
import { keyOf, pathOf } from './page-map.ts';
import type { Query, Row } from './shared.ts';

export type QueueState = 'waiting' | 'on_review_site' | 'clash' | 'shipped' | 'removed';
export interface Clash { branch: string; with: string | null; files: string[]; reason: 'conflict' | 'build' | 'missing' }
export interface QueueRow {
  id: string; path: string; title: string; kind: 'new' | 'changed'; branch: string; note: string | null; state: QueueState; clash: Clash | null;
  /** The client approved the version now on the branch. */
  approved: boolean; approvedBy: string | null; approvedAt: string | null;
  /** The client approved an older commit of the branch, and it has moved on. */
  approvedEarlier: boolean;
  openComments: number; addedBy: string | null; addedAt: string; updatedAt: string;
}
export interface ReviewSite {
  sha: string | null; builtAt: string | null; branches: string[]; deployed: boolean; note: string | null;
  keyGen: number; status: string | null; statusNote: string | null; buildSha: string | null; buildPrs: { pr: number; head: string }[];
}
export type Column = 'draft' | 'on_review_site' | 'needs_changes' | 'approved' | 'shipped' | 'no_page';
export interface PageCard { path: string; kind: 'new' | 'changed'; approved: boolean; approvedBy: string | null; approvedEarlier: boolean; openComments: number }
export type ReasonKind = 'clash' | 'preview_failed' | 'preview_pending';
/** Which kind of reason holds a card back, read from the stored sentence. The sentences are written by review-build.ts, which
 * imports this module, so they are matched as literals here. Anything else is null. */
export function reasonKindOf(reason: string | null): ReasonKind | null {
  if (reason === null) return null;
  if (reason.startsWith('Clashes with ')) return 'clash';
  if (reason === 'Its own preview build failed') return 'preview_failed';
  if (reason === 'Its preview is still building' || reason === 'A newer version is building') return 'preview_pending';
  return null;
}
export interface PrCard {
  pr: number; title: string; url: string; author: string; draft: boolean; head: string; builtHead: string | null; kind: 'new' | 'changed';
  pages: PageCard[]; siteWide: boolean; column: Column; reason: string | null; reasonKind: ReasonKind | null; openComments: number;
  /** The ids of the open review comments counted in openComments, oldest first per page. A move that resolves them sends
   * this set back, and is refused unless it is still the open set. */
  openCommentIds: string[]; mergedAt: string | null; updatedAt: string;
  /** For a PR whose only row is path '' (no page, or a site-wide change): who approved it, and whether that approval was
   * given on an earlier head. Null and false for a PR with pages, whose approvals are on its pages. */
  approvedBy: string | null; approvedEarlier: boolean;
}
export interface PrSnapshot {
  pr: number; title: string; url: string; author: string; draft: boolean; head: string; state: 'open' | 'merged' | 'closed'; mergedAt: string | null;
  pages: { path: string; kind: 'new' | 'changed' }[]; siteWide: boolean; inSrc: boolean; reason: string | null;
}
export interface BuildReport { sha: string; branches: string[]; heads: Record<string, string>; clashes: Clash[]; shipped: string[];
  /** Each shipped branch mapped to the head commit of the pull request that merged it. */
  shippedHeads: Record<string, string>; deployed: boolean; note?: string }

/** Letters, digits and . _ / - only, 1 to 120 long. isBranch also refuses "..", a leading dash and a trailing slash. */
export const BRANCH = /^[A-Za-z0-9._\/-]{1,120}$/;
export const TITLE_MAX = 200;
export const NOTE_MAX = 300;
export const KINDS = ['new', 'changed'] as const;

export const isBranch = (v: unknown): v is string => typeof v === 'string' && BRANCH.test(v) && !v.includes('..') && !v.startsWith('-') && !v.endsWith('/');

const OPEN = `state NOT IN ('shipped', 'removed')`;
const COLS = `id::text AS id, path, title, kind, branch, note, state, clash, head_sha, approved_by, approved_at, approved_head, added_by, added_at, updated_at`;
const PR_COLS = `pr, path, kind, state, head_sha, built_head, approved_by, approved_at, approved_head, pr_title, pr_url, pr_author, pr_draft, site_wide, reason, merged_at, updated_at`;
const iso = (v: unknown): string => { const d = v instanceof Date ? v : new Date(String(v)); return Number.isNaN(d.getTime()) ? String(v) : d.toISOString(); };
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const textOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const nameOf = (email: string): string => email.split('@')[0] || email;

/** A page path from what a person or agent typed: it must start with one "/", the way a path does, and be a page. */
function pagePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s.startsWith('/') || s.startsWith('//') || s.startsWith('/\\')) return null;
  return pathOf(s);
}
const pageKey = (raw: unknown): string => keyOf(pathOf(raw) ?? String(raw ?? '').trim());

function clashOf(v: unknown): Clash | null {
  let c: unknown = v;
  if (typeof c === 'string') { try { c = JSON.parse(c); } catch { return null; } }
  if (!c || typeof c !== 'object') return null;
  const o = c as Record<string, unknown>;
  const reason = o.reason === 'build' || o.reason === 'missing' ? o.reason : 'conflict';
  return { branch: String(o.branch ?? ''), with: o.with === null || o.with === undefined ? null : String(o.with), files: Array.isArray(o.files) ? o.files.map(String) : [], reason };
}

function rowOf(r: Row, comments: number): QueueRow {
  const given = r.approved_at !== null && r.approved_at !== undefined;
  const head = textOrNull(r.head_sha), approvedHead = textOrNull(r.approved_head);
  return {
    id: String(r.id), path: String(r.path), title: String(r.title), kind: r.kind === 'changed' ? 'changed' : 'new', branch: String(r.branch), note: textOrNull(r.note),
    state: String(r.state) as QueueState, clash: clashOf(r.clash),
    approved: given && (head === null || approvedHead === head),
    approvedBy: given ? textOrNull(r.approved_by) : null, approvedAt: given ? isoOrNull(r.approved_at) : null,
    approvedEarlier: given && approvedHead !== null && approvedHead !== head,
    openComments: comments, addedBy: textOrNull(r.added_by), addedAt: iso(r.added_at), updatedAt: iso(r.updated_at)
  };
}

/** Open review comments (made on the review site) per page key. */
async function reviewCounts(q: Query): Promise<Map<string, number>> {
  const n = new Map<string, number>();
  for (const r of await q(`SELECT page, count(*)::int AS n FROM a_review_comments WHERE NOT resolved AND deleted_at IS NULL AND on_review GROUP BY page`, [])) {
    const k = pageKey(r.page);
    n.set(k, (n.get(k) ?? 0) + Number(r.n));
  }
  return n;
}

/** The ids of the open review comments per page key, oldest first: the comments reviewCounts counts. */
async function reviewIds(q: Query): Promise<Map<string, string[]>> {
  const ids = new Map<string, string[]>();
  for (const r of await q(`SELECT id::text AS id, page FROM a_review_comments WHERE NOT resolved AND deleted_at IS NULL AND on_review ORDER BY created_at, id`, [])) {
    const k = pageKey(r.page);
    ids.set(k, [...(ids.get(k) ?? []), String(r.id)]);
  }
  return ids;
}

const jsonOf = (v: unknown): unknown => { if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } } return v; };

async function siteOf(q: Query): Promise<ReviewSite> {
  const r = (await q(`SELECT sha, built_at, branches, deployed, note, key_gen, status, status_note, build_sha, build_prs FROM a_review_site WHERE id = 1`, []))[0];
  if (!r) return { sha: null, builtAt: null, branches: [], deployed: false, note: null, keyGen: 0, status: null, statusNote: null, buildSha: null, buildPrs: [] };
  const b = jsonOf(r.branches), prs = jsonOf(r.build_prs);
  const buildPrs = Array.isArray(prs) ? prs.filter(x => x && typeof x === 'object').map(x => ({ pr: Number((x as Record<string, unknown>).pr), head: String((x as Record<string, unknown>).head ?? '') })) : [];
  return {
    sha: textOrNull(r.sha), builtAt: isoOrNull(r.built_at), branches: Array.isArray(b) ? b.map(String) : [], deployed: r.deployed === true, note: textOrNull(r.note),
    keyGen: Number(r.key_gen ?? 0), status: textOrNull(r.status), statusNote: textOrNull(r.status_note), buildSha: textOrNull(r.build_sha), buildPrs
  };
}

/** The open rows, oldest first, and the review site's last build. */
export async function listQueue(q: Query): Promise<{ rows: QueueRow[]; site: ReviewSite }> {
  const [rows, counts, site] = await Promise.all([
    q(`SELECT ${COLS} FROM a_review_queue WHERE ${OPEN} ORDER BY added_at, seq`, []), reviewCounts(q), siteOf(q)
  ]);
  return { rows: rows.map(r => rowOf(r, counts.get(pageKey(r.path)) ?? 0)), site };
}

async function openRow(q: Query, path: string): Promise<QueueRow | null> {
  const r = (await q(`SELECT ${COLS} FROM a_review_queue WHERE lower(path) = $1::text AND ${OPEN} ORDER BY (pr IS NULL) DESC, added_at, seq LIMIT 1`, [keyOf(path)]))[0];
  return r ? rowOf(r, (await reviewCounts(q)).get(keyOf(path)) ?? 0) : null;
}

/** Adds a page to the queue, or updates the open row of the same path. A string is why it was refused. A changed branch
 * puts the row back to waiting, since the review site does not hold that branch yet, and drops the old branch's commit and approval. */
export async function queuePage(q: Query, by: string, now: Date, input: { path: string; title: string; kind: string; branch: string; note?: string }): Promise<QueueRow | string> {
  const path = pagePath(input.path);
  if (!path) return 'path must be a page path that starts with /, such as /guides/new-page.';
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) return 'Give the page a title.';
  if (title.length > TITLE_MAX) return `A title can be at most ${TITLE_MAX} characters.`;
  if (!(KINDS as readonly string[]).includes(input.kind)) return 'kind must be new or changed.';
  if (!isBranch(input.branch)) return 'branch must be a git branch name: letters, digits and . _ / - only, up to 120 characters, with no "..".';
  const note = input.note === undefined || input.note === null ? null : String(input.note).trim() || null;
  if (note !== null && note.length > NOTE_MAX) return `A note can be at most ${NOTE_MAX} characters.`;
  await q(
    `INSERT INTO a_review_queue (path, title, kind, branch, note, added_by, added_at, updated_at)
     VALUES ($1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::timestamptz, $7::timestamptz)
     ON CONFLICT (coalesce(pr, 0), lower(path)) WHERE ${OPEN} DO UPDATE SET
       path = EXCLUDED.path, title = EXCLUDED.title, kind = EXCLUDED.kind, note = EXCLUDED.note, updated_at = EXCLUDED.updated_at,
       state = CASE WHEN a_review_queue.branch = EXCLUDED.branch THEN a_review_queue.state ELSE 'waiting' END,
       clash = CASE WHEN a_review_queue.branch = EXCLUDED.branch THEN a_review_queue.clash ELSE NULL END,
       head_sha = CASE WHEN a_review_queue.branch = EXCLUDED.branch THEN a_review_queue.head_sha ELSE NULL END,
       approved_by = CASE WHEN a_review_queue.branch = EXCLUDED.branch THEN a_review_queue.approved_by ELSE NULL END,
       approved_at = CASE WHEN a_review_queue.branch = EXCLUDED.branch THEN a_review_queue.approved_at ELSE NULL END,
       approved_head = CASE WHEN a_review_queue.branch = EXCLUDED.branch THEN a_review_queue.approved_head ELSE NULL END,
       branch = EXCLUDED.branch`,
    [path, title, input.kind, input.branch, note, by, now.toISOString()]);
  return (await openRow(q, path))!;
}

/** Marks the open row of a page removed. False when the page has no open row. */
export async function unqueuePage(q: Query, path: string, now: Date): Promise<boolean> {
  const p = pagePath(path);
  if (!p) return false;
  const rows = await q(`UPDATE a_review_queue SET state = 'removed', updated_at = $2::timestamptz WHERE lower(path) = $1::text AND ${OPEN} RETURNING id`, [keyOf(p), now.toISOString()]);
  return rows.length > 0;
}

/** The client's approval (or taking it back) of the queued version, kept with the branch commit now on the row. Null when
 * the page has no open row. */
export async function approveQueued(q: Query, path: string, approved: boolean, by: string, now: Date): Promise<QueueRow | null> {
  const p = pagePath(path);
  if (!p) return null;
  const rows = approved
    ? await q(`UPDATE a_review_queue SET approved_by = $2::text, approved_at = $3::timestamptz, approved_head = head_sha, updated_at = $3::timestamptz
               WHERE lower(path) = $1::text AND ${OPEN} RETURNING id`, [keyOf(p), nameOf(by), now.toISOString()])
    : await q(`UPDATE a_review_queue SET approved_by = NULL, approved_at = NULL, approved_head = NULL, updated_at = $2::timestamptz
               WHERE lower(path) = $1::text AND ${OPEN} RETURNING id`, [keyOf(p), now.toISOString()]);
  return rows.length ? openRow(q, p) : null;
}

/** The rebuild script's report. The build is always recorded. When it was deployed, rows on the branches it holds become
 * on_review_site (with the branch commit), clashed branches become clash, and shipped branches become shipped: the page's
 * live status is set, and an approval is copied to the live sign-off only when shippedHeads[branch] is the commit that was
 * approved (a commit merged after the approval, or a report without shippedHeads, ships with no sign-off). A build that did not
 * deploy changes no row. moved is how many rows changed state. */
export async function recordBuild(q: Query, report: BuildReport, now: Date): Promise<{ moved: number }> {
  const at = now.toISOString();
  await q(
    `INSERT INTO a_review_site (id, sha, built_at, branches, deployed, note) VALUES (1, $1::text, $2::timestamptz, $3::jsonb, $4::bool, $5::text)
     ON CONFLICT (id) DO UPDATE SET sha = EXCLUDED.sha, built_at = EXCLUDED.built_at, branches = EXCLUDED.branches, deployed = EXCLUDED.deployed, note = EXCLUDED.note`,
    [report.sha, at, JSON.stringify(report.branches), report.deployed, report.note ?? null]);
  if (!report.deployed) return { moved: 0 };
  let moved = 0;
  for (const branch of report.branches) {
    const head = report.heads[branch] ?? null;
    moved += (await q(
      `UPDATE a_review_queue SET state = 'on_review_site', clash = NULL, head_sha = coalesce($2::text, head_sha), updated_at = $3::timestamptz
       WHERE branch = $1::text AND ${OPEN} RETURNING id`, [branch, head, at])).length;
  }
  for (const c of report.clashes) {
    moved += (await q(
      `UPDATE a_review_queue SET state = 'clash', clash = $2::jsonb, updated_at = $3::timestamptz WHERE branch = $1::text AND ${OPEN} RETURNING id`,
      [c.branch, JSON.stringify(c), at])).length;
  }
  for (const branch of report.shipped) {
    const done = await q(
      `UPDATE a_review_queue SET state = 'shipped', updated_at = $2::timestamptz WHERE branch = $1::text AND ${OPEN}
       RETURNING path, approved_by, approved_at, approved_head, head_sha`, [branch, at]);
    moved += done.length;
    await shipPages(q, done, report.shippedHeads?.[branch], at);
  }
  return { moved };
}

/** Rows that just became shipped (path, approved_by, approved_at, approved_head, head_sha): each page's status is set live,
 * and its approval is copied to the live sign-off only when it is on the row's current version and mergedHead is the very
 * commit that was approved (a commit merged after the approval, or no merged head, ships with no sign-off). A row with no
 * page (path '', a PR with no page) has nothing to set. Used by recordBuild and by syncPrs when a PR merges. */
async function shipPages(q: Query, rows: Row[], mergedHead: string | null | undefined, at: string): Promise<void> {
  for (const r of rows) {
    const path = String(r.path ?? '');
    if (!path) continue;
    await q(`INSERT INTO a_review_status (page, status, author, created_at) VALUES ($1::text, 'live', $2::text, $3::timestamptz)`, [path, textOrNull(r.approved_by) ?? 'review queue', at]);
    const row = rowOf({ ...r, state: 'shipped', id: '', title: '', kind: 'new', branch: '', added_at: at, updated_at: at }, 0);
    if (row.approved && mergedHead !== undefined && mergedHead !== null && mergedHead === textOrNull(r.approved_head)) {
      await q(`INSERT INTO a_review_signoff (page, approved, author, created_at) VALUES ($1::text, true, $2::text, $3::timestamptz)`, [path, row.approvedBy, at]);
    }
  }
}

// ---- The review board ----

const DAY_MS = 86400000;
/** Cards stay this long after a merge. */
export const SHIPPED_DAYS = 14;
const kindOf = (v: unknown): 'new' | 'changed' => (v === 'new' ? 'new' : 'changed');
const pathKey = (p: string): string => p.toLowerCase();

/** Upserts one row per page of each PR, or one row with path '' when it has none. Rows of an open PR that are no longer
 * in its page list are removed. A merged PR's rows become shipped (made if the PR was never seen open), each page set live
 * and its approval copied to the sign-off when it was given at the merged head (shipPages); a closed unmerged PR's rows
 * become removed. The head is stored on every row; an approval keeps the head it was given on. A page row added for a PR
 * whose review build holds this same head inherits that built_head.
 * A PR already shipped with merged_at never gets open rows again, so a sync that read the PR list before the merge and
 * lands after it changes nothing. openPrs, when the caller has the full list of open same-repo PRs, makes the open rows of
 * any PR neither in it nor in snaps removed; without it nothing is removed that way. */
export async function syncPrs(q: Query, snaps: PrSnapshot[], now: Date, openPrs: number[] | null = null): Promise<void> {
  const at = now.toISOString();
  const nums = snaps.map(s => s.pr);
  const merged = new Set(nums.length
    ? (await q(`SELECT DISTINCT pr FROM a_review_queue WHERE pr = ANY($1::int[]) AND state = 'shipped' AND merged_at IS NOT NULL`, [nums])).map(r => Number(r.pr))
    : []);
  for (const s of snaps) {
    if (s.state === 'closed') {
      await q(`UPDATE a_review_queue SET state = 'removed', updated_at = $2::timestamptz WHERE pr = $1::int AND ${OPEN}`, [s.pr, at]);
      continue;
    }
    if (s.state === 'merged') {
      const done = await q(
        `UPDATE a_review_queue SET state = 'shipped', merged_at = $2::timestamptz, updated_at = $3::timestamptz WHERE pr = $1::int AND ${OPEN}
         RETURNING path, approved_by, approved_at, approved_head, head_sha`, [s.pr, s.mergedAt ?? at, at]);
      await shipPages(q, done, s.head, at);
      if (done.length || merged.has(s.pr) || Number((await q(`SELECT count(*)::int AS n FROM a_review_queue WHERE pr = $1::int AND state = 'shipped'`, [s.pr]))[0]?.n) > 0) continue;
    } else if (merged.has(s.pr)) continue;
    const pages = s.pages.length ? s.pages.map(p => ({ path: p.path, kind: p.kind })) : [{ path: '', kind: 'changed' as const }];
    const pagesJson = JSON.stringify(s.pages);
    const shipped = s.state === 'merged';
    for (const p of pages) {
      await q(
        `INSERT INTO a_review_queue (path, title, kind, branch, state, pr, pages, merged_at, pr_title, pr_url, pr_author, pr_draft, site_wide, reason, head_sha, added_at, updated_at, built_head)
         VALUES ($1::text, $2::text, $3::text, $4::text, $5::text, $6::int, $7::jsonb, $8::timestamptz, $2::text, $9::text, $10::text, $11::bool, $12::bool, $13::text, $14::text, $15::timestamptz, $15::timestamptz,
           (SELECT o.built_head FROM a_review_queue o WHERE o.pr = $6::int AND o.state NOT IN ('shipped', 'removed') AND o.built_head = $14::text LIMIT 1))
         ON CONFLICT (coalesce(pr, 0), lower(path)) WHERE ${OPEN} DO UPDATE SET
           title = EXCLUDED.title, kind = EXCLUDED.kind, pages = EXCLUDED.pages, pr_title = EXCLUDED.pr_title, pr_url = EXCLUDED.pr_url,
           pr_author = EXCLUDED.pr_author, pr_draft = EXCLUDED.pr_draft, site_wide = EXCLUDED.site_wide,
           reason = CASE WHEN a_review_queue.head_sha IS DISTINCT FROM EXCLUDED.head_sha THEN EXCLUDED.reason ELSE coalesce(EXCLUDED.reason, a_review_queue.reason) END,
           head_sha = EXCLUDED.head_sha, updated_at = EXCLUDED.updated_at`,
        [p.path, s.title, p.kind, `pr-${s.pr}`, shipped ? 'shipped' : 'waiting', s.pr, pagesJson, shipped ? (s.mergedAt ?? at) : null,
          s.url, s.author, s.draft, s.siteWide, s.reason, s.head, at]);
    }
    if (shipped) continue;
    const keep = pages.map(p => pathKey(p.path));
    await q(`UPDATE a_review_queue SET state = 'removed', updated_at = $3::timestamptz WHERE pr = $1::int AND ${OPEN} AND NOT (lower(path) = ANY($2::text[]))`, [s.pr, keep, at]);
  }
  if (openPrs) {
    await q(`UPDATE a_review_queue SET state = 'removed', updated_at = $3::timestamptz
             WHERE pr IS NOT NULL AND ${OPEN} AND NOT (pr = ANY($1::int[])) AND NOT (pr = ANY($2::int[]))`, [openPrs, nums, at]);
  }
}

function pageCardOf(r: Row, comments: number): PageCard {
  const given = r.approved_at !== null && r.approved_at !== undefined;
  const same = textOrNull(r.approved_head) === textOrNull(r.head_sha);
  return {
    path: String(r.path), kind: kindOf(r.kind), approved: given && same, approvedBy: given ? textOrNull(r.approved_by) : null,
    approvedEarlier: given && !same, openComments: comments
  };
}

/** The board: open PRs and PRs merged in the last 14 days, lowest PR number (the oldest) first, in their columns. */
export async function listBoard(q: Query, now: Date): Promise<{ cards: PrCard[]; site: ReviewSite }> {
  const since = new Date(now.getTime() - SHIPPED_DAYS * DAY_MS).toISOString();
  const [rows, ids, site] = await Promise.all([
    q(`SELECT ${PR_COLS} FROM a_review_queue WHERE pr IS NOT NULL AND (${OPEN} OR (state = 'shipped' AND merged_at > $1::timestamptz)) ORDER BY pr, path, seq`, [since]),
    reviewIds(q), siteOf(q)
  ]);
  const counts = new Map([...ids].map(([k, v]) => [k, v.length]));
  const byPr = new Map<number, Row[]>();
  for (const r of rows) { const n = Number(r.pr); byPr.set(n, [...(byPr.get(n) ?? []), r]); }
  const cards: PrCard[] = [];
  for (const [pr, rs] of byPr) {
    const first = rs[0]!;
    const real = rs.filter(r => String(r.path) !== '');
    const pages = real.map(r => pageCardOf(r, counts.get(pageKey(r.path)) ?? 0));
    // A PR with no page keeps one row with path '': its approval (for a site-wide change) lives on that row.
    const gate = real.length ? pages : rs.map(r => pageCardOf(r, 0));
    const openComments = pages.reduce((n, p) => n + p.openComments, 0);
    // Two spellings of one page are one key: each key's ids are taken once.
    const openCommentIds = [...new Set(real.map(r => pageKey(r.path)))].flatMap(k => ids.get(k) ?? []);
    const head = String(first.head_sha ?? '');
    // PR-level facts from whichever row holds them, never from the row that happens to sort first by path.
    const builtHead = rs.map(r => textOrNull(r.built_head)).find(h => h !== null) ?? null;
    const reason = rs.map(r => textOrNull(r.reason)).find(x => x !== null) ?? null;
    const siteWide = first.site_wide === true;
    const shipped = String(first.state) === 'shipped';
    let column: Column;
    if (shipped) column = 'shipped';
    else if (!real.length && !siteWide) column = 'no_page';
    else if (builtHead === null || builtHead !== head) column = 'draft';
    else if (openComments > 0) column = 'needs_changes';
    else if (gate.length > 0 && gate.every(p => p.approved)) column = 'approved';
    else column = 'on_review_site';
    const kept = column === 'draft' || column === 'no_page' ? reason : null;
    cards.push({
      pr, title: String(first.pr_title ?? ''), url: String(first.pr_url ?? ''), author: String(first.pr_author ?? ''), draft: first.pr_draft === true,
      head, builtHead, kind: pages.length > 0 && pages.every(p => p.kind === 'new') ? 'new' : 'changed', pages, siteWide, column,
      reason: kept, reasonKind: reasonKindOf(kept),
      approvedBy: real.length ? null : gate[0]?.approvedBy ?? null, approvedEarlier: real.length ? false : gate[0]?.approvedEarlier ?? false,
      openComments, openCommentIds, mergedAt: isoOrNull(first.merged_at), updatedAt: rs.map(r => iso(r.updated_at)).sort().pop()!
    });
  }
  return { cards, site };
}

/** The client's approval (or taking it back) of one page of a PR, kept with the head now on the row. Path '' is the row of a
 * PR with no page. Null when the PR has no open row for that path. */
export async function approvePage(q: Query, pr: number, path: string, approved: boolean, by: string, now: Date): Promise<PageCard | null> {
  const key = path === '' ? '' : pathKey(pagePath(path) ?? path);
  const at = now.toISOString();
  const rows = approved
    ? await q(`UPDATE a_review_queue SET approved_by = $3::text, approved_at = $4::timestamptz, approved_head = head_sha, updated_at = $4::timestamptz
               WHERE pr = $1::int AND lower(path) = $2::text AND ${OPEN} RETURNING ${PR_COLS}`, [pr, key, nameOf(by), at])
    : await q(`UPDATE a_review_queue SET approved_by = NULL, approved_at = NULL, approved_head = NULL, updated_at = $3::timestamptz
               WHERE pr = $1::int AND lower(path) = $2::text AND ${OPEN} RETURNING ${PR_COLS}`, [pr, key, at]);
  const r = rows[0];
  return r ? pageCardOf(r, key === '' ? 0 : (await reviewCounts(q)).get(key) ?? 0) : null;
}

/** The build engine's report per PR. reasons sets (or with null, clears) why a PR is not on the review site; built records the
 * head the review build holds for a PR. A PR missing from a map is left as it was. */
export async function setReasons(q: Query, reasons: Map<number, string | null>, built: Map<number, string>, now: Date): Promise<void> {
  const at = now.toISOString();
  for (const [pr, reason] of reasons) {
    await q(`UPDATE a_review_queue SET reason = $2::text, updated_at = $3::timestamptz WHERE pr = $1::int AND ${OPEN}`, [pr, reason, at]);
  }
  for (const [pr, head] of built) {
    await q(`UPDATE a_review_queue SET built_head = $2::text, updated_at = $3::timestamptz WHERE pr = $1::int AND ${OPEN}`, [pr, head, at]);
  }
}
