// Monid: one API in front of the AI answer engines (https://monid.ai/docs/api/run.md). The site's own key,
// MONID_API_KEY, pays for every call, so this file is the only place that spends money.
//   POST https://api.monid.ai/v1/run { provider, endpoint, input }   a sync run answers with the run; an async one with 202
//   GET  https://api.monid.ai/v1/runs/:runId                          an async run, until it reaches a final status
//   GET  https://api.monid.ai/v1/wallet/balance                       { balance: { value, currency }, held }
// A run can finish COMPLETED with the provider's own error inside (a 503 from Google AI Mode, a 504 from Perplexity),
// so success means a final COMPLETED status AND a 2xx providerResponse.httpStatus AND an answer with text or sources.
// Anything else is "no answer": it is stored as a failed check and never read as "not found".
import type { Env } from './shared.ts';

export const MONID = 'https://api.monid.ai/v1';

export interface Engine {
  id: string; label: string; provider: string; endpoint: string;
  /** Calls per check: Google surfaces 503 often, so they get 3; the others get 1 retry. */
  tries: number;
  /** Monid's published price per answer, in micro dollars. Used for the cap before a call, and when a run reports no cost. */
  priceMicro: number;
  input: (prompt: string, country: string) => Record<string, unknown>;
}
const ask = (prompt: string, country: string) => ({ prompt, country });
// The Google surfaces come from litescrape, whose AI Mode input is not published; it takes the question as query.
const search = (query: string, country: string) => ({ query, country });
export const ENGINES: Engine[] = [
  { id: 'chatgpt', label: 'ChatGPT', provider: 'cloro', endpoint: '/chatgpt/ask', tries: 2, priceMicro: 5600, input: ask },
  { id: 'perplexity', label: 'Perplexity', provider: 'cloro', endpoint: '/perplexity/ask', tries: 2, priceMicro: 4800, input: ask },
  { id: 'ai-mode', label: 'Google AI Mode', provider: 'litescrape', endpoint: '/google/ai-mode', tries: 3, priceMicro: 150, input: search },
  { id: 'ai-overview', label: 'Google AI Overviews', provider: 'litescrape', endpoint: '/google/ai-overview', tries: 3, priceMicro: 150, input: search },
  { id: 'copilot', label: 'Copilot', provider: 'cloro', endpoint: '/copilot/ask', tries: 2, priceMicro: 8000, input: ask }
];
export const DEFAULT_ENGINES = ['chatgpt', 'perplexity', 'ai-mode'];
export const engineOf = (id: string) => ENGINES.find(e => e.id === id) || null;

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
  const text = TEXT_KEYS.map(k => str(o![k])).find(Boolean) || '';
  const list = SOURCE_KEYS.map(k => o![k]).find(Array.isArray) as unknown[] | undefined;
  const raw = (list || []).map(obj).filter((x): x is Record<string, unknown> => !!x);
  const cited = raw.some(x => x.footnote !== true) ? raw.filter(x => x.footnote !== true) : raw;
  const seen = new Set<string>(), sources: Source[] = [];
  for (const x of cited.slice().sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0))) {
    const url = URL_KEYS.map(k => str(x[k])).find(u => /^https?:\/\//i.test(u)) || '';
    const domain = hostOf(url);
    if (!domain || seen.has(url)) continue;
    seen.add(url);
    sources.push({ domain, url: url.slice(0, 500), title: (TITLE_KEYS.map(k => str(x[k])).find(Boolean) || '').slice(0, 200) });
    if (sources.length >= 20) break;
  }
  const ents = Array.isArray(o.entities) ? o.entities.map(obj).filter(Boolean) as Record<string, unknown>[] : [];
  const brands = [...new Set(ents.filter(e => BRAND_TYPES.has(str(e.type).toLowerCase())).map(e => str(e.name).trim()).filter(Boolean))].slice(0, 12);
  if (!text.trim() && !sources.length) return null;
  return { text, sources, brands };
}

