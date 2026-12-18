// Target prompts: the questions a site wants AI answers to cite it for, checked through Monid on the site's own key.
// One route, /admin/api/prompts (signed in, and canEditPrompts in permissions.ts for every write):
//   GET                              the prompts with their latest check per engine, trends, who is cited instead,
//                                    the month's spend and the settings. 200 { ok: true, configured, ... } (see list())
//   GET    ?id=ID                    one prompt and its checks, newest first, with the answer excerpt and its sources, the
//                                    tracked competitors each answer names or cites, and the tone of each engine's latest
//                                    answer. Each engine's latest check also carries answer, the whole answer as the engine
//                                    gave it (up to ANSWER_MAX characters, line breaks kept), or null when it was checked
//                                    before 0.12.0 kept it, and answerMd, the same answer as markdown (up to ANSWER_MD_MAX),
//                                    or null. Every check carries picks, the businesses it recommends in order (null is not
//                                    read yet, a null entry is one the answer does not name), and place, the site's among them.
//   POST                             { text, topic?, engines? }   adds a prompt. 201 { ok: true, prompt }
//   PUT    ?id=ID                    { text?, topic?, engines?, active? }   edits, pauses or resumes it. 200 { ok: true, prompt }
//   DELETE ?id=ID                    deletes it. Its checks stay, so the month's spend does not drop. 200 { ok: true }
//   POST   ?id=ID&action=run         Run now: asks every engine of that prompt once. 200 { ok: true, results, capped }
//   POST   ?action=suggest           Suggest prompts: reads the site's home page and up to SUGGEST_PAGES key pages it links
//                                    to, and asks one AI engine for SUGGEST_COUNT buyer questions (audit.ts suggestFromSite),
//                                    on the shared Monid cap. Nothing is added or checked: the page lists them to pick from.
//                                    200 { ok, suggestions, alreadyTracked, understanding, locality, pages, cost, room };
//                                    409 no MONID_API_KEY or the cap; 502 the home page unreadable or no usable answer.
//                                    GET answers suggest: { cost, most, left, cap, error }, the listed price and what the
//                                    cap has left, so the page can say both before anything runs.
//   PUT    ?action=settings          { domain?, brands?, country?, cadence? }   what to look for. 200 { ok: true, settings }
// The scheduled sweep is the prompts job in jobs.ts (GET /admin/api/cron): each run checks a batch of the prompt and
// engine pairs that are due, and says more when pairs are left.
// Tone is read after a check, never on a read: Run now and the sweep each read the tone of the latest answers that have
// none (fillTones), with what time they have left, and store it on the answer's row. GET only reads stored tones, so
// opening a prompt never waits on an AI call; a tone not read yet is null, "Not checked". The same call reads the
// businesses the answer recommends, in order (picks), and the site's place among them, from answers kept whole.
// A refused request answers { ok: false, message, field? }. Every statement is one parameterized query.
//
// Rules: a failed call is "no answer", never "not found", and is left out of both shares. Cited and named are two
// separate shares and are never averaged. Checks stop for the month when ANALYTICS_MONID_MONTHLY_CAP (default $5) is reached.
import { randomBytes } from 'node:crypto';
import { addDays, localDate, timezone } from './data.ts';
import { check, citedAt, DEFAULT_ENGINES, ENGINES, engineOf, namedIn, type Check, type Engine, type Source } from './monid.ts';
import { competitorsIn, knownTone, listCompetitors, placeIn, placeOfSql, pointsOf, readRun, recommendedOf, runColumns, type CompetitorHit, type Picks } from './answers.ts';
import { SUGGEST_ENGINE } from './audit-ai.ts';
import { suggestFromSite } from './audit.ts';
import { publicHost } from './audit-checks.ts';
import { MONID_SCRAPE_MICRO } from './firecrawl.ts';
import { route as routeOf } from './keys.ts';
import { canEditPrompts } from './permissions.ts';
import { db, guard, hit, json, nowOf, requestHosts, sameOrigin, sessionEmail, signedOut, text, type Env, type Query, type Row } from './shared.ts';
import { registerJob, type JobContext } from './jobs.ts';
import { reserve, settle, spent as spentOn, type Hold } from './spend.ts';
import { compare, dismiss, losingOf, readWins, volumeIn } from './win.ts';

export const MAX_PROMPTS = 50;
export const TEXT_MIN = 3;
export const TEXT_MAX = 300;
export const TOPIC_MAX = 60;
export const NAMES_MAX = 8;
export const NAME_MAX = 60;
const BODY_MAX = 4096;
const ID = /^p[a-z0-9]{6,40}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const HOUR = 3_600_000, DAY = 24 * HOUR;
/** A pair is due again this long after its last answer, and a failed check is tried again after RETRY. */
const DUE: Record<string, number> = { weekly: 7 * DAY - 6 * HOUR, daily: DAY - 3 * HOUR };
const RETRY = 20 * HOUR;
/** One sweep: at most this many engine checks, this many at a time, and done before the job's deadline. */
export const SWEEP_CHECKS = 12;
const SWEEP_PARALLEL = 4;
const RUN_MS = 150_000;
const EXCERPT = 600;
/** The whole answer is kept up to this many characters (a_prompt_runs.answer, from 0.12.0). */
export const ANSWER_MAX = 20000;
/** The formatted answer (a_prompt_runs.answer_md, from 0.23.0) is kept up to this many characters, cut at a line end. */
export const ANSWER_MD_MAX = 40000;
/** The formatted answer as it is stored: whole lines under the limit, or null when the engine sent none. */
function mdToStore(md: string): string | null {
  if (md.length <= ANSWER_MD_MAX) return md || null;
  const end = md.lastIndexOf('\n', ANSWER_MD_MAX);
  return md.slice(0, end > 0 ? end : ANSWER_MD_MAX).trimEnd();
}
const HISTORY_DAYS = 120;

/** Suggest prompts: how many to ask for, and how many key pages to read beside the home page. */
export const SUGGEST_COUNT = 15;
export const SUGGEST_PAGES = 2;
/** Answers tried after one Run now, and in one sweep, at most, and only answers this recent. */
const TONE_BATCH = 12;
const SWEEP_READS = 30;
/** A sweep that ran out of time before this many tries has not shown that the provider is down. */
const FAIR_TRIES = 8;
const TONE_DAYS = 8;
/** A tone read through Monid can take 48 seconds; one starts only with this much time left. */
const TONE_MS = 50_000;
/** The sweep's reads end this long before the job's deadline, so the jobs after it start in the same call. */
const READS_LEAVE_MS = 30_000;

const engineIds = ENGINES.map(e => e.id);
const refuse = (status: number, message: string, field?: string) => json({ ok: false, message, ...(field ? { field } : {}) }, status);

/** The monthly cap in micro dollars. Anything that is not a positive amount up to $1,000 means the default, $5. */
export function capMicro(env: Env): number {
  const n = Number(String(env.ANALYTICS_MONID_MONTHLY_CAP ?? '').trim().replace(/^\$/, ''));
  return Math.round((n > 0 && n <= 1000 ? n : 5) * 1e6);
}
export const configured = (env: Env) => !!String(env.MONID_API_KEY || '').trim();

