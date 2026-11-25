import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, canLookUp, keywordData, lastFailure, KEYWORD_TTL_DAYS, LOGIN_WRONG, LOOKUP_MAX, PHRASE_MAX, WORDS_MAX } from '../server/dataforseo.ts';
import { gscQueries, listTargets, pickSeeds, refreshPlan, refreshTargets, research, view } from '../server/keywords.ts';
import { groupTopics, topicsOf } from '../server/topics.ts';
import { moduleStatus } from '../server/keys.ts';
import { putBack, removedKeywords, removeKeywords } from '../server/removed.ts';
import { handle } from '../server/router.ts';
import { spent } from '../server/spend.ts';
import type { Env, Query } from '../server/shared.ts';
import { chicagoDay, makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

// ---------- A fake DataForSEO ----------
// script maps a path to the reply for it: a function of the request body, or a fixed reply. Every call is recorded.
type Reply = { status?: number; body: unknown };
interface Seen { path: string; auth: string | null; body: any }
const ok = (result: unknown): Reply => ({ body: { status_code: 20000, status_message: 'Ok.', tasks: [{ status_code: 20000, result }] } });
const volumeRow = (keyword: string, search_volume: number | null, cpc: number | null = 1.5) => ({ keyword, search_volume, cpc, competition: 'LOW', competition_index: 20 });

function fakeDfs(script: Record<string, Reply | ((body: any) => Reply)>, seen: Seen[]): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    assert.ok(u.startsWith('https://api.dataforseo.com/v3/'), 'every call goes to the DataForSEO base');
    const path = u.slice('https://api.dataforseo.com/v3'.length), body = JSON.parse(String(init?.body));
    seen.push({ path, auth: new Headers(init?.headers).get('authorization'), body });
    const s = script[path];
    const r = typeof s === 'function' ? s(body) : s || ok([]);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

async function setup(script: Record<string, Reply | ((body: any) => Reply)> = {}, over: Partial<Env> = {}) {
  const { q } = await newDb(), seen: Seen[] = [], clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, { DATAFORSEO_LOGIN: 'login@sample.test', DATAFORSEO_PASSWORD: 'pw-test-value', fetch: fakeDfs(script, seen), ...over }, clock);
  return { q, env, seen, clock };
}

const PATH = '/keywords_data/google_ads/search_volume/live';
// keywordData asks Labs keyword_overview (volume, difficulty and intent in one call), not Google Ads volume.
const OVERVIEW = '/dataforseo_labs/google/keyword_overview/live';
const overviewRow = (keyword: string, volume: number | null, difficulty: number | null = 40) => ({ keyword, keyword_info: { search_volume: volume, cpc: 1.5 }, keyword_properties: { keyword_difficulty: difficulty }, search_intent_info: { main_intent: 'commercial' } });
const overviewOk = (rows: unknown[]): Reply => ok([{ items_count: rows.length, items: rows }]);

test('DataForSEO: Basic auth from the two settings, to the v3 base, and nothing is sent without them', async () => {
  const { q, env, seen } = await setup({ [PATH]: ok([volumeRow('a b', 10)]) });
  const r = await call(q, env, PATH, [{ keywords: ['a b'] }]);
  assert.equal(r.ok, true);
  assert.equal(seen[0]!.auth, 'Basic ' + Buffer.from('login@sample.test:pw-test-value').toString('base64'));
  const none = await call(q, { ...env, DATAFORSEO_PASSWORD: undefined }, PATH, [{}]);
  assert.deepEqual(none, { ok: false, error: 'Add MONID_API_KEY in your hosting settings to turn this on.' });
  assert.equal(seen.length, 1, 'no call without the settings');
});

test('the 201st call in a month is refused before it is sent', async () => {
  const { q, env, seen } = await setup({ [PATH]: ok([]) });
  for (let i = 0; i < 200; i++) assert.equal((await call(q, env, PATH, [{ keywords: ['x'] }])).ok, true, `call ${i + 1}`);
  assert.equal(seen.length, 200);
  const r = await call(q, env, PATH, [{ keywords: ['x'] }]);
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.capped, true);
  assert.match(r.ok === false ? r.error : '', /^The monthly limit of 200 keyword lookups is reached\. They start again on the 1st\.$/);
  assert.equal(seen.length, 200, 'the 201st call never left');
  assert.equal((await spent(q, env, 'dataforseo')).units, 200);
  assert.equal(await lastFailure(q), null, 'reaching the cap is not a failure of the login');
});

test('the limit follows ANALYTICS_DATAFORSEO_MONTHLY_CALLS, and starts over on the 1st in the site time zone', async () => {
  const { q, env, seen, clock } = await setup({ [PATH]: ok([]) }, { ANALYTICS_DATAFORSEO_MONTHLY_CALLS: '3' });
  clock.now = new Date('2026-10-31T23:30:00-05:00');
  for (let i = 0; i < 3; i++) assert.equal((await call(q, env, PATH, [{}])).ok, true);
  assert.equal((await call(q, env, PATH, [{}])).ok, false);
  clock.now = new Date('2026-11-01T06:00:00Z'); // 1 AM on Nov 1 in Chicago
  assert.equal((await call(q, env, PATH, [{}])).ok, true, 'a new month');
  assert.equal(seen.length, 4);
});

