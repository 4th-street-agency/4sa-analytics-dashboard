// Review: comments left on the site's own pages, each page's review status, the client's sign-off and open-item ticks,
// and the files attached to comments, all stored in the site's own database. Signed in only: reading and writing both
// need an /admin session. One route, /admin/api/review, through the catch-all (router.ts):
//   GET ?page=/x             200 { ok, comments: ReviewComment[] }, the open comments of that page, oldest first. Pages
//                            match by keyOf(pathOf(page)) on both sides, so /About/ and /about are one page. Without
//                            page, every open comment.
//   GET ?action=state        200 { ok, status, signoff, counts } (see reviewState below).
//   GET ?file=<id>           the bytes of a complete file whose comment is open, served inline as its stored type, with
//                            cache-control private, no-store and nosniff. 404 for an incomplete file, a file on no
//                            comment, or one whose comment is resolved or deleted.
//   POST ?action=comment     { page, anchor, body, viewportWidth, attachments?: string[] }. 201 { ok, comment }. 400 for
//                            a missing or empty body, a body over BODY_MAX characters, an anchor that is not an object
//                            or is over ANCHOR_BYTES as JSON, a page pathOf refuses, more than FILES_PER_COMMENT
//                            attachments, or an attachment that is not a complete file on no comment yet. The author is
//                            the name part of the session's email; the email is kept to decide Delete.
//   POST ?action=delete      { id }. 200 { ok, id, deleted: true }. 403 unless the session's email posted it (imported
//                            comments have none, so they are always 403); 404 when there is no such comment.
//   POST ?action=resolve     { id }. 200 { ok, id, resolved: true }; anyone signed in. 404 when it is not open.
//   POST ?action=status      { page, status: draft | in_progress | approved | live }. 201 { ok, row }.
//   POST ?action=signoff     { page, approved: boolean }. 201 { ok, row }. page starts with "/": a page path, or
//                            /open-item/<slug> for an open item's tick (kept as written).
//   POST ?action=upload&filename=<name>&size=<bytes>, no body. Starts a file: 201 { ok, id, parts, partBytes }, parts
//                            being ceil(size / PART_BYTES). 400 for a missing, empty or over FILENAME_MAX filename, or a
//                            size that is not a whole number of 1 or more; 413 for a size over FILE_BYTES, or when the
//                            site's stored bytes plus size would pass SITE_FILE_BYTES. First removes uploads on no
//                            comment that are over a day old, so abandoned ones do not pile up.
//   POST ?action=part&id=<id>&n=<0-based>, the raw bytes as the body. 200 { ok, id, received }. Not counted as a write
//                            (its upload was). 404 unless the upload is this person's and not yet complete; 409
//                            { ok, message, received } when n is not the next part; 413 for a body over PART_BYTES (by
//                            content-length before reading, then by its bytes) or one that passes the declared size.
//                            The last part checks the whole: a total other than the declared size is 400, bytes that
//                            are not an image or PDF we accept are 415, and both remove the row. Otherwise the file is
//                            complete: 200 { ok, id, received, complete: true, type, size }, type from the first bytes.
//   GET ?action=queue       200 { ok, rows, site, reviewUrl }: the open review queue rows (review-queue.ts QueueRow, oldest
//                            first, each with its open review comment count and its approval), the review site's last build,
//                            and ANALYTICS_REVIEW_URL or null.
//   GET ?action=board       200 { ok, cards, site, reviewUrl }: the review board (review-queue.ts listBoard): one card per open
//                            pull request, and per pull request merged in the last 14 days, oldest first, with the review
//                            site's last build and ANALYTICS_REVIEW_URL or null (as queue).
//                            With GITHUB_TOKEN and GITHUB_REPO set and no build holding the lease, after the reply
//                            (github-hook.ts): a build waiting for its deploy whose last start is over 2 minutes old is
//                            confirmed from its review deployment (checkPublished), then maybeBuild runs when that
//                            confirmed it, when rerun is set, or when the last build started over 10 minutes ago (or never).
//   GET ?action=changes&pr=<n>&path=<p>  200 { ok, page?, commits, commitCount, files, fileCount, githubUrl }
//                            (review-changes.ts changesFor): the pull request's commits and files, and what changed on one
//                            of its pages, compared on Production between the live page (this request's origin) and the
//                            review site's. page is left out without path. 400 for a pr that is not a whole number; 404
//                            when the PR is not on the board, or path is neither one of its pages nor / on a site-wide card.
//   GET ?action=changes&page=<p>  200 { ok, page: PageResult | null }: on the review deploy the stored result of its own build
//                            (VERCEL_GIT_COMMIT_SHA) for that page, null when there is none or the sha is unset; null
//                            elsewhere. Never fetches a page. On the review deploy pr= answers page null (when path is given)
//                            and the cached commits and files only (null when not cached), and never fetches or asks GitHub.
//   A comment carries onReview: true when it was left on the review site. GET ?page=/x on the review deploy
//                            (ANALYTICS_REVIEW_SITE=1) returns only the comments left on the review site, elsewhere only
//                            the live ones. Without page, every open comment, each with onReview.
//   POST ?action=queue      { path, title, kind: new | changed, branch, note? }. 201 { ok, row }: adds the page, or updates its
//                            open row (one per path). 400 says what is wrong: a path that is not a page path, an empty or
//                            over long title or note, a kind that is not new or changed, or a branch name that is not valid.
//   POST ?action=unqueue    { path }. 200 { ok, removed: true }; 404 when the page has no open row.
//   POST ?action=approve    { pr, path, approved: boolean }. 200 { ok, page }: the client's approval of that page of that pull
//                            request, kept with the head commit it was given on. 404 when the pull request has no such page.
//                            { path, approved } alone still approves the open queue row of a page with no pull request, 200
//                            { ok, row }. 400 for a non boolean approved; 404 with no open row. 403 unless canApproveReview.
//   POST ?action=move       { pr, head, to, note?, commentIds? }. A drop on the review board (review-move.ts moveCard): to
//                            approved approves every page at the head (and from Needs changes resolves the card's open review
//                            comments), to on_review_site takes the approvals off, or resolves those comments (and takes the
//                            approvals off when every page is approved at the head), to needs_changes adds note as an open
//                            review comment on the card's first page with anchor { type: 'page' }. 200 { ok, card }, the card
//                            as the board now reads it (the same lane is 200 with no write). Else { ok: false, code, message }
//                            with 409 head (head is not the head of every open row of the pull request, before or during the
//                            write; nothing is written), 409 comments (commentIds is not exactly the card's open comment ids,
//                            its openCommentIds, which are the ones resolved), 409 lane (Draft, Shipped and No page to review neither take nor give a card;
//                            a site-wide card has no page for a note), 400 note (empty after trimming, or over BODY_MAX), 404
//                            missing (not on the board). 400 for a pr that is not a whole number, or a head or to that is not
//                            text. 403 unless canApproveReview.
//   POST ?action=comment    also stores on_review, true on the review deploy.
//   POST ?action=handoff    { page, changes?: true }. With changes true the link opens <path>?_4sa_changes=1. 200 { ok, url }: a one-time link, url = <ANALYTICS_REVIEW_URL's origin>/admin/api/
//                            handoff?token=<t>&next=<page's path>, that signs this person in on the review site and opens
//                            the page there (auth.ts mintHandoff and handoff). 409 when ANALYTICS_REVIEW_URL is unset, or
//                            is not an https address without a user or password; 400 for a page pathOf refuses.
// A second route, reviewSite below, is mounted at /admin/api/review/site: public, review deploy only, { ok, sha }.
// Every request: signed out is 401 { ok: false, message: 'Sign in to review.' }; before the migration, 503: a missing table (42P01),
// or a missing column (42703), as on a 0.16.0 database that has not added on_review yet.
// On the review deploy only: every 200 GET sets the review key for the current generation (auth.ts reviewKeyCookies), and every 401 clears it (review-key.ts keyClear).
// Every POST: same origin, else 403. Every POST except part: more than WRITES_PER_MINUTE writes a minute for the site, 429.
// Resolved and deleted comments keep their row and are never returned. The latest status or sign-off row per key wins:
// created_at, then id, so two changes in the same millisecond still give every reader the same answer.
import { mintHandoff, reviewKeyCookies, reviewOrigin, withCookies } from './auth.ts';
import { inBackground } from './github-hook.ts';
import { keyClear } from './review-key.ts';
import { checkPublished, maybeBuild } from './review-build.ts';
import { changesFor, cachedChanges } from './review-changes.ts';
import { readBuildChanges } from './review-changes-store.ts';
import { keyOf, pathOf } from './page-map.ts';
import { FILE_BYTES, FILE_TYPES, FILES_PER_COMMENT, PART_BYTES, SITE_FILE_BYTES, sniffType } from './review-files.ts';
import { BODY_MAX, moveCard, type MoveInput } from './review-move.ts';
import { approvePage, approveQueued, listBoard, listQueue, queuePage, unqueuePage } from './review-queue.ts';
import { canApproveReview } from './permissions.ts';
import { db, guard, hit, isReviewSite, json, nowOf, sameOrigin, sessionEmail, type Env, type Query, type Row } from './shared.ts';