export interface Settings { domain: string; domainFrom: 'settings' | 'site' | 'host'; brands: string[]; country: string; cadence: 'weekly' | 'daily' | 'off' }
export async function readSettings(q: Query, env: Env, request: Request): Promise<Settings> {
  const r = (await q(`SELECT domain, brand_names, country, cadence FROM a_prompt_settings WHERE id = 1`, []))[0] || {};
  const host = [...requestHosts(request)][0] || '';
  const own = String(r.domain || '').trim(), site = String(env.site?.domain || '').trim().toLowerCase().replace(/^www\./, '');
  return {
    domain: own || site || host,
    domainFrom: own ? 'settings' : site ? 'site' : 'host',
    brands: Array.isArray(r.brand_names) ? (r.brand_names as string[]) : [],
    country: String(r.country || 'US'),
    cadence: r.cadence === 'daily' ? 'daily' : r.cadence === 'off' ? 'off' : 'weekly'
  };
}

/**
 * The site's name: the route's site.name when it passes one, else the first brand name on Settings, Company (the same
 * list as What the checks look for), else null. The route files INSTALL.md gives pass plain process.env, with no site.
 */
export function siteName(env: Env, s: Pick<Settings, 'brands'>): string | null {
  return String(env.site?.name || '').trim() || String(s.brands[0] || '').trim() || null;
}

// A host that is a preview or a local one: no AI answer cites it, and crawling it reads a copy of the site.
export const PREVIEW_HOST = /(\.vercel\.app|\.netlify\.app|\.pages\.dev)$|^(localhost|127\.0\.0\.1)(:\d+)?$/i;
/**
 * Why a paid read of Your site must wait, or null: Your site is still only the address the dashboard was opened on (no
 * domain saved and none in the site's config), or it is a preview address. Then a crawl, an audit or Suggest prompts
 * would pay to read the wrong site, so they refuse first and say where to set it. what names the action, as "crawled".
 */
export function siteNotSet(s: Settings, what: string): string | null {
  if (s.domainFrom !== 'host' && !PREVIEW_HOST.test(s.domain)) return null;
  return `Your site is still ${s.domain || 'not set'}, the address this dashboard was opened on, so nothing was ${what}. Set Your site to the domain you track in Settings, Connections.`;
}

/** What the checks have cost since the first of this month, in the site's time zone, in micro dollars. */
export async function spentMicro(q: Query, env: Env): Promise<number> {
  const rows = await q(
    `SELECT coalesce(sum(cost_micro), 0)::bigint AS n FROM a_prompt_runs
     WHERE checked_at >= (date_trunc('month', $1::timestamptz AT TIME ZONE $2::text) AT TIME ZONE $2::text)`,
    [nowOf(env).toISOString(), timezone(env)]
  );
  return Number(rows[0]?.n ?? 0);
}

// ---------- Checking ----------

interface Job { promptId: string; text: string; engine: Engine }
export interface Ran { promptId: string; engine: string; state: State; error: string | null }
type State = 'cited' | 'named' | 'absent' | 'none';
const stateOf = (r: { ok?: unknown; cited?: unknown; named?: unknown }): State => !r.ok ? 'none' : r.cited ? 'cited' : r.named ? 'named' : 'absent';

async function store(q: Query, env: Env, job: Job, c: Check, s: Settings): Promise<Ran> {
  const a = c.answer, pos = a ? citedAt(a.sources, s.domain) : null;
  // A name Google's feed left out and the address gave back (monid.ts blocksToMd) is named: the page shows it in the answer.
  const named = a ? namedIn([a.text, ...(a.restored ?? [])].join('\n'), s.brands) : null;
  const excerpt = a ? a.text.replace(/\s+/g, ' ').trim().slice(0, EXCERPT) : null;
  const answer = a ? a.text.replace(/\r\n?/g, '\n').trim().slice(0, ANSWER_MAX) || null : null;
  const cols = 'prompt_id, engine, checked_at, ok, error, cited, named, position, sources, brands, excerpt, cost_micro, monid_run_id, attempts';
  const vals = '$1::text, $2::text, $3::timestamptz, $4::bool, $5::text, $6::bool, $7::bool, $8::int, $9::jsonb, $10::jsonb, $11::text, $12::int, $13::text, $14::int';
  const params = [job.promptId, job.engine.id, nowOf(env).toISOString(), c.ok, c.error, a ? pos !== null : null, a ? named : null, pos,
    a ? JSON.stringify(a.sources) : null, a ? JSON.stringify(a.brands) : null, excerpt, c.costMicro, c.runId, Math.max(1, c.attempts)];
  // The columns a later migration added, newest first. A database without them keeps the check with what it has room for:
  // 0.12.0 to 0.22.x has answer and not answer_md, and before 0.12.0 there is neither.
  const text = { answer, answer_md: a ? mdToStore(a.md) : null };
  for (const extra of [['answer', 'answer_md'], ['answer'], []] as Array<Array<keyof typeof text>>) {
    try {
      await q(`INSERT INTO a_prompt_runs (${[cols, ...extra].join(', ')}) VALUES (${[vals, ...extra.map((_, i) => `$${params.length + 1 + i}::text`)].join(', ')})`, [...params, ...extra.map(c => text[c])]);
      break;
    } catch (err) {
      if (!extra.length || (err as { code?: string })?.code !== '42703') throw err;
    }
  }
  return { promptId: job.promptId, engine: job.engine.id, state: stateOf({ ok: c.ok, cited: pos !== null, named }), error: c.error };
}

/**
 * Runs the jobs a few at a time. Before each call the most it can cost (price times tries) is held against the cap,
 * in one statement on the shared ledger, so parallel calls never pass it together; the hold becomes the real cost when
 * the call returns. Jobs that would pass
 * the cap are not run and leave no row.
 */
async function runJobs(q: Query, env: Env, jobs: Job[], s: Settings, deadline: number, parallel: number): Promise<{ ran: Ran[]; capped: number }> {
  const cap = capMicro(env);
  let spent = await monidSpent(q, env), capped = 0, next = 0;
  const ran: Ran[] = [];
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++]!;
      const hold = job.engine.priceMicro * job.engine.tries;
      if (spent + hold > cap) { capped++; continue; }
      if (Date.now() + 15_000 > deadline) continue;
      spent += hold;
      // The shared Monid ledger (spend.ts) also counts the AI audit and the tone of answers. The hold is taken there in
      // one statement (reserve), so parallel workers, other requests and other features never pass the cap together.
      const shared = await sharedHold(q, env, hold);
      if (!shared) { spent -= hold; capped++; continue; }
      const c = await check(env, job.engine, job.text, s.country, deadline);
      spent += c.costMicro - hold;
      await settleShared(q, shared, c.costMicro);
      ran.push(await store(q, env, job, c, s));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, jobs.length)) }, worker));
  return { ran, capped };
}

// Before the rollup migration there is no a_spend table: then only this route's own cap applies, as before ('none').
async function sharedHold(q: Query, env: Env, micro: number): Promise<Hold | 'none' | null> {
  try { return await reserve(q, env, 'monid', 1, micro); } catch (err) { if (NOT_MIGRATED(err)) return 'none'; throw err; }
}
async function settleShared(q: Query, hold: Hold | 'none', micro: number): Promise<void> {
  if (hold === 'none') return;
  try { await settle(q, hold, 1, micro); } catch (err) { if (!NOT_MIGRATED(err)) throw err; }
}

/**
 * Reads the tone of the latest ok answer of each prompt and engine that has none yet (only answers from the last TONE_DAYS,
 * and only prompts in ids when given), a few at a time, while TONE_MS of the deadline is left. The same call reads who the
 * answer recommends, so a latest answer with its whole text and no picks yet is read too, once the database has the column.
 * Each is stored on its row (answers.ts readRun). Nothing runs without a tone route or a place to keep a tone. batch is
 * the most it tries. Many calls fail, so each run tries the unread answers in a new order: one that is always refused
 * cannot hold back the others. Returns how many it read to the end, how many are
 * still unread, and whether time ran out before FAIR_TRIES of them were tried.
 */
