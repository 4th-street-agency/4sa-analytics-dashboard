// The moves behind each drop on the review board (core/server/review-move.ts): approve, take approvals off, resolve the
// card's open review comments, or add a "What needs changing?" note. Pull requests and pages here are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BODY_MAX, MOVES, REFUSED, moveCard, type MoveInput } from '../server/review-move.ts';
import { listBoard, setReasons, syncPrs, type PrSnapshot } from '../server/review-queue.ts';
import { openComments, reviewRoute } from '../server/review.ts';
import type { Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, signIn, SITE } from './helpers.ts';

const EMAIL = 'person@sample.test';
const HEAD_MOVED = 'This pull request changed. The board has refreshed.';
const NEW_COMMENTS = 'New comments came in. The board has refreshed.';
const SITE_WIDE = 'A site-wide change has no page to note this on. Leave a comment on the review site instead.';

const snap = (pr: number, over: Partial<PrSnapshot> = {}): PrSnapshot => ({
  pr, title: `Change ${pr}`, url: `https://example.test/pull/${pr}`, author: 'someone', draft: false, head: `h${pr}`, state: 'open', mergedAt: null,
  pages: [{ path: '/a', kind: 'changed' }, { path: '/b', kind: 'new' }], siteWide: false, inSrc: true, reason: null, ...over
});

/** A database with PR 1 (pages /a and /b) built at its head, so its card is On the review site. */
async function board(more: PrSnapshot[] = [], built: number[] = []) {
  const { q } = await newDb();
  await syncPrs(q, [snap(1), ...more], NOW);
  await setReasons(q, new Map(), new Map([[1, 'h1'], ...built.map(n => [n, `h${n}`] as [number, string])]), NOW);
  return q;
}
const card = async (q: Query, pr = 1) => (await listBoard(q, NOW)).cards.find(c => c.pr === pr)!;
const comment = async (q: Query, page: string, over: { onReview?: boolean; resolved?: boolean; deleted?: boolean } = {}) =>
  String((await q(`INSERT INTO a_review_comments (page, anchor, body, on_review, resolved, deleted_at) VALUES ($1::text, '{"type":"pin"}', 'Fix this', $2::bool, $3::bool, $4::timestamptz) RETURNING id::text AS id`,
    [page, over.onReview ?? true, !!over.resolved, over.deleted ? NOW.toISOString() : null]))[0]!.id);
const isOpen = async (q: Query, id: string) => (await q(`SELECT NOT resolved AS open FROM a_review_comments WHERE id = $1::uuid`, [id]))[0]!.open === true;
const approvals = async (q: Query, pr = 1) => (await q(`SELECT path, approved_by, approved_head FROM a_review_queue WHERE pr = $1::int AND state NOT IN ('shipped', 'removed') ORDER BY path`, [pr]))
  .map(r => [r.path, r.approved_by, r.approved_head]);
const move = (q: Query, input: Partial<MoveInput> & { to: MoveInput['to'] }) => moveCard(q, { pr: 1, head: 'h1', ...input }, EMAIL, NOW);
/** A query function that runs `before` once, just ahead of the move's write (the statement that updates the queue). */
function racing(q: Query, before: (q: Query) => Promise<void>): Query {
  let done = false;
  return async (text, params) => {
    if (!done && /^\s*WITH\b/.test(text) && text.includes('UPDATE a_review_queue')) { done = true; await before(q); }
    return q(text, params);
  };
}

test('the lane rules are as the spec has them', () => {
  assert.deepEqual(MOVES, {
    draft: [], on_review_site: ['approved', 'needs_changes'], needs_changes: ['approved', 'on_review_site'], approved: ['on_review_site', 'needs_changes'], shipped: [], no_page: []
  });
  assert.deepEqual(REFUSED, {
    draft: 'Draft comes from GitHub.',
    shipped: 'Shipped means the pull request is merged, which happens in GitHub on the Owner\'s yes.',
    no_page: 'No page to review comes from GitHub.'
  });
  assert.equal(BODY_MAX, 5_000);
});

