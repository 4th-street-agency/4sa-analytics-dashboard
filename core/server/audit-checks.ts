// The AI audit's page grading and site signals, ported from the Search Dashboard's audit/checks.ts, grade-page.ts,
// grade-site.ts and fetch.ts with their labels, weights and thresholds kept. Two reads per page, on purpose: Firecrawl
// renders JavaScript (what a person sees), and a plain fetch does not (what most AI crawlers see). The gap between
// them is the most useful finding the audit makes.
//
// Severities are high, medium and low, the same words as site health (the Search Dashboard said critical, warning and
// info). Every check keeps what it observed ("133 chars"), and findings are the checks that scored under 60, so a
// pillar can never disagree with the findings beside it.
//
// Plain fetches go through env.fetch, to public host names only (no IP addresses, no localhost or internal names),
// following at most 5 redirects, each checked the same way.
import type { FcPage } from './firecrawl.ts';
import type { Env } from './shared.ts';

export type Severity = 'high' | 'medium' | 'low';
export interface Finding { kind: string; severity: Severity; message: string; detail?: Record<string, unknown> }

// ---------- Fetching ----------

const RAW_TIMEOUT_MS = 15_000;
const RAW_MAX = 2_000_000;
/** Says who is asking, so a site owner reading their logs can tell. */
const USER_AGENT = 'Mozilla/5.0 (compatible; SiteAuditBot/1.0; AI readiness audit)';
const PRIVATE_TLD = new Set(['localhost', 'local', 'internal', 'lan', 'intranet', 'corp', 'home', 'arpa', 'invalid']);

/** A public host name: letters for the top level (so no IP address), and not a local or internal name. */
export function publicHost(host: string): boolean {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)) return false;
  return !PRIVATE_TLD.has(h.split('.').pop() || '');
}
/** A domain as people type it ("https://www.Example.com/page") to its bare host ("example.com"), or null. */
export function normalDomain(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const d = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '');
  return d.length <= 253 && publicHost(d) ? d : null;
}
export const origin = (domain: string) => `https://${domain}`;
export const hostOf = (url: string): string => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };

export interface RawFetch { ok: boolean; status: number | null; html: string; textLength: number | null }

/** A GET with the audit's user agent, through env.fetch, following redirects only to public hosts. */
async function rawGet(env: Env, url: string, accept: string): Promise<{ status: number; text: string } | null> {
  const f = env.fetch || fetch;
  let target = url;
  for (let hop = 0; hop <= 5; hop++) {
    let u: URL;
    try { u = new URL(target); } catch { return null; }
    if (!/^https?:$/.test(u.protocol) || !publicHost(u.hostname)) return null;
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), RAW_TIMEOUT_MS);
    try {
      const r = await f(u.toString(), { headers: { 'user-agent': USER_AGENT, accept }, redirect: 'manual', signal: ac.signal });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { target = new URL(r.headers.get('location')!, u).toString(); continue; }
      return { status: r.status, text: (await r.text()).slice(0, RAW_MAX) };
    } catch { return null; } finally { clearTimeout(t); }
  }
  return null;
}

/** The page without a JavaScript engine, which is what most AI crawlers get. textLength null means unknown. */
export async function rawFetch(env: Env, url: string): Promise<RawFetch> {
  const r = await rawGet(env, url, 'text/html');
  if (!r) return { ok: false, status: null, html: '', textLength: null };
  return { ok: r.status >= 200 && r.status < 300, status: r.status, html: r.text, textLength: visibleTextLength(r.text) };
}

/**
 * Characters a reader would see. Script and style bodies go first: without that, a framework's inlined JSON reads as
 * thousands of characters of content and every JavaScript only site passes the check it should fail.
 */
export function visibleTextLength(html: string): number {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim().length;
}

export interface SiteFile { url: string; found: boolean; status: number | null; body: string }
/** robots.txt, llms.txt and the like. Absent is a finding, not an error. */
export async function fetchSiteFile(env: Env, domain: string, path: string): Promise<SiteFile> {
  const url = `${origin(domain)}${path}`;
  const r = await rawGet(env, url, '*/*');
  const found = !!r && r.status >= 200 && r.status < 300;
  return { url, found, status: r ? r.status : null, body: found ? r!.text.slice(0, 200_000) : '' };
}

