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
  /** A second provider for the same surface, asked once when every try above failed for a reason on the provider's side. */
  fallback?: Fallback;
}
/** One more call to another provider: its price is held and charged only when it runs. */
export interface Fallback { provider: string; endpoint: string; priceMicro: number; input: (prompt: string, country: string) => Record<string, unknown> }
// cloro's endpoints are POST: the body is { prompt, country } (country in capitals, as in 'US'). include.markdown adds the
// answer with its formatting as result.markdown, beside the same result.text, at no extra cost.
const ask = (prompt: string, country: string) => ({ prompt, country, include: { markdown: true } });
// The Google surfaces come from litescrape and are GET endpoints: Monid takes their query parameters under queryParams
// (as `monid inspect` lists them: q, gl, ...). A flat { query, country } is not a valid input and the run is not made.
const search = (q: string, country: string) => ({ queryParams: { q, gl: String(country || 'US').toLowerCase() } });
export const ENGINES: Engine[] = [
  { id: 'chatgpt', label: 'ChatGPT', provider: 'cloro', endpoint: '/chatgpt/ask', tries: 2, priceMicro: 5600, input: ask },
  // cloro's Perplexity endpoint answers 400 MODEL_UNAVAILABLE for every call (Perplexity blocks logged-out sessions), so
  // Gemini, which cloro says to use instead and which answers in the same shape, takes its place.
  { id: 'gemini', label: 'Gemini', provider: 'cloro', endpoint: '/gemini/ask', tries: 2, priceMicro: 4800, input: ask },
  // Google AI Mode: litescrape first (3 tries), then once through cloro's /google/ai-mode when all three fail on litescrape's
  // side. cloro's endpoint is POST { prompt, country } like its others and answers in the same shape (result.text and
  // result.sources). Monid lists it at 6 cloro credits an answer, the same as Gemini and Bing AI Mode: $0.0048
  // (monid inspect -p cloro -e /google/ai-mode; cloro.com/docs/api-reference/endpoint/monitor-aimode).
  { id: 'ai-mode', label: 'Google AI Mode', provider: 'litescrape', endpoint: '/google/ai-mode', tries: 3, priceMicro: 150, input: search,
    fallback: { provider: 'cloro', endpoint: '/google/ai-mode', priceMicro: 4800, input: ask } },
  { id: 'ai-overview', label: 'Google AI Overviews', provider: 'litescrape', endpoint: '/google/ai-overview', tries: 3, priceMicro: 150, input: search },
  // Bing AI Mode, the AI answer page at bing.com/copilotsearch. cloro closed its Copilot app endpoint (400 MODEL_UNAVAILABLE:
  // Copilot blocks logged-out sessions) and says to use this one, which answers in the same shape. The id stays 'copilot', so
  // prompts saved with it keep their engine and the sweep checks them here. Billed like Gemini: 4 credits and 2 for a sync call.
  { id: 'copilot', label: 'Bing AI Mode', provider: 'cloro', endpoint: '/bing/ai-mode', tries: 2, priceMicro: 4800, input: ask }
];
export const DEFAULT_ENGINES = ['chatgpt', 'gemini', 'ai-mode'];
/** The most one check can cost: every try, and the fallback when an engine has one. Held against the cap before the call. */
export const holdOf = (e: Engine) => e.priceMicro * e.tries + (e.fallback?.priceMicro ?? 0);
export const engineOf = (id: string) => ENGINES.find(e => e.id === id) || null;
/** Engines that are no longer run, kept so the answers already stored under them still read by name. */
const RETIRED_LABELS: Record<string, string> = { perplexity: 'Perplexity' };
export const engineLabel = (id: string) => engineOf(id)?.label || RETIRED_LABELS[id] || id;

export interface Source { domain: string; url: string; title: string }
/** text is the plain answer, which every match reads. md is the same answer with its formatting, or '' when there is none. */
export interface Answer { text: string; md: string; sources: Source[]; brands: string[]; /** Names only md has: the feed left them out and the address gave them back (blocksToMd). */ restored?: string[] }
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
  /** The provider that gave this result: the engine's own, or its fallback's. */
  provider?: string;
  /** Why the last call failed, for the fallback rule: a RunResult kind, or 'empty' for a run with no answer in it. */
  failure?: Exclude<RunResult, { ok: true }>['kind'] | 'empty';
  /** The provider's HTTP status on a failed call, when one came back. */
  http?: number;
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

