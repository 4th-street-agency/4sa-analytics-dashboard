// Review comments: the tables, and the review route's comments, status and sign-off (core/server/review.ts).
// Pages here are invented. Attachments and file serving are in review-files.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
// @ts-ignore: plain JS module without types
import { migrate } from '../db/migrate.mjs';
import { KEY_COOKIE, reviewKey } from '../server/review-key.ts';
import { syncPrs, type PrSnapshot } from '../server/review-queue.ts';
import { HANDOFF_MINUTES, login, me, verify } from '../server/auth.ts';
import { openComments, resolveComment, reviewRoute, reviewState } from '../server/review.ts';
import { handle } from '../server/router.ts';
import { keyedHash, type Env, type Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, SECRET, signIn, SITE } from './helpers.ts';

const REVIEW_TABLES = ['a_review_comments', 'a_review_files', 'a_review_status', 'a_review_signoff', 'a_review_queue', 'a_review_site', 'a_review_changes', 'a_review_pr_log'];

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

test('a database migrated with the old status check takes live, and migrating again is clean', async () => {
  const pg = new PGlite();
  const q: Query = async (text, params = []) => (await pg.query(text, params)).rows as Record<string, unknown>[];
  await q(`CREATE TABLE a_review_status (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), page text NOT NULL,
    status text NOT NULL CHECK (status IN ('draft', 'in_progress', 'approved')), author text, created_at timestamptz NOT NULL DEFAULT now())`);
  await q(`INSERT INTO a_review_status (page, status) VALUES ('/old', 'approved')`);
  await assert.rejects(q(`INSERT INTO a_review_status (page, status) VALUES ('/x', 'live')`), 'the old check rejects live');
  const names = async () => (await q(`SELECT conname FROM pg_constraint WHERE conrelid = 'a_review_status'::regclass AND contype = 'c' ORDER BY conname`)).map(r => String(r.conname));
  assert.deepEqual(await names(), ['a_review_status_status_check'], 'the inline check has the default name');
  await migrate(q);
  await migrate(q);
  assert.deepEqual(await names(), ['a_review_status_status_check'], 'one check remains after two migrations');
  await q(`INSERT INTO a_review_status (page, status) VALUES ('/x', 'live')`);
  await assert.rejects(q(`INSERT INTO a_review_status (page, status) VALUES ('/x', 'done')`), 'other values are still rejected');
  assert.equal((await q(`SELECT status FROM a_review_status WHERE page = '/old'`))[0]!.status, 'approved', 'existing rows keep their value');
});

// ---------- The route ----------

const ANCHOR = { type: 'pin', path: 'main > h1', xPct: 12.5, yPct: 40, text: 'Repair', ctx: 'Repair' };
const OTHER = 'other@team.sample.test';

