// Review attachments: the type check by first bytes and the limits (review-files.ts), and serving a stored file and
// listing it on its comment (review.ts). The upload routes arrive with the overlay, so files are seeded directly here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FILE_BYTES, FILES_PER_COMMENT, PART_BYTES, SITE_FILE_BYTES, sniffType } from '../server/review-files.ts';
import { reviewRoute } from '../server/review.ts';
import type { Query } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

const bytes = (...parts: Array<number[] | string>) => {
  const out: number[] = [];
  for (const p of parts) out.push(...(typeof p === 'string' ? [...p].map(c => c.charCodeAt(0)) : p));
  return new Uint8Array(out);
};
const pad = (b: Uint8Array, n = 64) => { const o = new Uint8Array(Math.max(n, b.length)); o.set(b); return o; };

test('sniffType reads each accepted type from its first bytes', () => {
  assert.equal(sniffType(pad(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))), 'image/png');
  assert.equal(sniffType(pad(bytes([0xff, 0xd8, 0xff, 0xe0]))), 'image/jpeg');
  assert.equal(sniffType(pad(bytes('GIF89a'))), 'image/gif');
  assert.equal(sniffType(pad(bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 '))), 'image/webp');
  assert.equal(sniffType(pad(bytes([0, 0, 0, 0x18], 'ftypheic'))), 'image/heic');
  assert.equal(sniffType(pad(bytes([0, 0, 0, 0x18], 'ftypheix'))), 'image/heic');
  assert.equal(sniffType(pad(bytes([0, 0, 0, 0x18], 'ftypmif1'))), 'image/heic');
  assert.equal(sniffType(pad(bytes('%PDF-1.7\n'))), 'application/pdf');
});

test('sniffType refuses an exe, a look-alike and a short buffer', () => {
  assert.equal(sniffType(pad(bytes('MZ', [0x90, 0]))), null, 'an exe starting with MZ is null');
  assert.equal(sniffType(pad(bytes('RIFF', [0, 0, 0, 0], 'WAVE'))), null, 'RIFF that is not WEBP is null');
  assert.equal(sniffType(pad(bytes('%PDF'))), null, '%PDF without the dash is null');
  assert.equal(sniffType(bytes([0x89, 0x50])), null, 'a short buffer is null');
  assert.equal(sniffType(bytes([0x89, 0x50, 0x4e])), null, 'three bytes of a png is null');
  assert.equal(sniffType(bytes('RIFF', [0, 0, 0, 0], 'WEB')), null, 'a webp cut short is null');
  assert.equal(sniffType(new Uint8Array(0)), null);
});

test('the limits', () => {
  assert.deepEqual([FILE_BYTES, FILES_PER_COMMENT, PART_BYTES, SITE_FILE_BYTES], [10_000_000, 4, 3_000_000, 500_000_000]);
});

// ---------- Serving ----------

const PNG = (n: number) => { const b = new Uint8Array(n); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); for (let i = 8; i < n; i++) b[i] = (i * 31) % 256; return b; };

async function setup() {
  const { q } = await newDb();
  const env = makeEnv(q);
  const cookie = await signIn(env);
  const call = async (method: string, query = '', body?: unknown, h: Record<string, string> = {}) => {
    const headers: Record<string, string> = { origin: SITE, cookie, ...h };
    let payload: string | undefined;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    return reviewRoute(new Request(`${SITE}/admin/api/review${query}`, { method, headers, body: payload }), env);
  };
  const get = async (query: string, h: Record<string, string> = {}) => { const r = await call('GET', query, undefined, h); return { status: r.status, body: await r.json() as any }; };
  const post = async (action: string, body: unknown) => { const r = await call('POST', `?action=${action}`, body); return { status: r.status, body: await r.json() as any }; };
  return { q, env, cookie, call, get, post };
}

async function comment(q: Query, page = '/services/repair', over: { resolved?: boolean; deleted?: boolean } = {}): Promise<string> {
  const r = await q(`INSERT INTO a_review_comments (page, anchor, body, author, resolved, deleted_at) VALUES ($1::text, '{"type":"pin"}'::jsonb, 'Look', 'sam', $2::bool, $3::timestamptz) RETURNING id::text AS id`,
    [page, !!over.resolved, over.deleted ? new Date().toISOString() : null]);
  return String(r[0]!.id);
}
async function file(q: Query, o: { commentId?: string | null; filename?: string; type?: string; data?: Uint8Array; complete?: boolean } = {}): Promise<string> {
  const data = o.data ?? PNG(64);
  const r = await q(`INSERT INTO a_review_files (comment_id, filename, type, size, parts, parts_received, bytes, complete, uploaded_by)
    VALUES ($1::uuid, $2::text, $3::text, $4::int, 1, $5::int, $6::bytea, $7::bool, 'person@sample.test') RETURNING id::text AS id`,
    [o.commentId ?? null, o.filename ?? 'shot.png', o.type ?? 'image/png', data.length, o.complete === false ? 0 : 1, data, o.complete !== false]);
  return String(r[0]!.id);
}

test('a stored file round trips byte for byte with the serving headers', async () => {
  const { q, call } = await setup();
  const data = PNG(200_000);
  const fid = await file(q, { commentId: await comment(q), filename: 'before "and" after\\/x.png', data });
  const res = await call('GET', `?file=${fid}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const cd = res.headers.get('content-disposition') || '';
  assert.match(cd, /^inline; filename="[A-Za-z0-9._ -]+"$/, cd);
  assert.ok(!/["\\/]/.test(cd.slice('inline; filename="'.length, -1)), 'no quote, slash or backslash in the name');
  const got = new Uint8Array(await res.arrayBuffer());
  assert.equal(got.length, data.length);
  assert.ok(Buffer.from(got).equals(Buffer.from(data)), 'the bytes are unchanged');
  const pdf = await file(q, { commentId: await comment(q), filename: 'quote.pdf', type: 'application/pdf', data: pad(bytes('%PDF-1.7\n'), 100) });
  const r2 = await call('GET', `?file=${pdf}`);
  assert.deepEqual([r2.status, r2.headers.get('content-type'), r2.headers.get('content-disposition')], [200, 'application/pdf', 'inline; filename="quote.pdf"']);
  const odd = await file(q, { commentId: await comment(q), filename: 'x.html', type: 'text/html' });
  assert.equal((await call('GET', `?file=${odd}`)).headers.get('content-type'), 'application/octet-stream', 'a stored type outside the list is never served as itself');
});

test('the file of a resolved or deleted comment is 404, and so is a file on no comment', async () => {
  const { q, get } = await setup();
  for (const over of [{ resolved: true }, { deleted: true }]) {
    const fid = await file(q, { commentId: await comment(q, '/services/repair', over) });
    const r = await get(`?file=${fid}`);
    assert.deepEqual([r.status, r.body.ok], [404, false], JSON.stringify(over));
  }
  assert.equal((await get(`?file=${await file(q, { commentId: null })}`)).status, 404, 'not attached to a comment');
  assert.equal((await get('?file=00000000-0000-4000-8000-000000000000')).status, 404, 'no such file');
  assert.equal((await get('?file=not-a-uuid')).status, 404, 'a malformed id');
});

test('an incomplete file is 404', async () => {
  const { q, get } = await setup();
  const fid = await file(q, { commentId: await comment(q), complete: false });
  assert.equal((await get(`?file=${fid}`)).status, 404);
});

test('anonymous file GET is 401', async () => {
  const { q, env } = await setup();
  const fid = await file(q, { commentId: await comment(q) });
  const res = await reviewRoute(new Request(`${SITE}/admin/api/review?file=${fid}`), env);
  assert.deepEqual([res.status, await res.json()], [401, { ok: false, message: 'Sign in to review.' }]);
});

test('a comment lists its complete files as attachments, and has no attachments key without them', async () => {
  const { q, get } = await setup();
  const withFiles = await comment(q, '/services/repair');
  const bare = await comment(q, '/services/repair');
  const a = await file(q, { commentId: withFiles, filename: 'one.png' });
  await file(q, { commentId: withFiles, complete: false, filename: 'half.png' });
  await file(q, { commentId: bare, complete: false, filename: 'half.png' });
  const r = await get('?page=/services/repair');
  assert.equal(r.status, 200);
  const by = new Map<string, any>(r.body.comments.map((c: any) => [c.id, c]));
  assert.deepEqual(by.get(withFiles).attachments, [{ id: a, filename: 'one.png', type: 'image/png', size: 64, url: `/admin/api/review?file=${a}` }]);
  assert.ok(!('attachments' in by.get(bare)), 'no attachments key when the comment has no complete file');
});

test('a new comment attaches complete, unattached files, and a file cannot be attached twice', async () => {
  const { q, post, get } = await setup();
  const f1 = await file(q), f2 = await file(q, { filename: 'b.pdf', type: 'application/pdf', data: pad(bytes('%PDF-1.4'), 40) });
  const anchor = { type: 'pin', path: 'main > h1', xPct: 10, yPct: 20, text: 'Repair', ctx: 'Repair' };
  const r = await post('comment', { page: '/services/repair', anchor, body: 'See these', viewportWidth: 1440, attachments: [f1, f2] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.comment.attachments.map((x: any) => x.id).sort(), [f1, f2].sort());
  const rows = await q(`SELECT count(*)::int AS n FROM a_review_files WHERE comment_id = $1::uuid`, [r.body.comment.id]);
  assert.equal(rows[0]!.n, 2, 'both files point at the comment');
  const again = await post('comment', { page: '/services/repair', anchor, body: 'Same file', attachments: [f1] });
  assert.equal(again.status, 400, 'an attached file cannot be named again');
  const half = await file(q, { complete: false });
  assert.equal((await post('comment', { page: '/services/repair', anchor, body: 'Half', attachments: [half] })).status, 400, 'an unfinished upload cannot be attached');
  const five = [await file(q), await file(q), await file(q), await file(q), await file(q)];
  assert.equal((await post('comment', { page: '/services/repair', anchor, body: 'Five', attachments: five })).status, 400, 'a fifth attachment is 400');
  assert.equal((await get('?page=/services/repair')).body.comments.length, 1, 'no refused comment was stored');
});