test('a cached keyword under 30 days is not fetched again, an older one is', async () => {
  const { q, env, seen, clock } = await setup({ [OVERVIEW]: body => overviewOk(body[0].keywords.map((k: string) => overviewRow(k, 900, 22))) });
  await q(`INSERT INTO a_keywords (keyword, volume, difficulty, cpc, fetched_at) VALUES ('fresh one', 120, 30, 2.5, $1::timestamptz), ('old one', 50, 10, 1, $2::timestamptz)`,
    [new Date(NOW.getTime() - 29 * 86_400_000).toISOString(), new Date(NOW.getTime() - (KEYWORD_TTL_DAYS + 1) * 86_400_000).toISOString()]);
  const first = await keywordData(q, env, ['Fresh One', 'old one', 'new one']);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.body[0].keywords.sort(), ['new one', 'old one'], 'only the missing and the expired are asked for');
  assert.equal(first.rows.get('fresh one')!.volume, 120, 'the cached number is used as it was');
  assert.equal(first.rows.get('fresh one')!.difficulty, 30);
  assert.equal(first.rows.get('old one')!.volume, 900, 'the expired number is replaced');
  assert.equal(first.rows.get('new one')!.difficulty, 22, 'difficulty comes with the volume, from keyword_properties');
  assert.equal(first.rows.get('new one')!.intent, 'commercial');
  assert.equal(first.calls, 1);
  const again = await keywordData(q, env, ['fresh one', 'old one', 'new one']);
  assert.equal(seen.length, 1, 'now all three are cached');
  assert.equal(again.calls, 0);
  clock.now = new Date(NOW.getTime() + 31 * 86_400_000);
  await keywordData(q, env, ['new one']);
  assert.equal(seen.length, 2, 'after 30 days it is fetched again');
});

test('a keyword DataForSEO has no number for is cached as having none, not shown as zero', async () => {
  const { q, env, seen } = await setup({ [OVERVIEW]: overviewOk([overviewRow('known', 300, 35)]) });
  const r = await keywordData(q, env, ['known', 'unknown']);
  assert.equal(r.rows.get('known')!.volume, 300);
  assert.equal(r.rows.get('unknown')!.volume, null);
  await keywordData(q, env, ['unknown']);
  assert.equal(seen.length, 1);
});

test('a keyword row stored from Google Ads, with no difficulty, is read again once from Labs; one Labs had no number for is not', async () => {
  const { q, env, seen, clock } = await setup({ [OVERVIEW]: body => overviewOk(body[0].keywords.filter((k: string) => k !== 'niche').map((k: string) => overviewRow(k, 500, 31))) });
  clock.now = new Date('2026-11-20T12:00:00Z');
  await q(`INSERT INTO a_keywords (keyword, volume, difficulty, fetched_at) VALUES ('neon sign', 5400, NULL, '2026-11-05T12:00:00Z'), ('niche', NULL, NULL, '2026-11-05T12:00:00Z')`, []);
  const r = await keywordData(q, env, ['neon sign', 'niche']);
  assert.deepEqual(seen[0]!.body[0].keywords.sort(), ['neon sign', 'niche'], 'both old rows have no difficulty, so both are asked for');
  assert.equal(r.rows.get('neon sign')!.difficulty, 31);
  assert.equal(r.rows.get('niche')!.volume, null);
  await keywordData(q, env, ['neon sign', 'niche']);
  assert.equal(seen.length, 1, 'the row Labs had no number for is cached now, and not asked for again');
  assert.equal(seen[0]!.path, OVERVIEW);
  assert.deepEqual(Object.keys(seen[0]!.body[0]).sort(), ['keywords', 'language_code', 'location_code']);
});

test('an improve target names the page the site serves now: a redirect is followed, a page that cannot be read keeps its address', async () => {
  const seen: Seen[] = [], pages: string[] = [];
  const dfs = fakeDfs(SCRIPT, seen);
  const fetchBoth = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith('https://api.dataforseo.com/')) return dfs(url, init);
    pages.push(u);
    if (u === 'https://sample.test/repair') return new Response('', { status: 301, headers: { location: '/garage-door-repair/' } });
    if (u === 'https://sample.test/garage-door-repair/') return new Response('<html></html>', { status: 200 });
    if (u === 'https://sample.test/openers') return new Response('', { status: 404 });
    throw new Error('unreachable');
  }) as typeof fetch;
  const { q, env } = await setup(SCRIPT, { fetch: fetchBoth });
  await gsc(q, GSC_ROWS);
  await refreshTargets(q, env);
  const by = new Map((await listTargets(q, env)).map(t => [t.keyword, t]));
  assert.equal(by.get('garage door repair')!.page, 'https://sample.test/garage-door-repair/', 'the redirect target, not the old address');
  assert.equal(by.get('opener not working')!.page, 'https://sample.test/openers', 'a 404 keeps what Search Console said');
  assert.ok(pages.length >= 2 && pages.length <= 5, 'one read per page, not per keyword');
});

test('a 401 from DataForSEO is reported as the login being wrong, kept for the Connections row, and cleared by the next good call', async () => {
  let wrong = true;
  const { q, env } = await setup({ [PATH]: () => wrong ? { status: 401, body: { status_code: 40100, status_message: 'Authentication failed.' } } : ok([volumeRow('k', 5)]) });
  const r = await call(q, env, PATH, [{}]);
  assert.deepEqual(r, { ok: false, error: LOGIN_WRONG, login: true });
  assert.equal(LOGIN_WRONG, 'Keyword data did not accept the login. Check its settings in your hosting.');
  const row = (await q(`SELECT error, last_run_at FROM a_jobs WHERE id = 'dataforseo'`, []))[0]!;
  assert.equal(row.error, LOGIN_WRONG);
  assert.ok(row.last_run_at);
  const mod = (await moduleStatus(env, q)).find(m => m.key === 'dataforseo')!;
  assert.equal(mod.ok, false, 'the row is not green');
  assert.equal(mod.detail, LOGIN_WRONG);
  assert.doesNotMatch(JSON.stringify(mod), /pw-test-value/);
  assert.equal((await spent(q, env, 'dataforseo')).units, 1, 'a refused call was still sent');
  wrong = false;
  assert.equal((await call(q, env, PATH, [{}])).ok, true);
  assert.equal(await lastFailure(q), null, 'a good call clears it');
  assert.equal((await moduleStatus(env, q)).find(m => m.key === 'dataforseo')!.ok, true);
});

