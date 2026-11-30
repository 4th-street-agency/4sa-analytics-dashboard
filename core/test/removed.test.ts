// The removed list (removed.ts): one list for the Keyword map and Keywords, kept in a_keyword_targets as status 'rejected'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOperatorQuery, kept, KEY_MAX, keySql, keywordKey, OPERATOR, operatorCount, putBack, removedKeywords, removeKeywords } from '../server/removed.ts';
import type { Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW } from './helpers.ts';

const row = (q: Query, query: string, impressions = 10, day = '2026-10-10') =>
  q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ($1::date, $2::text, 'https://sample.test/a', 'MOBILE', 0, $3::int, 0, 8)`, [day, query, impressions]);
const target = (q: Query, keyword: string, action = 'improve', position: number | null = 8, impressions: number | null = 40) =>
  q(`INSERT INTO a_keyword_targets (keyword, action, page, position, impressions, topic, status, refreshed_at) VALUES ($1::text, $2::text, 'https://sample.test/a', $3::real, $4::int, 'walls', 'open', '2026-10-01T12:00:00Z')`,
    [keyword, action, position, impressions]);
const stored = (q: Query) => q(`SELECT keyword, action, position, impressions, topic, status FROM a_keyword_targets ORDER BY keyword`, []);

const OPERATORS = ['site:a.test', 'site:a.test wire instructions -filetype:pdf', 'roof -site:a.test', '"inurl:admin"', 'Site:A.test', 'news after:2024-01-01'];
const NORMAL = ['website:foo', 'construction site: rules', 'led wall before: after photos', 'ratio 16:9 wall', 'https://sample.test/a', 'near me'];

test('operator queries are told apart from normal ones, in JS and in Postgres', async () => {
  const { q } = await newDb();
  for (const [list, want] of [[OPERATORS, true], [NORMAL, false]] as const) {
    for (const k of list) {
      assert.equal(isOperatorQuery(k), want, k);
      assert.equal((await q(`SELECT $1::text ~* $2::text AS yes`, [k, OPERATOR]))[0]!.yes, want, `${k} in Postgres`);
    }
  }
});

test('keywordKey: lower, white space runs to one space, trimmed, the same in Postgres', async () => {
  const { q } = await newDb();
  for (const raw of ['Wall  Recipes', '  wall\trecipes \n', 'wall recipes', 'x'.repeat(KEY_MAX + 90), 'a' + ' b'.repeat(KEY_MAX)]) {
    const key = keywordKey(raw);
    assert.ok(key.length <= KEY_MAX);
    assert.equal((await q(`SELECT ${keySql('$1::text')} AS k`, [raw]))[0]!.k, key);
  }
  assert.equal(keywordKey('  Wall \t  Recipes '), 'wall recipes');
  assert.equal(keywordKey(undefined), '');
  assert.equal(keywordKey('y'.repeat(180)).length, 180, 'a long keyword is whole, where cleanKeyword cuts at 120');
});

test('a removed query that was never a target is stored, listed once, and put back leaves no row', async () => {
  const { q } = await newDb(), env = makeEnv(q);
  await row(q, 'wall recipes');
  assert.deepEqual(await removeKeywords(q, env, ['Wall  Recipes', 'wall recipes']), ['wall recipes']);
  assert.deepEqual(await removeKeywords(q, env, ['wall recipes']), ['wall recipes'], 'removing it again changes nothing and is no error');
  assert.deepEqual(await stored(q), [{ keyword: 'wall recipes', action: 'improve', position: null, impressions: null, topic: null, status: 'rejected' }]);
  assert.deepEqual(await removedKeywords(q), ['wall recipes']);
  assert.deepEqual(await putBack(q, ['Wall Recipes']), ['wall recipes']);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_keyword_targets`, []))[0]!.n, 0);
  assert.deepEqual(await removedKeywords(q), []);
  assert.deepEqual(await putBack(q, ['wall recipes']), [], 'nothing left to put back');
});

