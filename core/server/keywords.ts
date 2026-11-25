// Keyword targets: what to write and what to improve, from Search Console plus the paid keyword lookups (dataforseo.ts). One route,
// /admin/api/content/keywords (signed in; a change is same origin, application/json):
//   GET                          { ok, configured, error, spend: { calls, cap, via, month?, monthCap? }, targets, rejected, operators,
//                                  counts, topics, refreshedAt, refreshCalls, refreshSeeds, refreshCost, researchCost, hasSearchData }
//                                  rejected is the removed list and operators how many queries with a search operator are
//                                  left out (removed.ts, the same two as on the Keyword map). Reading costs nothing. Through
//                                  Monid (spend.via 'monid') the page counts dollars: refreshCost and researchCost are Monid's
//                                  listed prices for a refresh and for one research, and spend.month and monthCap the shared
//                                  Monid spend and cap. They are null on the direct route, which counts calls against
//                                  ANALYTICS_DATAFORSEO_MONTHLY_CALLS.
//   GET  ?keyword=               one target's card (keyword-card.ts): its numbers, why it is here, and a prompt for an agent. Free.
//                                  404 for anything that is not an open or done target
//   POST ?action=refresh        refreshes the targets. Costs keyword lookups (the page names how many first)
//   POST ?action=research        { seed }   ideas for one phrase, 1 call; the ideas are kept as targets
// Both paid actions answer with cost, the Monid dollars they spent (null on the direct route).
//   PUT                          { status: 'rejected' | 'open', keywords: [1 to REMOVE_MAX] }   removes keywords, or puts them
//                                  back: any target and any query in Search Console (removed.ts). Answers { ok, keywords, status }
//                                  with the ones it changed, 404 when that is none. At most 64 KB
//   PUT  ?keyword=               { status }   the same for one; answers { ok, keyword, status }
// A target is "improve" when the site already shows in Search Console for the keyword in the last 28 days (the page that
// earns the most impressions and the average position are kept), otherwise "write". Search Console already knows what
// ranks, so the paid API is only asked for the numbers it alone has: volume, difficulty and ideas. Targets are stored and
// refreshed on purpose, since every refresh costs calls. A removed keyword and a query with a search operator are never a
// target, a seed, a lookup or an idea; putting a removed target back restores it as it was.
// A refresh whose lookups are refused (a wrong login, the monthly limit) still keeps the Search Console targets, says why,
// and never shows the missing volumes as zero.

import { addDays } from './data.ts';
import { guardedFollow } from './guarded-fetch.ts';
import { canLookUp, cleanKeyword, keywordData, keywordSuggestions, lastFailure, listedMicro, NOT_SET as TURN_ON, remaining, spentBetween, toLookUp, usage, type KeywordRow } from './dataforseo.ts';
import { keywordCard } from './keyword-card.ts';
import { configured } from './keys.ts';
import { canEditKeywords } from './permissions.ts';
import { isOperatorQuery, keySql, keywordKey, MARKED, OPERATOR, operatorCount, putBack, REMOVE_MAX, removedKeywords, removeKeywords } from './removed.ts';
import { db, guard, json, nowOf, sameOrigin, sessionEmail, signedOut, text, type Env, type Query } from './shared.ts';
import { labelTopics, topicsOf } from './topics.ts';

export { keywordData } from './dataforseo.ts';

export const WINDOW_DAYS = 28;
/** Seeds expanded in one refresh. Each is one paid call, so this is the dial that sets what a refresh costs. */
export const SEED_COUNT = 3;
/** A Search Console query needs this many impressions in the window to become a target; fewer is noise. */
export const MIN_IMPRESSIONS = 3;
/** Already this high, the job is to hold the ranking, not to chase it. */
export const WINNING_AT = 3;
export const MAX_IMPROVE = 300;
export const MAX_WRITE = 150;
export const SEED_MIN = 3;
export const SEED_MAX = 80;
const BODY_MAX = 4096;
/** A PUT carries up to REMOVE_MAX keywords of KEY_MAX characters. */
const PUT_MAX = 65_536;
/** Said when nothing matched a keyword to remove or put back, on the page and to an agent. */
export const NOT_FOUND = 'That keyword is not in this site\'s search data. Reload the page.';

