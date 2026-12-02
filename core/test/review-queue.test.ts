// The review queue store (core/server/review-queue.ts): the tables, queuing a page, the client's approval of one version
// and the rebuild script's report. Pages and branches here are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: plain JS module without types
import { migrate } from '../db/migrate.mjs';
import { approvePage, approveQueued, listBoard, listQueue, queuePage, reasonKindOf, recordBuild, setReasons, syncPrs, unqueuePage, type BuildReport, type PrSnapshot } from '../server/review-queue.ts';
import { NEWER_BUILDING, PREVIEW_FAILED, PREVIEW_PENDING, WORKFLOWS } from '../server/review-build.ts';
import type { Query } from '../server/shared.ts';
import { newDb, NOW } from './helpers.ts';

// Each page is queued a second after the last, so "oldest first" has a defined order.
let tick = 0;
const add = (q: Query, path: string, branch: string, title = 'A page', kind = 'new') =>
  queuePage(q, 'person@sample.test', new Date(NOW.getTime() + 1000 * ++tick), { path, title, kind, branch });
const report = (over: Partial<BuildReport> = {}): BuildReport => ({ sha: 'sha1', branches: [], heads: {}, clashes: [], shipped: [], shippedHeads: {}, deployed: true, ...over });

test('migrate twice creates the queue tables and on_review once', async () => {
  const { q } = await newDb();
  await migrate(q);
  const names = (await q(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('a_review_queue', 'a_review_site') ORDER BY table_name`)).map(r => String(r.table_name));
  assert.deepEqual(names, ['a_review_queue', 'a_review_site']);
  const col = (await q(`SELECT column_default, is_nullable FROM information_schema.columns WHERE table_name = 'a_review_comments' AND column_name = 'on_review'`))[0]!;
  assert.equal(col.is_nullable, 'NO');
  assert.match(String(col.column_default), /false/);
  const c = (await q(`INSERT INTO a_review_comments (page, anchor, body) VALUES ('/x', '{}', 'Hi') RETURNING on_review`))[0]!;
  assert.equal(c.on_review, false);
  const ins = (path: string, state = 'waiting') => q(`INSERT INTO a_review_queue (path, title, kind, branch, state) VALUES ($1::text, 'T', 'new', 'page/x', $2::text)`, [path, state]);
  await ins('/About');
  await assert.rejects(ins('/about'), 'a second open row for the same path is refused');
  await ins('/about', 'shipped');
  await ins('/about', 'removed');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_review_queue WHERE lower(path) = '/about'`))[0]!.n), 3, 'shipped and removed rows sit beside one open row');
  await assert.rejects(q(`INSERT INTO a_review_queue (path, title, kind, branch) VALUES ('/k', 'T', 'gone', 'b')`), 'the kind check');
  await q(`INSERT INTO a_review_site (id) VALUES (1)`);
  await assert.rejects(q(`INSERT INTO a_review_site (id) VALUES (2)`), 'one site row only');
});

test('queuePage adds a row and the same path again updates it', async () => {
  const { q } = await newDb();
  const first = await add(q, '/About/', 'page/about', 'About us');
  assert.equal(typeof first, 'object');
  const second = await add(q, '/about', 'page/about-2', 'About the team', 'changed');
  assert.equal(typeof second, 'object');
  const { rows } = await listQueue(q);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.path, '/about');
  assert.equal(rows[0]!.title, 'About the team');
  assert.equal(rows[0]!.kind, 'changed');
  assert.equal(rows[0]!.branch, 'page/about-2');
  assert.equal(rows[0]!.state, 'waiting');
});

