import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRankChecker, needsCheck, posWeight, sourceClass, subOf } from '../server/keyword-map.ts';
import { search } from '../server/gsc.ts';
import { putBack, removeKeywords } from '../server/removed.ts';
import { seal } from '../server/seal.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

// Window: the last final day is Oct 18, so 28 days is Sep 21 to Oct 18 and the 28 before is Aug 24 to Sep 20.
const OAUTH = { GOOGLE_OAUTH_CLIENT_ID: 'client-id-test.apps.example', GOOGLE_OAUTH_CLIENT_SECRET: 'client-secret-test-value' };
async function setup(connect = true) {
  const { q } = await newDb();
  const env = makeEnv(q, { ...OAUTH });
  const cookie = await signIn(env);
  if (connect) await q(`UPDATE a_google SET property = 'sc-domain:sample.test', grant_sealed = $1::text, granted_by = 'person@sample.test', granted_at = now() WHERE id = 1`, [seal(env, '1//refresh')]);
  const map = async (extra = '', e: Env = env) => {
    const res = await search(new Request(`${SITE}/admin/api/content/search?view=map${extra}`, { headers: { cookie } }), e);
    return { status: res.status, body: await res.json() as any };
  };
  return { q, env, cookie, map };
}
const row = (q: Query, day: string, query: string, page: string, clicks: number, impressions: number, position: number, device = 'desktop') =>
  q(`INSERT INTO a_gsc_rows VALUES ($1::date, $2::text, $3::text, $4::text, $5::int, $6::int, $7::real, $8::real)`, [day, query, `https://sample.test${page}`, device, clicks, impressions, impressions ? clicks / impressions : 0, position]);
const target = (q: Query, keyword: string, topic: string) => q(`INSERT INTO a_keyword_targets (keyword, action, topic, status) VALUES ($1::text, 'write', $2::text, 'open')`, [keyword, topic]);

test('posWeight bands', () => {
  assert.deepEqual([3, 3.1, 10, 20, 40, 40.1].map(posWeight), [1, 0.6, 0.6, 0.25, 0.05, 0]);
  assert.equal(posWeight(null), null);
});

test('positions are impression weighted', async () => {
  const { q, map } = await setup();
  await row(q, '2026-10-01', 'video wall', '/a', 1, 10, 4);
  await row(q, '2026-10-02', 'video wall', '/a', 1, 30, 12);
  const { body } = await map();
  assert.equal(body.queries[0].position, 10);
  assert.equal(body.queries[0].score, 60);
  assert.deepEqual([body.queries[0].impressions, body.queries[0].clicks, body.queries[0].bot], [40, 2, false]);
  assert.equal(body.queries[0].page, '/a');
});

test('a rank checker is tagged and left out of every score', async () => {
  const { q, map } = await setup();
  await row(q, '2026-10-01', 'checker term', '/a', 0, 4, 1.0);
  await row(q, '2026-10-01', 'real term', '/a', 2, 10, 5);
  await row(q, '2026-10-02', 'real term', '/a', 0, 10, 5);
  const { body } = await map();
  const bot = body.queries.find((x: any) => x.query === 'checker term');
  assert.deepEqual([bot.bot, bot.score], [true, null]);
  assert.deepEqual(body.center, { top10: 1, scored: 1 });
  assert.equal(body.topics.reduce((a: number, t: any) => a + t.queries, 0), 1);
  assert.equal(isRankChecker({ clicks: 0, impressions: 4, position: 1, days: 1 }), true);
  assert.equal(isRankChecker({ clicks: 0, impressions: 4, position: 1, days: 2 }), false);
  assert.equal(isRankChecker({ clicks: 1, impressions: 4, position: 1, days: 1 }), false);
  assert.equal(isRankChecker({ clicks: 0, impressions: 4, position: 1.1, days: 1 }), false);
});

test('topic score is impression weighted', async () => {
  const { q, map } = await setup();
  await row(q, '2026-10-01', 'one', '/a', 1, 10, 2);
  await row(q, '2026-10-01', 'two', '/b', 1, 30, 15);
  await target(q, 'one', 'Pricing');
  await target(q, 'two', 'Pricing');
  const { body } = await map();
  assert.deepEqual(body.topics, [{ topic: 'Pricing', score: 44, queries: 2, clicks: 2, impressions: 40, position: 11.8, prev: { clicks: 0, impressions: 0, position: null } }]);
});

test('topic comes from an open keyword target, else the grouping, else Other', async () => {
  const { q, map } = await setup();
  await row(q, '2026-10-01', 'led screen rental', '/a', 1, 50, 3);
  await row(q, '2026-10-01', 'stage led screen', '/a', 1, 40, 3);
  await row(q, '2026-10-01', 'unrelated thing', '/b', 1, 30, 3);
  await row(q, '2026-10-01', 'target one', '/b', 1, 20, 3);
  await target(q, 'target one', 'Chosen');
  const by = Object.fromEntries((await map()).body.queries.map((x: any) => [x.query, x.topic]));
  assert.equal(by['target one'], 'Chosen');
  assert.equal(by['led screen rental'], by['stage led screen'], 'a shared head term groups them');
  assert.notEqual(by['led screen rental'], 'Other');
  assert.equal(by['unrelated thing'], 'Other');
});