test('approve every page at the head', async () => {
  const q = await board();
  assert.equal((await card(q)).column, 'on_review_site');
  const r = await move(q, { to: 'approved' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.card.column, 'approved');
  assert.deepEqual(r.card.pages.map(p => [p.path, p.approved, p.approvedBy]), [['/a', true, 'person'], ['/b', true, 'person']]);
  assert.deepEqual(await approvals(q), [['/a', 'person', 'h1'], ['/b', 'person', 'h1']], 'approved_head is the head, by the name part of the email, as approvePage writes it');
});

test('a head that moved is refused and nothing changes', async () => {
  const q = await board();
  // The board was read at an older head.
  assert.deepEqual(await move(q, { head: 'h0', to: 'approved' }), { ok: false, status: 409, code: 'head', message: HEAD_MOVED });
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]]);
  // A push lands between the read and the write: the write carries the head, so it changes nothing.
  const pushed = racing(q, async q => { await q(`UPDATE a_review_queue SET head_sha = 'h1b' WHERE pr = 1`); });
  assert.deepEqual(await moveCard(pushed, { pr: 1, head: 'h1', to: 'approved' }, EMAIL, NOW), { ok: false, status: 409, code: 'head', message: HEAD_MOVED });
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]], 'no approval at the new head');
  // The same race on a move that resolves comments and on one that adds a note: no comment is resolved or added.
  const q2 = await board();
  const c1 = await comment(q2, '/a');
  const n0 = Number((await q2(`SELECT count(*)::int AS n FROM a_review_comments`))[0]!.n);
  const pushed2 = racing(q2, async q => { await q(`UPDATE a_review_queue SET head_sha = 'h1b' WHERE pr = 1`); });
  assert.equal((await moveCard(pushed2, { pr: 1, head: 'h1', to: 'approved', commentIds: [c1] }, EMAIL, NOW) as { code?: string }).code, 'head');
  assert.equal(await isOpen(q2, c1), true, 'the comment stays open');
  const q3 = await board();
  const pushed3 = racing(q3, async q => { await q(`UPDATE a_review_queue SET head_sha = 'h1b' WHERE pr = 1`); });
  assert.equal((await moveCard(pushed3, { pr: 1, head: 'h1', to: 'needs_changes', note: 'Shorter intro' }, EMAIL, NOW) as { code?: string }).code, 'head');
  assert.equal(Number((await q3(`SELECT count(*)::int AS n FROM a_review_comments`))[0]!.n), 0, 'no note is added');
  assert.equal(Number((await q2(`SELECT count(*)::int AS n FROM a_review_comments`))[0]!.n), n0);
});

test('a sync caught part way, with the new head on one page row only, is a moved head and nothing changes', async () => {
  // syncPrs writes a new head one page row at a time: /a still carries h1 when the move lands, /b already has h1b.
  const oneRow = (q: Query) => racing(q, async q => { await q(`UPDATE a_review_queue SET head_sha = 'h1b' WHERE pr = 1 AND path = '/b'`); });
  const q = await board();
  assert.deepEqual(await moveCard(oneRow(q), { pr: 1, head: 'h1', to: 'approved' }, EMAIL, NOW), { ok: false, status: 409, code: 'head', message: HEAD_MOVED });
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]], '/a, which still carries h1, is not approved either');
  const q2 = await board();
  const c1 = await comment(q2, '/a');
  const before = await q2(`SELECT path, updated_at FROM a_review_queue WHERE pr = 1 ORDER BY path`);
  assert.deepEqual(await moveCard(oneRow(q2), { pr: 1, head: 'h1', to: 'on_review_site', commentIds: [c1] }, EMAIL, new Date(NOW.getTime() + 60_000)),
    { ok: false, status: 409, code: 'head', message: HEAD_MOVED });
  assert.equal(await isOpen(q2, c1), true, 'the comment stays open');
  assert.deepEqual((await q2(`SELECT path, updated_at FROM a_review_queue WHERE pr = 1 ORDER BY path`)).map(r => r.updated_at), before.map(r => r.updated_at), 'no row is touched');
  const q3 = await board();
  assert.equal((await moveCard(oneRow(q3), { pr: 1, head: 'h1', to: 'needs_changes', note: 'Shorter intro' }, EMAIL, NOW) as { code?: string }).code, 'head');
  assert.equal(Number((await q3(`SELECT count(*)::int AS n FROM a_review_comments`))[0]!.n), 0, 'no note is added');
});