// A 0.16.0 database: the review tables as they were, before on_review and the queue tables. The code can reach a site
// before its migration runs; the review route then says to run it, as it does before the first review migration.
test('on a 0.16.0 database the review reads answer 503 with the migrate message, not 500', async () => {
  const s = await setup();
  await s.post('comment', say('/services/repair', 'Before the update'));
  await s.q(`DROP TABLE a_review_site`);
  await s.q(`DROP TABLE a_review_queue`);
  await s.q(`ALTER TABLE a_review_comments DROP COLUMN on_review`);
  const migrate = { ok: false, message: 'The review needs the database migration. Run it (INSTALL.md step 3), then reload.' };
  for (const query of ['', '?page=/services/repair', '?page=%2Fservices%2Frepair', '?action=queue']) {
    const r = await s.get(query);
    assert.deepEqual([r.status, r.body], [503, migrate], `GET /admin/api/review${query}`);
    const onReview = await reviewRoute(new Request(`${SITE}/admin/api/review${query}`, { headers: { cookie: s.cookie } }), asReview(s.env));
    assert.equal(onReview.status, 503, `review deploy: GET /admin/api/review${query}`);
  }
  // The agent tool that reads the same comments says to migrate too, instead of that something went wrong.
  const key = 'mcp-key-for-tests-0123456789-abcdefgh';
  const res = await handle(new Request(`${SITE}/admin/api/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_review_comments', arguments: {} } }) }), { ...s.env, ANALYTICS_MCP_KEY: key } as Env);
  const out = await res.json() as any;
  assert.equal(out.result?.isError, true, JSON.stringify(out));
  assert.match(out.result.content[0].text, /needs the database migration/, out.result.content[0].text);
});

async function setup() {
  const { q } = await newDb();
  const clock = { now: new Date(NOW) };
  const env = makeEnv(q, {}, clock);
  const cookie = await signIn(env);
  const otherCookie = await signIn(env, OTHER);
  const call = async (method: string, query = '', body?: unknown, h: Record<string, string> = {}) => {
    const headers: Record<string, string> = { origin: SITE, cookie, ...h };
    let payload: string | undefined;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = typeof body === 'string' ? body : JSON.stringify(body); }
    const res = await reviewRoute(new Request(`${SITE}/admin/api/review${query}`, { method, headers, body: payload }), env);
    return { status: res.status, body: await res.json() as any };
  };
  const get = (query = '', h: Record<string, string> = {}) => call('GET', query, undefined, h);
  const post = (action: string, body: unknown, h: Record<string, string> = {}) => call('POST', `?action=${action}`, body, h);
  const tick = (ms = 1000) => { clock.now = new Date(clock.now.getTime() + ms); };
  const count = async (t: string) => Number((await q(`SELECT count(*)::int AS n FROM ${t}`))[0]!.n);
  return { q, env, clock, cookie, otherCookie, call, get, post, tick, count };
}
const say = (page: string, body: unknown, over: Record<string, unknown> = {}) => ({ page, anchor: ANCHOR, body, viewportWidth: 1440, ...over });
async function imported(q: Query, page: string, body = 'Imported note', over: { resolved?: boolean; deleted?: boolean } = {}): Promise<string> {
  const r = await q(`INSERT INTO a_review_comments (page, anchor, body, author, resolved, deleted_at, created_at) VALUES ($1::text, $2::jsonb, $3::text, 'Sam', $4::bool, $5::timestamptz, '2026-10-01T10:00:00Z') RETURNING id::text AS id`,
    [page, JSON.stringify(ANCHOR), body, !!over.resolved, over.deleted ? NOW.toISOString() : null]);
  return String(r[0]!.id);
}

test('anonymous GET is 401 and writes nothing', async () => {
  const { env, count } = await setup();
  const cases: Array<[string, string, unknown]> = [['GET', '', undefined], ['GET', '?page=/services/repair', undefined], ['GET', '?action=state', undefined],
    ['POST', '?action=comment', say('/services/repair', 'Hi')], ['POST', '?action=status', { page: '/services/repair', status: 'draft' }],
    ['POST', '?action=signoff', { page: '/services/repair', approved: true }], ['POST', '?action=resolve', { id: '00000000-0000-4000-8000-000000000000' }]];
  for (const [method, query, body] of cases) {
    const res = await reviewRoute(new Request(`${SITE}/admin/api/review${query}`, { method, headers: { origin: SITE, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env);
    assert.deepEqual([res.status, await res.json()], [401, { ok: false, message: 'Sign in to review.' }], `${method} ${query}`);
  }
  for (const t of REVIEW_TABLES) assert.equal(await count(t), 0, t);
  assert.equal(Number((await env.db!(`SELECT count(*)::int AS n FROM a_rate WHERE key = 'review'`))[0]!.n), 0, 'a signed out write is not counted');
});

test('POST comment stores it and answers 201 with the comment; GET lists the open comments of a page, mine per person', async () => {
  const { get, post, tick, otherCookie } = await setup();
  const r = await post('comment', say('/services/repair/', '  Make the heading bigger  '));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  const c = r.body.comment;
  assert.match(c.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual({ ...c, id: 'x' }, { id: 'x', page: '/services/repair', anchor: ANCHOR, body: 'Make the heading bigger', author: 'person', mine: true, created_at: NOW.toISOString(), onReview: false });
  tick();
  await post('comment', say('/services/repair', 'Second'));
  tick();
  await post('comment', say('/about', 'Elsewhere'));
  const list = await get('?page=/services/repair');
  assert.equal(list.status, 200);
  assert.equal(list.body.ok, true);
  assert.deepEqual(list.body.comments.map((x: any) => x.body), ['Make the heading bigger', 'Second'], 'that page only, oldest first');
  const theirs = await get('?page=/services/repair', { cookie: otherCookie });
  assert.deepEqual(theirs.body.comments.map((x: any) => x.mine), [false, false], 'mine is per signed-in person');
  const all = await get();
  assert.deepEqual(all.body.comments.map((x: any) => x.body), ['Make the heading bigger', 'Second', 'Elsewhere'], 'without page, every open comment');
  assert.ok(!('author_email' in c), 'the email is not returned');
  const stored = await post('comment', say('/services/repair', 'Mine?'), { cookie: otherCookie });
  assert.equal(stored.body.comment.author, 'other');
});

test('POST comment refuses a bad body, anchor, page or attachment list with a plain 400', async () => {
  const { post, count } = await setup();
  const cases: Array<[string, unknown]> = [
    ['missing body', { page: '/services/repair', anchor: ANCHOR }],
    ['empty body', say('/services/repair', '   ')],
    ['body not text', say('/services/repair', 5)],
    ['body over 5000', say('/services/repair', 'x'.repeat(5001))],
    ['anchor missing', { page: '/services/repair', body: 'Hi' }],
    ['anchor an array', say('/services/repair', 'Hi', { anchor: [1] })],
    ['anchor text', say('/services/repair', 'Hi', { anchor: 'h1' })],
    ['anchor null', say('/services/repair', 'Hi', { anchor: null })],
    ['anchor over 8 KB', say('/services/repair', 'Hi', { anchor: { type: 'text', quote: 'q'.repeat(8200) } })],
    ['page missing', { anchor: ANCHOR, body: 'Hi' }],
    ['page not a page', say('mailto:someone@sample.test', 'Hi')],
    ['page a file', say('/brochure.pdf', 'Hi')],
    ['attachments not a list', say('/services/repair', 'Hi', { attachments: 'abc' })],
    ['five attachments', say('/services/repair', 'Hi', { attachments: ['a', 'b', 'c', 'd', 'e'] })],
    ['unknown attachment', say('/services/repair', 'Hi', { attachments: ['00000000-0000-4000-8000-000000000000'] })],
    ['malformed attachment', say('/services/repair', 'Hi', { attachments: ['not-a-uuid'] })],
    ['not JSON', 'page=/x']
  ];
  for (const [label, body] of cases) {
    const r = await post('comment', body);
    assert.equal(r.status, 400, label);
    assert.equal(r.body.ok, false, label);
    assert.ok(typeof r.body.message === 'string' && r.body.message.length > 5, label);
  }
  assert.equal((await post('comment', say('/services/repair', 'x'.repeat(5000)))).status, 201, '5000 characters is allowed');
  assert.equal(await count('a_review_comments'), 1);
});

test('POST delete: the author deletes, anyone else and imported comments are 403, a missing one is 404', async () => {
  const { q, get, post, otherCookie } = await setup();
  const mine = (await post('comment', say('/services/repair', 'Mine'))).body.comment.id;
  const theirs = (await post('comment', say('/services/repair', 'Theirs'), { cookie: otherCookie })).body.comment.id;
  const old = await imported(q, '/services/repair');
  assert.deepEqual(await post('delete', { id: mine }), { status: 200, body: { ok: true, id: mine, deleted: true } });
  assert.equal((await post('delete', { id: theirs })).status, 403, 'not the author');
  assert.equal((await post('delete', { id: old })).status, 403, 'imported comments have no author email');
  assert.equal((await post('delete', { id: mine })).status, 404, 'already deleted');
  assert.equal((await post('delete', { id: '00000000-0000-4000-8000-000000000000' })).status, 404);
  assert.equal((await post('delete', { id: 'nope' })).status, 404);
  assert.deepEqual((await get('?page=/services/repair')).body.comments.map((c: any) => c.body).sort(), ['Imported note', 'Theirs']);
  const row = (await q(`SELECT deleted_at FROM a_review_comments WHERE id = $1::uuid`, [mine]))[0]!;
  assert.ok(row.deleted_at, 'the row is kept with deleted_at');
});

test('POST resolve: anyone signed in resolves an open comment; it records who and when; a second resolve is 404', async () => {
  const { q, env, get, post, tick, otherCookie } = await setup();
  const id = (await post('comment', say('/services/repair', 'Fix'))).body.comment.id;
  tick(5000);
  assert.deepEqual(await post('resolve', { id }, { cookie: otherCookie }), { status: 200, body: { ok: true, id, resolved: true } });
  const row = (await q(`SELECT resolved, resolved_by, resolved_at FROM a_review_comments WHERE id = $1::uuid`, [id]))[0]!;
  assert.deepEqual([row.resolved, row.resolved_by, new Date(row.resolved_at as string).toISOString()], [true, OTHER, new Date(NOW.getTime() + 5000).toISOString()]);
  assert.equal((await post('resolve', { id })).status, 404, 'not open any more');
  assert.equal((await post('resolve', { id: '00000000-0000-4000-8000-000000000000' })).status, 404);
  assert.equal((await post('resolve', {})).status, 404);
  assert.deepEqual((await get('?page=/services/repair')).body.comments, []);
  const old = await imported(q, '/services/repair');
  assert.equal(await resolveComment(env.db!, old, 'agent:master', NOW), true, 'resolveComment answers true for an open comment');
  assert.equal(await resolveComment(env.db!, old, 'agent:master', NOW), false, 'and false when it is not open');
  assert.equal(await resolveComment(env.db!, 'not-a-uuid', 'agent:master', NOW), false);
});

test('POST status and signoff store a row and answer 201; bad values are 400', async () => {
  const { post, get, tick } = await setup();
  const s = await post('status', { page: '/Services/Repair/', status: 'in_progress' });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.deepEqual({ ...s.body.row, id: 'x' }, { id: 'x', page: '/Services/Repair', status: 'in_progress', author: 'person', created_at: NOW.toISOString() });
  for (const body of [{ page: '/services/repair', status: 'done' }, { page: '/services/repair' }, { page: 'mailto:x@y.test', status: 'draft' }, { status: 'draft' }]) {
    assert.equal((await post('status', body)).status, 400, JSON.stringify(body));
  }
  const lv = await post('status', { page: '/Launch/', status: 'live' });
  assert.equal(lv.status, 201, JSON.stringify(lv.body));
  assert.equal(lv.body.row.status, 'live');
  assert.equal((await get('?action=state')).body.status['/launch'].status, 'live', 'state returns live');
  tick();
  const so = await post('signoff', { page: '/open-item/Hire-Guide-FAQ-v2', approved: true });
  assert.equal(so.status, 201);
  assert.deepEqual({ ...so.body.row, id: 'x' }, { id: 'x', page: '/open-item/Hire-Guide-FAQ-v2', approved: true, author: 'person', created_at: new Date(NOW.getTime() + 1000).toISOString() });
  for (const body of [{ page: 'services', approved: true }, { page: '/services/repair', approved: 'yes' }, { page: '/services/repair' }, { approved: true }]) {
    assert.equal((await post('signoff', body)).status, 400, JSON.stringify(body));
  }
  await post('signoff', { page: '/About/', approved: false });
  const st = await get('?action=state');
  assert.equal(st.status, 200);
  assert.equal(st.body.ok, true);
  assert.deepEqual(st.body.status['/services/repair'], { page: '/Services/Repair', status: 'in_progress', author: 'person', created_at: NOW.toISOString() });
  assert.deepEqual(Object.keys(st.body.signoff).sort(), ['/about', '/open-item/Hire-Guide-FAQ-v2'], 'open-item keys kept as stored, page keys normalized');
  assert.equal(st.body.signoff['/about'].approved, false);
});

test('state: the latest status and sign-off per key, and open comment counts per page key', async () => {
  const { q, get, post, tick } = await setup();
  await post('status', { page: '/services/repair', status: 'draft' }); tick();
  await post('status', { page: '/services/repair', status: 'approved' }); tick();
  await post('status', { page: '/about', status: 'in_progress' }); tick();
  await post('signoff', { page: '/services/repair', approved: true }); tick();
  await post('signoff', { page: '/services/repair', approved: false }); tick();
  await post('comment', say('/services/repair', 'One')); tick();
  await post('comment', say('/services/repair', 'Two')); tick();
  await imported(q, '/services/repair', 'Gone', { resolved: true });
  const st = await get('?action=state');
  assert.deepEqual(Object.fromEntries(Object.entries(st.body.status).map(([k, v]: [string, any]) => [k, v.status])), { '/services/repair': 'approved', '/about': 'in_progress' });
  assert.equal(st.body.signoff['/services/repair'].approved, false);
  assert.deepEqual(st.body.counts, { '/services/repair': 2 }, 'open comments only');
  const direct = await reviewState(q);
  assert.deepEqual(JSON.parse(JSON.stringify(direct)), { status: st.body.status, signoff: st.body.signoff, counts: st.body.counts }, 'reviewState is what the route answers');
});

test('a comment on /About/ counts on the /about card', async () => {
  const { q, get, post } = await setup();
  await imported(q, '/About/', 'Imported on the old spelling');
  await post('comment', say('/About/', 'New on the old spelling'));
  await post('comment', say('/about', 'New on the card spelling'));
  const st = await get('?action=state');
  assert.deepEqual(st.body.counts, { '/about': 3 });
  for (const page of ['/about', '/About/', '/ABOUT']) {
    assert.equal((await get(`?page=${encodeURIComponent(page)}`)).body.comments.length, 3, page);
  }
  assert.equal((await openComments(q, '/about')).length, 3);
});

test('resolved and deleted comments are not returned', async () => {
  const { q, get, post } = await setup();
  await imported(q, '/services/repair', 'Resolved', { resolved: true });
  await imported(q, '/services/repair', 'Deleted', { deleted: true });
  const keep = await imported(q, '/services/repair', 'Open');
  const mine = (await post('comment', say('/services/repair', 'Mine, then deleted'))).body.comment.id;
  await post('delete', { id: mine });
  const done = (await post('comment', say('/services/repair', 'Resolved later'))).body.comment.id;
  await post('resolve', { id: done });
  assert.deepEqual((await get('?page=/services/repair')).body.comments.map((c: any) => c.id), [keep]);
  assert.deepEqual((await get()).body.comments.map((c: any) => c.id), [keep]);
  assert.deepEqual((await get('?action=state')).body.counts, { '/services/repair': 1 });
  assert.deepEqual((await openComments(q)).map(c => c.id), [keep]);
  assert.equal((await openComments(q, '/services/repair', 'person@sample.test'))[0]!.mine, false, 'an imported comment is never mine');
});

test('the 31st write in a minute is 429, and the next minute writes again', async () => {
  const { post, tick } = await setup();
  for (let i = 1; i <= 30; i++) assert.equal((await post('status', { page: '/services/repair', status: 'draft' })).status, 201, `write ${i}`);
  const r = await post('comment', say('/services/repair', 'One too many'));
  assert.deepEqual([r.status, r.body.ok], [429, false]);
  assert.equal((await post('status', { page: '/services/repair', status: 'draft' })).status, 429);
  tick(60_000);
  assert.equal((await post('comment', say('/services/repair', 'Next minute'))).status, 201);
});

test('latest status wins, ties broken by id, and both readers agree', async () => {
  const { q, get } = await setup();
  const at = '2026-10-21T16:00:00.123Z';
  const low = '00000000-0000-4000-8000-000000000001', high = '00000000-0000-4000-8000-000000000002';
  // The higher id is inserted first, so insertion order cannot be what decides.
  await q(`INSERT INTO a_review_status (id, page, status, author, created_at) VALUES ($1::uuid, '/services/repair', 'approved', 'sam', $2::timestamptz)`, [high, at]);
  await q(`INSERT INTO a_review_status (id, page, status, author, created_at) VALUES ($1::uuid, '/Services/Repair/', 'draft', 'sam', $2::timestamptz)`, [low, at]);
  await q(`INSERT INTO a_review_signoff (id, page, approved, author, created_at) VALUES ($1::uuid, '/services/repair', true, 'sam', $2::timestamptz)`, [high, at]);
  await q(`INSERT INTO a_review_signoff (id, page, approved, author, created_at) VALUES ($1::uuid, '/services/repair', false, 'sam', $2::timestamptz)`, [low, at]);
  const route = (await get('?action=state')).body;
  const direct = await reviewState(q);
  assert.equal(route.status['/services/repair'].status, 'approved', 'the higher id wins the tie');
  assert.equal(direct.status['/services/repair']!.status, 'approved');
  assert.equal(route.signoff['/services/repair'].approved, true);
  assert.equal(direct.signoff['/services/repair']!.approved, true);
  // A later row beats a higher id.
  await q(`INSERT INTO a_review_status (id, page, status, author, created_at) VALUES ($1::uuid, '/services/repair', 'in_progress', 'sam', '2026-10-21T16:00:00.124Z')`, ['00000000-0000-4000-8000-000000000000']);
  assert.equal((await reviewState(q)).status['/services/repair']!.status, 'in_progress');
});

test('a write from another site is 403 and writes nothing; other methods are 405', async () => {
  const { post, call, count } = await setup();
  assert.equal((await post('comment', say('/services/repair', 'Hi'), { origin: 'https://evil.test' })).status, 403);
  assert.equal((await post('status', { page: '/services/repair', status: 'draft' }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post('signoff', { page: '/services/repair', approved: true }, { origin: 'null' })).status, 403);
  for (const t of REVIEW_TABLES) assert.equal(await count(t), 0, t);
  assert.equal((await call('PUT', '?action=comment', say('/services/repair', 'Hi'))).status, 405);
  assert.equal((await post('nope', {})).status, 400, 'an unknown action is 400');
});

test('before the migration the route answers 503, never a 500', async () => {
  const { q, get, post } = await setup();
  for (const t of ['a_review_files', 'a_review_comments', 'a_review_status', 'a_review_signoff']) await q(`DROP TABLE ${t}`);
  for (const r of [await get(), await get('?page=/services/repair'), await get('?action=state'), await get('?file=00000000-0000-4000-8000-000000000000'),
    await post('comment', say('/services/repair', 'Hi')), await post('resolve', { id: '00000000-0000-4000-8000-000000000000' }),
    await post('delete', { id: '00000000-0000-4000-8000-000000000000' }),
    await post('status', { page: '/services/repair', status: 'draft' }), await post('signoff', { page: '/services/repair', approved: true })]) {
    assert.deepEqual([r.status, r.body.ok], [503, false]);
    assert.match(r.body.message, /needs the database migration/);
  }
});

// ---------- The review queue, and comments on the review site ----------

const REVIEW_SITE = { ANALYTICS_REVIEW_SITE: '1' };
const asReview = (env: Env, over: Partial<Env> = {}): Env => ({ ...env, ...REVIEW_SITE, ...over });

test('a comment posted on the review deploy is marked on_review and only the review overlay sees it', async () => {
  const { env, cookie, q } = await setup();
  const review = asReview(env);
  const send = (e: Env, query: string, body?: unknown) => reviewRoute(new Request(`${SITE}/admin/api/review${query}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { origin: SITE, cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), e);
  assert.equal((await send(review, '?action=comment', say('/new-guide', 'On the review site'))).status, 201);
  assert.equal((await send(env, '?action=comment', say('/new-guide', 'On the live site'))).status, 201);
  const stored = await q(`SELECT body, on_review FROM a_review_comments ORDER BY body`);
  assert.deepEqual(stored.map(r => [r.body, r.on_review]), [['On the live site', false], ['On the review site', true]]);
  const onReview = await (await send(review, '?page=/new-guide')).json() as any;
  assert.deepEqual(onReview.comments.map((c: any) => c.body), ['On the review site']);
  const onLive = await (await send(env, '?page=/new-guide')).json() as any;
  assert.deepEqual(onLive.comments.map((c: any) => c.body), ['On the live site']);
  const all = await (await send(env, '')).json() as any;
  assert.deepEqual(all.comments.map((c: any) => [c.body, c.onReview]).sort(), [['On the live site', false], ['On the review site', true]]);
});

test('queue, unqueue and approve through the route', async () => {
  const { env, get } = await setup();
  const env2 = { ...env, ANALYTICS_REVIEW_URL: 'https://review.sample.test' } as Env;
  const cookie = await signIn(env2);
  const call = async (method: string, query: string, body?: unknown) => {
    const res = await reviewRoute(new Request(`${SITE}/admin/api/review${query}`, { method, headers: { origin: SITE, cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env2);
    return { status: res.status, body: await res.json() as any };
  };
  const added = await call('POST', '?action=queue', { path: '/new-guide', title: 'New guide', kind: 'new', branch: 'page/new-guide' });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.equal(added.body.row.path, '/new-guide');
  assert.equal(added.body.row.state, 'waiting');
  const listed = await call('GET', '?action=queue');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.rows.map((r: any) => r.path), ['/new-guide']);
  assert.equal(listed.body.reviewUrl, 'https://review.sample.test');
  assert.equal(listed.body.site.sha, null);
  assert.equal((await get('?action=queue')).body.reviewUrl, null, 'no review address set');
  assert.equal((await call('POST', '?action=queue', { path: 'https://other.sample.test/x', title: 'T', kind: 'new', branch: 'page/x' })).status, 400);
  const approved = await call('POST', '?action=approve', { path: '/New-Guide/', approved: true });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.row.approved, true);
  assert.equal((await call('POST', '?action=approve', { path: '/new-guide', approved: 'yes' })).status, 400);
  const gone = await call('POST', '?action=unqueue', { path: '/new-guide' });
  assert.deepEqual([gone.status, gone.body], [200, { ok: true, removed: true }]);
  assert.deepEqual((await call('GET', '?action=queue')).body.rows, []);
  assert.equal((await call('POST', '?action=approve', { path: '/new-guide', approved: true })).status, 404);
  assert.equal((await call('POST', '?action=unqueue', { path: '/new-guide' })).status, 404);
});

test('queue actions need a session and the same origin', async () => {
  const { env, post } = await setup();
  const anon = async (method: string, query: string, body?: unknown) => {
    const res = await reviewRoute(new Request(`${SITE}/admin/api/review${query}`, { method, headers: { origin: SITE, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return res.status;
  };
  const page = { path: '/new-guide', title: 'New guide', kind: 'new', branch: 'page/new-guide' };
  assert.equal(await anon('GET', '?action=queue'), 401);
  assert.equal(await anon('POST', '?action=queue', page), 401);
  assert.equal(await anon('POST', '?action=unqueue', { path: '/new-guide' }), 401);
  assert.equal(await anon('POST', '?action=approve', { path: '/new-guide', approved: true }), 401);
  assert.equal((await post('queue', page, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await post('approve', { path: '/new-guide', approved: true }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal(Number((await env.db!(`SELECT count(*)::int AS n FROM a_review_queue`))[0]!.n), 0, 'nothing was stored');
});

test('review/site answers only on the review deploy', async () => {
  const { env } = await setup();
  const ask = (e: Env) => handle(new Request(`${SITE}/admin/api/review/site`), e);
  const plain = await ask(env);
  assert.deepEqual([plain.status, await plain.json()], [404, { ok: false, message: 'No such route.' }]);
  const res = await ask(asReview(env, { VERCEL_GIT_COMMIT_SHA: 'abc123' }));
  assert.deepEqual([res.status, await res.json()], [200, { ok: true, sha: 'abc123' }]);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

// ---------- Handoff: from the live dashboard to the review site, signed in ----------

const REVIEW_URL = 'https://review.sample.test';
const KEY_RE = /^a_review_key=([A-Za-z0-9_-]+); Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200$/;
const KEY_CLEAR = 'a_review_key=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
const keyIn = (res: Response) => res.headers.getSetCookie().find(c => c.startsWith(`${KEY_COOKIE}=`));

async function handoffSetup() {
  const s = await setup();
  const live: Env = { ...s.env, ANALYTICS_REVIEW_URL: REVIEW_URL };
  const review = asReview(s.env);
  const mint = async (page: unknown = '/new-guide', env: Env = live, h: Record<string, string> = {}) => {
    const res = await reviewRoute(new Request(`${SITE}/admin/api/review?action=handoff`, {
      method: 'POST', headers: { origin: SITE, cookie: s.cookie, 'content-type': 'application/json', ...h }, body: JSON.stringify({ page }) }), env);
    return { status: res.status, body: await res.json() as any };
  };
  const open = (url: string, env: Env = review) => handle(new Request(url), env);
  const tokens = async () => Number((await s.q(`SELECT count(*)::int AS n FROM a_tokens`))[0]!.n);
  return { ...s, live, review, mint, open, tokens };
}

test('handoff mints a link to the review site', async () => {
  const { mint, q, env, tokens } = await handoffSetup();
  const before = await tokens();
  const r = await mint('/new-guide');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.ok(r.body.url.startsWith(`${REVIEW_URL}/admin/api/handoff?token=`), r.body.url);
  assert.ok(r.body.url.endsWith('&next=%2Fnew-guide'), r.body.url);
  const token = new URL(r.body.url).searchParams.get('token')!;
  assert.match(token, /^[A-Za-z0-9_-]{40,}$/);
  const row = (await q(`SELECT hash, email, expires_at, used_at FROM a_tokens WHERE hash = $1::text`, [keyedHash(env, 'handoff', token)]))[0];
  assert.ok(row, 'stored as a keyed hash under its own label');
  assert.equal(row!.email, 'person@sample.test');
  assert.equal(new Date(String(row!.expires_at)).getTime(), NOW.getTime() + HANDOFF_MINUTES * 60_000);
  assert.equal(HANDOFF_MINUTES, 2);
  assert.ok((await q(`SELECT t::text AS s FROM a_tokens t`)).every(x => !String(x.s).includes(token)), 'the raw token is not stored');
  assert.equal(await tokens(), before + 1);

  // The address with a trailing slash or a path still gives one link at the root.
  const slash = await mint('/new-guide', { ...env, ANALYTICS_REVIEW_URL: ' https://review.sample.test/ ' });
  assert.ok(slash.body.url.startsWith(`${REVIEW_URL}/admin/api/handoff?token=`), slash.body.url);
  // A page given as a full address or with a query becomes its path on this site.
  for (const [page, next] of [['https://evil.sample.test/steal', '%2Fsteal'], ['//evil.sample.test/x', '%2Fx'], ['/Guides/New/?x=1#y', '%2FGuides%2FNew']]) {
    const m = await mint(page);
    assert.equal(m.status, 200, page);
    assert.ok(m.body.url.startsWith(`${REVIEW_URL}/admin/api/handoff?token=`), m.body.url);
    assert.ok(m.body.url.endsWith(`&next=${next}`), `${page}: ${m.body.url}`);
  }
});

test('handoff minting refuses without a usable review address, a page, a session or the same origin', async () => {
  const { mint, env, tokens } = await handoffSetup();
  const before = await tokens();
  const none = await mint('/new-guide', env);
  assert.deepEqual([none.status, none.body], [409, { ok: false, message: 'No review site is set for this site.' }]);
  for (const bad of ['', '   ', 'http://review.sample.test', 'review.sample.test', 'javascript:alert(1)', 'https://person:pw@review.sample.test', 'ftp://review.sample.test', '//review.sample.test', 'https://']) {
    const r = await mint('/new-guide', { ...env, ANALYTICS_REVIEW_URL: bad });
    assert.equal(r.status, 409, `${JSON.stringify(bad)}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.ok, false);
  }
  for (const page of ['', 'mailto:person@sample.test', 42, null, '/logo.png']) {
    assert.equal((await mint(page)).status, 400, JSON.stringify(page));
  }
  assert.equal((await mint('/new-guide', undefined, { origin: 'https://evil.sample.test' })).status, 403);
  const anon = await reviewRoute(new Request(`${SITE}/admin/api/review?action=handoff`, { method: 'POST', headers: { origin: SITE, 'content-type': 'application/json' }, body: '{"page":"/new-guide"}' }), { ...env, ANALYTICS_REVIEW_URL: REVIEW_URL });
  assert.equal(anon.status, 401);
  assert.equal(await tokens(), before, 'no token was stored by any refusal');
});

test('handoff signs in once on the review deploy', async () => {
  const { mint, open, review, q } = await handoffSetup();
  const { body } = await mint('/new-guide');
  const res = await open(body.url);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/new-guide?_4sa_review=1');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  const cookies = res.headers.getSetCookie();
  assert.equal(cookies.length, 3, JSON.stringify(cookies));
  assert.match(cookies[0]!, /^a_session=[A-Za-z0-9_-]+; Path=\/admin; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/);
  assert.equal(cookies[1], 'a_review=1; Path=/; Secure; SameSite=Lax; Max-Age=2592000');
  const key = KEY_RE.exec(cookies[2]!);
  assert.ok(key, cookies[2]);
  assert.equal(key![1], reviewKey(review, 0), 'generation 0 with no a_review_site row');
  // The session it started is a real one on the review site.
  const session = cookies[0]!.split(';')[0]!;
  const who = await me(new Request(`${SITE}/admin/api/me`, { headers: { cookie: session } }), review);
  assert.equal((await who.json() as any).email, 'person@sample.test');
  assert.ok((await q(`SELECT last_sign_in FROM a_people WHERE email = 'person@sample.test'`))[0]!.last_sign_in);

  const again = await open(body.url);
  assert.equal(again.status, 303);
  assert.equal(again.headers.get('location'), '/admin/?signin=expired&next=%2Fnew-guide');
  assert.deepEqual(again.headers.getSetCookie(), [], 'a used link sets no cookie');
});

test('two clicks on one handoff link at once sign in once', async () => {
  const { mint, open, q } = await handoffSetup();
  const { body } = await mint('/new-guide');
  const sessions = async () => Number((await q(`SELECT count(*)::int AS n FROM a_sessions`))[0]!.n);
  const before = await sessions();
  const both = await Promise.all([open(body.url), open(body.url)]);
  assert.deepEqual(both.map(r => r.headers.get('location')).sort(), ['/admin/?signin=expired&next=%2Fnew-guide', '/new-guide?_4sa_review=1']);
  assert.equal(await sessions(), before + 1);
});

test('handoff refuses an old token, a plain deploy and a removed person', async () => {
  const { mint, open, clock, review, env, live } = await handoffSetup();

  const old = await mint('/new-guide');
  clock.now = new Date(NOW.getTime() + HANDOFF_MINUTES * 60_000 + 1000);
  const late = await open(old.body.url);
  assert.deepEqual([late.headers.get('location'), late.headers.getSetCookie()], ['/admin/?signin=expired&next=%2Fnew-guide', []], 'older than 2 minutes');
  clock.now = new Date(NOW);

  const t = await mint('/new-guide');
  for (const plain of [env, live, { ...env, ANALYTICS_REVIEW_SITE: 'true' }, { ...env, ANALYTICS_REVIEW_SITE: '0' }]) {
    const res = await open(t.body.url, plain);
    assert.deepEqual([res.status, await res.json()], [404, { ok: false, message: 'No such route.' }]);
    assert.deepEqual(res.headers.getSetCookie(), [], 'a plain deploy sets no cookie');
  }
  assert.equal((await open(t.body.url)).headers.get('location'), '/new-guide?_4sa_review=1', 'the 404 did not use the token up');

  const gone = await mint('/new-guide');
  const removed = await open(gone.body.url, { ...review, ANALYTICS_ALLOWLIST: '@team.sample.test' });
  assert.deepEqual([removed.headers.get('location'), removed.headers.getSetCookie()], ['/admin/?signin=expired&next=%2Fnew-guide', []], 'taken off the allowlist after minting');

  for (const bad of ['', 'x'.repeat(101), 'not-a-real-token']) {
    const res = await open(`${REVIEW_URL}/admin/api/handoff?token=${bad}&next=%2Fnew-guide`);
    assert.equal(res.headers.get('location'), '/admin/?signin=expired&next=%2Fnew-guide', bad);
  }
  const post = await handle(new Request(`${REVIEW_URL}/admin/api/handoff?token=x`, { method: 'POST' }), review);
  assert.equal(post.status, 405);
});

test('a sign-in token is not a handoff token, and a handoff token is not a sign-in token', async () => {
  const { mint, open, review, env } = await handoffSetup();
  let link = '';
  await login(new Request(`${SITE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': '198.51.100.77' }, body: '{"email":"person@sample.test"}' }),
    { ...env, VERCEL_ENV: 'preview', log: m => { link = m.slice(m.indexOf('http')); } });
  const signinToken = new URL(link).searchParams.get('token')!;
  const asHandoff = await open(`${REVIEW_URL}/admin/api/handoff?token=${encodeURIComponent(signinToken)}&next=%2Fnew-guide`);
  assert.deepEqual([asHandoff.headers.get('location'), asHandoff.headers.getSetCookie()], ['/admin/?signin=expired&next=%2Fnew-guide', []]);
  assert.equal((await verify(new Request(link), env)).headers.get('location'), '/admin/', 'the sign-in token still signs in where it belongs');

  const h = await mint('/new-guide');
  const handoffToken = new URL(h.body.url).searchParams.get('token')!;
  for (const e of [env, review]) {
    const asSignin = await verify(new Request(`${SITE}/admin/api/verify?token=${encodeURIComponent(handoffToken)}`), e);
    assert.deepEqual([asSignin.headers.get('location'), asSignin.headers.getSetCookie()], ['/admin/?signin=expired', []]);
  }
  assert.equal((await open(h.body.url)).headers.get('location'), '/new-guide?_4sa_review=1', 'and still works as a handoff');
});

test('a handoff link never sends anyone off the site', async () => {
  const { mint, open } = await handoffSetup();
  const bad = ['//evil.sample.test', '/\\evil.sample.test', 'https://evil.sample.test', '%2F%2Fevil.sample.test', '/%2F%2Fevil.sample.test',
    '/%5Cevil.sample.test', '', 'javascript:alert(1)', '/\t/evil.sample.test', '/' + 'a'.repeat(300)];
  for (const next of bad) {
    const { body } = await mint('/new-guide');
    const u = new URL(body.url);
    u.searchParams.set('next', next);
    const res = await open(u.href);
    assert.equal(res.status, 303);
    const location = res.headers.get('location')!;
    assert.equal(location, '/?_4sa_review=1', JSON.stringify(next));
    assert.equal(new URL(location, REVIEW_URL).origin, REVIEW_URL);
  }
  const { body } = await mint('/new-guide');
  const noNext = new URL(body.url);
  noNext.searchParams.delete('next');
  assert.equal((await open(noNext.href)).headers.get('location'), '/?_4sa_review=1', 'no next goes home');
  const { body: b2 } = await mint('/new-guide');
  const withQuery = new URL(b2.url);
  withQuery.searchParams.set('next', '/guides/new?x=1#part');
  assert.equal((await open(withQuery.href)).headers.get('location'), '/guides/new?x=1&_4sa_review=1#part', 'a query and fragment are kept');
});

test('a handoff link with a dot-segment next lands on the review site', async () => {
  const { mint, open } = await handoffSetup();
  // Each of these parses to //evil.sample.test (or \\evil.sample.test) once its dot segments are resolved.
  const tricks = ['/.//evil.sample.test', '/a/..//evil.sample.test', '/%2e//evil.sample.test', '/./\\evil.sample.test', '/%2e%2e//evil.sample.test',
    '/..//evil.sample.test', '/a/./..//evil.sample.test', '/.\t//evil.sample.test', '/.\n//evil.sample.test', '/%2E//evil.sample.test?x=1#y'];
  for (const next of tricks) {
    const { body } = await mint('/new-guide');
    const u = new URL(body.url);
    u.searchParams.set('next', next);
    const res = await open(u.href);
    assert.equal(res.status, 303, JSON.stringify(next));
    const location = res.headers.get('location')!;
    assert.equal(new URL(location, REVIEW_URL).host, 'review.sample.test', `${JSON.stringify(next)} -> ${location}`);
    assert.ok(!location.startsWith('//') && !location.includes('\\'), `${JSON.stringify(next)} -> ${location}`);
    // A refused link keeps no such page either.
    u.searchParams.set('token', 'not-a-real-token');
    const refused = (await open(u.href)).headers.get('location')!;
    assert.equal(new URL(refused, REVIEW_URL).host, 'review.sample.test', refused);
    const kept = new URL(refused, REVIEW_URL).searchParams.get('next');
    assert.ok(kept === null || new URL(kept, REVIEW_URL).pathname.startsWith('/') && !new URL(kept, REVIEW_URL).pathname.startsWith('//'), `${JSON.stringify(next)} kept ${kept}`);
  }
});

test('the review key follows the session on GET /admin/api/review, on the review deploy only', async () => {
  const { review, env, cookie, clock, q } = await handoffSetup();
  const ask = (e: Env, c?: string, method = 'GET', body?: string) => reviewRoute(new Request(`${SITE}/admin/api/review?action=queue`, {
    method, headers: { origin: SITE, 'content-type': 'application/json', ...(c ? { cookie: c } : {}) }, body }), e);
  const ok = await ask(review, cookie);
  assert.equal(ok.status, 200);
  const key = KEY_RE.exec(keyIn(ok) || '');
  assert.ok(key, JSON.stringify(ok.headers.getSetCookie()));
  assert.equal(key![1], reviewKey(review, 0));
  const page = await reviewRoute(new Request(`${SITE}/admin/api/review?page=/new-guide`, { headers: { cookie } }), review);
  assert.ok(KEY_RE.test(keyIn(page) || ''), 'the overlay\'s page read renews it');

  // The key follows the generation the build engine keeps in a_review_site.
  await q(`INSERT INTO a_review_site (id, key_gen) VALUES (1, 4) ON CONFLICT (id) DO UPDATE SET key_gen = 4`);
  assert.equal(KEY_RE.exec(keyIn(await ask(review, cookie)) || '')![1], reviewKey(review, 4), 'a newer generation');

  for (const c of [undefined, 'a_session=forged-token-value']) {
    const out = await ask(review, c);
    assert.equal(out.status, 401);
    assert.deepEqual(out.headers.getSetCookie(), [KEY_CLEAR], String(c));
  }
  const removed = await ask({ ...review, ANALYTICS_ALLOWLIST: '@team.sample.test' }, cookie);
  assert.deepEqual([removed.status, removed.headers.getSetCookie()], [401, [KEY_CLEAR]]);
  clock.now = new Date(NOW.getTime() + 31 * 86_400_000);
  assert.deepEqual((await ask(review, cookie)).headers.getSetCookie(), [KEY_CLEAR], 'an ended session clears it');
  clock.now = new Date(NOW);

  assert.deepEqual((await ask(env, cookie)).headers.getSetCookie(), [], 'no key on a plain deploy');
  assert.deepEqual((await ask(env)).headers.getSetCookie(), [], 'and no clear');
});

test('the board read and the per-pull-request approval', async () => {
  const { env, cookie, q } = await handoffSetup();
  const snap = (pr: number, over: Partial<PrSnapshot> = {}): PrSnapshot => ({ pr, title: `Pull ${pr}`, url: `https://example.test/pull/${pr}`, author: 'sam', draft: false, head: `head${pr}`, state: 'open',
    mergedAt: null, pages: [{ path: '/new-guide', kind: 'new' }], siteWide: false, inSrc: true, reason: null, ...over });
  await syncPrs(q, [snap(7)], NOW);
  const call = (qs: string, method = 'GET', body?: unknown, e: Env = { ...env, ANALYTICS_REVIEW_URL: REVIEW_URL }) => reviewRoute(new Request(`${SITE}/admin/api/review?${qs}`, {
    method, headers: { origin: SITE, cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), e);

  const board = await call('action=board');
  const b = await board.json() as any;
  assert.deepEqual([board.status, b.ok, b.reviewUrl], [200, true, REVIEW_URL]);
  assert.equal(b.cards.length, 1);
  assert.deepEqual([b.cards[0].pr, b.cards[0].pages[0].path, b.cards[0].pages[0].approved], [7, '/new-guide', false]);
  assert.equal(b.site.keyGen, 0);
  assert.equal(((await (await call('action=board', 'GET', undefined, env)).json()) as any).reviewUrl, null, 'null with no review address');

  const yes = await call('action=approve', 'POST', { pr: 7, path: '/new-guide', approved: true });
  const y = await yes.json() as any;
  assert.deepEqual([yes.status, y.ok, y.page.path, y.page.approved, y.page.approvedBy], [200, true, '/new-guide', true, 'person']);
  assert.equal((await q(`SELECT approved_head FROM a_review_queue WHERE pr = 7 AND path = '/new-guide'`))[0]!.approved_head, 'head7', 'kept with the head commit');
  assert.equal(((await (await call('action=board')).json()) as any).cards[0].pages[0].approved, true);
  assert.equal(((await (await call('action=approve', 'POST', { pr: 7, path: '/new-guide', approved: false })).json()) as any).page.approved, false);

  for (const bad of [{ pr: 8, path: '/new-guide', approved: true }, { pr: 7, path: '/nope', approved: true }, { pr: '7', path: '/new-guide', approved: true }]) {
    assert.equal((await call('action=approve', 'POST', bad)).status, 404, JSON.stringify(bad));
  }
  assert.equal((await call('action=approve', 'POST', { pr: 7, path: '/new-guide', approved: 'yes' })).status, 400);
  assert.equal((await call('action=approve', 'POST', { path: '/nowhere', approved: true })).status, 404, 'without pr it is the queue row of a page with no pull request');
});

test('the catch-all reaches the review route', async () => {
  const { env, cookie } = await setup();
  const res = await handle(new Request(`${SITE}/admin/api/review?page=/services/repair`, { headers: { cookie } }), env);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true, comments: [] }]);
  assert.equal((await handle(new Request(`${SITE}/admin/api/review`), env)).status, 401);
});

test('a refused handoff sends the person to sign in and keeps the page', async () => {
  const { open, review, mint } = await handoffSetup();
  const refused = async (url: string, env: Env = review) => { const res = await open(url, env); assert.equal(res.status, 303); assert.deepEqual(res.headers.getSetCookie(), []); return res.headers.get('location'); };
  const link = (token: string, next: string | null) => `${REVIEW_URL}/admin/api/handoff?token=${token}${next === null ? '' : `&next=${encodeURIComponent(next)}`}`;

  assert.equal(await refused(link('not-a-real-token', '/new-guide')), '/admin/?signin=expired&next=%2Fnew-guide', 'a page is kept');
  assert.equal(await refused(link('not-a-real-token', '/guides/new?x=1#part')), '/admin/?signin=expired&next=%2Fguides%2Fnew%3Fx%3D1%23part', 'with its query and fragment, encoded');
  const used = await mint('/new-guide');
  assert.equal((await open(used.body.url)).status, 303);
  assert.equal(await refused(used.body.url), '/admin/?signin=expired&next=%2Fnew-guide', 'a used link keeps the page too');

  // Nothing safe to keep: no next parameter at all.
  for (const bad of [null, '', '/', '//evil.sample.test', '/\\evil.sample.test', 'https://evil.sample.test', '%2F%2Fevil.sample.test', '/' + 'a'.repeat(300)]) {
    assert.equal(await refused(link('not-a-real-token', bad)), '/admin/?signin=expired', JSON.stringify(bad));
  }
  // A sign-in link that is refused still goes to the card without a page.
  const verifyRefused = await verify(new Request(`${SITE}/admin/api/verify?token=not-a-real-token&next=%2Fnew-guide`), review);
  assert.equal(verifyRefused.headers.get('location'), '/admin/?signin=expired');
});

test('handoff with changes carries _4sa_changes=1 in next', async () => {
  const { live, cookie, open, review } = await handoffSetup();
  const post = (body: unknown) => reviewRoute(new Request(`${SITE}/admin/api/review?action=handoff`, {
    method: 'POST', headers: { origin: SITE, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }), live);
  const res = await post({ page: '/about', changes: true });
  const url = ((await res.json()) as any).url as string;
  assert.equal(new URL(url).searchParams.get('next'), '/about?_4sa_changes=1');
  const landed = await open(url, review);
  assert.equal(landed.headers.get('location'), '/about?_4sa_changes=1&_4sa_review=1');
});

test('handoff without changes, or with changes not true, is unchanged', async () => {
  const { live, cookie } = await handoffSetup();
  for (const body of [{ page: '/about' }, { page: '/about', changes: false }, { page: '/about', changes: 'yes' }]) {
    const res = await reviewRoute(new Request(`${SITE}/admin/api/review?action=handoff`, {
      method: 'POST', headers: { origin: SITE, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }), live);
    assert.equal(new URL(((await res.json()) as any).url).searchParams.get('next'), '/about', JSON.stringify(body));
  }
});
