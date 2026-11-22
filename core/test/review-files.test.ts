// Review attachments: the type check by first bytes and the limits (review-files.ts), serving a stored file and listing
// it on its comment, and uploading one in parts (review.ts). Serving tests seed files directly; upload tests use the route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FILE_BYTES, FILES_PER_COMMENT, PART_BYTES, SITE_FILE_BYTES, sniffType } from '../server/review-files.ts';
import { reviewRoute } from '../server/review.ts';
import type { Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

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

async function setup(wrap?: (q: Query) => Query) {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(wrap ? wrap(q) : q, {}, clock);
  const cookie = await signIn(env);
  const call = async (method: string, query = '', body?: unknown, h: Record<string, string> = {}) => {
    const headers: Record<string, string> = { origin: SITE, cookie, ...h };
    let payload: string | undefined;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    return reviewRoute(new Request(`${SITE}/admin/api/review${query}`, { method, headers, body: payload }), env);
  };
  const get = async (query: string, h: Record<string, string> = {}) => { const r = await call('GET', query, undefined, h); return { status: r.status, body: await r.json() as any }; };
  const post = async (action: string, body: unknown) => { const r = await call('POST', `?action=${action}`, body); return { status: r.status, body: await r.json() as any }; };
  /** POST ?action=upload with no body. */
  const upload = async (filename: string | null, size: string | number | null, who = cookie) => {
    const p = new URLSearchParams({ action: 'upload' });
    if (filename !== null) p.set('filename', filename);
    if (size !== null) p.set('size', String(size));
    const r = await reviewRoute(new Request(`${SITE}/admin/api/review?${p}`, { method: 'POST', headers: { origin: SITE, cookie: who } }), env);
    return { status: r.status, body: await r.json() as any };
  };
  /** POST ?action=part with the raw bytes. */
  const part = async (id: string, n: number | string, data: Uint8Array, h: Record<string, string> = {}, who = cookie) => {
    const r = await reviewRoute(new Request(`${SITE}/admin/api/review?action=part&id=${id}&n=${n}`, {
      method: 'POST', headers: { origin: SITE, cookie: who, 'content-type': 'application/octet-stream', ...h }, body: data as BodyInit
    }), env);
    return { status: r.status, body: await r.json() as any };
  };
  /** Uploads data in PART_BYTES parts; answers the last part's reply. */
  const send = async (filename: string, data: Uint8Array) => {
    const u = await upload(filename, data.length);
    assert.equal(u.status, 201, JSON.stringify(u.body));
    let last: { status: number; body: any } = u;
    for (let n = 0; n < u.body.parts; n++) last = await part(u.body.id, n, data.subarray(n * PART_BYTES, (n + 1) * PART_BYTES));
    return { id: u.body.id as string, last };
  };
  const tick = (ms: number) => { clock.now = new Date(clock.now.getTime() + ms); };
  const rows = async () => q(`SELECT id::text AS id, comment_id, parts, parts_received, complete, type, size, uploaded_by, octet_length(bytes) AS have FROM a_review_files ORDER BY created_at, id`);
  return { q, env, clock, cookie, call, get, post, upload, part, send, tick, rows };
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

// ---------- Uploads ----------

const ANCHOR = { type: 'pin', path: 'main > h1', xPct: 10, yPct: 20, text: 'Repair', ctx: 'Repair' };

test('a 9 MB png in three parts round trips byte for byte, then attaches to a comment and serves', async () => {
  const { upload, part, post, call, rows } = await setup();
  const data = PNG(9_000_000);
  const u = await upload('screen shot.png', data.length);
  assert.equal(u.status, 201, JSON.stringify(u.body));
  assert.deepEqual(Object.keys(u.body).sort(), ['id', 'ok', 'partBytes', 'parts']);
  assert.deepEqual([u.body.ok, u.body.parts, u.body.partBytes], [true, 3, PART_BYTES]);
  const [row] = await rows();
  assert.deepEqual([row!.id, row!.parts, row!.parts_received, row!.complete, row!.uploaded_by, row!.comment_id], [u.body.id, 3, 0, false, 'person@sample.test', null]);
  const p0 = await part(u.body.id, 0, data.subarray(0, PART_BYTES));
  assert.deepEqual([p0.status, p0.body], [200, { ok: true, id: u.body.id, received: 1 }]);
  const p1 = await part(u.body.id, 1, data.subarray(PART_BYTES, 2 * PART_BYTES));
  assert.deepEqual([p1.status, p1.body], [200, { ok: true, id: u.body.id, received: 2 }]);
  const half = await post('comment', { page: '/services/repair', anchor: ANCHOR, body: 'Too soon', attachments: [u.body.id] });
  assert.equal(half.status, 400, 'an unfinished upload cannot be attached');
  const p2 = await part(u.body.id, 2, data.subarray(2 * PART_BYTES));
  assert.deepEqual([p2.status, p2.body], [200, { ok: true, id: u.body.id, received: 3, complete: true, type: 'image/png', size: 9_000_000 }]);
  const c = await post('comment', { page: '/services/repair', anchor: ANCHOR, body: 'See the shot', attachments: [u.body.id] });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.deepEqual(c.body.comment.attachments, [{ id: u.body.id, filename: 'screen shot.png', type: 'image/png', size: 9_000_000, url: `/admin/api/review?file=${u.body.id}` }]);
  const res = await call('GET', `?file=${u.body.id}`);
  assert.deepEqual([res.status, res.headers.get('content-type'), res.headers.get('content-disposition')], [200, 'image/png', 'inline; filename="screen shot.png"']);
  const got = new Uint8Array(await res.arrayBuffer());
  assert.ok(Buffer.from(got).equals(Buffer.from(data)), 'the bytes are unchanged');
  // A part after completion is refused.
  assert.equal((await part(u.body.id, 3, PNG(10))).status, 404, 'a complete upload takes no more parts');
});

test('a .pdf whose bytes start with MZ is 415 and leaves no row; a heic and a pdf are typed by their bytes', async () => {
  const { send, rows } = await setup();
  const exe = pad(bytes('MZ', [0x90, 0, 3, 0]), 2_000);
  const r = await send('quote.pdf', exe);
  assert.deepEqual([r.last.status, r.last.body], [415, { ok: false, message: 'Only images (png, jpeg, gif, webp, heic) or PDF.' }]);
  assert.equal((await rows()).length, 0, 'the row is removed');
  const heic = await send('photo.png', pad(bytes([0, 0, 0, 0x18], 'ftypheic'), 500));
  assert.deepEqual([heic.last.status, heic.last.body.type], [200, 'image/heic'], 'the type comes from the bytes, not the name');
  const pdf = await send('quote.pdf', pad(bytes('%PDF-1.7\n'), 300));
  assert.deepEqual([pdf.last.status, pdf.last.body.type, pdf.last.body.size], [200, 'application/pdf', 300]);
  assert.deepEqual((await rows()).map(x => `${x.type} ${x.complete}`).sort(), ['application/pdf true', 'image/heic true']);
});

test('upload refuses a missing, empty or long filename and a size that is not a whole number of 1 or more', async () => {
  const { upload, rows } = await setup();
  for (const [filename, size, why] of [
    [null, 10, 'no filename'], ['', 10, 'empty filename'], ['   ', 10, 'blank filename'], ['a'.repeat(201), 10, 'a 201 character name'],
    ['a.png', null, 'no size'], ['a.png', '', 'empty size'], ['a.png', 0, 'zero'], ['a.png', -5, 'negative'], ['a.png', '1.5', 'a fraction'],
    ['a.png', 'ten', 'not a number'], ['a.png', '1e3', 'an exponent'], ['a.png', '0x10', 'hex']
  ] as Array<[string | null, string | number | null, string]>) {
    const r = await upload(filename, size);
    assert.deepEqual([r.status, r.body.ok, typeof r.body.message], [400, false, 'string'], why);
  }
  assert.equal((await rows()).length, 0, 'nothing was stored');
  assert.equal((await upload('a'.repeat(200), 10)).status, 201, 'a 200 character name is fine');
});

test('a size over 10 MB is 413; exactly 10 MB is four parts', async () => {
  const { upload } = await setup();
  const over = await upload('big.png', FILE_BYTES + 1);
  assert.deepEqual([over.status, over.body.ok], [413, false]);
  assert.match(over.body.message, /10 MB/);
  const max = await upload('big.png', FILE_BYTES);
  assert.deepEqual([max.status, max.body.parts], [201, 4]);
});

test('over the site cap is 413', async () => {
  // The stored total comes from the real query; the stub adds what 495 MB of earlier files would.
  const EARLIER = SITE_FILE_BYTES - 5_000_000;
  const { upload, send } = await setup(q => async (text, params) => {
    const out = await q(text, params);
    return /sum\(octet_length\(bytes\)\)/i.test(text) ? out.map(r => ({ ...r, n: Number(r.n) + EARLIER })) : out;
  });
  assert.equal((await send('a.png', PNG(1_000_000))).last.status, 200, 'a file that fits');
  const r = await upload('b.png', 4_000_001);
  assert.deepEqual([r.status, r.body.ok], [413, false], 'stored 496 MB + 4,000,001 bytes is over 500 MB');
  assert.match(r.body.message, /500 MB/);
  assert.equal((await upload('b.png', 4_000_000)).status, 201, 'exactly at the cap is fine');
});

test('a part out of order is 409 with received', async () => {
  const { upload, part, rows } = await setup();
  const u = await upload('a.png', 7_000_000);
  const r = await part(u.body.id, 1, PNG(PART_BYTES));
  assert.equal(r.status, 409);
  assert.deepEqual([r.body.ok, r.body.received, typeof r.body.message], [false, 0, 'string']);
  assert.equal((await part(u.body.id, 0, PNG(PART_BYTES))).status, 200);
  const again = await part(u.body.id, 0, PNG(PART_BYTES));
  assert.deepEqual([again.status, again.body.received], [409, 1], 'a repeated part');
  const [row] = await rows();
  assert.deepEqual([row!.parts_received, Number(row!.have)], [1, PART_BYTES], 'only the part in order was stored');
  assert.equal((await part(u.body.id, 'x', PNG(10))).status, 400, 'a part number that is not a number');
});

test('another user\'s upload id is 404, and so is an unknown or malformed id', async () => {
  const { upload, part, env, rows } = await setup();
  const other = await signIn(env, 'other@team.sample.test');
  const u = await upload('a.png', 64);
  const r = await part(u.body.id, 0, PNG(64), {}, other);
  assert.deepEqual([r.status, r.body.ok], [404, false]);
  assert.equal((await rows())[0]!.parts_received, 0, 'nothing was appended');
  assert.equal((await part('00000000-0000-4000-8000-000000000000', 0, PNG(64))).status, 404);
  assert.equal((await part('not-a-uuid', 0, PNG(64))).status, 404);
});

test('a part over PART_BYTES is 413, by its content-length or by its bytes, and so is a part past the declared size', async () => {
  const { upload, part, rows } = await setup();
  const u = await upload('a.png', 9_000_000);
  const big = await part(u.body.id, 0, PNG(PART_BYTES + 1));
  assert.deepEqual([big.status, big.body.ok], [413, false]);
  const said = await part(u.body.id, 0, PNG(100), { 'content-length': String(PART_BYTES + 1) });
  assert.deepEqual([said.status, said.body.ok], [413, false], 'refused on the content-length before reading');
  assert.deepEqual([(await rows())[0]!.parts_received, (await rows())[0]!.have], [0, null], 'nothing was appended');
  const small = await upload('b.png', 10);
  const past = await part(small.body.id, 0, PNG(64));
  assert.deepEqual([past.status, past.body.ok], [413, false], 'more bytes than the upload declared');
});

test('a total size mismatch is 400 and leaves no row', async () => {
  const { upload, part, rows } = await setup();
  const u = await upload('a.png', 100);
  const r = await part(u.body.id, 0, PNG(60));
  assert.deepEqual([r.status, r.body.ok], [400, false]);
  assert.equal((await rows()).length, 0);
});

test('uploads count toward the 30 writes a minute and parts do not', async () => {
  const { upload, part, post, env } = await setup();
  const count = async () => Number((await env.db!(`SELECT coalesce(sum(count), 0)::int AS n FROM a_rate WHERE key = 'review'`))[0]!.n);
  const a = await upload('a.png', 64), b = await upload('b.png', 64);
  assert.equal(await count(), 2, 'each upload is a write');
  for (let i = 0; i < 28; i++) assert.equal((await post('status', { page: '/services/repair', status: 'draft' })).status, 201);
  assert.equal(await count(), 30);
  assert.equal((await part(a.body.id, 0, PNG(64))).status, 200, 'a part at the limit');
  assert.equal(await count(), 30, 'a part is not counted');
  const c = await upload('c.png', 64);
  assert.deepEqual([c.status, c.body.ok], [429, false], 'the 31st write is refused');
  assert.equal((await part(b.body.id, 0, PNG(64))).status, 200, 'a part past the limit still goes through');
});

test('abandoned uploads older than 24 hours are removed by the next upload; attached and recent ones stay', async () => {
  const { upload, part, send, post, tick, rows } = await setup();
  const old = await upload('old.png', 7_000_000);
  await part(old.body.id, 0, PNG(PART_BYTES));
  const done = await send('done.png', PNG(64));
  const kept = await send('kept.png', PNG(64));
  assert.equal((await post('comment', { page: '/services/repair', anchor: ANCHOR, body: 'Kept', attachments: [kept.id] })).status, 201);
  tick(23 * 3_600_000);
  const recent = await upload('recent.png', 64);
  tick(1 * 3_600_000 + 1000);
  assert.equal((await rows()).length, 4, 'nothing is removed before the next upload');
  await upload('next.png', 64);
  const left = (await rows()).map(r => r.id);
  assert.ok(!left.includes(old.body.id), 'an unfinished upload left for over 24 hours is gone');
  assert.ok(!left.includes(done.id), 'a finished upload on no comment for over 24 hours is gone');
  assert.ok(left.includes(kept.id), 'a file on a comment stays');
  assert.ok(left.includes(recent.body.id), 'an upload under 24 hours old stays');
  assert.equal(left.length, 3);
});

test('part needs the session and the site\'s own origin', async () => {
  const { upload, env, rows } = await setup();
  const u = await upload('a.png', 64);
  const send = (headers: Record<string, string>) => reviewRoute(new Request(`${SITE}/admin/api/review?action=part&id=${u.body.id}&n=0`, { method: 'POST', headers, body: PNG(64) }), env);
  assert.equal((await send({ origin: SITE })).status, 401, 'signed out');
  assert.equal((await send({ origin: 'https://evil.example', cookie: await signIn(env) })).status, 403, 'another origin');
  assert.equal((await rows())[0]!.parts_received, 0);
});
