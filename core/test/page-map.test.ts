// Page map: the page list (sitemap, Search Console, visits and the crawl, deduped by path), the 28 day metrics, the
// sitemap's index, cap and failure shapes, the URL map import (both known formats), replace and remove, and the route's
// guards. Every outside fetch is answered by a fake env.fetch; nothing reaches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storeCrawl } from '../server/health.ts';
import { IMPORT_BYTES, IMPORT_ROWS, PAGE_CAP, parseCsv, pageMapRoute, pathOf, readMap, readSitemap, SITEMAP_URLS } from '../server/page-map.ts';
import { handle } from '../server/router.ts';
import type { Env, Query } from '../server/shared.ts';
import { id, insertAll, makeEnv, newDb, signIn, SITE, UA, type SeedEvent } from './helpers.ts';

// NOW is 2026-10-21 noon in Chicago: the window is Sep 23 to Oct 20.
const FROM = '2026-09-23', TO = '2026-10-20';
type Files = Record<string, { status?: number; body?: string; location?: string }>;
const urlset = (paths: string[], host = 'https://sample.test') => `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map(p => `<url><loc>${host}${p}</loc></url>`).join('')}</urlset>`;
const index = (urls: string[]) => `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(u => `<sitemap><loc>${u}</loc></sitemap>`).join('')}</sitemapindex>`;

function fakeSite(files: Files, calls: string[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method || 'GET'} ${url}`);
    const f = files[url];
    if (!f) return new Response('not found', { status: 404 });
    if (f.location) return new Response(null, { status: f.status || 301, headers: { location: f.location } });
    return new Response(f.body ?? '', { status: f.status || 200, headers: { 'content-type': 'application/xml' } });
  }) as typeof fetch;
}

async function setup(files: Files = {}, over: Partial<Env> = {}) {
  const { q } = await newDb(), calls: string[] = [];
  const env = makeEnv(q, { fetch: fakeSite(files, calls), ...over });
  const cookie = await signIn(env);
  const call = async (method: string, query = '', body?: unknown, h: Record<string, string> = {}) => {
    const headers: Record<string, string> = { origin: SITE, cookie, ...h };
    let payload: string | undefined;
    if (body !== undefined) { headers['content-type'] = headers['content-type'] || 'application/json'; payload = typeof body === 'string' ? body : JSON.stringify(body); }
    const res = await pageMapRoute(new Request(`${SITE}/admin/api/page-map${query}`, { method, headers, body: payload }), env);
    return { status: res.status, body: await res.json() as any };
  };
  return { q, env, calls, call, cookie };
}

const ev = (day: string, path: string, o: Partial<SeedEvent> = {}): SeedEvent => ({ ts: new Date(`${day}T17:00:00Z`), env: 'production', visitor: id(Math.floor(Math.random() * 1e9)), session: id(Math.floor(Math.random() * 1e9), 's'),
  type: 'pageview', path, title: 'Sample Co', ua: UA.mac, ...o });
async function gsc(q: Query, rows: Array<[string, string, string, number, number, number]>) {
  for (const [day, page, query, clicks, impressions, position] of rows) {
    await q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ($1::date, $2::text, $3::text, 'MOBILE', $4::int, $5::int, 0, $6::real)`, [day, query, page, clicks, impressions, position]);
  }
}
const byPath = (body: any) => new Map<string, any>(body.pages.map((p: any) => [p.path, p]));

