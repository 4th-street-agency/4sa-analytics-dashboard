// The AI audit's AI visibility pillar and its prompt suggestions, ported from the Search Dashboard's
// audit/ai-visibility.ts, suggest-prompts.ts and parse-prompts.ts. Answers come through Monid (monid.ts check()), on
// the site's own MONID_API_KEY, instead of the five direct provider connectors the Search Dashboard used.
//
// Every prompt runs on every engine, prompt by prompt, so if the cap stops the run every engine has answered the same
// leading prompts. Before each call the most it can cost (price times tries) is held against the shared Monid cap
// (spend.ts reserve, one statement); after it, the hold is settled to what it really cost. A failed answer is "no answer": kept in the
// transcript with its reason and left out of every rate and the score. When no answer came back at all, the pillar
// is not measured and is left out of the audit's score (the Search Dashboard scored it a neutral 50).
import { check, citedAt, DEFAULT_ENGINES, engineOf, namedIn, type Engine } from './monid.ts';
import { reserve, settle, type Hold } from './spend.ts';
import { extractJsonLd, letter, type Finding } from './audit-checks.ts';
import type { FcPage } from './firecrawl.ts';
import type { Env, Query } from './shared.ts';

/** Most prompts per audit. The cost cap is the real guard; this keeps the report readable. */
export const MAX_PROMPTS = 25;
const EXCERPT_CHARS = 2_500;
const PARALLEL = 3;
/** A call starts only with this much of the run left, and gets at most AI_CALL_MS. */
const START_MS = 60_000;
const AI_CALL_MS = 90_000;

export interface PromptResult {
  prompt: string; engine: string; label: string;
  ok: boolean; error: string | null;
  /** Null when the call failed, which is not the same as absent. */
  mentioned: boolean | null;
  citedDomains: string[]; citedOwnSite: boolean;
  /** The sentence the name appeared in. */
  mentionContext: string | null;
  excerpt: string; excerptTruncated: boolean;
  sources: Array<{ domain: string; url: string; title: string }>;
  costMicro: number;
}

/** What the visibility step keeps between runs, in the audit's result. */
export interface AiState {
  prompts: string[]; engines: string[]; dropped: number;
  next: number; results: Array<PromptResult & { i: number }>;
  capped: { ran: number; planned: number } | null; stopped: string | null; skipped: string | null;
}

export function aiStart(prompts: string[], engines = DEFAULT_ENGINES): AiState {
  const clean = parsePrompts(prompts.join('\n'));
  return { prompts: clean.slice(0, MAX_PROMPTS), engines: engines.filter(e => engineOf(e)), dropped: Math.max(0, clean.length - MAX_PROMPTS), next: 0, results: [], capped: null, stopped: null, skipped: null };
}

function contextOf(text: string, names: string[]): string | null {
  const lower = text.toLowerCase();
  for (const n of names) {
    const i = lower.indexOf(n.toLowerCase());
    if (i < 0) continue;
    const start = Math.max(0, text.lastIndexOf('.', i) + 1), end = text.indexOf('.', i + n.length);
    return text.slice(start, end < 0 ? Math.min(text.length, i + 240) : end + 1).replace(/\s+/g, ' ').trim().slice(0, 300);
  }
  return null;
}

/**
 * Runs the next calls, a few at a time, until every call has run, the run's time is short, or the Monid cap would be
 * passed. Returns true when the step is done. cost(micro) is told what each call cost.
 */