export type Action = 'write' | 'improve';
export type Status = 'open' | 'rejected' | 'done';
export interface Target {
  keyword: string; action: Action; page: string | null; position: number | null; impressions: number | null; topic: string | null; status: Status;
  volume: number | null; difficulty: number | null; cpc: number | null; score: number; refreshedAt: string;
}
interface Gsc { keyword: string; impressions: number; position: number; page: string }
interface Pick { keyword: string; action: Action; page: string | null; position: number | null; impressions: number | null }

// The rule lives in permissions.ts. It is exported from here too, so imports of it from this module keep working.
export { canEditKeywords };

const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
/** First day of the window: the 28 days ending on the newest stored day, since Search Console data ends about 3 days back. Null when nothing is stored. */
export async function windowStart(q: Query): Promise<string | null> {
  const newest = await newestDay(q);
  return newest && addDays(newest, 1 - WINDOW_DAYS);
}
/** The newest stored Search Console day, which the window ends on. Null when nothing is stored. */
async function newestDay(q: Query): Promise<string | null> {
  const r = (await q(`SELECT max(day)::text AS d FROM a_gsc_rows`, []))[0];
  return r?.d ? String(r.d).slice(0, 10) : null;
}

// ---------- Search Console, last 28 days ----------

/** Every query the site showed for in the window: impressions, the average position weighted by impressions, and the top page. */
export async function gscQueries(q: Query, env: Env): Promise<Gsc[]> {
  void env;
  const start = await windowStart(q);
  if (!start) return [];
  const rows = await q(
    `WITH p AS (
       SELECT ${keySql('query')} AS keyword, regexp_replace(page, '[?#].*$', '') AS page, sum(impressions)::int AS imp, sum(position * impressions)::float8 AS pw
       FROM a_gsc_rows WHERE day >= $1::date AND query <> '' GROUP BY 1, 2 HAVING sum(impressions) > 0)
     SELECT keyword, sum(imp)::int AS impressions, (sum(pw) / sum(imp))::float8 AS position, (array_agg(page ORDER BY imp DESC, page))[1] AS page
     FROM p GROUP BY keyword ORDER BY sum(imp) DESC, keyword LIMIT 5000`,
    [start]);
  return rows.map(r => ({ keyword: String(r.keyword), impressions: Number(r.impressions), position: Number(r.position), page: String(r.page) }));
}

/** The site's own names, so a brand term is never a seed or an idea: it expands into other people's brands. */
export async function brandTerms(q: Query, env: Env): Promise<string[]> {
  const names: string[] = [String(env.site?.name || ''), String(env.site?.domain || '').replace(/\.[a-z.]{2,}$/i, '').replace(/^www\./, '')];
  try {
    const r = (await q(`SELECT domain, brand_names FROM a_prompt_settings WHERE id = 1`, []))[0];
    if (r) { names.push(String(r.domain || '').replace(/\.[a-z.]{2,}$/i, '')); if (Array.isArray(r.brand_names)) names.push(...(r.brand_names as string[])); }
  } catch (err) { if (!missingTable(err)) throw err; }
  const out = new Set<string>();
  for (const n of names.map(x => x.toLowerCase().trim()).filter(Boolean)) {
    if (n.length >= 4) out.add(n);
    for (const t of n.split(/[^a-z0-9]+/)) if (t.length >= 5) out.add(t);
  }
  return [...out];
}
const isBrand = (keyword: string, brands: string[]) => brands.some(b => keyword.includes(b));

/** Turns a keyword into an instruction, or nothing when the site already ranks near the top for it. */
export function classify(keyword: string, gsc: Map<string, Gsc>): Pick | null {
  const g = gsc.get(keyword);
  if (!g) return { keyword, action: 'write', page: null, position: null, impressions: null };
  if (g.position < WINNING_AT) return null;
  return { keyword, action: 'improve', page: g.page, position: Math.round(g.position * 10) / 10, impressions: g.impressions };
}

// ---------- Seeds and the plan (free) ----------

const STOP_HEAD = new Set(['a', 'an', 'and', 'the', 'for', 'of', 'in', 'on', 'to', 'best', 'top', 'near', 'me', 'how', 'what', 'my', 'your']);
const headOf = (k: string) => k.split(/[^a-z0-9]+/).find(t => t.length > 2 && !STOP_HEAD.has(t)) || k;