// BODY_MAX lives in review-move.ts, which the move route imports, so the two modules do not import each other.
export { BODY_MAX };
export const ANCHOR_BYTES = 8_192;
export const WRITES_PER_MINUTE = 30;
/** The most a write request may carry: a full comment and anchor fit well inside it. */
const REQUEST_MAX = 64_000;
const OPEN_ITEM = '/open-item/';
const OPEN_ITEM_MAX = 300;
export const STATUSES = ['draft', 'in_progress', 'approved', 'live'] as const;
export type ReviewStatus = typeof STATUSES[number];

export interface AttachmentMeta { id: string; filename: string; type: string; size: number; url: string }
export interface ReviewComment {
  id: string; page: string; anchor: Record<string, unknown>; body: string; author: string | null; mine: boolean; created_at: string;
  /** Left on the review site (true) or on the live site (false). */
  onReview: boolean;
  /** Only when the comment has complete files. */
  attachments?: AttachmentMeta[];
}
export interface StatusRow { page: string; status: ReviewStatus; author: string | null; created_at: string }
export interface SignoffRow { page: string; approved: boolean; author: string | null; created_at: string }
export interface ReviewState {
  /** Keyed by keyOf(pathOf(page)). */
  status: Record<string, StatusRow>;
  /** Keyed like status, except /open-item/ keys, which are kept as stored. */
  signoff: Record<string, SignoffRow>;
  /** Open comments per page key. */
  counts: Record<string, number>;
}

