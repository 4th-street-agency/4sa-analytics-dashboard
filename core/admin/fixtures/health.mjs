// Workstream 4: what /admin/api/content/health and /admin/api/ai/audit answer, as the pages receive it in ctx.x.
// Used by smoke.mjs (shapes) and by checks/health.mjs (the mock API). Neutral names only.
const T = '2026-10-21T17:00:00.000Z';
const HOSTILE = '<script>alert("title")</script> A title that a crawl brought back with markup in it and more words after';

const issue = (kind, label, url, severity, impressions, detail = {}) => ({ kind, label, url, severity, impressions, detail: { impressions, ...detail }, firstSeen: T, lastSeen: T, resolvedAt: null });
const speed = (performance, lcpMs, tbtMs, error = null) => ({ performance, lcpMs, cls: performance == null ? null : 0.04, tbtMs, takenAt: T, error });

export function healthFull() {
  return {
    ok: true, configured: true, running: false, crawling: false, more: false, lastCrawlAt: T, lastRunAt: T, pagesCrawled: 42,
    note: 'Checked 42 pages: 6 findings, 2 resolved. PageSpeed 3 of 3 pages measured.', error: null,
    counts: { open: 6, high: 2, medium: 2, low: 2 },
    issues: [
      issue('noindex-with-traffic', 'Hidden from search (noindex)', 'https://sample.test/services', 'high', 1240, { robots: 'noindex' }),
      issue('broken-page', 'Broken page', 'https://sample.test/old-offer', 'high', 88, { statusCode: 404 }),
      issue('duplicate-title', 'Same title as another page', 'https://sample.test/about', 'medium', null, { title: 'Sample Co', sharedWith: ['https://sample.test/'] }),
      issue('missing-meta-description', 'No meta description', 'https://sample.test/work', 'medium', 40),
      issue('long-title', 'Title too long', 'https://sample.test/blog/' + 'a-very-long-path-segment-'.repeat(8), 'low', 0, { title: HOSTILE, length: HOSTILE.length }),
      issue('missing-alt-text', 'Images without alt text', 'https://sample.test/gallery', 'low', 0, { images: 12, missingAlt: 5 })
    ],
    resolved: 2,
    fixed: [{ ...issue('missing-title', 'No title', 'https://sample.test/contact', 'low', 0), resolvedAt: T }],
    pagespeed: [
      { url: 'https://sample.test/', mobile: speed(62, 3120, 210), desktop: speed(91, 1100, 40) },
      { url: 'https://sample.test/services', mobile: speed(null, null, null, 'PageSpeed is limiting requests without a key (429). Add PAGESPEED_API_KEY to raise the quota.'), desktop: speed(88, 1300, 60) }
    ],
    mobilePerformance: 62
  };
}

export const healthEmpty = () => ({ ok: true, configured: true, running: false, crawling: false, more: false, lastCrawlAt: null, lastRunAt: null, pagesCrawled: null, note: null, error: null,
  counts: { open: 0, high: 0, medium: 0, low: 0 }, issues: [], resolved: 0, fixed: [], pagespeed: [], mobilePerformance: null });

export function shapes() {
  const g = { group: 'content', page: 'health' };
  return [
    ['health: not configured', { ...g, x: { ...healthEmpty(), configured: false } }],
    ['health: configured, not checked yet', { ...g, x: healthEmpty() }],
    ['health: a full answer, with a hostile title and a failed PageSpeed call', { ...g, x: healthFull() }],
    ['health: the last check failed', { ...g, x: { ...healthFull(), error: 'Firecrawl refused the key (401). Check FIRECRAWL_API_KEY.' } }],
    ['health: checking now', { ...g, x: { ...healthEmpty(), running: true, crawling: true, more: true, note: 'Crawl crawl-1abc started. 3 of 40 pages read so far.' } }],
    ['health: nothing open', { ...g, x: { ...healthEmpty(), lastCrawlAt: T, pagesCrawled: 12 } }],
    ['health: a failed read', { ...g, x: null, err: 500 }],
    ['health: before the migration', { ...g, x: null, err: 503 }],
    ['health: the server says why it is not ready', { ...g, x: { ok: false, notReady: true, message: 'Site health needs the database migration. Run it (INSTALL.md step 3), then reload.' } }]
  ];
}