/** Seeds spread across subjects: the top queries by impressions, one per first content word, never a brand term. */
export function pickSeeds(candidates: Gsc[], brands: string[], count = SEED_COUNT): string[] {
  const seeds: string[] = [], heads = new Set<string>();
  for (const c of candidates) {
    if (seeds.length >= count) break;
    if (c.keyword.length < 6 || !canLookUp(c.keyword) || isBrand(c.keyword, brands)) continue;
    const h = headOf(c.keyword);
    if (heads.has(h)) continue;
    heads.add(h); seeds.push(c.keyword);
  }
  return seeds;
}

const removedSet = async (q: Query) => new Set(await removedKeywords(q));
/** Removed by a person, or a query with a search operator: never a target, a seed, a lookup or an idea. */
const isLeftOut = (keyword: string, removed: Set<string>) => removed.has(keywordKey(keyword)) || isOperatorQuery(keyword);
const candidatesOf = (all: Gsc[], removed: Set<string>) =>
  all.filter(g => g.impressions >= MIN_IMPRESSIONS && g.position >= WINNING_AT && !isLeftOut(g.keyword, removed)).slice(0, MAX_IMPROVE);

const SUGGESTIONS = '/dataforseo_labs/google/keyword_suggestions/live', VOLUME = '/dataforseo_labs/google/keyword_overview/live';
/** Ideas asked for per seed, here and in research(). */
const IDEAS = 50;

/** What a refresh would do and the most it would cost, in keyword lookups and at Monid's listed prices. Free: nothing is sent. */
export async function refreshPlan(q: Query, env: Env): Promise<{ seeds: string[]; lookups: number; calls: number; micro: number }> {
  const [all, brands, removed] = await Promise.all([gscQueries(q, env), brandTerms(q, env), removedSet(q)]);
  const candidates = candidatesOf(all, removed);
  const seeds = pickSeeds(candidates, brands);
  const unknown = (await toLookUp(q, env, candidates.map(c => c.keyword))).missing.length, lookups = unknown ? 1 : 0;
  return { seeds, lookups, calls: seeds.length + lookups, micro: seeds.length * listedMicro(SUGGESTIONS, IDEAS) + lookups * listedMicro(VOLUME, unknown) };
}

// ---------- Writing targets ----------

async function upsert(q: Query, env: Env, picks: Pick[]): Promise<{ added: number; updated: number }> {
  if (!picks.length) return { added: 0, updated: 0 };
  const keys = picks.map(p => p.keyword);
  const had = new Set((await q(`SELECT keyword FROM a_keyword_targets WHERE keyword = ANY($1::text[])`, [keys])).map(r => String(r.keyword)));
  // status is not in the update list: a rejected target stays rejected, a finished one stays finished.
  await q(
    `INSERT INTO a_keyword_targets (keyword, action, page, position, impressions, refreshed_at)
     SELECT k, a, p, pos, i, $6::timestamptz FROM unnest($1::text[], $2::text[], $3::text[], $4::real[], $5::int[]) AS t(k, a, p, pos, i)
     ON CONFLICT (keyword) DO UPDATE SET action = EXCLUDED.action, page = EXCLUDED.page, position = EXCLUDED.position, impressions = EXCLUDED.impressions, refreshed_at = EXCLUDED.refreshed_at`,
    [keys, picks.map(p => p.action), picks.map(p => p.page), picks.map(p => p.position), picks.map(p => p.impressions), nowOf(env).toISOString()]);
  const added = keys.filter(k => !had.has(k)).length;
  return { added, updated: keys.length - added };
}

const scoreOf = (action: Action, volume: number | null, difficulty: number | null, impressions: number | null): number => {
  const v = volume ?? 0;
  if (action === 'improve') return Math.round(v * 2 + (impressions ?? 0));
  return Math.round((difficulty ?? 50) <= 40 ? v * 1.2 : v * 0.3);
};