test('re-queuing a page on another branch drops its approval', async () => {
  const { q } = await newDb();
  await add(q, '/guide', 'page/a');
  await recordBuild(q, report({ branches: ['page/a'], heads: { 'page/a': 'aaa' } }), NOW);
  assert.equal((await approveQueued(q, '/guide', true, 'person@sample.test', NOW))?.approved, true);
  const same = await add(q, '/guide', 'page/a', 'A page again');
  assert.equal(typeof same, 'object');
  assert.equal((same as any).approved, true, 'the same branch keeps its approval');
  const moved = await add(q, '/guide', 'page/b');
  assert.equal(typeof moved, 'object');
  const row = (await listQueue(q)).rows[0]!;
  assert.equal(row.state, 'waiting');
  assert.equal(row.approved, false);
  assert.equal(row.approvedEarlier, false);
  assert.equal(row.approvedBy, null);
  assert.equal(row.approvedAt, null);
  const raw = (await q(`SELECT head_sha, approved_by, approved_at, approved_head FROM a_review_queue WHERE lower(path) = '/guide'`))[0]!;
  assert.deepEqual([raw.head_sha, raw.approved_by, raw.approved_at, raw.approved_head], [null, null, null, null]);
});

test('queuePage refuses bad input', async () => {
  const { q } = await newDb();
  const good = { path: '/guide', title: 'Guide', kind: 'new', branch: 'page/guide' };
  const cases: Array<[string, Record<string, unknown>]> = [
    ['an address that is not a path', { path: 'https://other.sample.test/x' }],
    ['a protocol relative address', { path: '//other.sample.test/x' }],
    ['a kind that is not new or changed', { kind: 'gone' }],
    ['a branch that climbs', { branch: '../main' }],
    ['a branch that starts with a dash', { branch: '-x' }],
    ['a title over 200', { title: 'x'.repeat(201) }],
    ['a note over 300', { note: 'x'.repeat(301) }],
    ['an empty title', { title: '  ' }]
  ];
  for (const [name, over] of cases) {
    const r = await queuePage(q, 'person@sample.test', NOW, { ...good, ...over } as any);
    assert.equal(typeof r, 'string', name);
  }
  assert.equal((await listQueue(q)).rows.length, 0, 'nothing was stored');
});

test('approveQueued records approval, and a new head makes it earlier', async () => {
  const { q } = await newDb();
  await add(q, '/guide', 'page/a');
  await recordBuild(q, report({ branches: ['page/a'], heads: { 'page/a': 'aaa' } }), NOW);
  const row = await approveQueued(q, '/guide', true, 'person@sample.test', NOW);
  assert.equal(row?.approved, true);
  assert.equal(row?.approvedEarlier, false);
  assert.equal(row?.approvedBy, 'person');
  await recordBuild(q, report({ sha: 'sha2', branches: ['page/a'], heads: { 'page/a': 'bbb' } }), NOW);
  const after = (await listQueue(q)).rows[0]!;
  assert.equal(after.approved, false);
  assert.equal(after.approvedEarlier, true);
  assert.equal(await approveQueued(q, '/nothing', true, 'person@sample.test', NOW), null, 'no open row');
  const off = await approveQueued(q, '/guide', false, 'person@sample.test', NOW);
  assert.equal(off?.approved, false);
  assert.equal(off?.approvedEarlier, false, 'taking approval back leaves nothing earlier');
});

test('recordBuild moves rows', async () => {
  const { q } = await newDb();
  await add(q, '/a', 'page/a');
  await add(q, '/b', 'page/b');
  const c = await add(q, '/c', 'page/c');
  assert.equal(typeof c, 'object');
  await recordBuild(q, report({ branches: ['page/c'], heads: { 'page/c': 'ccc' } }), NOW);
  await approveQueued(q, '/c', true, 'person@sample.test', NOW);
  const clash = { branch: 'page/b', with: 'page/a', files: ['src/nav.astro'], reason: 'conflict' as const };
  const r = await recordBuild(q, report({ sha: 'built1', branches: ['page/a'], heads: { 'page/a': 'aaa' }, clashes: [clash], shipped: ['page/c'], shippedHeads: { 'page/c': 'ccc' } }), NOW);
  assert.equal(r.moved, 3);
  const states = Object.fromEntries((await q(`SELECT path, state, clash FROM a_review_queue ORDER BY path`)).map(x => [x.path, x]));
  assert.equal(states['/a']!.state, 'on_review_site');
  assert.equal(states['/b']!.state, 'clash');
  assert.deepEqual(states['/b']!.clash, clash);
  assert.equal(states['/c']!.state, 'shipped');
  const status = (await q(`SELECT status FROM a_review_status WHERE page = '/c' ORDER BY created_at DESC, id DESC LIMIT 1`))[0];
  assert.equal(status?.status, 'live');
  const sign = (await q(`SELECT approved, author FROM a_review_signoff WHERE page = '/c'`))[0];
  assert.equal(sign?.approved, true);
  assert.equal(sign?.author, 'person');
  const { rows, site } = await listQueue(q);
  assert.deepEqual(rows.map(x => x.path), ['/a', '/b']);
  assert.equal(site.sha, 'built1');
  assert.deepEqual(site.branches, ['page/a']);
  assert.equal(site.deployed, true);
});

