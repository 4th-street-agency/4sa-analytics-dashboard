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
export interface ReviewSite { sha: string | null; builtAt: string | null; branches: string[]; deployed: boolean; note: string | null }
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

async function siteOf(q: Query): Promise<ReviewSite> {
  const r = (await q(`SELECT sha, built_at, branches, deployed, note FROM a_review_site WHERE id = 1`, []))[0];
  if (!r) return { sha: null, builtAt: null, branches: [], deployed: false, note: null };
  let b: unknown = r.branches;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = []; } }
  return { sha: textOrNull(r.sha), builtAt: isoOrNull(r.built_at), branches: Array.isArray(b) ? b.map(String) : [], deployed: r.deployed === true, note: textOrNull(r.note) };
}

/** The open rows, oldest first, and the review site's last build. */
export async function listQueue(q: Query): Promise<{ rows: QueueRow[]; site: ReviewSite }> {
  const [rows, counts, site] = await Promise.all([
    q(`SELECT ${COLS} FROM a_review_queue WHERE ${OPEN} ORDER BY added_at, seq`, []), reviewCounts(q), siteOf(q)
  ]);
  return { rows: rows.map(r => rowOf(r, counts.get(pageKey(r.path)) ?? 0)), site };
}

async function openRow(q: Query, path: string): Promise<QueueRow | null> {
  const r = (await q(`SELECT ${COLS} FROM a_review_queue WHERE lower(path) = $1::text AND ${OPEN}`, [keyOf(path)]))[0];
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
     ON CONFLICT (lower(path)) WHERE ${OPEN} DO UPDATE SET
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
    for (const r of done) {
      moved++;
      await q(`INSERT INTO a_review_status (page, status, author, created_at) VALUES ($1::text, 'live', $2::text, $3::timestamptz)`, [String(r.path), textOrNull(r.approved_by) ?? 'review queue', at]);
      const row = rowOf({ ...r, state: 'shipped', id: '', title: '', kind: 'new', branch, added_at: at, updated_at: at }, 0);
      // The approval is copied only when the commit that merged is the one the client approved.
      const merged = report.shippedHeads?.[branch];
      if (row.approved && merged !== undefined && merged === textOrNull(r.approved_head)) {
        await q(`INSERT INTO a_review_signoff (page, approved, author, created_at) VALUES ($1::text, true, $2::text, $3::timestamptz)`, [String(r.path), row.approvedBy, at]);
      }
    }
  }
  return { moved };
}
