// prLog, and the page compare on Production with its route (core/server/review-changes.ts, review.ts), against PGlite,
// the fake GitHub and fake pages. Pull requests, people, pages and wording are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changesFor, controlCookie, PAGE_BYTES, PAGE_HOPS, PAGE_TIMEOUT_MS, prLog } from '../server/review-changes.ts';
import { readChanges, readLog, saveChanges, saveLog } from '../server/review-changes-store.ts';
import { reviewKey } from '../server/review-key.ts';
import { setReasons, syncPrs, type PrSnapshot } from '../server/review-queue.ts';
import { reviewRoute } from '../server/review.ts';
import type { Env } from '../server/shared.ts';
import { fakeGitHub } from './fake-github.ts';
import { makeEnv, newDb, signIn } from './helpers.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const envFor = (g: ReturnType<typeof fakeGitHub>): Env => ({ GITHUB_REPO: 'o/r', GITHUB_TOKEN: 'tok', fetch: g.fetch });
const commit = (i: number) => ({ sha: `c${i}`, message: `m${i}`, author: 'dev', at: '2026-12-01T00:00:00Z' });
const file = (i: number) => ({ name: `f${i}.md`, status: 'modified' as const, additions: i, deletions: 1 });

test('prLog reads GitHub once per head and then the cache', async () => {
  const { q } = await newDb();
  const g = fakeGitHub({ prCommits: { 7: [commit(1), commit(2)] }, prFiles: { 7: [file(1)] } });
  const a = await prLog(q, envFor(g), 7, 'h1', NOW);
  const calls = g.calls.length;
  assert.ok(calls > 0);
  const b = await prLog(q, envFor(g), 7, 'h1', NOW);
  assert.equal(g.calls.length, calls, 'the second read is the cache');
  assert.deepEqual(b, a);
  await prLog(q, envFor(g), 7, 'h2', NOW);
  assert.ok(g.calls.length > calls, 'a new head asks GitHub again');
});

test('prLog keeps 20 of each with the totals', async () => {
  const { q } = await newDb();
  const g = fakeGitHub({ prCommits: { 7: Array.from({ length: 30 }, (_, i) => commit(i)) }, prFiles: { 7: Array.from({ length: 25 }, (_, i) => file(i)) } });
  const log = (await prLog(q, envFor(g), 7, 'h1', NOW))!;
  assert.equal(log.commits.length, 20);
  assert.equal(log.commitCount, 30);
  assert.equal(log.commits[0]!.sha, 'c29', 'newest first');
  assert.equal(log.files.length, 20);
  assert.equal(log.fileCount, 25);
  assert.equal(log.files[0]!.name, 'f0.md', "GitHub's order");
  assert.equal(log.files[3]!.additions, 3);
});

test('prLog is null without GITHUB_TOKEN, and on a 401, and saves nothing', async () => {
  const { q } = await newDb();
  const g = fakeGitHub({ prCommits: { 7: [commit(1)] } });
  assert.equal(await prLog(q, { GITHUB_REPO: 'o/r', fetch: g.fetch }, 7, 'h1', NOW), null);
  assert.equal(g.calls.length, 0);
  g.state.unauthorized = true;
  assert.equal(await prLog(q, envFor(g), 7, 'h1', NOW), null);
  assert.equal(await readLog(q, 7, 'h1'), null);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_review_pr_log`))[0]!.n), 0);
});

// ---------- The page compare on Production (changesFor, fetchPage, controlCookie) and its route ----------
// PR 7 changes /about at head h7, and the review site's build gate1 holds it. The live site is sample.test, the review
// site review.sample.test; env.fetch sends api.github.com to the fake GitHub and the page hosts to `pages` below.

const LIVE = 'https://sample.test';
const REVIEW = 'https://review.sample.test';
const htmlOf = (body: string) => `<!doctype html><html><head><title>T</title></head><body>${body}</body></html>`;
const LIVE_ABOUT = htmlOf(`<h1>About us</h1><p>We fix doors every day.</p><button>See pricing</button><img src="/img/a.jpg" alt="">`);
const REVIEW_ABOUT = htmlOf(`<h1>About our team</h1><p>We fix doors every day.</p><p>Same day visits.</p><img src="/img/b.jpg" alt="">`);
const ABOUT_BULLETS = [
  { change: 'changed', what: 'heading', text: 'About our team', was: 'About us', nth: 0 },
  { change: 'removed', what: 'button', text: 'See pricing' },
  { change: 'added', what: 'paragraph', text: 'Same day visits.', nth: 0 },
  { change: 'changed', what: 'image', text: 'b.jpg', was: 'a.jpg', nth: 0 }
];

type Answer = Response | (() => Response | Promise<Response>);
interface PageCall { url: string; headers: Record<string, string>; signal: unknown }
const snapOf = (pr: number, over: Partial<PrSnapshot> = {}): PrSnapshot => ({
  pr, title: `Pull ${pr}`, url: `https://github.com/o/r/pull/${pr}`, author: 'sam', draft: false, head: `h${pr}`, state: 'open',
  mergedAt: null, pages: [{ path: '/about', kind: 'changed' }], siteWide: false, inSrc: true, reason: null, ...over
});
const redirect = (location: string, status = 302) => new Response('', { status, headers: { location } });