test('an approval is copied on ship only when the merged commit is the approved one', async () => {
  const { q } = await newDb();
  for (const x of ['a', 'b', 'c']) {
    await add(q, `/${x}`, `page/${x}`);
    await recordBuild(q, report({ branches: [`page/${x}`], heads: { [`page/${x}`]: `${x}${x}${x}` } }), NOW);
    await approveQueued(q, `/${x}`, true, 'person@sample.test', NOW);
  }
  // a: merged at the approved commit. b: a later commit was merged. c: the report says nothing about the merged commit.
  const r = await recordBuild(q, report({ shipped: ['page/a', 'page/b', 'page/c'], shippedHeads: { 'page/a': 'aaa', 'page/b': 'zzz' } }), NOW);
  assert.equal(r.moved, 3);
  const signed = (await q(`SELECT page FROM a_review_signoff ORDER BY page`)).map(x => String(x.page));
  assert.deepEqual(signed, ['/a']);
  const live = (await q(`SELECT page FROM a_review_status WHERE status = 'live' ORDER BY page`)).map(x => String(x.page));
  assert.deepEqual(live, ['/a', '/b', '/c'], 'every shipped page is still set live');
  assert.equal((await listQueue(q)).rows.length, 0);
});

test('recordBuild with deployed false leaves states alone', async () => {
  const { q } = await newDb();
  await add(q, '/a', 'page/a');
  const r = await recordBuild(q, report({ branches: ['page/a'], heads: { 'page/a': 'aaa' }, deployed: false, note: 'The deploy did not finish in 15 minutes.' }), NOW);
  assert.equal(r.moved, 0);
  const { rows, site } = await listQueue(q);
  assert.equal(rows[0]!.state, 'waiting');
  assert.equal(site.deployed, false);
  assert.equal(site.note, 'The deploy did not finish in 15 minutes.');
});

test('a failed gate probe leaves the queue rows where they were', async () => {
  const { q } = await newDb();
  await add(q, '/a', 'page/a');
  // The rebuild script reports deployed false, with the gate note, when the gate probe fails.
  const r = await recordBuild(q, report({ branches: ['page/a'], heads: { 'page/a': 'aaa' }, deployed: false, note: 'The review site showed a page to a signed-out visitor, so its gate is not on.' }), NOW);
  assert.equal(r.moved, 0);
  const { rows, site } = await listQueue(q);
  assert.equal(rows[0]!.state, 'waiting');
  assert.equal(site.deployed, false);
  assert.match(site.note ?? '', /gate is not on/);
});

test('unqueuePage marks an open row removed', async () => {
  const { q } = await newDb();
  await add(q, '/a', 'page/a');
  assert.equal(await unqueuePage(q, '/A/', NOW), true);
  assert.equal(await unqueuePage(q, '/a', NOW), false);
  assert.equal((await listQueue(q)).rows.length, 0);
});

test('openComments counts review comments only', async () => {
  const { q } = await newDb();
  await add(q, '/guide', 'page/a');
  await q(`INSERT INTO a_review_comments (page, anchor, body, on_review) VALUES ('/guide', '{}', 'Live note', false), ('/Guide/', '{}', 'Review note', true)`);
  assert.equal((await listQueue(q)).rows[0]!.openComments, 1);
});

