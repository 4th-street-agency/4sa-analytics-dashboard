// Keyword data: the DataForSEO endpoints, through Monid on MONID_API_KEY by default, or on the client's own login (DATAFORSEO_LOGIN and
// DATAFORSEO_PASSWORD) when that is set, which then wins. Every call costs money, so the caps and the cache come before
// the features.
//   call(q, env, path, body)            direct: one POST to https://api.dataforseo.com/v3 with Basic auth. Refused before it
//                                       is sent when the month's calls are used up (ANALYTICS_DATAFORSEO_MONTHLY_CALLS,
//                                       default 200); counted once it is sent, whatever the answer.
//                                       Monid: one Monid run per task (MONID_DATAFORSEO maps the paths), refused before it
//                                       starts when the shared Monid cap (ANALYTICS_MONID_MONTHLY_CAP) would be passed, and
//                                       recorded as Monid spend in dollars. The call count does not apply on this route.
//   keywordData(q, env, keywords)       volume, cost per click and difficulty per keyword, from a_keywords when it is under
//                                       KEYWORD_TTL_DAYS old, else one bulk call for the rest
//   keywordSuggestions / rankedKeywords / domainOverview / bulkAuthority   the Labs and Backlinks calls the features use
//   lastFailure(q)                      the last failure, which the Connections row and Keywords show, in the pages' words
//   usage(q, env)                       { calls, cap, via } for the pages; through Monid also { month, monthCap }: this
//                                       month's Monid spend and the shared cap, in dollars, since the call count is not used
//   listedMicro(path, results)          Monid's listed price for one call, so a page can say what an action costs first
// The last failure is kept in a_jobs under id 'dataforseo' (error and last_run_at) and cleared by the next success, so a
// login that is set but wrong shows on the Connections row and on the pages, and never reads as "no keywords".
// A 401 means the login is wrong. A call that was refused by the cap is not a failure of the login and leaves it alone.
import { route } from './keys.ts';
import { capMicro } from './prompts.ts';
import { dataforseoCap, reserve, spent } from './spend.ts';
import { nowOf, ourNames, type Env, type Query } from './shared.ts';
import { paidRun } from './via-monid.ts';

export const BASE = 'https://api.dataforseo.com/v3';
export const TIMEOUT_MS = 60_000;
/** Volume and difficulty move slowly: a month-old number is still true. */
export const KEYWORD_TTL_DAYS = 30;
/** The one job id this client records its last failure under. It has no scheduled run. */
export const JOB_ID = 'dataforseo';
/** United States, English: every current site is US local. These become settings when that stops being true. */
const LOCATION_CODE = 2840;
const LOCATION_NAME = 'United States';
const LANGUAGE_CODE = 'en';
/** The Backlinks calls take at most 1000 targets in one. Keyword lookups have their own limits (LOOKUP_MAX). */
export const BULK_MAX = 1000;
/** Cached keyword rows older than this came from Google Ads, which carries no difficulty (see keywordData). */
const LABS_METRICS_FROM = '2026-11-11T16:00:00.000Z';

export const LOGIN_WRONG = 'Keyword data did not accept the login. Check its settings in your hosting.';
export const NOT_SET = 'Add MONID_API_KEY in your hosting settings to turn this on.';

export interface Task { status_code?: number; status_message?: string; result?: unknown }
export type Called = { ok: true; tasks: Task[] } | { ok: false; error: string; capped?: boolean; login?: boolean };

/** Said when the month's lookups are used up, on the pages and to an agent. The pages read "monthly limit" as capped. */
export const capMessage = (env: Env): string => { const n = dataforseoCap(env); return `The monthly limit of ${n.toLocaleString('en-US')} keyword ${n === 1 ? 'lookup' : 'lookups'} is reached. They start again on the 1st.`; };

