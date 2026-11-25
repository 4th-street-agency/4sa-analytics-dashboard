// Removed keywords: one list for the Keyword map and Keywords, and the queries that use a search operator (site:, inurl:,
// filetype: and similar), which are left out on their own. Search Console rows are never deleted, so its totals and the
// visibility score stay what they are: a reader that should leave these out takes the list from here and filters in SQL, so
// its limit still fills.
//   keywordKey(k)             the one spelling two keywords are compared by: lowercase, runs of white space as one space,
//                             trimmed, at most KEY_MAX characters. keySql(column) is the same in Postgres
//   isOperatorQuery(k)        true when a query uses a search operator. OPERATOR is the same pattern for Postgres ~*
//   kept(column, r, o)        the condition that keeps a query: $r is the removed list, $o is OPERATOR
//   removedKeywords(q)        the removed list, sorted
//   operatorCount(q, ...)     how many operator queries a window leaves out on its own
//   removeKeywords / putBack  remove, and undo it. Each answers the keys it changed
// The list is a_keyword_targets, status 'rejected'. A removed query that was never a target gets a row of its own, marked by
// action 'improve' with no position, which a real improve target always has (MARKED). Putting it back deletes that row, and
// reopens any other as it was. Before 0.15.0 a key was lower(query), so a stored keyword is read by keySql here: one stored
// as "wall  recipes" is the key "wall recipes", is hidden, and is put back by it.
import { nowOf, type Env, type Query } from './shared.ts';

export const KEY_MAX = 500, REMOVE_MAX = 100;
/** A search operator followed by its value. One source for JS (no flag but i) and for Postgres ~*, sent as a parameter. */
export const OPERATOR = '(^|[^a-z0-9])((site|inurl|allinurl|intitle|allintitle|intext|allintext|inanchor|allinanchor|filetype|ext|cache|related):[^ ]|(before|after):[0-9]{4})';
/** The rows removing made, for a query that was never a target. isMarked is the same test on a row read. */
export const MARKED = `status = 'rejected' AND action = 'improve' AND position IS NULL`;
export const isMarked = (t: { status: string; action: string; position: number | null }): boolean => t.status === 'rejected' && t.action === 'improve' && t.position === null;

const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
// Only spaces and control characters count as white space, so JS and Postgres agree whatever the database's locale is.
export const keywordKey = (k: unknown): string =>
  [...String(k ?? '').toLowerCase().replace(/[\u0000- ]+/g, ' ').replace(/^ /, '')].slice(0, KEY_MAX).join('').replace(/ $/, '');
export const keySql = (column: string): string => `rtrim(left(ltrim(regexp_replace(lower(${column}), '[\\u0001-\\u0020]+', ' ', 'g')), ${KEY_MAX}))`;

const operator = new RegExp(OPERATOR, 'i');
export const isOperatorQuery = (k: string): boolean => operator.test(keywordKey(k));

export const kept = (column: string, removed: number, pattern: number): string =>
  `(NOT (${keySql(column)} = ANY($${removed}::text[])) AND ${keySql(column)} !~* $${pattern}::text)`;

/** Nothing is removed on a site that has not run the migration yet. */
export async function removedKeywords(q: Query): Promise<string[]> {
  try {
    return (await q(`SELECT DISTINCT ${keySql('keyword')} AS keyword FROM a_keyword_targets WHERE status = 'rejected'`, [])).map(r => String(r.keyword)).sort();
  } catch (err) { if (missingTable(err)) return []; throw err; }
}

/** The operator queries with impressions from one day to another, each counted once, that nobody removed by hand. */
export async function operatorCount(q: Query, from: string, to: string, removed: string[]): Promise<number> {
  const r = (await q(
    `SELECT count(DISTINCT ${keySql('query')})::int AS n FROM (
       SELECT query FROM a_gsc_rows WHERE day BETWEEN $1::date AND $2::date AND query <> '' GROUP BY query HAVING sum(impressions) > 0) t
     WHERE ${keySql('query')} ~* $4::text AND NOT (${keySql('query')} = ANY($3::text[]))`, [from, to, removed, OPERATOR]))[0];
  return Number(r?.n ?? 0);
}

const keysOf = (keywords: string[]) => [...new Set(keywords.map(keywordKey).filter(Boolean))].sort();

/**
 * Removes keywords: any stored target, and any query Search Console has stored. Others are not kept, so the list cannot be
 * filled with words the site never showed for. One statement, in key order, so two people removing one topic at the same
 * time cannot block each other for good, and removing what is removed already changes nothing. A row stored with an older
 * spelling of the key (older) is removed in place, so the key never has two rows.
 */
export async function removeKeywords(q: Query, env: Env, keywords: string[]): Promise<string[]> {
  const keys = keysOf(keywords);
  if (!keys.length) return [];
  const rows = await q(
    `WITH keys AS (SELECT k FROM unnest($1::text[]) AS t(k)),
     older AS (
       UPDATE a_keyword_targets x SET status = 'rejected' FROM keys WHERE x.keyword <> keys.k AND ${keySql('x.keyword')} = keys.k RETURNING keys.k AS keyword),
     added AS (
       INSERT INTO a_keyword_targets (keyword, action, page, position, impressions, status, refreshed_at)
       SELECT k, 'improve', NULL, NULL, NULL, 'rejected', $2::timestamptz FROM keys
       WHERE EXISTS (SELECT 1 FROM a_keyword_targets x WHERE x.keyword = k)
         OR (NOT EXISTS (SELECT 1 FROM a_keyword_targets x WHERE ${keySql('x.keyword')} = k)
             AND k IN (SELECT ${keySql('query')} FROM (SELECT DISTINCT query FROM a_gsc_rows WHERE query <> '') d))
       ORDER BY k
       ON CONFLICT (keyword) DO UPDATE SET status = 'rejected' RETURNING keyword)
     SELECT keyword FROM older UNION SELECT keyword FROM added`,
    [keys, nowOf(env).toISOString()]);
  return rows.map(r => String(r.keyword)).sort();
}

export async function putBack(q: Query, keywords: string[]): Promise<string[]> {
  const keys = keysOf(keywords);
  if (!keys.length) return [];
  const key = keySql('keyword');
  const gone = await q(`DELETE FROM a_keyword_targets WHERE ${key} = ANY($1::text[]) AND ${MARKED} RETURNING ${key} AS keyword`, [keys]);
  const open = await q(`UPDATE a_keyword_targets SET status = 'open' WHERE ${key} = ANY($1::text[]) AND status = 'rejected' RETURNING ${key} AS keyword`, [keys]);
  return [...new Set([...gone, ...open].map(r => String(r.keyword)))].sort();
}
