#!/usr/bin/env node
// Adds review history from another tool to DATABASE_URL: comments, their files, page statuses and sign-offs, read from
// one JSON export. Safe to run again: every insert is ON CONFLICT (id) DO NOTHING, so a second run adds nothing.
// Usage: DATABASE_URL=... node core/db/import-review.mjs <export.json> [--site <name>]
// The value of DATABASE_URL is never printed.
//
// Export: { comments: [{ id, page, anchor, body, author, viewport_width, resolved, resolved_at, deleted_at, created_at,
//   attachments?: [{ id, filename, type, size }] }], status: [{ id, page, status, author, created_at }],
//   signoff: [{ id, page, approved, author, created_at }], files: [{ id, comment_id, filename, type, base64 }] }
// Any row may carry `site`; with --site, only rows whose site equals it, or that have no site, are kept. owner_hash and
// every other unknown field are ignored.
//   - Comments keep resolved, resolved_at, deleted_at and created_at as given and the page exactly as written (the route
//     matches pages loosely). author_email stays null, so an imported comment has no Delete.
//   - A file's bytes are decoded and checked by their first bytes (the same check as an upload); its type and size are
//     what the bytes say, not what the export says. A file that is not an image or PDF we accept, one over the size
//     limit, or one whose comment is not in the database is skipped and reported, never stored.
//   - A status outside draft, in_progress, approved and live is skipped and reported.
// The whole import is one transaction: either everything is added, or nothing is.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { connectionString, redact } from './migrate.mjs';
import { FILE_BYTES, sniffType } from '../server/review-files.ts';

const STATUSES = ['draft', 'in_progress', 'approved', 'live'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LISTS = ['comments', 'files', 'status', 'signoff'];

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const text = v => (v === null || v === undefined ? null : String(v));
const when = v => {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};
const label = r => (isObj(r) && typeof r.id === 'string' ? r.id : '(no id)');

/** The rows of `list` that belong to `site` (or to no site), when a site is given. */
function keep(rows, site) {
  const all = Array.isArray(rows) ? rows : [];
  return all.filter(r => isObj(r) && (!site || r.site === undefined || r.site === null || r.site === site));
}

// query(text, params) runs one parameterized statement and returns its rows. data is the parsed export. Returns
// { counts: { comments: { added, existing }, files, status, signoff }, skips: [string] }.
export async function importReview(query, data, { site = null } = {}) {
  const counts = Object.fromEntries(LISTS.map(k => [k, { added: 0, existing: 0 }]));
  const skips = [];
  const skip = (kind, row, why) => skips.push(`${kind} ${label(row)}${kind === 'file' && isObj(row) && row.filename ? ` (${String(row.filename).slice(0, 80)})` : ''} skipped: ${why}`);
  const tally = (kind, rows) => { counts[kind][rows.length ? 'added' : 'existing']++; };

  await query('BEGIN', []);
  try {
    for (const c of keep(data.comments, site)) {
      const created = when(c.created_at), resolvedAt = when(c.resolved_at), deletedAt = when(c.deleted_at);
      if (typeof c.id !== 'string' || !UUID.test(c.id)) { skip('comment', c, 'the id is not a uuid'); continue; }
      if (typeof c.body !== 'string' || !c.body.trim()) { skip('comment', c, 'there is no body'); continue; }
      if (typeof c.page !== 'string' || !c.page.trim()) { skip('comment', c, 'there is no page'); continue; }
      if (!isObj(c.anchor)) { skip('comment', c, 'the anchor is not an object'); continue; }
      if (created === undefined || resolvedAt === undefined || deletedAt === undefined) { skip('comment', c, 'a date is not a date'); continue; }
      const vw = Number.isInteger(c.viewport_width) && c.viewport_width > 0 && c.viewport_width <= 100_000 ? c.viewport_width : null;
      tally('comments', await query(
        `INSERT INTO a_review_comments (id, page, anchor, body, author, author_email, viewport_width, resolved, resolved_at, deleted_at, created_at)
         VALUES ($1::uuid, $2::text, $3::jsonb, $4::text, $5::text, NULL, $6::int, $7::bool, $8::timestamptz, $9::timestamptz, COALESCE($10::timestamptz, now()))
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [c.id.toLowerCase(), c.page, JSON.stringify(c.anchor), c.body, text(c.author), vw, c.resolved === true, resolvedAt, deletedAt, created]));
    }

    for (const f of keep(data.files, site)) {
      if (typeof f.id !== 'string' || !UUID.test(f.id)) { skip('file', f, 'the id is not a uuid'); continue; }
      if (typeof f.comment_id !== 'string' || !UUID.test(f.comment_id)) { skip('file', f, 'the comment id is not a uuid'); continue; }
      if (typeof f.base64 !== 'string' || !f.base64) { skip('file', f, 'there are no bytes'); continue; }
      if (f.base64.length > Math.ceil(FILE_BYTES / 3) * 4 + 4) { skip('file', f, `it is over ${FILE_BYTES} bytes`); continue; }
      const bytes = Buffer.from(f.base64, 'base64');
      if (bytes.length > FILE_BYTES) { skip('file', f, `it is over ${FILE_BYTES} bytes`); continue; }
      const type = sniffType(bytes);
      if (!type) { skip('file', f, 'its bytes are not an image or PDF we accept'); continue; }
      const there = await query(`SELECT 1 FROM a_review_comments WHERE id = $1::uuid`, [f.comment_id.toLowerCase()]);
      if (!there.length) { skip('file', f, 'its comment is not in the database'); continue; }
      tally('files', await query(
        `INSERT INTO a_review_files (id, comment_id, filename, type, size, parts, parts_received, bytes, complete, uploaded_by)
         VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::int, 1, 1, $6::bytea, true, 'import')
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [f.id.toLowerCase(), f.comment_id.toLowerCase(), text(f.filename), type, bytes.length, bytes]));
    }

    for (const s of keep(data.status, site)) {
      const created = when(s.created_at);
      if (typeof s.id !== 'string' || !UUID.test(s.id)) { skip('status', s, 'the id is not a uuid'); continue; }
      if (typeof s.page !== 'string' || !s.page.trim()) { skip('status', s, 'there is no page'); continue; }
      if (!STATUSES.includes(s.status)) { skip('status', s, `"${String(s.status).slice(0, 40)}" is not draft, in_progress, approved or live`); continue; }
      if (created === undefined) { skip('status', s, 'the date is not a date'); continue; }
      tally('status', await query(
        `INSERT INTO a_review_status (id, page, status, author, created_at) VALUES ($1::uuid, $2::text, $3::text, $4::text, COALESCE($5::timestamptz, now()))
         ON CONFLICT (id) DO NOTHING RETURNING id`, [s.id.toLowerCase(), s.page, s.status, text(s.author), created]));
    }

    for (const s of keep(data.signoff, site)) {
      const created = when(s.created_at);
      if (typeof s.id !== 'string' || !UUID.test(s.id)) { skip('signoff', s, 'the id is not a uuid'); continue; }
      if (typeof s.page !== 'string' || !s.page.trim()) { skip('signoff', s, 'there is no page'); continue; }
      if (typeof s.approved !== 'boolean') { skip('signoff', s, 'approved is not true or false'); continue; }
      if (created === undefined) { skip('signoff', s, 'the date is not a date'); continue; }
      tally('signoff', await query(
        `INSERT INTO a_review_signoff (id, page, approved, author, created_at) VALUES ($1::uuid, $2::text, $3::bool, $4::text, COALESCE($5::timestamptz, now()))
         ON CONFLICT (id) DO NOTHING RETURNING id`, [s.id.toLowerCase(), s.page, s.approved, text(s.author), created]));
    }
    await query('COMMIT', []);
  } catch (err) {
    try { await query('ROLLBACK', []); } catch { /* the original error is the one to show */ }
    throw err;
  }
  return { counts, skips };
}