test('queue order follows insertion even when two rows share added_at', async () => {
  const { q } = await newDb();
  // The same clock for every row, so only insertion order can tell them apart. Eight rows make a lucky uuid order
  // very unlikely to pass by chance.
  const paths = ['/p1', '/p2', '/p3', '/p4', '/p5', '/p6', '/p7', '/p8'];
  for (const p of paths) await queuePage(q, 'person@sample.test', NOW, { path: p, title: 'A page', kind: 'new', branch: `page${p}` });
  assert.deepEqual((await listQueue(q)).rows.map(r => r.path), paths);
  await migrate(q);
  await migrate(q);
  assert.deepEqual((await listQueue(q)).rows.map(r => r.path), paths, 'migrating again leaves the order alone');
});

// ---- The review board: one row per pull request and page ----
const snap = (pr: number, over: Partial<PrSnapshot> = {}): PrSnapshot => ({
  pr, title: `Change ${pr}`, url: `https://example.test/pull/${pr}`, author: 'someone', draft: false, head: `h${pr}a`, state: 'open', mergedAt: null,
  pages: [{ path: '/a', kind: 'changed' }], siteWide: false, inSrc: true, reason: null, ...over
});
const DAY = 86400000;
const count = async (q: Query, where = 'true') => Number((await q(`SELECT count(*)::int AS n FROM a_review_queue WHERE ${where}`))[0]!.n);

test('the board migration adds its columns and the new unique index, and runs twice', async () => {
  const { q } = await newDb();
  await migrate(q);
  await migrate(q);
  const cols = async (t: string) => new Set((await q(`SELECT column_name FROM information_schema.columns WHERE table_name = $1::text`, [t])).map(x => String(x.column_name)));
  const queue = await cols('a_review_queue');
  for (const c of ['pr', 'pages', 'merged_at', 'pr_title', 'pr_url', 'pr_author', 'pr_draft', 'site_wide', 'reason', 'built_head']) assert.ok(queue.has(c), `a_review_queue.${c}`);
  const site = await cols('a_review_site');
  for (const c of ['key_gen', 'lease_holder', 'lease_until', 'rerun', 'build_step', 'build_sha', 'build_prs', 'last_started', 'status', 'status_note', 'build_main']) assert.ok(site.has(c), `a_review_site.${c}`);
  const idx = (await q(`SELECT indexname FROM pg_indexes WHERE tablename = 'a_review_queue'`)).map(r => String(r.indexname));
  assert.ok(idx.includes('a_review_queue_open_pr_path'));
  assert.ok(!idx.includes('a_review_queue_open_path'));
  await q(`INSERT INTO a_github_events (delivery, event) VALUES ('d1', 'push')`);
  await assert.rejects(q(`INSERT INTO a_github_events (delivery, event) VALUES ('d1', 'push')`), 'a delivery id is recorded once');
});

test('syncPrs stores one row per page and one row for a PR with no page', async () => {
  const { q } = await newDb();
  const two = snap(1, { pages: [{ path: '/a', kind: 'new' }, { path: '/b', kind: 'changed' }] });
  await syncPrs(q, [two, snap(2, { pages: [], inSrc: false })], NOW);
  assert.equal(await count(q), 3);
  const { cards } = await listBoard(q, NOW);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0]!.pages.map(p => p.path), ['/a', '/b']);
  assert.equal(cards[1]!.column, 'no_page');
  assert.deepEqual(cards[1]!.pages, []);
  await syncPrs(q, [two], NOW);
  assert.equal(await count(q), 3, 'syncing again adds no rows');
});

test('a PR that drops a page, or gains one, keeps its rows in step', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(1, { pages: [], inSrc: false })], NOW);
  await syncPrs(q, [snap(1, { pages: [{ path: '/a', kind: 'new' }, { path: '/b', kind: 'new' }] })], NOW);
  assert.deepEqual((await listBoard(q, NOW)).cards[0]!.pages.map(p => p.path), ['/a', '/b']);
  await syncPrs(q, [snap(1, { pages: [{ path: '/b', kind: 'new' }] })], NOW);
  assert.deepEqual((await listBoard(q, NOW)).cards[0]!.pages.map(p => p.path), ['/b']);
});