test('a query Search Console stored with capitals or double spaces can be removed', async () => {
  const { q } = await newDb(), env = makeEnv(q);
  await row(q, 'Wall   Recipes');
  assert.deepEqual(await removeKeywords(q, env, ['Wall   Recipes']), ['wall recipes']);
  assert.deepEqual(await q(`SELECT query FROM a_gsc_rows WHERE ${kept('query', 1, 2)}`, [await removedKeywords(q), OPERATOR]), []);
});

test('a key stored before this release with double, leading or trailing spaces is removed, hides, and is put back', async () => {
  // Before 0.15.0 a removed key was lower(query), white space and all.
  const { q } = await newDb(), env = makeEnv(q);
  const legacy = (keyword: string, action: string, position: number | null, status: string) =>
    q(`INSERT INTO a_keyword_targets (keyword, action, page, position, impressions, topic, status, refreshed_at) VALUES ($1::text, $2::text, NULL, $3::real, NULL, NULL, $4::text, '2026-10-01T12:00:00Z')`, [keyword, action, position, status]);
  await legacy('wall  recipes', 'improve', null, 'rejected');
  await legacy(' wall paint ', 'improve', 9, 'rejected');
  await row(q, 'Wall  Recipes'); await row(q, 'wall recipes'); await row(q, 'wall paint'); await row(q, 'wall art');
  const shown = async () => (await q(`SELECT DISTINCT query FROM a_gsc_rows WHERE ${kept('query', 1, 2)} ORDER BY query`, [await removedKeywords(q), OPERATOR])).map(r => r.query);
  assert.deepEqual(await removedKeywords(q), ['wall paint', 'wall recipes'], 'listed by the one spelling');
  assert.deepEqual(await shown(), ['wall art'], 'and hidden');
  assert.deepEqual(await removeKeywords(q, env, ['wall recipes', 'Wall Paint']), ['wall paint', 'wall recipes'], 'removing again changes nothing');
  assert.equal((await stored(q)).length, 2, 'and adds no second row');
  assert.deepEqual(await putBack(q, ['wall recipes', 'wall paint']), ['wall paint', 'wall recipes']);
  assert.deepEqual((await stored(q)).map(r => [r.keyword, r.status]), [[' wall paint ', 'open']], 'the marked row is gone, the target is open as it was');
  assert.deepEqual(await shown(), ['Wall  Recipes', 'wall art', 'wall paint', 'wall recipes']);
  // An open target stored the old way is removed in place, not doubled.
  assert.deepEqual(await removeKeywords(q, env, ['wall paint']), ['wall paint']);
  assert.deepEqual((await stored(q)).map(r => [r.keyword, r.status]), [[' wall paint ', 'rejected']]);
  assert.deepEqual(await removedKeywords(q), ['wall paint']);
});

test('a removed target keeps its numbers and comes back open', async () => {
  const { q } = await newDb(), env = makeEnv(q);
  await target(q, 'wall price');
  assert.deepEqual(await removeKeywords(q, env, ['wall price']), ['wall price']);
  assert.equal((await stored(q))[0]!.status, 'rejected');
  assert.deepEqual(await putBack(q, ['wall price']), ['wall price']);
  assert.deepEqual(await stored(q), [{ keyword: 'wall price', action: 'improve', position: 8, impressions: 40, topic: 'walls', status: 'open' }], 'as it was');
  // A write target has no position either. Its action tells it apart from a row made by removing, so it comes back too.
  await target(q, 'wall ideas', 'write', null, null);
  await removeKeywords(q, env, ['wall ideas']);
  assert.deepEqual(await putBack(q, ['wall ideas']), ['wall ideas']);
  assert.equal((await stored(q)).find(r => r.keyword === 'wall ideas')!.status, 'open');
  assert.deepEqual(await putBack(q, ['wall ideas']), [], 'an open target is not put back');
});

