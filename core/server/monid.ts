// Monid: one API in front of the AI answer engines and the other paid providers (https://monid.ai/docs/api/run.md).
// The site's own key, MONID_API_KEY, pays for every call. run() below is the one Monid client: the engines use it here,
// and via-monid.ts uses it for DataForSEO, Firecrawl, embeddings, tone and the PageSpeed fallback.
//   POST https://api.monid.ai/v1/run { provider, endpoint, input }   a sync run answers with the run; an async one with 202
//   GET  https://api.monid.ai/v1/runs/:runId                          an async run, until it reaches a final status
//   GET  https://api.monid.ai/v1/wallet/balance                       { balance: { value, currency }, held }
// A run can finish COMPLETED with the provider's own error inside (a 503 from Google AI Mode, a 504 from Perplexity),
// so success means a final COMPLETED status AND a 2xx providerResponse.httpStatus AND an answer with text or sources.
// Anything else is "no answer": it is stored as a failed check and never read as "not found".
import { ourNames, redactSecrets, type Env } from './shared.ts';

export const MONID = 'https://api.monid.ai/v1';

export interface Engine {
  id: string; label: string; provider: string; endpoint: string;
  /** Calls per check: Google surfaces 503 often, so they get 3; the others get 1 retry. */
  tries: number;
  /** Monid's published price per answer, in micro dollars. Used for the cap before a call, and when a run reports no cost. */
  priceMicro: number;
  input: (prompt: string, country: string) => Record<string, unknown>;
}
// cloro's endpoints are POST: the body is { prompt, country } (country in capitals, as in 'US').
const ask = (prompt: string, country: string) => ({ prompt, country });
// The Google surfaces come from litescrape and are GET endpoints: Monid takes their query parameters under queryParams
// (as `monid inspect` lists them: q, gl, ...). A flat { query, country } is not a valid input and the run is not made.
const search = (q: string, country: string) => ({ queryParams: { q, gl: String(country || 'US').toLowerCase() } });
export const ENGINES: Engine[] = [
  { id: 'chatgpt', label: 'ChatGPT', provider: 'cloro', endpoint: '/chatgpt/ask', tries: 2, priceMicro: 5600, input: ask },
  // cloro's Perplexity endpoint answers 400 MODEL_UNAVAILABLE for every call (Perplexity blocks logged-out sessions), so
  // Gemini, which cloro says to use instead and which answers in the same shape, takes its place.
  { id: 'gemini', label: 'Gemini', provider: 'cloro', endpoint: '/gemini/ask', tries: 2, priceMicro: 4800, input: ask },
  { id: 'ai-mode', label: 'Google AI Mode', provider: 'litescrape', endpoint: '/google/ai-mode', tries: 3, priceMicro: 150, input: search },
  { id: 'ai-overview', label: 'Google AI Overviews', provider: 'litescrape', endpoint: '/google/ai-overview', tries: 3, priceMicro: 150, input: search },
  // Bing AI Mode, the AI answer page at bing.com/copilotsearch. cloro closed its Copilot app endpoint (400 MODEL_UNAVAILABLE:
  // Copilot blocks logged-out sessions) and says to use this one, which answers in the same shape. The id stays 'copilot', so
  // prompts saved with it keep their engine and the sweep checks them here. Billed like Gemini: 4 credits and 2 for a sync call.
  { id: 'copilot', label: 'Bing AI Mode', provider: 'cloro', endpoint: '/bing/ai-mode', tries: 2, priceMicro: 4800, input: ask }
];
export const DEFAULT_ENGINES = ['chatgpt', 'gemini', 'ai-mode'];
export const engineOf = (id: string) => ENGINES.find(e => e.id === id) || null;
/** Engines that are no longer run, kept so the answers already stored under them still read by name. */
const RETIRED_LABELS: Record<string, string> = { perplexity: 'Perplexity' };
export const engineLabel = (id: string) => engineOf(id)?.label || RETIRED_LABELS[id] || id;

export interface Source { domain: string; url: string; title: string }
export interface Answer { text: string; sources: Source[]; brands: string[] }
export interface Check {
  ok: boolean;
  /** Why there is no answer, in plain words. Null when ok. */
  error: string | null;
  answer: Answer | null;
  costMicro: number;
  runId: string | null;
  attempts: number;
  /** The run was left going or lost: it may still answer and bill, so check() does not start another. */
  unresolved?: boolean;
}