test('a keyword lookup that fails gives the reason and the cached rows, never an empty answer', async () => {
  const { q, env } = await setup({ [OVERVIEW]: { status: 401, body: {} } });
  await q(`INSERT INTO a_keywords (keyword, volume, difficulty, fetched_at) VALUES ('cached', 70, 12, $1::timestamptz)`, [NOW.toISOString()]);
  const r = await keywordData(q, env, ['cached', 'other']);
  assert.equal(r.error, LOGIN_WRONG);
  assert.equal(r.rows.get('cached')!.volume, 70);
  assert.equal(r.rows.has('other'), false, 'a failed lookup is no answer, not zero');
});

test('errors in the body of a 200, a bad status and a timeout are failures with a plain reason', async () => {
  const bodies: Reply[] = [
    { body: { status_code: 40501, status_message: 'Invalid Field: keywords.' } },
    { body: { status_code: 20000, tasks: [{ status_code: 40204, status_message: 'Access denied. Visit Subscriptions page to activate your subscription.' }] } },
    { status: 500, body: { status_message: 'Internal error' } }
  ];
  const { q, env } = await setup({ [PATH]: () => bodies.shift()! });
  const a = await call(q, env, PATH, [{}]), b = await call(q, env, PATH, [{}]), c = await call(q, env, PATH, [{}]);
  assert.equal(a.ok === false && a.error, 'Keyword data answered with an error (40501): Invalid Field: keywords.');
  assert.match(b.ok === false ? b.error : '', /^Keyword data answered with a task error \(40204\): Access denied.*Subscriptions/);
  assert.equal(c.ok === false && c.error, 'Keyword data answered 500: Internal error.');
  const t = await setup();
  const slow = { ...t.env, fetch: (async () => { throw new DOMException('aborted', 'AbortError'); }) as unknown as typeof fetch };
  const r = await call(t.q, slow, PATH, [{}]);
  assert.equal(r.ok, false);
  assert.match(await lastFailure(t.q) || '', /could not be reached|did not answer/);
});

// ---------- Task 3.2: keyword targets and the topic map ----------
const SUGGEST = '/dataforseo_labs/google/keyword_suggestions/live';
const labs = (items: unknown[]): Reply => ok([{ items }]);
const idea = (keyword: string, volume: number, difficulty = 30) => ({ keyword, keyword_info: { search_volume: volume, cpc: 2 }, keyword_properties: { keyword_difficulty: difficulty } });
const daysAgo = (n: number) => chicagoDay(new Date(NOW.getTime() - n * 86_400_000));

