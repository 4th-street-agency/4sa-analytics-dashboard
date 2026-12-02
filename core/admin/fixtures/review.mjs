// Review on the Page map: what /admin/api/review answers (core/server/review.ts), for checks/page-map-review.mjs (the mock
// API). The pages are the ones in fixtures/page-map.mjs. Neutral names only. shapes() is for smoke.mjs, which builds the
// Page map from the page-map fixture; the review state is read by the page itself, so there is one shape here.
import { mapFull } from './page-map.mjs';

const T = '2026-11-20T15:30:00.000Z';
const HOSTILE = '<img src=x onerror="window.__pwned = 1"> Move this <b>up</b> & check "quotes"';

/** A fresh, mutable copy of what the server holds. */
export function reviewData() {
  return {
    status: {
      '/': { page: '/', status: 'approved', author: 'sam', created_at: T },
      '/about': { page: '/about', status: 'in_progress', author: 'jo', created_at: T },
      '/services': { page: '/services', status: 'draft', author: 'jo', created_at: T }
    },
    signoff: {
      '/': { page: '/', approved: true, author: 'sam', created_at: T },
      '/about': { page: '/about', approved: false, author: 'sam', created_at: T },
      // A saved row beats the config's done flag, both ways.
      '/open-item/confirm-opening-hours': { page: '/open-item/confirm-opening-hours', approved: true, author: 'sam', created_at: T },
      '/open-item/add-team-photos': { page: '/open-item/add-team-photos', approved: false, author: 'sam', created_at: T }
    },
    comments: {
      '/services': [
        { id: 'c1', page: '/services', anchor: { type: 'pin', path: 'main > h1', xPct: 12, yPct: 8, text: 'Our services', ctx: { heading: 'Our services', section: 'hero', route: '/services' } },
          body: HOSTILE, author: 'jo', mine: false, created_at: T,
          attachments: [
            { id: 'f1', filename: '<i>screenshot</i>.png', type: 'image/png', size: 1200, url: '/admin/api/review?file=f1' },
            { id: 'f2', filename: 'brief <b>v2</b>.pdf', type: 'application/pdf', size: 90000, url: '/admin/api/review?file=f2' }
          ] },
        { id: 'c2', page: '/services', anchor: { type: 'text', quote: 'Same day quotes for every job', path: 'main > p:nth-of-type(2)', ctx: { heading: 'Pricing' } },
          body: 'Say "free" here.\nSecond line.', author: 'riley', mine: false, created_at: '2026-11-21T09:05:00.000Z' }
      ],
      '/about': [
        { id: 'c3', page: '/about', anchor: { type: 'pin', path: 'main > h2', xPct: 50, yPct: 50, text: 'Our story', ctx: {} }, body: 'Add the founding year.', author: 'jo', mine: true, created_at: T }
      ]
    }
  };
}

/** The state answer, counts from the open comments, as the server sends it. */
export function stateOf(d) {
  const counts = {};
  for (const [k, l] of Object.entries(d.comments)) if (l.length) counts[k] = l.length;
  return { ok: true, status: d.status, signoff: d.signoff, counts };
}

const QT = '2026-11-30T14:00:00.000Z';
const qrow = o => ({ id: 'q-' + o.path, path: o.path, title: o.title, kind: o.kind || 'new', branch: o.branch, note: null, state: 'waiting', clash: null, approved: false, approvedBy: null, approvedAt: null, approvedEarlier: false, openComments: 0, addedBy: 'jo', addedAt: QT, updatedAt: QT, ...o });

/** The review queue as GET /admin/api/review?action=queue answers it (core/server/review-queue.ts): a fresh, mutable copy.
 * Neutral paths and titles only. The clash rows name each reason. */