/** A table block's rows as lists of cell texts: [{ cells: ['Provider', 'Rating'] }, ...]. */
function tableRows(v: unknown): string[][] {
  if (!Array.isArray(v)) return [];
  return v.map(r => (Array.isArray(r) ? r : obj(r)?.cells)).filter(Array.isArray)
    .map(cells => cells.map(c => (typeof c === 'number' ? String(c) : str(c) || str(obj(c)?.snippet)).replace(/\s+/g, ' ').trim())).filter(r => r.some(Boolean));
}

/**
 * The text of litescrape's text_blocks: [{ type: 'heading' | 'paragraph' | 'list' | 'table', snippet, list: [{ title,
 * snippet }], table: [{ cells }] }] (captured from real Google runs). Its answers carry no single text field. A table is
 * one line per row, its cells separated by " | ".
 */
function textBlocks(v: unknown): string {
  if (!Array.isArray(v)) return '';
  const out: string[] = [];
  for (const b of v) {
    const x = obj(b);
    if (!x) continue;
    if (str(x.snippet)) out.push(str(x.snippet));
    if (Array.isArray(x.list)) for (const i of x.list) { const y = obj(i); if (y) out.push([str(y.title), str(y.snippet)].filter(Boolean).join(': ')); }
    for (const r of tableRows(x.table)) out.push(r.join(' | '));
  }
  return out.join('\n').trim();
}

// ---------- Google's blocks as markdown ----------

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const ALNUM = /[\p{L}\p{N}]/u;
/** A doubled link text is looked for from 12 to this many characters. */
const REPEAT_MIN = 12, REPEAT_MAX = 200;

/**
 * One line with Google's extras out. A link in Google's page comes through as its text twice ("Sample Guide Sample Guide ,"):
 * a phrase of REPEAT_MIN or more characters repeated back to back, as whole words, is kept once, and the space before a
 * comma or period goes. A phrase that ends in a comma is a list the writer repeated, so it stays.
 */
function tidy(line: string): string {
  // Where a word starts, or is joined to the one before it ("GuideSample"). Only a word start can begin a phrase.
  const s = squash(line), starts = [...s.matchAll(/(?<![\p{L}\p{N}])[\p{L}\p{N}]|(?<=\p{Ll})\p{Lu}/gu)].map(m => m.index);
  const again = (phrase: string, at: number) => s.startsWith(phrase, at) && !ALNUM.test(s.charAt(at + phrase.length));
  let out = '', from = 0;
  for (let i = 0; i < starts.length; i++) {
    const a = starts[i]!;
    if (a < from || (a > 0 && ALNUM.test(s[a - 1]!))) continue;
    for (let j = i + 1; j < starts.length; j++) {
      const b = starts[j]!;
      if (b - a > REPEAT_MAX + 1) break;
      if (b - a < REPEAT_MIN || s[b] !== s[a]) continue;
      const phrase = s.slice(a, b).trimEnd();
      if (phrase.length < REPEAT_MIN || /[,;:]$/.test(phrase) || !again(phrase, b)) continue;
      let end = b + phrase.length;
      for (let next = end; ; end = next + phrase.length, next = end) {
        if (s[next] === ' ') next++;
        if (!again(phrase, next)) break;
      }
      out += s.slice(from, a) + phrase;
      from = end;
      break;
    }
  }
  return (out + s.slice(from)).replace(/ (?=[,.](?![\p{L}\p{N}]))/gu, '');
}