async function gsc(q: Query, rows: Array<[number, string, string, number, number]>) {
  for (const [ago, query, page, impressions, position] of rows) {
    await q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ($1::date, $2::text, $3::text, 'MOBILE', 1, $4::int, 0.05, $5::real)
             ON CONFLICT (day, query, page, device) DO NOTHING`, [daysAgo(ago), query, page, impressions, position]);
  }
}
const GSC_ROWS: Array<[number, string, string, number, number]> = [
  [3, 'garage door repair', 'https://sample.test/repair', 120, 8],
  [5, 'garage door repair', 'https://sample.test/blog/old-post', 20, 15],
  [4, 'opener not working', 'https://sample.test/openers', 60, 14],
  [2, 'sample co hours', 'https://sample.test/', 90, 1],
  [40, 'long ago query', 'https://sample.test/old', 500, 9]
];
const SCRIPT = {
  [SUGGEST]: labs([idea('garage door repair', 1900), idea('garage door spring replacement', 880), idea('garage door spring cost', 320), idea('sample co hours', 40)]),
  [OVERVIEW]: (body: any) => overviewOk(body[0].keywords.map((k: string) => overviewRow(k, 70)))
};

test('a query the site ranks for at position 8 becomes improve with its page; one it never ranks for becomes write', async () => {
  const { q, env, seen } = await setup(SCRIPT);
  await gsc(q, GSC_ROWS);
  const r = await refreshTargets(q, env);
  assert.equal(r.error, null);
  const all = await listTargets(q, env);
  const by = new Map(all.map(t => [t.keyword, t]));
  const repair = by.get('garage door repair')!;
  assert.equal(repair.action, 'improve');
  assert.equal(repair.page, 'https://sample.test/repair', 'the page that earns the most impressions');
  assert.equal(Math.round(repair.position!), 9, 'weighted by impressions: (120 x 8 + 20 x 15) / 140');
  assert.equal(repair.impressions, 140);
  assert.equal(repair.volume, 1900, 'the volume from DataForSEO');
  assert.equal(by.get('opener not working')!.action, 'improve');
  assert.equal(by.get('garage door spring replacement')!.action, 'write');
  assert.equal(by.get('garage door spring replacement')!.page, null);
  assert.equal(by.get('garage door spring replacement')!.volume, 880);
  assert.equal(by.has('long ago query'), false, 'only the last 28 days count');
  assert.equal(by.has('sample co hours'), false, 'already ranking at 1 (and a brand term) is not a target');
  assert.deepEqual(all.map(t => t.keyword), [...all].sort((a, b) => b.score - a.score).map(t => t.keyword), 'listed best first');
  assert.equal(r.added, all.length);
  // A second refresh updates in place.
  const again = await refreshTargets(q, env);
  assert.equal(again.added, 0);
  assert.equal(again.updated, all.length);
  assert.ok(seen.every(c => c.auth));
});

test('a target moves from write to improve once the site ranks for it, and an improve that stops ranking goes', async () => {
  const { q, env } = await setup(SCRIPT);
  await gsc(q, GSC_ROWS);
  await refreshTargets(q, env);
  await gsc(q, [[1, 'garage door spring cost', 'https://sample.test/springs', 30, 11]]);
  await q(`DELETE FROM a_gsc_rows WHERE query = 'opener not working'`, []);
  await refreshTargets(q, env);
  const by = new Map((await listTargets(q, env)).map(t => [t.keyword, t]));
  assert.equal(by.get('garage door spring cost')!.action, 'improve');
  assert.equal(by.get('garage door spring cost')!.page, 'https://sample.test/springs');
  assert.equal(by.has('opener not working'), false);
});

test('a removed target does not come back on refresh and Put back restores it', async () => {
  const { q, env, seen } = await setup(SCRIPT);
  await gsc(q, GSC_ROWS);
  await refreshTargets(q, env);
  const was = (await listTargets(q, env)).find(t => t.keyword === 'opener not working')!;
  assert.deepEqual(await removeKeywords(q, env, ['Garage Door Spring Replacement']), ['garage door spring replacement']);
  assert.deepEqual(await removeKeywords(q, env, ['opener not working']), ['opener not working']);
  assert.deepEqual(await removeKeywords(q, env, ['never heard of it']), []);
  const before = seen.length;
  await refreshTargets(q, env);
  await refreshTargets(q, env);
  assert.deepEqual(seen.slice(before).map(s => s.body[0].keyword), ['garage door repair', 'garage door repair'], 'no paid seed and no lookup was spent on it');
  const open = (await listTargets(q, env)).map(t => t.keyword);
  assert.equal(open.includes('garage door spring replacement'), false);
  assert.equal(open.includes('opener not working'), false);
  const rejected = (await listTargets(q, env, { status: 'rejected' })).map(t => t.keyword).sort();
  assert.deepEqual(rejected, ['garage door spring replacement', 'opener not working']);
  assert.deepEqual(await putBack(q, ['opener not working']), ['opener not working']);
  assert.deepEqual((await listTargets(q, env)).filter(t => t.keyword === 'opener not working'), [was], 'once, as it was');
});

test('topics group by shared head terms, biggest first, and leave out lone keywords', async () => {
  const t = groupTopics([
    { keyword: 'garage door repair', volume: 1900 }, { keyword: 'garage door spring replacement', volume: 880 }, { keyword: 'garage door opener installation', volume: 300 },
    { keyword: 'garage doors cost', volume: 500 }, { keyword: 'roof repair cost', volume: 2000 }, { keyword: 'roof leak repair', volume: 1500 }, { keyword: 'best pizza near me', volume: 9000 }
  ]);
  assert.deepEqual(t.map(x => x.topic), ['garage door', 'roof']);
  assert.deepEqual(t[0]!.keywords, ['garage door repair', 'garage door spring replacement', 'garage doors cost', 'garage door opener installation'], 'a plural joins its singular, biggest volume first');
  assert.equal(t[0]!.volume, 3580);
  assert.equal(t[1]!.volume, 3500);
  assert.deepEqual(groupTopics([{ keyword: 'one', volume: 1 }]), []);
  const { q, env } = await setup(SCRIPT);
  await gsc(q, GSC_ROWS);
  await refreshTargets(q, env);
  await removeKeywords(q, env, ['garage door spring cost']);
  const topics = await topicsOf(q);
  const door = topics.find(x => x.topic === 'garage door')!;
  assert.deepEqual(door.keywords.sort(), ['garage door repair', 'garage door spring replacement']);
  assert.equal(door.volume, 1900 + 880, 'a rejected target is not in the map');
  assert.equal((await q(`SELECT topic FROM a_keyword_targets WHERE keyword = 'garage door repair'`, []))[0]!.topic, 'garage door', 'the topic is kept on the target');
});

test('refresh names its calls first, spends no more than that, and the plan does not call DataForSEO', async () => {
  const { q, env, seen } = await setup(SCRIPT);
  await gsc(q, GSC_ROWS);
  const plan = await refreshPlan(q, env);
  assert.equal(seen.length, 0, 'planning is free');
  assert.deepEqual(plan.seeds, ['garage door repair', 'opener not working']);
  assert.equal(plan.calls, 3, 'one expansion per seed, and one volume lookup for the rest');
  const r = await refreshTargets(q, env);
  assert.ok(r.calls <= plan.calls && r.calls === seen.length, `${r.calls} calls against a plan of ${plan.calls}`);
  assert.equal((await spent(q, env, 'dataforseo')).units, seen.length);
  const next = await refreshPlan(q, env);
  assert.equal(next.calls, 2, 'the volumes are cached now: only the two expansions remain');
  const empty = await setup(SCRIPT);
  assert.equal((await refreshPlan(empty.q, empty.env)).calls, 0, 'a site with no Search Console queries has nothing to expand from');
});

test('a wrong login still gives the Search Console targets, with the reason, and no volumes', async () => {
  const { q, env } = await setup({ [SUGGEST]: { status: 401, body: {} }, [OVERVIEW]: { status: 401, body: {} } });
  await gsc(q, GSC_ROWS);
  const r = await refreshTargets(q, env);
  assert.equal(r.error, LOGIN_WRONG);
  const t = await listTargets(q, env);
  assert.deepEqual(t.map(x => x.keyword).sort(), ['garage door repair', 'opener not working']);
  assert.equal(t[0]!.volume, null, 'no number is not a zero');
  assert.equal(r.calls, 1, 'it stops at the first refusal rather than paying again');
});

test('research stores the ideas it paid for, and the cap stops a refresh before it spends', async () => {
  const { q, env, seen } = await setup(SCRIPT, { ANALYTICS_DATAFORSEO_MONTHLY_CALLS: '1' });
  await gsc(q, GSC_ROWS);
  const r = await research(q, env, 'garage door');
  assert.equal(r.error, null);
  assert.ok(r.ideas.some(i => i.keyword === 'garage door spring cost' && i.action === 'write'));
  assert.ok(r.ideas.some(i => i.keyword === 'garage door repair' && i.action === 'improve'));
  assert.equal((await listTargets(q, env)).length, r.ideas.length, 'kept on the page');
  const blocked = await refreshTargets(q, env);
  assert.equal(seen.length, 1, 'the second call was refused before it was sent');
  assert.match(blocked.error || '', /monthly limit of 1 keyword lookup is reached/);
  assert.equal(blocked.capped, true);
  assert.equal((await research(q, env, 'x')).error, 'Write a phrase of at least 3 characters.');
});

test('content/keywords: locked without DataForSEO, signed in only, writes need JSON and the same origin', async () => {
  const { q, env } = await setup(SCRIPT, { DATAFORSEO_LOGIN: undefined, DATAFORSEO_PASSWORD: undefined });
  await gsc(q, GSC_ROWS);
  const url = `${SITE}/admin/api/content/keywords`;
  assert.equal((await handle(new Request(url), env)).status, 401);
  const cookie = await signIn(env);
  const get = async (suffix = '') => { const res = await handle(new Request(url + suffix, { headers: { cookie } }), env); return { status: res.status, body: await res.json() as any }; };
  const write = async (method: string, suffix: string, body: unknown, h: Record<string, string> = {}) => {
    const res = await handle(new Request(url + suffix, { method, headers: { cookie, origin: SITE, 'content-type': 'application/json', ...h }, body: JSON.stringify(body) }), env);
    return { status: res.status, body: await res.json() as any };
  };
  const g = await get();
  assert.equal(g.status, 200);
  assert.equal(g.body.configured, false);
  assert.deepEqual(g.body.targets, []);
  assert.equal(g.body.spend.cap, 200);
  assert.equal(g.body.refreshCalls, 3, 'even locked, it says what a refresh would cost');
  const refused = await write('POST', '?action=refresh', {});
  assert.equal(refused.status, 409);
  assert.equal(refused.body.message, 'Add MONID_API_KEY in your hosting settings first.');
  assert.equal((await write('POST', '?action=refresh', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await write('POST', '?action=refresh', {}, { 'content-type': 'text/plain' })).status, 415);
  // With a login the whole loop works through the route.
  const on = await setup(SCRIPT);
  await gsc(on.q, GSC_ROWS);
  const c2 = await signIn(on.env);
  const go = async (method: string, suffix: string, body?: unknown) => {
    const res = await handle(new Request(url + suffix, { method, headers: { cookie: c2, origin: SITE, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), on.env);
    return { status: res.status, body: await res.json() as any };
  };
  const done = await go('POST', '?action=refresh', {});
  assert.equal(done.status, 200);
  assert.equal(done.body.ok, true);
  const list = await go('GET', '');
  assert.equal(list.body.configured, true);
  assert.deepEqual(list.body.counts, { write: 2, improve: 2 });
  assert.equal(list.body.spend.calls, 3);
  assert.ok(list.body.refreshedAt);
  assert.equal(list.body.topics[0].topic, 'garage door');
  const rej = await go('PUT', '?keyword=garage%20door%20spring%20cost', { status: 'rejected' });
  assert.equal(rej.status, 200);
  const after = await go('GET', '');
  assert.equal(after.body.targets.some((t: any) => t.keyword === 'garage door spring cost'), false);
  assert.deepEqual(after.body.rejected, ['garage door spring cost']);
  assert.equal((await go('PUT', '?keyword=nothing%20here', { status: 'rejected' })).status, 404);
  assert.equal((await go('PUT', '?keyword=x', { status: 'banana' })).status, 400);
  const res = await go('POST', '?action=research', { seed: 'garage door' });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.ideas));
  assert.equal((await go('POST', '?action=research', { seed: '' })).status, 400);
});

test('the 28 days end on the newest stored Search Console day, not today, and the anonymized query is never a target', async () => {
  const { q, env } = await setup(SCRIPT);
  // Data that stopped 20 days ago (a lagging or paused sync) is still the window; rows older than 28 days before that are not.
  await gsc(q, [[20, 'garage door repair', 'https://sample.test/repair', 50, 8], [60, 'too old for that window', 'https://sample.test/x', 80, 9], [21, '', 'https://sample.test/y', 99, 9]]);
  await refreshTargets(q, env);
  const keys = (await listTargets(q, env)).filter(t => t.action === 'improve').map(t => t.keyword);
  assert.deepEqual(keys, ['garage door repair']);
});

// ---------- Removed and operator queries ----------

const OPERATOR_ROWS: Array<[number, string, string, number, number]> = [
  [3, 'site:other.test', 'https://sample.test/', 900, 12],
  [3, 'opener -inurl:blog', 'https://sample.test/openers', 800, 12]
];
/** Every phrase the paid API was sent: the seeds and the lookups. */
const sent = (seen: Seen[]) => seen.flatMap(s => s.body.flatMap((t: any) => [t.keyword, ...(t.keywords || [])])).filter(Boolean) as string[];

test('a removed keyword and an operator query are never a seed, a lookup or a target', async () => {
  const { q, env, seen } = await setup(SCRIPT);
  await gsc(q, [...GSC_ROWS, ...OPERATOR_ROWS]);
  assert.deepEqual((await refreshPlan(q, env)).seeds, ['garage door repair', 'opener not working'], 'the two biggest queries are operator ones and are no seed');
  assert.deepEqual(await removeKeywords(q, env, ['Garage Door Repair']), ['garage door repair'], 'a query that is not a target yet');
  assert.deepEqual((await refreshPlan(q, env)).seeds, ['opener not working']);
  const r = await refreshTargets(q, env);
  assert.equal(r.error, null);
  const phrases = sent(seen);
  assert.deepEqual(phrases, ['opener not working', 'opener not working'], 'one seed, one lookup');
  assert.ok(!(await listTargets(q, env)).some(t => /garage door repair|site:|inurl:/.test(t.keyword)), 'and the idea of the same name is no target either');
  assert.deepEqual(await removedKeywords(q), ['garage door repair']);
  // Put back: it was never a target, so no row is left, and the next refresh makes it one, once, with its numbers.
  assert.deepEqual(await putBack(q, ['garage door repair']), ['garage door repair']);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_keyword_targets WHERE keyword = 'garage door repair'`, []))[0]!.n, 0);
  await refreshTargets(q, env);
  const t = (await listTargets(q, env)).filter(x => x.keyword === 'garage door repair');
  assert.deepEqual(t.map(x => [x.action, Math.round(x.position!), x.impressions]), [['improve', 9, 140]]);
});