async function fillTones(q: Query, env: Env, s: Settings, deadline: number, { ids, batch = TONE_BATCH }: { ids?: string[]; batch?: number } = {}): Promise<{ read: number; left: number; short: boolean }> {
  if (!routeOf(env, 'embeddings')) return { read: 0, left: 0, short: false };
  const { has, col } = await runColumns(q);
  if (!has('tone')) return { read: 0, left: 0, short: false };
  const now = nowOf(env);
  const rows = await q(
    `SELECT *, count(*) OVER ()::int AS unread FROM (
       SELECT DISTINCT ON (r.prompt_id, r.engine) r.id, r.ok, r.excerpt, r.named, r.tone, ${col('answer', 'text')} AS answer, ${col('answer_md', 'text')} AS answer_md,
         ${col('picks', 'jsonb')} AS picks, ${has('picks') && has('place')} AS has_picks
       FROM a_prompt_runs r JOIN a_prompts p ON p.id = r.prompt_id AND p.deleted_at IS NULL
       WHERE r.ok AND r.checked_at >= $1::timestamptz AND ($2::text[] IS NULL OR r.prompt_id = ANY($2::text[]))
       ORDER BY r.prompt_id, r.engine, r.checked_at DESC, r.id DESC) l
     WHERE (l.tone IS NULL AND l.excerpt <> '') OR (l.has_picks AND l.picks IS NULL AND l.answer <> '') ORDER BY md5(l.id::text || $4::text) LIMIT $3::int`,
    [new Date(now.getTime() - TONE_DAYS * DAY).toISOString(), ids ?? null, batch, now.toISOString()]
  );
  const brand = s.brands[0] || s.domain;
  let next = 0, read = 0;
  const worker = async () => {
    while (next < rows.length && Date.now() + TONE_MS <= deadline) {
      const r = rows[next++]!;
      // One answer that cannot be read or stored is left for later. It never stops the others.
      try { if ((await readRun(q, env, r, brand, s.brands)).done) read++; } catch { console.error('analytics: the reading of an answer could not be stored'); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SWEEP_PARALLEL, rows.length) }, worker));
  return { read, left: Number(rows[0]?.unread ?? 0) - read, short: next < rows.length && next < FAIR_TRIES };
}

/** The prompt and engine pairs due a check, oldest first. */
async function due(q: Query, env: Env, cadence: string, limit: number): Promise<Job[]> {
  if (cadence === 'off') return [];
  const now = nowOf(env).getTime();
  const rows = await q(
    `SELECT p.id, p.text, e.engine FROM a_prompts p
     CROSS JOIN LATERAL unnest(ARRAY(SELECT DISTINCT CASE WHEN x = 'perplexity' THEN 'gemini' ELSE x END FROM unnest(p.engines) x)) AS e(engine)
     LEFT JOIN LATERAL (SELECT max(checked_at) FILTER (WHERE ok) AS last_ok, max(checked_at) AS last_any
                        FROM a_prompt_runs r WHERE r.prompt_id = p.id AND r.engine = e.engine) l ON true
     WHERE p.active AND p.deleted_at IS NULL
       AND (l.last_ok IS NULL OR l.last_ok < $1::timestamptz)
       AND (l.last_any IS NULL OR l.last_any < $2::timestamptz)
     ORDER BY coalesce(l.last_any, 'epoch'::timestamptz), p.id, e.engine
     LIMIT $3::int`,
    [new Date(now - (DUE[cadence] ?? DUE.weekly!)).toISOString(), new Date(now - RETRY).toISOString(), limit + 1]
  );
  return rows.map(r => ({ promptId: String(r.id), text: String(r.text), engine: engineOf(String(r.engine)) }))
    .filter((j): j is Job => !!j.engine);
}

// The scheduled sweep, run by the cron route under the job's lease (jobs.ts), so two sweeps never overlap. It asks for
// another run while checks are left, or while answers are left to read and this run read some or had no time to try. One that tried and read none (the
// provider is down, the cap is reached) leaves them for tomorrow.
async function sweep({ q, env, request, deadline }: JobContext): Promise<{ more: boolean; note: string }> {
  const s = await readSettings(q, env, request);
  if (s.cadence === 'off') return { more: false, note: 'Checks are off.' };
  const jobs = await due(q, env, s.cadence, SWEEP_CHECKS);
  const batch = jobs.slice(0, SWEEP_CHECKS);
  const { ran, capped } = await runJobs(q, env, batch, s, deadline, SWEEP_PARALLEL);
  const { read, left, short } = await fillTones(q, env, s, deadline - READS_LEAVE_MS, { batch: SWEEP_READS });
  const failed = ran.filter(r => r.state === 'none').length;
  return { more: jobs.length > batch.length || (left > 0 && (read > 0 || short)),
    note: `${ran.length} ${ran.length === 1 ? 'check' : 'checks'}${failed ? `, ${failed} with no answer` : ''}.${capped ? ` ${capped} held back by the monthly cap.` : ''}${read || left ? ` Read ${read} ${read === 1 ? 'answer' : 'answers'}${left ? `, ${left} left to read` : ''}.` : ''}` };
}
registerJob({ id: 'prompts', every: 'daily', enabled: configured, run: sweep });

// ---------- Reading ----------

const numOrNull = (v: unknown) => (v == null ? null : Number(v));
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const parsed = <T>(v: unknown, fallback: T): T => (v == null ? fallback : typeof v === 'string' ? JSON.parse(v) as T : v as T);
const share = (n: number, of: number) => (of ? Math.round(n / of * 1000) / 10 : null);

/** Engines as shown and checked: perplexity is retired and reads as gemini; unknown ids go; menu order; no repeats. */
export function liveEngines(list: string[]): string[] {
  const mapped = new Set(list.map(e => (e === 'perplexity' ? 'gemini' : e)));
  return engineIds.filter(e => mapped.has(e));
}
/** The mean of the answers' points (answers.ts pointsOf) times 100, rounded, or null when none counts. */
export function scoreOf(points: Array<number | null>): number | null {
  const v = points.filter((x): x is number => x !== null);
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length * 100) : null;
}
const BEST_ORDER = ['cited', 'named', 'absent', 'none', 'unchecked'];

function promptOut(r: Row) {
  return { id: String(r.id), text: String(r.text), topic: r.topic ? String(r.topic) : '', engines: liveEngines(r.engines as string[]),
    active: !!r.active, createdBy: String(r.created_by), createdAt: iso(r.created_at) };
}

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
/** What the checks cost and when the next one is due, over the active prompts and the engines each lists. Dates, not times: the cron runs once a day. */
function scheduleOf(cadence: Settings['cadence'], active: Array<{ id: string; engines: string[] }>, byPair: Map<string, Row[]>, now: Date, tz: string) {
  let perRun = 0, pairs = 0;
  const engines = new Set<string>();
  let next: number | null = null;
  const window = DUE[cadence === 'daily' ? 'daily' : 'weekly']!;
  for (const p of active) for (const e of p.engines) {
    const eng = engineOf(e);
    if (!eng) continue;
    perRun += eng.priceMicro; pairs++; engines.add(e);
    const rs = byPair.get(`${p.id}|${e}`) || [], lastOk = rs.find(r => r.ok), any = rs[0];
    const at = !lastOk ? now.getTime() : Math.max(new Date(lastOk.checked_at as string).getTime() + window, new Date(any!.checked_at as string).getTime() + RETRY);
    if (next === null || at < next) next = at;
  }
  const today = localDate(now, tz), due = next === null ? null : localDate(new Date(next), tz);
  return {
    cadence,
    nextDue: cadence === 'off' || due === null ? null : due < today ? today : due,
    perPrompt: active.length ? round(perRun / active.length / 1e6, 5) : round(DEFAULT_ENGINES.reduce((a, e) => a + (engineOf(e)?.priceMicro ?? 0), 0) / 1e6, 5),
    monthly: { weekly: round(perRun * 52 / 12 / 1e6, 4), daily: round(perRun * 365 / 12 / 1e6, 4) },
    runAll: { prompts: active.length, engines: engines.size, cost: round(perRun / 1e6, 4) }
  };
}