export async function aiBatch(q: Query, env: Env, s: AiState, who: { domain: string; names: string[]; country: string }, deadline: number, cost: (micro: number) => void): Promise<boolean> {
  if (s.skipped || s.capped || s.stopped) return true;
  if (!String(env.MONID_API_KEY || '').trim()) { s.skipped = 'MONID_API_KEY is not set, so AI visibility was not measured.'; return true; }
  if (!s.prompts.length || !s.engines.length) { s.skipped = 'No prompts were set for this audit. Add target prompts on AI search, Target prompts, or send prompts with the audit.'; return true; }
  const planned = s.prompts.length * s.engines.length;
  const worker = async () => {
    while (s.next < planned && !s.capped && !s.stopped) {
      if (deadline - Date.now() < START_MS) return;
      // The call is taken before the first await, so two workers never take the same one.
      const i = s.next++, engine = engineOf(s.engines[i % s.engines.length]!) as Engine, prompt = s.prompts[Math.floor(i / s.engines.length)]!;
      // Held against the shared cap in one statement before the call, so parallel workers and other features cannot pass it.
      const hold = await reserve(q, env, 'monid', 1, engine.priceMicro * engine.tries);
      if (!hold) { s.capped = { ran: s.results.length, planned }; return; }
      // An earlier call was refused while this hold was taken: give it back, so the run stops at the same leading prompts.
      if (s.capped || s.stopped) { await settle(q, hold, 0, 0); return; }
      const c = await check(env, engine, prompt, who.country, Math.min(deadline - 3000, Date.now() + AI_CALL_MS));
      await settle(q, hold, 1, c.costMicro);
      cost(c.costMicro);
      const a = c.answer, text = a ? a.text : '';
      const domains = a ? [...new Set(a.sources.map(x => x.domain))] : [];
      s.results.push({ i, prompt, engine: engine.id, label: engine.label, ok: c.ok, error: c.ok ? null : (c.error || 'No answer.'),
        mentioned: a ? !!namedIn(text, who.names) : null, citedDomains: domains.slice(0, 20), citedOwnSite: a ? citedAt(a.sources, who.domain) !== null : false,
        mentionContext: a ? contextOf(text, who.names) : null, excerpt: text.slice(0, EXCERPT_CHARS), excerptTruncated: text.length > EXCERPT_CHARS,
        sources: a ? a.sources.slice(0, 10) : [], costMicro: c.costMicro });
      // A key or wallet problem will not clear on the next call.
      if (!c.ok && /refused the key|wallet is empty/.test(c.error || '')) s.stopped = c.error;
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, planned) }, worker));
  const cap = s.capped as AiState['capped'];
  if (cap) cap.ran = s.results.length;
  s.results.sort((a, b) => a.i - b.i);
  return s.next >= planned || !!s.capped || !!s.stopped;
}

export interface AiVisibility {
  ran: boolean; skipped: string | null;
  prompts: PromptResult[]; engines: string[];
  byEngine: Array<{ engine: string; label: string; answered: number; failed: number; mentionRate: number; citationRate: number }>;
  answered: number; failed: number;
  mentionRate: number | null; citationRate: number | null;
  topCompetitors: Array<{ domain: string; times: number }>;
  /** Null when no answer came back: the pillar is then left out of the score. */
  score: number | null; grade: string | null;
  capped: { ran: number; planned: number } | null;
  findings: Finding[];
}

const rate = (rows: PromptResult[], pick: (r: PromptResult) => boolean) => (rows.length ? rows.filter(pick).length / rows.length : 0);

export function summarizeAi(s: AiState, domain: string, name: string): AiVisibility {
  const results = s.results.map(({ i: _i, ...r }) => r);
  const base = { prompts: results, engines: s.engines.map(e => engineOf(e)?.label || e), capped: s.capped };
  const answered = results.filter(r => r.ok);
  const notRun = (reason: string): AiVisibility => ({ ...base, ran: false, skipped: reason, byEngine: [], answered: 0, failed: results.length, mentionRate: null, citationRate: null,
    topCompetitors: [], score: null, grade: null, findings: [{ kind: 'ai-visibility-not-run', severity: 'low', message: `AI visibility was not measured: ${reason.replace(/\.$/, '')}. It is left out of the score.` }] });
  if (s.skipped) return notRun(s.skipped);
  if (!answered.length) {
    if (s.capped && !results.length) return notRun(`the monthly Monid cap (ANALYTICS_MONID_MONTHLY_CAP) is reached, so no AI engine was asked`);
    return notRun(results.find(r => r.error)?.error || 'every call failed');
  }
  const mentionRate = rate(answered, r => !!r.mentioned), citationRate = rate(answered, r => r.citedOwnSite);
  const byEngine = s.engines.map(e => {
    const mine = results.filter(r => r.engine === e), ok = mine.filter(r => r.ok);
    return { engine: e, label: engineOf(e)?.label || e, answered: ok.length, failed: mine.length - ok.length, mentionRate: rate(ok, r => !!r.mentioned), citationRate: rate(ok, r => r.citedOwnSite) };
  }).filter(b => b.answered > 0 || b.failed > 0);
  const counts = new Map<string, number>();
  for (const r of answered) for (const d of r.citedDomains) if (d !== domain && !d.endsWith('.' + domain)) counts.set(d, (counts.get(d) || 0) + 1);
  const topCompetitors = [...counts.entries()].map(([d, times]) => ({ domain: d, times })).sort((a, b) => b.times - a.times || a.domain.localeCompare(b.domain)).slice(0, 8);
  // A citation is worth more than a mention: being named is good, being linked is what sends traffic.
  const score = Math.round(mentionRate * 40 + citationRate * 60);
  const findings: Finding[] = [];
  if (mentionRate === 0) findings.push({ kind: 'never-mentioned', severity: 'high', detail: { topCompetitors },
    message: `${name} was not named in any of the ${answered.length} answers across ${byEngine.length} AI engine${byEngine.length === 1 ? '' : 's'}.${topCompetitors.length ? ` ${topCompetitors[0]!.domain} was cited instead.` : ''}` });
  else if (citationRate === 0) findings.push({ kind: 'mentioned-never-cited', severity: 'medium', message: 'The business gets named but the site is never linked, so the answer never sends anyone here.' });
  if (s.dropped > 0) findings.push({ kind: 'prompts-over-limit', severity: 'low', message: `${s.prompts.length + s.dropped} prompts were set but only the first ${MAX_PROMPTS} were run. Rates cover those ${MAX_PROMPTS}.` });
  if (s.capped) findings.push({ kind: 'ai-check-capped', severity: 'low', detail: { ...s.capped },
    message: `The monthly Monid cap (ANALYTICS_MONID_MONTHLY_CAP) stopped the AI check after ${s.capped.ran} of ${s.capped.planned} planned calls. Rates cover only the calls that ran.` });
  const failed = results.length - answered.length;
  if (failed) findings.push({ kind: 'partial-ai-check', severity: 'low', message: `${failed} of ${results.length} calls failed and were left out of the rates.` });
  return { ...base, ran: true, skipped: null, byEngine, answered: answered.length, failed, mentionRate, citationRate, topCompetitors, score, grade: letter(score), findings };
}