test('the page list is the union of the sitemap, Search Console, visits and the crawl, one card per path, with orphans marked', async () => {
  const files: Files = {
    'https://sample.test/robots.txt': { body: 'User-agent: *\nSitemap: https://sample.test/sitemap-index.xml\nSitemap: https://cdn.elsewhere.test/sitemap.xml\n' },
    'https://sample.test/sitemap-index.xml': { body: index(['https://sample.test/sitemap-0.xml', 'https://other.test/sitemap-1.xml']) },
    'https://sample.test/sitemap-0.xml': { body: urlset(['/', '/services/', '/about', '/Blog/Post-1', '/brochure.pdf']) }
  };
  const { q, call, calls } = await setup(files);
  await gsc(q, [['2026-10-10', 'https://www.sample.test/services?utm=x', 'design studio', 5, 100, 4], ['2026-10-10', 'https://sample.test/old-page', 'old thing', 1, 20, 9],
    ['2026-10-10', 'https://other.test/x', 'not ours', 9, 90, 1]]);
  await insertAll(q, [ev('2026-10-05', '/about'), ev('2026-10-05', '/contact'), ev('2026-10-06', '/services')]);
  await q(`INSERT INTO a_crawl_pages (url, status, title, seen_at) VALUES ('https://sample.test/services', 200, 'Services', now()), ('https://sample.test/team', 200, 'Team', now())`);
  const r = await call('GET');
  assert.equal(r.status, 200);
  const m = byPath(r.body);
  assert.deepEqual([...m.keys()].sort(), ['/', '/Blog/Post-1', '/about', '/contact', '/old-page', '/services', '/team'], 'one card per path; the PDF, the other host and the query string are left out');
  assert.deepEqual(m.get('/services').sources, ['sitemap', 'search', 'visits', 'crawl']);
  assert.deepEqual(m.get('/about').sources, ['sitemap', 'visits']);
  assert.deepEqual(m.get('/old-page').sources, ['search']);
  assert.equal(m.get('/services').title, 'Services', 'the crawl title wins');
  assert.equal(m.get('/about').title, 'Sample Co', 'else the title the tracker recorded');
  assert.equal(m.get('/').title, null, 'else none');
  for (const p of ['/contact', '/old-page', '/team']) assert.equal(m.get(p).notInSitemap, true, `${p} is not in the sitemap`);
  for (const p of ['/', '/services', '/about']) assert.equal(m.get(p).notInSitemap, false, p);
  assert.deepEqual(r.body.counts, { pages: 7, notInSitemap: 3, withIssues: 0, redirects: 0, notLive: 0 });
  assert.deepEqual([r.body.sitemap.ok, r.body.sitemap.count, r.body.sitemap.files], [true, 4, 2]);
  assert.ok(calls.every(c => /^GET https:\/\/sample\.test\//.test(c)), `only Your site's own domain was fetched: ${calls.join(', ')}`);
  assert.ok(!calls.some(c => c.includes('other.test') || c.includes('elsewhere.test')));
});

test('paths are normalised the way site health matches pages', () => {
  assert.equal(pathOf('https://sample.test/a/b/?x=1#top', 'sample.test'), '/a/b');
  assert.equal(pathOf('https://www.sample.test/', 'sample.test'), '/');
  assert.equal(pathOf('https://other.test/a', 'sample.test'), null);
  assert.equal(pathOf('/only/a/path/'), '/only/a/path');
  assert.equal(pathOf('/file.pdf'), null);
  assert.equal(pathOf('mailto:a@b.co'), null);
});

test('the sitemap: /sitemap.xml without robots lines, an index one level down, the cap, and a failure said plainly', async () => {
  const lots = Array.from({ length: 600 }, (_, i) => `/p/${i}`);
  {
    const calls: string[] = [];
    const env = makeEnv((async () => []) as Query, { fetch: fakeSite({ 'https://sample.test/sitemap.xml': { body: index(['https://sample.test/a.xml', 'https://sample.test/b.xml']) },
      'https://sample.test/a.xml': { body: urlset(lots.slice(0, 300)) }, 'https://sample.test/b.xml': { body: urlset(lots.slice(300)) } }, calls) });
    const s = await readSitemap(env, 'sample.test');
    assert.equal(SITEMAP_URLS, 500);
    assert.deepEqual([s.ok, s.urls.length, s.capped, s.files], [true, 500, true, 3]);
    assert.ok(!calls.includes('GET https://sample.test/sitemap-index.xml'), 'once /sitemap.xml is read, /sitemap-index.xml is not asked for');
  }
  {
    // Astro's layout: no /sitemap.xml, the index at /sitemap-index.xml.
    const env = makeEnv((async () => []) as Query, { fetch: fakeSite({ 'https://sample.test/sitemap-index.xml': { body: index(['https://sample.test/sitemap-0.xml']) },
      'https://sample.test/sitemap-0.xml': { body: urlset(['/', '/a']) } }, []) });
    const s = await readSitemap(env, 'sample.test');
    assert.deepEqual([s.ok, s.urls.length, s.url], [true, 2, 'https://sample.test/sitemap-index.xml']);
  }
  {
    const env = makeEnv((async () => []) as Query, { fetch: fakeSite({ 'https://sample.test/sitemap.xml': { status: 500, body: 'oops' } }, []) });
    const s = await readSitemap(env, 'sample.test');
    assert.equal(s.ok, false);
    assert.match(s.error!, /^The sitemap at https:\/\/sample\.test\/sitemap\.xml could not be read \(500\)\.$/);
  }
  {
    const env = makeEnv((async () => []) as Query, { fetch: fakeSite({ 'https://sample.test/sitemap.xml': { body: '<html>Not here</html>' } }, []) });
    assert.match((await readSitemap(env, 'sample.test')).error!, /not a sitemap/);
  }
});

test('the sitemap is read through guarded-fetch on the site\'s own domain: no redirect to another host and no private address', async () => {
  const calls: string[] = [];
  const env = makeEnv((async () => []) as Query, { fetch: fakeSite({
    'https://sample.test/sitemap.xml': { status: 301, location: 'https://www.sample.test/sitemap.xml' },
    'https://www.sample.test/sitemap.xml': { body: index(['https://www.sample.test/s1.xml']) },
    'https://www.sample.test/s1.xml': { status: 302, location: 'https://evil.test/s1.xml' },
    'https://evil.test/s1.xml': { body: urlset(['/stolen']) },
    'https://sample.test/sitemap-index.xml': { status: 404 }
  }, calls) });
  const s = await readSitemap(env, 'sample.test');
  assert.ok(s.ok, 'the www redirect is the same site');
  assert.deepEqual(s.urls, []);
  assert.ok(!calls.some(c => c.includes('evil.test')), `a redirect to another host is never followed: ${calls.join(', ')}`);
  const priv = makeEnv((async () => []) as Query, { fetch: fakeSite({ 'https://sample.test/sitemap.xml': { body: urlset(['/a']) } }, calls), lookup: async () => [{ address: '10.0.0.5', family: 4 }] });
  const before = calls.length;
  const p = await readSitemap(priv, 'sample.test');
  assert.deepEqual([p.ok, calls.length], [false, before], 'a name that resolves to a private address is never fetched');
  assert.match(p.error!, /refused/);
});

test('a failed sitemap is said plainly and the other lists still show; Your site on a preview address is not read at all', async () => {
  const { q, call } = await setup({ 'https://sample.test/sitemap.xml': { status: 503 } });
  await insertAll(q, [ev('2026-10-05', '/about')]);
  const r = (await call('GET')).body;
  assert.equal(r.sitemap.ok, false);
  assert.match(r.sitemap.error, /could not be read \(503\)/);
  assert.deepEqual(r.pages.map((p: any) => p.path), ['/about'], 'the visits still list the page');
  assert.equal(r.pages[0].notInSitemap, false, 'with no sitemap read, nothing is marked missing from it');

  const pv = await setup({}, { site: { name: 'Sample Co' } });
  await insertAll(pv.q, [ev('2026-10-05', '/about')]);
  const res = await pageMapRoute(new Request('https://my-branch.vercel.app/admin/api/page-map', { headers: { cookie: pv.cookie } }), pv.env);
  const b = await res.json() as any;
  assert.equal(res.status, 200);
  assert.deepEqual([b.site.ok, b.site.domain, b.sitemap.ok, b.sitemap.skipped], [false, 'my-branch.vercel.app', false, true]);
  assert.match(b.site.message, /Your site is still my-branch\.vercel\.app/);
  assert.deepEqual(pv.calls, [], 'nothing is fetched for a preview address');
  assert.deepEqual(b.pages.map((p: any) => p.path), ['/about']);
});

test('per page: views and leads in the 28 days ending yesterday, Search Console with weighted position and top queries, open issues, status and AI citations', async () => {
  const { q, call } = await setup({ 'https://sample.test/sitemap.xml': { body: urlset(['/services', '/about']) } });
  await insertAll(q, [
    ev(FROM, '/services'), ev(FROM, '/services'), ev('2026-09-22', '/services'), ev('2026-10-21', '/services'), ev(TO, '/services', { is_test: true }),
    ev(TO, '/services', { type: 'lead', lead_kind: 'form', lead_target: 'contact' }), ev(TO, '/services', { type: 'lead', lead_kind: 'email', lead_target: '?subject=share' }),
    ev(TO, '/services', { type: 'lead', lead_kind: 'call', lead_target: '+15555550100' })
  ]);
  await q(`UPDATE a_events SET is_internal = true WHERE id = (SELECT min(id) FROM a_events WHERE ts::date = $1::date)`, [FROM]);
  await insertAll(q, [ev(FROM, '/services', { title: 'Our services' })]);
  // Search Console uses Content's window: 28 days ending on its last final day (3 days back), here Sep 21 to Oct 18.
  const GF = '2026-09-21', GT = '2026-10-18';
  await gsc(q, [[GF, 'https://sample.test/services', 'design studio', 4, 100, 2], [GT, 'https://sample.test/services/', 'design studio', 1, 100, 4],
    [GT, 'https://sample.test/services', 'branding', 0, 300, 10], ['2026-09-20', 'https://sample.test/services', 'too early', 50, 500, 1],
    [TO, 'https://sample.test/services', 'not final yet', 70, 700, 1]]);
  await q(`INSERT INTO a_site_issues (kind, url, severity, detail) VALUES
    ('missing-meta-description', 'https://sample.test/services', 'medium', '{}'),
    ('noindex-with-traffic', 'https://sample.test/services', 'high', '{"ignored": {"by": "x", "at": "y"}}'),
    ('broken-page', 'https://sample.test/gone', 'medium', '{"statusCode": 404}')`);
  await q(`INSERT INTO a_site_issues (kind, url, severity, detail, resolved_at) VALUES ('missing-title', 'https://sample.test/about', 'low', '{}', now())`);
  await q(`INSERT INTO a_prompts (id, text, engines, active, created_by) VALUES ('p1aaaaaaaaaa', 'best design studio', '{chatgpt,gemini}', true, 'x'), ('p2aaaaaaaaaa', 'who builds sites', '{chatgpt}', true, 'x')`);
  const run = (p: string, e: string, at: string, cited: boolean, url: string) => q(`INSERT INTO a_prompt_runs (prompt_id, engine, checked_at, ok, cited, named, sources, brands, excerpt, cost_micro, attempts)
    VALUES ($1::text, $2::text, $3::timestamptz, true, $4::bool, false, $5::jsonb, '[]', '', 0, 1)`, [p, e, at, cited, JSON.stringify([{ domain: cited ? 'sample.test' : 'rival.test', url, title: 'x' }])]);
  await run('p1aaaaaaaaaa', 'chatgpt', '2026-10-19T10:00:00Z', true, 'https://sample.test/services/');
  await run('p1aaaaaaaaaa', 'gemini', '2026-10-19T10:00:00Z', true, 'https://www.sample.test/services');
  await run('p2aaaaaaaaaa', 'chatgpt', '2026-10-01T10:00:00Z', true, 'https://sample.test/about');
  await run('p2aaaaaaaaaa', 'chatgpt', '2026-10-18T10:00:00Z', false, 'https://rival.test/about');
  const r = (await call('GET')).body;
  assert.deepEqual(r.window, { from: FROM, to: TO, days: 28 });
  const s = byPath(r).get('/services');
  assert.equal(s.views, 2, 'two pageviews on the first day count; the day before, today, a test and an internal one do not');
  assert.equal(s.leads, 2, 'the form and the call; a mailto with no address is not a lead');
  assert.equal(s.title, 'Our services', 'the newest title the tracker recorded');
  assert.deepEqual([s.clicks, s.impressions, s.position], [5, 500, 7.2], 'position is weighted by impressions: (2x100 + 4x100 + 10x300) / 500');
  assert.deepEqual(s.queries.map((x: any) => [x.query, x.clicks, x.impressions, x.position]), [['design studio', 5, 200, 3], ['branding', 0, 300, 10]]);
  assert.deepEqual([r.search.from, r.search.to, r.search.through], [GF, GT, GT], 'the same window as Content, Search Console, not the views window');
  assert.deepEqual([s.issues.count, s.issues.items.map((i: any) => i.label)], [1, ['No meta description']], 'Mark as intended and resolved findings are left out');
  assert.deepEqual([s.cited.answers, s.cited.prompts], [2, ['best design studio']]);
  assert.equal(byPath(r).get('/about').cited.answers, 0, 'only the latest answer to each prompt and engine counts');
  const gone = byPath(r).get('/gone');
  assert.deepEqual([gone.status, gone.sources, gone.issues.count], [404, ['crawl'], 1], 'an open finding\'s page was in the latest crawl');
  assert.equal(r.counts.withIssues, 2);
});

test('the health job keeps the latest crawl\'s pages, and before the migration it carries on', async () => {
  const { q, env } = await setup();
  const pg = (url: string, status: number | null, title: string) => ({ url, status, title, html: '', markdown: '', meta: { description: '', robots: '' }, links: [] });
  await storeCrawl(q, env, [pg('https://sample.test/a', 200, 'A'), pg('https://sample.test/b', 404, '')]);
  assert.deepEqual((await q(`SELECT url, status, title FROM a_crawl_pages ORDER BY url`)).map(r => [r.url, r.status, r.title]), [['https://sample.test/a', 200, 'A'], ['https://sample.test/b', 404, null]]);
  env.now = () => new Date('2026-10-28T17:00:00Z');
  await storeCrawl(q, env, [pg('https://sample.test/a', 301, 'A moved')]);
  assert.deepEqual((await q(`SELECT url, status FROM a_crawl_pages`)).map(r => [r.url, r.status]), [['https://sample.test/a', 301]], 'a page the new crawl did not see goes');
  await q(`DROP TABLE a_crawl_pages`);
  await storeCrawl(q, env, [pg('https://sample.test/a', 200, 'A')]);
});

const WIDE_FORMAT = [
  'old_url,status_code,decision,new_url,reason,has_clicks,has_backlinks,notes',
  'https://sample.test/,200,keep,https://sample.test/,Home,yes,yes,',
  'https://sample.test/old-services,200,retire,https://sample.test/services,"Merged into services, with the pricing",yes,no,"Check the ""pricing"" anchor"',
  'https://sample.test/drafts/idea,200,review,,"Thin page, few visits",no,no,',
  'https://sample.test/legacy,200,maybe later,,Unsure,no,no,'
].join('\r\n');
const LIVE_FORMAT = [
  'old_url,new_url,decision,reason,live_status,redirect_target',
  '/tours/old,,redirect,Renamed,302,/tours',
  '/tours,/tours,keep,,200,',
  '/brand-new,/brand-new,new,Launch page,,'
].join('\n');

test('CSV: both known formats import, with quoted commas, quotes and an unknown decision kept as written', async () => {
  const { q, call } = await setup({ 'https://sample.test/sitemap.xml': { body: urlset(['/', '/services', '/tours']) } });
  const b = await call('POST', '?action=import', { csv: WIDE_FORMAT, name: 'url-map.csv' });
  assert.deepEqual([b.status, b.body], [200, { ok: true, rows: 4, skipped: 0, duplicates: 0 }]);
  const row = (await q(`SELECT reason, notes, decision, imported_by FROM a_page_map WHERE old_path = '/old-services'`))[0]!;
  assert.deepEqual([row.reason, row.notes, row.decision, row.imported_by], ['Merged into services, with the pricing', 'Check the "pricing" anchor', 'retire', 'person@sample.test']);
  let r = (await call('GET')).body, m = byPath(r);
  const old = m.get('/old-services');
  assert.deepEqual([old.live, old.migration.redirect, old.migration.target, old.migration.code, old.migration.label, old.migration.targetLive], [false, true, '/services', '301', 'Retire', true]);
  assert.deepEqual(m.get('/services').incoming, [{ from: '/old-services', decision: 'retire', label: 'Retire', code: '301' }], 'the page it sends people to says where they came from');
  assert.deepEqual([m.get('/drafts/idea').live, m.get('/drafts/idea').migration.label], [false, 'Review'], 'a review row with no live page still shows, not live');
  assert.equal(m.get('/legacy').migration.label, 'maybe later', 'an unknown decision shows as written');
  assert.deepEqual([m.get('/').live, m.get('/').migration.label, m.get('/').migration.target], [true, 'Keep', null]);
  assert.deepEqual(r.map && [r.map.rows, r.map.notLive, r.map.importedBy], [4, 3, 'person@sample.test']);
  assert.deepEqual([r.counts.redirects, r.counts.notLive], [1, 3]);

  // Replace: the second format's file takes the first one's place.
  const o = await call('POST', '?action=import', LIVE_FORMAT, { 'content-type': 'text/csv' });
  assert.deepEqual([o.status, o.body.rows], [200, 3]);
  r = (await call('GET')).body; m = byPath(r);
  assert.equal(m.get('/old-services'), undefined, 'the old map is gone');
  assert.deepEqual([m.get('/tours/old').migration.code, m.get('/tours/old').migration.target, m.get('/tours/old').migration.redirect], ['302', '/tours', true], 'live_status and redirect_target are read');
  assert.deepEqual(m.get('/tours').incoming.map((x: any) => [x.from, x.code]), [['/tours/old', '302']]);
  assert.equal(m.get('/brand-new').migration.label, 'New');
  // Remove.
  const d = await call('DELETE');
  assert.deepEqual([d.status, d.body], [200, { ok: true, removed: 3 }]);
  r = (await call('GET')).body;
  assert.equal(r.map, null);
  assert.ok(r.pages.every((p: any) => !p.migration && p.live));
});

test('CSV: bad files are refused with a plain reason, and the size and row caps hold', async () => {
  const { q, call } = await setup();
  await call('POST', '?action=import', { csv: LIVE_FORMAT });
  const bad: Array<[string, number, RegExp]> = [
    ['decision,new_url\nkeep,/a', 400, /no old_url column/],
    ['old_url,decision\n"/a,keep\n/b,keep', 400, /starts on line 2 never ends/],
    ['old_url,decision\n', 400, /no rows/],
    ['', 400, /empty/],
    ['old_url\nmailto:a@b.co\n', 400, /No row has an old URL/],
    ['old_url\n' + '/p\n'.repeat(IMPORT_ROWS + 1), 413, /most a URL map can hold is 5,000/],
    ['old_url,notes\n/a,' + 'x'.repeat(IMPORT_BYTES), 413, /larger than 1 MB/]
  ];
  for (const [csv, status, msg] of bad) {
    const r = await call('POST', '?action=import', { csv });
    assert.equal(r.status, status, csv.slice(0, 40));
    assert.match(r.body.message, msg);
  }
  assert.equal((await call('POST', '?action=import', { file: 'x' })).status, 400);
  assert.equal((await call('POST', '?action=import', 'old_url\n/a', { 'content-type': 'application/xml' })).status, 415);
  assert.equal((await call('POST', '?action=other', { csv: LIVE_FORMAT })).status, 400);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_page_map`))[0]!.n), 3, 'a refused file leaves the map as it was');
  const dupes = readMap('old_url\n/a\n/a/\n/A\n/b');
  assert.ok(!('error' in dupes) && dupes.rows.length === 2 && dupes.duplicates === 2);
  assert.deepEqual(parseCsv('a,"b,c",d\r\n"x ""y""",,z'), [['a', 'b,c', 'd'], ['x "y"', '', 'z']]);
});

test('the route: signed out is 401, a write from another site is 403, and before the migration it is 503, never a 500', async () => {
  const { q, env, call } = await setup();
  const anon = async (method: string, h: Record<string, string> = {}) => (await pageMapRoute(new Request(`${SITE}/admin/api/page-map?action=import`, { method, headers: { origin: SITE, 'content-type': 'application/json', ...h }, body: method === 'GET' ? undefined : JSON.stringify({ csv: LIVE_FORMAT }) }), env)).status;
  assert.equal(await anon('GET'), 401);
  assert.equal(await anon('POST'), 401);
  assert.equal(await anon('DELETE'), 401);
  assert.equal((await call('POST', '?action=import', { csv: LIVE_FORMAT }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await call('POST', '?action=import', { csv: LIVE_FORMAT }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call('DELETE', '', undefined, { origin: 'https://evil.test' })).status, 403);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_page_map`))[0]!.n), 0, 'nothing was written');
  assert.equal((await pageMapRoute(new Request(`${SITE}/admin/api/page-map`, { method: 'PUT', headers: { origin: SITE } }), env)).status, 405);
  // Through the catch-all, as a site mounts it.
  const via = await handle(new Request(`${SITE}/admin/api/page-map`), env);
  assert.equal(via.status, 401);
  await q(`DROP TABLE a_page_map`);
  for (const [m, b] of [['GET', undefined], ['POST', { csv: LIVE_FORMAT }], ['DELETE', undefined]] as const) {
    const r = await call(m, m === 'POST' ? '?action=import' : '', b);
    assert.deepEqual([r.status, r.body.ok], [503, false], m);
    assert.match(r.body.message, /needs the database migration/);
  }
  const fresh = await setup();
  await fresh.q(`DROP TABLE a_crawl_pages`);
  assert.equal((await fresh.call('GET')).status, 503);
});

test('over the cap the URL map\'s rows and the busiest pages are kept, and the rest are counted', async () => {
  const many = Array.from({ length: PAGE_CAP + 5 }, (_, i) => `/p/${i}`);
  const { q, call } = await setup({ 'https://sample.test/sitemap.xml': { body: urlset(many.slice(0, 400)) } });
  for (let i = 0; i < many.length; i += 400) await q(`INSERT INTO a_crawl_pages (url, status, title, seen_at) SELECT 'https://sample.test' || p, 200, NULL, now() FROM unnest($1::text[]) AS p`, [many.slice(i, i + 400)]);
  await insertAll(q, [ev('2026-10-05', '/p/1004')]);
  const r = (await call('GET')).body;
  assert.equal(r.pages.length, PAGE_CAP);
  assert.equal(r.truncated, 5);
  assert.ok(r.pages.some((p: any) => p.path === '/p/1004'), 'a page with visits is kept');
});