async function list(request: Request, env: Env, q: Query): Promise<Response> {
  const tz = timezone(env), now = nowOf(env);
  const [s, prompts, spent, tracked, suggest] = await Promise.all([
    readSettings(q, env, request),
    q(`SELECT id, text, topic, engines, active, created_by, created_at FROM a_prompts WHERE deleted_at IS NULL ORDER BY created_at, id`, []),
    // The shared ledger, which the cap is counted against, so the page's spend matches Settings, Connections.
    monidSpent(q, env),
    listCompetitors(q),
    readSettings(q, env, request).then(st => suggestQuote(q, env, st))
  ]);
  const { col } = await runColumns(q);
  const runs = await q(
    `SELECT r.prompt_id, r.engine, r.checked_at, r.ok, r.error, r.cited, r.named, r.position, r.sources, r.brands, r.excerpt, ${col('tone', 'text')} AS tone, ${col('place', 'int')} AS place, ${placeOfSql(col)} AS place_of
     FROM a_prompt_runs r JOIN a_prompts p ON p.id = r.prompt_id AND p.deleted_at IS NULL
     WHERE r.checked_at >= $1::timestamptz ORDER BY r.checked_at DESC, r.id DESC LIMIT 6000`,
    [new Date(now.getTime() - HISTORY_DAYS * DAY).toISOString()]
  );
  const own = s.domain, toneBrand = s.brands[0] || s.domain;
  const isOwn = (d: string) => !!own && (d === own || d.endsWith('.' + own));
  const byPair = new Map<string, Row[]>();
  for (const r of runs) { const k = `${r.prompt_id}|${r.engine}`; (byPair.get(k) || byPair.set(k, []).get(k)!).push(r); }

  let checks = 0, cited = 0, namedChecks = 0, named = 0, prevChecks = 0, prevCited = 0;
  let lastCheckedAt: string | null = null;
  const placed: Array<{ place: number | null; placeOf: number | null }> = [];
  const ownPath = (srcs: Source[]): string | null => {
    const m = srcs.find(x => isOwn(x.domain));
    if (!m) return null;
    try { return new URL(m.url).pathname || '/'; } catch { return null; }
  };
  const monday = (day: string) => { const dow = (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7; return addDays(day, -dow); };
  const firstWeek = addDays(monday(localDate(now, tz)), -49);
  const health = new Map<string, { of: number; answered: number; lastError: string | null; errorAt: string; lastAt: string | null }>();
  const onEngines = new Set<string>();
  const weekRows = new Map<string, { of: number; cited: number; named: number }>();
  const topicAcc = new Map<string, { prompts: number; cited: number; named: number; absent: number; none: number; points: Array<number | null> }>();
  const bump = (m: Map<string, { of: number; cited: number; named: number }>, k: string, r: Row) => {
    const t = m.get(k) || { of: 0, cited: 0, named: 0 }; t.of++; if (r.cited) t.cited++; if (r.named) t.named++; m.set(k, t);
  };
  const comp = new Map<string, { answers: number; prompts: Set<string> }>();
  const out = prompts.map(p => {
    const po = promptOut(p), latest: Record<string, unknown> = {}, instead = new Map<string, number>();
    const rivals = new Map<string, CompetitorHit>(), points: Array<number | null> = [];
    const days = new Map<string, { cited: number; named: number; ok: number }>();
    for (const e of po.engines) {
      const rs = byPair.get(`${po.id}|${e}`) || [];
      const last = rs[0];
      if (last) points.push(pointsOf({ ok: !!last.ok, cited: !!last.cited, named: !!last.named, place: numOrNull(last.place) }));
      if (last) latest[e] = { state: stateOf(last), checkedAt: iso(last.checked_at), cited: last.ok && last.cited != null ? !!last.cited : null, place: numOrNull(last.place), placeOf: numOrNull(last.place_of), position: last.position == null ? null : Number(last.position), error: last.ok ? null : String(last.error || 'No answer.'), tone: null,
        citedUrl: last.ok && last.cited ? ownPath(parsed<Source[]>(last.sources, [])) : null };
      if (po.active) {
        onEngines.add(e);
        if (last) {
          const h = health.get(e) || { of: 0, answered: 0, lastError: null, errorAt: '', lastAt: null };
          const at = iso(last.checked_at)!;
          h.of++; if (last.ok) h.answered++;
          if (!last.ok && at >= h.errorAt) { h.errorAt = at; h.lastError = String(last.error || 'No answer.'); }
          if (!h.lastAt || at > h.lastAt) h.lastAt = at;
          health.set(e, h);
        }
        const seenWeek = new Set<string>();
        for (const r of rs) {
          if (!r.ok) continue;
          const wk = monday(localDate(new Date(r.checked_at as string), tz));
          if (wk < firstWeek || seenWeek.has(wk)) continue;
          seenWeek.add(wk);
          bump(weekRows, `${wk}|${e}`, r); bump(weekRows, `${wk}|all`, r);
        }
      }
      const oks = rs.filter(r => r.ok);
      const [a, b] = oks;
      if (a && po.active) {
        checks++; if (a.cited) cited++;
        placed.push({ place: numOrNull(a.place), placeOf: numOrNull(a.place_of) });
        if (a.named !== null && a.named !== undefined) { namedChecks++; if (a.named) named++; }
        if (b) { prevChecks++; if (b.cited) prevCited++; }
      }
      if (a) {
        // The competitors the team tracks, named in the answer's text or among its sources (answers.ts). The text is the
        // stored excerpt plus the brands the engine listed, since the full answer is not kept.
        const srcs = parsed<Source[]>(a.sources, []);
        for (const h of competitorsIn(`${a.excerpt || ''} ${parsed<string[]>(a.brands, []).join(' ')}`, srcs, tracked)) {
          const o = rivals.get(h.domain);
          rivals.set(h.domain, { domain: h.domain, named: !!o?.named || h.named, cited: !!o?.cited || h.cited });
        }
        if (last === a && latest[e]) (latest[e] as Record<string, unknown>).tone = knownTone(a, toneBrand);
        const seen = new Set<string>();
        for (const src of parsed<Source[]>(a.sources, [])) {
          if (isOwn(src.domain) || seen.has(src.domain)) continue;
          seen.add(src.domain);
          instead.set(src.domain, (instead.get(src.domain) || 0) + 1);
          if (po.active) { const c = comp.get(src.domain) || { answers: 0, prompts: new Set<string>() }; c.answers++; c.prompts.add(po.id); comp.set(src.domain, c); }
        }
      }
      for (const r of oks) {
        const d = localDate(new Date(r.checked_at as string), tz);
        const t = days.get(d) || { cited: 0, named: 0, ok: 0 };
        t.ok++; if (r.cited) t.cited++; if (r.named) t.named++;
        days.set(d, t);
      }
      const at = iso(last?.checked_at);
      if (at && (!lastCheckedAt || at > lastCheckedAt)) lastCheckedAt = at;
    }
    const checkedAt = po.engines.map(e => (latest[e] as { checkedAt?: string } | undefined)?.checkedAt || '').sort().pop() || null;
    const got = po.engines.map(e => latest[e] as { state: string; position: number | null } | undefined).filter((x): x is { state: string; position: number | null } => !!x);
    const states = got.map(x => x.state);
    const best = BEST_ORDER.find(b => states.includes(b)) || 'unchecked';
    const positions = got.filter(x => x.state === 'cited' && x.position != null).map(x => x.position as number);
    if (po.active) {
      const t = topicAcc.get(po.topic) || { prompts: 0, cited: 0, named: 0, absent: 0, none: 0, points: [] };
      t.prompts++; t.points.push(...points);
      if (best === 'cited') t.cited++; else if (best === 'named') t.named++; else if (best === 'absent') t.absent++; else t.none++;
      topicAcc.set(po.topic, t);
    }
    return {
      ...po, latest, lastCheckedAt: checkedAt,
      sub: placeIn(po.text) || 'Anywhere', best, score: scoreOf(points), bestPosition: positions.length ? Math.min(...positions) : null,
      competitors: [...rivals.values()].sort((x, y) => x.domain.localeCompare(y.domain)),
      trend: [...days.entries()].sort((x, y) => x[0].localeCompare(y[0])).slice(-8).map(([day, t]) => ({ day, cited: t.cited, named: t.named, of: t.ok })),
      instead: [...instead.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, 3).map(x => x[0])
    };
  });
  const cap = capMicro(env);
  const topics = [...topicAcc.entries()].map(([topic, t]) => ({ topic, score: scoreOf(t.points), prompts: t.prompts, cited: t.cited, named: t.named, absent: t.absent, none: t.none }))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.topic.localeCompare(b.topic));
  const weeks = [...weekRows.entries()].map(([k, v]) => { const [week, engine] = k.split('|') as [string, string]; return { week, engine, of: v.of, cited: v.cited, named: v.named }; })
    .sort((a, b) => a.week.localeCompare(b.week) || (a.engine === 'all' ? -1 : b.engine === 'all' ? 1 : a.engine.localeCompare(b.engine)));
  const activeOut = out.filter(p => p.active);
  const keywords = await q(`SELECT keyword, volume FROM a_keywords WHERE volume IS NOT NULL`, []).catch(err => { if (NOT_MIGRATED(err)) return [] as Row[]; throw err; });
  const kwList = keywords.map(k => ({ keyword: String(k.keyword), volume: k.volume == null ? null : Number(k.volume) }));
  const stored = await readWins(q);
  const losing = losingOf(out, byPair, own, { volume: t => volumeIn(t, kwList), topicScore: t => topics.find(x => x.topic === t)?.score ?? null })
    .map(l => ({ ...l, dismissed: !!stored.get(l.promptId)?.dismissed }));
  const wins = Object.fromEntries([...stored.entries()].filter(([, w]) => w.gaps.length && !w.dismissed).map(([id, w]) => [id, { winnerUrl: w.winnerUrl, gaps: w.gaps, action: w.action, target: w.target, at: w.at, cost: w.cost }]));
  return json({
    ok: true,
    configured: configured(env),
    settings: s,
    engines: ENGINES.map(e => {
      const h = health.get(e.id);
      return { id: e.id, label: e.label, price: e.priceMicro / 1e6, default: DEFAULT_ENGINES.includes(e.id), on: onEngines.has(e.id),
        health: { state: !h || !h.of ? 'new' : h.answered * 2 < h.of ? 'failing' : 'ok', answered: h?.answered ?? 0, of: h?.of ?? 0, lastError: h?.lastError ?? null, lastAt: h?.lastAt ?? null } };
    }),
    schedule: scheduleOf(s.cadence, activeOut, byPair, now, tz),
    center: { cited: activeOut.filter(p => p.best === 'cited').length, of: activeOut.length },
    topics, weeks, losing, wins,
    spend: { month: spent / 1e6, cap: cap / 1e6, capped: spent >= cap },
    summary: { checks, cited, citedShare: share(cited, checks), namedChecks, named, namedShare: share(named, namedChecks),
      prevChecks, prevCitedShare: share(prevCited, prevChecks), recommended: recommendedOf(placed), lastCheckedAt },
    prompts: out,
    trackedCompetitors: tracked.length,
    competitors: [...comp.entries()].sort((x, y) => y[1].answers - x[1].answers || x[0].localeCompare(y[0])).slice(0, 12).map(([d, c]) => [d, c.answers, c.prompts.size]),
    maxPrompts: MAX_PROMPTS,
    suggest
  });
}