async function harness(over: Partial<Env> = {}) {
  const { q } = await newDb();
  await syncPrs(q, [snapOf(7)], NOW);
  await setReasons(q, new Map(), new Map([[7, 'h7']]), NOW);
  await q(`INSERT INTO a_review_site (id, sha, key_gen, current_main) VALUES (1, 'gate1', 3, 'm1')`);
  const g = fakeGitHub({ refs: { main: 'm1' }, prCommits: { 7: [commit(1), commit(2)] }, prFiles: { 7: [file(1)] } });
  const pages: Record<string, Answer> = { [`${LIVE}/about`]: () => new Response(LIVE_ABOUT), [`${REVIEW}/about`]: () => new Response(REVIEW_ABOUT) };
  const calls: PageCall[] = [];
  const fetchFn = (async (input: any, init: any = {}) => {
    const url = String(input);
    if (url.startsWith('https://api.github.com/')) return g.fetch(input, init);
    calls.push({ url, headers: { ...(init.headers ?? {}) }, signal: init.signal });
    const a = pages[url];
    if (!a) return new Response('Not found', { status: 404 });
    return typeof a === 'function' ? a() : a;
  }) as typeof fetch;
  const env = makeEnv(q, { GITHUB_REPO: 'o/r', GITHUB_TOKEN: 'tok', ANALYTICS_REVIEW_URL: REVIEW, fetch: fetchFn, ...over }, { now: NOW });
  const stored = async () => Number((await q(`SELECT count(*)::int AS n FROM a_review_changes`))[0]!.n);
  return { q, g, env, pages, calls, stored, read: (path: string | null = '/about', pr = 7) => changesFor(q, env, pr, path, LIVE, NOW) };
}

test('a changed page answers its bullets and is stored', async () => {
  const h = await harness();
  const a = (await h.read())!;
  assert.equal(a.page?.state, 'ready');
  assert.deepEqual(a.page?.bullets, ABOUT_BULLETS);
  assert.deepEqual([a.page?.message, a.page?.removed, a.page?.others, a.page?.behind, a.page?.comparedAt], [null, 1, [], false, NOW.toISOString()]);
  assert.deepEqual(h.calls.map(c => c.url).sort(), [`${REVIEW}/about`, `${LIVE}/about`]);
  for (const c of h.calls) {
    assert.equal(c.headers['user-agent'], 'AnalyticsReviewCompare/1');
    assert.equal(c.headers.accept, 'text/html');
    assert.ok(c.signal instanceof AbortSignal, 'each fetch has a timeout');
  }
  assert.deepEqual(await readChanges(h.q, { pr: 7, path: '/about', head: 'h7', build: 'gate1' }), a.page);
  const before = h.calls.length;
  const again = (await h.read())!;
  assert.equal(h.calls.length, before, 'the second read makes no page request');
  assert.deepEqual(again.page, a.page);
});

