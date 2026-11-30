// The review queue store (core/server/review-queue.ts): the tables, queuing a page, the client's approval of one version
// and the rebuild script's report. Pages and branches here are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: plain JS module without types
import { migrate } from '../db/migrate.mjs';
import { approveQueued, listQueue, queuePage, recordBuild, unqueuePage, type BuildReport } from '../server/review-queue.ts';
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