/** Records the failure (message) or clears it (null). A write that fails here never hides the call's own answer. */
async function setFailure(q: Query, env: Env, message: string | null): Promise<void> {
  const at = nowOf(env).toISOString();
  try {
    await q(
      `INSERT INTO a_jobs (id, last_run_at, last_ok_at, error) VALUES ($1::text, $2::timestamptz, $3::timestamptz, $4::text)
       ON CONFLICT (id) DO UPDATE SET last_run_at = EXCLUDED.last_run_at, last_ok_at = COALESCE(EXCLUDED.last_ok_at, a_jobs.last_ok_at), error = EXCLUDED.error`,
      [JOB_ID, at, message === null ? at : null, message]
    );
  } catch { console.error('analytics: could not record the keyword data status'); }
}

export async function lastFailure(q: Query): Promise<string | null> {
  const r = (await q(`SELECT error FROM a_jobs WHERE id = $1::text`, [JOB_ID]))[0];
  return r?.error ? ourNames(String(r.error)) : null;
}

const MSG_MAX = 200;
const plain = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MSG_MAX).replace(/\.$/, '');
// DataForSEO answers 200 with an error code in the body, so the HTTP status alone says nothing. 40100 and 40101 are
// its codes for a login it does not know.
const LOGIN_CODES = new Set([40100, 40101]);

type Body = { status_code?: number; status_message?: string; tasks?: Task[] };

/** The status codes in a DataForSEO answer: the tasks when every code is 20000, else why not. */
function readBody(json: Body, viaMonid: boolean): { ok: true; tasks: Task[] } | { ok: false; error: string; login?: boolean } {
  // Through Monid the login is Monid's own, so a login code is Monid's problem, not a setting to check here.
  const login = (code: unknown) => !viaMonid && LOGIN_CODES.has(Number(code));
  if (login(json.status_code)) return { ok: false, error: LOGIN_WRONG, login: true };
  if (json.status_code && json.status_code !== 20000) return { ok: false, error: `Keyword data answered with an error (${json.status_code}): ${plain(json.status_message) || 'unknown'}.` };
  // Only objects are tasks: a null or a number in the list is left out instead of throwing after the call was paid for.
  const tasks = (Array.isArray(json.tasks) ? json.tasks : []).filter((t): t is Task => !!t && typeof t === 'object' && !Array.isArray(t));
  for (const t of tasks) {
    if (login(t.status_code)) return { ok: false, error: LOGIN_WRONG, login: true };
    if (t.status_code && t.status_code !== 20000) return { ok: false, error: `Keyword data answered with a task error (${t.status_code}): ${plain(t.status_message) || 'unknown'}.` };
  }
  return { ok: true, tasks };
}

// ---------- Through Monid ----------

/**
 * The DataForSEO paths this package calls and their Monid endpoints, with Monid's listed price in micro dollars: a flat
 * fee per call plus a price per result (per keyword idea, ranked keyword or target). shape says what one task's result
 * is: list (one row per keyword, Google Ads volume) or items (Labs and Backlinks: [{ items: [...] }]).
 */
export const MONID_DATAFORSEO: Record<string, { endpoint: string; flatMicro: number; perMicro: number; shape: 'list' | 'items' }> = {
  '/keywords_data/google_ads/search_volume/live': { endpoint: '/keywords/google-ads-search-volume', flatMicro: 90_000, perMicro: 0, shape: 'list' },
  '/dataforseo_labs/google/keyword_overview/live': { endpoint: '/labs/keyword-overview', flatMicro: 12_000, perMicro: 120, shape: 'items' },
  '/dataforseo_labs/google/keyword_suggestions/live': { endpoint: '/labs/keyword-suggestions', flatMicro: 12_000, perMicro: 120, shape: 'items' },
  '/dataforseo_labs/google/ranked_keywords/live': { endpoint: '/labs/ranked-keywords', flatMicro: 12_000, perMicro: 120, shape: 'items' },
  '/dataforseo_labs/google/domain_rank_overview/live': { endpoint: '/labs/domain-rank-overview', flatMicro: 12_000, perMicro: 120, shape: 'items' },
  '/backlinks/bulk_ranks/live': { endpoint: '/backlinks/bulk-ranks', flatMicro: 24_000, perMicro: 36, shape: 'items' },
  '/backlinks/bulk_backlinks/live': { endpoint: '/backlinks/bulk-backlinks', flatMicro: 24_000, perMicro: 36, shape: 'items' },
  '/backlinks/bulk_referring_domains/live': { endpoint: '/backlinks/bulk-referring-domains', flatMicro: 24_000, perMicro: 36, shape: 'items' }
};