const refuse = (status: number, message: string, headers: Record<string, string> = {}) => json({ ok: false, message }, status, headers);
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && ['42P01', '42703'].includes(String((err as { code?: string }).code));
const MIGRATE = 'The review needs the database migration. Run it (INSTALL.md step 3), then reload.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (v: unknown): string | null => (typeof v === 'string' && UUID.test(v.trim()) ? v.trim().toLowerCase() : null);
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => {
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
};
/** The key a page is matched by. A stored page pathOf cannot read (old imported history) matches on its own text. */
const pageKey = (raw: unknown): string => keyOf(pathOf(raw) ?? String(raw ?? '').trim());
const signoffKey = (raw: unknown): string => (String(raw ?? '').startsWith(OPEN_ITEM) ? String(raw) : pageKey(raw));
const fileUrl = (id: string) => `/admin/api/review?file=${id}`;
// Sorts as created_at does, to the microsecond, whatever the driver makes of a timestamp.
const SORT_KEY = `to_char(created_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') AS sk`;
const OPEN = 'NOT resolved AND deleted_at IS NULL';
const COMMENT_COLS = 'id::text AS id, page, anchor, body, author, author_email, on_review, created_at';

function attachmentOf(r: Row): AttachmentMeta {
  const id = String(r.id);
  return { id, filename: String(r.filename ?? ''), type: String(r.type ?? ''), size: Number(r.size) || 0, url: fileUrl(id) };
}

function commentOf(r: Row, email: string | null | undefined, files: AttachmentMeta[] = []): ReviewComment {
  const anchor = r.anchor && typeof r.anchor === 'object' ? r.anchor as Record<string, unknown> : {};
  const c: ReviewComment = {
    id: String(r.id), page: String(r.page), anchor, body: String(r.body), author: str(r.author),
    mine: !!email && r.author_email === email, created_at: iso(r.created_at), onReview: r.on_review === true
  };
  if (files.length) c.attachments = files;
  return c;
}

/** The open comments, oldest first: of one page (matched by keyOf(pathOf(page))) when page is given, else all. mine is
 * true for the ones email posted. where narrows to the comments left on the review site, on the live site, or all. */
export async function openComments(q: Query, page?: string, email?: string | null, where: 'review' | 'live' | 'all' = 'all'): Promise<ReviewComment[]> {
  const rows = await q(`SELECT ${COMMENT_COLS} FROM a_review_comments WHERE ${OPEN} ORDER BY created_at, id`, []);
  const key = page ? pageKey(page) : null;
  const picked = rows.filter(r => (key === null || pageKey(r.page) === key) && (where === 'all' || (r.on_review === true) === (where === 'review')));
  if (!picked.length) return [];
  const files = await q(
    `SELECT f.id::text AS id, f.comment_id::text AS comment_id, f.filename, f.type, f.size
     FROM a_review_files f JOIN a_review_comments c ON c.id = f.comment_id
     WHERE f.complete AND NOT c.resolved AND c.deleted_at IS NULL ORDER BY f.created_at, f.id`, []);
  const byComment = new Map<string, AttachmentMeta[]>();
  for (const f of files) {
    const list = byComment.get(String(f.comment_id)) ?? [];
    list.push(attachmentOf(f));
    byComment.set(String(f.comment_id), list);
  }
  return picked.map(r => commentOf(r, email, byComment.get(String(r.id))));
}

/** Marks an open comment resolved by `by` (an email, or an agent's name). False when there is no such open comment. */
export async function resolveComment(q: Query, id: string, by: string, now: Date): Promise<boolean> {
  const key = idOf(id);
  if (!key) return false;
  const rows = await q(
    `UPDATE a_review_comments SET resolved = true, resolved_at = $3::timestamptz, resolved_by = $2::text
     WHERE id = $1::uuid AND ${OPEN} RETURNING id`, [key, by, now.toISOString()]);
  return rows.length > 0;
}

