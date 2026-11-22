// The review import (core/db/import-review.mjs): one JSON export in, every row added once, nothing added on a second run,
// history kept but never returned, and a file served only after its bytes pass the same check as an upload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain ESM script with no declarations
import { importReview, report } from '../db/import-review.mjs';
import { openComments, reviewRoute } from '../server/review.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

const SCRIPT = fileURLToPath(new URL('../db/import-review.mjs', import.meta.url));
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 56 }, (_, i) => (i * 37) % 256)]);
const anchor = { type: 'pin', path: 'main > h1', xPct: 12, yPct: 30, text: 'Repairs', ctx: { heading: 'Repairs' } };

test('a live status imports', async () => {
  const { q } = await newDb();
  const d = exportData();
  d.status.push({ id: uid(23), page: '/about', status: 'live', author: 'pat', created_at: '2026-10-06T10:00:00Z' });
  const r = await importReview(q, d);
  assert.deepEqual(counts(r).status, [3, 0]);
  assert.deepEqual(r.skips, []);
  assert.equal(String((await q(`SELECT status FROM a_review_status WHERE id = $1::uuid`, [uid(23)]))[0]!.status), 'live');
});

const C = { open: uid(1), resolved: uid(2), deleted: uid(3), file: uid(10) };
function exportData(): any {
  return {
    comments: [
      { id: C.open, page: '/Services/Repair/', anchor, body: 'Open note', author: 'sam', viewport_width: 1440, resolved: false, resolved_at: null, deleted_at: null, created_at: '2026-10-01T09:00:00Z',
        attachments: [{ id: C.file, filename: 'shot.png', type: 'image/png', size: 64 }], owner_hash: 'abc', extra: 'ignored' },
      { id: C.resolved, page: '/about', anchor, body: 'Fixed note', author: 'pat', viewport_width: 390, resolved: true, resolved_at: '2026-10-03T12:00:00Z', deleted_at: null, created_at: '2026-10-02T09:00:00Z' },
      { id: C.deleted, page: '/contact', anchor, body: 'Taken back', author: 'sam', viewport_width: null, resolved: false, resolved_at: null, deleted_at: '2026-10-04T08:00:00Z', created_at: '2026-10-03T09:00:00Z' }
    ],
    status: [
      { id: uid(20), page: '/services/repair', status: 'in_progress', author: 'sam', created_at: '2026-10-01T10:00:00Z' },
      { id: uid(21), page: '/about', status: 'approved', author: 'pat', created_at: '2026-10-02T10:00:00Z' }
    ],
    signoff: [
      { id: uid(30), page: '/about', approved: true, author: 'pat', created_at: '2026-10-02T11:00:00Z' },
      { id: uid(31), page: '/open-item/new-logo', approved: true, author: 'pat', created_at: '2026-10-02T12:00:00Z' }
    ],
    files: [{ id: C.file, comment_id: C.open, filename: 'shot.png', type: 'image/png', base64: PNG_BYTES.toString('base64') }]
  };
}
const counts = (r: any) => Object.fromEntries(Object.entries<any>(r.counts).map(([k, v]) => [k, [v.added, v.existing]]));
const table = async (q: any, t: string) => Number((await q(`SELECT count(*)::int AS n FROM ${t}`, []))[0].n);