/** Monid's listed price for one call to a path, asking for this many results, in micro dollars. 0 for a path Monid does not run. */
export function listedMicro(path: string, results: number): number {
  const m = MONID_DATAFORSEO[path];
  return m ? m.flatMicro + m.perMicro * Math.max(0, results) : 0;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Monid's output for one DataForSEO task, as the answer the direct path reads ({ status_code, tasks: [{ result }] }).
 * UNVERIFIED until a real paid run: Monid publishes no output schema, so this is tolerant. Output that already looks
 * like DataForSEO's raw answer (tasks, or one task with result) passes through; an unwrapped result (the result array,
 * one result object, or a bare list of rows or items) is wrapped so the parsers below see the shape they expect.
 */
export function monidBody(output: unknown, shape: 'list' | 'items'): Body | null {
  let o: unknown = output;
  for (let i = 0; i < 2 && isObj(o) && !('tasks' in o) && !('result' in o) && !('items' in o) && 'data' in o; i++) o = o.data;
  const one = (result: unknown[]): Body => ({ status_code: 20000, tasks: [{ status_code: 20000, result }] });
  if (isObj(o) && Array.isArray(o.tasks)) return o as Body;
  if (isObj(o) && 'result' in o && (Array.isArray(o.result) || o.result === null)) return { status_code: 20000, tasks: [o as Task] };
  if (Array.isArray(o)) {
    if (shape === 'list') return one(o);
    return one(o.length && o.every(x => isObj(x) && Array.isArray(x.items)) ? o : [{ items: o }]);
  }
  if (isObj(o)) {
    if (Array.isArray(o.items) || shape === 'list') return one([o]);
    return one([{ items: [o] }]);
  }
  return null;
}

/** How many results a task's answer carries, for the per result part of the listed price. */
function resultCount(tasks: Task[], shape: 'list' | 'items'): number {
  let n = 0;
  for (const t of tasks) if (isObj(t)) for (const r of Array.isArray(t.result) ? t.result : []) n += shape === 'list' ? (isObj(r) ? 1 : 0) : isObj(r) && Array.isArray(r.items) ? r.items.length : 0;
  return n;
}

/** One Monid run per task, under the shared Monid cap. The DataForSEO call count is not used on this route. */
async function viaMonid(q: Query, env: Env, path: string, body: unknown[]): Promise<Called> {
  const m = MONID_DATAFORSEO[path];
  if (!m) return { ok: false, error: 'This keyword lookup is not available through Monid.' };
  const fail = async (error: string, login = false): Promise<Called> => { await setFailure(q, env, error); return { ok: false, error, ...(login ? { login: true } : {}) }; };
  const tasks: Task[] = [];
  for (const task of body) {
    const input = isObj(task) ? task : {};
    const asked = Array.isArray(input.targets) ? input.targets.length : Array.isArray(input.keywords) ? input.keywords.length : Math.max(1, Number(input.limit) || 1);
    const r = await paidRun(env, {
      q, provider: 'dataforseo', endpoint: m.endpoint, input, label: 'Keyword data', timeoutMs: TIMEOUT_MS,
      holdMicro: m.flatMicro + m.perMicro * asked,
      priceMicro: out => { const b = monidBody(out, m.shape); return m.flatMicro + m.perMicro * (b ? resultCount(b.tasks || [], m.shape) : asked); }
    });
    if (!r.ok) {
      // A call the cap refused is not a failure of the key and leaves the last failure alone.
      if (r.kind === 'capped') return { ok: false, capped: true, error: r.error };
      return fail(r.error, r.kind === 'key');
    }
    const json = monidBody(r.output, m.shape);
    if (!json) return fail('Keyword data sent an answer that could not be read.');
    const read = readBody(json, true);
    if (!read.ok) return fail(read.error);
    tasks.push(...read.tasks);
  }
  await setFailure(q, env, null);
  return { ok: true, tasks };
}