/** The latest row per key, created_at then id deciding, across every spelling of a key. */
function latest<T>(rows: Row[], keyFn: (page: unknown) => string, shape: (r: Row) => T): Record<string, T> {
  const best = new Map<string, Row>();
  for (const r of rows) {
    const k = keyFn(r.page), b = best.get(k);
    const sk = String(r.sk), id = String(r.id);
    if (!b || sk > String(b.sk) || (sk === String(b.sk) && id > String(b.id))) best.set(k, r);
  }
  return Object.fromEntries([...best].map(([k, r]) => [k, shape(r)]));
}

/** The latest status and sign-off per key, and the open comments per page key. */
export async function reviewState(q: Query): Promise<ReviewState> {
  const [status, signoff, counts] = await Promise.all([
    q(`SELECT DISTINCT ON (page) id::text AS id, page, status, author, created_at, ${SORT_KEY} FROM a_review_status ORDER BY page, created_at DESC, id DESC`, []),
    q(`SELECT DISTINCT ON (page) id::text AS id, page, approved, author, created_at, ${SORT_KEY} FROM a_review_signoff ORDER BY page, created_at DESC, id DESC`, []),
    q(`SELECT page, count(*)::int AS n FROM a_review_comments WHERE ${OPEN} GROUP BY page`, [])
  ]);
  const n = new Map<string, number>();
  for (const r of counts) { const k = pageKey(r.page); n.set(k, (n.get(k) ?? 0) + Number(r.n)); }
  return {
    status: latest(status, pageKey, r => ({ page: String(r.page), status: r.status as ReviewStatus, author: str(r.author), created_at: iso(r.created_at) })),
    signoff: latest(signoff, signoffKey, r => ({ page: String(r.page), approved: r.approved === true, author: str(r.author), created_at: iso(r.created_at) })),
    counts: Object.fromEntries(n)
  };
}

// ---------- Files ----------

const safeName = (v: unknown): string =>
  String(v ?? '').replace(/[^A-Za-z0-9._ -]+/g, '_').replace(/^[ .]+/, '').trim().slice(0, 120) || 'file';