test('a removed query leaves room for the next one before the list is cut', async () => {
  const { q, env } = await setup(SCRIPT);
  await q(`INSERT INTO a_gsc_rows SELECT $1::date, 'wall ' || n, 'https://sample.test/a', 'MOBILE', 1, 1000 - n, 0, 9 FROM generate_series(1, 301) n`, [daysAgo(3)]);
  await gsc(q, OPERATOR_ROWS);
  await removeKeywords(q, env, ['wall 1']);
  await refreshTargets(q, env);
  const keys = (await listTargets(q, env)).filter(t => t.action === 'improve').map(t => t.keyword);
  assert.deepEqual([keys.length, keys.includes('wall 301'), keys.includes('wall 1')], [300, true, false]);
});

test('an idea that was removed is not stored again by research', async () => {
  const script = { ...SCRIPT, [SUGGEST]: labs([idea('garage door spring cost', 320), idea('garage door springs site:other.test', 90), idea('garage door opener cost', 80)]) };
  const { q, env } = await setup(script);
  await gsc(q, GSC_ROWS);
  await refreshTargets(q, env);
  await removeKeywords(q, env, ['garage door spring cost']);
  await q(`DELETE FROM a_keyword_targets WHERE keyword = 'garage door opener cost'`, []);
  const r = await research(q, env, 'garage door');
  assert.deepEqual(r.ideas.map(i => i.keyword), ['garage door opener cost'], 'the removed one and the operator one are not offered');
  assert.deepEqual((await q(`SELECT keyword, status FROM a_keyword_targets WHERE action = 'write' ORDER BY keyword`, [])).map(x => [x.keyword, x.status]),
    [['garage door opener cost', 'open'], ['garage door spring cost', 'rejected']]);
});