export const hostOf = (url: string): string => {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
};

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const TEXT_KEYS = ['text', 'answer', 'markdown', 'content', 'response', 'output_text'];
const SOURCE_KEYS = ['sources', 'references', 'citations', 'links', 'cited_sources'];
const URL_KEYS = ['url', 'link', 'href', 'source_url', 'source'];
const TITLE_KEYS = ['label', 'title', 'name', 'source_name'];
const BRAND_TYPES = new Set(['brand', 'organization', 'company', 'business']);

/**
 * The text of litescrape's text_blocks: [{ type: 'heading' | 'paragraph' | 'list', snippet, list: [{ title, snippet }] }]
 * (captured from a real Google AI Mode run). Its answers carry no single text field.
 */
function textBlocks(v: unknown): string {
  if (!Array.isArray(v)) return '';
  const out: string[] = [];
  for (const b of v) {
    const x = obj(b);
    if (!x) continue;
    if (str(x.snippet)) out.push(str(x.snippet));
    if (Array.isArray(x.list)) for (const i of x.list) { const y = obj(i); if (y) out.push([str(y.title), str(y.snippet)].filter(Boolean).join(': ')); }
  }
  return out.join('\n').trim();
}

/**
 * Reads an engine's answer out of a run's output. cloro answers { success, result: { text, sources: [{ position, url,
 * label, footnote }], entities: [{ type, name }] } }; a source with footnote true was read but not cited, so it is left out.
 * The litescrape answer shape is not published, so the common names for the text and the reference list are tried in turn.
 */
