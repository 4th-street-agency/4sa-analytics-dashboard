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

export const shapes = () => [['page map, the pages the review fixture names', { group: 'page-map', x: mapFull() }]];
