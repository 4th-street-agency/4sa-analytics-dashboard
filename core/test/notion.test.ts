// Push to Notion and read back (Workstream 2, Task 2.5). Notion is never called: env.fetch answers as Notion's API does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moduleStatus } from '../server/keys.ts';
import { inspect, markdownToBlocks, NOTION_API, PUBLISHED_VALUES, push, watchJob } from '../server/notion.ts';
import { suggestions } from '../server/gaps.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

const TOKEN = 'notion-token-value';
const DB = '0123456789abcdef0123456789abcdef';
const DB_DASHED = '01234567-89ab-cdef-0123-456789abcdef';
const rt = (s: string) => [{ type: 'text', plain_text: s, text: { content: s } }];

interface Fake { calls: Array<{ method: string; path: string; body: any; auth: string; version: string }>; databases: Record<string, any>; pages: Record<string, any>; fail?: { path: RegExp; status: number; code: string; message: string } }
function fakeNotion(over: Partial<Fake> = {}): Fake & { fetch: typeof fetch } {
  const f: Fake = {
    calls: [],
    databases: {
      [DB_DASHED]: { object: 'database', id: DB_DASHED, url: `https://www.notion.so/${DB}`, title: rt('Content calendar'), properties: {
        Name: { id: 'title', name: 'Name', type: 'title', title: {} },
        Tags: { id: 't', name: 'Tags', type: 'multi_select', multi_select: { options: [] } },
        Stage: { id: 's', name: 'Stage', type: 'status', status: { options: [{ name: 'Not started' }, { name: 'In progress' }, { name: 'Published' }] } },
        Created: { id: 'c', name: 'Created', type: 'created_time', created_time: {} },
        'Publish date': { id: 'd', name: 'Publish date', type: 'date', date: {} },
        'Live URL': { id: 'u', name: 'Live URL', type: 'url', url: {} },
        Owner: { id: 'o', name: 'Owner', type: 'people', people: {} }
      } },
      'ffffffff-0000-4000-8000-000000000001': { object: 'database', id: 'ffffffff-0000-4000-8000-000000000001', url: 'https://www.notion.so/x', title: rt('Ideas'), properties: {
        Title: { id: 'title', name: 'Title', type: 'title', title: {} },
        Status: { id: 's', name: 'Status', type: 'select', select: { options: [{ name: 'Draft' }, { name: 'Done' }] } },
        Due: { id: 'd', name: 'Due', type: 'date', date: {} },
        Link: { id: 'l', name: 'Link', type: 'url', url: {} }
      } }
    },
    pages: {},
    ...over
  };
  let n = 0;
  const fetchFn = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const h = new Headers(init.headers);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    const path = url.pathname.replace(/^\/v1/, ''), method = (init.method || 'GET').toUpperCase();
    f.calls.push({ method, path, body, auth: h.get('authorization') || '', version: h.get('notion-version') || '' });
    const ans = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (url.origin + '/v1' !== NOTION_API) return ans(404, {});
    if (f.fail && f.fail.path.test(path)) return ans(f.fail.status, { object: 'error', status: f.fail.status, code: f.fail.code, message: f.fail.message });
    if (h.get('authorization') !== `Bearer ${TOKEN}`) return ans(401, { object: 'error', status: 401, code: 'unauthorized', message: 'API token is invalid.' });
    let m: RegExpExecArray | null;
    if (method === 'POST' && path === '/search') return ans(200, { object: 'list', results: Object.values(f.databases), has_more: false });
    if (method === 'GET' && (m = /^\/databases\/([^/]+)$/.exec(path))) {
      const db = f.databases[m[1]!];
      return db ? ans(200, db) : ans(404, { object: 'error', status: 404, code: 'object_not_found', message: `Could not find database with ID: ${m[1]}. Make sure the relevant pages and databases are shared with your integration.` });
    }
    if (method === 'POST' && path === '/pages') {
      const id = `aaaaaaaa-0000-4000-8000-${String(++n).padStart(12, '0')}`;
      f.pages[id] = { object: 'page', id, url: `https://www.notion.so/${id.replace(/-/g, '')}`, properties: {}, created: body };
      return ans(200, f.pages[id]);
    }
    if (method === 'PATCH' && /^\/blocks\/[^/]+\/children$/.test(path)) return ans(200, { object: 'list', results: [] });
    if (method === 'GET' && (m = /^\/pages\/([^/]+)$/.exec(path))) {
      const p = f.pages[m[1]!];
      return p ? ans(200, p) : ans(404, { object: 'error', status: 404, code: 'object_not_found', message: 'Could not find page.' });
    }
    return ans(400, { object: 'error', status: 400, code: 'invalid_request_url', message: 'Invalid request URL.' });
  }) as typeof fetch;
  return Object.assign(f, { fetch: fetchFn });
}