test('a new head or a new build compares again', async () => {
  const h = await harness();
  await h.read();
  assert.equal(h.calls.length, 2);
  await h.q(`UPDATE a_review_site SET sha = 'gate2'`);
  assert.equal((await h.read())!.page?.state, 'ready');
  assert.equal(h.calls.length, 4, 'a new build compares again');
  await syncPrs(h.q, [snapOf(7, { head: 'h7b' })], NOW);
  await setReasons(h.q, new Map(), new Map([[7, 'h7b']]), NOW);
  assert.equal((await h.read())!.page?.state, 'ready');
  assert.equal(h.calls.length, 6, 'a new head compares again');
  assert.equal(await h.stored(), 1, 'one row per PR page');
});

test('a PR not built at its head is not_built and fetches nothing', async () => {
  const h = await harness();
  await syncPrs(h.q, [snapOf(7, { head: 'h7b' })], NOW);
  const a = (await h.read())!;
  assert.deepEqual(a.page, { state: 'not_built', message: null, bullets: [], removed: 0, others: [], behind: false, comparedAt: null });
  // Built at its head, but the review site has no confirmed build.
  await setReasons(h.q, new Map(), new Map([[7, 'h7b']]), NOW);
  await h.q(`UPDATE a_review_site SET sha = NULL`);
  assert.equal((await h.read())!.page?.state, 'not_built');
  assert.equal(h.calls.length, 0);
  assert.equal(await h.stored(), 0);
});

test('a live 404 is new_page with one bullet per h1 and h2', async () => {
  const h = await harness();
  delete h.pages[`${LIVE}/about`];
  h.pages[`${REVIEW}/about`] = () => new Response(htmlOf(`<h1>New guide</h1><h2>Step one</h2><h3>Detail</h3><p>Text</p><h2>Step two</h2>`));
  const a = (await h.read())!;
  assert.equal(a.page?.state, 'new_page');
  assert.deepEqual(a.page?.bullets, [
    { change: 'added', what: 'heading', text: 'New guide', nth: 0 },
    { change: 'added', what: 'heading', text: 'Step one', nth: 0 },
    { change: 'added', what: 'heading', text: 'Step two', nth: 0 }
  ]);
  assert.equal(a.page?.removed, 0);
  assert.equal(await h.stored(), 1);
});

test('a page the PR adds is new_page whatever the live site answers, and the live page is not fetched', async () => {
  const h = await harness();
  await syncPrs(h.q, [snapOf(7, { pages: [{ path: '/about', kind: 'new' }] })], NOW);
  await setReasons(h.q, new Map(), new Map([[7, 'h7']]), NOW);
  // A soft 404: the live site answers 200 with its not found page.
  h.pages[`${LIVE}/about`] = () => new Response(htmlOf('<h1>Page not found</h1><p>Try the home page.</p>'));
  h.pages[`${REVIEW}/about`] = () => new Response(htmlOf('<h1>New guide</h1><h3>Step one</h3><h2>Step one</h2><p>Text</p>'));
  const a = (await h.read())!;
  assert.equal(a.page?.state, 'new_page');
  assert.deepEqual(a.page?.bullets, [
    { change: 'added', what: 'heading', text: 'New guide', nth: 0 },
    { change: 'added', what: 'heading', text: 'Step one', nth: 1 }
  ], 'nth counts every heading of the review page, the h3 too');
  assert.equal(a.page?.removed, 0);
  assert.ok(!h.calls.some(c => c.url.startsWith(LIVE)), 'the live page is not read for a new page');
  assert.equal(await h.stored(), 1);
});

test('three identical links on the live page and four on the review page store an added link with nth 3', async () => {
  const h = await harness();
  const more = '<a href="/more">Learn more</a>';
  h.pages[`${LIVE}/about`] = () => new Response(htmlOf(`<h1>About us</h1>${more.repeat(3)}`));
  h.pages[`${REVIEW}/about`] = () => new Response(htmlOf(`<h1>About us</h1>${more.repeat(4)}`));
  const a = (await h.read())!;
  assert.deepEqual(a.page?.bullets, [{ change: 'added', what: 'link', text: 'Learn more', nth: 3 }]);
  assert.deepEqual((await readChanges(h.q, { pr: 7, path: '/about', head: 'h7', build: 'gate1' }))?.bullets, a.page?.bullets, 'the stored result carries nth');
});