export async function listTargets(q: Query, env: Env, opts: { status?: Status | 'all'; limit?: number } = {}): Promise<Target[]> {
  const rows = await q(
    `SELECT t.keyword, t.action, t.page, t.position, t.impressions, t.topic, t.status, t.refreshed_at, k.volume, k.difficulty, k.cpc
     FROM a_keyword_targets t LEFT JOIN a_keywords k ON k.keyword = t.keyword
     WHERE ($1::text = 'all' OR t.status = $1::text) AND (t.status <> 'open' OR t.keyword !~* $2::text)`, [opts.status || 'open', OPERATOR]);
  const num = (v: unknown) => (v == null ? null : Number(v));
  const out: Target[] = rows.map(r => {
    const volume = num(r.volume), difficulty = num(r.difficulty), impressions = num(r.impressions), action = r.action as Action;
    return {
      keyword: String(r.keyword), action, page: r.page ? String(r.page) : null, position: num(r.position), impressions, topic: r.topic ? String(r.topic) : null,
      status: r.status as Status, volume, difficulty, cpc: num(r.cpc), score: scoreOf(action, volume, difficulty, impressions), refreshedAt: new Date(r.refreshed_at as string).toISOString()
    };
  });
  out.sort((a, b) => b.score - a.score || a.keyword.localeCompare(b.keyword));
  return opts.limit ? out.slice(0, opts.limit) : out;
}

// ---------- Refresh and research (paid) ----------

/**
 * Search Console remembers the address a page had when people found it, so an "improve" target can name a URL the site
 * now redirects away from. Each improve page is read once and, when it ends on a different page that answers 200, the
 * target names that page instead. A page that cannot be read (an error, a refusal, a 404) is left as it was, so a failed
 * check never changes the advice. At most PAGE_CHECKS pages, four at a time, each within PAGE_CHECK_MS.
 */
