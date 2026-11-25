// Site health (Workstream 4, Task 4.1): the weekly crawl, the checks weighted by Search Console impressions, the
// reconcile that resolves fixed issues instead of deleting them, PageSpeed for the top pages, and Run now under the
// cron's lease. Firecrawl and PageSpeed are answered by a fake env.fetch; nothing reaches either.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIRECRAWL } from '../server/firecrawl.ts';
import { PAGESPEED } from '../server/pagespeed.ts';
import { health, healthJob, siteHealth, runSiteAudit, findIssues } from '../server/health.ts';
import { runJobNow } from '../server/jobs.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

interface Pg { url: string; status?: number; title?: string; description?: string; html?: string; robots?: string }
interface Fake { pages: Pg[]; scrapingFor: number; crawlStarts: number; fcStatus?: number; calls: string[]; psi: Array<[string, string]>; psiStatus?: number }

const PAGE = (path: string) => `https://sample.test${path}`;
function fakeApis(f: Fake): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), method = init?.method || 'GET';
    f.calls.push(`${method} ${url.replace(/key=[^&]+/, 'key=KEY')}`);
    const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.startsWith(FIRECRAWL)) {
      if (f.fcStatus) return ok({ success: false, error: 'Unauthorized' }, f.fcStatus);
      if (url === `${FIRECRAWL}/crawl` && method === 'POST') { f.crawlStarts++; return ok({ success: true, id: `crawl-${f.crawlStarts}abc` }); }
      if (url.startsWith(`${FIRECRAWL}/crawl/`)) {
        if (f.scrapingFor > 0) { f.scrapingFor--; return ok({ status: 'scraping', total: f.pages.length, completed: 1, data: [] }); }
        return ok({ status: 'completed', total: f.pages.length, completed: f.pages.length, next: null, data: f.pages.map(p => ({
          rawHtml: p.html ?? '<html lang="en"><body><h1>Page</h1></body></html>',
          metadata: { sourceURL: p.url, statusCode: p.status ?? 200, title: p.title ?? '', description: p.description ?? '', ...(p.robots ? { robots: p.robots } : {}) }
        })) });
      }
    }
    if (url.startsWith(PAGESPEED)) {
      const u = new URL(url);
      f.psi.push([u.searchParams.get('url')!, u.searchParams.get('strategy')!]);
      if (f.psiStatus) return ok({ error: { message: 'Quota exceeded.' } }, f.psiStatus);
      return ok({ lighthouseResult: { categories: { performance: { score: 0.62 } }, audits: {
        'largest-contentful-paint': { numericValue: 3120.4 }, 'cumulative-layout-shift': { numericValue: 0.04 }, 'total-blocking-time': { numericValue: 210 }, 'server-response-time': { numericValue: 400 } } } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

const SITE_PAGES = (): Pg[] => [
  { url: PAGE('/'), title: 'Sample Co', description: 'What we do.', html: '<html lang="en"><img src="a.png" alt="A photo"></html>' },
  { url: PAGE('/services'), title: 'Services', description: 'Our services.', html: '<html><meta name="robots" content="noindex"></html>' },
  { url: PAGE('/draft'), title: 'Draft', description: 'A draft.', robots: 'noindex, nofollow' },
  { url: PAGE('/gone'), status: 404, title: 'Not found' },
  { url: PAGE('/about'), title: 'Sample Co', html: '<html><img src="b.png"><img src="c.png" alt=""></html>' },
  { url: PAGE('/long'), title: 'A very long title that goes on and on well past the sixty five characters', description: 'Long.' },
  { url: PAGE('/untitled'), title: '', description: 'No title.' }
];

async function seedGsc(q: Query, rows: Array<[string, number, string]>) {
  for (const [path, impressions, day] of rows) {
    await q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ($1::date, 'sample query', $2::text, 'MOBILE', 3, $3::int, 0.02, 8.5)`, [day, PAGE(path), impressions]);
  }
}

async function setup(over: Partial<Env> = {}, clock: Clock = { now: new Date(NOW) }) {
  const { q } = await newDb();
  const f: Fake = { pages: SITE_PAGES(), scrapingFor: 0, crawlStarts: 0, calls: [], psi: [] };
  const env = makeEnv(q, { FIRECRAWL_API_KEY: 'fc-test-key', fetch: fakeApis(f), sleep: async () => {}, ...over }, clock);
  return { q, f, env, clock };
}
const issues = async (q: Query) => (await q(`SELECT kind, url, severity, detail, first_seen, last_seen, resolved_at FROM a_site_issues ORDER BY kind, url`));
const issue = async (q: Query, kind: string, path: string): Promise<any> => (await q(`SELECT severity, detail, first_seen, last_seen, resolved_at FROM a_site_issues WHERE kind = $1::text AND url = $2::text`, [kind, PAGE(path)]))[0];
const req = (path = '/admin/api/content/health', init: RequestInit = {}) => new Request(`${SITE}${path}`, init);

test('the health job is weekly and on only with FIRECRAWL_API_KEY', async () => {
  assert.equal(healthJob.id, 'health');
  assert.equal(healthJob.every, 'weekly');
  assert.equal(healthJob.enabled({} as Env), false);
  assert.equal(healthJob.enabled({ FIRECRAWL_API_KEY: 'x' } as Env), true);
});

test('noindex on a page with impressions is high, on one without is low', async () => {
  const { q, f, env } = await setup();
  // The window is the 28 days ending on the newest stored day (Oct 15, as Google's data lags), not on yesterday:
  // /untitled's Sep 20 impressions count, /draft's Sep 10 ones do not.
  await seedGsc(q, [['/services', 120, '2026-10-15'], ['/gone', 30, '2026-10-10'], ['/untitled', 5, '2026-09-20'], ['/draft', 500, '2026-09-10']]);
  const r = await runJobNow(q, env, req(), 'health');
  assert.deepEqual([r.ran, r.more, r.error], [true, false, null], JSON.stringify(r));
  assert.match(String(r.note), /^Checked 7 pages/);
  assert.equal((await issue(q, 'noindex-with-traffic', '/services')).severity, 'high');
  assert.equal((await issue(q, 'noindex-with-traffic', '/draft')).severity, 'low', 'traffic older than 28 days does not count');
  assert.equal((await issue(q, 'noindex-with-traffic', '/services')).detail.impressions, 120);
  assert.equal((await issue(q, 'broken-page', '/gone')).severity, 'high');
  assert.equal((await issue(q, 'broken-page', '/gone')).detail.statusCode, 404);
  assert.equal((await issue(q, 'duplicate-title', '/')).severity, 'medium');
  assert.deepEqual((await issue(q, 'duplicate-title', '/about')).detail.sharedWith, [PAGE('/')]);
  assert.equal((await issue(q, 'missing-meta-description', '/about')).severity, 'low');
  assert.deepEqual((await issue(q, 'missing-alt-text', '/about')).detail, { images: 2, missingAlt: 1 }, 'alt="" is a decorative image and is right: only the image with no alt attribute counts');
  assert.equal((await issue(q, 'long-title', '/long')).severity, 'low');
  assert.equal((await issue(q, 'missing-title', '/untitled')).severity, 'medium', 'impressions inside the window raise it');
  const kinds = (await issues(q)).map(i => `${i.kind} ${String(i.url).replace('https://sample.test', '')}`);
  assert.ok(!kinds.some(k => k.endsWith(' /gone') && !k.startsWith('broken-page')), 'a broken page is only reported as broken');
  assert.equal(kinds.length, 9, kinds.join(', '));
  // PageSpeed for the pages with impressions in the window, by impressions, both strategies.
  assert.deepEqual(f.psi.map(p => p.join(' ')).sort(), [`${PAGE('/gone')} desktop`, `${PAGE('/gone')} mobile`, `${PAGE('/services')} desktop`, `${PAGE('/services')} mobile`, `${PAGE('/untitled')} desktop`, `${PAGE('/untitled')} mobile`]);
  const ps = await q(`SELECT url, strategy, performance, lcp_ms, cls, inp_ms, error FROM a_pagespeed ORDER BY url, strategy`);
  assert.deepEqual(ps[0], { url: PAGE('/gone'), strategy: 'desktop', performance: 62, lcp_ms: 3120, cls: 0.04, inp_ms: 210, error: null });
  assert.ok(!f.calls.some(c => c.includes('fc-test-key')), 'the key never travels in a URL');
});

test('a fixed issue is resolved, not deleted, and comes back open if it returns', async () => {
  const clock: Clock = { now: new Date(NOW) };
  const { q, f, env } = await setup({}, clock);
  await seedGsc(q, [['/services', 120, '2026-10-15']]);
  await runJobNow(q, env, req(), 'health');
  const first = await issue(q, 'missing-meta-description', '/about');
  assert.equal(first.resolved_at, null);
  // A week later /about has a description and /services is indexable again.
  clock.now = new Date(NOW.getTime() + 7 * 86_400_000);
  f.pages = SITE_PAGES().map(p => p.url === PAGE('/about') ? { ...p, description: 'About us.' } : p.url === PAGE('/services') ? { ...p, html: '<html></html>' } : p);
  const r = await runJobNow(q, env, req(), 'health');
  assert.match(String(r.note), /2 resolved/);
  const fixed = await issue(q, 'missing-meta-description', '/about');
  assert.ok(fixed, 'the row is kept');
  assert.equal(new Date(fixed.resolved_at as string).toISOString(), clock.now.toISOString());
  assert.ok((await issue(q, 'noindex-with-traffic', '/services')).resolved_at);
  const still = await issue(q, 'noindex-with-traffic', '/draft');
  assert.deepEqual([still.resolved_at, new Date(still.last_seen as string).toISOString(), new Date(still.first_seen as string).toISOString()],
    [null, clock.now.toISOString(), NOW.toISOString()], 'a finding still present keeps its first_seen and moves last_seen');
  const view = await siteHealth(q, env);
  assert.equal(view.resolved, 2);
  assert.ok(!view.issues.some(i => i.kind === 'missing-meta-description' && i.url === PAGE('/about')));
  // It comes back: open again, with its first sighting kept.
  clock.now = new Date(NOW.getTime() + 14 * 86_400_000);
  f.pages = SITE_PAGES();
  await runJobNow(q, env, req(), 'health');
  const back = await issue(q, 'missing-meta-description', '/about');
  assert.deepEqual([back.resolved_at, new Date(back.first_seen as string).toISOString()], [null, NOW.toISOString()]);
});

test('a page title with <script> is stored as text, truncated, and sent as data', async () => {
  const { q, f, env } = await setup();
  const hostile = '<script>alert("x")</script>' + ' and more words'.repeat(30);
  f.pages = [{ url: PAGE('/'), title: hostile, description: 'Fine.' }, { url: PAGE('/x' + 'y'.repeat(3000)), title: 'Long URL', description: 'Fine.' }];
  await runJobNow(q, env, req(), 'health');
  const t = await issue(q, 'long-title', '/');
  assert.equal(t.detail.title, hostile.slice(0, 200), 'stored as the text it is, cut to 200 characters');
  assert.equal(t.detail.length, hostile.length);
  const long = (await q(`SELECT url FROM a_site_issues WHERE url LIKE '%xyyy%'`));
  assert.ok(long.every(r => String(r.url).length <= 2000), 'very long URLs are stored cut');
  const cookie = await signIn(env);
  const res = await health(req('/admin/api/content/health', { headers: { cookie } }), env);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  const body = await res.json() as any;
  assert.equal(body.issues.find((i: any) => i.kind === 'long-title').detail.title, hostile.slice(0, 200));
  assert.ok(findIssues([{ url: PAGE('/a'), status: 200, html: '', markdown: '', title: 'x', meta: { description: 'y', robots: '' }, links: [] }], new Map()).length === 0);
});

test('Run now while the weekly crawl holds the lease says it is already running', async () => {
  const { q, f, env } = await setup();
  const cookie = await signIn(env);
  const run = () => health(req('/admin/api/content/health?action=run', { method: 'POST', headers: { cookie, origin: SITE, 'content-type': 'application/json' }, body: '{}' }), env);
  await q(`INSERT INTO a_jobs (id, lease_until) VALUES ('health', $1::timestamptz)`, [new Date(NOW.getTime() + 120_000).toISOString()]);
  const held = await run();
  assert.equal(held.status, 409);
  assert.match(((await held.json()) as any).message, /already running/i);
  assert.equal(f.crawlStarts, 0, 'nothing was crawled');
  const view = await siteHealth(q, env);
  assert.equal(view.running, true);
  // The lease runs out: Run now runs the crawl.
  await q(`UPDATE a_jobs SET lease_until = NULL WHERE id = 'health'`);
  const now = await run();
  assert.equal(now.status, 200);
  const b = await now.json() as any;
  assert.deepEqual([b.ok, b.more], [true, false]);
  assert.equal(f.crawlStarts, 1);
  // Another site, another browser: a write from elsewhere is refused.
  const cross = await health(req('/admin/api/content/health?action=run', { method: 'POST', headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' }), env);
  assert.equal(cross.status, 403);
  assert.equal((await runSiteAudit(q, env, req())).ran, true, 'runSiteAudit is the same Run now, for agents');
});

test('a crawl that outlasts one run is picked up by the next, and PageSpeed falls back to the home page', async () => {
  const { q, f, env } = await setup();
  f.scrapingFor = 50;
  const first = await runJobNow(q, env, req(), 'health', 40_000);
  assert.deepEqual([first.ran, first.more], [true, true]);
  assert.match(String(first.note), /^Crawl crawl-1abc started\. 1 of 7 pages read so far\./);
  const view = await siteHealth(q, env);
  assert.equal(view.crawling, true);
  f.scrapingFor = 0;
  const second = await runJobNow(q, env, req(), 'health');
  assert.deepEqual([second.more, f.crawlStarts], [false, 1], 'the same crawl, not a new one');
  assert.deepEqual(f.psi.map(p => p.join(' ')).sort(), [`${PAGE('/')} desktop`, `${PAGE('/')} mobile`], 'no Search Console data: the home page');
  assert.match(String(second.note), /^Checked 7 pages/);
});

test('PageSpeed that runs out of time continues next run, and a failed measurement is stored as no answer', async () => {
  const { q, f, env } = await setup();
  f.psiStatus = 429;
  const r = await runJobNow(q, env, req(), 'health');
  assert.equal(r.more, false);
  const rows = await q(`SELECT performance, error FROM a_pagespeed`);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(x => x.performance === null && /limiting requests without a key/.test(String(x.error))), JSON.stringify(rows));
  const view = await siteHealth(q, env);
  assert.equal(view.mobilePerformance, null, 'a failed measurement never reads as a score of zero');
  // Not enough time left for a PageSpeed call: the crawl is checked, and PageSpeed waits for the next run.
  const { q: q2, f: f2, env: env2 } = await setup();
  const short = await runJobNow(q2, env2, req(), 'health', 60_000);
  assert.deepEqual([short.more, f2.psi.length], [true, 0]);
  assert.match(String(short.note), /^Checked 7 pages.*PageSpeed 0 of 1 pages/);
  const rest = await runJobNow(q2, env2, req(), 'health');
  assert.deepEqual([rest.more, f2.psi.length, f2.crawlStarts], [false, 2, 1], 'the next run measures and does not crawl again');
  assert.match(String(rest.note), /^Checked 7 pages/);
  assert.equal((await siteHealth(q2, env2)).pagesCrawled, 7);
});

test('a wrong Firecrawl key records a failed run, and the page says so instead of reading as zero', async () => {
  const { q, f, env } = await setup();
  f.fcStatus = 401;
  const r = await runJobNow(q, env, req(), 'health');
  assert.match(String(r.error), /Firecrawl refused the key \(401\)\. Check FIRECRAWL_API_KEY\./);
  const view = await siteHealth(q, env);
  assert.match(String(view.error), /refused the key/);
  assert.deepEqual([view.lastCrawlAt, view.pagesCrawled], [null, null]);
  // An empty crawl never resolves the issues already found.
  await q(`INSERT INTO a_site_issues (kind, url, severity, detail) VALUES ('missing-title', $1::text, 'low', '{}')`, [PAGE('/x')]);
  f.fcStatus = undefined; f.pages = [];
  const empty = await runJobNow(q, env, req(), 'health');
  assert.match(String(empty.error), /no pages/i);
  assert.equal((await q(`SELECT resolved_at FROM a_site_issues`))[0]!.resolved_at, null);
});

test('without the key the page is locked, and before the migration it says to run it', async () => {
  const { q, env } = await setup({ FIRECRAWL_API_KEY: undefined });
  const cookie = await signIn(env);
  const get = async () => { const res = await health(req('/admin/api/content/health', { headers: { cookie } }), env); return { status: res.status, body: await res.json() as any }; };
  assert.equal((await health(req(), env)).status, 401, 'signed in only');
  const off = await get();
  assert.deepEqual([off.status, off.body.ok, off.body.configured, off.body.issues], [200, true, false, []]);
  const run = await health(req('/admin/api/content/health?action=run', { method: 'POST', headers: { cookie, origin: SITE, 'content-type': 'application/json' }, body: '{}' }), env);
  assert.equal(run.status, 409);
  assert.match(((await run.json()) as any).message, /FIRECRAWL_API_KEY/);
  await q(`DROP TABLE a_site_issues`);
  const before = await get();
  assert.equal(before.status, 503);
  assert.match(before.body.message, /database migration/);
});

// ---------- Round 1 fixes ----------

test('noindex is a directive in a robots meta tag, never a substring: max-image-preview, data attributes and other tags do not count', async () => {
  const { noindexOf } = await import('../server/health.ts');
  assert.equal(noindexOf('<meta name="robots" content="max-image-preview:large">', 'max-image-preview:large'), null);
  assert.equal(noindexOf('<meta name="robots" content="max-image-preview:large" data-x="noindex">', ''), null, 'only the content of a robots tag');
  assert.equal(noindexOf('<meta name="description" content="Why we never noindex pages">', ''), null);
  assert.equal(noindexOf('<meta content="index, follow" name="robots">', ''), null);
  assert.equal(noindexOf('<meta name="robots" content="max-image-preview:large, noindex">', ''), 'max-image-preview:large, noindex');
  assert.equal(noindexOf('<meta content="NOINDEX,nofollow" name=robots>', ''), 'noindex, nofollow', 'any order, any case, bare values');
  assert.equal(noindexOf('<meta name="googlebot" content="noindex">', ''), 'noindex');
  assert.equal(noindexOf('', 'noindex, nofollow'), 'noindex, nofollow', 'the robots value the crawler read');
  const f = findIssues([{ url: PAGE('/contact'), status: 200, html: '<meta name="robots" content="max-image-preview:large"><title>x</title>', markdown: '', title: 'Contact', meta: { description: 'd', robots: 'max-image-preview:large' }, links: [] }], new Map());
  assert.ok(!f.some(x => x.kind === 'noindex-with-traffic'));
});

test('a query string or fragment is the same page, and a canonical to another page is a copy: no duplicate-title between them', () => {
  const pg = (url: string, over: Partial<{ html: string; title: string; status: number }> = {}) => ({ url, status: over.status ?? 200, html: over.html ?? '<html></html>', markdown: '', title: over.title ?? 'Contact', meta: { description: 'd', robots: '' }, links: [] });
  const f = findIssues([pg(PAGE('/contact')), pg(PAGE('/contact?size=176%20inch%20sign&utm=x')), pg(PAGE('/contact#form')), pg(PAGE('/about'), { title: 'About' })], new Map());
  assert.deepEqual(f.filter(x => x.kind === 'duplicate-title'), [], 'one /contact page, not three');
  const onlyQuery = findIssues([pg(PAGE('/quote?size=big'), { title: '' })], new Map());
  assert.deepEqual(onlyQuery.map(x => [x.kind, x.url]), [['missing-title', PAGE('/quote')]], 'a lone query address is reported as the page, without its query');
  const canon = findIssues([pg(PAGE('/pricing')), pg(PAGE('/pricing/print'), { html: '<link rel="canonical" href="https://sample.test/pricing/">' })], new Map());
  assert.deepEqual(canon.filter(x => x.kind === 'duplicate-title'), [], 'a page that names another as canonical is a copy');
  const broken = findIssues([pg(PAGE('/old?x=1'), { status: 404 })], new Map());
  assert.deepEqual(broken.map(x => [x.kind, x.url]), [['broken-page', PAGE('/old')]]);
});

test('only HTML pages are graded: a sitemap, robots.txt, llms.txt or a file raises nothing, and is still broken when it answers an error', async () => {
  const { pageOf } = await import('../server/firecrawl.ts');
  const { pagesOf } = await import('../server/health.ts');
  // The sitemap is a real crawl entry, cut down: XML, a 200, no title and no description.
  const got = (path: string, contentType: string | undefined, rawHtml: string, over: Record<string, unknown> = {}) => pageOf({ rawHtml, metadata: { sourceURL: PAGE(path), statusCode: 200, ...(contentType ? { contentType } : {}), ...over } })!;
  const XML = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://sample.test/</loc></url></urlset>';
  const files = [got('/sitemap.xml', 'application/xml', XML), got('/sitemap-en', 'text/xml; charset=utf-8', XML), got('/robots.txt', 'text/plain', 'User-agent: *'), got('/llms.txt', 'text/markdown', '# Sample'),
    got('/data', 'application/json', '{"a":1}'), got('/guide.pdf', undefined, ''), got('/sitemap.xml?v=2', undefined, XML), got('/feed', undefined, XML)];
  assert.deepEqual(findIssues(files, new Map()), []);
  assert.deepEqual(pagesOf(files), [], 'and the Page map does not list them');
  const kinds = (p: ReturnType<typeof got>) => findIssues([p], new Map()).map(f => f.kind).sort();
  const bare = ['missing-meta-description', 'missing-title'];
  assert.deepEqual(kinds(got('/about', 'text/html; charset=utf-8', '<html><body>x</body></html>')), bare, 'an HTML page with no title is still found');
  assert.deepEqual(kinds(got('/about', undefined, '<html><body>x</body></html>')), bare, 'and when the crawl names no type');
  assert.deepEqual(kinds(got('/old', 'application/xhtml+xml', '<?xml version="1.0"?><html><body>x</body></html>')), bare, 'XHTML is HTML');
  assert.deepEqual(kinds(got('/notes.txt', 'text/html', '<html><body>x</body></html>')), bare, 'what the server says wins over the address');
  assert.deepEqual(kinds(got('/sitemap.xml', 'text/html', '<html></html>', { statusCode: 404 })), ['broken-page']);
  assert.deepEqual(kinds(got('/sitemap.xml', 'application/xml', '', { statusCode: 500 })), ['broken-page']);
});

test('a crawl that read no HTML page is a failed run: it never resolves the open issues', async () => {
  const { q, env, f } = await setup();
  f.pages = [{ url: PAGE('/sitemap.xml'), html: '<?xml version="1.0"?><urlset></urlset>' }];
  await q(`INSERT INTO a_site_issues (kind, url, severity, detail, first_seen, last_seen) VALUES ('missing-title', $1::text, 'low', '{}'::jsonb, '2026-10-01', '2026-10-01')`, [PAGE('/about')]);
  const r = await runJobNow(q, env, req(), 'health');
  assert.match(String(r.error), /no pages/i);
  assert.equal((await q(`SELECT resolved_at FROM a_site_issues`))[0]!.resolved_at, null);
});

test('missing alt text counts only images with no alt attribute at all: alt="", picture, data-alt and bare attributes', async () => {
  const { imagesWithoutAlt } = await import('../server/health.ts');
  assert.deepEqual(imagesWithoutAlt('<img src="a.png" alt=""><img src="b.png" alt="B"><img src="c.png">'), { images: 3, missingAlt: 1 });
  assert.deepEqual(imagesWithoutAlt('<picture><source srcset="a.webp"><img src="a.png" alt=""></picture><picture><img src="b.png"></picture>'), { images: 2, missingAlt: 1 });
  assert.deepEqual(imagesWithoutAlt('<img src="a.png" data-alt="x" class="alt=hero"><img src=b.png alt>'), { images: 2, missingAlt: 1 }, 'data-alt is not alt; a bare alt attribute is');
  assert.deepEqual(imagesWithoutAlt('<div style="background-image:url(a.png)"></div>'), { images: 0, missingAlt: 0 }, 'CSS backgrounds are not images');
});

test('Mark as intended: stored on the finding, left out of the counts, kept across the next crawl, and restorable', async () => {
  const { q, env, clock } = await setup();
  await seedGsc(q, [['/services', 120, '2026-10-15']]);
  await runJobNow(q, env, req(), 'health');
  const cookie = await signIn(env);
  const post = (action: string, body: unknown) => health(req(`/admin/api/content/health?action=${action}`, { method: 'POST', headers: { cookie, origin: SITE, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env);
  const get = async () => (await (await health(req('/admin/api/content/health', { headers: { cookie } }), env)).json()) as any;
  const before = await get();
  const open = before.counts.open;
  assert.ok(before.issues.some((i: any) => i.kind === 'noindex-with-traffic' && i.url === PAGE('/services')));
  assert.equal((await post('ignore', { kind: 'nonsense', url: PAGE('/services') })).status, 400);
  assert.equal((await post('ignore', { kind: 'noindex-with-traffic', url: PAGE('/nowhere') })).status, 404);
  const r = await post('ignore', { kind: 'noindex-with-traffic', url: PAGE('/services') });
  assert.equal(r.status, 200);
  const after = await get();
  assert.equal(after.counts.open, open - 1, 'it leaves the counts');
  assert.ok(!after.issues.some((i: any) => i.kind === 'noindex-with-traffic' && i.url === PAGE('/services')));
  assert.deepEqual(after.ignored.map((i: any) => [i.kind, i.url, i.ignored.by]), [['noindex-with-traffic', PAGE('/services'), 'person@sample.test']]);
  // The next crawl sees it again and keeps the mark.
  clock.now = new Date(clock.now.getTime() + 8 * 86_400_000);
  await q(`UPDATE a_jobs SET last_run_at = NULL, last_ok_at = NULL, lease_until = NULL WHERE id = 'health'`, []);
  await runJobNow(q, env, req(), 'health');
  const again = await get();
  assert.equal(again.counts.open, open - 1, 'still intended after a new crawl');
  assert.equal(again.ignored.length, 1);
  const back = await post('restore', { kind: 'noindex-with-traffic', url: PAGE('/services') });
  assert.equal(back.status, 200);
  const restored = await get();
  assert.equal(restored.counts.open, open);
  assert.equal(restored.ignored.length, 0);
  assert.equal((await health(req('/admin/api/content/health?action=ignore', { method: 'POST', headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' }), env)).status, 403, 'same origin only');
});