export async function call(q: Query, env: Env, path: string, body: unknown[]): Promise<Called> {
  const how = route(env, 'dataforseo');
  if (!how) return { ok: false, error: NOT_SET };
  if (how === 'monid') return viaMonid(q, env, path, body);
  // The call is counted before it starts, in one statement that also checks the cap (spend.ts reserve), so parallel calls
  // cannot pass the limit together. It is never given back: a call that may have reached DataForSEO is billable.
  if (!(await reserve(q, env, 'dataforseo', 1, 0))) return { ok: false, capped: true, error: capMessage(env) };
  const auth = Buffer.from(`${String(env.DATAFORSEO_LOGIN).trim()}:${String(env.DATAFORSEO_PASSWORD).trim()}`).toString('base64');
  const f = env.fetch || fetch;
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await f(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Basic ${auth}` }, body: JSON.stringify(body), signal: ac.signal });
  } catch {
    // The call may have reached DataForSEO, so it stays counted against the month.
    const error = ac.signal.aborted ? `Keyword data did not answer within ${TIMEOUT_MS / 1000} seconds.` : 'Keyword data could not be reached.';
    await setFailure(q, env, error);
    return { ok: false, error };
  } finally { clearTimeout(timer); }
  const fail = async (error: string, login = false): Promise<Called> => { await setFailure(q, env, error); return { ok: false, error, ...(login ? { login: true } : {}) }; };
  if (res.status === 401) return fail(LOGIN_WRONG, true);
  let json = null as Body | null;
  try { json = (await res.json()) as Body; } catch { /* handled below */ }
  if (!res.ok) return fail(`Keyword data answered ${res.status}${json?.status_message ? `: ${plain(json.status_message)}` : ''}.`);
  if (!json) return fail('Keyword data sent an answer that could not be read.');
  const read = readBody(json, false);
  if (!read.ok) return fail(read.error, !!read.login);
  await setFailure(q, env, null);
  return { ok: true, tasks: read.tasks };
}

export interface Usage {
  calls: number; cap: number; via: 'direct' | 'monid' | null;
  /** Through Monid: this month's Monid spend and the shared cap, in dollars (every Monid feature counts). */
  month?: number; monthCap?: number;
}
/** How many calls are used and allowed this month, for the page, and through Monid the dollars spent and the cap. */
export async function usage(q: Query, env: Env): Promise<Usage> {
  const via = route(env, 'dataforseo'), calls = (await spent(q, env, 'dataforseo')).units, cap = dataforseoCap(env);
  if (via !== 'monid') return { calls, cap, via };
  return { calls, cap, via, month: (await spent(q, env, 'monid')).micro / 1e6, monthCap: capMicro(env) / 1e6 };
}
/** The Monid dollars spent between two usage() readings, or null on the direct route. */
export const spentBetween = (before: Usage, after: Usage): number | null =>
  after.via === 'monid' ? Math.max(0, Math.round(((after.month ?? 0) - (before.month ?? 0)) * 1e6)) / 1e6 : null;

/** Calls still left this month. */
export async function remaining(q: Query, env: Env): Promise<number> {
  const u = await usage(q, env);
  return Math.max(0, u.cap - u.calls);
}

// ---------- Keyword data, cached in a_keywords ----------

export interface KeywordRow { keyword: string; volume: number | null; difficulty: number | null; cpc: number | null; intent: string | null; fetchedAt: string }
export const cleanKeyword = (k: unknown): string => String(k ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => { const n = num(v); return n === null ? null : Math.round(n); };

interface Metrics { keyword: string; volume: number | null; difficulty: number | null; cpc: number | null; intent: string | null }

/** Writes metrics to the cache in one statement. A value DataForSEO did not send keeps what was stored before. */
export async function storeKeywords(q: Query, env: Env, rows: Metrics[]): Promise<void> {
  if (!rows.length) return;
  await q(
    `INSERT INTO a_keywords (keyword, volume, difficulty, cpc, intent, fetched_at)
     SELECT k, v, d, c, i, $6::timestamptz FROM unnest($1::text[], $2::int[], $3::int[], $4::real[], $5::text[]) AS t(k, v, d, c, i)
     ON CONFLICT (keyword) DO UPDATE SET volume = EXCLUDED.volume, difficulty = COALESCE(EXCLUDED.difficulty, a_keywords.difficulty),
       cpc = COALESCE(EXCLUDED.cpc, a_keywords.cpc), intent = COALESCE(EXCLUDED.intent, a_keywords.intent), fetched_at = EXCLUDED.fetched_at`,
    [rows.map(r => r.keyword), rows.map(r => r.volume), rows.map(r => r.difficulty), rows.map(r => r.cpc), rows.map(r => r.intent), nowOf(env).toISOString()]
  );
}

export async function cachedKeywords(q: Query, env: Env, keywords: string[]): Promise<Map<string, KeywordRow>> {
  const out = new Map<string, KeywordRow>();
  if (!keywords.length) return out;
  const since = new Date(nowOf(env).getTime() - KEYWORD_TTL_DAYS * 86_400_000).toISOString();
  for (let i = 0; i < keywords.length; i += 5000) {
    const rows = await q(
      `SELECT keyword, volume, difficulty, cpc, intent, fetched_at FROM a_keywords WHERE keyword = ANY($1::text[]) AND fetched_at > $2::timestamptz`,
      [keywords.slice(i, i + 5000), since]
    );
    for (const r of rows) out.set(String(r.keyword), rowOf(r));
  }
  return out;
}

export const rowOf = (r: Record<string, unknown>): KeywordRow => ({
  keyword: String(r.keyword), volume: int(r.volume), difficulty: int(r.difficulty), cpc: num(r.cpc), intent: r.intent ? String(r.intent) : null,
  fetchedAt: new Date(r.fetched_at as string).toISOString()
});

/**
 * The published limits of the lookup (Labs keyword_overview): at most 700 phrases, each 1 to 80 characters and up to 10
 * words. One phrase outside them and the whole request is refused, so no phrase gets a number. They are the only limits
 * published, so no other character is taken out: a phrase the provider refuses for another reason is named in its own words.
 */
export const LOOKUP_MAX = 700, PHRASE_MAX = 80, WORDS_MAX = 10;
export const canLookUp = (k: string): boolean => {
  const s = k.replace(/\s+/g, ' ').trim();
  return s.length >= 1 && s.length <= PHRASE_MAX && s.split(' ').length <= WORDS_MAX;
};

/** What is cached for a set of keywords, and the ones a lookup would be sent for now (free, at most LOOKUP_MAX). */
export async function toLookUp(q: Query, env: Env, keywords: string[]): Promise<{ rows: Map<string, KeywordRow>; missing: string[] }> {
  const wanted = [...new Set(keywords.map(cleanKeyword).filter(Boolean))];
  const rows = await cachedKeywords(q, env, wanted);
  // A row stored before keyword data came from Labs has no difficulty (Google Ads never sent one), so it is read again once.
  const labs = nowOf(env).toISOString() >= LABS_METRICS_FROM;
  const stale = (r: KeywordRow | undefined) => !r || (labs && r.difficulty === null && r.fetchedAt < LABS_METRICS_FROM);
  return { rows, missing: wanted.filter(k => canLookUp(k) && stale(rows.get(k))).slice(0, LOOKUP_MAX) };
}

/**
 * Metrics for a set of keywords, cache first. Only keywords not cached in the last KEYWORD_TTL_DAYS are fetched, in one
 * bulk call (toLookUp says which; a phrase too long to look up is never sent and never stored as having no number). Returns
 * what it has: a failed fetch gives the cached rows and the reason, so the page can say the numbers are missing rather than
 * showing zero. calls is how many calls this used (0 or 1).
 */
export async function keywordData(q: Query, env: Env, keywords: string[]): Promise<{ rows: Map<string, KeywordRow>; error: string | null; calls: number }> {
  const { rows, missing } = await toLookUp(q, env, keywords);
  if (!missing.length) return { rows, error: null, calls: 0 };
  // Labs keyword_overview, not Google Ads search volume: Google Ads carries no keyword difficulty at all (Difficulty read
  // "No data" on every row) and sends no number for most niche phrases, where Labs sends both, for a tenth of the price.
  const r = await call(q, env, '/dataforseo_labs/google/keyword_overview/live', [{ keywords: missing, location_code: LOCATION_CODE, language_code: LANGUAGE_CODE }]);
  if (!r.ok) return { rows, error: r.error, calls: 0 };
  const got = new Map<string, Metrics>();
  for (const it of labsItems(r.tasks[0])) {
    const keyword = cleanKeyword(it.keyword);
    if (!keyword) continue;
    got.set(keyword, { keyword, volume: int(it.keyword_info?.search_volume), difficulty: int(it.keyword_properties?.keyword_difficulty), cpc: num(it.keyword_info?.cpc),
      intent: it.search_intent_info?.main_intent ? String(it.search_intent_info.main_intent) : null });
  }
  // A keyword DataForSEO has no number for is cached as having none, so it is not paid for again within the month.
  const store = missing.map(k => got.get(k) || { keyword: k, volume: null, difficulty: null, cpc: null, intent: null });
  await storeKeywords(q, env, store);
  const at = nowOf(env).toISOString();
  for (const m of store) rows.set(m.keyword, { ...m, fetchedAt: at });
  return { rows, error: null, calls: 1 };
}

// ---------- Labs and Backlinks ----------

const labsItems = (t: Task | undefined): Array<Record<string, any>> => {
  const first = isObj(t) && Array.isArray(t.result) ? (t.result as unknown[])[0] : null;
  // Only objects are items: a null or a number in the list is left out instead of throwing after the call was paid for.
  return isObj(first) && Array.isArray(first.items) ? (first.items as unknown[]).filter(isObj) as Array<Record<string, any>> : [];
};
export const bareHost = (input: string): string =>
  String(input ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '');

export interface Idea { keyword: string; volume: number | null; difficulty: number | null; cpc: number | null; intent: string | null }

/** Long-tail phrases that contain the seed, with volume above zero. One call. They are cached as keyword data too. */
export async function keywordSuggestions(q: Query, env: Env, seed: string, limit = 50): Promise<{ ok: true; ideas: Idea[] } | { ok: false; error: string }> {
  const r = await call(q, env, '/dataforseo_labs/google/keyword_suggestions/live', [{
    keyword: seed, location_code: LOCATION_CODE, language_code: LANGUAGE_CODE, limit,
    filters: [['keyword_info.search_volume', '>', 0]], order_by: ['keyword_info.search_volume,desc']
  }]);
  if (!r.ok) return r;
  const ideas: Idea[] = [];
  for (const i of labsItems(r.tasks[0])) {
    const keyword = cleanKeyword(i.keyword);
    if (!keyword) continue;
    ideas.push({ keyword, volume: int(i.keyword_info?.search_volume), difficulty: int(i.keyword_properties?.keyword_difficulty), cpc: num(i.keyword_info?.cpc), intent: i.search_intent_info?.main_intent ? String(i.search_intent_info.main_intent) : null });
  }
  await storeKeywords(q, env, ideas);
  return { ok: true, ideas };
}

export interface Ranked { keyword: string; position: number; volume: number | null; difficulty: number | null; cpc: number | null; url: string | null; traffic: number | null }

/** What a domain ranks for in the top 100, best traffic first. One call. */
export async function rankedKeywords(q: Query, env: Env, domain: string, limit: number): Promise<{ ok: true; keywords: Ranked[] } | { ok: false; error: string }> {
  const r = await call(q, env, '/dataforseo_labs/google/ranked_keywords/live', [{
    target: bareHost(domain), location_code: LOCATION_CODE, language_code: LANGUAGE_CODE, limit,
    filters: [['ranked_serp_element.serp_item.rank_absolute', '<=', 100]], order_by: ['ranked_serp_element.serp_item.etv,desc']
  }]);
  if (!r.ok) return r;
  const keywords: Ranked[] = [];
  const seen = new Set<string>();
  for (const i of labsItems(r.tasks[0])) {
    const serp = i.ranked_serp_element?.serp_item, keyword = cleanKeyword(i.keyword_data?.keyword), position = int(serp?.rank_absolute);
    if (!keyword || !position || seen.has(keyword)) continue;
    seen.add(keyword);
    keywords.push({
      keyword, position, volume: int(i.keyword_data?.keyword_info?.search_volume), difficulty: int(i.keyword_data?.keyword_properties?.keyword_difficulty),
      cpc: num(i.keyword_data?.keyword_info?.cpc), url: serp?.url ? String(serp.url).slice(0, 500) : serp?.relative_url ? String(serp.relative_url).slice(0, 500) : null, traffic: int(serp?.etv)
    });
  }
  return { ok: true, keywords };
}

/** The headline organic numbers for a domain. One call. */
export async function domainOverview(q: Query, env: Env, domain: string): Promise<{ ok: true; organicKeywords: number | null; organicTraffic: number | null } | { ok: false; error: string }> {
  const r = await call(q, env, '/dataforseo_labs/google/domain_rank_overview/live', [{ target: bareHost(domain), location_code: LOCATION_CODE, language_code: LANGUAGE_CODE }]);
  if (!r.ok) return r;
  const m = labsItems(r.tasks[0])[0]?.metrics?.organic;
  return { ok: true, organicKeywords: int(m?.count), organicTraffic: int(m?.etv) };
}

export interface Authority { domain: string; rank: number | null; backlinks: number | null; referringDomains: number | null }

/**
 * Authority for many domains: three bulk calls however many domains there are. The rank is on a 0 to 100 scale. The
 * Backlinks API is a separate DataForSEO subscription, so a plain account may be refused here; the reason comes back.
 */
export async function bulkAuthority(q: Query, env: Env, domains: string[]): Promise<{ ok: true; rows: Authority[] } | { ok: false; error: string }> {
  const targets = [...new Set(domains.map(bareHost).filter(Boolean))].slice(0, BULK_MAX);
  if (!targets.length) return { ok: true, rows: [] };
  const one = async (path: string, extra: Record<string, unknown>) => {
    const r = await call(q, env, path, [{ targets, ...extra }]);
    if (!r.ok) return r;
    const by = new Map<string, Record<string, any>>();
    for (const i of labsItems(r.tasks[0])) if (i.target) by.set(bareHost(String(i.target)), i);
    return { ok: true as const, by };
  };
  const ranks = await one('/backlinks/bulk_ranks/live', { rank_scale: 'one_hundred' });
  if (!ranks.ok) return ranks;
  const links = await one('/backlinks/bulk_backlinks/live', {});
  if (!links.ok) return links;
  const refs = await one('/backlinks/bulk_referring_domains/live', {});
  if (!refs.ok) return refs;
  return { ok: true, rows: targets.map(domain => ({
    domain, rank: int(ranks.by.get(domain)?.rank), backlinks: int(links.by.get(domain)?.backlinks), referringDomains: int(refs.by.get(domain)?.referring_domains)
  })) };
}

export const AUTHORITY_CALLS = 3;