// ---------- The check catalogue ----------

export const CHECK_GROUPS = ['content', 'technical', 'crawlers', 'aiOptimization'] as const;
export type CheckGroup = (typeof CHECK_GROUPS)[number];
export interface Check { id: string; label: string; group: CheckGroup; score: number; value: string; severity?: Severity; message?: string }

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
/** Under 60 a check becomes a finding. */
function withFinding(check: Omit<Check, 'severity' | 'message'>, message: string, severity: Severity): Check {
  return check.score >= 60 ? check : { ...check, message, severity };
}

function meta(html: string, attr: string, name: string): string | null {
  const re = new RegExp(`<meta[^>]*${attr}=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i');
  const alt = new RegExp(`<meta[^>]*content=["']([^"']*)["'][^>]*${attr}=["']${name}["']`, 'i');
  return re.exec(html)?.[1] ?? alt.exec(html)?.[1] ?? null;
}
const countTags = (html: string, tag: string) => (html.match(new RegExp(`<${tag}\\b`, 'gi')) ?? []).length;

export function extractJsonLd(html: string): { types: string[]; invalidBlocks: number; raw: unknown[] } {
  const types: string[] = [], raw: unknown[] = [];
  let invalidBlocks = 0;
  const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    try { const parsed = JSON.parse(m[1]!.trim()); raw.push(parsed); collectTypes(parsed, types); } catch { invalidBlocks += 1; }
  }
  return { types: [...new Set(types)], invalidBlocks, raw };
}
function collectTypes(node: unknown, into: string[], depth = 0): void {
  if (depth > 30) return;
  if (Array.isArray(node)) { for (const n of node) collectTypes(n, into, depth + 1); return; }
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>, t = obj['@type'];
  if (typeof t === 'string') into.push(t);
  else if (Array.isArray(t)) for (const x of t) if (typeof x === 'string') into.push(x);
  // @graph and nested entities carry most of the useful types on real sites.
  for (const v of Object.values(obj)) if (v && typeof v === 'object') collectTypes(v, into, depth + 1);
}

/** Every link on the page, internal or external by host. Framer, Astro and most CMS exports write absolute URLs to their own domain. */
export function linkCounts(html: string, pageUrl: string): { internal: number; external: number } {
  const host = hostOf(pageUrl);
  let internal = 0, external = 0;
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["']/gi)) {
    const href = m[1]!.trim();
    if (!href || href.startsWith('#') || /^(mailto:|tel:|javascript:|data:)/i.test(href)) continue;
    if (!/^https?:\/\//i.test(href)) {
      if (href.startsWith('//')) { if (href.slice(2).split('/')[0]!.replace(/^www\./, '') === host) internal++; else external++; }
      else internal++;
      continue;
    }
    const h = hostOf(href);
    if (host && h === host) internal++; else external++;
  }
  return { internal, external };
}

const QUESTION_WORDS = /^(what|why|how|when|where|who|which|can|does|do|is|are|should|will)\b/i;

function contentChecks(page: FcPage): Check[] {
  const html = page.html, md = page.markdown, out: Check[] = [];
  const title = page.title.trim();
  out.push(withFinding({ id: 'title-tag', label: 'Title tag', group: 'content', score: !title ? 0 : title.length > 65 ? 60 : title.length < 20 ? 60 : 100,
    value: title ? `"${title.slice(0, 120)}" (${title.length} chars)` : 'Missing' },
  !title ? 'No title tag. It is the strongest single statement of what a page is.' : `Title is ${title.length} characters, outside the 20 to 65 that display in full.`, !title ? 'high' : 'low'));
  const desc = (page.meta.description || meta(html, 'name', 'description') || '').trim();
  out.push(withFinding({ id: 'meta-description', label: 'Meta description', group: 'content', score: !desc ? 30 : desc.length < 70 || desc.length > 165 ? 70 : 100, value: desc ? `${desc.length} chars` : 'Missing' },
    'No meta description. It is often the snippet an engine reuses when summarising the page.', 'medium'));
  const h1 = countTags(html, 'h1'), h2 = countTags(html, 'h2'), h3 = countTags(html, 'h3');
  out.push(withFinding({ id: 'heading-structure', label: 'Heading structure', group: 'content', score: h1 === 0 ? 30 : h1 > 1 ? 70 : h2 === 0 ? 70 : 100, value: `H1: ${h1}, H2: ${h2}, H3: ${h3}` },
    h1 === 0 ? 'No H1. Nothing states what this page is at the top level.' : `${h1} H1 tags, which blurs what the page is primarily about.`, h1 === 0 ? 'medium' : 'low'));
  const words = md.trim().split(/\s+/).filter(Boolean).length;
  out.push(withFinding({ id: 'content-length', label: 'Content length', group: 'content', score: words < 100 ? 20 : words < 300 ? 60 : words < 600 ? 85 : 100, value: `${words.toLocaleString('en-US')} words` },
    `Only ${words} words. There is not enough here for an AI to quote even if it wanted to.`, words < 100 ? 'high' : 'medium'));
  const headings = [...md.matchAll(/^#{2,4}\s+(.+)$/gm)].map(x => x[1]!.trim());
  const questions = headings.filter(h => QUESTION_WORDS.test(h) || h.endsWith('?'));
  const faqSchema = extractJsonLd(html).types.some(t => /FAQPage|QAPage/i.test(t));
  out.push(withFinding({ id: 'faq-section', label: 'FAQ or Q&A section', group: 'content', score: faqSchema ? 100 : questions.length >= 3 ? 85 : questions.length >= 1 ? 60 : 20,
    value: faqSchema ? 'FAQ schema present' : questions.length > 0 ? `${questions.length} question headings` : 'None detected' },
  'No questions asked and answered. Pages that ask and then answer are the ones AI engines quote.', 'medium'));
  const lists = (md.match(/^\s*([-*+]|\d+\.)\s+/gm) ?? []).length, tables = (md.match(/^\|.*\|$/gm) ?? []).length;
  out.push(withFinding({ id: 'lists-tables', label: 'Lists and tables', group: 'content', score: lists >= 6 || tables >= 3 ? 100 : lists >= 2 ? 70 : 30, value: `${lists} list items, ${tables} table rows` },
    'No lists or tables. Structured blocks are the easiest thing for an AI to extract and reuse.', 'low'));
  const hasStats = /\b\d+([.,]\d+)?\s?(%|percent|x|times)\b/i.test(md);
  const links = linkCounts(html, page.url), external = links.external;
  out.push(withFinding({ id: 'stats-citations', label: 'Statistics and citations', group: 'content', score: hasStats && external > 0 ? 100 : hasStats || external > 0 ? 70 : 30,
    value: `Stats: ${hasStats ? 'yes' : 'no'}, citations: ${external > 0 ? 'yes' : 'no'}` },
  'Nothing on this page cites evidence. Pages that reference sources are more likely to be treated as one.', 'low'));
  out.push(withFinding({ id: 'internal-linking', label: 'Internal linking', group: 'content', score: links.internal >= 10 ? 100 : links.internal >= 3 ? 75 : 40, value: `${links.internal} internal links` },
    'Few internal links. Crawlers reach pages by following them, and a page linked from nowhere is a page nobody finds.', 'low'));
  out.push({ id: 'external-links', label: 'External links and sources', group: 'content', score: external >= 3 ? 100 : external >= 1 ? 70 : 40, value: `${external} external links` });
  return out;
}

function technicalChecks(page: FcPage): Check[] {
  const html = page.html, out: Check[] = [];
  const canonical = /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i.exec(html)?.[1];
  out.push(withFinding({ id: 'canonical', label: 'Canonical tag', group: 'technical', score: canonical ? 100 : 50, value: canonical ? canonical.slice(0, 300) : 'Missing' },
    'No canonical tag, so duplicate URLs can split this page\'s authority.', 'low'));
  const { types, invalidBlocks } = extractJsonLd(html);
  out.push(withFinding({ id: 'structured-data', label: 'Schema.org structured data', group: 'technical',
    score: invalidBlocks > 0 ? 30 : types.length === 0 ? 0 : types.length >= 3 ? 100 : 70,
    value: types.length > 0 ? `Types: ${types.slice(0, 6).join(', ')}${types.length > 6 ? `, +${types.length - 6}` : ''}` : 'None' },
  invalidBlocks > 0 ? `${invalidBlocks} structured data block${invalidBlocks === 1 ? '' : 's'} contain invalid JSON and are ignored by every engine.`
    : 'No structured data. AI engines have to infer what this page is about instead of being told.', 'high'));
  const ogTitle = meta(html, 'property', 'og:title'), ogDesc = meta(html, 'property', 'og:description'), ogImage = meta(html, 'property', 'og:image');
  const ogCount = [ogTitle, ogDesc, ogImage].filter(Boolean).length;
  out.push(withFinding({ id: 'open-graph', label: 'Open Graph tags', group: 'technical', score: ogCount === 3 ? 100 : ogCount === 0 ? 30 : 70,
    value: `Title: ${ogTitle ? 'yes' : 'no'}, description: ${ogDesc ? 'yes' : 'no'}, image: ${ogImage ? 'yes' : 'no'}` },
  'No Open Graph tags. Shared links render without a title or image, which suppresses the clicks that build authority.', 'low'));
  const https = page.url.startsWith('https://');
  out.push(withFinding({ id: 'https', label: 'HTTPS', group: 'technical', score: https ? 100 : 0, value: https ? 'Secure' : 'Not secure' },
    'Served over plain HTTP. Browsers warn visitors and engines discount it.', 'high'));
  const robots = page.meta.robots || meta(html, 'name', 'robots') || '';
  const noindex = /noindex/i.test(robots);
  out.push(withFinding({ id: 'robots-meta', label: 'Robots meta', group: 'technical', score: noindex ? 0 : 100, value: robots ? robots.slice(0, 100) : 'None (indexable by default)' },
    'Marked noindex, so it is excluded from search entirely.', 'high'));
  const lang = /<html[^>]*\blang=["']([^"']+)["']/i.exec(html)?.[1];
  out.push(withFinding({ id: 'lang', label: 'Language attribute', group: 'technical', score: lang ? 100 : 50, value: lang ? lang.slice(0, 20) : 'Missing' },
    'No lang attribute, so engines have to guess the language.', 'low'));
  const viewport = meta(html, 'name', 'viewport');
  out.push(withFinding({ id: 'viewport', label: 'Mobile viewport', group: 'technical', score: viewport ? 100 : 20, value: viewport ? 'Present' : 'Missing' },
    'No mobile viewport tag. The page will render at desktop width on a phone.', 'medium'));
  const images = [...html.matchAll(/<img\b[^>]*>/gi)], withAlt = images.filter(m => /\balt=/i.test(m[0])).length;
  out.push(withFinding({ id: 'image-alt', label: 'Image alt text', group: 'technical', score: images.length === 0 ? 100 : Math.round((withAlt / images.length) * 100),
    value: images.length === 0 ? 'No images' : `${withAlt}/${images.length} images have alt text` },
  `${images.length - withAlt} images have no alt text, so their content is invisible to a model.`, 'low'));
  const preconnect = (html.match(/rel=["']preconnect["']/gi) ?? []).length, preload = (html.match(/rel=["']preload["']/gi) ?? []).length;
  out.push({ id: 'perf-hints', label: 'Performance hints', group: 'technical', score: preconnect + preload >= 2 ? 100 : preconnect + preload === 1 ? 80 : 60, value: `Preconnect: ${preconnect}, preload: ${preload}` });
  if (page.status !== null) {
    const status = page.status;
    out.push(withFinding({ id: 'status-code', label: 'HTTP status', group: 'technical', score: status >= 400 ? 0 : status >= 300 ? 70 : 100, value: String(status) },
      `Returns ${status}. Anything linking here is wasted.`, 'high'));
  }
  return out;
}

function crawlerChecks(page: FcPage, raw: RawFetch): Check[] {
  const out: Check[] = [];
  const rendered = visibleTextLength(page.html) || page.markdown.length;
  const ratio = raw.textLength === null || rendered === 0 ? null : raw.textLength / rendered;
  out.push(withFinding({ id: 'renders-without-js', label: 'Content without JavaScript', group: 'crawlers',
    // Unmeasurable scores neutral, never zero: a check that could not run must not read as a failure.
    score: ratio === null ? 60 : clamp(ratio * 130),
    value: ratio === null ? 'Could not be measured' : `${Math.round(ratio * 100)}% of content present in raw HTML` },
  ratio !== null && ratio < 0.3
    ? `This page is effectively empty without JavaScript: about ${Math.round(ratio * 100)}% of the content is in the raw HTML. Most AI crawlers do not run JavaScript.`
    : `Only about ${Math.round((ratio ?? 0) * 100)}% of this page exists before JavaScript runs.`, ratio !== null && ratio < 0.3 ? 'high' : 'medium'));
  const noai = /<meta[^>]*name=["'](noai|noimageai)["']/i.test(page.html);
  out.push(withFinding({ id: 'noai-meta', label: 'AI opt-out meta', group: 'crawlers', score: noai ? 0 : 100, value: noai ? 'noai meta present' : 'None' },
    'A noai meta tag asks AI engines to ignore this page entirely.', 'high'));
  return out;
}

const AUTHOR_HINT = /(\bby\s+[A-Z][a-z]+\s+[A-Z][a-z]+)|rel=["']author["']|itemprop=["']author["']|"author"\s*:/;
const DATE_HINT = /(datePublished|dateModified|article:published_time|itemprop=["']datePublished["'])/i;

function aiChecks(page: FcPage): Check[] {
  const html = page.html, md = page.markdown, { types } = extractJsonLd(html), out: Check[] = [];
  const speakable = types.some(t => /speakable/i.test(t)) || /"speakable"/i.test(html);
  out.push(withFinding({ id: 'speakable', label: 'Speakable schema', group: 'aiOptimization', score: speakable ? 100 : 40, value: speakable ? 'Present' : 'No speakable markup' },
    'No speakable markup. It tells voice and assistant surfaces which passages are safe to read aloud.', 'low'));
  const hasAuthor = AUTHOR_HINT.test(html) || types.includes('Person');
  out.push(withFinding({ id: 'author-eeat', label: 'Author and E-E-A-T signals', group: 'aiOptimization', score: hasAuthor ? 100 : 20, value: hasAuthor ? 'Author signals present' : 'No author signals detected' },
    'No named author. Attribution is one of the clearest signals a model uses to decide whether content is worth trusting.', 'medium'));
  const hasDate = DATE_HINT.test(html);
  out.push(withFinding({ id: 'freshness', label: 'Content freshness signals', group: 'aiOptimization', score: hasDate ? 100 : 20, value: hasDate ? 'Date markup present' : 'No date or freshness indicators' },
    'No published or updated date in the markup. Undated content reads as stale, and models prefer recent sources.', 'medium'));
  // "X is a Y", "X refers to", "X means": the shape a model lifts when it answers a definitional question.
  const definitions = (md.match(/\b[A-Z][\w\s]{2,40}\s+(is|are|refers to|means|stands for)\s+(a|an|the)\b/g) ?? []).length;
  out.push(withFinding({ id: 'definitional', label: 'Definitional content', group: 'aiOptimization', score: definitions >= 3 ? 100 : definitions >= 1 ? 60 : 30, value: `${definitions} definition pattern${definitions === 1 ? '' : 's'} found` },
    'No definitional sentences. Models quote passages that define a thing plainly.', 'low'));
  const comparisons = /\b(vs\.?|versus|compared to|better than|difference between|pros and cons)\b/i.test(md);
  out.push({ id: 'comparison', label: 'Comparison content', group: 'aiOptimization', score: comparisons ? 100 : 50, value: comparisons ? 'Comparison patterns detected' : 'None detected' });
  const firstHand = /\b(we|our team|in our experience|we tested|we found|our clients)\b/i.test(md);
  out.push({ id: 'first-hand', label: 'First-hand experience', group: 'aiOptimization', score: firstHand ? 100 : 50, value: firstHand ? 'First-person evidence present' : 'None detected' });
  return out;
}

export function runChecks(page: FcPage, raw: RawFetch): Check[] {
  return [...contentChecks(page), ...technicalChecks(page), ...crawlerChecks(page, raw), ...aiChecks(page)];
}
export function groupScore(checks: Check[], group: CheckGroup): number {
  const mine = checks.filter(c => c.group === group);
  return mine.length ? clamp(mine.reduce((s, c) => s + c.score, 0) / mine.length) : 0;
}

// ---------- Page grade ----------

export const PAGE_PILLARS = ['renderability', 'structuredData', 'answerability', 'eeat', 'technical'] as const;
export type PagePillar = (typeof PAGE_PILLARS)[number];
export const PAGE_PILLAR_LABEL: Record<PagePillar, string> = {
  renderability: 'Machine readability', structuredData: 'Structured data', answerability: 'Answerability', eeat: 'Trust signals', technical: 'Technical'
};
/** Renderability weighs most: if the content is not in the HTML, every other pillar is moot for an AI crawler. */
export const PAGE_WEIGHTS: Record<PagePillar, number> = { renderability: 30, structuredData: 20, answerability: 25, eeat: 12, technical: 13 };

export function letter(score: number): string {
  return score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';
}

export interface PageGrade { score: number; grade: string; pillars: Record<PagePillar, number>; checks: Check[]; findings: Finding[]; wordCount: number; schemaTypes: string[]; rendersWithoutJs: boolean | null }
const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** Pillars are averages over check groups, and findings are the checks that scored badly: one source of truth. */
export function gradePage(page: FcPage, raw: RawFetch): PageGrade {
  const checks = runChecks(page, raw);
  const renderCheck = checks.find(c => c.id === 'renders-without-js');
  const pillars: Record<PagePillar, number> = {
    renderability: groupScore(checks, 'crawlers'),
    structuredData: checks.find(c => c.id === 'structured-data')?.score ?? 0,
    answerability: groupScore(checks, 'content'),
    eeat: groupScore(checks, 'aiOptimization'),
    technical: groupScore(checks, 'technical')
  };
  const total = PAGE_PILLARS.reduce((s, p) => s + pillars[p] * PAGE_WEIGHTS[p], 0);
  const score = clamp(total / PAGE_PILLARS.reduce((s, p) => s + PAGE_WEIGHTS[p], 0));
  const findings = checks.filter(c => c.severity && c.message).sort((a, b) => RANK[a.severity!] - RANK[b.severity!] || a.score - b.score)
    .map(c => ({ kind: c.id, severity: c.severity!, message: c.message!, detail: { value: c.value, score: c.score } }));
  return { score, grade: letter(score), pillars, checks, findings, wordCount: page.markdown.trim().split(/\s+/).filter(Boolean).length,
    schemaTypes: extractJsonLd(page.html).types, rendersWithoutJs: renderCheck?.value === 'Could not be measured' ? null : !!renderCheck && renderCheck.score >= 40 };
}

// ---------- Site signals ----------

/** The crawlers that matter, named, so a finding can say which AI cannot read the site. */
export const AI_CRAWLERS = [
  { agent: 'GPTBot', feeds: 'ChatGPT training and browsing' },
  { agent: 'OAI-SearchBot', feeds: 'ChatGPT search results' },
  { agent: 'ChatGPT-User', feeds: 'ChatGPT when a user follows a link' },
  { agent: 'ClaudeBot', feeds: 'Claude' },
  { agent: 'PerplexityBot', feeds: 'Perplexity' },
  { agent: 'Google-Extended', feeds: 'Google Gemini and AI Overviews' },
  { agent: 'Applebot-Extended', feeds: 'Apple Intelligence' },
  { agent: 'CCBot', feeds: 'Common Crawl, which most models train on' },
  { agent: 'Bytespider', feeds: 'TikTok search' }
] as const;

interface RobotsGroup { agents: string[]; disallows: string[]; allows: string[] }
/** robots.txt into user agent groups. Consecutive User-agent lines share one rule block. */
export function parseRobots(body: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null, expectingAgents = false;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [rawField, ...rest] = line.split(':');
    const field = rawField!.trim().toLowerCase(), value = rest.join(':').trim();
    if (field === 'user-agent') {
      if (!current || !expectingAgents) { current = { agents: [], disallows: [], allows: [] }; groups.push(current); expectingAgents = true; }
      current.agents.push(value.toLowerCase());
    } else if (field === 'disallow' || field === 'allow') {
      if (!current) continue;
      expectingAgents = false;
      (field === 'disallow' ? current.disallows : current.allows).push(value);
    }
  }
  return groups;
}
/** Whether an agent is blocked from the site root. A group naming the agent wins over the wildcard. */
export function isBlocked(groups: RobotsGroup[], agent: string): boolean {
  const lower = agent.toLowerCase();
  const group = groups.find(g => g.agents.includes(lower)) ?? groups.find(g => g.agents.includes('*'));
  if (!group || !group.disallows.some(d => d.trim() === '/')) return false;
  return !group.allows.some(a => a.trim() === '/');
}
export const sitemapDirectives = (body: string): string[] => [...body.matchAll(/^\s*sitemap:\s*(\S+)\s*$/gim)].map(m => m[1]!);
const SITEMAP_FALLBACKS = ['/sitemap.xml', '/sitemap-index.xml', '/sitemap_index.xml', '/sitemap.xml.gz', '/wp-sitemap.xml'];

export interface SiteSignals {
  robots: { found: boolean; url: string; blocked: Array<{ agent: string; feeds: string }>; allowed: string[] };
  llmsTxt: { found: boolean; url: string; bytes: number };
  sitemap: { found: boolean; url: string; urlCount: number };
  score: number; grade: string; findings: Finding[];
}

async function findSitemap(env: Env, domain: string, robotsBody: string): Promise<SiteSignals['sitemap']> {
  for (const url of sitemapDirectives(robotsBody).slice(0, 3)) {
    const r = await rawGet(env, url, 'application/xml');
    if (r && r.status >= 200 && r.status < 300) return { found: true, url: url.slice(0, 500), urlCount: (r.text.slice(0, 500_000).match(/<loc>/g) ?? []).length };
  }
  for (const path of SITEMAP_FALLBACKS) {
    const file = await fetchSiteFile(env, domain, path);
    if (file.found) return { found: true, url: file.url, urlCount: (file.body.match(/<loc>/g) ?? []).length };
  }
  return { found: false, url: `${origin(domain)}/sitemap.xml`, urlCount: 0 };
}

/** robots.txt, llms.txt and the sitemap, graded once per audit. The AI access check leads, because it gates the rest. */
export async function gradeSiteSignals(env: Env, domain: string): Promise<SiteSignals> {
  const [robotsFile, llms] = await Promise.all([fetchSiteFile(env, domain, '/robots.txt'), fetchSiteFile(env, domain, '/llms.txt')]);
  const sitemap = await findSitemap(env, domain, robotsFile.body);
  const findings: Finding[] = [];
  let score = 100;
  const groups = robotsFile.found ? parseRobots(robotsFile.body) : [];
  const blocked = AI_CRAWLERS.filter(c => isBlocked(groups, c.agent)).map(c => ({ agent: c.agent, feeds: c.feeds }));
  const allowed = AI_CRAWLERS.filter(c => !blocked.some(b => b.agent === c.agent)).map(c => c.agent as string);
  if (!robotsFile.found) {
    findings.push({ kind: 'no-robots-txt', severity: 'low', message: 'No robots.txt. Nothing is blocked, but there is also no sitemap directive pointing crawlers at the full site.' });
    score -= 8;
  }
  if (blocked.length > 0) {
    score -= Math.min(70, blocked.length * 18);
    findings.push({ kind: 'ai-crawlers-blocked', severity: 'high', detail: { blocked },
      message: `robots.txt blocks ${blocked.length} AI crawler${blocked.length === 1 ? '' : 's'}, including ${blocked.slice(0, 3).map(b => b.agent).join(', ')}. ${blocked[0]!.feeds} cannot read this site at all.` });
  }
  if (llms.found && llms.body.trim().length > 0) score = Math.min(100, score + 5);
  else findings.push({ kind: 'no-llms-txt', severity: 'low', message: 'No llms.txt. It is an emerging convention for telling AI engines which pages matter most, and almost no competitor has one yet.' });
  if (!sitemap.found) {
    findings.push({ kind: 'no-sitemap', severity: 'medium', message: 'No sitemap could be found, in robots.txt or at any of the usual locations, so crawlers have to find every page by following links.' });
    score -= 12;
  }
  const finalScore = clamp(score);
  return { robots: { found: robotsFile.found, url: robotsFile.url, blocked, allowed }, llmsTxt: { found: llms.found && llms.body.trim().length > 0, url: llms.url, bytes: llms.body.length },
    sitemap, score: finalScore, grade: letter(finalScore), findings };
}
