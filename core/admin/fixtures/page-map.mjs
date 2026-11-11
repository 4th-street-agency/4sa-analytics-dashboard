// The Page map: what /admin/api/page-map answers (core/server/page-map.ts), as the page receives it in ctx.x.
// Used by smoke.mjs (shapes) and by checks/page-map.mjs (the mock API). Neutral names only.
const T = '2026-10-21T17:00:00.000Z';
const HOSTILE = '<script>alert("title")</script> A title a crawl brought back with markup in it';

const pg = (path, o = {}) => ({
  path, title: null, live: true, sources: ['sitemap'], notInSitemap: false, views: 0, leads: 0, clicks: 0, impressions: 0, position: null, status: null,
  issues: { count: 0, items: [] }, cited: { answers: 0, prompts: [] }, queries: [], migration: null, incoming: [], incomingMore: 0, ...o
});
const mig = (oldUrl, o = {}) => ({ oldUrl, decision: 'keep', label: 'Keep', redirect: false, target: null, targetLive: false, code: null, reason: null, notes: null,
  statusCode: null, liveStatus: null, hasClicks: null, hasBacklinks: null, row: 1, ...o });
const base = (pages, o = {}) => ({
  ok: true,
  site: { domain: 'sample.test', ok: true, message: null },
  window: { from: '2026-09-23', to: '2026-10-20', days: 28 },
  sitemap: { ok: true, url: 'https://sample.test/sitemap-index.xml', files: 2, capped: false, error: null, count: pages.filter(p => p.sources.includes('sitemap')).length },
  search: { connected: true, through: '2026-10-17', from: '2026-09-20', to: '2026-10-17' },
  crawl: { pages: 6, checkedAt: T },
  map: null,
  counts: { pages: pages.filter(p => p.live).length, notInSitemap: pages.filter(p => p.notInSitemap).length, withIssues: pages.filter(p => p.issues.count).length,
    redirects: pages.filter(p => p.migration && p.migration.redirect).length, notLive: pages.filter(p => !p.live).length },
  pages,
  truncated: 0,
  ...o
});

export function mapFull() {
  return base([
    pg('/', { title: 'Sample Co', sources: ['sitemap', 'search', 'visits', 'crawl'], views: 1840, leads: 22, clicks: 410, impressions: 9200, position: 6.4, status: 200,
      queries: [{ query: 'sample studio', clicks: 210, impressions: 1200, position: 1.4 }, { query: 'design studio near me', clicks: 40, impressions: 3100, position: 9.2 }],
      cited: { answers: 2, prompts: ['best design studio for a small business'] } }),
    pg('/about', { title: 'About us', sources: ['sitemap', 'visits', 'crawl'], views: 320, status: 200 }),
    pg('/contact', { title: 'Contact', sources: ['sitemap', 'visits', 'crawl'], views: 410, leads: 30, status: 200,
      issues: { count: 1, items: [{ kind: 'missing-meta-description', label: 'No meta description', severity: 'medium' }] } }),
    pg('/services', { title: 'Services', sources: ['sitemap', 'search', 'visits', 'crawl'], views: 900, leads: 8, clicks: 120, impressions: 4100, position: 8.1, status: 200,
      incoming: [{ from: '/old-services', decision: 'retire', label: 'Retire', code: '301' }] }),
    pg('/services/design', { title: HOSTILE, sources: ['sitemap', 'search', 'crawl'], clicks: 30, impressions: 800, position: 11.2, status: 200,
      issues: { count: 2, items: [{ kind: 'long-title', label: 'Title too long', severity: 'low' }, { kind: 'noindex-with-traffic', label: 'Hidden from search (noindex)', severity: 'high' }] } }),
    pg('/services/branding', { title: 'Branding', sources: ['sitemap', 'visits'], views: 75 }),
    pg('/blog/first-post', { title: 'First post', sources: ['search', 'visits'], notInSitemap: true, views: 60, clicks: 12, impressions: 300, position: 14 }),
    pg('/blog/' + 'a-very-long-post-slug-that-keeps-going-'.repeat(4).replace(/-$/, ''), { title: 'A long post', sources: ['sitemap', 'search'], clicks: 3, impressions: 90, position: 21.5 }),
    pg('/old-services', { live: false, sources: [], migration: mig('https://sample.test/old-services', { decision: 'retire', label: 'Retire', redirect: true, target: '/services', targetLive: true, code: '301',
      reason: 'Merged into services, with the pricing', statusCode: '200', hasClicks: 'yes', hasBacklinks: 'no', row: 2 }) }),
    pg('/drafts/idea', { live: false, sources: [], migration: mig('https://sample.test/drafts/idea', { decision: 'review', label: 'Review', reason: 'Thin page, few visits', row: 3 }) }),
    pg('/gone', { sources: ['crawl'], status: 404, notInSitemap: true, issues: { count: 1, items: [{ kind: 'broken-page', label: 'Broken page', severity: 'medium' }] } })
  ], { map: { rows: 3, importedAt: T, importedBy: 'owner@sample.test', notLive: 2 } });
}

export const mapNoMap = () => {
  const x = mapFull();
  x.pages = x.pages.filter(p => p.live).map(p => ({ ...p, migration: null, incoming: [] }));
  return { ...x, map: null, counts: { ...x.counts, redirects: 0, notLive: 0 } };
};
export const mapEmpty = () => base([], { sitemap: { ok: true, url: 'https://sample.test/sitemap.xml', files: 1, capped: false, error: null, count: 0 }, search: { connected: false, through: null }, crawl: { pages: 0, checkedAt: null } });
export const mapSitemapFailed = () => ({ ...mapNoMap(), sitemap: { ok: false, url: 'https://sample.test/sitemap.xml', files: 0, capped: false, error: 'The sitemap at https://sample.test/sitemap.xml could not be read (503).', count: 0 } });
export const mapPreview = () => ({ ...mapNoMap(), site: { domain: 'my-branch.vercel.app', ok: false, message: 'Your site is still my-branch.vercel.app, the address this dashboard was opened on, so nothing was read. Set Your site to the domain you track in Settings, Connections.' },
  sitemap: { ok: false, url: null, files: 0, capped: false, error: 'Your site is still my-branch.vercel.app.', skipped: true, count: 0 } });
export const mapTruncated = () => ({ ...mapFull(), truncated: 240, sitemap: { ...mapFull().sitemap, capped: true } });
/** An older site's own route, which answered a list of groups. */
export const legacyRoute = () => [{ name: 'Home', cards: [{ path: '/', name: 'Home' }] }];

export function shapes() {
  return [
    ['full, with a URL map', { group: 'page-map', x: mapFull() }],
    ['no URL map', { group: 'page-map', x: mapNoMap() }],
    ['a brand new site', { group: 'page-map', x: mapEmpty() }],
    ['the sitemap failed', { group: 'page-map', x: mapSitemapFailed() }],
    ['Your site is a preview', { group: 'page-map', x: mapPreview() }],
    ['over the cap', { group: 'page-map', x: mapTruncated() }],
    ['an older site route answered', { group: 'page-map', x: legacyRoute() }],
    ['a failed read', { group: 'page-map', x: null }],
    ['before the migration', { group: 'page-map', x: null, err: 503 }]
  ];
}
