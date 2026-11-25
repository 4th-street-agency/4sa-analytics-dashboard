// What the target prompts' answers say beyond cited and named: which competitors an answer names or cites, the
// prompts where the AI engines disagree, prompt ideas, and the tone of an answer. Read only: nothing here checks a
// prompt (prompts.ts does that); only tone() may spend Monid money, when Monid is its route.
//   competitorsIn(text, sources, competitors)   the competitors one answer names (name or alias as whole words) or cites
//                                               (their domain or a subdomain is a source): [{ domain, named, cited }]
//   listCompetitors(q)                          a_competitors, or none before the rollup migration
//   latestOk(q, endIso?)                        the latest ok answer for each active prompt and engine, optionally as of a time
//   divergence(q)                               prompts one engine cites the site for and another does not
//   promptIdeas(q, env)                         question-shaped Search Console queries with impressions, and open keyword
//                                               targets, minus what is already tracked. No AI call.
//   tone(env, text, brand?)                     'positive' | 'neutral' | 'negative' through Monid (MONID_API_KEY, the
//                                               default) or the site's own OpenAI or Gemini key (an override), or null
//                                               ("Not checked") without any of them, at the Monid cap, or when the call fails
//   readRunTone(q, env, run, brand?)            the tone of a stored answer: a_prompt_runs.tone, else read now and stored
//   knownTone(run, brand?)                      the stored tone (or one read in this process) with no AI call, for lists
//   answers                                     GET /admin/api/ai/answers?view=divergence|ideas
// A failed answer (ok = false) is "no answer": it is left out of every one of these, never read as "not cited".
import { createHash } from 'node:crypto';
import { addDays, localDate, timezone } from './data.ts';
import { route } from './keys.ts';
import { citedAt, ENGINES, namedIn, type Source } from './monid.ts';
import { kept, OPERATOR, removedKeywords } from './removed.ts';
import { paidRun, textOf } from './via-monid.ts';
import { db, guard, json, nowOf, sessionEmail, signedOut, text as plain, type Env, type Query, type Row } from './shared.ts';

const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
/** Runs a read that may come before the rollup migration: a missing table reads as nothing. */
async function orEmpty<T>(run: () => Promise<T>, empty: T): Promise<T> {
  try { return await run(); } catch (err) { if (missingTable(err)) return empty; throw err; }
}

// ---------- Competitors in an answer ----------

export interface Competitor { domain: string; name: string; aliases: string[] }
export interface CompetitorHit { domain: string; named: boolean; cited: boolean }

export function competitorsIn(answerText: string, sources: Source[], competitors: Competitor[]): CompetitorHit[] {
  const out: CompetitorHit[] = [];
  for (const c of competitors) {
    const names = [c.name, ...(c.aliases || [])].filter(n => typeof n === 'string' && n.trim());
    const named = namedIn(answerText || '', names) === true;
    const cited = citedAt(sources || [], c.domain) !== null;
    if (named || cited) out.push({ domain: c.domain, named, cited });
  }
  return out;
}

export async function listCompetitors(q: Query): Promise<Competitor[]> {
  const rows = await orEmpty(() => q(`SELECT domain, name, aliases FROM a_competitors ORDER BY domain`, []), [] as Row[]);
  return rows.map(r => ({ domain: String(r.domain), name: String(r.name), aliases: Array.isArray(r.aliases) ? (r.aliases as unknown[]).map(String) : [] }));
}

// ---------- The latest ok answers ----------

export interface LatestAnswer { promptId: string; text: string; engine: string; cited: boolean; named: boolean | null; checkedAt: string }
/**
 * The latest ok answer for each active prompt and each engine the prompt still uses. A failed check is skipped, so an
 * earlier ok answer stays the latest. asOf: only answers checked before that time.
 */