const PAGE_CHECKS = 40, PAGE_CHECK_MS = 6000;
export async function servedPages(env: Env, picks: Pick[]): Promise<void> {
  const pages = [...new Set(picks.filter(p => p.action === 'improve' && p.page && /^https?:\/\//i.test(p.page)).map(p => p.page as string))].slice(0, PAGE_CHECKS);
  const now = new Map<string, string>();
  let next = 0;
  const worker = async () => {
    while (next < pages.length) {
      const page = pages[next++]!, ac = new AbortController(), timer = setTimeout(() => ac.abort(), PAGE_CHECK_MS);
      try {
        const r = await guardedFollow(env, page, { signal: ac.signal, headers: { accept: 'text/html' } });
        if (r) {
          try { await r.res.body?.cancel(); } catch { /* nothing to free */ }
          const same = (u: string) => { try { const a = new URL(u), b = new URL(page); return a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '') && a.hostname.replace(/^www\./, '') === b.hostname.replace(/^www\./, ''); } catch { return true; } };
          if (r.res.status >= 200 && r.res.status < 300 && !same(r.url)) now.set(page, r.url.split('#')[0]!.slice(0, 500));
        }
      } catch { /* an unreadable page keeps its address */ } finally { clearTimeout(timer); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, pages.length) }, worker));
  for (const p of picks) if (p.page && now.has(p.page)) p.page = now.get(p.page)!;
}

export interface Refreshed { added: number; updated: number; calls: number; error: string | null; capped: boolean; message: string | null }

/**
 * Refreshes the targets. Every Search Console query the site ranks 3 or lower for becomes "improve". Up to SEED_COUNT
 * seeds (the strongest queries, one per subject) are expanded into ideas the site does not rank for, which become "write".
 * Volumes for what is still missing come in one bulk call. The first refusal ends the paid part, and the
 * Search Console targets are kept either way.
 */
export async function refreshTargets(q: Query, env: Env): Promise<Refreshed> {
  const [all, brands, before, removed] = await Promise.all([gscQueries(q, env), brandTerms(q, env), usage(q, env), removedSet(q)]);
  const gsc = new Map(all.map(g => [g.keyword, g]));
  const candidates = candidatesOf(all, removed);
  let error: string | null = null, capped = false;
  const ideas = new Map<string, number>();
  if (configured(env, 'dataforseo')) {
    for (const seed of pickSeeds(candidates, brands)) {
      const r = await keywordSuggestions(q, env, seed, IDEAS);
      if (!r.ok) { error = r.error; capped = /monthly limit/.test(r.error); break; }
      for (const i of r.ideas) ideas.set(i.keyword, i.volume ?? 0);
    }
    if (!error) {
      const r = await keywordData(q, env, candidates.map(c => c.keyword));
      if (r.error) { error = r.error; capped = /monthly limit/.test(r.error); }
    }
  } else error = TURN_ON;

  const picks: Pick[] = [];
  for (const g of candidates) { const p = classify(g.keyword, gsc); if (p) picks.push(p); }
  if (!error) await servedPages(env, picks);
  const writes = [...ideas.entries()].filter(([k]) => !gsc.has(k) && !isBrand(k, brands) && !isLeftOut(k, removed)).sort((a, b) => b[1] - a[1]).slice(0, MAX_WRITE);
  for (const [k] of writes) picks.push({ keyword: k, action: 'write', page: null, position: null, impressions: null });
  const res = await upsert(q, env, picks);
  // An improve target the site no longer ranks for is stale advice. Write targets and rejected ones are kept.
  // Not when Search Console returned nothing at all: that is a sync gap, not a site that stopped ranking.
  if (all.length) await q(`DELETE FROM a_keyword_targets WHERE action = 'improve' AND status = 'open' AND NOT (keyword = ANY($1::text[]))`, [picks.map(p => p.keyword)]);
  await labelTopics(q);
  const calls = (await usage(q, env)).calls - before.calls;
  return { ...res, calls, error, capped, message: !all.length && !picks.length ? 'Search Console has no queries for the last 28 days yet, so there was nothing to expand from.' : null };
}

export interface Idea extends Pick { volume: number | null; difficulty: number | null; cpc: number | null }
export async function research(q: Query, env: Env, seedRaw: string): Promise<{ ideas: Idea[]; calls: number; error: string | null; capped: boolean }> {
  const seed = cleanKeyword(seedRaw);
  const none = (error: string) => ({ ideas: [], calls: 0, error, capped: false });
  if (seed.length < SEED_MIN) return none(`Write a phrase of at least ${SEED_MIN} characters.`);
  if (seed.length > SEED_MAX) return none(`Keep the phrase to ${SEED_MAX} characters or fewer.`);
  if (!configured(env, 'dataforseo')) return none(TURN_ON);
  const [gscAll, brands, before, removed] = await Promise.all([gscQueries(q, env), brandTerms(q, env), usage(q, env), removedSet(q)]);
  const gsc = new Map(gscAll.map(g => [g.keyword, g]));
  const r = await keywordSuggestions(q, env, seed, IDEAS);
  const calls = (await usage(q, env)).calls - before.calls;
  if (!r.ok) return { ideas: [], calls, error: r.error, capped: /monthly limit/.test(r.error) };
  const ideas: Idea[] = [];
  for (const i of r.ideas) {
    if (isBrand(i.keyword, brands) || isLeftOut(i.keyword, removed)) continue;
    const p = classify(i.keyword, gsc);
    if (p) ideas.push({ ...p, volume: i.volume, difficulty: i.difficulty, cpc: i.cpc });
  }
  await upsert(q, env, ideas);
  await labelTopics(q);
  return { ideas, calls, error: null, capped: false };
}

// ---------- The route ----------

const refuse = (status: number, message: string, field?: string) => json({ ok: false, message, ...(field ? { field } : {}) }, status);
const NOT_SET = 'Add MONID_API_KEY in your hosting settings first.';

export async function view(q: Query, env: Env) {
  const [open, rejected, topics, plan, use, error, newest] = await Promise.all([
    listTargets(q, env, { limit: 500 }), removedKeywords(q), topicsOf(q), refreshPlan(q, env), usage(q, env), lastFailure(q), newestDay(q)
  ]);
  const operators = newest ? await operatorCount(q, addDays(newest, 1 - WINDOW_DAYS), newest, rejected) : 0;
  // A row removing made is dated when it was removed, which is not a refresh.
  const at = (await q(`SELECT max(refreshed_at) AS at FROM a_keyword_targets WHERE NOT (${MARKED})`, []))[0]?.at;
  const monid = use.via === 'monid';
  return {
    ok: true, configured: configured(env, 'dataforseo'), error, spend: use, targets: open, rejected, operators,
    counts: { write: open.filter(t => t.action === 'write').length, improve: open.filter(t => t.action === 'improve').length },
    topics, refreshedAt: at ? new Date(at as string).toISOString() : null, refreshCalls: plan.calls, refreshSeeds: plan.seeds,
    refreshCost: monid ? plan.micro / 1e6 : null, researchCost: monid ? listedMicro(SUGGESTIONS, IDEAS) / 1e6 : null, hasSearchData: newest !== null
  };
}

async function readBody(request: Request, max: number): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; res: Response }> {
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return { ok: false, res: refuse(415, 'Send application/json.') };
  const raw = await request.text();
  if (raw.length > max) return { ok: false, res: refuse(413, 'That request is too large.') };
  try {
    const body = raw.trim() ? JSON.parse(raw) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return { ok: true, body: body as Record<string, unknown> };
  } catch { return { ok: false, res: refuse(400, 'Send the request as a JSON object.') }; }
}