/** For a select over a_prompt_runs r: answer and answer_md, the whole stored answer and its formatted version, on each
 *  engine's newest row only (null on the others, and on every row before the migration that adds the column, since
 *  to_jsonb reads a column that may not exist yet). */
export const LATEST_ANSWER = ['answer', 'answer_md'].map(c => `CASE WHEN row_number() OVER (PARTITION BY r.engine ORDER BY r.checked_at DESC, r.id DESC) = 1
         THEN to_jsonb(r) ->> '${c}' END AS ${c}`).join(', ');

async function detail(request: Request, env: Env, q: Query, id: string): Promise<Response> {
  const p = (await q(`SELECT id, text, topic, engines, active, created_by, created_at FROM a_prompts WHERE id = $1::text AND deleted_at IS NULL`, [id]))[0];
  if (!p) return refuse(404, 'That prompt no longer exists. Reload the page.');
  const { col } = await runColumns(q);
  const [runs, tracked, s] = await Promise.all([
    q(`SELECT r.id, r.engine, r.checked_at, r.ok, r.error, r.cited, r.named, r.position, r.sources, r.brands, r.excerpt, r.cost_micro, r.attempts,
         ${col('tone', 'text')} AS tone, ${col('picks', 'jsonb')} AS picks, ${col('place', 'int')} AS place, ${LATEST_ANSWER}
       FROM a_prompt_runs r WHERE r.prompt_id = $1::text ORDER BY r.checked_at DESC, r.id DESC LIMIT 60`, [id]),
    listCompetitors(q),
    readSettings(q, env, request)
  ]);
  // The tone stored on each answer's row when a check read it (fillTones), or one this process already read. Never an AI
  // call here: a tone not read yet is null, "Not checked", and the next check or sweep reads it.
  const brand = s.brands[0] || s.domain;
  return json({ ok: true, prompt: promptOut(p), runs: runs.map(r => {
    const srcs = parsed<Source[]>(r.sources, []), brands = parsed<string[]>(r.brands, []);
    return {
      id: String(r.id), engine: String(r.engine), checkedAt: iso(r.checked_at), state: stateOf(r), ok: !!r.ok, error: r.ok ? null : String(r.error || 'No answer.'),
      cited: r.cited == null ? null : !!r.cited, named: r.named == null ? null : !!r.named, position: r.position == null ? null : Number(r.position),
      sources: srcs, brands, excerpt: r.excerpt ? String(r.excerpt) : '', answer: r.answer ? String(r.answer) : null,
      answerMd: r.answer_md ? String(r.answer_md) : null, place: numOrNull(r.place), picks: parsed<Picks | null>(r.picks, null),
      competitors: r.ok ? competitorsIn(`${r.excerpt || ''} ${brands.join(' ')}`, srcs, tracked) : [],
      tone: knownTone(r, brand),
      cost: Number(r.cost_micro || 0) / 1e6, attempts: Number(r.attempts || 1)
    };
  }) });
}