test('subOf: a place, near me, a price word, the first word beyond the topic, else a head term', () => {
  assert.equal(subOf('video wall installation dayton', 'Installation'), 'Dayton');
  assert.equal(subOf('church stage led screen', 'Church'), 'Stage');
  assert.equal(subOf('video walls', 'Video walls'), 'Head term');
  assert.equal(subOf('led panels near me', 'Led panels'), 'Near me');
  assert.equal(subOf('display wall cost', 'Display wall'), 'Price');
});

test('sources count the first pageview of each session by first touch', async () => {
  const { q, map } = await setup();
  await row(q, '2026-10-01', 'faq question', '/faq', 1, 10, 3);
  const ev = (session: string, path: string, ref: string | null, ts: string, internal = false) =>
    q(`INSERT INTO a_events (ts, env, visitor, session, type, path, referrer_host, is_internal) VALUES ($1::timestamptz, 'production', $2::text, $2::text, 'pageview', $3::text, $4::text, $5::bool)`, [ts, session, path, ref, internal]);
  await ev('s1', '/faq', 'www.google.com', '2026-10-05T15:00:00Z');
  await ev('s1', '/other', null, '2026-10-05T15:01:00Z');
  await ev('s2', '/faq', 'chatgpt.com', '2026-10-05T16:00:00Z');
  await ev('s3', '/faq', null, '2026-10-05T17:00:00Z');
  await ev('s4', '/faq', 'www.google.com', '2026-10-05T18:00:00Z', true);
  await ev('s5', '/faq', 'www.google.com', '2026-08-01T18:00:00Z');
  const { body } = await map();
  assert.deepEqual(body.sources['/faq'], { google: 1, bing: 0, ai: 1, direct: 1, other: 0 });
  assert.equal(sourceClass({ referrer_host: 'www.bing.com' }), 'bing');
  assert.equal(sourceClass({ referrer_host: 'duckduckgo.com' }), 'other');
  assert.equal(sourceClass({ referrer_host: 'news.example' }), 'other');
});

test('needsCheck', () => {
  assert.deepEqual([needsCheck(5, 1), needsCheck(2, 1), needsCheck(0, 3), needsCheck(3, 1)], [true, false, true, false]);
});

test('checks name the pages where Search Console and the tracker disagree', async () => {
  const { q, map } = await setup();
  await row(q, '2026-10-01', 'busy', '/busy', 12, 100, 3);
  await row(q, '2026-10-01', 'quiet', '/quiet', 1, 100, 3);
  const { body } = await map();
  assert.deepEqual(body.checks, { '/busy': { gscClicks: 12, trackedGoogle: 0 } });
});

test('weeks has 12 entries ending with this window\'s last week', async () => {
  const { q, map } = await setup();
  await row(q, '2026-10-18', 'term', '/a', 1, 10, 4);
  await row(q, '2026-10-05', 'term', '/a', 1, 10, 8);
  await row(q, '2026-07-30', 'term', '/a', 1, 10, 20);
  const w = (await map()).body.queries[0].weeks;
  assert.equal(w.length, 12);
  assert.equal(w[11], 4, 'Oct 12 to Oct 18');
  assert.equal(w[10], 8, 'Oct 5 to Oct 11');
  assert.equal(w[0], 20, 'Jul 27 to Aug 2, the oldest week');
  assert.equal(w[5], null, 'no impressions that week');
});

test('not connected, not set up, nothing stored: the same keys, empty', async () => {
  const off = await setup(false);
  const a = (await off.map()).body;
  assert.deepEqual([a.ok, a.connected, a.queries, a.topics, a.sources, a.checks, a.center], [true, false, [], [], {}, {}, { top10: 0, scored: 0 }]);
  const none = await setup();
  const b = (await none.map()).body;
  assert.deepEqual([b.connected, b.queries, b.center], [true, [], { top10: 0, scored: 0 }]);
  assert.deepEqual([b.from, b.to, b.prevFrom, b.prevTo], ['2026-09-21', '2026-10-18', '2026-08-24', '2026-09-20']);
  const unset = await off.map('', { ...off.env, GOOGLE_OAUTH_CLIENT_SECRET: undefined });
  assert.deepEqual([unset.body.configured, unset.body.queries], [false, []]);
});