const STREET: Record<string, string> = { street: 'st', avenue: 'ave', boulevard: 'blvd', road: 'rd', drive: 'dr', lane: 'ln', court: 'ct', place: 'pl', parkway: 'pkwy', highway: 'hwy',
  circle: 'cir', square: 'sq', terrace: 'ter', trail: 'trl', north: 'n', south: 's', east: 'e', west: 'w', northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw' };
const SUFFIX = new Set(['st', 'ave', 'blvd', 'rd', 'dr', 'ln', 'ct', 'pl', 'pkwy', 'hwy', 'cir', 'sq', 'ter', 'trl', 'way', 'pike', 'plaza', 'loop', 'row', 'alley', 'broadway']);
const SIDE = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
const streetWords = (s: string) => words(s).trim().split(' ').map(w => STREET[w] || w);
/** The number and street a paragraph starts with ("12 sample st n"), or null when it does not start with a street address. */
function addressOf(text: string): string | null {
  const head = /^\d{1,6}[a-z]? [^,|;\n]{1,80}/i.exec(text);
  if (!head) return null;
  const w = streetWords(head[0]).slice(0, 8);
  let at = w.length - 1;
  while (at > 0 && !(SUFFIX.has(w[at]!) && (at > 1 || w[at] === 'broadway'))) at--;
  if (at < 1) return null;
  if (SIDE.has(w[at + 1] || '')) at++;
  return w.slice(0, at + 1).join(' ');
}

const letters = (s: string) => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');
/** Brackets or parentheses that close in order, so they can stand inside a link. */
function balanced(s: string, open: string, close: string): boolean {
  let depth = 0;
  for (const c of s) { if (c === open) depth++; else if (c === close && --depth < 0) return false; }
  return depth === 0;
}
function linkTo(url: string, title: string): string {
  const t = squash(title).slice(0, 200), u = url.trim().replace(/\s/g, '%20').replace(/</g, '%3C').replace(/>/g, '%3E');
  return `[${balanced(t, '[', ']') ? t : squash(t.replace(/[[\]]/g, ''))}](${balanced(u, '(', ')') ? u : u.replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
}

/**
 * Google's text_blocks as markdown, with the extras of Google's page out: the "Shared" heading at the top, the source cards
 * at the end, doubled link texts, and, where the feed left out a business's name and gave its address, the name of the one
 * source at that address, which is also added to restored. HTML is left as it is: the page that shows it escapes it. '' when there are no blocks.
 */
export function blocksToMd(blocks: unknown, references: unknown, restored: string[] = []): string {
  const list = (Array.isArray(blocks) ? blocks : []).map(obj).filter((x): x is Record<string, unknown> => !!x);
  const refs = (Array.isArray(references) ? references : []).map(obj).filter((x): x is Record<string, unknown> => !!x)
    .map(r => ({ index: r.index, title: str(r.title), link: str(r.link), snippet: str(r.snippet) }));
  const itemsOf = (b: Record<string, unknown> | undefined) => (Array.isArray(b?.list) ? b.list.map(obj).filter((x): x is Record<string, unknown> => !!x) : []);

  if (list[0]?.type === 'heading' && str(list[0].snippet).trim() === 'Shared') list.shift();
  // The source cards: no item has a title, and every item holds the start of a source's title.
  const cards = itemsOf(list[list.length - 1]), starts = refs.map(r => letters(r.title).slice(0, 24)).filter(Boolean);
  if (cards.length && cards.every(i => { const t = letters(str(i.snippet)); return !str(i.title).trim() && starts.some(s => t.includes(s)); })) list.pop();

  const cites = (x: Record<string, unknown>): string => {
    const urls = [{ link: str(x.link), title: '' }, ...(Array.isArray(x.reference_indexes) ? x.reference_indexes : []).map(n => refs.find(r => r.index === n)).filter(r => !!r)];
    const seen = new Set<string>(), out: string[] = [];
    for (const { link, title } of urls) {
      const page = link.trim().replace(/#.*$/s, '');
      if (!/^https?:\/\//i.test(page) || seen.has(page)) continue;
      seen.add(page);
      out.push(linkTo(link, title || refs.find(r => r.link === link)?.title || hostOf(link) || page));
    }
    return out.map(l => ' ' + l).join('');
  };
  let places: Array<{ title: string; at: string }> | null = null;
  const nameAt = (text: string): string => {
    const address = addressOf(text);
    if (!address) return '';
    places ??= refs.map(r => ({ title: squash(r.title).replace(/\*/g, ''), at: ` ${streetWords(r.snippet).join(' ')} ` }));
    const hits = places.filter(p => p.at.includes(` ${address} `));
    if (hits.length !== 1 || !hits[0]!.title) return '';
    restored.push(hits[0]!.title);
    return `**${hits[0]!.title}** `;
  };

  const out: string[] = [];
  for (const b of list) {
    const text = str(b.snippet).split('\n').map(tidy).filter(Boolean).join('\n');
    if (b.type === 'code' || str(b.code)) {
      const code = (str(b.code) || str(b.snippet) || str(b.text)).replace(/\r\n?/g, '\n').replace(/^\n+/, '').trimEnd();
      const fence = '`'.repeat(Math.max(3, 1 + [...code.matchAll(/`+/g)].reduce((n, m) => Math.max(n, m[0].length), 0)));
      if (code) out.push(`${fence}${str(b.language).replace(/[^\w+#.-]/g, '')}\n${code}\n${fence}`);
      continue;
    }
    if (text && b.type === 'heading') out.push(`### ${squash(text)}`);
    else if (text) out.push(nameAt(text) + text + cites(b));
    else if (str(b.text)) out.push(tidy(str(b.text)) + cites(b));
    const items = itemsOf(b).map(i => {
      // "Is it free?:" has a colon Google added after the writer's own mark.
      const title = tidy(str(i.title)).replace(/([.?!:;,\u2026]):$/, '$1').replace(/\*\*/g, ''), snippet = tidy(str(i.snippet));
      const body = (title ? `**${title}**` : '') + (title && snippet && !/^[,.]/.test(snippet) ? ' ' : '') + snippet;
      return body && `- ${body}${cites(i)}`;
    }).filter(Boolean);
    if (items.length) out.push(items.join('\n'));
    const rows = tableRows(b.table).map(r => r.map(c => tidy(c).replace(/\|/g, '\\|'))), width = Math.max(0, ...rows.map(r => r.length));
    const row = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] || '').join(' | ')} |`;
    if (rows.length) out.push([row(rows[0]!), row(Array(width).fill('---')), ...rows.slice(1).map(row)].join('\n'));
  }
  return out.join('\n\n');
}

/**
 * Reads an engine's answer out of a run's output. cloro answers { success, result: { text, sources: [{ position, url,
 * label, footnote }], entities: [{ type, name }] } }; a source with footnote true was read but not cited, so it is left out.
 * result.markdown is the same answer with its formatting; Google's answers come as blocks, which blocksToMd turns into it.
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
  const restored: string[] = [], md = str(o.markdown).replace(/\r\n?/g, '\n').trim() || blocksToMd(o.text_blocks, o.references, restored);
  return { text, md, sources, brands, ...(restored.length ? { restored } : {}) };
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
  /** error is { message } from most providers; cloro nests it one deeper, as { success, error: { code, message } }. */
  providerResponse?: { httpStatus?: number; error?: { message?: unknown; error?: unknown } | string | null };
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
 * The words in the body of a refused request, or in a provider's error. Monid does not publish its shape, so the usual ones are read: message, detail,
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
    // A message at the top is the whole reason; only without one is it looked for deeper.
    const e = b.providerResponse?.error, flat = e && typeof e === 'object' ? e.message : null, msg = typeof flat === 'string' && flat ? flat : saidBy(e);
    return { ok: false, kind: 'provider', error: `${label} answered with an error (${Number.isFinite(http) ? http : 'no status'})${msg ? ': ' + own(env, msg, 160) : ''}.`, reportedMicro, runId, ...(Number.isFinite(http) ? { http } : {}) };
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
  const provider = engine.provider;
  // The run's own cost when Monid reports one. Provider errors are not charged; a run left going (or lost) may be.
  if (!r.ok) {
    const unresolved = r.kind === 'pending' || r.kind === 'lost';
    const costMicro = unresolved ? engine.priceMicro : r.reportedMicro ?? 0;
    return { ok: false, error: r.error, answer: null, costMicro, runId: r.runId, attempts: 1, provider, failure: r.kind, ...(r.http !== undefined ? { http: r.http } : {}), ...(unresolved ? { unresolved: true } : {}) };
  }
  const costMicro = r.reportedMicro ?? engine.priceMicro;
  const answer = readAnswer(r.output);
  if (!answer) return { ok: false, error: `${engine.label} sent no answer.`, answer: null, costMicro, runId: r.runId, attempts: 1, provider, failure: 'empty' };
  return { ok: true, error: null, answer, costMicro, runId: r.runId, attempts: 1, provider };
}

// A key or wallet problem, or a blocked run, will not clear on a retry.
const FINAL_ERRORS = /refused the key|wallet is empty|blocked the run/;

/**
 * Whether a failed check goes to the engine's fallback: only for a failure on the provider's side, read from the failure's
 * kind and status, never its words. Yes for a 5xx from the provider, a run with no answer in it, and no answer in time (a
 * run left going or lost, Monid not reached, or a run Monid timed out). No for any 4xx (the request itself was wrong, or a
 * limit another provider would not lift), a key or wallet problem (the same Monid account either way), a blocked or failed
 * run, and a provider error with no status, since a fallback that may not help is not worth paying for.
 */
export function fallsBack(c: Check): boolean {
  if (c.ok) return false;
  if (c.http !== undefined && c.http < 500) return false;
  switch (c.failure) {
    case 'provider': return c.http !== undefined && c.http >= 500;
    case 'empty': case 'pending': case 'lost': case 'unreached': return true;
    case 'final': return c.error === TOO_LONG;
    default: return false;
  }
}
/** Time a fallback call needs before the deadline: cloro's AI Mode answers in about 16 s, 21 s at the tail. */
export const FALLBACK_MS = 25_000;

/** Asks one engine one prompt, with the engine's retries and then its fallback, until it answers or the deadline passes. */
export async function check(env: Env, engine: Engine, prompt: string, country: string, deadline: number): Promise<Check> {
  const key = String(env.MONID_API_KEY || '').trim();
  if (!key) return { ok: false, error: 'MONID_API_KEY is not set.', answer: null, costMicro: 0, runId: null, attempts: 0 };
  const fb = engine.fallback;
  // With a fallback, the engine's own tries stop FALLBACK_MS early, so a slow or timed out run still leaves the fallback its
  // time. When the deadline is too close for both, the engine's own tries get all of it, as before.
  const own = fb && deadline - FALLBACK_MS > Date.now() + 10_000 ? deadline - FALLBACK_MS : deadline;
  let last: Check | null = null, cost = 0;
  for (let i = 1; i <= engine.tries; i++) {
    if (i > 1 && Date.now() + 5000 > own) break;
    last = await once(env, key, engine, prompt, country, own);
    cost += last.costMicro;
    last = { ...last, costMicro: cost, attempts: i };
    if (last.ok || FINAL_ERRORS.test(last.error || '')) break;
    // A run left going or lost may still answer and bill: another run of it would pay twice for one answer.
    if (last.unresolved) break;
  }
  if (!fb || !last || !fallsBack(last) || Date.now() + FALLBACK_MS > deadline) return last!;
  // The fallback's cost is added only here, when it runs. Every fallback run's stored id names its provider (cloro:<id>,
  // or cloro:none when Monid gave no id), so a check that went to the fallback can be told apart without a new column;
  // ok says whether it answered.
  const second = await once(env, key, { ...engine, provider: fb.provider, endpoint: fb.endpoint, priceMicro: fb.priceMicro, input: fb.input, tries: 1, fallback: undefined }, prompt, country, deadline);
  const runId = `${fb.provider}:${second.runId ?? 'none'}`;
  const attempts = last.attempts + 1;
  if (second.ok) return { ...second, runId, costMicro: cost + second.costMicro, attempts };
  // Both failed: the check is failed, with both reasons and what both cost.
  return { ...second, runId, costMicro: cost + second.costMicro, attempts, error: `${last.error} The fallback also failed: ${second.error}` };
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