test('an operator target left from before is not listed, counted or grouped', async () => {
  const { q, env } = await setup(SCRIPT);
  await q(`INSERT INTO a_keyword_targets (keyword, action, position, impressions, topic) VALUES ('site:a.test wall repair', 'improve', 8, 900, NULL), ('inurl:wall repair', 'write', NULL, NULL, NULL), ('wall repair cost', 'write', NULL, NULL, NULL)`, []);
  assert.deepEqual((await listTargets(q, env)).map(t => t.keyword), ['wall repair cost']);
  assert.deepEqual((await listTargets(q, env, { status: 'all' })).map(t => t.keyword), ['wall repair cost']);
  const v = await view(q, env);
  assert.deepEqual([v.targets.map(t => t.keyword), v.counts, v.topics], [['wall repair cost'], { write: 1, improve: 0 }, []]);
  assert.deepEqual(await topicsOf(q), []);
  // Removed by hand it is on the list, where it can be put back.
  await removeKeywords(q, env, ['site:a.test wall repair']);
  assert.deepEqual((await view(q, env)).rejected, ['site:a.test wall repair']);
});

test('the view counts the operator queries of the 28 days, and a removal is not a refresh', async () => {
  const { q, env } = await setup(SCRIPT);
  await gsc(q, [...GSC_ROWS, ...OPERATOR_ROWS, [60, 'site:long-ago.test', 'https://sample.test/', 70, 9]]);
  let v = await view(q, env);
  assert.deepEqual([v.operators, v.rejected, v.refreshedAt], [2, [], null]);
  await removeKeywords(q, env, ['site:other.test', 'sample co hours']);
  v = await view(q, env);
  assert.deepEqual([v.operators, v.rejected], [1, ['sample co hours', 'site:other.test']]);
  assert.equal(v.refreshedAt, null, 'the rows removing made are dated now, and nothing was refreshed');
});

