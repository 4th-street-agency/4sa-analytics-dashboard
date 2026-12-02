// The moves behind each drop on the review board. A lane is worked out from facts (review-queue.ts listBoard), so a drop
// does the thing that puts the card in that lane, and the board then reads it back:
//   approved        approves every open row of the pull request at its head, as approvePage does. From needs_changes it
//                   also marks the card's open review comments resolved.
//   on_review_site  from approved, takes the approvals off; from needs_changes, marks the card's open review comments
//                   resolved, and takes the approvals off too when every page is approved at the head (else the card would
//                   land in Approved). Partial approvals stay: they already leave the card On the review site.
//   needs_changes   adds one open review comment, the note, on the card's first page, anchored to the page rather than a
//                   spot ({ "type": "page" }). From approved it also takes the approvals off.
// Draft, Shipped and No page to review come from GitHub, so nothing moves into or out of them.
// A move acts on the pull request as the board read it. The card is read first: a head other than the one the mover saw is
// refused, and so is a set of comment ids other than the open set the mover confirmed, so a comment that came in after the
// board was read is never resolved by a confirm that did not see it. Then every write is one statement whose queue update
// matches only when every open row of the pull request carries the head that was sent (a sync writes a new head one row at
// a time); the comment writes run only when that update touched a row. So a head that moves, even part way, between the read
// and the write changes nothing and is answered as a moved head.
// A card's comments are listBoard's openCommentIds: open (not resolved, not deleted) comments left on the review site whose
// page key (keyOf(pathOf(page))) is one of the card's page keys. Comments belong to a page, not a pull request, so two pull
// requests that change one page share them.
import { listBoard, type Column, type PrCard } from './review-queue.ts';
import type { Query } from './shared.ts';

/** The longest comment, and so the longest note. review.ts re-exports it. */
export const BODY_MAX = 5_000;

export interface MoveInput { pr: number; head: string; to: Column; note?: string; commentIds?: string[] }
export type MoveResult =
  | { ok: true; card: PrCard }
  | { ok: false; status: 400 | 404 | 409; code: 'head' | 'comments' | 'lane' | 'note' | 'missing'; message: string };

/** Where a card in each lane may be dropped. */
export const MOVES: Record<Column, Column[]> = {
  draft: [],
  on_review_site: ['approved', 'needs_changes'],
  needs_changes: ['approved', 'on_review_site'],
  approved: ['on_review_site', 'needs_changes'],
  shipped: [],
  no_page: []
};

/** Why nothing moves into (or out of) these lanes. */
export const REFUSED: Record<'draft' | 'shipped' | 'no_page', string> = {
  draft: 'Draft comes from GitHub.',
  shipped: 'Shipped means the pull request is merged, which happens in GitHub on the Owner\'s yes.',
  no_page: 'No page to review comes from GitHub.'
};

const HEAD_MOVED = 'This pull request changed. The board has refreshed.';
const NEW_COMMENTS = 'New comments came in. The board has refreshed.';
const SITE_WIDE = 'A site-wide change has no page to note this on. Leave a comment on the review site instead.';
const NO_LANE = 'That is not a lane on the board.';
const MISSING = 'That pull request is not on the board.';
const PAGE_ANCHOR = { type: 'page' };
const OPEN = `state NOT IN ('shipped', 'removed')`;
/** An open row of the PR that is not approved at its own head, read as review-queue.ts pageCardOf reads approval. */
const NOT_APPROVED = `o.approved_at IS NULL OR o.approved_head IS DISTINCT FROM o.head_sha`;

const isRefused = (c: string): c is keyof typeof REFUSED => Object.prototype.hasOwnProperty.call(REFUSED, c);
const nameOf = (email: string): string => email.split('@')[0] || email;
const no = (status: 400 | 404 | 409, code: 'head' | 'comments' | 'lane' | 'note' | 'missing', message: string): MoveResult => ({ ok: false, status, code, message });
/** True when sent names exactly the ids in open, each once, in any order. */
function sameSet(sent: unknown, open: string[]): sent is string[] {
  if (!Array.isArray(sent) || sent.length !== open.length || !sent.every(x => typeof x === 'string')) return false;
  const want = new Set(open.map(x => x.toLowerCase()));
  const got = new Set((sent as string[]).map(x => x.toLowerCase()));
  return got.size === want.size && [...got].every(x => want.has(x));
}