test('pages carry the position change, null with no previous impressions', async () => {
  const { q, env, cookie } = await setup();
  await row(q, '2026-10-10', 'a term', '/new', 1, 10, 5);
  await row(q, '2026-10-10', 'b term', '/old', 1, 10, 4);
  await row(q, '2026-09-10', 'b term', '/old', 1, 10, 9);
  const res = await search(new Request(`${SITE}/admin/api/content/search`, { headers: { cookie } }), env);
  const pages = Object.fromEntries(((await res.json()) as any).pages.map((p: any[]) => [p[0], p[5]]));
  assert.deepEqual(pages, { 'https://sample.test/new': null, 'https://sample.test/old': 5 });
});

// ---------- Removed and operator queries ----------

test('removed and operator queries are off the map, its topics and its center', async () => {
  const { q, env, map } = await setup();
  await row(q, '2026-10-01', 'video wall price', '/a', 1, 50, 4);
  await row(q, '2026-10-01', 'video wall install', '/a', 1, 40, 14);
  await row(q, '2026-10-01', 'Wall  Recipes', '/b', 1, 30, 3);
  for (const day of ['2026-10-01', '2026-10-02']) {
    await row(q, day, 'site:other.test', '/a', 0, 900, 2);
    await row(q, day, 'roof -inurl:blog', '/a', 0, 800, 2);
  }
  await row(q, '2026-06-01', 'site:before-the-window.test', '/a', 0, 800, 2);
  assert.equal((await map()).body.operators, 2);
  assert.deepEqual(await removeKeywords(q, env, ['wall recipes']), ['wall recipes']);
  const { body } = await map();
  assert.deepEqual(body.queries.map((x: any) => x.query), ['video wall price', 'video wall install']);
  assert.deepEqual(body.center, { top10: 1, scored: 2 });
  assert.equal(body.topics.reduce((a: number, t: any) => a + t.queries, 0), 2);
  assert.deepEqual([body.removed, body.operators], [['wall recipes'], 2]);
  assert.deepEqual(Object.keys(body.sources), ['/a'], 'and its page goes when no other query has it');
  // An operator query somebody removed by hand is on the list, so it is not counted a second time.
  await removeKeywords(q, env, ['site:other.test']);
  const b = (await map()).body;
  assert.deepEqual([b.removed, b.operators], [['site:other.test', 'wall recipes'], 1]);
  await putBack(q, ['wall recipes', 'site:other.test']);
  assert.deepEqual((await map()).body.queries.map((x: any) => x.query), ['video wall price', 'video wall install', 'Wall  Recipes']);
});

test('the next query fills the place of a removed one', async () => {
  const { q, env, map } = await setup();
  await q(`INSERT INTO a_gsc_rows SELECT '2026-10-01'::date, 'wall ' || n, 'https://sample.test/a', 'desktop', 1, 1000 - n, 0, 5 FROM generate_series(1, 101) n`, []);
  const before = (await map()).body.queries;
  assert.deepEqual([before.length, before.at(-1).query], [100, 'wall 100']);
  await removeKeywords(q, env, ['wall 1']);
  const after = (await map()).body.queries;
  assert.deepEqual([after.length, after[0].query, after.at(-1).query], [100, 'wall 2', 'wall 101']);
});

test('with every query removed the answer is connected, empty and lists them', async () => {
  const { q, env, map } = await setup();
  for (const query of ['one', 'two', 'site:other.test']) await row(q, '2026-10-01', query, '/a', 1, 10, 4);
  await removeKeywords(q, env, ['two', 'one']);
  const { status, body } = await map();
  assert.deepEqual([status, body.ok, body.connected, body.queries, body.topics, body.center], [200, true, true, [], [], { top10: 0, scored: 0 }]);
  assert.deepEqual([body.removed, body.operators], [['one', 'two'], 1]);
});

test('Search Console totals are the same before and after a removal', async () => {
  const { q, env, cookie } = await setup();
  await row(q, '2026-10-01', 'one', '/a', 1, 100, 4);
  await row(q, '2026-10-01', 'two', '/b', 3, 60, 9);
  await row(q, '2026-09-01', 'two', '/b', 3, 60, 12);
  await row(q, '2026-10-01', 'site:other.test', '/a', 1, 80, 2);
  const page = async () => (await search(new Request(`${SITE}/admin/api/content/search`, { headers: { cookie } }), env)).json() as any;
  const before = await page();
  assert.equal(before.totals.impressions, 240);
  await removeKeywords(q, env, ['one', 'two']);
  assert.deepEqual(await page(), before);
});

test('removed and operators are on every empty answer, and a site before the migration has none', async () => {
  const off = await setup(false);
  const a = (await off.map()).body;
  assert.deepEqual([a.removed, a.operators], [[], 0]);
  const { q, map } = await setup();
  const b = (await map()).body;
  assert.deepEqual([b.removed, b.operators], [[], 0]);
  await row(q, '2026-10-01', 'one', '/a', 1, 10, 4);
  await q(`DROP TABLE a_keyword_targets`, []);
  const c = (await map()).body;
  assert.deepEqual([c.queries.length, c.removed, c.operators], [1, [], 0]);
});