test('needs_changes to approved resolves the counted comments and approves', async () => {
  const q = await board();
  const a = await comment(q, '/a'), b = await comment(q, '/B/');
  const read = await card(q);
  assert.equal(read.column, 'needs_changes');
  assert.deepEqual(read.openCommentIds, [a, b], 'the card lists the ids it counts');
  assert.equal(read.openComments, 2);
  const r = await move(q, { to: 'approved', commentIds: [b, a.toUpperCase()] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.card.column, 'approved');
  assert.equal(r.card.openComments, 0);
  assert.deepEqual(await approvals(q), [['/a', 'person', 'h1'], ['/b', 'person', 'h1']]);
  const rows = await q(`SELECT id::text AS id, resolved, resolved_by, resolved_at FROM a_review_comments ORDER BY created_at, id`);
  for (const id of [a, b]) {
    const row = rows.find(x => x.id === id)!;
    assert.equal(row.resolved, true);
    assert.equal(row.resolved_by, EMAIL, 'resolved_by is the mover\'s email, as the Resolve button sets it');
    assert.ok(row.resolved_at);
  }
});

test('a comment set that does not match is refused and nothing is resolved', async () => {
  const q = await board();
  const a = await comment(q, '/a'), b = await comment(q, '/b');
  const stranger = '00000000-0000-4000-8000-000000000009';
  for (const commentIds of [[a], [a, b, stranger], [a, stranger], [a, a], [], undefined]) {
    const label = JSON.stringify(commentIds);
    assert.deepEqual(await move(q, { to: 'approved', commentIds }), { ok: false, status: 409, code: 'comments', message: NEW_COMMENTS }, label);
    assert.deepEqual(await move(q, { to: 'on_review_site', commentIds }), { ok: false, status: 409, code: 'comments', message: NEW_COMMENTS }, label);
  }
  assert.equal(await isOpen(q, a), true);
  assert.equal(await isOpen(q, b), true);
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]]);
  // A comment that arrives after the set was read is never resolved by the confirm that did not see it.
  let late = '';
  const arriving = racing(q, async q => { late = await comment(q, '/a'); });
  const r = await moveCard(arriving, { pr: 1, head: 'h1', to: 'on_review_site', commentIds: [a, b] }, EMAIL, NOW);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await isOpen(q, a), false);
  assert.equal(await isOpen(q, b), false);
  assert.equal(await isOpen(q, late), true, 'the late comment stays open');
  assert.equal(r.card.column, 'needs_changes', 'and it keeps the card in Needs changes');
});

test('a swap, one counted comment resolved elsewhere and one new comment in, keeps the count but is refused and nothing is resolved', async () => {
  const q = await board();
  const a = await comment(q, '/a'), b = await comment(q, '/b');
  const seen = (await card(q)).openCommentIds;
  assert.deepEqual(seen, [a, b]);
  // After the board was read: someone resolves a on the page, and a new comment comes in.
  await q(`UPDATE a_review_comments SET resolved = true, resolved_by = 'other@sample.test' WHERE id = $1::uuid`, [a]);
  const c = await comment(q, '/a');
  assert.equal((await card(q)).openComments, 2, 'the count is the same as when the board was read');
  for (const to of ['approved', 'on_review_site'] as const) {
    assert.deepEqual(await move(q, { to, commentIds: seen }), { ok: false, status: 409, code: 'comments', message: NEW_COMMENTS }, to);
  }
  assert.equal(await isOpen(q, b), true, 'the counted comment still open is not resolved');
  assert.equal(await isOpen(q, c), true, 'the new comment is not resolved');
  assert.equal((await q(`SELECT resolved_by FROM a_review_comments WHERE id = $1::uuid`, [a]))[0]!.resolved_by, 'other@sample.test');
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]]);
  assert.equal((await card(q)).column, 'needs_changes');
});