test('a 180 character query is removed and put back whole', async () => {
  const { q } = await newDb(), env = makeEnv(q), long = 'video wall '.repeat(20).slice(0, 180).trim(), other = long.slice(0, 130).trim();
  assert.ok(long.length > 170);
  await row(q, long);
  await row(q, other);
  assert.deepEqual(await removeKeywords(q, env, [long]), [long]);
  assert.deepEqual(await removedKeywords(q), [long], 'not cut at 120');
  const left = await q(`SELECT query FROM a_gsc_rows WHERE ${kept('query', 1, 2)} ORDER BY 1`, [await removedKeywords(q), OPERATOR]);
  assert.deepEqual(left.map(r => r.query), [other], 'the whole query matches the row it came from, and only that one');
  assert.deepEqual(await putBack(q, [long]), [long]);
  assert.equal((await stored(q)).length, 0);
});

test('an unknown keyword is not stored', async () => {
  const { q } = await newDb(), env = makeEnv(q);
  await row(q, ''); // Google's anonymized query is not a keyword
  assert.deepEqual(await removeKeywords(q, env, ['never heard of it', '', '   ']), []);
  assert.deepEqual(await removeKeywords(q, env, []), []);
  assert.equal((await stored(q)).length, 0);
});

test('two people removing the same topic at once, or a stale page: no error, no duplicate', async () => {
  const { q } = await newDb(), env = makeEnv(q), topic = ['wall a', 'wall b', 'wall c'];
  for (const k of topic) await row(q, k);
  await target(q, 'wall b');
  const [a, b] = await Promise.all([removeKeywords(q, env, topic), removeKeywords(q, env, [...topic].reverse())]);
  assert.deepEqual([a, b], [topic, topic]);
  assert.deepEqual((await stored(q)).map(r => [r.keyword, r.status]), topic.map(k => [k, 'rejected']));
  // A stale page removes a query whose rows have left Search Console since: it is on the list already, so no error.
  await q(`DELETE FROM a_gsc_rows`, []);
  assert.deepEqual(await removeKeywords(q, env, ['wall a', 'gone since']), ['wall a']);
  const [c, d] = await Promise.all([putBack(q, topic), putBack(q, topic)]);
  assert.deepEqual([...c, ...d].sort(), topic, 'each is put back by one of them');
  assert.deepEqual((await stored(q)).map(r => r.keyword), ['wall b']);
});

test('operatorCount counts each operator query once, in the window, and not the ones removed by hand', async () => {
  const { q } = await newDb(), env = makeEnv(q);
  for (const [query, n, day] of [['site:a.test', 4, '2026-10-10'], ['site:a.test', 4, '2026-10-11'], ['inurl:b', 2, '2026-10-10'], ['filetype:pdf roof', 3, '2026-10-10'],
    ['site:old.test', 9, '2026-01-01'], ['site:none.test', 0, '2026-10-10'], ['roof', 5, '2026-10-10']] as const) await row(q, query, n, day);
  assert.equal(await operatorCount(q, '2026-09-21', '2026-10-18', []), 3);
  await removeKeywords(q, env, ['inurl:b']);
  assert.equal(await operatorCount(q, '2026-09-21', '2026-10-18', await removedKeywords(q)), 2);
});

test('no table reads as nothing removed', async () => {
  const { q } = await newDb();
  await q(`DROP TABLE a_keyword_targets`, []);
  assert.deepEqual(await removedKeywords(q), []);
});

test('a row made by removing is dated now; a removed target keeps its own date', async () => {
  const { q } = await newDb(), env = makeEnv(q);
  await row(q, 'wall recipes');
  await target(q, 'wall price');
  await removeKeywords(q, env, ['wall recipes', 'wall price']);
  const at = Object.fromEntries((await q(`SELECT keyword, refreshed_at FROM a_keyword_targets`, [])).map(r => [r.keyword, new Date(r.refreshed_at as string).toISOString()]));
  assert.deepEqual(at, { 'wall recipes': NOW.toISOString(), 'wall price': '2026-10-01T12:00:00.000Z' });
});