test('two PRs may change the same page', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(1), snap(2)], NOW);
  assert.deepEqual((await listBoard(q, NOW)).cards.map(c => c.pr), [1, 2]);
  assert.equal(await count(q, `state NOT IN ('shipped', 'removed')`), 2);
});

test('a merged PR is shipped for 14 days, then leaves the board', async () => {
  const { q } = await newDb();
  const at13 = new Date(NOW.getTime() - 13 * DAY).toISOString();
  await syncPrs(q, [snap(1, { state: 'merged', mergedAt: at13 }), snap(2, { state: 'merged', mergedAt: new Date(NOW.getTime() - 15 * DAY).toISOString() })], NOW);
  const { cards } = await listBoard(q, NOW);
  assert.deepEqual(cards.map(c => [c.pr, c.column]), [[1, 'shipped']]);
  assert.ok(cards[0]!.mergedAt);
  await syncPrs(q, [snap(1, { state: 'merged', mergedAt: at13 })], NOW);
  assert.equal(await count(q, 'pr = 1'), 1, 'a merged PR synced again adds no rows');
});

test('an open PR that then merges becomes shipped', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(1)], NOW);
  await syncPrs(q, [snap(1, { state: 'merged', mergedAt: NOW.toISOString() })], NOW);
  assert.equal((await listBoard(q, NOW)).cards[0]!.column, 'shipped');
});

test('a closed unmerged PR leaves the board', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(1), snap(2)], NOW);
  await syncPrs(q, [snap(1, { state: 'closed' })], NOW);
  assert.deepEqual((await listBoard(q, NOW)).cards.map(c => c.pr), [2]);
  assert.equal(String((await q(`SELECT state FROM a_review_queue WHERE pr = 1`))[0]!.state), 'removed');
});

test('approval belongs to the head', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(1, { head: 'h1' })], NOW);
  const page = await approvePage(q, 1, '/a', true, 'person@sample.test', NOW);
  assert.equal(page?.approved, true);
  assert.equal(page?.approvedBy, 'person');
  await syncPrs(q, [snap(1, { head: 'h2' })], NOW);
  const p = (await listBoard(q, NOW)).cards[0]!.pages[0]!;
  assert.equal(p.approved, false);
  assert.equal(p.approvedEarlier, true);
  assert.equal(await approvePage(q, 9, '/a', true, 'person@sample.test', NOW), null, 'no such PR page');
  assert.equal((await approvePage(q, 1, '/A', true, 'person@sample.test', NOW))?.approved, true, 'a path matches in any case');
  assert.equal((await approvePage(q, 1, '/a', false, 'person@sample.test', NOW))?.approved, false);
});

test('columns', async () => {
  const { q } = await newDb();
  await syncPrs(q, [
    snap(1, { head: 'h1', reason: 'Its preview is still building' }),
    snap(2, { head: 'h2', pages: [{ path: '/b', kind: 'new' }] }),
    snap(3, { head: 'h3', pages: [{ path: '/c', kind: 'new' }] }),
    snap(4, { head: 'h4', pages: [{ path: '/d', kind: 'new' }, { path: '/e', kind: 'new' }] }),
    snap(5, { head: 'h5', pages: [], siteWide: true })
  ], NOW);
  const col = async () => Object.fromEntries((await listBoard(q, NOW)).cards.map(c => [c.pr, c.column]));
  assert.deepEqual(await col(), { 1: 'draft', 2: 'draft', 3: 'draft', 4: 'draft', 5: 'draft' }, 'nothing is built yet');
  assert.equal((await listBoard(q, NOW)).cards[0]!.reason, 'Its preview is still building');
  await setReasons(q, new Map([[1, null], [2, null]]), new Map([[2, 'h2'], [3, 'h3'], [4, 'h4'], [5, 'h5']]), NOW);
  assert.deepEqual(await col(), { 1: 'draft', 2: 'on_review_site', 3: 'on_review_site', 4: 'on_review_site', 5: 'on_review_site' });
  assert.equal((await listBoard(q, NOW)).cards[0]!.reason, null, 'setReasons clears a reason');
  await q(`INSERT INTO a_review_comments (page, anchor, body, on_review) VALUES ('/C', '{}', 'Fix this', true)`);
  await approvePage(q, 4, '/d', true, 'person@sample.test', NOW);
  assert.equal((await col())[4], 'on_review_site', 'one of two pages approved');
  await approvePage(q, 4, '/e', true, 'person@sample.test', NOW);
  await approvePage(q, 5, '', true, 'person@sample.test', NOW);
  assert.deepEqual(await col(), { 1: 'draft', 2: 'on_review_site', 3: 'needs_changes', 4: 'approved', 5: 'approved' });
  const cards = (await listBoard(q, NOW)).cards;
  const c3 = cards.find(c => c.pr === 3)!;
  assert.equal(c3.openComments, 1);
  assert.equal(c3.pages[0]!.openComments, 1);
  assert.equal(cards.find(c => c.pr === 5)!.siteWide, true);
  // A new head is no longer what the review site holds.
  await syncPrs(q, [snap(2, { head: 'h2b', pages: [{ path: '/b', kind: 'new' }] })], NOW);
  const c2 = (await listBoard(q, NOW)).cards.find(c => c.pr === 2)!;
  assert.equal(c2.column, 'draft');
  assert.equal(c2.builtHead, 'h2');
  assert.equal(c2.head, 'h2b');
});

