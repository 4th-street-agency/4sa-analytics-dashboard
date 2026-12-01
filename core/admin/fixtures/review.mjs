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
  column: 'on_review_site', reason: null, openComments: 0, mergedAt: null, updatedAt: BT, ...o });

/** A fresh, mutable board: one card in every lane, a GitHub draft, a site-wide PR, a PR with no page, a clash reason. Neutral names only. */
export function boardData() {
  return {
    ok: true,
    cards: [
      pcard({ pr: 101, title: 'Sample draft guide', draft: true, kind: 'new', column: 'draft', reason: 'Its preview is still building', pages: [pg('/guides/draft-guide', { kind: 'new' })] }),
      pcard({ pr: 102, title: 'Pricing preview', column: 'draft', reason: 'Clashes with #103 in src/pages/pricing.astro', pages: [pg('/pricing-preview', { approvedEarlier: true })] }),
      pcard({ pr: 103, title: 'Sample new guide', kind: 'new', column: 'on_review_site', builtHead: 'h103', pages: [pg('/guides/sample-new-guide', { kind: 'new' }), pg('/guides/second-guide', { kind: 'new' })] }),
      pcard({ pr: 104, title: 'Services rewrite', column: 'needs_changes', builtHead: 'h104', openComments: 2, pages: [pg('/services', { openComments: 2 })] }),
      pcard({ pr: 105, title: 'About page polish', column: 'approved', builtHead: 'h105', pages: [pg('/about', { approved: true, approvedBy: 'sam' })] }),
      pcard({ pr: 99, title: 'Contact form wording', column: 'shipped', mergedAt: '2026-11-28T10:00:00.000Z', pages: [pg('/contact', { approved: true, approvedBy: 'sam' })] }),
      pcard({ pr: 106, title: 'Update build scripts', column: 'no_page', reason: 'No page to review' }),
      pcard({ pr: 107, title: 'New site-wide header', column: 'on_review_site', builtHead: 'h107', siteWide: true })
    ],
    site: { sha: 'abc1234', builtAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(), branches: [], deployed: true, note: null, keyGen: 4, status: null, statusNote: null, buildSha: 'abc1234', buildPrs: [{ pr: 103, head: 'h103' }] },
    reviewUrl: 'https://review.sample.test'
  };
}

const colOf = c => c.pages.length && c.pages.every(p => p.approved) ? 'approved' : c.openComments > 0 ? 'needs_changes' : 'on_review_site';

/** The mock API's answer for the board, shared by the check files. Answers only when the state holds s.board (boardData()), else undefined.
 * GET action=board, POST action=approve { pr, path, approved } (the card's column follows), POST action=handoff { page }.
 * s.board.fail is a status to answer instead; s.board.noSite makes the handoff say there is no review address. */
export function boardMock(ep, req, url, s, answer) {
  if (ep !== 'review' || !s.board) return undefined;
  const m = req.method(), action = url.searchParams.get('action');
  if (m === 'GET' && action === 'board') {
    s.boardGets = (s.boardGets || 0) + 1;
    if (s.board.fail) return answer(s.board.fail, { ok: false, message: 'The review tables are not there yet. Run the database migration.' });
    return answer(200, { ok: true, cards: s.board.cards, site: s.board.site, reviewUrl: s.board.reviewUrl });
  }
  // A state that also carries review (the Page map checks) has its own queue handoff, so only the board's approve is answered here.
  if (m !== 'POST' || (action !== 'approve' && !(action === 'handoff' && !s.review))) return undefined;
  const b = req.postDataJSON() || {};
  if (action === 'approve' && b.pr === undefined) return undefined;
  (s.boardWrites = s.boardWrites || []).push({ action, body: b });
  if (s.boardFail) return answer(s.boardFail, { ok: false, message: 'Could not save.' });
  if (action === 'handoff') {
    if (s.board.noSite) return answer(409, { ok: false, message: 'No review address is set.' });
    return answer(200, { ok: true, url: `https://review.sample.test/admin/api/handoff?token=t1&next=${encodeURIComponent(b.page)}` });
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
  ['review board, empty', { group: 'page-map', page: 'board', x: { ok: true, cards: [], site: { ...boardData().site, sha: null, builtAt: null } , reviewUrl: null } }],
  ['review board, token rejected', { group: 'page-map', page: 'board', x: { ...boardData(), site: { ...boardData().site, status: 'token', statusNote: 'GitHub stopped accepting the token. Create a new one in Settings.' } } }],
  ['review board, failed read', { group: 'page-map', page: 'board', x: null }],
  ['review board, before the migration', { group: 'page-map', page: 'board', x: null, err: 503 }]
];