test('PUT removes a whole topic, refuses 101 and an empty list, and 404s when nothing matched', async () => {
  const { q, env } = await setup(SCRIPT);
  const long = ('opener not working ' + 'again and '.repeat(20)).trim();
  await gsc(q, [...GSC_ROWS, [4, long, 'https://sample.test/openers', 9, 14]]);
  const cookie = await signIn(env);
  const put = async (suffix: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await handle(new Request(`${SITE}/admin/api/content/keywords${suffix}`, { method: 'PUT', headers: { cookie, origin: SITE, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), env);
    return { status: res.status, body: await res.json() as any };
  };
  const topic = ['Opener Not Working', long, 'garage door repair'];
  assert.deepEqual(await put('', { status: 'rejected', keywords: [...topic, 'never heard of it'] }),
    { status: 200, body: { ok: true, keywords: ['garage door repair', 'opener not working', long], status: 'rejected' } }, 'the keys it changed, a 200 character one whole');
  assert.deepEqual(await removedKeywords(q), ['garage door repair', 'opener not working', long]);
  assert.equal((await put('', { status: 'rejected', keywords: topic })).status, 200, 'a second person removing the same topic gets no error');
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_keyword_targets`, []))[0]!.n, 3, 'and no duplicate');
  assert.deepEqual((await put('', { status: 'open', keywords: topic })).body.keywords.length, 3);
  assert.deepEqual(await removedKeywords(q), []);
  const gone = { status: 404, body: { ok: false, message: 'That keyword is not in this site\'s search data. Reload the page.' } };
  assert.deepEqual(await put('', { status: 'open', keywords: topic }), gone, 'nothing to put back');
  assert.deepEqual(await put('', { status: 'rejected', keywords: ['never heard of it'] }), gone);
  for (const keywords of [[], Array.from({ length: 101 }, (_, i) => `wall ${i}`), 'opener not working', null, [1], [''], ['ok', '  ']]) {
    const r = await put('', { status: 'rejected', keywords });
    assert.deepEqual([r.status, r.body.field], [400, 'keywords'], JSON.stringify(keywords)?.slice(0, 40));
  }
  assert.deepEqual([(await put('', { status: 'banana', keywords: topic })).body.field], ['status']);
  assert.equal((await put('', { status: 'rejected', keywords: Array.from({ length: 100 }, () => 'x'.repeat(400)) })).status, 404, '100 long ones fit the 64 KB body');
  assert.equal((await put('', { status: 'rejected', keywords: ['x'.repeat(70_000)] })).status, 413);
  assert.equal((await put('', { status: 'rejected', keywords: topic }, { origin: 'https://evil.example' })).status, 403);
  // The one keyword form still works, and no longer cuts a long keyword.
  assert.deepEqual(await put(`?keyword=${encodeURIComponent(long)}`, { status: 'rejected' }), { status: 200, body: { ok: true, keyword: long, status: 'rejected' } });
  assert.deepEqual(await removedKeywords(q), [long]);
  assert.deepEqual(await put('?keyword=nothing%20here', { status: 'rejected' }), gone);
  const post = await handle(new Request(`${SITE}/admin/api/content/keywords?action=research`, { method: 'POST', headers: { cookie, origin: SITE, 'content-type': 'application/json' }, body: JSON.stringify({ seed: 'x'.repeat(5000) }) }), env);
  assert.equal(post.status, 413, 'the other bodies stay at 4096');
});

// ---------- Lookups that cannot be refused whole ----------

const LONG = 'emergency garage door spring replacement and opener installation company open on sundays'; // 88 characters, 12 words
const WORDY = 'how do i fix a garage door that is too low'; // 11 words, 42 characters
const FITS = 'a b c d e f g h i j'; // 10 words

test('canLookUp: 1 to 80 characters and at most 10 words', () => {
  assert.deepEqual([LOOKUP_MAX, PHRASE_MAX, WORDS_MAX], [700, 80, 10]);
  assert.deepEqual([LONG.length, LONG.split(' ').length, WORDY.split(' ').length], [88, 12, 11]);
  assert.deepEqual([LONG, WORDY, FITS, 'x'.repeat(80), 'x'.repeat(81), '', '  '].map(canLookUp), [false, false, true, true, false, false, false]);
});

test('a phrase over 80 characters or 10 words is not sent, and the rest are looked up', async () => {
  const { q, env, seen } = await setup({ [OVERVIEW]: body => overviewOk(body[0].keywords.map((k: string) => overviewRow(k, 70))) });
  const r = await keywordData(q, env, [LONG, 'garage door repair', WORDY, FITS, 'x'.repeat(130)]);
  assert.deepEqual([r.error, r.calls], [null, 1]);
  assert.deepEqual(seen[0]!.body[0].keywords, ['garage door repair', FITS]);
  assert.deepEqual([...r.rows.keys()].sort(), [FITS, 'garage door repair'].sort());
  assert.equal(r.rows.get('garage door repair')!.volume, 70);
  assert.deepEqual((await q(`SELECT keyword FROM a_keywords ORDER BY keyword`, [])).map(x => x.keyword), [FITS, 'garage door repair'], 'a phrase nobody asked about is not stored as having no number');
  const none = await keywordData(q, env, [LONG, WORDY]);
  assert.deepEqual([none.error, none.calls, none.rows.size, seen.length], [null, 0, 0, 1], 'with nothing else to ask, nothing is sent');
});

test('one long query among the targets does not cost the rest their volume', async () => {
  const { q, env, seen } = await setup(SCRIPT);
  await gsc(q, [...GSC_ROWS, [3, LONG, 'https://sample.test/repair', 70, 9], [3, WORDY, 'https://sample.test/repair', 50, 9]]);
  const r = await refreshTargets(q, env);
  assert.equal(r.error, null);
  assert.deepEqual(seen.find(s => s.path === OVERVIEW)!.body[0].keywords, ['opener not working']);
  const by = new Map((await listTargets(q, env)).map(t => [t.keyword, t]));
  assert.deepEqual([by.get('opener not working')!.volume, by.get(LONG)!.volume, by.get(LONG)!.action], [70, null, 'improve'], 'the long one is still a target');
});

test('refreshPlan does not count a lookup when only long phrases are missing a number', async () => {
  const { q, env } = await setup(SCRIPT, { DATAFORSEO_LOGIN: undefined, DATAFORSEO_PASSWORD: undefined, MONID_API_KEY: 'monid_test_key' });
  await gsc(q, [[3, LONG, 'https://sample.test/repair', 70, 9], [3, WORDY, 'https://sample.test/repair', 50, 9]]);
  assert.deepEqual(await refreshPlan(q, env), { seeds: [], lookups: 0, calls: 0, micro: 0 });
  await gsc(q, [[3, 'opener not working', 'https://sample.test/openers', 20, 9]]);
  const plan = await refreshPlan(q, env);
  assert.deepEqual([plan.seeds, plan.lookups, plan.calls, plan.micro], [['opener not working'], 1, 2, 18_000 + 12_120], 'one seed and one lookup of one phrase');
});

test('refreshPlan counts the lookup a refresh makes for rows stored without a difficulty', async () => {
  const { q, env, seen, clock } = await setup({ [OVERVIEW]: body => overviewOk(body[0].keywords.map((k: string) => overviewRow(k, 500, 31))) });
  await gsc(q, [[3, 'neon sign', 'https://sample.test/neon', 70, 9]]);
  clock.now = new Date('2026-11-20T12:00:00Z');
  await q(`INSERT INTO a_keywords (keyword, volume, difficulty, fetched_at) VALUES ('neon sign', 5400, NULL, '2026-11-05T12:00:00Z')`, []);
  const plan = await refreshPlan(q, env);
  assert.deepEqual([plan.lookups, plan.calls], [1, 2]);
  assert.equal((await refreshTargets(q, env)).calls, plan.calls);
  assert.equal(seen.length, 2);
});

test('701 missing phrases send 700', async () => {
  const { q, env, seen } = await setup({ [OVERVIEW]: body => overviewOk(body[0].keywords.map((k: string) => overviewRow(k, 70))) });
  const phrases = Array.from({ length: 701 }, (_, i) => `phrase ${i}`);
  const r = await keywordData(q, env, [LONG, ...phrases]);
  assert.equal(seen[0]!.body[0].keywords.length, 700);
  assert.deepEqual([r.calls, r.rows.size], [1, 700]);
  await keywordData(q, env, phrases);
  assert.deepEqual(seen[1]!.body[0].keywords, ['phrase 700'], 'the next lookup takes the rest');
});

test('a seed longer than 80 characters or 10 words is not picked', () => {
  const c = (keyword: string) => ({ keyword, impressions: 50, position: 9, page: 'https://sample.test/' });
  assert.deepEqual(pickSeeds([c(LONG), c(WORDY), c('opener not working')], []), ['opener not working']);
});

test('a target names its page without the query string or the hash', async () => {
  const { q, env } = await setup(SCRIPT);
  await gsc(q, [[3, 'garage door repair', 'https://sample.test/', 30, 8], [4, 'garage door repair', 'https://sample.test/?utm_source=a', 30, 10], [4, 'garage door repair', 'https://sample.test/#top', 5, 9],
    [3, 'garage door repair', 'https://sample.test/other', 50, 9]]);
  const g = (await gscQueries(q, env))[0]!;
  assert.deepEqual([g.keyword, g.impressions, g.page], ['garage door repair', 115, 'https://sample.test/'], 'the three home page addresses sum to 65, past the other page');
  await refreshTargets(q, env);
  assert.equal((await listTargets(q, env)).find(t => t.keyword === 'garage door repair')!.page, 'https://sample.test/');
});

// ---------- A brand name that holds its trade (brand-match.ts) ----------
// The site is named for its trade, as many are: its trade words are seeds and ideas, its name is neither.
const TRADE_SITE: Partial<Env> = { site: { name: 'Sample Day Window Repair Services', domain: 'sampledaywindowrepair.test' } };
const TRADE_ROWS: Array<[number, string, string, number, number]> = [
  [3, 'window glass repair', 'https://sampledaywindowrepair.test/glass', 90, 9],
  [3, 'emergency window repair', 'https://sampledaywindowrepair.test/', 80, 7],
  [3, 'sample day window repair services', 'https://sampledaywindowrepair.test/', 70, 4],
  [3, 'off track slider', 'https://sampledaywindowrepair.test/sliders', 60, 12],
  [3, 'opener installation', 'https://sampledaywindowrepair.test/openers', 50, 11]
];
const TRADE_IDEAS = labs([idea('window glass repair cost', 500), idea('sampledaywindowrepair reviews', 400), idea('sample day window repair services phone number', 300), idea('emergency window repair near me', 200)]);

test('a seed may hold the trade words of the site\'s name, never the name itself', async () => {
  const { q, env } = await setup(SCRIPT, TRADE_SITE);
  await gsc(q, TRADE_ROWS);
  assert.deepEqual((await refreshPlan(q, env)).seeds, ['window glass repair', 'emergency window repair', 'off track slider']);
  const c = (keyword: string) => ({ keyword, impressions: 50, position: 9, page: 'https://sample.test/' });
  const four = ['window glass repair', 'emergency window repair', 'off track slider', 'opener installation'];
  assert.deepEqual(pickSeeds(four.map(c), ['Sample Day Window Repair Services'], new Set(), 4), four);
});

test('a refresh keeps the trade ideas as write targets and leaves out the site\'s name', async () => {
  const { q, env } = await setup({ ...SCRIPT, [SUGGEST]: TRADE_IDEAS }, TRADE_SITE);
  await gsc(q, TRADE_ROWS);
  assert.equal((await refreshTargets(q, env)).error, null);
  const writes = (await listTargets(q, env)).filter(t => t.action === 'write').map(t => t.keyword).sort();
  assert.deepEqual(writes, ['emergency window repair near me', 'window glass repair cost']);
});

test('research keeps the trade ideas and leaves out the site\'s name', async () => {
  const { q, env } = await setup({ ...SCRIPT, [SUGGEST]: TRADE_IDEAS }, TRADE_SITE);
  await gsc(q, TRADE_ROWS);
  const r = await research(q, env, 'window repair');
  assert.equal(r.error, null);
  assert.deepEqual(r.ideas.map(i => i.keyword).sort(), ['emergency window repair near me', 'window glass repair cost']);
});