test('needs_changes to on_review_site takes the approvals off when every page is approved, and keeps partial ones', async () => {
  const q = await board();
  assert.ok((await move(q, { to: 'approved' })).ok);
  const c1 = await comment(q, '/a');
  assert.equal((await card(q)).column, 'needs_changes', 'a comment after the approval moves the card');
  const r = await move(q, { to: 'on_review_site', commentIds: [c1] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.card.column, 'on_review_site', 'not Approved: the drop said On the review site');
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]]);
  assert.equal(await isOpen(q, c1), false);
  // One of two pages approved: the card lands On the review site anyway, so that approval stays.
  const q2 = await board();
  await q2(`UPDATE a_review_queue SET approved_by = 'person', approved_at = $1::timestamptz, approved_head = head_sha WHERE pr = 1 AND path = '/a'`, [NOW.toISOString()]);
  const c2 = await comment(q2, '/b');
  const r2 = await move(q2, { to: 'on_review_site', commentIds: [c2] });
  assert.ok(r2.ok && r2.card.column === 'on_review_site', JSON.stringify(r2));
  assert.deepEqual(await approvals(q2), [['/a', 'person', 'h1'], ['/b', null, null]]);
  // An approval given at an earlier head does not count as approved, so it stays too.
  const q3 = await board();
  await q3(`UPDATE a_review_queue SET approved_by = 'person', approved_at = $1::timestamptz, approved_head = CASE WHEN path = '/a' THEN 'h0' ELSE head_sha END WHERE pr = 1`, [NOW.toISOString()]);
  const c3 = await comment(q3, '/a');
  const r3 = await move(q3, { to: 'on_review_site', commentIds: [c3] });
  assert.ok(r3.ok && r3.card.column === 'on_review_site', JSON.stringify(r3));
  assert.deepEqual(await approvals(q3), [['/a', 'person', 'h0'], ['/b', 'person', 'h1']]);
});

test('approved to on_review_site takes the approvals off', async () => {
  const q = await board();
  assert.ok((await move(q, { to: 'approved' })).ok);
  const r = await move(q, { to: 'on_review_site' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.card.column, 'on_review_site');
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]]);
  const at = await q(`SELECT approved_at FROM a_review_queue WHERE pr = 1`);
  assert.ok(at.every(x => x.approved_at === null));
});

test('needs_changes to on_review_site resolves only open review comments on the card\'s pages', async () => {
  const q = await board([snap(2, { pages: [{ path: '/c', kind: 'new' }] })], [2]);
  const mine = await comment(q, '/a');
  const live = await comment(q, '/a', { onReview: false });
  const other = await comment(q, '/c');
  const done = await comment(q, '/b', { resolved: true });
  const gone = await comment(q, '/b', { deleted: true });
  assert.equal((await card(q)).openComments, 1);
  assert.deepEqual((await card(q)).openCommentIds, [mine], 'live, other-page, resolved and deleted comments are not the card\'s');
  const r = await move(q, { to: 'on_review_site', commentIds: [mine] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.card.column, 'on_review_site');
  assert.equal(await isOpen(q, mine), false);
  assert.equal(await isOpen(q, live), true, 'a live comment stays open');
  assert.equal(await isOpen(q, other), true, 'another page\'s comment stays open');
  assert.equal((await card(q, 2)).column, 'needs_changes');
  const by = await q(`SELECT id::text AS id, resolved_by, deleted_at FROM a_review_comments WHERE id IN ($1::uuid, $2::uuid)`, [done, gone]);
  assert.ok(by.every(x => x.resolved_by === null), 'a resolved or deleted comment is not touched');
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]], 'no approval is given');
});

test('to needs_changes adds one open review comment with a page anchor on the first page, even on Production, and the card is in Needs changes', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(1, { pages: [{ path: '/b', kind: 'new' }, { path: '/a', kind: 'changed' }] })], NOW);
  await setReasons(q, new Map(), new Map([[1, 'h1']]), NOW);
  const env = makeEnv(q);
  assert.equal(env.ANALYTICS_REVIEW_SITE, undefined, 'this is Production, not the review deploy');
  const cookie = await signIn(env);
  const res = await reviewRoute(new Request(`${SITE}/admin/api/review?action=move`, {
    method: 'POST', headers: { origin: SITE, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ pr: 1, head: 'h1', to: 'needs_changes', note: '  Shorter intro please  ' })
  }), env);
  const body = await res.json() as any;
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.card.column, 'needs_changes');
  assert.equal(body.card.openComments, 1);
  const rows = await q(`SELECT page, anchor, body, author, author_email, on_review, resolved, deleted_at FROM a_review_comments`);
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0] }, { page: '/a', anchor: { type: 'page' }, body: 'Shorter intro please', author: 'person', author_email: EMAIL, on_review: true, resolved: false, deleted_at: null });
  // The page-anchored comment reads like any other: in the review site's list for that page, and in the full list.
  const listed = await openComments(q, '/a', EMAIL, 'review');
  assert.deepEqual(listed.map(c => [c.anchor, c.body, c.mine, c.onReview]), [[{ type: 'page' }, 'Shorter intro please', true, true]]);
  const read = await reviewRoute(new Request(`${SITE}/admin/api/review`, { headers: { cookie } }), env);
  assert.equal(((await read.json()) as any).comments.length, 1);
});