export function queueData() {
  return {
    rows: [
      qrow({ path: '/guides/sample-new-guide', title: 'Sample new guide', branch: 'page/sample-new-guide', state: 'waiting', openComments: 2 }),
      qrow({ path: '/pricing-preview', title: 'Pricing preview', branch: 'page/pricing-preview', state: 'clash', clash: { branch: 'page/pricing-preview', with: 'page/sample-new-guide', files: ['nav.txt'], reason: 'conflict' }, approvedEarlier: true }),
      qrow({ path: '/services', title: 'Services rewrite', kind: 'changed', branch: 'page/services-rewrite', state: 'on_review_site', approved: true, approvedBy: 'sam', approvedAt: QT, openComments: 1 }),
      qrow({ path: '/team-page', title: 'Team page', branch: 'page/team-page', state: 'clash', clash: { branch: 'page/team-page', with: null, files: [], reason: 'build' } }),
      qrow({ path: '/faq-draft', title: 'FAQ draft', branch: 'page/faq-draft', state: 'clash', clash: { branch: 'page/faq-draft', with: null, files: [], reason: 'missing' } })
    ],
    site: { sha: 'abc1234', builtAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(), branches: ['page/sample-new-guide', 'page/services-rewrite'], deployed: true, note: null },
    reviewUrl: 'https://review.sample.test'
  };
}

// ---- The review board: what GET /admin/api/review?action=board answers (core/server/review-queue.ts PrCard, ReviewSite) ----
const BT = '2026-11-30T14:00:00.000Z';
const pg = (path, o) => ({ path, kind: 'changed', approved: false, approvedBy: null, approvedEarlier: false, openComments: 0, ...o });
const pcard = o => ({ pr: 0, title: '', url: 'https://github.sample.test/org/site/pull/' + o.pr, author: 'jo', draft: false, head: 'h' + o.pr, builtHead: null, kind: 'changed', pages: [], siteWide: false, approvedBy: null, approvedEarlier: false,
  column: 'on_review_site', reason: null, reasonKind: null, openComments: 0, openCommentIds: [], mergedAt: null, updatedAt: BT, ...o });

/** Draft card 108, held off the review site because its own preview build failed. Only the board check adds it, so the
 * Page map's lane counts stay as they are. */
export const failedCard = () => pcard({ pr: 108, title: 'Sample failed preview', column: 'draft', reason: 'Its own preview build failed', reasonKind: 'preview_failed', pages: [pg('/guides/failed-guide')] });

// ---- What changed: GET ?action=changes&pr=<n>[&path=<p>] answers (core/server/review-changes.ts ChangesAnswer) ----
const CT = '2026-11-30T13:00:00.000Z';
const LONG = 'Every project starts with a two week discovery sprint, so the work is grounded in what customers actually say, and the plan follows from it.';
const HOSTILE_TEXT = '<img src=x onerror="window.__pwned = 1"> Sample <b>bold</b> claim';
const pageResult = o => ({ state: 'ready', message: null, bullets: [], removed: 0, others: [], behind: false, comparedAt: CT, ...o });
const commit = (n, o) => ({ sha: 'c' + String(n).padStart(6, '0'), message: `Sample change ${n}\nA second line that is not shown.`, author: 'jo', at: new Date(Date.now() - n * 3600 * 1000).toISOString(), ...o });
const file = (n, o) => ({ name: `src/pages/sample-${n}.astro`, status: 'modified', additions: n, deletions: 1, ...o });
const answerOf = (url, page, o) => ({ ok: true, ...(page === undefined ? {} : { page }), commits: [commit(1)], commitCount: 1, files: [file(1)], fileCount: 1, githubUrl: url, ...o });
const prUrl = pr => 'https://github.sample.test/org/site/pull/' + pr;

/** The changes answers by '<pr>:<path>' ('<pr>:' when no path is asked). A missing key answers no_change with one commit
 * and one file. { fail: status } answers that status instead. Hostile text sits in a bullet, a commit message and a file name. */