async function route(request: Request, env: Env): Promise<Response> {
  const method = request.method, url = new URL(request.url);
  if (!['GET', 'POST', 'PUT'].includes(method)) return text('Use GET, POST or PUT.', 405, { allow: 'GET, POST, PUT' });
  if (method !== 'GET' && !sameOrigin(request)) return refuse(403, 'Change keywords from the dashboard page.');
  const email = await sessionEmail(request, env);
  if (!email) return signedOut();
  const q = db(env);
  if (method === 'GET') {
    const one = url.searchParams.get('keyword');
    if (one === null) return json(await view(q, env));
    const card = await keywordCard(q, env, request, one, await listTargets(q, env, { status: 'all' }), await newestDay(q));
    return card ? json(card) : refuse(404, 'That keyword is not a target. Reload the page.');
  }
  if (!canEditKeywords(email)) return refuse(403, 'You cannot change keywords.');
  const read = await readBody(request, method === 'PUT' ? PUT_MAX : BODY_MAX);
  if (!read.ok) return read.res;
  const action = url.searchParams.get('action') || '';
  if (method === 'PUT') {
    const { status, keywords: list } = read.body, one = keywordKey(url.searchParams.get('keyword'));
    if (status !== 'rejected' && status !== 'open') return refuse(400, 'status must be rejected or open.', 'status');
    if (!one && (!Array.isArray(list) || !list.length || list.length > REMOVE_MAX || !list.every(k => typeof k === 'string' && keywordKey(k)))) return refuse(400, `Say which keywords, as a list of 1 to ${REMOVE_MAX}.`, 'keywords');
    const wanted = one ? [one] : list as string[];
    const changed = status === 'open' ? await putBack(q, wanted) : await removeKeywords(q, env, wanted);
    if (!changed.length) return refuse(404, NOT_FOUND);
    return json(one ? { ok: true, keyword: one, status } : { ok: true, keywords: changed, status });
  }
  if (action === 'refresh') {
    if (!configured(env, 'dataforseo')) return refuse(409, NOT_SET);
    const before = await usage(q, env);
    const r = await refreshTargets(q, env);
    const after = await usage(q, env);
    return json({ ok: true, ...r, cost: spentBetween(before, after), spend: after, remaining: await remaining(q, env) });
  }
  if (action === 'research') {
    const seed = typeof read.body.seed === 'string' ? read.body.seed : '';
    if (!configured(env, 'dataforseo')) return refuse(409, NOT_SET);
    const before = await usage(q, env);
    const r = await research(q, env, seed);
    const after = await usage(q, env), cost = spentBetween(before, after);
    if (r.error && !r.calls && !cost && !r.capped) return refuse(400, r.error, 'seed');
    return json({ ok: !r.error, ...(r.error ? { message: r.error } : {}), ideas: r.ideas, calls: r.calls, cost, capped: r.capped, spend: after }, r.error ? 502 : 200);
  }
  return refuse(400, 'That is not a keywords request.');
}

export async function keywords(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    try { return await route(request, env); }
    catch (err) {
      if (missingTable(err)) return refuse(503, 'Keywords need the database migration. Run it (INSTALL.md step 3), then reload.');
      throw err;
    }
  });
}

export type { KeywordRow };
export default keywords;