export async function latestOk(q: Query, asOf?: string): Promise<LatestAnswer[]> {
  const rows = await q(
    `SELECT DISTINCT ON (r.prompt_id, r.engine) r.prompt_id, p.text, r.engine, r.cited, r.named, r.checked_at
     FROM a_prompt_runs r
     JOIN a_prompts p ON p.id = r.prompt_id AND p.deleted_at IS NULL AND p.active AND r.engine = ANY(p.engines)
     WHERE r.ok AND r.cited IS NOT NULL AND ($1::timestamptz IS NULL OR r.checked_at < $1::timestamptz)
     ORDER BY r.prompt_id, r.engine, r.checked_at DESC, r.id DESC`,
    [asOf ?? null]
  );
  return rows.map(r => ({ promptId: String(r.prompt_id), text: String(r.text), engine: String(r.engine), cited: !!r.cited,
    named: r.named == null ? null : !!r.named, checkedAt: new Date(r.checked_at as string).toISOString() }));
}

// ---------- Engines that disagree ----------

export interface Divergence { promptId: string; cited: string[]; notCited: string[] }
const engineRank = (id: string) => { const i = ENGINES.findIndex(e => e.id === id); return i < 0 ? 99 : i; };

/** Prompts where some engines cite the site and others do not, from the latest ok answer of each engine. */
export async function divergence(q: Query): Promise<Divergence[]> {
  const byPrompt = new Map<string, { cited: string[]; notCited: string[] }>();
  for (const a of await latestOk(q)) {
    const e = byPrompt.get(a.promptId) || { cited: [], notCited: [] };
    (a.cited ? e.cited : e.notCited).push(a.engine);
    byPrompt.set(a.promptId, e);
  }
  const out: Divergence[] = [];
  for (const [promptId, e] of byPrompt) {
    if (!e.cited.length || !e.notCited.length) continue;
    out.push({ promptId, cited: e.cited.sort((a, b) => engineRank(a) - engineRank(b)), notCited: e.notCited.sort((a, b) => engineRank(a) - engineRank(b)) });
  }
  return out.sort((a, b) => b.cited.length + b.notCited.length - a.cited.length - a.notCited.length || a.promptId.localeCompare(b.promptId));
}

// ---------- Prompt ideas ----------