// ---------- Writing ----------

type Checked<T> = { ok: true; value: T } | { ok: false; message: string; field: string };
const bad = <T>(message: string, field: string): Checked<T> => ({ ok: false, message, field });

export interface PromptInput { text?: string; topic?: string | null; engines?: string[]; active?: boolean }
/** Checks a create (every field it needs) or an edit (only the fields sent). */
export function checkPrompt(raw: unknown, creating: boolean): Checked<PromptInput> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('Send the prompt as a JSON object.', 'text');
  const o = raw as Record<string, unknown>, v: PromptInput = {};
  if (creating || o.text !== undefined) {
    if (typeof o.text !== 'string' || !o.text.trim()) return bad('Write the question, as someone would ask an AI assistant.', 'text');
    const t = o.text.trim().replace(/\s+/g, ' ');
    if (t.length < TEXT_MIN) return bad(`Write at least ${TEXT_MIN} characters.`, 'text');
    if (t.length > TEXT_MAX) return bad(`Keep the question to ${TEXT_MAX} characters or fewer.`, 'text');
    if (CONTROL.test(t)) return bad('The question has a character that cannot be shown.', 'text');
    v.text = t;
  }
  if (o.topic !== undefined && o.topic !== null) {
    if (typeof o.topic !== 'string') return bad('The topic must be text.', 'topic');
    const t = o.topic.trim().replace(/\s+/g, ' ');
    if (t.length > TOPIC_MAX || CONTROL.test(t)) return bad(`Keep the topic to ${TOPIC_MAX} characters of plain text.`, 'topic');
    v.topic = t || null;
  } else if (o.topic === null) v.topic = null;
  if (creating || o.engines !== undefined) {
    const list = o.engines === undefined ? DEFAULT_ENGINES : o.engines;
    if (!Array.isArray(list) || !list.length) return bad('Pick at least one AI engine.', 'engines');
    if (list.some(e => typeof e !== 'string' || !engineIds.includes(e))) return bad(`Engines are ${engineIds.join(', ')}.`, 'engines');
    v.engines = engineIds.filter(e => list.includes(e));
  }
  if (o.active !== undefined) {
    if (typeof o.active !== 'boolean') return bad('active must be true or false.', 'active');
    v.active = o.active;
  }
  return { ok: true, value: v };
}

export interface SettingsInput { domain?: string | null; brands?: string[]; country?: string; cadence?: 'weekly' | 'daily' | 'off' }
export function checkSettings(raw: unknown): Checked<SettingsInput> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('Send the settings as a JSON object.', 'domain');
  const o = raw as Record<string, unknown>, v: SettingsInput = {};
  if (o.domain !== undefined) {
    if (o.domain !== null && typeof o.domain !== 'string') return bad('The domain must be text.', 'domain');
    const d = String(o.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
    // A public host name only (audit-checks.ts publicHost): no IP address, no localhost, no .internal or .local name.
    if (d && (d.length > 253 || !publicHost(d))) return bad('Enter the domain only, for example example.com.', 'domain');
    v.domain = d || null;
  }
  if (o.brands !== undefined) {
    const list = typeof o.brands === 'string' ? o.brands.split(',') : o.brands;
    if (!Array.isArray(list) || list.some(n => typeof n !== 'string')) return bad('List the brand names, separated by commas.', 'brands');
    const names = [...new Set((list as string[]).map(n => n.trim().replace(/\s+/g, ' ')).filter(Boolean))];
    if (names.length > NAMES_MAX) return bad(`Keep it to ${NAMES_MAX} names.`, 'brands');
    if (names.some(n => n.length < 2 || n.length > NAME_MAX || CONTROL.test(n))) return bad(`Each name is 2 to ${NAME_MAX} characters.`, 'brands');
    v.brands = names;
  }
  if (o.country !== undefined) {
    if (typeof o.country !== 'string' || !/^[A-Za-z]{2}$/.test(o.country.trim())) return bad('Use a two letter country code, such as US.', 'country');
    v.country = o.country.trim().toUpperCase();
  }
  if (o.cadence !== undefined) {
    if (o.cadence !== 'weekly' && o.cadence !== 'daily' && o.cadence !== 'off') return bad('Check weekly or daily, or turn checks off.', 'cadence');
    v.cadence = o.cadence;
  }
  return { ok: true, value: v };
}

async function readBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return { ok: false, res: refuse(415, 'Send application/json.') };
  const raw = await request.text();
  if (raw.length > BODY_MAX) return { ok: false, res: refuse(413, 'That request is too large.') };
  try { return { ok: true, body: JSON.parse(raw) }; } catch { return { ok: false, res: refuse(400, 'The request is not valid JSON.', 'text') }; }
}

const newId = (now: Date) => `p${now.getTime().toString(36)}${randomBytes(4).toString('hex')}`;
const notFound = () => refuse(404, 'That prompt no longer exists. Reload the page.');
const taken = () => refuse(409, 'That question is already tracked.', 'text');

async function create(q: Query, v: PromptInput, email: string, now: Date): Promise<Response> {
  const rows = await q(
    `INSERT INTO a_prompts (id, text, topic, engines, active, created_by, created_at)
     SELECT $1::text, $2::text, $3::text, $4::text[], true, $5::text, $6::timestamptz
     WHERE NOT EXISTS (SELECT 1 FROM a_prompts WHERE deleted_at IS NULL AND lower(text) = lower($2::text))
       AND (SELECT count(*) FROM a_prompts WHERE deleted_at IS NULL) < $7::int
     RETURNING id, text, topic, engines, active, created_by, created_at`,
    [newId(now), v.text, v.topic ?? null, v.engines, email, now.toISOString(), MAX_PROMPTS]
  );
  if (rows[0]) return json({ ok: true, prompt: promptOut(rows[0]) }, 201);
  const n = Number((await q(`SELECT count(*)::int AS n FROM a_prompts WHERE deleted_at IS NULL`, []))[0]?.n ?? 0);
  return n >= MAX_PROMPTS ? refuse(409, `This site already tracks ${MAX_PROMPTS} prompts, the most it can keep. Delete one first.`) : taken();
}

async function update(q: Query, id: string, v: PromptInput): Promise<Response> {
  const rows = await q(
    `UPDATE a_prompts SET text = coalesce($2::text, text), topic = CASE WHEN $3::bool THEN $4::text ELSE topic END,
       engines = coalesce($5::text[], engines), active = coalesce($6::bool, active)
     WHERE id = $1::text AND deleted_at IS NULL
       AND ($2::text IS NULL OR NOT EXISTS (SELECT 1 FROM a_prompts o WHERE o.id <> $1::text AND o.deleted_at IS NULL AND lower(o.text) = lower($2::text)))
     RETURNING id, text, topic, engines, active, created_by, created_at`,
    [id, v.text ?? null, v.topic !== undefined, v.topic ?? null, v.engines ?? null, v.active ?? null]
  );
  if (rows[0]) return json({ ok: true, prompt: promptOut(rows[0]) });
  const exists = (await q(`SELECT 1 FROM a_prompts WHERE id = $1::text AND deleted_at IS NULL`, [id])).length > 0;
  return exists ? taken() : notFound();
}

/** Deletes a prompt: it stops being checked and leaves the page. Its checks stay, so the month's spend does not drop. */
async function remove(q: Query, id: string, now: Date): Promise<Response> {
  const rows = await q(`UPDATE a_prompts SET deleted_at = $2::timestamptz, active = false WHERE id = $1::text AND deleted_at IS NULL RETURNING id`, [id, now.toISOString()]);
  return rows.length ? json({ ok: true }) : notFound();
}

