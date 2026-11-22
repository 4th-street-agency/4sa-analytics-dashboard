// Review comments: the tables, and the review route's comments, status and sign-off (core/server/review.ts).
// Pages here are invented. Attachments and file serving are in review-files.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: plain JS module without types
import { migrate } from '../db/migrate.mjs';
import { newDb } from './helpers.ts';

const REVIEW_TABLES = ['a_review_comments', 'a_review_files', 'a_review_status', 'a_review_signoff'];

test('migrate twice creates the review tables once', async () => {
  const { q } = await newDb();
  await migrate(q);
  const names = (await q(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'a_review_%' ORDER BY table_name`)).map(r => String(r.table_name));
  assert.deepEqual(names, [...REVIEW_TABLES].sort());
  const cols = await q(`SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('a_review_comments', 'a_review_files')`);
  const has = (t: string, c: string) => cols.some(r => r.table_name === t && r.column_name === c);
  assert.ok(has('a_review_comments', 'resolved_by'), 'comments carry resolved_by');
  assert.ok(has('a_review_files', 'parts_received'), 'files carry parts_received');
  await assert.rejects(q(`INSERT INTO a_review_status (page, status, author) VALUES ('/services/repair', 'done', 'sam')`), 'the status check rejects done');
  const row = (await q(`INSERT INTO a_review_comments (page, anchor, body) VALUES ('/services/repair', '{"type":"pin"}', 'Hi') RETURNING id, resolved, created_at`))[0]!;
  assert.match(String(row.id), /^[0-9a-f-]{36}$/, 'ids default to a uuid');
  assert.equal(row.resolved, false);
  assert.ok(row.created_at, 'created_at defaults to now');
  const file = (await q(`INSERT INTO a_review_files (filename, size, parts) VALUES ('a.png', 4, 1) RETURNING parts_received, complete`))[0]!;
  assert.deepEqual([file.parts_received, file.complete], [0, false]);
  const idx = (await q(`SELECT indexname FROM pg_indexes WHERE tablename LIKE 'a_review_%'`)).map(r => String(r.indexname));
  for (const i of ['a_review_comments_open', 'a_review_files_comment', 'a_review_status_page', 'a_review_signoff_page']) assert.ok(idx.includes(i), i);
});