export function readAnswer(output: unknown): Answer | null {
  let o = obj(output);
  for (let i = 0; o && i < 3; i++) {
    const inner = Array.isArray(o.result) ? obj(o.result[0]) : obj(o.result) || obj(o.data) || obj(o.ai_mode) || obj(o.ai_overview);
    if (!inner) break;
    o = inner;
  }
  if (!o) return null;
  const text = TEXT_KEYS.map(k => str(o![k])).find(Boolean) || textBlocks(o.text_blocks);
  const list = SOURCE_KEYS.map(k => o![k]).find(Array.isArray) as unknown[] | undefined;
  const raw = (list || []).map(obj).filter((x): x is Record<string, unknown> => !!x);
  const cited = raw.some(x => x.footnote !== true) ? raw.filter(x => x.footnote !== true) : raw;
  const seen = new Set<string>(), sources: Source[] = [], places: string[] = [];
  // Bing AI Mode names the business behind each listing link in places: [{ title, link }].
  const listed = new Map((Array.isArray(o.places) ? o.places : []).map(obj).filter((x): x is Record<string, unknown> => !!x).map(x => [str(x.link), str(x.title)] as const).filter(([link, title]) => link && title));
  for (const x of cited.slice().sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0))) {
    const url = URL_KEYS.map(k => str(x[k])).find(u => /^https?:\/\//i.test(u)) || '';
    const domain = hostOf(url);
    // A Google AI Mode local card links to a Google viewer page, not to the business: the business is a named brand, not a source.
    if (domain === 'google.com' && /\/searchviewer\//.test(url)) { const t = TITLE_KEYS.map(k => str(x[k])).find(Boolean); if (t) places.push(t.trim()); continue; }
    // Bing AI Mode cites a business from Bing's own place data by its Bing listing (a search with a local_ypid filter): also a named brand, not a source.
    if (domain === 'bing.com' && /\/search\?.*local_ypid/i.test(url)) { const t = listed.get(url) || TITLE_KEYS.map(k => str(x[k])).find(Boolean); if (t) places.push(t.trim()); continue; }
    if (!domain || seen.has(url)) continue;
    seen.add(url);
    sources.push({ domain, url: url.slice(0, 500), title: (TITLE_KEYS.map(k => str(x[k])).find(Boolean) || '').slice(0, 200) });
    if (sources.length >= 20) break;
  }
  const ents = Array.isArray(o.entities) ? o.entities.map(obj).filter(Boolean) as Record<string, unknown>[] : [];
  const brands = [...new Set([...ents.filter(e => BRAND_TYPES.has(str(e.type).toLowerCase())).map(e => str(e.name).trim()).filter(Boolean), ...places])].slice(0, 12);
  if (!text.trim() && !sources.length) return null;
  return { text, sources, brands };
}

// Lowercase words only, so "Sample-Creative," and "sample creative" read the same.
const words = (s: string) => ` ${s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;

/** Cited: the site's domain or a subdomain is one of the sources. Position is its 1-based place among them. */
export function citedAt(sources: Source[], domain: string): number | null {
  const d = domain.toLowerCase().replace(/^www\./, '');
  if (!d) return null;
  const i = sources.findIndex(s => s.domain === d || s.domain.endsWith('.' + d));
  return i < 0 ? null : i + 1;
}

/**
 * A name of two or more words run into the word before or after it, as an answer whose blocks lost their spaces writes it
 * ("GoogleSample Creative", "Sample CreativeBest for brands"): the exact spelling and case, and an edge joined only where a
 * lowercase letter or digit meets an uppercase letter. The edge before it also needs the word it is joined to to start
 * with a capital, as a label does, or to be a number: "Phone Repair" is not in "iPhone Repair". A one word name is never
 * read this way, so "Fold" is not in "LidFold".
 */
function joinedIn(text: string, name: string): boolean {
  const parts = name.normalize('NFC').trim().split(/\s+/);
  if (parts.filter(p => /[\p{L}\p{N}]/u.test(p)).length < 2) return false;
  const exact = parts.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const edge = String.raw`(?<=[\p{Ll}\p{N}])(?=\p{Lu})`, t = text.normalize('NFC');
  for (const m of t.matchAll(new RegExp(String.raw`(?:(?<![\p{L}\p{N}\p{M}])|${edge})${exact}(?:(?![\p{L}\p{N}\p{M}])|${edge})`, 'gu')))
    if (labelBefore(t, m.index)) return true;
  return false;
}
/** The word that ends at `at`: none, one that starts with a capital ("Google"), or a number. At most 80 characters back. */
function labelBefore(text: string, at: number): boolean {
  const word = /[\p{L}\p{N}\p{M}]*$/u.exec(text.slice(Math.max(0, at - 80), at))![0];
  return !word || /^\p{Lu}/u.test(word) || /^\p{N}+$/u.test(word);
}

/** Named: one of the brand names appears in the answer text as whole words, or run into its neighbor (joinedIn). Null when no names are set. */
export function namedIn(text: string, names: string[]): boolean | null {
  const list = names.filter(n => words(n).trim().length >= 2);
  if (!list.length) return null;
  const t = words(text);
  return list.some(n => t.includes(words(n))) || list.some(n => joinedIn(text, n));
}

const sleepOf = (env: Env) => (env.sleep as ((ms: number) => Promise<void>) | undefined) || ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
const FINAL = new Set(['COMPLETED', 'FAILED', 'BLOCKED', 'STOPPED', 'TIMED_OUT']);
const POLL_MS = 4000;

interface RunBody {
  runId?: string; status?: string; output?: unknown; reason?: string;
  providerResponse?: { httpStatus?: number; error?: { message?: string } };
  billing?: { reportedCost?: { value?: number; unit?: string }; actualCost?: { value?: number; unit?: string } };
  price?: { amount?: { value?: number } };
}

async function callJson(env: Env, url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: RunBody | null }> {
  const f = env.fetch || fetch;
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await f(url, { ...init, signal: ac.signal });
    let body: RunBody | null = null;
    try { body = await r.json() as RunBody; } catch { /* no JSON */ }
    return { status: r.status, body };
  } finally { clearTimeout(t); }
}

/** The most one run is ever recorded as costing, in micro dollars ($1,000, the highest cap): a larger or broken report is cut to it. */
export const MAX_RUN_MICRO = 1_000_000_000;
/** The run's own cost when Monid reports one, in micro dollars, else null. */
function reportedOf(b: RunBody): number | null {
  const c = b.billing?.reportedCost ?? b.billing?.actualCost;
  return c && typeof c.value === 'number' && Number.isFinite(c.value) && (!c.unit || c.unit === 'MICRO_DOLLAR') ? Math.min(MAX_RUN_MICRO, Math.max(0, Math.round(c.value))) : null;
}

/** One request to Monid: which provider and endpoint, and its input (one task, with the provider's own field names). */
export interface RunRequest { provider: string; endpoint: string; input: Record<string, unknown> }

/**
 * What one Monid run came to. ok: a final COMPLETED status and a 2xx answer from the provider; output is the provider's
 * answer as Monid passed it on. Otherwise why, as one of:
 *   unreached  the run could not be started (no answer from Monid); nothing was charged
 *   key        Monid refused MONID_API_KEY (401, 403)          wallet   the Monid wallet is empty (402)
 *   pending    still running at the deadline, or not waited for; the run goes on and may be charged
 *   lost       Monid stopped answering while the run was going; it may be charged
 *   final      a final status other than COMPLETED (FAILED, BLOCKED, TIMED_OUT, STOPPED), no such run, or a request Monid
 *              refused before a run existed (a 4xx with no run id; nothing was charged, and error says why)
 *   provider   COMPLETED with the provider's own error inside (providerResponse.httpStatus not 2xx)
 * reportedMicro is Monid's billing.reportedCost when it sent one.
 */
export type RunResult =
  | { ok: true; output: unknown; reportedMicro: number | null; runId: string | null }
  | { ok: false; kind: 'unreached' | 'key' | 'wallet' | 'pending' | 'lost' | 'final' | 'provider'; error: string; reportedMicro: number | null; runId: string | null; http?: number };

const KEY_REFUSED = 'Monid refused the key. Check MONID_API_KEY.';
const WALLET_EMPTY = 'The Monid wallet is empty. Add funds at app.monid.ai.';
const NOT_IN_TIME = 'Monid did not answer in time.';
const TOO_LONG = 'The answer took too long.';
const headersOf = (key: string) => ({ authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' });

/** A provider's own words, with every secret taken out before they are stored, shown or logged, a provider named as the pages name it, then cut to length. */
const own = (env: Env, s: unknown, max: number) => ourNames(redactSecrets(String(s), { ...process.env, ...env })).replace(/\s+/g, ' ').slice(0, max);

/**
 * The words in the body of a refused request. Monid does not publish its shape, so the usual ones are read: message, detail,
 * reason or error as text, and a detail nested under error, errors, issues or details, which is added to a general message.
 */
function saidBy(v: unknown, depth = 0): string {
  if (typeof v === 'string') return v.trim();
  if (depth > 4 || !v || typeof v !== 'object') return '';
  if (Array.isArray(v)) return v.slice(0, 20).map(x => saidBy(x, depth + 1)).find(Boolean) || '';
  const o = v as Record<string, unknown>, first = (keys: string[]) => keys.map(k => saidBy(o[k], depth + 1)).find(Boolean) || '';
  const named = typeof o.error === 'string';
  const main = first(['message', 'detail', 'reason', 'title', ...(named ? ['error'] : [])]), more = first([...(named ? [] : ['error']), 'errors', 'issues', 'details']);
  return main && more && !main.includes(more) ? `${main}: ${more}` : main || more;
}

/** A run that has reached a final status: COMPLETED with a 2xx from the provider, or why not. label names the provider. */
function settle(env: Env, status: number, b: RunBody, runId: string | null, label: string): RunResult {
  const reportedMicro = reportedOf(b);
  // A status that is not a number (a provider sent "oops") is an error, never a success.
  const sent = b.providerResponse?.httpStatus ?? (status < 300 ? 200 : status);
  const http = typeof sent === 'number' || (typeof sent === 'string' && /^\d{3}$/.test(sent)) ? Number(sent) : NaN;
  if (b.status !== 'COMPLETED') {
    const why = b.status === 'TIMED_OUT' ? TOO_LONG : b.status === 'BLOCKED' ? `Monid blocked the run${b.reason ? ': ' + own(env, b.reason, 200) : ''}.` : 'Monid could not run it.';
    return { ok: false, kind: 'final', error: why, reportedMicro, runId, ...(Number.isFinite(http) ? { http } : {}) };
  }
  if (!Number.isFinite(http) || http < 200 || http >= 300) {
    const msg = b.providerResponse?.error?.message;
    return { ok: false, kind: 'provider', error: `${label} answered with an error (${Number.isFinite(http) ? http : 'no status'})${msg ? ': ' + own(env, msg, 120) : ''}.`, reportedMicro, runId, ...(Number.isFinite(http) ? { http } : {}) };
  }
  return { ok: true, output: b.output, reportedMicro, runId };
}

/**
 * A large answer comes as a file, not inline: output is { data: { download_link, content_type, link_expires_at } } (seen on
 * DataForSEO's /onpage/lighthouse, about 550 KB). The link is a public, short lived URL on sfs.monid.ai, so it is fetched
 * with no key, and the run's output becomes the file's JSON. A file that cannot be read leaves the output as it was.
 */
const FILE_HOST = /^https:\/\/sfs\.monid\.ai\//;
const FILE_MAX = 12_000_000;
async function withFile(env: Env, r: RunResult): Promise<RunResult> {
  if (!r.ok) return r;
  const link = obj(obj(r.output)?.data)?.download_link;
  if (typeof link !== 'string' || !FILE_HOST.test(link)) return r;
  const f = env.fetch || fetch, ac = new AbortController(), t = setTimeout(() => ac.abort(), 20_000);
  try {
    const res = await f(link, { signal: ac.signal, headers: { accept: 'application/json' } });
    if (!res.ok) return r;
    const text = await res.text();
    if (text.length > FILE_MAX) return r;
    return { ...r, output: JSON.parse(text) };
  } catch { return r; } finally { clearTimeout(t); }
}

/** A look at a started run that did not say where it is: a 5xx, a 429, a 404 or an answer that is not JSON. The run may still be going and billing. */
const unclear = (status: number, body: RunBody | null) => status >= 500 || status === 429 || status === 404 || body === null;

/**
 * Starts one run and, unless wait is false, polls it until a final status or the deadline (a Date.now() time). Every
 * Monid call in this package goes through here: the engines below, and the provider calls routed through Monid
 * (via-monid.ts). The input goes as Monid's input field, for a GET endpoint too (its query parameters, by name, as the
 * litescrape engines above send theirs).
 */
export async function run(env: Env, key: string, req: RunRequest, deadline: number, { label = 'The provider', wait = true }: { label?: string; wait?: boolean } = {}): Promise<RunResult> {
  const headers = headersOf(key);
  const now = () => Date.now();
  let res: { status: number; body: RunBody | null };
  try {
    res = await callJson(env, `${MONID}/run`, { method: 'POST', headers, body: JSON.stringify({ provider: req.provider, endpoint: req.endpoint, input: req.input }) }, Math.max(1000, deadline - now()));
  } catch {
    return { ok: false, kind: 'unreached', error: NOT_IN_TIME, reportedMicro: null, runId: null };
  }
  let b = res.body || {};
  const runId = typeof b.runId === 'string' ? b.runId : null;
  if (res.status === 401 || res.status === 403) return { ok: false, kind: 'key', error: KEY_REFUSED, reportedMicro: null, runId };
  if (res.status === 402) return { ok: false, kind: 'wallet', error: WALLET_EMPTY, reportedMicro: null, runId };
  // A request Monid would not turn into a run (an input the endpoint does not take): nothing ran and nothing is charged, so
  // what Monid says about it is the one thing worth keeping. A run that exists, or one Monid names a final status for, is not this.
  if (res.status >= 400 && res.status < 500 && !runId && !FINAL.has(String(b.status))) {
    const why = own(env, saidBy(res.body), 160).trim().replace(/\.$/, '');
    return { ok: false, kind: 'final', error: why ? `Monid refused the request: ${why}.` : `Monid refused the request (${res.status}).`, reportedMicro: null, runId: null, http: res.status };
  }
  // Async: poll until a final status or the deadline. A run still going at the deadline is pending.
  while (res.status === 202 || (b.status && !FINAL.has(b.status))) {
    if (!wait || !runId || now() + POLL_MS > deadline) return { ok: false, kind: 'pending', error: TOO_LONG, reportedMicro: null, runId };
    await sleepOf(env)(POLL_MS);
    try { res = await callJson(env, `${MONID}/runs/${encodeURIComponent(runId)}`, { headers }, Math.max(1000, deadline - now())); }
    catch { return { ok: false, kind: 'lost', error: NOT_IN_TIME, reportedMicro: null, runId }; }
    // The run started; a look that does not say where it is leaves it lost (it may still bill), never final.
    if (unclear(res.status, res.body)) return { ok: false, kind: 'lost', error: NOT_IN_TIME, reportedMicro: null, runId };
    b = res.body || {};
  }
  return withFile(env, settle(env, res.status, b, runId, label));
}

/** One look at a run started earlier (GET /v1/runs/:id), without waiting: pending while it is still going. */
export async function runStatus(env: Env, key: string, runId: string, timeoutMs: number, label = 'The provider'): Promise<RunResult> {
  let res: { status: number; body: RunBody | null };
  try { res = await callJson(env, `${MONID}/runs/${encodeURIComponent(runId)}`, { headers: headersOf(key) }, Math.max(1000, timeoutMs)); }
  catch { return { ok: false, kind: 'lost', error: NOT_IN_TIME, reportedMicro: null, runId }; }
  const b = res.body || {};
  if (res.status === 401 || res.status === 403) return { ok: false, kind: 'key', error: KEY_REFUSED, reportedMicro: null, runId };
  if (res.status === 402) return { ok: false, kind: 'wallet', error: WALLET_EMPTY, reportedMicro: null, runId };
  // A run this package started: a look that does not say where it is (404 included) leaves it lost, so it is looked at
  // again later and never started over while it may still be billing.
  if (unclear(res.status, res.body)) return { ok: false, kind: 'lost', error: NOT_IN_TIME, reportedMicro: null, runId };
  if (res.status === 202 || (res.status < 300 && (!b.status || !FINAL.has(b.status)))) return { ok: false, kind: 'pending', error: TOO_LONG, reportedMicro: null, runId };
  return withFile(env, settle(env, res.status, b, runId, label));
}

/** One call: start the run, wait for an async run until the deadline, and say whether an answer came back. */
async function once(env: Env, key: string, engine: Engine, prompt: string, country: string, deadline: number): Promise<Check> {
  const r = await run(env, key, { provider: engine.provider, endpoint: engine.endpoint, input: engine.input(prompt, country) }, deadline, { label: engine.label });
  // The run's own cost when Monid reports one. Provider errors are not charged; a run left going (or lost) may be.
  if (!r.ok) {
    const unresolved = r.kind === 'pending' || r.kind === 'lost';
    const costMicro = unresolved ? engine.priceMicro : r.reportedMicro ?? 0;
    return { ok: false, error: r.error, answer: null, costMicro, runId: r.runId, attempts: 1, ...(unresolved ? { unresolved: true } : {}) };
  }
  const costMicro = r.reportedMicro ?? engine.priceMicro;
  const answer = readAnswer(r.output);
  if (!answer) return { ok: false, error: `${engine.label} sent no answer.`, answer: null, costMicro, runId: r.runId, attempts: 1 };
  return { ok: true, error: null, answer, costMicro, runId: r.runId, attempts: 1 };
}

// A key or wallet problem will not clear on a retry.
const FINAL_ERRORS = /refused the key|wallet is empty|blocked the run/;

/** Asks one engine one prompt, with the engine's retries, until it answers or the deadline passes. */
export async function check(env: Env, engine: Engine, prompt: string, country: string, deadline: number): Promise<Check> {
  const key = String(env.MONID_API_KEY || '').trim();
  if (!key) return { ok: false, error: 'MONID_API_KEY is not set.', answer: null, costMicro: 0, runId: null, attempts: 0 };
  let last: Check | null = null, cost = 0;
  for (let i = 1; i <= engine.tries; i++) {
    if (i > 1 && Date.now() + 5000 > deadline) break;
    last = await once(env, key, engine, prompt, country, deadline);
    cost += last.costMicro;
    last = { ...last, costMicro: cost, attempts: i };
    if (last.ok || FINAL_ERRORS.test(last.error || '')) break;
    // A run left going or lost may still answer and bill: another run would pay twice for one answer.
    if (last.unresolved) break;
  }
  return last!;
}

/** The wallet balance in dollars, or null when Monid cannot be read. */
export async function balance(env: Env): Promise<number | null> {
  const key = String(env.MONID_API_KEY || '').trim();
  if (!key) return null;
  try {
    const f = env.fetch || fetch, ac = new AbortController(), t = setTimeout(() => ac.abort(), 3000);
    try {
      const r = await f(`${MONID}/wallet/balance`, { headers: { authorization: `Bearer ${key}`, accept: 'application/json' }, signal: ac.signal });
      if (!r.ok) return null;
      const b = await r.json() as { balance?: { value?: number } };
      return typeof b.balance?.value === 'number' ? b.balance.value : null;
    } finally { clearTimeout(t); }
  } catch { return null; }
}