async function serveFile(q: Query, raw: string): Promise<Response> {
  const id = idOf(raw);
  if (!id) return refuse(404, 'No such file.');
  const rows = await q(
    `SELECT f.filename, f.type, f.bytes FROM a_review_files f JOIN a_review_comments c ON c.id = f.comment_id
     WHERE f.id = $1::uuid AND f.complete AND f.bytes IS NOT NULL AND NOT c.resolved AND c.deleted_at IS NULL`, [id]);
  const r = rows[0];
  if (!r) return refuse(404, 'No such file.');
  const type = FILE_TYPES.includes(String(r.type)) ? String(r.type) : 'application/octet-stream';
  return new Response(new Uint8Array(r.bytes as Uint8Array), {
    status: 200,
    headers: {
      'content-type': type,
      'content-disposition': `inline; filename="${safeName(r.filename)}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff'
    }
  });
}

// ---------- Uploads ----------

export const FILENAME_MAX = 200;
/** An upload on no comment this old is abandoned; the next upload removes it. */
const ABANDONED_MS = 86_400_000;
const NOT_ACCEPTED = 'Only images (png, jpeg, gif, webp, heic) or PDF.';
const mb = (n: number) => `${Math.round(n / 1_000_000)} MB`;
const PART_TOO_BIG = `A part can be at most ${mb(PART_BYTES)}.`;
const hexBytes = (hex: unknown): Uint8Array => {
  const s = String(hex ?? '');
  const out = new Uint8Array(s.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
};

async function startUpload(q: Query, email: string, now: Date, params: URLSearchParams): Promise<Response> {
  await q(`DELETE FROM a_review_files WHERE comment_id IS NULL AND created_at < $1::timestamptz`, [new Date(now.getTime() - ABANDONED_MS).toISOString()]);
  const filename = (params.get('filename') ?? '').trim();
  if (!filename) return refuse(400, 'Name the file.');
  if (filename.length > FILENAME_MAX) return refuse(400, `A file name can be at most ${FILENAME_MAX} characters.`);
  const rawSize = params.get('size') ?? '';
  const size = /^[0-9]{1,15}$/.test(rawSize) ? Number(rawSize) : 0;
  if (!Number.isSafeInteger(size) || size < 1) return refuse(400, 'size must be the file size in bytes, a whole number of 1 or more.');
  if (size > FILE_BYTES) return refuse(413, `A file can be at most ${mb(FILE_BYTES)}.`);
  const stored = Number((await q(`SELECT coalesce(sum(octet_length(bytes)), 0)::bigint AS n FROM a_review_files`, []))[0]?.n ?? 0);
  if (stored + size > SITE_FILE_BYTES) return refuse(413, `This file does not fit: the site's review files may hold ${mb(SITE_FILE_BYTES)} together.`);
  const parts = Math.ceil(size / PART_BYTES);
  const r = (await q(
    `INSERT INTO a_review_files (filename, size, parts, parts_received, complete, uploaded_by, created_at)
     VALUES ($1::text, $2::int, $3::int, 0, false, $4::text, $5::timestamptz) RETURNING id::text AS id`,
    [filename, size, parts, email, now.toISOString()]))[0]!;
  return json({ ok: true, id: String(r.id), parts, partBytes: PART_BYTES }, 201);
}

async function receivePart(q: Query, email: string, request: Request, params: URLSearchParams): Promise<Response> {
  const gone = () => refuse(404, 'No such upload, or it is already complete.');
  const id = idOf(params.get('id'));
  if (!id) return gone();
  const rawN = params.get('n') ?? '';
  if (!/^[0-9]{1,6}$/.test(rawN)) return refuse(400, 'n must be the part number, counting from 0.');
  const n = Number(rawN);
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > PART_BYTES) return refuse(413, PART_TOO_BIG);
  const mine = `id = $1::uuid AND uploaded_by = $2::text AND NOT complete`;
  const row = (await q(`SELECT size, parts, parts_received, coalesce(octet_length(bytes), 0)::int AS have FROM a_review_files WHERE ${mine}`, [id, email]))[0];
  if (!row) return gone();
  const outOfOrder = (received: number) => json({ ok: false, message: `Send part ${received} next.`, received }, 409);
  if (n !== Number(row.parts_received)) return outOfOrder(Number(row.parts_received));
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > PART_BYTES) return refuse(413, PART_TOO_BIG);
  if (Number(row.have) + body.length > Number(row.size)) return refuse(413, 'That part goes past the size the upload declared.');
  // parts_received = n in the same statement, so two requests for one part cannot both append.
  const done = (await q(
    `UPDATE a_review_files SET bytes = coalesce(bytes, ''::bytea) || $3::bytea, parts_received = parts_received + 1
     WHERE ${mine} AND parts_received = $4::int
     RETURNING parts_received, parts, size, octet_length(bytes)::int AS have, encode(substring(bytes from 1 for 16), 'hex') AS head`,
    [id, email, body, n]))[0];
  if (!done) {
    const now = (await q(`SELECT parts_received FROM a_review_files WHERE ${mine}`, [id, email]))[0];
    return now ? outOfOrder(Number(now.parts_received)) : gone();
  }
  const received = Number(done.parts_received), size = Number(done.size);
  if (received < Number(done.parts)) return json({ ok: true, id, received });
  if (Number(done.have) !== size) {
    await q(`DELETE FROM a_review_files WHERE id = $1::uuid`, [id]);
    return refuse(400, `The file arrived with ${Number(done.have)} bytes, not the ${size} its upload declared. Send it again.`);
  }
  const type = sniffType(hexBytes(done.head));
  if (!type) {
    await q(`DELETE FROM a_review_files WHERE id = $1::uuid`, [id]);
    return refuse(415, NOT_ACCEPTED);
  }
  await q(`UPDATE a_review_files SET complete = true, type = $2::text WHERE id = $1::uuid`, [id, type]);
  return json({ ok: true, id, received, complete: true, type, size });
}

// ---------- Writes ----------

type Body = Record<string, unknown>;
async function readBody(request: Request): Promise<Body | string> {
  const raw = await request.text();
  if (raw.length > REQUEST_MAX) return 'That request is too large.';
  try {
    const v: unknown = JSON.parse(raw);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Body;
  } catch { /* said below */ }
  return 'Send the change as JSON.';
}

async function postComment(q: Query, email: string, now: Date, b: Body, onReview: boolean): Promise<Response> {
  const body = typeof b.body === 'string' ? b.body.trim() : '';
  if (!body) return refuse(400, 'Write the comment first.');
  if (body.length > BODY_MAX) return refuse(400, `A comment can be at most ${BODY_MAX} characters.`);
  const anchor = b.anchor;
  if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) return refuse(400, 'The comment needs an anchor: where on the page it points.');
  const anchorJson = JSON.stringify(anchor);
  if (new TextEncoder().encode(anchorJson).length > ANCHOR_BYTES) return refuse(400, 'The anchor is too large.');
  const page = typeof b.page === 'string' ? pathOf(b.page) : null;
  if (!page) return refuse(400, 'That is not a page of the site.');
  const vw = b.viewportWidth;
  const viewport = typeof vw === 'number' && Number.isInteger(vw) && vw > 0 && vw <= 100_000 ? vw : null;
  let ids: string[] = [];
  if (b.attachments !== undefined && b.attachments !== null) {
    if (!Array.isArray(b.attachments)) return refuse(400, 'attachments must be a list of file ids.');
    if (b.attachments.length > FILES_PER_COMMENT) return refuse(400, `A comment can carry at most ${FILES_PER_COMMENT} files.`);
    for (const a of b.attachments) {
      const id = idOf(a);
      if (!id) return refuse(400, 'An attachment is not a file id.');
      if (!ids.includes(id)) ids.push(id);
    }
  }
  const author = email.split('@')[0] || email;
  const params: unknown[] = [page, anchorJson, body, author, email, viewport, now.toISOString(), onReview];
  const cols = 'page, anchor, body, author, author_email, viewport_width, created_at, on_review';
  const vals = '$1::text, $2::jsonb, $3::text, $4::text, $5::text, $6::int, $7::timestamptz, $8::bool';
  let rows: Row[];
  if (!ids.length) {
    rows = await q(`INSERT INTO a_review_comments (${cols}) VALUES (${vals}) RETURNING ${COMMENT_COLS}`, params);
  } else {
    // One statement: the comment is stored only when every named file is complete and on no comment, and those files
    // then point at it.
    const list = ids.map((_, i) => `$${params.length + 1 + i}::uuid`).join(', ');
    rows = await q(
      `WITH ok AS (SELECT count(*)::int AS n FROM a_review_files WHERE id IN (${list}) AND complete AND comment_id IS NULL),
       c AS (INSERT INTO a_review_comments (${cols}) SELECT ${vals} WHERE (SELECT n FROM ok) = ${ids.length} RETURNING ${COMMENT_COLS}),
       f AS (UPDATE a_review_files SET comment_id = c.id::uuid FROM c
             WHERE a_review_files.id IN (${list}) AND a_review_files.complete AND a_review_files.comment_id IS NULL RETURNING a_review_files.id)
       SELECT c.*, (SELECT count(*)::int FROM f) AS attached FROM c`, [...params, ...ids]);
    if (!rows.length) return refuse(400, 'An attachment is not a finished upload, or is already on another comment.');
  }
  const row = rows[0]!;
  const files = ids.length
    ? (await q(`SELECT id::text AS id, filename, type, size FROM a_review_files WHERE comment_id = $1::uuid AND complete ORDER BY created_at, id`, [row.id])).map(attachmentOf)
    : [];
  return json({ ok: true, comment: commentOf(row, email, files) }, 201);
}