test('the same wording is no_change', async () => {
  const h = await harness();
  h.pages[`${REVIEW}/about`] = () => new Response(LIVE_ABOUT.replace('<h1>', '<h1 class="big">'));
  const a = (await h.read())!;
  assert.deepEqual([a.page?.state, a.page?.bullets, a.page?.removed], ['no_change', [], 0]);
  assert.equal(await h.stored(), 1);
});

test('the review fetch carries a_review_key for the current generation and the control cookie; the live fetch only the control cookie', async () => {
  const h = await harness();
  // Before any test runs: the live fetch sends no cookie at all, the review fetch only the key.
  await h.read();
  const key = reviewKey(h.env, 3);
  assert.equal(h.calls.find(c => c.url.startsWith(LIVE))!.headers.cookie, undefined);
  assert.equal(h.calls.find(c => c.url.startsWith(REVIEW))!.headers.cookie, `a_review_key=${key}`);
  await h.q(`INSERT INTO a_ab_tests (id, name, control_path, variants, status, created_by) VALUES
    ('abc123def0', 'Hero', '/about', '[{"key":"a","label":"A","path":"/about","weight":50},{"key":"b","label":"B","path":"/about-b","weight":50}]', 'running', 'sam'),
    ('zzz999yyy0', 'Old', '/about', '[{"key":"a","label":"A","path":"/about","weight":50},{"key":"b","label":"B","path":"/about-c","weight":50}]', 'stopped', 'sam')`);
  assert.equal(await controlCookie(h.q, '/about'), '_4sa_ab_abc123def0=a');
  assert.equal(await controlCookie(h.q, '/pricing'), '');
  await h.q(`UPDATE a_review_site SET sha = 'gate2', key_gen = 4`);
  h.calls.length = 0;
  await h.read();
  assert.equal(h.calls.find(c => c.url.startsWith(LIVE))!.headers.cookie, '_4sa_ab_abc123def0=a');
  assert.equal(h.calls.find(c => c.url.startsWith(REVIEW))!.headers.cookie, `a_review_key=${reviewKey(h.env, 4)}; _4sa_ab_abc123def0=a`);
  const answer = JSON.stringify(await h.read());
  assert.ok(!answer.includes(key) && !answer.includes(reviewKey(h.env, 4)), 'the key is never in the answer');
});

test('controlCookie is empty before the migration', async () => {
  const { q } = await newDb();
  await q(`DROP TABLE a_ab_tests`);
  assert.equal(await controlCookie(q, '/about'), '');
});

test('a redirect to /admin on the review site is an error and nothing is compared', async () => {
  const h = await harness();
  h.pages[`${REVIEW}/about`] = redirect('/admin/?next=%2Fabout', 307);
  h.pages[`${REVIEW}/admin/?next=%2Fabout`] = () => new Response(htmlOf('<h1>Sign in</h1><p>Enter your email.</p><button>Send link</button>'));
  const a = (await h.read())!;
  assert.equal(a.page?.state, 'error');
  assert.match(a.page!.message!, /^The review site /);
  assert.match(a.page!.message!, /sign-in/);
  assert.deepEqual([a.page?.bullets, a.page?.removed], [[], 0]);
  assert.ok(!h.calls.some(c => c.url.includes('/admin')), 'the sign-in card is never fetched');
  assert.ok(!a.page!.message!.includes('http') && !a.page!.message!.includes(reviewKey(h.env, 3)), 'no address or key in the sentence');
  assert.equal(await h.stored(), 0, 'an error is not stored');
  // Fixed, the next read compares.
  h.pages[`${REVIEW}/about`] = () => new Response(REVIEW_ABOUT);
  assert.equal((await h.read())!.page?.state, 'ready');
});

test('only /admin and the paths under it are refused: /administration is followed', async () => {
  const h = await harness();
  h.pages[`${REVIEW}/about`] = redirect('/administration/about');
  h.pages[`${REVIEW}/administration/about`] = () => new Response(REVIEW_ABOUT);
  const a = (await h.read())!;
  assert.equal(a.page?.state, 'ready');
  assert.deepEqual(a.page?.bullets, ABOUT_BULLETS);
  assert.ok(h.calls.some(c => c.url === `${REVIEW}/administration/about`));
  await h.q(`UPDATE a_review_site SET sha = 'gate2'`);
  h.calls.length = 0;
  h.pages[`${REVIEW}/about`] = redirect('/admin');
  h.pages[`${REVIEW}/admin`] = () => new Response(htmlOf('<h1>Sign in</h1>'));
  const b = (await h.read())!;
  assert.equal(b.page?.state, 'error');
  assert.match(b.page!.message!, /sign-in/);
  assert.ok(!h.calls.some(c => c.url === `${REVIEW}/admin`), '/admin itself is never fetched');
});