export function changesData() {
  return {
    '103:/guides/sample-new-guide': answerOf(prUrl(103), pageResult({
      bullets: [
        { change: 'changed', what: 'heading', text: 'New', was: 'Old' },
        { change: 'added', what: 'paragraph', text: LONG },
        { change: 'removed', what: 'button', text: 'See pricing' },
        { change: 'changed', what: 'image', text: 'b.jpg', was: 'a.jpg' }
      ],
      removed: 1, others: [104, 107], behind: true
    }), {
      commits: [commit(1, { message: HOSTILE_TEXT }), ...Array.from({ length: 19 }, (_, i) => commit(i + 2))], commitCount: 22,
      files: [file(1, { name: `src/${HOSTILE_TEXT}.astro` }), ...Array.from({ length: 19 }, (_, i) => file(i + 2))], fileCount: 23
    }),
    '103:/guides/second-guide': answerOf(prUrl(103), pageResult({
      bullets: [{ change: 'added', what: 'heading', text: HOSTILE_TEXT }, ...Array.from({ length: 13 }, (_, i) => ({ change: 'added', what: 'list item', text: `Sample step ${i + 1}` }))],
      others: [104]
    })),
    '104:/services': answerOf(prUrl(104), pageResult({ state: 'no_change' })),
    '105:/about': answerOf(prUrl(105), pageResult({ state: 'new_page', bullets: [{ change: 'added', what: 'heading', text: 'About the sample team' }] })),
    '101:/guides/draft-guide': answerOf(prUrl(101), pageResult({ state: 'not_built', comparedAt: null })),
    '102:/pricing-preview': answerOf(prUrl(102), pageResult({ state: 'error', message: 'The review site could not be reached for this page.', comparedAt: null })),
    '99:/contact': answerOf(prUrl(99), null, { commits: null, commitCount: 0, files: null, fileCount: 0 }),
    '107:': answerOf(prUrl(107), undefined, { commits: [commit(1, { message: 'Sample header links' })], files: [file(1, { name: 'src/components/Header.astro' })] })
  };
}

/** A fresh, mutable board: one card in every lane, a GitHub draft, a site-wide PR, a PR with no page, a clash reason. Neutral names only. */
export function boardData() {
  return {
    ok: true,
    cards: [
      pcard({ pr: 101, title: 'Sample draft guide', draft: true, kind: 'new', column: 'draft', reason: 'Its preview is still building', reasonKind: 'preview_pending', pages: [pg('/guides/draft-guide', { kind: 'new' })] }),
      pcard({ pr: 102, title: 'Pricing preview', column: 'draft', reason: 'Clashes with #103 in src/pages/pricing.astro', reasonKind: 'clash', pages: [pg('/pricing-preview', { approvedEarlier: true })] }),
      pcard({ pr: 103, title: 'Sample new guide', kind: 'new', column: 'on_review_site', builtHead: 'h103', pages: [pg('/guides/sample-new-guide', { kind: 'new' }), pg('/guides/second-guide', { kind: 'new' })] }),
      pcard({ pr: 104, title: 'Services rewrite', column: 'needs_changes', builtHead: 'h104', openComments: 2, openCommentIds: ['cm-104-a', 'cm-104-b'], pages: [pg('/services', { openComments: 2 })] }),
      pcard({ pr: 105, title: 'About page polish', column: 'approved', builtHead: 'h105', pages: [pg('/about', { approved: true, approvedBy: 'sam' })] }),
      pcard({ pr: 99, title: 'Contact form wording', column: 'shipped', mergedAt: '2026-11-28T10:00:00.000Z', pages: [pg('/contact', { approved: true, approvedBy: 'sam' })] }),
      pcard({ pr: 106, title: 'Update build scripts', column: 'no_page', reason: 'No page to review' }),
      pcard({ pr: 107, title: 'New site-wide header', column: 'on_review_site', builtHead: 'h107', siteWide: true })
    ],
    site: { sha: 'abc1234', builtAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(), branches: [], deployed: true, note: null, keyGen: 4, status: null, statusNote: null, buildSha: 'abc1234', buildPrs: [{ pr: 103, head: 'h103' }] },
    reviewUrl: 'https://review.sample.test',
    changes: changesData()
  };
}