test('3 comments (1 resolved, 1 deleted), 2 statuses, 2 signoffs and 1 png file give exactly those counts', async () => {
  const { q } = await newDb();
  const r = await importReview(q, exportData());
  assert.deepEqual(counts(r), { comments: [3, 0], files: [1, 0], status: [2, 0], signoff: [2, 0] });
  assert.deepEqual(r.skips, []);
  assert.deepEqual(report(r), ['comments: 3 added, 0 already there', 'files: 1 added, 0 already there', 'status: 2 added, 0 already there', 'signoff: 2 added, 0 already there']);
  const row = (await q(`SELECT page, author, author_email, viewport_width, resolved, deleted_at, created_at FROM a_review_comments WHERE id = $1::uuid`, [C.open]))[0]!;
  assert.deepEqual([row.page, row.author, row.author_email, row.viewport_width, row.resolved, row.deleted_at], ['/Services/Repair/', 'sam', null, 1440, false, null], 'page as given, no email');
  assert.equal(new Date(row.created_at as string).toISOString(), '2026-10-01T09:00:00.000Z');
  const gone = (await q(`SELECT resolved, resolved_at, deleted_at FROM a_review_comments WHERE id = $1::uuid`, [C.resolved]))[0]!;
  assert.equal(gone.resolved, true);
  assert.equal(new Date(gone.resolved_at as string).toISOString(), '2026-10-03T12:00:00.000Z');
  const f = (await q(`SELECT type, size, parts, parts_received, complete, comment_id::text AS comment_id FROM a_review_files WHERE id = $1::uuid`, [C.file]))[0]!;
  assert.deepEqual([f.type, f.size, f.parts, f.parts_received, f.complete, f.comment_id], ['image/png', PNG_BYTES.length, 1, 1, true, C.open]);
});

test('a second run adds 0 and the file bytes are unchanged', async () => {
  const { q } = await newDb();
  await importReview(q, exportData());
  const before = Buffer.from((await q(`SELECT bytes FROM a_review_files WHERE id = $1::uuid`, [C.file]))[0]!.bytes as Uint8Array);
  const again = await importReview(q, exportData());
  assert.deepEqual(counts(again), { comments: [0, 3], files: [0, 1], status: [0, 2], signoff: [0, 2] });
  assert.deepEqual(report(again)[0], 'comments: 0 added, 3 already there');
  assert.deepEqual([await table(q, 'a_review_comments'), await table(q, 'a_review_files'), await table(q, 'a_review_status'), await table(q, 'a_review_signoff')], [3, 1, 2, 2]);
  const after = Buffer.from((await q(`SELECT bytes FROM a_review_files WHERE id = $1::uuid`, [C.file]))[0]!.bytes as Uint8Array);
  assert.ok(after.equals(before) && after.equals(PNG_BYTES), 'the bytes are unchanged');
});

test('resolved and deleted history is kept but only the open comment is returned', async () => {
  const { q } = await newDb();
  await importReview(q, exportData());
  assert.equal(await table(q, 'a_review_comments'), 3);
  const open = await openComments(q);
  assert.deepEqual(open.map(c => c.id), [C.open]);
  assert.deepEqual(open[0]!.attachments?.map(a => a.filename), ['shot.png']);
  assert.deepEqual((await openComments(q, '/services/repair')).map(c => c.id), [C.open], 'the route matches the stored page loosely');
  assert.deepEqual(await openComments(q, '/about'), []);
});

test('the file serves through the review route with a signed-in request, and not for a resolved comment', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const cookie = await signIn(env);
  await importReview(q, exportData());
  const res = await reviewRoute(new Request(`${SITE}/admin/api/review?file=${C.file}`, { headers: { cookie, origin: SITE } }), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(PNG_BYTES));
  await q(`UPDATE a_review_comments SET resolved = true WHERE id = $1::uuid`, [C.open]);
  assert.equal((await reviewRoute(new Request(`${SITE}/admin/api/review?file=${C.file}`, { headers: { cookie, origin: SITE } }), env)).status, 404);
});