test('www and bare redirects are followed; another host is refused; a fourth hop is refused', async () => {
  const h = await harness();
  h.pages[`${LIVE}/about`] = redirect('https://www.sample.test/about', 301);
  h.pages['https://www.sample.test/about'] = redirect('https://sample.test/about/', 308);
  h.pages['https://sample.test/about/'] = () => new Response(LIVE_ABOUT);
  h.pages[`${REVIEW}/about`] = redirect('https://other.test/about');
  h.pages['https://other.test/about'] = () => new Response(REVIEW_ABOUT);
  const off = (await h.read())!;
  assert.equal(off.page?.state, 'error');
  assert.match(off.page!.message!, /^The review site /);
  assert.ok(!h.calls.some(c => c.url.startsWith('https://other.test')), 'the other host is never fetched');
  // A move to plain http on the same host is refused too: the key never travels unencrypted.
  h.calls.length = 0;
  h.pages[`${REVIEW}/about`] = redirect('http://review.sample.test/about');
  assert.equal((await h.read())!.page?.state, 'error');
  assert.ok(!h.calls.some(c => c.url.startsWith('http:')));
  // Three hops are followed; the fourth is refused.
  h.calls.length = 0;
  h.pages[`${REVIEW}/about`] = redirect('/about-1');
  h.pages[`${REVIEW}/about-1`] = redirect('/about-2');
  h.pages[`${REVIEW}/about-2`] = redirect('/about-3');
  h.pages[`${REVIEW}/about-3`] = redirect('/about-4');
  h.pages[`${REVIEW}/about-4`] = () => new Response(REVIEW_ABOUT);
  const far = (await h.read())!;
  assert.equal(far.page?.state, 'error');
  assert.deepEqual(h.calls.filter(c => c.url.startsWith(REVIEW)).map(c => c.url), [`${REVIEW}/about`, `${REVIEW}/about-1`, `${REVIEW}/about-2`, `${REVIEW}/about-3`]);
  // At three hops it compares, and the live page came through its www and bare hops.
  h.pages[`${REVIEW}/about-3`] = () => new Response(REVIEW_ABOUT);
  const ok = (await h.read())!;
  assert.equal(ok.page?.state, 'ready');
  assert.deepEqual(ok.page?.bullets, ABOUT_BULLETS);
  assert.ok(h.calls.some(c => c.url === 'https://www.sample.test/about'));
});

test('a page over 2 MB is an error', async () => {
  const h = await harness();
  let sent = 0;
  let cancelled = false;
  const chunk = new TextEncoder().encode(`<p>${'x'.repeat(65_536)}</p>`);
  // An endless page: the read must stop on its own once it passes the limit.
  h.pages[`${REVIEW}/about`] = () => new Response(new ReadableStream({
    pull(c) { sent += chunk.byteLength; c.enqueue(chunk); },
    cancel() { cancelled = true; }
  }));
  const a = (await h.read())!;
  assert.equal(a.page?.state, 'error');
  assert.match(a.page!.message!, /^The review site.*2 MB/);
  assert.ok(cancelled, 'the body is cancelled');
  assert.ok(sent < PAGE_BYTES + 4 * chunk.byteLength, `read stopped near the limit (${sent} bytes)`);
  // A declared length over the limit is refused without reading.
  h.pages[`${REVIEW}/about`] = () => new Response('<p>small</p>', { headers: { 'content-length': String(PAGE_BYTES + 1) } });
  assert.match((await h.read())!.page!.message!, /2 MB/);
  assert.equal(await h.stored(), 0);
  assert.deepEqual([PAGE_TIMEOUT_MS, PAGE_BYTES, PAGE_HOPS], [10_000, 2_000_000, 3]);
});