export const IDEAS_MAX = 10;
const IDEA_DAYS = 90;
const QUESTION = /^(who|whom|whose|what|what's|whats|where|when|why|how|which|can|could|does|do|did|is|are|was|were|should|will|would|has|have)\b/i;
const normal = (s: string) => s.toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function asQuestion(s: string): string {
  const t = s.trim().replace(/\s+/g, ' ').replace(/[?.!]+$/, '');
  return t.charAt(0).toUpperCase() + t.slice(1) + '?';
}

// A keyword is a noun phrase, not a question. These turn it into one a buyer would type into an AI assistant, with no AI
// call and no knowledge of the business: a place is split off and put last ("denver neon sign" becomes "neon sign
// companies in Denver"), and a phrase that names a kind of business is asked as "who are the best ...".
const PLACES = new Set(['alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut', 'delaware', 'florida', 'georgia', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa', 'kansas', 'kentucky', 'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan', 'minnesota', 'mississippi', 'missouri', 'montana', 'nebraska', 'nevada', 'ohio', 'oklahoma', 'oregon', 'pennsylvania', 'tennessee', 'texas', 'utah', 'vermont', 'virginia', 'washington', 'wisconsin', 'wyoming',
  'atlanta', 'austin', 'baltimore', 'boston', 'charlotte', 'chicago', 'cincinnati', 'cleveland', 'columbus', 'dallas', 'denver', 'detroit', 'houston', 'indianapolis', 'jacksonville', 'kansas city', 'las vegas', 'los angeles', 'memphis', 'mesa', 'miami', 'milwaukee', 'minneapolis', 'nashville', 'new orleans', 'new york', 'oklahoma city', 'orlando', 'philadelphia', 'phoenix', 'pittsburgh', 'portland', 'raleigh', 'sacramento', 'salt lake city', 'san antonio', 'san diego', 'san francisco', 'san jose', 'seattle', 'st louis', 'tampa', 'toledo', 'akron', 'dayton']);
const PROVIDER = /\b(installers?|companies|company|contractors?|providers?|suppliers?|vendors?|dealers?|manufacturers?|agencies|agency|specialists?|experts?|consultants?|designers?|builders?|shops?|stores?|firms?)$/;
const title = (s: string) => s.replace(/\b[a-z]/g, m => m.toUpperCase());
/** The first place from PLACES found in the text as whole words (multi word places tried first), title cased, or null. */
export function placeIn(text: string): string | null {
  const words = normal(text).split(' ');
  for (let i = 0; i < words.length; i++) {
    for (const n of [3, 2, 1]) {
      const w = words.slice(i, i + n).join(' ');
      if (words.length - i >= n && PLACES.has(w)) return title(w);
    }
  }
  return null;
}
const stripPlace = (k: string): { head: string; place: string | null } => {
  const m = /^(.*?)\s+(?:in|near|around)\s+(.+)$/.exec(k);
  if (m && PLACES.has(m[2]!)) return { head: m[1]!, place: m[2]! };
  const words = k.split(' ');
  for (const n of [3, 2, 1]) {
    if (words.length <= n) continue;
    if (PLACES.has(words.slice(0, n).join(' '))) return { head: words.slice(n).join(' '), place: words.slice(0, n).join(' ') };
    if (PLACES.has(words.slice(-n).join(' '))) return { head: words.slice(0, -n).join(' '), place: words.slice(-n).join(' ') };
  }
  return { head: k, place: null };
};
/** One key for "neon sign", "neon signs" and "neonsigns": words without a final s, run together. Near-duplicate ideas share it. */
export const ideaKey = (s: string) => normal(s).split(' ').map(w => w.replace(/s$/, '')).join('');
const SERVICE = /(installation|repair|rentals?|services?)$/;
export function naturalQuestion(keyword: string): string {
  const k = normal(keyword);
  if (!k) return '';
  const cost = /^(.*?)\s+(?:cost|prices?|pricing|quotes?)$/.exec(k);
  if (cost && cost[1]) return asQuestion(`How much does ${cost[1]} cost`);
  const near = /\s+near me$/.test(k);
  const { head: h, place } = stripPlace(near ? k.replace(/\s+near me$/, '') : k);
  const head = h.replace(/^(?:best|top)\s+/, '');
  if (!head) return asQuestion(`Who are the best companies${place ? ` in ${title(place)}` : ' near me'}`);
  const where = place ? ` in ${title(place)}` : near ? ' near me' : '';
  if (SERVICE.test(head)) return asQuestion(`Who offers the best ${head}${where}`);
  if (PROVIDER.test(head)) return asQuestion(`Who ${/s$/.test(head) ? 'are' : 'is'} the best ${head}${where}`);
  return asQuestion(`Who are the best ${head} companies${where}`);
}

/**
 * Questions worth tracking, with no AI call: the Search Console queries people typed as questions, most impressions
 * first, then the open keyword targets. Anything already tracked, naming the brand, or too long is left out, and so are
 * removed keywords and queries with a search operator (removed.ts).
 */
export async function promptIdeas(q: Query, env: Env): Promise<string[]> {
  const since = addDays(localDate(nowOf(env), timezone(env)), -IDEA_DAYS), removed = await removedKeywords(q);
  const [queries, targets, tracked, settings] = await Promise.all([
    orEmpty(() => q(`SELECT query, sum(impressions)::int AS impressions FROM a_gsc_rows WHERE day >= $1::date
                     GROUP BY query HAVING sum(impressions) > 0 AND ${kept('query', 2, 3)} ORDER BY 2 DESC, query LIMIT 500`, [since, removed, OPERATOR]), [] as Row[]),
    orEmpty(() => q(`SELECT keyword FROM a_keyword_targets WHERE status = 'open' AND keyword !~* $1::text ORDER BY impressions DESC NULLS LAST, keyword LIMIT 100`, [OPERATOR]), [] as Row[]),
    orEmpty(() => q(`SELECT text FROM a_prompts WHERE deleted_at IS NULL`, []), [] as Row[]),
    orEmpty(() => q(`SELECT brand_names FROM a_prompt_settings WHERE id = 1`, []), [] as Row[])
  ]);
  const brands = [...(Array.isArray(settings[0]?.brand_names) ? settings[0]!.brand_names as string[] : []), String(env.site?.name || '')].filter(Boolean);
  const known = new Set(tracked.flatMap(r => [normal(String(r.text)), ideaKey(String(r.text))]));
  const out: string[] = [];
  const add = (raw: string) => {
    const t = asQuestion(raw), k = normal(t), key = ideaKey(t);
    if (out.length >= IDEAS_MAX || t.length < 4 || t.length > 300 || known.has(k) || known.has(key)) return;
    if (/[\u0000-\u001f\u007f]/.test(t) || namedIn(t, brands) === true) return;
    known.add(k); known.add(key); out.push(t);
  };
  for (const r of queries) {
    const s = String(r.query).trim();
    if (QUESTION.test(s) || s.endsWith('?')) add(s);
  }
  for (const r of targets) {
    const k = String(r.keyword).trim();
    if (QUESTION.test(k) || k.endsWith('?')) add(k); else if (k) add(naturalQuestion(k));
  }
  return out;
}

// ---------- Tone ----------

export type Tone = 'positive' | 'neutral' | 'negative';
const OPENAI_CHAT = 'https://api.openai.com/v1/chat/completions';
const GEMINI_CHAT = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';
const TONE_TIMEOUT_MS = 20_000;
/** Through Monid: litescrape's Gemini takes about 24 seconds at the median, so it gets 40 (its own limit is 50). */
const MONID_TONE_TIMEOUT_S = 40;
/** Monid's listed price for one litescrape Gemini reply, in micro dollars ($0.00015). */
export const MONID_TONE_MICRO = 150;
const TONES_MAX = 500;
const tones = new Map<string, Tone>();
const remember = (k: string, t: Tone) => { if (tones.size >= TONES_MAX) tones.delete(tones.keys().next().value as string); tones.set(k, t); };
const toneKey = (brand: string, text: string) => createHash('sha1').update(brand + '\n' + text).digest('hex');

/** A tone already read in this process, or null. Lists use this so reading a page never makes an AI call. */
export function toneIfKnown(text: string, brand = ''): Tone | null { return tones.get(toneKey(brand, String(text || '').trim().slice(0, 4000))) ?? null; }

function instruction(brand: string): string {
  return `You read one AI assistant answer and say how it speaks about ${brand ? `"${brand}"` : 'the business it recommends'}. ` +
    'Reply with JSON only: {"tone": "positive" | "neutral" | "negative"}. Use neutral when the business is not mentioned.';
}
function readTone(body: string): Tone | null {
  const m = /\{[\s\S]*\}/.exec(body);
  if (!m) return null;
  try {
    const v = JSON.parse(m[0]) as { tone?: unknown; sentiment?: unknown }, t = String(v.tone ?? v.sentiment ?? '').toLowerCase();
    return t === 'positive' || t === 'neutral' || t === 'negative' ? t : null;
  } catch { return null; }
}

/**
 * The tone of one answer: on the site's own OpenAI (first) or Gemini key when one is set, else through Monid (Gemini on
 * litescrape, the default route), which checks the shared Monid cap first and records what it cost. Null means "Not
 * checked": no route, the cap, or the call failed. It is never guessed.
 */
export async function tone(env: Env, text: string, brand = ''): Promise<Tone | null> {
  const body = String(text || '').trim().slice(0, 4000);
  const how = route(env, 'embeddings');
  if (!body || !how) return null;
  const k = toneKey(brand, body), known = tones.get(k);
  if (known) return known;
  if (how === 'monid') {
    // Gemini on litescrape is a GET endpoint (query parameters go under queryParams) and answers { text }; the reply is read
    // from the usual names for it (textOf), then parsed as tolerantly as the direct replies.
    const r = await paidRun(env, { provider: 'litescrape', endpoint: '/google/gemini', label: 'Gemini', holdMicro: MONID_TONE_MICRO, priceMicro: MONID_TONE_MICRO,
      input: { queryParams: { prompt: `${instruction(brand)}\n\nAnswer:\n${body}`, timeout: MONID_TONE_TIMEOUT_S } }, timeoutMs: (MONID_TONE_TIMEOUT_S + 8) * 1000 });
    const t = r.ok ? readTone(textOf(r.output)) : null;
    if (t) remember(k, t);
    return t;
  }
  const f = env.fetch || fetch;
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), TONE_TIMEOUT_MS);
  try {
    let content = '';
    if (String(env.OPENAI_API_KEY || '').trim()) {
      const res = await f(OPENAI_CHAT, { method: 'POST', signal: ac.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${String(env.OPENAI_API_KEY).trim()}` },
        body: JSON.stringify({ model: 'gpt-4o-mini', temperature: 0, max_tokens: 30, messages: [{ role: 'system', content: instruction(brand) }, { role: 'user', content: body }] }) });
      if (!res.ok) return null;
      content = String(((await res.json()) as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content ?? '');
    } else {
      const res = await f(GEMINI_CHAT, { method: 'POST', signal: ac.signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': String(env.GEMINI_API_KEY).trim() },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: `${instruction(brand)}\n\nAnswer:\n${body}` }] }] }) });
      if (!res.ok) return null;
      content = (((await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }).candidates?.[0]?.content?.parts ?? []).map(p => p.text ?? '').join('');
    }
    const t = readTone(content);
    if (t) remember(k, t);
    return t;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// A tone is kept on its answer's row (a_prompt_runs.tone), so it is read once, ever, and every instance sees it. The
// in-memory cache above stays as the fallback: before the migration adds the column, and between instances.
const TONE_VALUES: readonly string[] = ['positive', 'neutral', 'negative'];
const asTone = (v: unknown): Tone | null => (typeof v === 'string' && TONE_VALUES.includes(v) ? (v as Tone) : null);
const missingColumn = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42703';

/** The tone of one stored answer with no AI call: its a_prompt_runs.tone, else one already read in this process, else null. */
export function knownTone(run: Row, brand = ''): Tone | null {
  return asTone(run.tone) ?? (run.ok && run.excerpt ? toneIfKnown(String(run.excerpt), brand) : null);
}

/**
 * The tone of one stored answer ({ id, ok, excerpt, tone? } from a_prompt_runs): the stored one when it was read before,
 * else read now through tone() and stored on the row. A failed answer has no tone. Null is "Not checked" and is not stored.
 */
export async function readRunTone(q: Query, env: Env, run: Row, brand = ''): Promise<Tone | null> {
  const had = asTone(run.tone);
  if (had) return had;
  if (!run.ok || !run.excerpt) return null;
  const t = await tone(env, String(run.excerpt), brand);
  if (t && run.id != null) {
    await q(`UPDATE a_prompt_runs SET tone = $2::text WHERE id = $1::bigint AND tone IS NULL`, [run.id, t])
      .catch(err => { if (!missingColumn(err)) throw err; });
  }
  return t;
}

// ---------- GET /admin/api/ai/answers ----------

const refuse = (status: number, message: string) => json({ ok: false, message }, status);

/**
 *   GET ?view=divergence   200 { ok, view, divergence: [{ promptId, text, cited: [engine ids], notCited: [engine ids] }] }
 *   GET ?view=ideas        200 { ok, view, ideas: [question, ...] }
 */
export async function answers(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return plain('Use GET.', 405, { allow: 'GET' });
    if (!(await sessionEmail(request, env))) return signedOut();
    const view = new URL(request.url).searchParams.get('view') || '';
    if (view !== 'divergence' && view !== 'ideas') return refuse(400, 'Say which view, as ?view=divergence or ?view=ideas.');
    const q = db(env);
    try {
      if (view === 'ideas') return json({ ok: true, view, ideas: await promptIdeas(q, env) });
      const latest = await latestOk(q), text = new Map(latest.map(a => [a.promptId, a.text]));
      return json({ ok: true, view, divergence: (await divergence(q)).map(x => ({ promptId: x.promptId, text: text.get(x.promptId) || '', cited: x.cited, notCited: x.notCited })) });
    } catch (err) {
      if (missingTable(err)) return refuse(503, 'This needs the database migration. Run it (INSTALL.md step 3), then reload.');
      throw err;
    }
  });
}

export default answers;