/** Moves a card to another lane by doing what puts it there. email is the mover's, kept as approvePage and the Resolve
 * button and postComment keep it. */
export async function moveCard(q: Query, input: MoveInput, email: string, now: Date): Promise<MoveResult> {
  const card = (await listBoard(q, now)).cards.find(c => c.pr === input.pr);
  if (!card) return no(404, 'missing', MISSING);
  if (input.head !== card.head) return no(409, 'head', HEAD_MOVED);
  const from = card.column, to = input.to;
  if (to === from) return { ok: true, card };
  if (isRefused(to)) return no(409, 'lane', REFUSED[to]);
  if (isRefused(from)) return no(409, 'lane', REFUSED[from]);
  if (!(MOVES[from] ?? []).includes(to)) return no(409, 'lane', NO_LANE);

  const approve = to === 'approved';
  const clear = from === 'approved';
  // From Needs changes to On the review site: approvals on every page would land the card in Approved, so they come off.
  const clearIfFull = from === 'needs_changes' && to === 'on_review_site';
  const resolve = from === 'needs_changes';
  let note: string | null = null;
  if (to === 'needs_changes') {
    const page = card.pages[0];
    if (!page) return no(409, 'lane', SITE_WIDE);
    note = typeof input.note === 'string' ? input.note.trim() : '';
    if (!note) return no(400, 'note', 'Write what needs changing first.');
    if (note.length > BODY_MAX) return no(400, 'note', `A note can be at most ${BODY_MAX} characters.`);
  }
  if (resolve && !sameSet(input.commentIds, card.openCommentIds)) return no(409, 'comments', NEW_COMMENTS);
  const ids = resolve ? card.openCommentIds : [];

  // One statement. Its queue update matches only when every open row of the PR carries the head that was sent; the comment
  // writes depend on that update's rows, so when the head has moved since the read (on any row) nothing at all is written.
  const at = now.toISOString();
  const p: unknown[] = [input.pr, card.head, at];
  const arg = (v: unknown): string => { p.push(v); return `$${p.length}`; };
  const parts: string[] = [];
  let set = 'updated_at = $3::timestamptz';
  if (approve) set += `, approved_by = ${arg(nameOf(email))}::text, approved_at = $3::timestamptz, approved_head = head_sha`;
  else if (clear) set += ', approved_by = NULL, approved_at = NULL, approved_head = NULL';
  else if (clearIfFull) {
    parts.push(`f AS (SELECT NOT EXISTS (SELECT 1 FROM a_review_queue o WHERE o.pr = $1::int AND o.${OPEN} AND (${NOT_APPROVED})) AS every_page)`);
    const keep = (col: string) => `${col} = CASE WHEN (SELECT every_page FROM f) THEN NULL ELSE ${col} END`;
    set += `, ${keep('approved_by')}, ${keep('approved_at')}, ${keep('approved_head')}`;
  }
  parts.push(`t AS (UPDATE a_review_queue SET ${set} WHERE pr = $1::int AND head_sha = $2::text AND ${OPEN}
    AND NOT EXISTS (SELECT 1 FROM a_review_queue o WHERE o.pr = $1::int AND o.${OPEN} AND o.head_sha IS DISTINCT FROM $2::text) RETURNING pr)`);
  if (ids.length) {
    parts.push(`c AS (UPDATE a_review_comments SET resolved = true, resolved_at = $3::timestamptz, resolved_by = ${arg(email)}::text
      WHERE id = ANY(${arg(ids)}::uuid[]) AND NOT resolved AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM t) RETURNING id)`);
  }
  if (note !== null) {
    parts.push(`n AS (INSERT INTO a_review_comments (page, anchor, body, author, author_email, created_at, on_review)
      SELECT ${arg(card.pages[0]!.path)}::text, ${arg(JSON.stringify(PAGE_ANCHOR))}::jsonb, ${arg(note)}::text, ${arg(nameOf(email))}::text, ${arg(email)}::text, $3::timestamptz, true
      WHERE EXISTS (SELECT 1 FROM t) RETURNING id)`);
  }
  const done = (await q(`WITH ${parts.join(',\n')} SELECT (SELECT count(*)::int FROM t) AS moved`, p))[0];
  if (!Number(done?.moved)) return no(409, 'head', HEAD_MOVED);
  const after = (await listBoard(q, now)).cards.find(c => c.pr === input.pr);
  return after ? { ok: true, card: after } : no(404, 'missing', MISSING);
}
