import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: plain JS module without types
import { migrate } from '../db/migrate.mjs';
import { newDb } from './helpers.ts';

// Every table the Search Dashboard rollup reads or writes. Workstreams 1 to 5 code against these names.
const ROLLUP_TABLES = [
  'a_google', 'a_gsc_rows', 'a_jobs', 'a_spend', 'a_alerts', 'a_gaps', 'a_keywords', 'a_keyword_targets',
  'a_competitors', 'a_competitor_snapshots', 'a_authority', 'a_site_issues', 'a_pagespeed', 'a_audits', 'a_audit_pages',
  'a_scores', 'a_content_chunks', 'a_mcp_calls', 'a_notion'
];

test('every rollup table exists after the migration and the migration runs twice', async () => {
  const { q } = await newDb();
  const names = new Set((await q(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`)).map(r => String(r.table_name)));
  const missing = ROLLUP_TABLES.filter(t => !names.has(t));
  assert.deepEqual(missing, [], 'every rollup table is created');
  await migrate(q);
  for (const t of ['a_google', 'a_notion']) {
    const n = Number((await q(`SELECT count(*)::int AS n FROM ${t}`))[0]?.n);
    assert.equal(n, 1, `${t} has its one seeded row after two migrations`);
  }
  // The checks the workstreams rely on: a bad status or priority is refused, the single-row tables stay single.
  await assert.rejects(q(`INSERT INTO a_gaps (kind, title, summary, status, created_by) VALUES ('manual', 't', 's', 'done', 'x')`));
  await assert.rejects(q(`INSERT INTO a_gaps (kind, title, summary, priority, created_by) VALUES ('manual', 't', 's', 'p4', 'x')`));
  await assert.rejects(q(`INSERT INTO a_google (id) VALUES (2)`));
  await assert.rejects(q(`INSERT INTO a_notion (id) VALUES (2)`));
  const gap = (await q(`INSERT INTO a_gaps (kind, title, summary, created_by) VALUES ('manual', 't', 's', 'x') RETURNING status, priority, evidence, created_at`))[0]!;
  assert.deepEqual([gap.status, gap.priority, gap.evidence], ['suggested', 'p2', {}]);
  assert.ok(gap.created_at, 'created_at defaults to now');
  const job = (await q(`INSERT INTO a_jobs (id) VALUES ('x') RETURNING runs_today`))[0]!;
  assert.equal(job.runs_today, 0);
});

test('the integration columns: a_prompt_runs.tone and a_google.synced_from and synced_to, nullable, after two migrations', async () => {
  const { q } = await newDb();
  await migrate(q);
  const cols = await q(`SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
    WHERE (table_name = 'a_prompt_runs' AND column_name = 'tone') OR (table_name = 'a_google' AND column_name IN ('synced_from', 'synced_to'))
    ORDER BY table_name, column_name`);
  assert.deepEqual(cols.map(c => [c.table_name, c.column_name, c.data_type, c.is_nullable]), [
    ['a_google', 'synced_from', 'date', 'YES'], ['a_google', 'synced_to', 'date', 'YES'], ['a_prompt_runs', 'tone', 'text', 'YES']
  ]);
});

test('cadence accepts off after the migration, and hourly still fails', async () => {
  const { q } = await newDb();
  await migrate(q);
  await q(`UPDATE a_prompt_settings SET cadence = 'off' WHERE id = 1`);
  assert.equal(String((await q(`SELECT cadence FROM a_prompt_settings WHERE id = 1`))[0]!.cadence), 'off');
  await assert.rejects(q(`UPDATE a_prompt_settings SET cadence = 'hourly' WHERE id = 1`));
});

test('the review board migration: PR columns, the per-PR unique index and the event table, safe to run twice', async () => {
  const { q } = await newDb();
  await migrate(q);
  const ins = (pr: number | null, path: string, state = 'waiting') =>
    q(`INSERT INTO a_review_queue (path, title, kind, branch, state, pr) VALUES ($1::text, 'T', 'new', 'b', $2::text, $3::int)`, [path, state, pr]);
  await ins(1, '/a');
  await ins(2, '/a');
  await ins(null, '/a');
  await assert.rejects(ins(1, '/A'), 'one open row per PR and page');
  await assert.rejects(ins(null, '/a'), 'one open hand-queued row per page');
  await ins(1, '/a', 'shipped');
  const site = (await q(`INSERT INTO a_review_site (id) VALUES (1) RETURNING key_gen, rerun, build_prs`))[0]!;
  assert.deepEqual([site.key_gen, site.rerun, site.build_prs], [0, false, []]);
  await q(`INSERT INTO a_github_events (delivery, event) VALUES ('x', 'pull_request')`);
  await assert.rejects(q(`INSERT INTO a_github_events (delivery, event) VALUES ('x', 'pull_request')`));
});

test('the migration runs again over review board data: two open no-page rows and two PRs on one page', async () => {
  const { q } = await newDb();
  const ins = (pr: number, path: string) =>
    q(`INSERT INTO a_review_queue (path, title, kind, branch, state, pr) VALUES ($1::text, 'T', 'changed', $2::text, 'waiting', $3::int)`, [path, `pr-${pr}`, pr]);
  await ins(1, '');
  await ins(2, '');
  await ins(3, '/about');
  await ins(4, '/about');
  await migrate(q);
  const idx = (await q(`SELECT indexname FROM pg_indexes WHERE tablename = 'a_review_queue' AND indexname LIKE 'a_review_queue_open%' ORDER BY indexname`)).map(r => String(r.indexname));
  assert.deepEqual(idx, ['a_review_queue_open_pr_path'], 'only the per-PR index exists');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_review_queue`))[0]!.n), 4);
});

test('a v0.17 database being upgraded loses the old open-path index', async () => {
  const { q } = await newDb();
  // Put the database back to its v0.17 shape: the old index, not the per-PR one.
  await q(`DROP INDEX a_review_queue_open_pr_path`);
  await q(`CREATE UNIQUE INDEX a_review_queue_open_path ON a_review_queue (lower(path)) WHERE state NOT IN ('shipped', 'removed')`);
  await migrate(q);
  const idx = (await q(`SELECT indexname FROM pg_indexes WHERE tablename = 'a_review_queue' AND indexname LIKE 'a_review_queue_open%' ORDER BY indexname`)).map(r => String(r.indexname));
  assert.deepEqual(idx, ['a_review_queue_open_pr_path']);
});

test('the review cards migration: two tables and current_main, safe to run twice', async () => {
  const { q } = await newDb();
  await migrate(q);
  await migrate(q);
  const names = (await q(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('a_review_changes', 'a_review_pr_log')`)).map(r => String(r.table_name)).sort();
  assert.deepEqual(names, ['a_review_changes', 'a_review_pr_log']);
  const add = `INSERT INTO a_review_changes (pr, path, head, build, result) VALUES (1, '/about', 'h1', 'b1', '{}'::jsonb)`;
  await q(add);
  await assert.rejects(q(add), 'a second row with the same key is refused');
  const col = (await q(`SELECT is_nullable FROM information_schema.columns WHERE table_name = 'a_review_site' AND column_name = 'current_main'`))[0];
  assert.equal(col?.is_nullable, 'YES');
});