async function deleteComment(q: Query, email: string, now: Date, b: Body): Promise<Response> {
  const id = idOf(b.id);
  if (!id) return refuse(404, 'No such comment.');
  const done = await q(
    `UPDATE a_review_comments SET deleted_at = $3::timestamptz WHERE id = $1::uuid AND author_email = $2::text AND deleted_at IS NULL RETURNING id`,
    [id, email, now.toISOString()]);
  if (done.length) return json({ ok: true, id, deleted: true });
  const there = await q(`SELECT 1 FROM a_review_comments WHERE id = $1::uuid AND deleted_at IS NULL`, [id]);
  return there.length ? refuse(403, 'Only the person who posted a comment can delete it.') : refuse(404, 'No such comment.');
}

async function postStatus(q: Query, email: string, now: Date, b: Body): Promise<Response> {
  const page = typeof b.page === 'string' ? pathOf(b.page) : null;
  if (!page) return refuse(400, 'That is not a page of the site.');
  const status = b.status;
  if (typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) return refuse(400, 'status must be draft, in_progress, approved or live.');
  const r = (await q(
    `INSERT INTO a_review_status (page, status, author, created_at) VALUES ($1::text, $2::text, $3::text, $4::timestamptz)
     RETURNING id::text AS id, page, status, author, created_at`, [page, status, email.split('@')[0] || email, now.toISOString()]))[0]!;
  return json({ ok: true, row: { id: String(r.id), page: String(r.page), status: r.status, author: str(r.author), created_at: iso(r.created_at) } }, 201);
}

async function postSignoff(q: Query, email: string, now: Date, b: Body): Promise<Response> {
  const raw = typeof b.page === 'string' ? b.page.trim() : '';
  if (!raw.startsWith('/')) return refuse(400, 'page must be a path that starts with /.');
  if (typeof b.approved !== 'boolean') return refuse(400, 'approved must be true or false.');
  const page = raw.startsWith(OPEN_ITEM) ? (raw.length > OPEN_ITEM.length && raw.length <= OPEN_ITEM_MAX ? raw : null) : pathOf(raw);
  if (!page) return refuse(400, 'That is not a page of the site or an open item.');
  const r = (await q(
    `INSERT INTO a_review_signoff (page, approved, author, created_at) VALUES ($1::text, $2::bool, $3::text, $4::timestamptz)
     RETURNING id::text AS id, page, approved, author, created_at`, [page, b.approved, email.split('@')[0] || email, now.toISOString()]))[0]!;
  return json({ ok: true, row: { id: String(r.id), page: String(r.page), approved: r.approved === true, author: str(r.author), created_at: iso(r.created_at) } }, 201);
}

/** Opening the board, after the reply and when no build holds the lease: a build waiting for its deploy (status
 * published) whose last start is over BOARD_CONFIRM_MS old has its review deployment read (checkPublished), so a missed
 * deployment_status is caught within minutes; then maybeBuild runs, and decides whether anything changed, when that read
 * confirmed the build (so a rerun asked for during the deploy runs), when rerun is set, or when the last build started
 * over BOARD_STALE_MS ago (or never). Off without GitHub settings. */