test('a file whose bytes are not an allowed type is reported and skipped, and so is one on a missing comment', async () => {
  const { q } = await newDb();
  const d = exportData();
  d.files.push(
    { id: uid(11), comment_id: C.open, filename: 'fake.png', type: 'image/png', base64: Buffer.from('MZ this is an exe').toString('base64') },
    { id: uid(12), comment_id: uid(99), filename: 'lost.png', type: 'image/png', base64: PNG_BYTES.toString('base64') },
    { id: uid(13), comment_id: C.open, filename: 'empty.png', type: 'image/png', base64: '' }
  );
  const r = await importReview(q, d);
  assert.deepEqual(counts(r).files, [1, 0]);
  assert.equal(r.skips.length, 3);
  assert.match(r.skips[0], new RegExp(`file ${uid(11)} \\(fake.png\\) skipped: its bytes are not an image or PDF we accept`));
  assert.match(r.skips[1], /lost\.png.*its comment is not in the database/);
  assert.match(r.skips[2], /empty\.png.*no bytes/);
  assert.ok(!r.skips.join('\n').includes(Buffer.from('MZ this is an exe').toString('base64')), 'never the bytes');
  assert.equal(await table(q, 'a_review_files'), 1);
});

test('a bad status is skipped and reported, the rest still go in', async () => {
  const { q } = await newDb();
  const d = exportData();
  d.status.push({ id: uid(22), page: '/about', status: 'done', author: 'pat', created_at: '2026-10-05T10:00:00Z' });
  const r = await importReview(q, d);
  assert.deepEqual(counts(r).status, [2, 0]);
  assert.deepEqual(r.skips, [`status ${uid(22)} skipped: "done" is not draft, in_progress, approved or live`]);
  assert.equal(await table(q, 'a_review_status'), 2);
});

test('--site keeps rows of that site and rows with no site, and drops the rest', async () => {
  const { q } = await newDb();
  const d = exportData();
  d.comments[0].site = 'alpha';
  d.comments[1].site = 'beta';
  d.status[0].site = 'beta';
  d.signoff[1].site = 'alpha';
  d.files[0].site = 'alpha';
  const r = await importReview(q, d, { site: 'alpha' });
  assert.deepEqual(counts(r), { comments: [2, 0], files: [1, 0], status: [1, 0], signoff: [2, 0] });
  assert.equal((await q(`SELECT 1 FROM a_review_comments WHERE id = $1::uuid`, [C.resolved])).length, 0);
  const all = await newDb();
  assert.deepEqual(counts(await importReview(all.q, d)), { comments: [3, 0], files: [1, 0], status: [2, 0], signoff: [2, 0] }, 'without --site every row goes in');
});

test('one failure rolls the whole import back', async () => {
  const { q } = await newDb();
  let calls = 0;
  const flaky = (text: string, params?: unknown[]) => {
    if (/INSERT INTO a_review_signoff/.test(text) && ++calls === 2) return Promise.reject(new Error('boom'));
    return q(text, params);
  };
  await assert.rejects(importReview(flaky, exportData()), /boom/);
  assert.deepEqual([await table(q, 'a_review_comments'), await table(q, 'a_review_files'), await table(q, 'a_review_status'), await table(q, 'a_review_signoff')], [0, 0, 0, 0]);
  assert.deepEqual(counts(await importReview(q, exportData())), { comments: [3, 0], files: [1, 0], status: [2, 0], signoff: [2, 0] }, 'a clean run after it works');
});

test('the script exits 1 with a plain message for a file that is not JSON or has none of the four lists, and never needs the database for that', () => {
  const dir = mkdtempSync(join(tmpdir(), 'import-review-'));
  const bad = join(dir, 'bad.json'), empty = join(dir, 'empty.json');
  writeFileSync(bad, 'this is not json');
  writeFileSync(empty, JSON.stringify({ hello: 1 }));
  const env = { ...process.env, DATABASE_URL: 'postgres://user:secretpw@example.invalid/db' };
  const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });
  for (const [file, msg] of [[bad, /is not JSON/], [empty, /none of comments, files, status and signoff/]] as const) {
    const r = run(file);
    assert.equal(r.status, 1);
    assert.match(r.stderr, msg);
    assert.ok(!(r.stdout + r.stderr).includes('secretpw'), 'the database address is never printed');
  }
  assert.equal(run().status, 1, 'no file');
  assert.match(run(join(dir, 'missing.json')).stderr, /Could not read/);
});