const call = (env: Env, cookie: string) => async (method: string, path: string, body?: unknown) => {
  const h: Record<string, string> = { cookie, origin: SITE };
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await suggestions(new Request(`${SITE}/admin/api/${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { status: res.status, body: await res.json() as any };
};
const sitemap = (async () => new Response('<urlset></urlset>', { status: 200 })) as unknown as typeof fetch;
/** env.fetch for both Notion and the site's sitemap (the brief reads it). */
const both = (n: { fetch: typeof fetch }): typeof fetch => (async (input: RequestInfo | URL, init?: RequestInit) =>
  String(input instanceof Request ? input.url : input).startsWith(NOTION_API) ? n.fetch(input, init) : sitemap(input, init)) as typeof fetch;

test('the published values are the Search Dashboard\'s', () => {
  assert.deepEqual(PUBLISHED_VALUES, ['published', 'live', 'complete', 'completed', 'done', 'shipped']);
});

test('inspect maps title, status, date and URL properties by type', async () => {
  const n = fakeNotion();
  const env = makeEnv(async () => [], { NOTION_TOKEN: TOKEN, fetch: n.fetch });
  const a = await inspect(env, `https://www.notion.so/team/Content-calendar-${DB}?v=1234`);
  assert.deepEqual(a, { id: DB_DASHED, title: 'Content calendar', titleProp: 'Name', statusProp: 'Stage', dateProp: 'Publish date', urlProp: 'Live URL' });
  assert.equal(n.calls[0]!.path, `/databases/${DB_DASHED}`);
  assert.equal(n.calls[0]!.version, '2022-06-28');
  const b = await inspect(env, 'ffffffff-0000-4000-8000-000000000001');
  assert.deepEqual(b, { id: 'ffffffff-0000-4000-8000-000000000001', title: 'Ideas', titleProp: 'Title', statusProp: 'Status', dateProp: 'Due', urlProp: 'Link' });
  await assert.rejects(inspect(env, 'not a database'), /link to the database/);
});

test('push writes the brief as blocks and links the gap', async () => {
  const { q } = await newDb();
  const n = fakeNotion();
  const env = makeEnv(q, { NOTION_TOKEN: TOKEN, fetch: both(n) });
  const c = call(env, await signIn(env));
  const listed = await c('GET', 'content/suggestions?notion=1');
  assert.deepEqual([listed.status, listed.body.configured, listed.body.databases.map((d: any) => d.title)], [200, true, ['Content calendar', 'Ideas']]);
  const notPicked = await c('POST', 'content/suggestions?id=1&action=push');
  assert.equal(notPicked.status, 404, 'no such suggestion yet');
  const pick = await c('PUT', 'content/suggestions?notion=1', { database: DB });
  assert.equal(pick.status, 200);
  assert.deepEqual([pick.body.notion.database, pick.body.notion.databaseId], ['Content calendar', DB_DASHED]);
  const row = (await q(`SELECT database_id, database_title, title_prop, status_prop, date_prop, url_prop, error FROM a_notion`))[0]!;
  assert.deepEqual(row, { database_id: DB_DASHED, database_title: 'Content calendar', title_prop: 'Name', status_prop: 'Stage', date_prop: 'Publish date', url_prop: 'Live URL', error: null });
  const g = (await c('POST', 'content/suggestions', { title: 'A guide to widget sizes', path: '/guides/widget-sizes', summary: 'Buyers ask which size fits their room.' })).body.gap;
  await c('PUT', `content/suggestions?id=${g.id}`, { target_date: '2026-11-12' });
  const pushed = await c('POST', `content/suggestions?id=${g.id}&action=push`);
  assert.equal(pushed.status, 200, JSON.stringify(pushed.body));
  const created = n.calls.find(x => x.method === 'POST' && x.path === '/pages')!;
  assert.deepEqual(created.body.parent, { database_id: DB_DASHED });
  assert.equal(created.body.properties.Name.title[0].text.content, 'A guide to widget sizes');
  assert.deepEqual(created.body.properties['Publish date'], { date: { start: '2026-11-12' } });
  assert.equal(created.body.properties.Stage, undefined, 'the status is left to the database default');
  const blocks = created.body.children as any[];
  assert.ok(blocks.length > 5 && blocks.length <= 100);
  const headings = blocks.filter(b => b.type === 'heading_2').map(b => b[b.type].rich_text[0].text.content);
  assert.deepEqual(headings, ['1. Goal', '2. Who ranks or is cited now', '3. What the answers and results say', '4. Brands named', '5. The page to build', '6. Facts to use', '7. Done means']);
  const long = markdownToBlocks('y'.repeat(4500))[0] as any;
  assert.deepEqual(long.paragraph.rich_text.map((t: any) => t.text.content.length), [2000, 2000, 500], 'rich text is split at 2,000 characters');
  const pageId = Object.keys(n.pages)[0]!;
  assert.deepEqual([pushed.body.pageId, pushed.body.gap.notionPageId, pushed.body.url], [pageId, pageId, n.pages[pageId].url]);
  assert.equal((await q(`SELECT notion_page_id FROM a_gaps WHERE id = $1`, [g.id]))[0]!.notion_page_id, pageId);
  const again = await c('POST', `content/suggestions?id=${g.id}&action=push`);
  assert.equal(again.status, 409, 'pushed once');
  // A brief longer than 100 blocks goes in batches of 100.
  const many = markdownToBlocks(Array.from({ length: 230 }, (_, i) => `Paragraph ${i}.`).join('\n\n'));
  assert.equal(many.length, 230);
  const big = await push(q, env, (await c('POST', 'content/suggestions', { title: 'Another one' })).body.gap.id, SITE, '# Big\n\n' + Array.from({ length: 230 }, (_, i) => `Paragraph ${i}.`).join('\n\n'));
  assert.ok(big.ok);
  const appends = n.calls.filter(x => x.method === 'PATCH');
  assert.deepEqual(appends.map(a => a.body.children.length), [100, 31]);
});

test('an integration not shared with the database answers a plain error naming that', async () => {
  const { q } = await newDb();
  const n = fakeNotion();
  const env = makeEnv(q, { NOTION_TOKEN: TOKEN, fetch: both(n) });
  const c = call(env, await signIn(env));
  const r = await c('PUT', 'content/suggestions?notion=1', { database: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' });
  assert.equal(r.status, 502);
  assert.match(r.body.message, /integration cannot see that database/);
  assert.match(r.body.message, /Connections/);
  assert.doesNotMatch(r.body.message, new RegExp(TOKEN));
  const row = (await q(`SELECT database_id, error FROM a_notion`))[0]!;
  assert.equal(row.database_id, null);
  assert.match(String(row.error), /cannot see that database/);
  const mods = await moduleStatus(env, q);
  const notion = mods.find(m => m.key === 'notion')!;
  assert.deepEqual([notion.ok, /cannot see that database/.test(notion.detail)], [false, true], 'the Connections row shows it');
  // A wrong token says so, and never echoes it.
  const bad = makeEnv(q, { NOTION_TOKEN: 'wrong-token', fetch: both(n) });
  const b = await call(bad, await signIn(bad))('GET', 'content/suggestions?notion=1');
  assert.equal(b.status, 502);
  assert.match(b.body.message, /NOTION_TOKEN/);
  assert.doesNotMatch(JSON.stringify(b.body), /wrong-token/);
  // Without the key: nothing to list, and Push says what to add.
  const off = makeEnv(q, { fetch: both(n) });
  const oc = call(off, await signIn(off));
  const offList = (await oc('GET', 'content/suggestions?notion=1')).body;
  assert.deepEqual([offList.ok, offList.configured, offList.databases, offList.notion.configured], [true, false, [], false]);
  const g = (await oc('POST', 'content/suggestions', { title: 'Not pushed' })).body.gap;
  const p = await oc('POST', `content/suggestions?id=${g.id}&action=push`);
  assert.equal(p.status, 409);
  assert.match(p.body.message, /NOTION_TOKEN/);
});

test('a page set to Published in Notion moves the gap to published once', async () => {
  const { q } = await newDb();
  const n = fakeNotion();
  const clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, { NOTION_TOKEN: TOKEN, fetch: both(n) }, clock);
  const c = call(env, await signIn(env));
  await c('PUT', 'content/suggestions?notion=1', { database: DB });
  const ids: number[] = [];
  for (const t of ['Goes live', 'Still drafting', 'Done in a select']) {
    const g = (await c('POST', 'content/suggestions', { title: t })).body.gap;
    await c('POST', `content/suggestions?id=${g.id}&action=push`);
    ids.push(g.id);
  }
  const pageOf = async (id: number) => String((await q(`SELECT notion_page_id FROM a_gaps WHERE id = $1`, [id]))[0]!.notion_page_id);
  n.pages[await pageOf(ids[0]!)]!.properties = { Name: { type: 'title', title: rt('Goes live') }, Stage: { type: 'status', status: { name: 'Published' } }, 'Live URL': { type: 'url', url: 'https://sample.test/goes-live' } };
  n.pages[await pageOf(ids[1]!)]!.properties = { Stage: { type: 'status', status: { name: 'In progress' } } };
  n.pages[await pageOf(ids[2]!)]!.properties = { Stage: { type: 'select', select: { name: ' done ' } } };
  const run = () => watchJob.run({ q, env, request: new Request(`${SITE}/admin/api/cron`), deadline: Date.now() + 60_000 });
  clock.now = new Date(NOW.getTime() + 86_400_000);
  const r = await run();
  assert.match(r.note || '', /2 published/);
  const rows = await q(`SELECT id, status, published_at, measure_after, published_url FROM a_gaps ORDER BY id`);
  assert.deepEqual(rows.map(x => x.status), ['published', 'suggested', 'published']);
  assert.equal(new Date(rows[0]!.published_at as string).toISOString(), clock.now.toISOString());
  assert.equal(new Date(rows[0]!.measure_after as string).toISOString(), new Date(clock.now.getTime() + 31 * 86_400_000).toISOString());
  assert.equal(rows[0]!.published_url, 'https://sample.test/goes-live');
  clock.now = new Date(NOW.getTime() + 2 * 86_400_000);
  await run();
  const later = await q(`SELECT published_at FROM a_gaps WHERE id = $1`, [ids[0]]);
  assert.equal(new Date(later[0]!.published_at as string).toISOString(), new Date(NOW.getTime() + 86_400_000).toISOString(), 'moved once');
  const reads = n.calls.filter(x => x.method === 'GET' && x.path.startsWith('/pages/')).length;
  assert.equal(reads, 4, 'the second run reads only the one still in progress');
});

test('the read back is off without NOTION_TOKEN, and a failing token fails the run', async () => {
  const { q } = await newDb();
  assert.equal(watchJob.enabled(makeEnv(q)), false);
  const n = fakeNotion();
  const env = makeEnv(q, { NOTION_TOKEN: TOKEN, fetch: both(n) });
  const c = call(env, await signIn(env));
  await c('PUT', 'content/suggestions?notion=1', { database: DB });
  const g = (await c('POST', 'content/suggestions', { title: 'Pushed' })).body.gap;
  await c('POST', `content/suggestions?id=${g.id}&action=push`);
  const bad = makeEnv(q, { NOTION_TOKEN: 'revoked', fetch: both(n) });
  await assert.rejects(watchJob.run({ q, env: bad, request: new Request(`${SITE}/admin/api/cron`), deadline: Date.now() + 60_000 }), /NOTION_TOKEN/);
  assert.match(String((await q(`SELECT error FROM a_notion`))[0]!.error), /NOTION_TOKEN/);
});