// Lowercase words only, so "Bloom-Creativ," and "bloom creativ" read the same.
const words = (s: string) => ` ${s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;

/** Cited: the site's domain or a subdomain is one of the sources. Position is its 1-based place among them. */
export function citedAt(sources: Source[], domain: string): number | null {
  const d = domain.toLowerCase().replace(/^www\./, '');
  if (!d) return null;
  const i = sources.findIndex(s => s.domain === d || s.domain.endsWith('.' + d));
  return i < 0 ? null : i + 1;
}

/** Named: one of the brand names appears in the answer text as whole words. Null when no names are set. */
export function namedIn(text: string, names: string[]): boolean | null {
  const list = names.map(words).filter(n => n.trim().length >= 2);
  if (!list.length) return null;
  const t = words(text);
  return list.some(n => t.includes(n));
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

// The run's own cost when Monid reports one (micro dollars). Provider errors are not charged.
function costOf(b: RunBody, engine: Engine, ok: boolean): number {
  const c = b.billing?.reportedCost ?? b.billing?.actualCost;
  if (c && typeof c.value === 'number' && (!c.unit || c.unit === 'MICRO_DOLLAR')) return Math.max(0, Math.round(c.value));
  return ok ? engine.priceMicro : 0;
}

/** One call: start the run, wait for an async run until the deadline, and say whether an answer came back. */
async function once(env: Env, key: string, engine: Engine, prompt: string, country: string, deadline: number): Promise<Check> {
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' };
  const now = () => Date.now();
  let res: { status: number; body: RunBody | null };
  try {
    res = await callJson(env, `${MONID}/run`, { method: 'POST', headers, body: JSON.stringify({ provider: engine.provider, endpoint: engine.endpoint, input: engine.input(prompt, country) }) }, Math.max(1000, deadline - now()));
  } catch {
    return { ok: false, error: 'Monid did not answer in time.', answer: null, costMicro: 0, runId: null, attempts: 1 };
  }
  let b = res.body || {};
  const runId = typeof b.runId === 'string' ? b.runId : null;
  if (res.status === 401 || res.status === 403) return { ok: false, error: 'Monid refused the key. Check MONID_API_KEY.', answer: null, costMicro: 0, runId, attempts: 1 };
  if (res.status === 402) return { ok: false, error: 'The Monid wallet is empty. Add funds at app.monid.ai.', answer: null, costMicro: 0, runId, attempts: 1 };
  // Async: poll until a final status or the deadline. A run still going at the deadline is a miss for this check.
  while (res.status === 202 || (b.status && !FINAL.has(b.status))) {
    if (!runId || now() + POLL_MS > deadline) return { ok: false, error: 'The answer took too long.', answer: null, costMicro: engine.priceMicro, runId, attempts: 1 };
    await sleepOf(env)(POLL_MS);
    try { res = await callJson(env, `${MONID}/runs/${encodeURIComponent(runId)}`, { headers }, Math.max(1000, deadline - now())); }
    catch { return { ok: false, error: 'Monid did not answer in time.', answer: null, costMicro: engine.priceMicro, runId, attempts: 1 }; }
    b = res.body || {};
  }
  const http = Number(b.providerResponse?.httpStatus ?? (res.status < 300 ? 200 : res.status));
  if (b.status !== 'COMPLETED') {
    const why = b.status === 'TIMED_OUT' ? 'The answer took too long.' : b.status === 'BLOCKED' ? `Monid blocked the run${b.reason ? ': ' + b.reason : ''}.` : 'Monid could not run it.';
    return { ok: false, error: why, answer: null, costMicro: costOf(b, engine, false), runId, attempts: 1 };
  }
  if (http < 200 || http >= 300) {
    const msg = b.providerResponse?.error?.message;
    return { ok: false, error: `${engine.label} answered with an error (${http})${msg ? ': ' + String(msg).slice(0, 120) : ''}.`, answer: null, costMicro: costOf(b, engine, false), runId, attempts: 1 };
  }
  const answer = readAnswer(b.output);
  if (!answer) return { ok: false, error: `${engine.label} sent no answer.`, answer: null, costMicro: costOf(b, engine, true), runId, attempts: 1 };
  return { ok: true, error: null, answer, costMicro: costOf(b, engine, true), runId, attempts: 1 };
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