// ---------- Prompts ----------

/** A pasted block into prompts: one per line, and a line that is plainly a comma list is split again. */
export function parsePrompts(input: string): string[] {
  const out: string[] = [];
  for (const line of String(input || '').split(/\r?\n/).map(l => l.trim().replace(/\s+/g, ' ')).filter(Boolean)) {
    const commas = (line.match(/,/g) ?? []).length;
    if (line.length > 200 && commas >= 3) { for (const part of line.split(',')) { const p = part.trim(); if (p.length >= 8) out.push(p); } }
    else if (line.length >= 8) out.push(line);
  }
  const seen = new Set<string>();
  return out.map(p => p.slice(0, 300)).filter(p => { const k = p.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Prompts proposed for an audit. Target prompts ask for more (prompts.ts SUGGEST_COUNT) through the same suggester. */
export const SUGGESTION_COUNT = 8;
/** The most any one suggestion call asks for. */
export const SUGGESTION_MAX = 20;

/** The model's reply into prompt lines. Models wrap lists in preamble and numbering, so this is parsing, not trust. */
export function parseSuggestions(text: string, max = SUGGESTION_COUNT): { understanding: string | null; prompts: string[] } {
  let understanding: string | null = null;
  const prompts: string[] = [];
  for (const line of text.split(/\r?\n/).map(l => l.trim())) {
    if (!line) continue;
    const business = /^BUSINESS:\s*(.+)$/i.exec(line);
    if (business) { understanding = business[1]!.trim().slice(0, 300); continue; }
    const p = /^(?:PROMPT:\s*|[-*]\s+|\d+[.)]\s+)(.+)$/i.exec(line);
    if (p) { const cleaned = p[1]!.replace(/^["'“”]|["'“”]$/g, '').replace(/\*\*/g, '').trim(); if (cleaned.length >= 12) prompts.push(cleaned.slice(0, 300)); }
  }
  return { understanding, prompts: [...new Set(prompts)].slice(0, Math.max(1, Math.min(SUGGESTION_MAX, max))) };
}

/** Where a business operates, read from its home page: structured data first, then geo meta tags. */
export function detectLocality(html: string): string {
  let city: string | null = null, region: string | null = null;
  const areas: string[] = [];
  for (const block of extractJsonLd(html).raw) {
    const stack: unknown[] = [block];
    for (let n = 0; stack.length && n < 500; n++) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) { stack.push(...node); continue; }
      const o = node as Record<string, unknown>, addr = o.address as Record<string, unknown> | undefined;
      if (addr && typeof addr === 'object') {
        if (!city && typeof addr.addressLocality === 'string') city = addr.addressLocality.trim();
        if (!region && typeof addr.addressRegion === 'string') region = addr.addressRegion.trim();
      }
      if (typeof o.areaServed === 'string' && o.areaServed.trim().length >= 3) areas.push(o.areaServed.trim());
      for (const v of Object.values(o)) if (v && typeof v === 'object') stack.push(v);
    }
  }
  if (!city && !region) {
    city = /<meta[^>]*name=["']geo\.placename["'][^>]*content=["']([^"']+)["']/i.exec(html)?.[1]?.trim() ?? null;
    region = /<meta[^>]*name=["']geo\.region["'][^>]*content=["']([^"']+)["']/i.exec(html)?.[1]?.replace(/^US-/i, '').trim() ?? null;
  }
  const parts = [city && region ? `${city}, ${region}` : city || region || ''].filter(Boolean);
  const more = [...new Set(areas)].filter(a => a !== city && a !== region).slice(0, 6);
  if (more.length) parts.push(`also serving ${more.join(', ')}`);
  return parts.join('; ').slice(0, 300);
}

const instruction = (count: number, more: boolean) => `You are helping audit whether a business appears in AI search answers.

Below is the homepage of a company${more ? ', and some of the pages it links to' : ''}. Work out what they sell and where they operate, then write ${count} questions that a real potential customer might type into ChatGPT or Perplexity when looking for a business like this one.

Rules:
- Write questions a buyer would ask, not keywords.
- Most questions must NOT name the company, because the point is to test whether they surface unprompted for their category.
- Make the last question a direct one about the company by name.

Reply in exactly this format and nothing else:
BUSINESS: <one sentence on what they do and where>
PROMPT: <question>
PROMPT: <question>
(and so on)`;
/** At least this many of count questions name a place, when the business has one: 6 of the audit's 8. */
const localCount = (count: number) => Math.ceil(count * 0.75);
const MORE_CHARS = 1500;

/** The engine that writes suggestions. Its listed price (one answer, retried once) is what a suggestion costs. */
export const SUGGEST_ENGINE = 'perplexity';

/**
 * Proposes prompts from the site's own home page (and any other pages given, a short part of each), asked of one AI engine
 * through Monid (one paid call, under the cap). Suggestions only: someone reads them before an audit runs on them or
 * they are tracked. count is how many to ask for: SUGGESTION_COUNT for an audit.
 */
export async function suggestFromHome(q: Query, env: Env, home: FcPage, country: string, opts: { count?: number; more?: FcPage[]; hold?: Hold } = {}): Promise<{ prompts: string[]; understanding: string | null; locality: string; error: string | null }> {
  const count = Math.max(1, Math.min(SUGGESTION_MAX, opts.count ?? SUGGESTION_COUNT)), more = (opts.more || []).filter(p => p.markdown.trim());
  const locality = detectLocality(home.html);
  const engine = engineOf(SUGGEST_ENGINE) as Engine;
  if (!String(env.MONID_API_KEY || '').trim()) return { prompts: [], understanding: null, locality, error: 'Add MONID_API_KEY to suggest prompts.' };
  // A hold the caller already took (suggestFromSite takes it before reading any page), else one taken here.
  const hold = opts.hold ?? await reserve(q, env, 'monid', 1, engine.priceMicro * engine.tries);
  if (!hold) return { prompts: [], understanding: null, locality, error: 'The monthly Monid cap (ANALYTICS_MONID_MONTHLY_CAP) is reached, so no prompts were suggested.' };
  const localRule = locality
    ? `\n\nThis business operates in: ${locality}.\nAt least ${localCount(count)} of the ${count} questions must name one of those places, the way a local customer would type it.`
    : '\n\nNo location could be established from the page, so write questions that do not assume one.';
  const context = [`URL: ${home.url}`, home.title ? `Title: ${home.title}` : '', home.meta.description ? `Description: ${home.meta.description}` : '', '', home.markdown.slice(0, 4000)].filter(Boolean).join('\n');
  const others = more.map(p => [`URL: ${p.url}`, p.title ? `Title: ${p.title}` : '', '', p.markdown.slice(0, MORE_CHARS)].filter(Boolean).join('\n'));
  const c = await check(env, engine, `${instruction(count, others.length > 0)}${localRule}\n\n---\n\n${[context, ...others].join('\n\n---\n\n')}`, country, Date.now() + AI_CALL_MS);
  await settle(q, hold, 1, c.costMicro);
  if (!c.ok || !c.answer) return { prompts: [], understanding: null, locality, error: c.error || 'No answer.' };
  const { understanding, prompts } = parseSuggestions(c.answer.text, count);
  return prompts.length ? { prompts, understanding, locality, error: null } : { prompts: [], understanding, locality, error: 'The answer came back but no usable prompts could be read from it.' };
}