test('from approved to needs_changes the approvals come off', async () => {
  const q = await board();
  assert.ok((await move(q, { to: 'approved' })).ok);
  const r = await move(q, { to: 'needs_changes', note: 'The price is wrong' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.card.column, 'needs_changes');
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]]);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_review_comments WHERE page = '/a' AND on_review AND NOT resolved`))[0]!.n, 1);
});

test('an empty note and a note over BODY_MAX are 400', async () => {
  const q = await board();
  for (const note of [undefined, '', '   \n ', 'x'.repeat(BODY_MAX + 1)]) {
    const r = await move(q, { to: 'needs_changes', note });
    assert.equal(r.ok, false, String(note).slice(0, 20));
    if (!r.ok) assert.deepEqual([r.status, r.code], [400, 'note']);
  }
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_review_comments`))[0]!.n, 0, 'nothing is added');
  const max = await move(q, { to: 'needs_changes', note: ` ${'x'.repeat(BODY_MAX)} ` });
  assert.ok(max.ok, 'exactly BODY_MAX after trimming is fine');
});

test('a site-wide card cannot go to needs_changes', async () => {
  const q = await board([snap(2, { pages: [], siteWide: true })], [2]);
  const c = await card(q, 2);
  assert.deepEqual([c.column, c.siteWide, c.pages.length], ['on_review_site', true, 0]);
  assert.deepEqual(await moveCard(q, { pr: 2, head: 'h2', to: 'needs_changes', note: 'Footer link is wrong' }, EMAIL, NOW),
    { ok: false, status: 409, code: 'lane', message: SITE_WIDE });
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_review_comments`))[0]!.n, 0);
  // It can still be approved and taken back: its approval lives on its one row.
  const ok = await moveCard(q, { pr: 2, head: 'h2', to: 'approved' }, EMAIL, NOW);
  assert.ok(ok.ok && ok.card.column === 'approved', JSON.stringify(ok));
  assert.deepEqual(await approvals(q, 2), [['', 'person', 'h2']]);
});

test('draft, shipped and no_page targets are refused with their sentences', async () => {
  const q = await board();
  for (const to of ['draft', 'shipped', 'no_page'] as const) {
    assert.deepEqual(await move(q, { to }), { ok: false, status: 409, code: 'lane', message: REFUSED[to] }, to);
  }
  assert.equal((await move(q, { to: 'nowhere' as MoveInput['to'] })).ok, false, 'a lane that does not exist');
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]]);
});

test('a card in Draft, Shipped or No page to review cannot move', async () => {
  const { q } = await newDb();
  await syncPrs(q, [
    snap(1),
    snap(2, { state: 'merged', mergedAt: NOW.toISOString() }),
    snap(3, { pages: [], siteWide: false, inSrc: false })
  ], NOW);
  const cols = Object.fromEntries((await listBoard(q, NOW)).cards.map(c => [c.pr, c.column]));
  assert.deepEqual(cols, { 1: 'draft', 2: 'shipped', 3: 'no_page' });
  for (const [pr, from] of [[1, 'draft'], [2, 'shipped'], [3, 'no_page']] as const) {
    for (const to of ['approved', 'on_review_site', 'needs_changes'] as const) {
      const r = await moveCard(q, { pr, head: `h${pr}`, to, note: 'A note', commentIds: [] }, EMAIL, NOW);
      assert.deepEqual(r, { ok: false, status: 409, code: 'lane', message: REFUSED[from] }, `${from} to ${to}`);
    }
  }
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_review_queue WHERE approved_by IS NOT NULL`))[0]!.n, 0);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_review_comments`))[0]!.n, 0);
});

test('the same lane is a 200 with no write, and a pull request not on the board is 404', async () => {
  const q = await board();
  const before = await q(`SELECT updated_at FROM a_review_queue WHERE pr = 1 ORDER BY path`);
  const r = await moveCard(q, { pr: 1, head: 'h1', to: 'on_review_site' }, EMAIL, new Date(NOW.getTime() + 60_000));
  assert.ok(r.ok && r.card.column === 'on_review_site');
  assert.deepEqual(await q(`SELECT updated_at FROM a_review_queue WHERE pr = 1 ORDER BY path`), before, 'nothing is written');
  const missing = await moveCard(q, { pr: 99, head: 'h99', to: 'approved' }, EMAIL, NOW);
  assert.deepEqual([missing.ok, !missing.ok && missing.status, !missing.ok && missing.code], [false, 404, 'missing']);
});

// ---------- The route ----------

async function routeSetup() {
  const q = await board();
  const clock = { now: new Date(NOW) };
  const env = makeEnv(q, {}, clock);
  const cookie = await signIn(env);
  const post = async (body: unknown, h: Record<string, string> = {}) => {
    const res = await reviewRoute(new Request(`${SITE}/admin/api/review?action=move`, {
      method: 'POST', headers: { origin: SITE, cookie, 'content-type': 'application/json', ...h }, body: JSON.stringify(body)
    }), env);
    return { status: res.status, body: await res.json() as any };
  };
  return { q, env, clock, cookie, post };
}

test('route: a move answers the card, and a refusal answers its status, code and message', async () => {
  const { post, q } = await routeSetup();
  const ok = await post({ pr: 1, head: 'h1', to: 'approved' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.card.column, 'approved');
  assert.deepEqual(await post({ pr: 1, head: 'h0', to: 'on_review_site' }), { status: 409, body: { ok: false, code: 'head', message: HEAD_MOVED } });
  assert.deepEqual(await post({ pr: 1, head: 'h1', to: 'needs_changes', note: '' }), { status: 400, body: { ok: false, code: 'note', message: (await move(q, { to: 'needs_changes', note: '' }) as { message: string }).message } });
  assert.equal((await post({ pr: 42, head: 'h1', to: 'approved' })).status, 404);
  for (const bad of [{ head: 'h1', to: 'approved' }, { pr: '1', head: 'h1', to: 'approved' }, { pr: 1, to: 'approved' }, { pr: 1, head: 'h1' }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
  }
});

test('route: cross-origin 403', async () => {
  const { post, q } = await routeSetup();
  assert.equal((await post({ pr: 1, head: 'h1', to: 'approved' }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await post({ pr: 1, head: 'h1', to: 'approved' }, { origin: SITE, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]]);
});

test('route: signed out 401', async () => {
  const { q, env } = await routeSetup();
  const res = await reviewRoute(new Request(`${SITE}/admin/api/review?action=move`, {
    method: 'POST', headers: { origin: SITE, 'content-type': 'application/json' }, body: JSON.stringify({ pr: 1, head: 'h1', to: 'approved' })
  }), env);
  assert.deepEqual([res.status, await res.json()], [401, { ok: false, message: 'Sign in to review.' }]);
  assert.deepEqual(await approvals(q), [['/a', null, null], ['/b', null, null]]);
});

test('route: the 31st write in a minute 429', async () => {
  const { post, clock } = await routeSetup();
  for (let i = 1; i <= 30; i++) {
    const to = i % 2 ? 'approved' : 'on_review_site';
    assert.equal((await post({ pr: 1, head: 'h1', to })).status, 200, `move ${i}`);
  }
  const r = await post({ pr: 1, head: 'h1', to: 'on_review_site' });
  assert.deepEqual([r.status, r.body.ok], [429, false]);
  clock.now = new Date(clock.now.getTime() + 60_000);
  assert.equal((await post({ pr: 1, head: 'h1', to: 'on_review_site' })).status, 200);
});