// The page's writes, for the agent tools in mcp.ts, so an agent adds, edits and deletes a prompt and changes the
// settings through exactly the code the page uses. Each answers the same Response as the route; who is what the page
// records as the admin's email.
export { create as createPrompt, update as updatePrompt, remove as deletePrompt, saveSettings as savePromptSettings, ID as PROMPT_ID };

async function saveSettings(q: Query, env: Env, request: Request, v: SettingsInput, email: string): Promise<Response> {
  try {
    await q(
      `UPDATE a_prompt_settings SET domain = CASE WHEN $1::bool THEN $2::text ELSE domain END, brand_names = coalesce($3::text[], brand_names),
         country = coalesce($4::text, country), cadence = coalesce($5::text, cadence), updated_by = $6::text, updated_at = $7::timestamptz
       WHERE id = 1`,
      [v.domain !== undefined, v.domain ?? null, v.brands ?? null, v.country ?? null, v.cadence ?? null, email, nowOf(env).toISOString()]
    );
  } catch (err) {
    // Before the round 2 migration the cadence check allows only weekly and daily.
    if (v.cadence === 'off' && (err as { code?: string }).code === '23514') return refuse(400, 'Run the database migration to turn checks off.', 'cadence');
    throw err;
  }
  return json({ ok: true, settings: await readSettings(q, env, request) });
}

async function runNow(request: Request, env: Env, q: Query, id: string): Promise<Response> {
  if (!configured(env)) return refuse(409, 'Add MONID_API_KEY in the hosting settings first. Checks run on the site\'s own Monid account.');
  const p = (await q(`SELECT id, text, engines FROM a_prompts WHERE id = $1::text AND deleted_at IS NULL`, [id]))[0];
  if (!p) return notFound();
  const now = nowOf(env);
  if (await hit(q, `prompt-run:${id}`, 120_000, now) > 1) return refuse(429, 'This prompt was just checked. Try again in a couple of minutes.');
  if (await hit(q, 'prompt-run', HOUR, now) > 20) return refuse(429, 'Run now was used 20 times in the last hour. Try again later.');
  const s = await readSettings(q, env, request);
  const jobs = (p.engines as string[]).map(e => ({ promptId: id, text: String(p.text), engine: engineOf(e) })).filter((j): j is Job => !!j.engine);
  const deadline = Date.now() + RUN_MS;
  const { ran, capped } = await runJobs(q, env, jobs, s, deadline, jobs.length);
  // The tone of the answers just stored, while the run has time; any left over are read by the next sweep.
  if (ran.some(r => r.state !== 'none')) await fillTones(q, env, s, deadline, { ids: [id] });
  if (!ran.length && capped) return refuse(409, 'This month\'s spending cap is reached, so nothing was checked. It resets on the 1st, or raise ANALYTICS_MONID_MONTHLY_CAP.');
  return json({ ok: true, results: ran.map(r => ({ engine: r.engine, state: r.state, error: r.error })), capped });
}

/**
 * Run all now: one batch of the pairs (active prompt and live engine) with no check since `since`, oldest first. The page
 * calls again with the same `since` until `left` is 0; a closed tab leaves the rest to the schedule.
 */
async function runAll(request: Request, env: Env, q: Query, body: unknown): Promise<Response> {
  const now = nowOf(env), raw = body && typeof body === 'object' ? (body as Record<string, unknown>).since : undefined;
  const since = typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(raw) ? new Date(raw) : null;
  if (!since || Number.isNaN(since.getTime())) return refuse(400, 'Send since as an ISO time.', 'since');
  if (since.getTime() > now.getTime() + 60_000) return refuse(400, 'since is in the future.', 'since');
  if (now.getTime() - since.getTime() > 2 * HOUR) return refuse(400, 'since is more than 2 hours ago. Start Run all now again.', 'since');
  if (!configured(env)) return refuse(409, 'Add MONID_API_KEY in the hosting settings first. Checks run on the site\'s own Monid account.');
  if (await hit(q, 'prompt-run-all', HOUR, now) > 30) return refuse(429, 'Run all now was used 30 times in the last hour. Try again later.');
  const s = await readSettings(q, env, request);
  const rows = await q(
    `SELECT p.id, p.text, p.engines, (SELECT max(r.checked_at) FROM a_prompt_runs r WHERE r.prompt_id = p.id AND r.engine = e.engine) AS last_any, e.engine
     FROM a_prompts p
     CROSS JOIN LATERAL unnest(ARRAY(SELECT DISTINCT CASE WHEN x = 'perplexity' THEN 'gemini' ELSE x END FROM unnest(p.engines) x)) AS e(engine)
     WHERE p.active AND p.deleted_at IS NULL
     ORDER BY p.created_at, p.id, e.engine`, []);
  const todo = rows.filter(r => !r.last_any || new Date(r.last_any as string).getTime() < since.getTime())
    .sort((a, b) => (a.last_any ? new Date(a.last_any as string).getTime() : 0) - (b.last_any ? new Date(b.last_any as string).getTime() : 0))
    .map(r => ({ promptId: String(r.id), text: String(r.text), engine: engineOf(String(r.engine)) })).filter((j): j is Job => !!j.engine);
  const batch = todo.slice(0, SWEEP_CHECKS), left = todo.length - batch.length;
  if (!batch.length) return json({ ok: true, ran: [], left: 0, capped: 0 });
  const deadline = Date.now() + RUN_MS;
  const { ran, capped } = await runJobs(q, env, batch, s, deadline, SWEEP_PARALLEL);
  if (ran.some(r => r.state !== 'none')) await fillTones(q, env, s, deadline, { ids: [...new Set(ran.map(r => r.promptId))] });
  if (!ran.length && capped) return refuse(409, 'This month\'s spending cap is reached, so nothing was checked. It resets on the 1st, or raise ANALYTICS_MONID_MONTHLY_CAP.');
  return json({ ok: true, ran: ran.map(r => ({ promptId: r.promptId, engine: r.engine, state: r.state, error: r.error })), left, capped });
}

async function winRoute(request: Request, env: Env, q: Query, id: string, action: 'win' | 'dismiss', body: unknown, email: string): Promise<Response> {
  const p = (await q(`SELECT id, text FROM a_prompts WHERE id = $1::text AND deleted_at IS NULL`, [id]))[0];
  if (!p) return notFound();
  const winnerUrl = body && typeof body === 'object' && typeof (body as Record<string, unknown>).winnerUrl === 'string' ? String((body as Record<string, unknown>).winnerUrl).trim().slice(0, 2000) : '';
  if (!winnerUrl) return refuse(400, 'Send winnerUrl, the page that is cited instead.', 'winnerUrl');
  if (action === 'dismiss') { await dismiss(q, env, email, id, winnerUrl); return json({ ok: true }); }
  const r = await compare(q, env, request, { promptId: id, text: String(p.text), winnerUrl });
  return r.ok ? json({ ok: true, win: r.win }) : json({ ok: false, message: r.message }, r.status);
}

