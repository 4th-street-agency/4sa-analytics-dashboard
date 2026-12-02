// prLog (core/server/review-changes.ts) against PGlite and the fake GitHub. Pull requests and people are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prLog } from '../server/review-changes.ts';
import { readLog } from '../server/review-changes-store.ts';
import type { Env } from '../server/shared.ts';
import { fakeGitHub } from './fake-github.ts';
import { newDb } from './helpers.ts';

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
