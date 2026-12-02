// The stored page changes and PR logs (core/server/review-changes-store.ts) against PGlite. Pages and PRs are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBuildChanges, readChanges, readLastChanges, readLog, saveChanges, saveLog, type PageResult, type PrLog } from '../server/review-changes-store.ts';
import { newDb } from './helpers.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const result = (text: string): PageResult => ({
  state: 'ready', message: null, bullets: [{ change: 'added', what: 'paragraph', text }], removed: 0, others: [], behind: false, comparedAt: NOW.toISOString()
});
const key = (over = {}) => ({ pr: 7, path: '/About', head: 'h1', build: 'b1', ...over });

test('saveChanges then readChanges round trips', async () => {
  const { q } = await newDb();
  const r = { ...result('Hello'), removed: 2, others: [8, 9], behind: true };
  await saveChanges(q, key(), r, NOW);
  assert.deepEqual(await readChanges(q, key()), r);
  assert.equal((await q(`SELECT path FROM a_review_changes`))[0]!.path, '/about', 'the path is stored lowercased');
});

test('a second save for the same PR page replaces the first, whatever its head or build', async () => {
  const { q } = await newDb();
  await saveChanges(q, key(), result('one'), NOW);
  await saveChanges(q, key({ head: 'h2', build: 'b2' }), result('two'), NOW);
  await saveChanges(q, key({ pr: 8 }), result('other pr'), NOW);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_review_changes WHERE pr = 7`))[0]!.n), 1);
  assert.equal(await readChanges(q, key()), null);
  assert.equal((await readChanges(q, key({ head: 'h2', build: 'b2' })))!.bullets[0]!.text, 'two');
  assert.ok(await readChanges(q, key({ pr: 8 })), 'another PR is untouched');
});

test('readLastChanges finds it after the head moved', async () => {
  const { q } = await newDb();
  await saveChanges(q, key(), result('one'), NOW);
  assert.equal((await readLastChanges(q, 7, '/ABOUT'))!.bullets[0]!.text, 'one');
  assert.equal(await readLastChanges(q, 7, '/other'), null);
  assert.equal(await readLastChanges(q, 9, '/about'), null);
});

test('readBuildChanges finds a row by build and path whatever the PR, and matches /About as /about', async () => {
  const { q } = await newDb();
  await saveChanges(q, key({ pr: 7 }), result('older'), new Date(NOW.getTime() - 60000));
  await saveChanges(q, key({ pr: 8 }), result('newer'), NOW);
  assert.equal((await readBuildChanges(q, 'b1', '/about'))!.bullets[0]!.text, 'newer');
  assert.equal((await readBuildChanges(q, 'b1', '/About'))!.bullets[0]!.text, 'newer');
  assert.equal(await readBuildChanges(q, 'b2', '/about'), null);
});

test('readChanges with another build is null', async () => {
  const { q } = await newDb();
  await saveChanges(q, key(), result('one'), NOW);
  assert.equal(await readChanges(q, key({ build: 'b2' })), null);
  assert.equal(await readChanges(q, key({ head: 'h2' })), null);
});

test('saveChanges keeps at most 200 bullets', async () => {
  const { q } = await newDb();
  const r = { ...result('x'), bullets: Array.from({ length: 250 }, (_, i) => ({ change: 'added' as const, what: 'paragraph' as const, text: `p${i}` })) };
  await saveChanges(q, key(), r, NOW);
  assert.equal((await readChanges(q, key()))!.bullets.length, 200);
});

test('saveLog keeps one head per PR', async () => {
  const { q } = await newDb();
  const log = (n: number): PrLog => ({
    commits: Array.from({ length: n }, (_, i) => ({ sha: `c${i}`, message: `m${i}`, author: 'sam', at: NOW.toISOString() })),
    commitCount: n,
    files: Array.from({ length: n }, (_, i) => ({ name: `src/f${i}.astro`, status: 'modified' as const, additions: i, deletions: 1 })),
    fileCount: n
  });
  await saveLog(q, 7, 'h1', log(2), NOW);
  await saveLog(q, 8, 'h1', log(1), NOW);
  await saveLog(q, 7, 'h2', log(30), NOW);
  assert.equal(await readLog(q, 7, 'h1'), null);
  const kept = (await readLog(q, 7, 'h2'))!;
  assert.equal(kept.commits.length, 20);
  assert.equal(kept.files.length, 20);
  assert.equal(kept.commitCount, 30);
  assert.equal(kept.fileCount, 30);
  assert.ok(await readLog(q, 8, 'h1'), 'another PR is untouched');
});