const colOf = c => c.pages.length && c.pages.every(p => p.approved) ? 'approved' : c.openComments > 0 ? 'needs_changes' : 'on_review_site';

// The moves, as core/server/review-move.ts has them.
const MOVES = { draft: [], on_review_site: ['approved', 'needs_changes'], needs_changes: ['approved', 'on_review_site'], approved: ['on_review_site', 'needs_changes'], shipped: [], no_page: [] };
const REFUSED = {
  draft: 'Draft comes from GitHub.',
  shipped: 'Shipped means the pull request is merged, which happens in GitHub on the Owner\'s yes.',
  no_page: 'No page to review comes from GitHub.'
};
const MOVE_SAY = { head: 'This pull request changed. The board has refreshed.', comments: 'New comments came in. The board has refreshed.' };
const sameSet = (a, b) => Array.isArray(a) && a.length === b.length && a.every(x => b.includes(x));
let noteN = 0;

/** POST ?action=move by Task 7's rules: the head, the lanes, the note, the exact comment set; then the card's column follows. */
function moveOf(s, b, answer) {
  const card = s.board.cards.find(x => x.pr === b.pr);
  if (!card) return answer(404, { ok: false, code: 'missing', message: 'That pull request is not on the board.' });
  if (typeof s.moveFail === 'string') return answer(409, { ok: false, code: s.moveFail, message: MOVE_SAY[s.moveFail] || 'Could not save.' });
  if (s.moveFail) return answer(s.moveFail, { ok: false, message: 'Could not save.' });
  if (b.head !== card.head) return answer(409, { ok: false, code: 'head', message: MOVE_SAY.head });
  const from = card.column, to = b.to;
  if (to === from) return answer(200, { ok: true, card });
  if (REFUSED[to]) return answer(409, { ok: false, code: 'lane', message: REFUSED[to] });
  if (REFUSED[from]) return answer(409, { ok: false, code: 'lane', message: REFUSED[from] });
  if (!(MOVES[from] || []).includes(to)) return answer(409, { ok: false, code: 'lane', message: 'That is not a lane on the board.' });
  const note = typeof b.note === 'string' ? b.note.trim() : '';
  if (to === 'needs_changes' && !card.pages.length) return answer(409, { ok: false, code: 'lane', message: 'A site-wide change has no page to note this on. Leave a comment on the review site instead.' });
  if (to === 'needs_changes' && !note) return answer(400, { ok: false, code: 'note', message: 'Write what needs changing first.' });
  const resolve = from === 'needs_changes';
  if (resolve && !sameSet(b.commentIds, card.openCommentIds)) return answer(409, { ok: false, code: 'comments', message: MOVE_SAY.comments });
  const setAll = on => card.pages.forEach(p => Object.assign(p, { approved: on, approvedBy: on ? 'owner' : null, approvedEarlier: false }));
  if (resolve) { card.pages.forEach(p => { p.openComments = 0; }); card.openComments = 0; card.openCommentIds = []; }
  if (to === 'approved') setAll(true);
  else if (from === 'approved' || (resolve && card.pages.every(p => p.approved))) setAll(false);
  if (to === 'needs_changes') { card.pages[0].openComments++; card.openComments++; card.openCommentIds.push('cm-note-' + (++noteN)); }
  card.column = card.pages.length ? colOf(card) : to;
  return answer(200, { ok: true, card });
}

/** The mock API's answer for the board, shared by the check files. Answers only when the state holds s.board (boardData()), else undefined.
 * GET action=board, GET action=changes&pr= (from s.board.changes), POST action=approve { pr, path, approved } (the card's
 * column follows), POST action=handoff { page, changes? }, POST action=move (moveOf). s.board.fail is a status to answer
 * instead; s.board.noSite makes the handoff say there is no review address; s.moveFail is 'head' or 'comments' (a 409 with
 * that code) or a status; s.moveDelay holds the move's answer that many ms. The reads of changes and every write are logged in
 * order in s.boardLog; the writes also in s.boardWrites. */