test('the review site carries the build facts', async () => {
  const { q } = await newDb();
  assert.deepEqual((await listBoard(q, NOW)).site, { sha: null, builtAt: null, branches: [], deployed: false, note: null, keyGen: 0, status: null, statusNote: null, buildSha: null, buildPrs: [] });
  await q(`INSERT INTO a_review_site (id, key_gen, status, status_note, build_sha, build_prs) VALUES (1, 3, 'failed', 'A note', 'abc', '[{"pr":4,"head":"h4"}]'::jsonb)`);
  const site = (await listBoard(q, NOW)).site;
  assert.equal(site.keyGen, 3);
  assert.equal(site.status, 'failed');
  assert.equal(site.statusNote, 'A note');
  assert.equal(site.buildSha, 'abc');
  assert.deepEqual(site.buildPrs, [{ pr: 4, head: 'h4' }]);
});

test('listQueue and approveQueued still work on PR rows', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(1)], NOW);
  assert.equal((await listQueue(q)).rows.length, 1);
  assert.equal((await approveQueued(q, '/a', true, 'person@sample.test', NOW))?.path, '/a');
});

test('given the full open list, open rows of PRs neither open nor in the snapshots become removed', async () => {
  const { q } = await newDb();
  await add(q, '/by-hand', 'page/by-hand');
  await syncPrs(q, [snap(1), snap(2, { pages: [{ path: '/b', kind: 'new' }] }), snap(3, { pages: [{ path: '/c', kind: 'new' }] })], NOW);
  await syncPrs(q, [snap(4, { pages: [], inSrc: false })], NOW);
  await syncPrs(q, [], NOW);
  assert.equal(await count(q, `pr IS NOT NULL AND state = 'waiting'`), 4, 'without the open list nothing is removed');
  await syncPrs(q, [snap(1), snap(3, { state: 'merged', mergedAt: NOW.toISOString(), pages: [] })], NOW, [1]);
  const states = Object.fromEntries((await q(`SELECT coalesce(pr, 0) AS pr, state FROM a_review_queue`)).map(r => [Number(r.pr), String(r.state)]));
  assert.deepEqual(states, { 0: 'waiting', 1: 'waiting', 2: 'removed', 3: 'shipped', 4: 'removed' }, 'a hand-queued row is left alone');
  assert.deepEqual((await listBoard(q, NOW)).cards.map(c => [c.pr, c.column]), [[1, 'draft'], [3, 'shipped']]);
});