/** Turns one AI platform on or off for every prompt at once (Settings, AI platforms). Never leaves a prompt with none. */
async function setEngine(request: Request, env: Env, q: Query, body: unknown): Promise<Response> {
  const o = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  if (typeof o.engine !== 'string' || !engineIds.includes(o.engine)) return refuse(400, `Engines are ${engineIds.join(', ')}.`, 'engine');
  if (typeof o.on !== 'boolean') return refuse(400, 'on must be true or false.', 'on');
  const mapped = `array_replace(engines, 'perplexity', 'gemini')`;
  const rows = await q(
    `UPDATE a_prompts SET engines = ARRAY(SELECT o.id FROM unnest($2::text[]) WITH ORDINALITY AS o(id, n)
         WHERE (o.id = $1::text AND $3::bool) OR (o.id <> $1::text AND o.id = ANY(${mapped})) ORDER BY o.n)
     WHERE deleted_at IS NULL
       AND ($3::bool OR NOT EXISTS (SELECT 1 FROM a_prompts x WHERE x.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM unnest(array_replace(x.engines, 'perplexity', 'gemini')) e WHERE e <> $1::text AND e = ANY($2::text[]))))
     RETURNING id`,
    [o.engine, engineIds, o.on]
  );
  if (!rows.length) {
    const n = Number((await q(`SELECT count(*)::int AS n FROM a_prompts WHERE deleted_at IS NULL`, []))[0]?.n ?? 0);
    if (n) return refuse(409, 'Keep at least one platform on for every prompt.');
  }
  const L = await (await list(request, env, q)).json() as { engines: unknown };
  return json({ ok: true, engines: L.engines });
}

// ---------- Suggest prompts ----------

const usd = (micro: number) => `$${(micro / 1e6).toFixed(2)}`;
/** This month's spend on the shared Monid ledger (spend.ts), the total the cap is checked against, or the prompt checks
 *  alone before the rollup migration. What the Target prompts page and Settings > Connections show. */
export async function monidSpent(q: Query, env: Env): Promise<number> {
  try { return (await spentOn(q, env, 'monid')).micro; } catch (err) { if (NOT_MIGRATED(err)) return spentMicro(q, env); throw err; }
}

/**
 * What Suggest prompts costs at Monid's listed prices, before it runs: the page reads (through Monid unless
 * FIRECRAWL_API_KEY is set) and one answer from the suggesting engine. cost is the usual price, most the hold with the
 * engine's retry. left is what the shared Monid cap has left this month. error says why it cannot run, or is null.
 */
export async function suggestQuote(q: Query, env: Env, s?: Settings): Promise<{ cost: number; most: number; left: number; cap: number; error: string | null }> {
  const engine = engineOf(SUGGEST_ENGINE)!, cap = capMicro(env);
  const reads = routeOf(env, 'firecrawl') === 'monid' ? (1 + SUGGEST_PAGES) * MONID_SCRAPE_MICRO : 0;
  const cost = reads + engine.priceMicro, most = reads + engine.priceMicro * engine.tries;
  const left = Math.max(0, cap - await monidSpent(q, env));
  const error = !configured(env) ? 'Add MONID_API_KEY in the hosting settings first. Suggestions are written by an AI engine on the site\'s own Monid account.'
    : left < most ? `This month's Monid limit of ${usd(cap)} is reached, so nothing can be suggested. It resets on the 1st, or raise ANALYTICS_MONID_MONTHLY_CAP.`
    : s ? siteNotSet(s, 'read') : null;
  return { cost: cost / 1e6, most: most / 1e6, left: left / 1e6, cap: cap / 1e6, error };
}

const promptKey = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase();

async function suggest(request: Request, env: Env, q: Query): Promise<Response> {
  const [s, tracked] = await Promise.all([readSettings(q, env, request), q(`SELECT text FROM a_prompts WHERE deleted_at IS NULL`, [])]);
  const quote = await suggestQuote(q, env, s);
  if (quote.error) return refuse(409, quote.error);
  if (await hit(q, 'prompt-suggest', HOUR, nowOf(env)) > 10) return refuse(429, 'Suggest prompts was used 10 times in the last hour. Try again later.');
  const before = await monidSpent(q, env);
  const r = await suggestFromSite(q, env, request, s.domain, { count: SUGGEST_COUNT, morePages: SUGGEST_PAGES });
  const cost = Math.max(0, (await monidSpent(q, env)) - before) / 1e6;
  if (!r.prompts.length) {
    return json({ ok: false, message: r.error || 'No prompts came back. Try again.', cost }, /MONID_API_KEY|limit|cap/.test(r.error || '') ? 409 : 502);
  }
  // Only questions a prompt could be: the same checks as Add a prompt, without the ones already tracked or repeated.
  const have = new Set(tracked.map(t => promptKey(String(t.text)))), seen = new Set<string>(), suggestions: string[] = [];
  for (const t of r.prompts) {
    const c = checkPrompt({ text: t }, true), k = promptKey(t);
    if (!c.ok || have.has(k) || seen.has(k)) continue;
    seen.add(k); suggestions.push(c.value.text!);
  }
  return json({ ok: true, suggestions, alreadyTracked: r.prompts.filter(t => have.has(promptKey(t))).length, understanding: r.understanding, locality: r.locality,
    pages: r.pages, cost, room: Math.max(0, MAX_PROMPTS - tracked.length) });
}

// Postgres "undefined table": the site runs this code before the 0.8.0 migration added the prompt tables.
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';

export async function prompts(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    try {
      return await route(request, env);
    } catch (err) {
      if (NOT_MIGRATED(err)) return refuse(503, 'Target prompts need the database migration. Run it (INSTALL.md step 3), then reload.');
      throw err;
    }
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const method = request.method, url = new URL(request.url);
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) return text('Use GET, POST, PUT or DELETE.', 405, { allow: 'GET, POST, PUT, DELETE' });
  if (method !== 'GET' && !sameOrigin(request)) return refuse(403, 'Change target prompts from the dashboard page.');
  const email = await sessionEmail(request, env);
  if (!email) return signedOut();
  const q = db(env);
  const id = url.searchParams.get('id') || '', action = url.searchParams.get('action') || '';
  if (id && !ID.test(id)) return refuse(400, 'Say which prompt, as ?id=.');
  if (method === 'GET') return id ? detail(request, env, q, id) : list(request, env, q);
  if (!canEditPrompts(email)) return refuse(403, 'You cannot change target prompts.');
  if (method === 'DELETE') return id ? remove(q, id, nowOf(env)) : refuse(400, 'Say which prompt, as ?id=.');
  if (method === 'POST' && action === 'run') return id ? runNow(request, env, q, id) : refuse(400, 'Say which prompt, as ?id=.');
  if (method === 'POST' && action === 'suggest') return id ? refuse(400, 'Suggest prompts is for the whole site, not one prompt.') : suggest(request, env, q);
  const read = await readBody(request);
  if (!read.ok) return read.res;
  if (method === 'POST' && action === 'run-all' && !id) return runAll(request, env, q, read.body);
  if (method === 'POST' && (action === 'win' || action === 'dismiss')) return id ? winRoute(request, env, q, id, action, read.body, email) : refuse(400, 'Say which prompt, as ?id=.');
  if (method === 'PUT' && action === 'engines' && !id) return setEngine(request, env, q, read.body);
  if (method === 'PUT' && action === 'settings') {
    const c = checkSettings(read.body);
    return c.ok ? saveSettings(q, env, request, c.value, email) : refuse(400, c.message, c.field);
  }
  if (method === 'POST' && !id && !action) {
    const c = checkPrompt(read.body, true);
    return c.ok ? create(q, c.value, email, nowOf(env)) : refuse(400, c.message, c.field);
  }
  if (method === 'PUT' && id && !action) {
    const c = checkPrompt(read.body, false);
    return c.ok ? update(q, id, c.value) : refuse(400, c.message, c.field);
  }
  return refuse(400, 'That is not a target prompts request.');
}

export default prompts;