test('a fetch that times out is an error and is not stored', async () => {
  const h = await harness();
  h.pages[`${LIVE}/about`] = () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
  const a = (await h.read())!;
  assert.equal(a.page?.state, 'error');
  assert.match(a.page!.message!, /^The live site .*10 seconds/);
  assert.equal(await h.stored(), 0);
  h.pages[`${LIVE}/about`] = () => new Response(LIVE_ABOUT);
  assert.equal((await h.read())!.page?.state, 'ready', 'tried again on the next read');
});

test('any other failure or status names the site and stores nothing', async () => {
  const h = await harness();
  h.pages[`${LIVE}/about`] = () => new Response('oops', { status: 500 });
  const a = (await h.read())!;
  assert.deepEqual([a.page?.state, a.page?.message], ['error', 'The live site answered 500 for this page.']);
  h.pages[`${LIVE}/about`] = () => new Response(LIVE_ABOUT);
  h.pages[`${REVIEW}/about`] = () => { throw new TypeError('fetch failed'); };
  assert.match((await h.read())!.page!.message!, /^The review site /);
  delete h.pages[`${REVIEW}/about`];
  assert.equal((await h.read())!.page!.message, 'The review site answered 404 for this page.');
  assert.equal(await h.stored(), 0);
});

test('others names another built PR on the same page and every built site-wide PR', async () => {
  const h = await harness();
  await syncPrs(h.q, [
    snapOf(8), // built, same page
    snapOf(9, { pages: [], siteWide: true }), // built, site-wide
    snapOf(10), // same page, not built
    snapOf(11, { pages: [], siteWide: true }), // site-wide, not built
    snapOf(12, { pages: [{ path: '/pricing', kind: 'changed' }] }) // built, another page
  ], NOW);
  await setReasons(h.q, new Map(), new Map([[8, 'h8'], [9, 'h9'], [12, 'h12']]), NOW);
  assert.deepEqual((await h.read())!.page?.others, [8, 9]);
});

test('behind is worked out on each read: Production\'s commit against current_main, with no GitHub call', async () => {
  const h = await harness({ VERCEL_GIT_COMMIT_SHA: 'm2' });
  const refs = () => h.g.calls.filter(c => c.path.includes('/git/')).length;
  const first = (await h.read())!;
  assert.equal(first.page?.behind, true, 'Production is at m2, the review build at m1');
  assert.equal(refs(), 0, 'no GitHub call for it');
  const fetched = h.calls.length;
  const asOf = (over: Partial<Env>) => changesFor(h.q, { ...h.env, ...over }, 7, '/about', LIVE, NOW);
  // The stored result answers the next reads; behind follows the deploy and the row, not what was stored.
  assert.equal((await asOf({ VERCEL_GIT_COMMIT_SHA: 'm1' }))!.page?.behind, false, 'the same commit is not behind');
  assert.equal((await asOf({ VERCEL_GIT_COMMIT_SHA: undefined }))!.page?.behind, false, 'an unknown deploy commit is not behind');
  assert.equal((await asOf({ VERCEL_GIT_COMMIT_SHA: 'm2' }))!.page?.behind, true);
  assert.equal(h.calls.length, fetched, 'every read after the first is the stored result');
  assert.equal((await readChanges(h.q, { pr: 7, path: '/about', head: 'h7', build: 'gate1' }))?.bullets.length, ABOUT_BULLETS.length, 'the stored result keeps the rest');
  await h.q(`UPDATE a_review_site SET current_main = NULL`);
  assert.equal((await asOf({ VERCEL_GIT_COMMIT_SHA: 'm2' }))!.page?.behind, false, 'unknown when no build was confirmed since the migration');
  assert.equal(refs(), 0);
});

test('a shipped card reads its last stored result and never fetches; with none, page is null', async () => {
  const h = await harness();
  await syncPrs(h.q, [snapOf(7, { state: 'merged', mergedAt: NOW.toISOString() })], NOW);
  assert.equal((await h.read())!.page, null);
  const kept = { state: 'ready' as const, message: null, bullets: [{ change: 'added' as const, what: 'paragraph' as const, text: 'Kept' }], removed: 0, others: [], behind: false, comparedAt: NOW.toISOString() };
  await saveChanges(h.q, { pr: 7, path: '/about', head: 'h7', build: 'gate0' }, kept, NOW);
  assert.deepEqual((await h.read())!.page, kept);
  assert.equal(h.calls.length, 0);
});