test('a PR card takes its built head and its reason from any of its rows, not the first by path', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(1, { head: 'h1', pages: [{ path: '/b', kind: 'new' }] }), snap(2, { head: 'h2', pages: [{ path: '/d', kind: 'new' }] })], NOW);
  await setReasons(q, new Map([[2, 'Clashes with main']]), new Map([[1, 'h1']]), NOW);
  // Rows that sort first by path, with no built head and no reason of their own.
  for (const [pr, path, head] of [[1, '/a', 'h1'], [2, '/c', 'h2']] as const) {
    await q(`INSERT INTO a_review_queue (path, title, kind, branch, pr, pr_title, head_sha) VALUES ($1::text, 'T', 'new', $2::text, $3::int, 'T', $4::text)`, [path, `pr-${pr}`, pr, head]);
  }
  const cards = (await listBoard(q, NOW)).cards;
  const one = cards.find(c => c.pr === 1)!, two = cards.find(c => c.pr === 2)!;
  assert.deepEqual(one.pages.map(p => p.path), ['/a', '/b']);
  assert.deepEqual([one.builtHead, one.column], ['h1', 'on_review_site']);
  assert.deepEqual([two.builtHead, two.column, two.reason], [null, 'draft', 'Clashes with main']);
});

test('a page row added later for a PR built at the same head inherits its built head; at a new head it does not', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(1, { head: 'h1', pages: [{ path: '/b', kind: 'new' }] })], NOW);
  await setReasons(q, new Map(), new Map([[1, 'h1']]), NOW);
  await syncPrs(q, [snap(1, { head: 'h1', pages: [{ path: '/a', kind: 'new' }, { path: '/b', kind: 'new' }] })], NOW);
  const heads = async () => Object.fromEntries((await q(`SELECT path, built_head FROM a_review_queue WHERE state = 'waiting'`)).map(r => [String(r.path), r.built_head]));
  assert.deepEqual(await heads(), { '/a': 'h1', '/b': 'h1' });
  assert.equal((await listBoard(q, NOW)).cards[0]!.column, 'on_review_site');
  await syncPrs(q, [snap(1, { head: 'h2', pages: [{ path: '/a', kind: 'new' }, { path: '/b', kind: 'new' }, { path: '/c', kind: 'new' }] })], NOW);
  assert.deepEqual(await heads(), { '/a': 'h1', '/b': 'h1', '/c': null }, 'h2 is not on the review site yet');
  // A PR that goes from no page to pages inherits from its '' row too.
  await syncPrs(q, [snap(2, { head: 'h3', pages: [], siteWide: true })], NOW);
  await setReasons(q, new Map(), new Map([[2, 'h3']]), NOW);
  await syncPrs(q, [snap(2, { head: 'h3', pages: [{ path: '/x', kind: 'new' }] })], NOW);
  assert.equal((await q(`SELECT built_head FROM a_review_queue WHERE pr = 2 AND path = '/x'`))[0]!.built_head, 'h3');
});

test('a PR merged at the approved head copies each approved page to the sign-off and sets every page live', async () => {
  const { q } = await newDb();
  await syncPrs(q, [
    snap(1, { head: 'h1', pages: [{ path: '/a', kind: 'new' }, { path: '/b', kind: 'changed' }] }),
    snap(2, { head: 'h2', pages: [{ path: '/c', kind: 'new' }] }),
    snap(3, { head: 'h3', pages: [], siteWide: true })
  ], NOW);
  await approvePage(q, 1, '/a', true, 'person@sample.test', NOW);
  await approvePage(q, 2, '/c', true, 'person@sample.test', NOW);
  await approvePage(q, 3, '', true, 'person@sample.test', NOW);
  const merged = (n: number, head: string) => snap(n, { head, state: 'merged', mergedAt: NOW.toISOString(), pages: [] });
  // PR 2 merged a commit made after the approval.
  await syncPrs(q, [merged(1, 'h1'), merged(2, 'h2b'), merged(3, 'h3')], NOW);
  const signoff = (await q(`SELECT page, approved, author FROM a_review_signoff ORDER BY page`)).map(r => [String(r.page), r.approved, String(r.author)]);
  assert.deepEqual(signoff, [['/a', true, 'person']]);
  const live = (await q(`SELECT page, author FROM a_review_status WHERE status = 'live' ORDER BY page`)).map(r => [String(r.page), String(r.author)]);
  assert.deepEqual(live, [['/a', 'person'], ['/b', 'review queue'], ['/c', 'person']], 'every page of a merged PR is set live; a site-wide row has no page');
  await syncPrs(q, [merged(1, 'h1'), merged(2, 'h2b'), merged(3, 'h3')], NOW);
  assert.equal(await count(q, `state = 'shipped'`), 4);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_review_signoff`))[0]!.n), 1, 'syncing again copies nothing more');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_review_status`))[0]!.n), 3);
});