export const BOARD_CONFIRM_MS = 2 * 60_000;
export const BOARD_STALE_MS = 10 * 60_000;
async function buildWhenStale(q: Query, env: Env): Promise<void> {
  if (!String(env.GITHUB_TOKEN ?? '').trim() || !String(env.GITHUB_REPO ?? '').trim()) return;
  const now = nowOf(env);
  const r = (await q(`SELECT status, last_started, lease_until, rerun FROM a_review_site WHERE id = 1`, []))[0];
  const time = (v: unknown) => (v === null || v === undefined ? null : new Date(v instanceof Date ? v : String(v)).getTime());
  const started = time(r?.last_started), lease = time(r?.lease_until);
  // A building status whose lease ran out is a build that stopped (its function ended), not one that is running.
  if (r?.status === 'building' && lease !== null && lease >= now.getTime()) return;
  const check = r?.status === 'published' && started !== null && now.getTime() - started > BOARD_CONFIRM_MS;
  const stale = started === null || now.getTime() - started > BOARD_STALE_MS || r?.rerun === true;
  if (!check && !stale) return;
  // A failed status read is logged after the build rule has had its turn, so it never stops a stale build.
  await inBackground(env, 'the review build from the board', async () => {
    let failed: unknown = null;
    let confirmed = false;
    if (check) {
      confirmed = (await checkPublished(q, env, now).catch(err => { failed = err ?? new Error('The status read failed.'); return null; })) !== null;
    }
    if (stale || confirmed) await maybeBuild(q, env, now, 'board');
    if (failed) throw failed;
  });
}

/** GET ?action=changes. The live page is read from this request's own origin: the board is read on Production, which is
 * served from the live site's host. The review deploy never fetches a page, so it is checked first: page= answers the
 * stored result of this build, and pr= answers no page part and the cached commits and files only. */
async function getChanges(q: Query, env: Env, params: URLSearchParams, liveOrigin: string): Promise<Response> {
  const pageParam = params.get('page');
  if (pageParam !== null && params.get('pr') === null) {
    const path = pathOf(pageParam);
    const build = String(env.VERCEL_GIT_COMMIT_SHA ?? '').trim();
    return json({ ok: true, page: isReviewSite(env) && path && build ? await readBuildChanges(q, build, path) : null });
  }
  const raw = params.get('pr') ?? '';
  if (!/^[0-9]{1,9}$/.test(raw)) return refuse(400, 'pr must be a pull request number.');
  const answer = isReviewSite(env)
    ? await cachedChanges(q, Number(raw), Boolean(params.get('path')), nowOf(env))
    : await changesFor(q, env, Number(raw), params.get('path') || null, liveOrigin, nowOf(env));
  return answer ? json({ ok: true, ...answer }) : refuse(404, 'That pull request has no such page on the board.');
}

async function read(q: Query, env: Env, email: string, params: URLSearchParams, action: string, liveOrigin: string): Promise<Response> {
  const file = params.get('file');
  if (file !== null) return serveFile(q, file);
  if (action === 'changes') return getChanges(q, env, params, liveOrigin);
  if (action === 'state') return json({ ok: true, ...(await reviewState(q)) });
  if (action === 'board') {
    const res = json({ ok: true, ...(await listBoard(q, nowOf(env))), reviewUrl: String(env.ANALYTICS_REVIEW_URL ?? '').trim() || null });
    await buildWhenStale(q, env);
    return res;
  }
  if (action === 'queue') return json({ ok: true, ...(await listQueue(q)), reviewUrl: String(env.ANALYTICS_REVIEW_URL ?? '').trim() || null });
  // A page's overlay shows the comments of the deploy it is on: review comments on the review site, live ones elsewhere.
  const page = params.get('page') || undefined;
  return json({ ok: true, comments: await openComments(q, page, email, page ? (isReviewSite(env) ? 'review' : 'live') : 'all') });
}

/** A one-time link that signs this person in on the review site and opens page there (auth.ts mintHandoff). */
async function postHandoff(q: Query, env: Env, email: string, now: Date, b: Body): Promise<Response> {
  const raw = String(env.ANALYTICS_REVIEW_URL ?? '').trim();
  if (!raw) return refuse(409, 'No review site is set for this site.');
  const origin = reviewOrigin(env);
  if (!origin) return refuse(409, 'The review site address is not an https address. Check ANALYTICS_REVIEW_URL in the site settings.');
  const page = typeof b.page === 'string' ? pathOf(b.page) : null;
  if (!page) return refuse(400, 'That is not a page of the site.');
  const next = b.changes === true ? `${page}?_4sa_changes=1` : page;
  return json({ ok: true, url: await mintHandoff(q, env, origin, email, next, now) });
}

const NO_APPROVE = 'Only someone who may approve can do that.';