test('no path leaves page out and still answers commits and files', async () => {
  const h = await harness();
  const a = (await h.read(null))!;
  assert.ok(!('page' in a));
  assert.deepEqual(a.commits?.map(c => c.sha), ['c2', 'c1']);
  assert.deepEqual([a.commitCount, a.files?.map(f => f.name), a.fileCount, a.githubUrl], [2, ['f1.md'], 1, 'https://github.com/o/r/pull/7']);
  assert.equal(h.calls.length, 0);
});

test('GitHub down answers commits null and the page part still works', async () => {
  const h = await harness();
  h.g.state.unauthorized = true;
  const a = (await h.read())!;
  assert.deepEqual([a.commits, a.commitCount, a.files, a.fileCount], [null, 0, null, 0]);
  assert.equal(a.page?.state, 'ready');
  assert.equal(a.page?.behind, false);
});

test('off Production the page part says so and nothing is fetched', async () => {
  const h = await harness({ VERCEL_ENV: 'preview' });
  const a = (await h.read())!;
  assert.deepEqual([a.page?.state, a.page?.message], ['error', 'What changed is worked out on the live dashboard.']);
  assert.equal(h.calls.length, 0);
  assert.equal(await h.stored(), 0);
  assert.equal(a.commits?.length, 2, 'commits still come from GitHub');
});

test('changesFor is null for a PR not on the board or a path that is not its page; a site-wide card takes /', async () => {
  const h = await harness();
  assert.equal(await h.read('/about', 99), null);
  assert.equal(await h.read('/pricing'), null);
  assert.equal(await h.read('/'), null, 'a card with pages does not take / unless it is one');
  assert.equal((await h.read('/About/'))!.page?.state, 'ready', 'a page matches whatever its case or trailing slash');
  await syncPrs(h.q, [snapOf(9, { pages: [], siteWide: true })], NOW);
  await setReasons(h.q, new Map(), new Map([[9, 'h9']]), NOW);
  h.pages[`${LIVE}/`] = () => new Response(LIVE_ABOUT);
  h.pages[`${REVIEW}/`] = () => new Response(LIVE_ABOUT);
  assert.equal((await h.read('/', 9))!.page?.state, 'no_change');
  assert.equal(await h.read('/about', 9), null);
});

// ---------- The route ----------

async function routeHarness() {
  const h = await harness();
  const cookie = await signIn(h.env);
  const ask = (qs: string, c: string | null = cookie) => reviewRoute(new Request(`${LIVE}/admin/api/review?action=changes&${qs}`, { headers: c ? { cookie: c } : {} }), h.env);
  return { ...h, ask };
}

test('route: signed in, the changes of a page', async () => {
  const h = await routeHarness();
  const res = await h.ask('pr=7&path=%2Fabout');
  const b = await res.json() as any;
  assert.equal(res.status, 200);
  assert.equal(b.ok, true);
  assert.deepEqual(b.page.bullets, ABOUT_BULLETS);
  assert.equal(b.commitCount, 2);
  assert.equal(b.githubUrl, 'https://github.com/o/r/pull/7');
  assert.ok(h.calls.some(c => c.url === `${LIVE}/about`), 'the live page comes from the origin of the request');
  const none = await (await h.ask('pr=7')).json() as any;
  assert.ok(!('page' in none));
});

test('route: signed out 401', async () => {
  const h = await routeHarness();
  assert.equal((await h.ask('pr=7&path=/about', null)).status, 401);
  assert.equal(h.calls.length, 0);
});

test('route: pr not a number 400', async () => {
  const h = await routeHarness();
  for (const bad of ['pr=x', 'pr=1.5', 'pr=-7', 'pr=', 'path=/about']) assert.equal((await h.ask(bad)).status, 400, bad);
  assert.equal(h.calls.length, 0);
});

test('route: a PR not on the board 404', async () => {
  const h = await routeHarness();
  assert.equal((await h.ask('pr=99&path=/about')).status, 404);
});