test('a stale sync never inserts or reopens open rows for a PR already shipped', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(1, { head: 'h1' })], NOW);
  await syncPrs(q, [snap(1, { head: 'h1', state: 'merged', mergedAt: NOW.toISOString(), pages: [] })], NOW);
  // A sync that read the PR list before the merge lands after it.
  await syncPrs(q, [snap(1, { head: 'h1', pages: [{ path: '/a', kind: 'changed' }, { path: '/z', kind: 'new' }] })], NOW);
  assert.equal(await count(q, `pr = 1 AND state NOT IN ('shipped', 'removed')`), 0);
  assert.deepEqual((await listBoard(q, NOW)).cards.map(c => [c.pr, c.column]), [[1, 'shipped']]);
  // A merged PR never seen open, then a stale open snapshot.
  await syncPrs(q, [snap(2, { state: 'merged', mergedAt: NOW.toISOString(), pages: [] })], NOW);
  await syncPrs(q, [snap(2)], NOW, [2]);
  assert.equal(await count(q, `pr = 2 AND state NOT IN ('shipped', 'removed')`), 0);
});

test('a PR whose only row is site-wide carries that row\'s approval on its card', async () => {
  const { q } = await newDb();
  await syncPrs(q, [snap(5, { head: 'h5', pages: [], siteWide: true }), snap(6)], NOW);
  const card = async (n: number) => (await listBoard(q, NOW)).cards.find(c => c.pr === n)!;
  assert.deepEqual([(await card(5)).approvedBy, (await card(5)).approvedEarlier], [null, false]);
  await approvePage(q, 5, '', true, 'person@sample.test', NOW);
  assert.deepEqual([(await card(5)).approvedBy, (await card(5)).approvedEarlier, (await card(5)).column], ['person', false, 'draft']);
  await syncPrs(q, [snap(5, { head: 'h5b', pages: [], siteWide: true })], NOW);
  assert.deepEqual([(await card(5)).approvedBy, (await card(5)).approvedEarlier], ['person', true], 'a new push: approved an earlier version');
  await approvePage(q, 6, '/a', true, 'person@sample.test', NOW);
  assert.deepEqual([(await card(6)).approvedBy, (await card(6)).approvedEarlier], [null, false], 'a PR with pages keeps its approvals on its pages');
  assert.equal((await card(6)).pages[0]!.approvedBy, 'person');
});

test("reasonKind follows the build's sentences", async () => {
  assert.equal(reasonKindOf(PREVIEW_FAILED), 'preview_failed');
  assert.equal(reasonKindOf(PREVIEW_PENDING), 'preview_pending');
  assert.equal(reasonKindOf(NEWER_BUILDING), 'preview_pending');
  assert.equal(reasonKindOf('Clashes with #3 in src/a.astro'), 'clash');
  assert.equal(reasonKindOf('Clashes with main'), 'clash');
  assert.equal(reasonKindOf(WORKFLOWS), null);
  assert.equal(reasonKindOf(null), null);
  const { q } = await newDb();
  await syncPrs(q, [snap(1, { reason: 'Clashes with main' }), snap(2)], NOW);
  await setReasons(q, new Map([[2, null]]), new Map([[2, 'h2a']]), NOW);
  const { cards } = await listBoard(q, NOW);
  assert.equal(cards[0]!.column, 'draft');
  assert.equal(cards[0]!.reasonKind, 'clash');
  assert.equal(cards[1]!.column, 'on_review_site');
  assert.equal(cards[1]!.reasonKind, null);
});