export function boardMock(ep, req, url, s, answer) {
  if (ep !== 'review' || !s.board) return undefined;
  const m = req.method(), action = url.searchParams.get('action');
  const log = t => (s.boardLog = s.boardLog || []).push(t);
  if (m === 'GET' && action === 'board') {
    s.boardGets = (s.boardGets || 0) + 1;
    if (s.board.fail) return answer(s.board.fail, { ok: false, message: 'The review tables are not there yet. Run the database migration.' });
    return answer(200, { ok: true, cards: s.board.cards, site: s.board.site, reviewUrl: s.board.reviewUrl });
  }
  if (m === 'GET' && action === 'changes' && url.searchParams.has('pr')) {
    const pr = Number(url.searchParams.get('pr')), path = url.searchParams.get('path');
    log(`changes?pr=${pr}${path === null ? '' : `&path=${path}`}`);
    const card = s.board.cards.find(x => x.pr === pr);
    if (!card) return answer(404, { ok: false, message: 'That pull request is not on the board.' });
    const a = (s.board.changes || {})[`${pr}:${path === null ? '' : path}`];
    if (a && a.fail) return answer(a.fail, { ok: false, message: 'Could not read the changes.' });
    return answer(200, a || answerOf(card.url, path === null ? undefined : pageResult({ state: 'no_change' })));
  }
  // A state that also carries review (the Page map checks) has its own queue handoff, so only the board's approve is answered here.
  if (m !== 'POST' || (action !== 'approve' && action !== 'move' && !(action === 'handoff' && !s.review))) return undefined;
  const b = req.postDataJSON() || {};
  if (action === 'approve' && b.pr === undefined) return undefined;
  (s.boardWrites = s.boardWrites || []).push({ action, body: b });
  log(`${action}:${JSON.stringify(b)}`);
  if (action === 'move') {
    const out = moveOf(s, b, answer);
    return s.moveDelay ? new Promise(r => setTimeout(() => r(out), s.moveDelay)) : out;
  }
  if (s.boardFail) return answer(s.boardFail, { ok: false, message: 'Could not save.' });
  if (action === 'handoff') {
    if (s.board.noSite) return answer(409, { ok: false, message: 'No review address is set.' });
    const next = b.changes === true ? `${b.page}?_4sa_changes=1` : b.page;
    return answer(200, { ok: true, url: `https://review.sample.test/admin/api/handoff?token=t1&next=${encodeURIComponent(next)}` });
  }
  const card = s.board.cards.find(x => x.pr === b.pr);
  if (!card) return answer(404, { ok: false, message: 'That pull request is not on the board.' });
  const target = card.pages.length ? card.pages.find(p => p.path === b.path) : { path: '' };
  if (!target) return answer(404, { ok: false, message: 'That page is not in the pull request.' });
  if (card.pages.length) { Object.assign(target, { approved: !!b.approved, approvedBy: b.approved ? 'owner' : null, approvedEarlier: false }); card.column = colOf(card); }
  else card.column = b.approved ? 'approved' : 'on_review_site';
  return answer(200, { ok: true, row: target });
}

export const shapes = () => [
  ['page map, the pages the review fixture names', { group: 'page-map', x: mapFull() }],
  ['review board, every lane', { group: 'page-map', page: 'board', x: boardData() }],
  ['review board, a failed preview, a clash and comments', { group: 'page-map', page: 'board', x: { ...boardData(), cards: [...boardData().cards, failedCard()] } }],
  ['review board, empty', { group: 'page-map', page: 'board', x: { ok: true, cards: [], site: { ...boardData().site, sha: null, builtAt: null } , reviewUrl: null } }],
  ['review board, token rejected', { group: 'page-map', page: 'board', x: { ...boardData(), site: { ...boardData().site, status: 'token', statusNote: 'GitHub stopped accepting the token. Create a new one in Settings.' } } }],
  ['review board, failed read', { group: 'page-map', page: 'board', x: null }],
  ['review board, before the migration', { group: 'page-map', page: 'board', x: null, err: 503 }]
];