test('route: a path that is not its page 404', async () => {
  const h = await routeHarness();
  assert.equal((await h.ask('pr=7&path=/pricing')).status, 404);
  assert.equal((await h.ask('pr=7&path=https://other.test/about')).status, 404);
  assert.equal(h.calls.length, 0);
});

// ---------- The review deploy reads stored results and never fetches ----------

const STORED = { state: 'ready' as const, message: null, bullets: ABOUT_BULLETS as any, removed: 1, others: [], behind: false, comparedAt: NOW.toISOString() };
const asReviewDeploy = (env: Env, over: Partial<Env> = {}): Env => ({ ...env, ANALYTICS_REVIEW_SITE: '1', VERCEL_GIT_COMMIT_SHA: 'gate1', ...over });

async function reviewDeploy(over: Partial<Env> = {}) {
  const h = await routeHarness();
  const env = asReviewDeploy(h.env, over);
  const cookie = await signIn(env);
  const ask = (qs: string, e: Env = env) => reviewRoute(new Request(`${REVIEW}/admin/api/review?action=changes&${qs}`, { headers: { cookie } }), e);
  return { ...h, env, ask };
}

test('the review deploy answers the stored result of its own build', async () => {
  const h = await reviewDeploy();
  await saveChanges(h.q, { pr: 7, path: '/about', head: 'h7', build: 'gate1' }, STORED, NOW);
  const res = await h.ask('page=%2Fabout');
  const b = await res.json() as any;
  assert.equal(res.status, 200);
  assert.deepEqual([b.ok, b.page], [true, STORED]);
  assert.equal(h.calls.length, 0);
});

test("another build's result is not answered", async () => {
  const h = await reviewDeploy();
  await saveChanges(h.q, { pr: 7, path: '/about', head: 'h7', build: 'other' }, STORED, NOW);
  assert.deepEqual(await (await h.ask('page=%2Fabout')).json(), { ok: true, page: null });
});

test('no stored result is page null, also with no build sha', async () => {
  const h = await reviewDeploy();
  assert.deepEqual(await (await h.ask('page=%2Fabout')).json(), { ok: true, page: null });
  await saveChanges(h.q, { pr: 7, path: '/about', head: 'h7', build: 'gate1' }, STORED, NOW);
  assert.deepEqual(await (await h.ask('page=%2Fabout', asReviewDeploy(h.env, { VERCEL_GIT_COMMIT_SHA: undefined }))).json(), { ok: true, page: null });
});

test('the review deploy never calls fetch, with page= or pr=&path=', async () => {
  const h = await reviewDeploy({ fetch: (async () => { throw new Error('fetch must not be called'); }) as typeof fetch });
  await saveLog(h.q, 7, 'h7', { commits: [commit(1)], commitCount: 1, files: [file(1)], fileCount: 1 }, NOW);
  await saveChanges(h.q, { pr: 7, path: '/about', head: 'h7', build: 'gate1' }, STORED, NOW);
  assert.equal((await h.ask('page=%2Fabout')).status, 200);
  const res = await h.ask('pr=7&path=%2Fabout');
  const b = await res.json() as any;
  assert.equal(res.status, 200);
  assert.equal(b.page, null);
  assert.equal(b.commitCount, 1, 'commits come from the cache');
  assert.equal(h.calls.length, 0);
  assert.equal(h.g.calls.length, 0, 'GitHub is not asked either');
  const noPath = await (await h.ask('pr=7')).json() as any;
  assert.ok(!('page' in noPath));
});

test('the review deploy with an uncached log answers null commits and files', async () => {
  const h = await reviewDeploy();
  const b = await (await h.ask('pr=7&path=%2Fabout')).json() as any;
  assert.deepEqual([b.page, b.commits, b.files], [null, null, null]);
  assert.equal(h.g.calls.length, 0);
});

test('on Production page= answers null and fetches nothing', async () => {
  const h = await routeHarness();
  const res = await h.ask('page=%2Fabout');
  assert.deepEqual(await res.json(), { ok: true, page: null });
  assert.equal(h.calls.length, 0);
  assert.equal(h.g.calls.length, 0);
});