/** POST ?action=move: a drop on the review board (review-move.ts moveCard). */
async function postMove(q: Query, email: string, now: Date, b: Body): Promise<Response> {
  if (!canApproveReview(email)) return refuse(403, NO_APPROVE);
  if (!Number.isInteger(b.pr) || typeof b.head !== 'string' || typeof b.to !== 'string') return refuse(400, 'Send pr, head and to.');
  const input: MoveInput = { pr: b.pr as number, head: b.head, to: b.to as MoveInput['to'] };
  if (b.note !== undefined && b.note !== null) input.note = typeof b.note === 'string' ? b.note : '';
  if (Array.isArray(b.commentIds) && b.commentIds.every(x => typeof x === 'string')) input.commentIds = b.commentIds as string[];
  const r = await moveCard(q, input, email, now);
  return r.ok ? json({ ok: true, card: r.card }) : json({ ok: false, code: r.code, message: r.message }, r.status);
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method, params = url.searchParams, action = params.get('action') || '';
  if (method !== 'GET' && method !== 'POST') return refuse(405, 'Use GET or POST.', { allow: 'GET, POST' });
  if (method === 'POST' && !sameOrigin(request)) return refuse(403, 'Review from the site itself.');
  const email = await sessionEmail(request, env);
  // On the review site the key ends with the session: a 401 here clears it (keyClear is empty elsewhere).
  if (!email) return withCookies(refuse(401, 'Sign in to review.'), ...keyClear(env));
  const q = db(env);
  if (method === 'GET') {
    // On the review site every 200 read renews the key, as me does (empty elsewhere).
    const res = await read(q, env, email, params, action, url.origin);
    return res.status === 200 ? withCookies(res, ...await reviewKeyCookies(q, env)) : res;
  }
  // A part is not a write of its own: its upload was counted, and a 10 MB file takes four parts.
  if (action === 'part') return receivePart(q, email, request, params);
  const now = nowOf(env);
  if (await hit(q, 'review', 60_000, now) > WRITES_PER_MINUTE) return refuse(429, `More than ${WRITES_PER_MINUTE} review changes in a minute. Wait a moment and try again.`);
  if (action === 'upload') return startUpload(q, email, now, params);
  const b = await readBody(request);
  if (typeof b === 'string') return refuse(400, b);
  switch (action) {
    case 'comment': return postComment(q, email, now, b, isReviewSite(env));
    case 'delete': return deleteComment(q, email, now, b);
    case 'resolve': {
      const id = idOf(b.id);
      if (!id || !(await resolveComment(q, id, email, now))) return refuse(404, 'That comment is not open.');
      return json({ ok: true, id, resolved: true });
    }
    case 'status': return postStatus(q, email, now, b);
    case 'signoff': return postSignoff(q, email, now, b);
    case 'queue': {
      const r = await queuePage(q, email, now, { path: b.path as string, title: b.title as string, kind: b.kind as string, branch: b.branch as string, note: b.note as string | undefined });
      return typeof r === 'string' ? refuse(400, r) : json({ ok: true, row: r }, 201);
    }
    case 'unqueue':
      return typeof b.path === 'string' && await unqueuePage(q, b.path, now) ? json({ ok: true, removed: true }) : refuse(404, 'That page is not in the review queue.');
    case 'approve': {
      if (!canApproveReview(email)) return refuse(403, NO_APPROVE);
      if (typeof b.approved !== 'boolean') return refuse(400, 'approved must be true or false.');
      if (b.pr !== undefined) {
        const page = Number.isInteger(b.pr) && typeof b.path === 'string' ? await approvePage(q, b.pr as number, b.path, b.approved, email, now) : null;
        return page ? json({ ok: true, page }) : refuse(404, 'That pull request has no such page.');
      }
      const row = typeof b.path === 'string' ? await approveQueued(q, b.path, b.approved, email, now) : null;
      return row ? json({ ok: true, row }) : refuse(404, 'That page is not in the review queue.');
    }
    case 'handoff': return postHandoff(q, env, email, now, b);
    case 'move': return postMove(q, email, now, b);
    default: return refuse(400, 'That is not a review request.');
  }
}

export async function reviewRoute(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    try {
      return await route(request, env);
    } catch (err) {
      if (NOT_MIGRATED(err)) return refuse(503, MIGRATE);
      throw err;
    }
  });
}

/** GET /admin/api/review/site: public, review deploy only. 200 { ok: true, sha }, the commit this deploy was built from
 * (null when the host does not say), so the rebuild script can tell its push is the one being served. No session. 404 on
 * any other deploy, so the live site never answers it. */
export async function reviewSite(request: Request, env: Env): Promise<Response> {
  if (!isReviewSite(env)) return refuse(404, 'No such route.');
  if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(405, 'Use GET.', { allow: 'GET, HEAD' });
  return json({ ok: true, sha: String(env.VERCEL_GIT_COMMIT_SHA ?? '').trim() || null }, 200, { 'cache-control': 'no-store' });
}

export default reviewRoute;