/** The lines the script prints: one per kind, then the skips. */
export function report({ counts, skips }) {
  const lines = LISTS.map(k => `${k}: ${counts[k].added} added, ${counts[k].existing} already there`);
  return [...lines, ...skips];
}

/** Reads the export file. Throws a plain message for a file that is not JSON or has none of the four lists. */
export function readExport(path) {
  let raw;
  try { raw = readFileSync(path, 'utf8'); } catch { throw new Error(`Could not read ${path}.`); }
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error(`${path} is not JSON.`); }
  if (!isObj(data) || !LISTS.some(k => Array.isArray(data[k]))) throw new Error(`${path} has none of comments, files, status and signoff.`);
  return data;
}

function parseArgs(argv) {
  let file = null, site = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--site') { site = argv[++i] ?? ''; if (!site) throw new Error('--site needs a name.'); }
    else if (argv[i].startsWith('--')) throw new Error(`Unknown option ${argv[i]}.`);
    else if (file === null) file = argv[i];
    else throw new Error('Give one export file.');
  }
  if (!file) throw new Error('Usage: DATABASE_URL=... node core/db/import-review.mjs <export.json> [--site <name>]');
  return { file, site };
}

async function main() {
  const { file, site } = parseArgs(process.argv.slice(2));
  const data = readExport(file);
  const url = connectionString(process.env.DATABASE_URL);
  if (!url) throw new Error('DATABASE_URL is not set to a postgres:// or postgresql:// connection string (INSTALL.md step 3).');
  // One connection, so BEGIN and COMMIT belong to the same session. The plain HTTP query function cannot hold one open.
  const { Client } = await import('@neondatabase/serverless');
  const client = new Client(url);
  await client.connect();
  try {
    const result = await importReview(async (t, p) => (await client.query(t, p)).rows, data, { site });
    for (const line of report(result)) console.log(line);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(err => {
    console.error(redact(err && err.message ? err.message : 'Import failed.', process.env.DATABASE_URL));
    process.exit(1);
  });
}
