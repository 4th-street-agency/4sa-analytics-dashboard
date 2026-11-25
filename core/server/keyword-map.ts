// The Keyword map view of Search Console: GET content/search?view=map (gsc.ts read() hands off here). The top 100 queries of
// the window with their topic, subtopic, top page, a 12 week position line, the visits each page got by source and which
// pages the two counts disagree on. Free: it reads stored Search Console rows and stored tracked visits, and calls nothing.
//   queries[i]  { id, query, topic, sub, page, clicks, impressions, ctr, position, prev: { clicks, impressions, position },
//                 weeks: [12 positions, oldest first, null with no impressions], bot, score }
//   topics[i]   { topic, score, queries, clicks, impressions, position, prev }, over the queries that are not rank checkers
//   center      { top10, scored }  the queries at position 10 or better, and the queries that are scored
//   sources     { path: { google, bing, ai, direct, other } }  first touch of each session that landed on the page
//   checks      { path: { gscClicks, trackedGoogle } }  only the pages where the two disagree (needsCheck)
//   removed     the removed keywords (removed.ts). They, and the queries that use a search operator, are left out before the
//               top 100 are taken, so the next query fills the place
//   operators   how many operator queries the window left out, the removed ones aside
// Score of a query is its position band: 1 for 1 to 3, 0.6 for 4 to 10, 0.25 for 11 to 20, 0.05 for 21 to 40, 0 beyond, times 100.
// Not connected or not set up: the same keys, empty. Connected with every query removed: empty, but for removed and operators.
import { placeIn } from './answers.ts';
import { channelOf, sourceOf, type SourceFields } from './classify.ts';
import { timezone } from './data.ts';
import { kept, OPERATOR, operatorCount, removedKeywords } from './removed.ts';
import { groupTopics } from './topics.ts';
import { eventEnv, type Env, type Query, type Row } from './shared.ts';

const TOP = 100;
export const WEEKS = 12;
const r1 = (n: number) => Math.round(n * 10) / 10;
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;
const num = (v: unknown) => Number(v ?? 0) || 0;

/** What a position is worth: 1 for 1 to 3, 0.6 for 4 to 10, 0.25 for 11 to 20, 0.05 for 21 to 40, 0 beyond, null for none. */
export const posWeight = (p: number | null): number | null => (p === null ? null : p <= 3 ? 1 : p <= 10 ? 0.6 : p <= 20 ? 0.25 : p <= 40 ? 0.05 : 0);

/** A rank checking tool: it asks Google for the term, so it shows one day at position 1.0 and never a click. */
export function isRankChecker(r: { clicks: number; impressions: number; position: number; days: number }): boolean {
  return r.clicks === 0 && r.impressions >= 1 && r.position <= 1.0 && r.days === 1;
}

const COST = /\b(cost|costs|price|prices|pricing|quote|quotes|cheap|affordable)\b/;
const STOP = new Set(['a', 'an', 'and', 'the', 'for', 'of', 'in', 'on', 'to', 'as', 'is', 'are', 'with', 'your', 'my', 'best', 'top', 'near', 'me', 'how', 'what', 'do', 'does', 'can', 'vs']);
const stem = (t: string) => t.replace(/ies$/, 'y').replace(/(?<=[^s])s$/, '');
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** The part of a query that is not its topic: a place, else "Near me", else "Price", else its first other word, else "Head term". */
export function subOf(query: string, topic: string): string {
  const place = placeIn(query);
  if (place) return place;
  const q = query.toLowerCase();
  if (/\bnear me\b/.test(q)) return 'Near me';
  if (COST.test(q)) return 'Price';
  const gone = new Set(topic.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean).map(stem));
  const rest = q.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w) && !gone.has(stem(w)));
  return rest[0] ? title(rest[0]) : 'Head term';
}

/** Which of the five source groups a first touch belongs to. */
export function sourceClass(f: SourceFields): 'google' | 'bing' | 'ai' | 'direct' | 'other' {
  const channel = channelOf(f);
  if (channel === 'AI answers') return 'ai';
  if (channel === 'Direct') return 'direct';
  if (channel === 'Organic Search' || channel === 'Paid Search') {
    const name = sourceOf(channel, f).toLowerCase();
    return name.startsWith('google') ? 'google' : name.startsWith('bing') || name.startsWith('microsoft') ? 'bing' : 'other';
  }
  return 'other';
}

/** Search Console and the tracker count differently: say so only when they are far apart (3 or more, and twice the smaller, taken as at least 1). */
export function needsCheck(gscClicks: number, tracked: number): boolean {
  return Math.abs(gscClicks - tracked) >= 3 && Math.max(gscClicks, tracked) >= 2 * Math.max(Math.min(gscClicks, tracked), 1);
}

/** A page as the path both sides share: no host, no query, no trailing slash except the home page. */
export const pathOf = (url: string): string => {
  try { const u = new URL(url); return u.pathname.replace(/\/+$/, '') || '/'; } catch { return String(url).split(/[?#]/)[0]!.replace(/\/+$/, '') || '/'; }
};

export type Weeks = Array<number | null>;
/** The 12 week position line of each query, ending on to: oldest first, null for a week with no impressions. keyOf joins spellings of one query. */
export async function weekLines(q: Query, to: string, names: string[], keyOf: (query: string) => string = x => x): Promise<Map<string, Weeks>> {
  const rows = await q(
    `SELECT query, (($2::date - day) / 7)::int AS k, sum(impressions)::int AS i, sum(position::float8 * impressions) AS w
     FROM a_gsc_rows WHERE day BETWEEN ($2::date - ${WEEKS * 7 - 1}) AND $2::date AND query = ANY($1::text[]) GROUP BY query, k`, [names, to]);
  const sums = new Map<string, Array<{ i: number; w: number }>>();
  for (const r of rows) {
    const key = keyOf(String(r.query)), list = sums.get(key) || sums.set(key, Array.from({ length: WEEKS }, () => ({ i: 0, w: 0 }))).get(key)!;
    const at = list[WEEKS - 1 - num(r.k)];
    if (at) { at.i += num(r.i); at.w += num(r.w); }
  }
  return new Map([...sums].map(([key, list]) => [key, list.map(x => (x.i > 0 ? r1(x.w / x.i) : null))]));
}

export interface Sources { google: number; bing: number; ai: number; direct: number; other: number }
/** Tracked visits from one day to another that landed on each of these paths, by the source of the session's first touch. */
export async function landedOn(q: Query, env: Env, from: string, to: string, paths: Iterable<string>): Promise<Record<string, Sources>> {
  const out: Record<string, Sources> = {};
  for (const p of paths) out[p] = { google: 0, bing: 0, ai: 0, direct: 0, other: 0 };
  // One row per session, the first pageview and its first touch, grouped by landing path.
  const landed = await q(
    `SELECT path, referrer_host, utm_source, utm_medium, utm_campaign, count(*)::int AS n FROM (
       SELECT DISTINCT ON (session) path, referrer_host, utm_source, utm_medium, utm_campaign FROM a_events
       WHERE env = $1::text AND NOT is_test AND NOT is_internal AND type = 'pageview'
         AND ts >= (($2::date)::timestamp AT TIME ZONE $4::text) AND ts < ((($3::date) + 1)::timestamp AT TIME ZONE $4::text)
       ORDER BY session, ts, id) s GROUP BY path, referrer_host, utm_source, utm_medium, utm_campaign`, [eventEnv(env), from, to, timezone(env)]);
  for (const r of landed) {
    const p = pathOf(String(r.path || '/'));
    if (!out[p]) continue;
    out[p][sourceClass({ referrer_host: r.referrer_host as string | null, utm_source: r.utm_source as string | null, utm_medium: r.utm_medium as string | null, utm_campaign: r.utm_campaign as string | null })] += num(r.n);
  }
  return out;
}

const empty = (base: Record<string, unknown>) => ({
  ok: true, configured: !!base.configured, connected: !!base.connected, property: base.property ?? null,
  from: base.from, to: base.to, prevFrom: base.prevFrom, prevTo: base.prevTo,
  center: { top10: 0, scored: 0 }, topics: [], queries: [], sources: {}, checks: {}, removed: [] as string[], operators: 0
});

export async function keywordMap(q: Query, env: Env, _request: Request, base: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!base.configured || !base.connected) return empty(base);
  const from = String(base.from), to = String(base.to), prevFrom = String(base.prevFrom);
  const removed = await removedKeywords(q), operators = await operatorCount(q, from, to, removed);
  const rows = await q(
    `SELECT query, coalesce(sum(clicks) FILTER (WHERE day >= $1::date), 0)::int AS c, coalesce(sum(impressions) FILTER (WHERE day >= $1::date), 0)::int AS i,
       sum(position::float8 * impressions) FILTER (WHERE day >= $1::date) AS w, (count(DISTINCT day) FILTER (WHERE day >= $1::date))::int AS d,
       coalesce(sum(clicks) FILTER (WHERE day < $1::date), 0)::int AS pc, coalesce(sum(impressions) FILTER (WHERE day < $1::date), 0)::int AS pi,
       sum(position::float8 * impressions) FILTER (WHERE day < $1::date) AS pw
     FROM a_gsc_rows WHERE day BETWEEN $3::date AND $2::date AND query <> ''
     GROUP BY query HAVING coalesce(sum(impressions) FILTER (WHERE day >= $1::date), 0) > 0 AND ${kept('query', 4, 5)}
     ORDER BY i DESC, c DESC, query LIMIT ${TOP}`, [from, to, prevFrom, removed, OPERATOR]);
  if (!rows.length) return { ...empty(base), removed, operators };
  const names = rows.map(r => String(r.query));
  const [tops, weeksOf, targets, pageClicks] = await Promise.all([
    q(`SELECT DISTINCT ON (query) query, page FROM (SELECT query, page, sum(impressions) AS i FROM a_gsc_rows WHERE day BETWEEN $1::date AND $2::date AND query = ANY($3::text[]) GROUP BY query, page) t
       ORDER BY query, i DESC, page`, [from, to, names]),
    weekLines(q, to, names),
    q(`SELECT keyword, topic FROM a_keyword_targets WHERE status = 'open' AND topic IS NOT NULL AND keyword = ANY($1::text[])`, [names]).catch(err => { if ((err as { code?: string })?.code === '42P01') return [] as Row[]; throw err; }),
    q(`SELECT page, sum(clicks)::int AS c FROM a_gsc_rows WHERE day BETWEEN $1::date AND $2::date GROUP BY page`, [from, to])
  ]);

  const pageOf = new Map(tops.map(r => [String(r.query), pathOf(String(r.page))]));
  // The topic: an open keyword target's, else the word grouping of the rest, else Other.
  const fromTarget = new Map(targets.map(r => [String(r.keyword), String(r.topic)]));
  const grouped = new Map<string, string>();
  for (const t of groupTopics(rows.filter(r => !fromTarget.has(String(r.query))).map(r => ({ keyword: String(r.query), volume: num(r.i) })))) for (const k of t.keywords) grouped.set(k, t.topic);

  const queries = rows.map((r, n) => {
    const query = String(r.query), clicks = num(r.c), impressions = num(r.i), w = num(r.w), position = w / impressions, pi = num(r.pi);
    const topic = fromTarget.get(query) || grouped.get(query) || 'Other';
    const bot = isRankChecker({ clicks, impressions, position, days: num(r.d) });
    const weight = posWeight(position);
    return { id: `q${n + 1}`, query, topic, sub: subOf(query, topic), page: pageOf.get(query) || '/', clicks, impressions, ctr: impressions ? r4(clicks / impressions) : 0, position: r1(position),
      prev: { clicks: num(r.pc), impressions: pi, position: pi ? r1(num(r.pw) / pi) : null },
      weeks: weeksOf.get(query) || (Array(WEEKS).fill(null) as Weeks), bot, score: bot || weight === null ? null : Math.round(weight * 100),
      _w: w, _weight: weight ?? 0, _pw: num(r.pw) };
  });

  const scoredQ = queries.filter(x => !x.bot);
  const by = new Map<string, typeof scoredQ>();
  for (const x of scoredQ) (by.get(x.topic) || by.set(x.topic, []).get(x.topic)!).push(x);
  const topics = [...by.entries()].map(([topic, list]) => {
    const imp = list.reduce((a, x) => a + x.impressions, 0), pimp = list.reduce((a, x) => a + x.prev.impressions, 0);
    return { topic, score: Math.round(list.reduce((a, x) => a + x._weight * x.impressions, 0) / imp * 100), queries: list.length, clicks: list.reduce((a, x) => a + x.clicks, 0), impressions: imp,
      position: r1(list.reduce((a, x) => a + x._w, 0) / imp),
      prev: { clicks: list.reduce((a, x) => a + x.prev.clicks, 0), impressions: pimp, position: pimp ? r1(list.reduce((a, x) => a + x._pw, 0) / pimp) : null } };
  }).sort((a, b) => b.score - a.score || b.impressions - a.impressions || a.topic.localeCompare(b.topic));

  const paths = new Set(queries.map(x => x.page));
  const sources = await landedOn(q, env, from, to, paths);
  const clicksOn = new Map<string, number>();
  for (const r of pageClicks) { const p = pathOf(String(r.page)); clicksOn.set(p, (clicksOn.get(p) || 0) + num(r.c)); }
  const checks: Record<string, { gscClicks: number; trackedGoogle: number }> = {};
  for (const p of paths) {
    const g = clicksOn.get(p) || 0, t = sources[p]!.google;
    if (needsCheck(g, t)) checks[p] = { gscClicks: g, trackedGoogle: t };
  }
  return { ...empty(base), center: { top10: scoredQ.filter(x => x.position <= 10).length, scored: scoredQ.length }, topics,
    queries: queries.map(({ _w, _weight, _pw, ...x }) => x), sources, checks, removed, operators };
}
