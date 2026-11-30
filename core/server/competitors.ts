// Competitors and the war room. One route, /admin/api/content/competitors (signed in; a change is same origin, application/json):
//   GET                              { ok, configured, error, spend, site, competitors, suggested, refreshCalls, authorityCalls,
//                                    refreshCost, authorityCost, windowDays }. Through Monid (spend.via 'monid', dataforseo.ts
//                                    usage) refreshCost is Monid's listed price for one competitor's pull and authorityCost for
//                                    the authority lookup, in dollars; both are null on the direct route, which counts calls.
//                                    refresh and authority answer with cost, the Monid dollars they spent (null when direct).
//   POST                             { domain, name?, aliases? }   adds a competitor. 201 { ok, competitor }
//   DELETE ?domain=                  removes it with its numbers
//   POST ?action=refresh[&domain=]   organic footprint and top keywords from DataForSEO: 2 calls per competitor (all of them, or one)
//   POST ?action=authority           domain authority and backlinks for the site and every competitor: 3 calls in all
// Two halves, kept apart by what they cost:
//   Free, always current: AI share. For the last AI_WINDOW_DAYS days, every answer the target prompts already paid for is read
//   once per competitor. Named: the name or an alias appears in the answer text as whole words (the text kept for an answer is
//   its first 600 characters, plus the brands the engine listed). Cited: the competitor's domain, or a subdomain, is one of the
//   answer's sources. The two are counted apart and never averaged. A failed answer (ok = false) is no answer: it is left out of
//   both the count and the total, so a timeout never lowers a share.
//   Paid, on demand: organic footprint and the top KEYWORD_LIMIT keywords (stored in a_competitor_snapshots), and authority (a_authority).
// Keyword gaps are terms a competitor ranks in the top 10 for, with at least MIN_GAP_VOLUME searches a month, that the site has no
// Search Console impressions for in the last 28 days. Brand names, street addresses and a rival's portfolio pages are left out.
// A refresh checks that it can afford each competitor (2 calls) before it starts it, and stops at the monthly limit
// (ANALYTICS_DATAFORSEO_MONTHLY_CALLS), so a competitor is never half paid for. A wrong login ends the pull at the first refusal.

import { commonWords, domainLabel, isBranded, isOwnName, nameGroups, WEAK } from './brand-match.ts';
import { AUTHORITY_CALLS, bareHost, bulkAuthority, domainOverview, lastFailure, listedMicro, rankedKeywords, spentBetween, usage, type Authority, type Ranked } from './dataforseo.ts';
import { canEditKeywords, gscQueries, windowStart } from './keywords.ts';
import { configured } from './keys.ts';
import { citedAt, namedIn, type Source } from './monid.ts';
import { db, guard, json, nowOf, requestHosts, sameOrigin, sessionEmail, signedOut, text, type Env, type Query } from './shared.ts';
import { canSpend } from './spend.ts';

export const KEYWORD_LIMIT = 200;
export const AI_WINDOW_DAYS = 30;
export const MIN_GAP_VOLUME = 50;
export const GAP_MAX_POSITION = 10;
export const GAPS_SHOWN = 50;
export const MAX_COMPETITORS = 20;
export const REFRESH_CALLS = 2;
export const MIN_SUGGEST_PROMPTS = 2;
const NAME_MAX = 60, ALIASES_MAX = 8, BODY_MAX = 4096, SUGGESTED_SHOWN = 10;
const RUNS_MAX = 50_000;
const CONTROL = /[\u0000-\u001f\u007f]/;
const DOMAIN = /^(?=.{4,100}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

/** Anyone who can sign in may change competitors, as with keywords, funnels and prompts. */
export const canEditCompetitors = canEditKeywords;

const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
const parsed = <T>(v: unknown, fallback: T): T => { if (v == null) return fallback; if (typeof v === 'string') { try { return JSON.parse(v) as T; } catch { return fallback; } } return v as T; };
const share = (n: number, of: number) => (of ? Math.round(n / of * 1000) / 10 : null);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const intOrNull = (v: unknown) => (v == null ? null : Number(v));

/** The site's own domain: the one set for target prompts, else the site's own, else the address this request came to. */
export async function siteDomain(q: Query, env: Env, request?: Request): Promise<string> {
  let own = '';
  try { own = bareHost(String((await q(`SELECT domain FROM a_prompt_settings WHERE id = 1`, []))[0]?.domain || '')); } catch (err) { if (!missingTable(err)) throw err; }
  const host = request ? bareHost([...requestHosts(request)][0] || '') : '';
  return own || bareHost(String(env.site?.domain || '')) || host;
}

// ---------- Competitors ----------

export interface Competitor { domain: string; name: string; aliases: string[]; addedBy: string; addedAt: string }
const competitorOf = (r: Record<string, unknown>): Competitor => ({
  domain: String(r.domain), name: String(r.name), aliases: Array.isArray(r.aliases) ? (r.aliases as string[]) : [], addedBy: String(r.added_by), addedAt: new Date(r.added_at as string).toISOString()
});
export async function listCompetitors(q: Query): Promise<Competitor[]> {
  return (await q(`SELECT domain, name, aliases, added_by, added_at FROM a_competitors ORDER BY domain`, [])).map(competitorOf);
}

type Added = { ok: true; competitor: Competitor } | { ok: false; status: number; message: string; field?: string };
const bad = (status: number, message: string, field?: string): Added => ({ ok: false, status, message, ...(field ? { field } : {}) });

/** Adds a competitor. The domain is reduced to its bare host; the name defaults to the domain without its ending. */
export async function addCompetitor(q: Query, env: Env, email: string, input: { domain?: unknown; name?: unknown; aliases?: unknown }, request?: Request): Promise<Added> {
  const domain = bareHost(String(input.domain ?? ''));
  if (!domain) return bad(400, 'Write the competitor\'s website, such as example.com.', 'domain');
  if (!DOMAIN.test(domain)) return bad(400, `${domain.slice(0, 60)} is not a website address. Write it like example.com.`, 'domain');
  if (domain === await siteDomain(q, env, request)) return bad(400, 'That is your own site.', 'domain');
  const name = String(input.name ?? '').replace(/\s+/g, ' ').trim() || domain.replace(/\.[a-z.]{2,}$/, '');
  if (name.length > NAME_MAX || CONTROL.test(name)) return bad(400, `Keep the name to ${NAME_MAX} characters of plain text.`, 'name');
  const rawAliases = Array.isArray(input.aliases) ? input.aliases : String(input.aliases ?? '').split(',');
  const aliases: string[] = [];
  for (const a of rawAliases.map(x => String(x).replace(/\s+/g, ' ').trim()).filter(Boolean)) {
    if (a.length > NAME_MAX || CONTROL.test(a)) return bad(400, `Keep each other name to ${NAME_MAX} characters of plain text.`, 'aliases');
    if (a.toLowerCase() !== name.toLowerCase() && !aliases.some(x => x.toLowerCase() === a.toLowerCase())) aliases.push(a);
  }
  if (aliases.length > ALIASES_MAX) return bad(400, `Add at most ${ALIASES_MAX} other names.`, 'aliases');
  const rows = await q(
    `INSERT INTO a_competitors (domain, name, aliases, added_by, added_at)
     SELECT $1::text, $2::text, $3::text[], $4::text, $5::timestamptz WHERE (SELECT count(*) FROM a_competitors) < $6::int
     ON CONFLICT (domain) DO NOTHING RETURNING domain, name, aliases, added_by, added_at`,
    [domain, name, aliases, email, nowOf(env).toISOString(), MAX_COMPETITORS]);
  if (rows.length) return { ok: true, competitor: competitorOf(rows[0]!) };
  const have = (await q(`SELECT 1 FROM a_competitors WHERE domain = $1::text`, [domain])).length > 0;
  return have ? bad(409, `${domain} is already on the list.`, 'domain') : bad(409, `You can track up to ${MAX_COMPETITORS} competitors. Remove one first.`);
}

/** Removes a competitor with its snapshots and authority. False when it is not on the list. */
export async function removeCompetitor(q: Query, domainRaw: string): Promise<boolean> {
  const domain = bareHost(domainRaw);
  // Only an address the add path would have kept can be on the list; anything else (a NUL byte, say) is not sent to SQL.
  if (!DOMAIN.test(domain)) return false;
  const rows = await q(`DELETE FROM a_competitors WHERE domain = $1::text RETURNING domain`, [domain]);
  if (!rows.length) return false;
  await q(`DELETE FROM a_competitor_snapshots WHERE domain = $1::text`, [domain]);
  await q(`DELETE FROM a_authority WHERE domain = $1::text`, [domain]);
  return true;
}

// ---------- AI share: free, from answers already paid for ----------

interface Answered { prompt: string; cited: boolean | null; named: boolean | null; sources: Source[]; text: string }
async function answers(q: Query, env: Env): Promise<Answered[]> {
  const since = new Date(nowOf(env).getTime() - AI_WINDOW_DAYS * 86_400_000).toISOString();
  const rows = await q(
    `SELECT prompt_id, cited, named, sources, brands, excerpt FROM a_prompt_runs WHERE ok = true AND checked_at >= $1::timestamptz ORDER BY checked_at DESC LIMIT ${RUNS_MAX}`, [since]);
  return rows.map(r => ({
    prompt: String(r.prompt_id), cited: r.cited == null ? null : !!r.cited, named: r.named == null ? null : !!r.named,
    sources: parsed<Source[]>(r.sources, []).map(s => ({ ...s, domain: bareHost(String(s.domain || '')) })),
    text: [String(r.excerpt || ''), ...parsed<string[]>(r.brands, [])].join('. ')
  }));
}

function tally(list: Answered[], c: { name: string; aliases: string[]; domain: string }) {
  let named = 0, cited = 0;
  for (const a of list) {
    if (namedIn(a.text, [c.name, ...c.aliases])) named++;
    if (citedAt(a.sources, c.domain) !== null) cited++;
  }
  return { answers: list.length, aiNamed: named, aiCited: cited, aiNamedShare: share(named, list.length), aiCitedShare: share(cited, list.length) };
}

// Domains that fill AI answers without being anyone's competitor. A list that is mostly directories is a list nobody reviews.
const DIRECTORIES = ['clutch.co', 'designrush.com', 'goodfirms.co', 'upcity.com', 'sortlist.com', 'agencyspotter.com', 'expertise.com', 'yelp.com', 'google.com', 'facebook.com',
  'linkedin.com', 'instagram.com', 'reddit.com', 'quora.com', 'medium.com', 'wikipedia.org', 'youtube.com', 'indeed.com', 'glassdoor.com', 'trustpilot.com', 'bbb.org',
  'angi.com', 'homeadvisor.com', 'thumbtack.com', 'semrush.com', 'ahrefs.com', 'moz.com', 'hubspot.com', 'forbes.com', 'g2.com', 'capterra.com', 'x.com', 'twitter.com', 'pinterest.com', 'tiktok.com'];
const isDirectory = (d: string) => DIRECTORIES.some(x => d === x || d.endsWith('.' + x));

export interface Suggested { domain: string; answers: number; prompts: number }
/** Domains cited in answers for at least MIN_SUGGEST_PROMPTS different prompts: a domain cited for six questions competes for the topic, one cited fifteen times for one question is one good page. */
export async function suggestCompetitors(q: Query, env: Env, request?: Request): Promise<Suggested[]> {
  const [list, tracked, own] = await Promise.all([answers(q, env), listCompetitors(q), siteDomain(q, env, request)]);
  const have = new Set(tracked.map(c => c.domain));
  const by = new Map<string, { answers: number; prompts: Set<string> }>();
  for (const a of list) {
    for (const d of new Set(a.sources.map(s => s.domain).filter(Boolean))) {
      const e = by.get(d) || { answers: 0, prompts: new Set<string>() };
      e.answers++; e.prompts.add(a.prompt); by.set(d, e);
    }
  }
  return [...by.entries()]
    .filter(([d, e]) => e.prompts.size >= MIN_SUGGEST_PROMPTS && d !== own && !d.endsWith('.' + own) && !have.has(d) && !isDirectory(d))
    .map(([domain, e]) => ({ domain, answers: e.answers, prompts: e.prompts.size }))
    .sort((a, b) => b.prompts - a.prompts || b.answers - a.answers || a.domain.localeCompare(b.domain)).slice(0, SUGGESTED_SHOWN);
}

/**
 * Every business's names (the site's first, then one list per tracked competitor) and the words that are a trade, not a
 * name (brand-match.ts), from the site's Search Console queries. One read each, shared by the war room's parts.
 */
export interface Brands { groups: string[][]; common: Set<string> }
export async function brandsOf(q: Query, env: Env): Promise<Brands> {
  const [groups, queries] = await Promise.all([nameGroups(q, env), gscQueries(q, env)]);
  return { groups, common: commonWords(groups, queries) };
}

export interface NamedBrand { name: string; domain: string | null; answers: number; prompts: number }
const squash = (v: string) => v.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const labelOf = (domain: string) => squash(domain.replace(/\.[a-z.]{2,}$/, ''));
/** Whether a cited page is probably this brand's own site: its title holds the whole name, or its domain holds the name or the name's first distinctive word. */
function ownsBrand(src: Source, brand: string): boolean {
  const whole = squash(brand);
  if (whole.length < 4) return false;
  if (squash(src.title || '').includes(whole)) return true;
  const label = labelOf(src.domain);
  if (label.includes(whole)) return true;
  const first = brandTokens(brand)[0];
  return !!first && first.length >= 6 && label.includes(first);
}
/**
 * Brand names the AI answers named (the engine's own list of brands in each answer, stored with the check), which the
 * team has not added: the businesses an answer recommends next to or instead of the site. Each carries the website of
 * the cited source that looks like that brand's own, when one is among the answer's sources, so a click can add it; with
 * none it is offered by name only. Free: read from answers already paid for. The site's own names, a directory and the
 * competitors already tracked are left out. A rival that shares the site's trade words is not the site's name: "A1 Window
 * Repair Service" is offered on a site named "Sample Day Window Repair Services".
 */
export async function namedBrands(q: Query, env: Env, request?: Request, known: Promise<Brands> = brandsOf(q, env)): Promise<NamedBrand[]> {
  const since = new Date(nowOf(env).getTime() - AI_WINDOW_DAYS * 86_400_000).toISOString();
  const [rows, tracked, own, { groups, common }] = await Promise.all([
    q(`SELECT prompt_id, sources, brands FROM a_prompt_runs WHERE ok = true AND checked_at >= $1::timestamptz ORDER BY checked_at DESC LIMIT ${RUNS_MAX}`, [since]),
    listCompetitors(q), siteDomain(q, env, request), known
  ]);
  const mine = [...groups[0]!, domainLabel(own)];
  const have = new Set(tracked.flatMap(c => [c.domain, squash(c.name), ...c.aliases.map(squash)]));
  const by = new Map<string, { name: string; answers: number; prompts: Set<string>; domains: Map<string, number> }>();
  for (const r of rows) {
    const brands = parsed<string[]>(r.brands, []).map(b => String(b).replace(/\s+/g, ' ').trim()).filter(b => b.length >= 3 && b.length <= NAME_MAX && !CONTROL.test(b));
    if (!brands.length) continue;
    const sources = parsed<Source[]>(r.sources, []).map(x => ({ ...x, domain: bareHost(String(x.domain || '')) })).filter(x => x.domain);
    for (const name of new Set(brands)) {
      const key = squash(name);
      // A name seen already was checked then: answers repeat the same few brands, so each is matched once.
      // The site's own name is never its own rival, even when it is made only of trade words and so brands nothing.
      if (key.length < 3 || have.has(key) || (!by.has(key) && (isOwnName(name, mine) || isBranded(name, mine, common)))) continue;
      const e = by.get(key) || { name, answers: 0, prompts: new Set<string>(), domains: new Map<string, number>() };
      e.answers++; e.prompts.add(String(r.prompt_id));
      for (const src of sources) if (ownsBrand(src, name)) e.domains.set(src.domain, (e.domains.get(src.domain) || 0) + 1);
      by.set(key, e);
    }
  }
  const out: NamedBrand[] = [];
  for (const e of by.values()) {
    const domain = [...e.domains.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([d]) => d)
      .find(d => d !== own && !d.endsWith('.' + own) && !have.has(d) && !isDirectory(d)) ?? null;
    out.push({ name: e.name, domain, answers: e.answers, prompts: e.prompts.size });
  }
  return out.sort((a, b) => b.prompts - a.prompts || b.answers - a.answers || a.name.localeCompare(b.name)).slice(0, SUGGESTED_SHOWN);
}

// ---------- Keyword gaps ----------

// The distinctive words of a name, for telling a brand's own site among the cited ones (ownsBrand), not for matching phrases.
const brandTokens = (v: string) => v.toLowerCase().replace(/\.[a-z.]{2,}$/, '').split(/[^a-z0-9]+/).filter(t => t.length >= 3 && !WEAK.has(t));
const ADDRESS = /(\b\d{1,6}\s+(n|s|e|w|north|south|east|west)?\s*[a-z]+\s+(rd|road|st|street|ave|avenue|blvd|boulevard|dr|drive|ln|lane|way|hwy|highway|pkwy|suite|ste)\b)|\b\d{5}(-\d{4})?\b/i;
const PORTFOLIO_PATH = /\/(work|case-stud(y|ies)|portfolio|projects?|clients?|team|author|staff|our-work)\//i;

export interface Gap { keyword: string; position: number; volume: number; difficulty: number | null; url: string | null; traffic: number | null }
/**
 * Terms the competitor ranks for that are worth a page: the pure part of the gap list. A name of the site or of any tracked
 * competitor is their property, not an opportunity (brand-match.ts: the trade words those names share are not names).
 */
export function gapsOf(top: Ranked[], siteKeywords: Set<string>, names: string[], common: Set<string> = new Set()): Gap[] {
  return top
    .filter(k => k.position <= GAP_MAX_POSITION && k.volume != null && k.volume >= MIN_GAP_VOLUME && !siteKeywords.has(k.keyword.toLowerCase())
      && !isBranded(k.keyword, names, common) && !ADDRESS.test(k.keyword) && !(k.url && PORTFOLIO_PATH.test(k.url)))
    .map(k => ({ keyword: k.keyword, position: k.position, volume: k.volume!, difficulty: k.difficulty ?? null, url: k.url ?? null, traffic: k.traffic ?? null }))
    .sort((a, b) => (b.traffic ?? -1) - (a.traffic ?? -1) || b.volume - a.volume || a.keyword.localeCompare(b.keyword))
    .slice(0, GAPS_SHOWN);
}

async function siteKeywords(q: Query, env: Env): Promise<Set<string>> {
  void env;
  const since = await windowStart(q);
  if (!since) return new Set();
  return new Set((await q(`SELECT DISTINCT lower(query) AS k FROM a_gsc_rows WHERE day >= $1::date AND query <> '' AND impressions > 0`, [since])).map(r => String(r.k)));
}

// ---------- Authority ----------

export interface StoredAuthority { domain: string; rank: number | null; backlinks: number | null; referringDomains: number | null; fetchedAt: string }
export async function storedAuthority(q: Query): Promise<StoredAuthority[]> {
  return (await q(`SELECT domain, rank, backlinks, referring_domains, fetched_at FROM a_authority ORDER BY domain`, [])).map(r => ({
    domain: String(r.domain), rank: intOrNull(r.rank), backlinks: intOrNull(r.backlinks), referringDomains: intOrNull(r.referring_domains), fetchedAt: new Date(r.fetched_at as string).toISOString()
  }));
}

/** Authority for any domains: 3 calls however many. Not stored; refreshAuthority stores it. */
export async function domainAuthority(q: Query, env: Env, domains: string[]): Promise<{ ok: true; rows: Authority[] } | { ok: false; error: string }> {
  return bulkAuthority(q, env, domains);
}

export interface Refreshed { ok: boolean; calls: number; error: string | null; capped: boolean; rows: Authority[] }
export async function refreshAuthority(q: Query, env: Env, request?: Request): Promise<Refreshed> {
  const [own, comps] = await Promise.all([siteDomain(q, env, request), listCompetitors(q)]);
  const domains = [...new Set([own, ...comps.map(c => c.domain)].filter(Boolean))];
  const fail = (error: string, capped = false): Refreshed => ({ ok: false, calls: 0, error, capped, rows: [] });
  if (!domains.length) return fail('No site domain is set, so there is nothing to look up.');
  // The three calls are one unit: a partial set would leave rank, backlinks and referring domains out of step.
  if (!(await canSpend(q, env, 'dataforseo', AUTHORITY_CALLS, 0))) return fail(`The monthly limit of keyword lookups is too close to look up authority, which takes ${AUTHORITY_CALLS} lookups. Lookups start again on the 1st.`, true);
  const before = (await usage(q, env)).calls;
  const r = await domainAuthority(q, env, domains);
  const calls = (await usage(q, env)).calls - before;
  if (!r.ok) return { ok: false, calls, error: r.error, capped: /monthly limit/.test(r.error), rows: [] };
  await q(
    `INSERT INTO a_authority (domain, rank, backlinks, referring_domains, fetched_at)
     SELECT d, r, b, rd, $5::timestamptz FROM unnest($1::text[], $2::int[], $3::int[], $4::int[]) AS t(d, r, b, rd)
     ON CONFLICT (domain) DO UPDATE SET rank = EXCLUDED.rank, backlinks = EXCLUDED.backlinks, referring_domains = EXCLUDED.referring_domains, fetched_at = EXCLUDED.fetched_at`,
    [r.rows.map(x => x.domain), r.rows.map(x => x.rank), r.rows.map(x => x.backlinks), r.rows.map(x => x.referringDomains), nowOf(env).toISOString()]);
  return { ok: true, calls, error: null, capped: false, rows: r.rows };
}

// ---------- Refresh the paid half ----------

export interface PullResult { domain: string; ok: boolean; keywords: number; error: string | null }
/**
 * Organic footprint and top keywords for the competitors (all of them, or the ones named). Each is 2 calls, and a competitor is
 * started only when both fit in what is left of the month. The first refusal of the login ends the pull.
 */
export async function refreshWarRoom(q: Query, env: Env, only?: string[]): Promise<{ results: PullResult[]; calls: number; capped: boolean; skipped: number }> {
  const want = only ? new Set(only.map(bareHost)) : null;
  const comps = (await listCompetitors(q)).filter(c => !want || want.has(c.domain));
  const before = (await usage(q, env)).calls;
  const results: PullResult[] = [];
  let capped = false, skipped = 0;
  for (let i = 0; i < comps.length; i++) {
    const c = comps[i]!;
    if (!(await canSpend(q, env, 'dataforseo', REFRESH_CALLS, 0))) { capped = true; skipped = comps.length - i; break; }
    const o = await domainOverview(q, env, c.domain);
    if (!o.ok) { results.push({ domain: c.domain, ok: false, keywords: 0, error: o.error }); if (/login|monthly limit/.test(o.error)) { capped = /monthly limit/.test(o.error); skipped = comps.length - i - 1; break; } continue; }
    const k = await rankedKeywords(q, env, c.domain, KEYWORD_LIMIT);
    if (!k.ok) { results.push({ domain: c.domain, ok: false, keywords: 0, error: k.error }); if (/login|monthly limit/.test(k.error)) { capped = /monthly limit/.test(k.error); skipped = comps.length - i - 1; break; } continue; }
    // A failed pull is never stored as an empty one: a snapshot exists only when both calls came back.
    await q(`INSERT INTO a_competitor_snapshots (domain, taken_at, organic_keywords, organic_traffic, top_keywords) VALUES ($1::text, $2::timestamptz, $3::int, $4::int, $5::jsonb)`,
      [c.domain, nowOf(env).toISOString(), o.organicKeywords, o.organicTraffic, JSON.stringify(k.keywords)]);
    results.push({ domain: c.domain, ok: true, keywords: k.keywords.length, error: null });
  }
  return { results, calls: (await usage(q, env)).calls - before, capped, skipped };
}

// Monid's listed prices for the paid half: one competitor's pull (overview, then its top KEYWORD_LIMIT keywords), and the
// three authority calls for n domains.
const pullMicro = () => listedMicro('/dataforseo_labs/google/domain_rank_overview/live', 1) + listedMicro('/dataforseo_labs/google/ranked_keywords/live', KEYWORD_LIMIT);
const authorityMicro = (n: number) => ['/backlinks/bulk_ranks/live', '/backlinks/bulk_backlinks/live', '/backlinks/bulk_referring_domains/live'].reduce((a, p) => a + listedMicro(p, n), 0);

// ---------- The war room ----------

export async function warRoom(q: Query, env: Env, request?: Request) {
  const known = brandsOf(q, env);
  const [own, comps, list, gscKeys, use, error, brandsKnown, auth, suggested, named] = await Promise.all([
    siteDomain(q, env, request), listCompetitors(q), answers(q, env), siteKeywords(q, env), usage(q, env), lastFailure(q), known, storedAuthority(q), suggestCompetitors(q, env, request), namedBrands(q, env, request, known)
  ]);
  const snaps = await q(
    `SELECT c.domain, s.taken_at, s.organic_keywords, s.organic_traffic, s.top_keywords
     FROM a_competitors c LEFT JOIN LATERAL (SELECT * FROM a_competitor_snapshots WHERE domain = c.domain ORDER BY taken_at DESC, id DESC LIMIT 1) s ON true`, []);
  const snapOf = new Map(snaps.map(r => [String(r.domain), r]));
  const authOf = new Map(auth.map(a => [a.domain, a]));
  const brands = brandsKnown.groups.flat();
  const authority = (d: string) => { const a = authOf.get(d); return a ? { rank: a.rank, backlinks: a.backlinks, referringDomains: a.referringDomains, fetchedAt: a.fetchedAt } : null; };

  const ownCited = list.filter(a => a.cited === true).length;
  const ownNamedRuns = list.filter(a => a.named !== null);
  const ownNamed = ownNamedRuns.filter(a => a.named === true).length;
  return {
    configured: configured(env, 'dataforseo'), error, spend: use, windowDays: AI_WINDOW_DAYS,
    site: {
      domain: own, answers: list.length, aiCited: ownCited, aiCitedShare: share(ownCited, list.length),
      aiNamed: ownNamedRuns.length ? ownNamed : null, aiNamedShare: ownNamedRuns.length ? share(ownNamed, ownNamedRuns.length) : null, authority: authority(own)
    },
    competitors: comps.map(c => {
      const s = snapOf.get(c.domain), top = parsed<Ranked[]>(s?.top_keywords, []);
      return {
        ...c, ...tally(list, c), organicKeywords: s?.taken_at ? intOrNull(s.organic_keywords) : null, organicTraffic: s?.taken_at ? intOrNull(s.organic_traffic) : null,
        snapshotAt: iso(s?.taken_at), authority: authority(c.domain), gaps: gapsOf(top, gscKeys, brands, brandsKnown.common)
      };
    }),
    suggested, namedBrands: named, refreshCalls: comps.length * REFRESH_CALLS, authorityCalls: AUTHORITY_CALLS,
    refreshCost: use.via === 'monid' ? pullMicro() / 1e6 : null,
    authorityCost: use.via === 'monid' ? authorityMicro(new Set([own, ...comps.map(c => c.domain)].filter(Boolean)).size) / 1e6 : null
  };
}

// ---------- The route ----------

const refuse = (status: number, message: string, field?: string) => json({ ok: false, message, ...(field ? { field } : {}) }, status);
const NOT_SET = 'Add MONID_API_KEY in your hosting settings first.';

async function readBody(request: Request): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; res: Response }> {
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return { ok: false, res: refuse(415, 'Send application/json.') };
  const raw = await request.text();
  if (raw.length > BODY_MAX) return { ok: false, res: refuse(413, 'That request is too large.') };
  try {
    const body = raw.trim() ? JSON.parse(raw) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return { ok: true, body: body as Record<string, unknown> };
  } catch { return { ok: false, res: refuse(400, 'Send the request as a JSON object.') }; }
}

async function route(request: Request, env: Env): Promise<Response> {
  const method = request.method, url = new URL(request.url);
  if (!['GET', 'POST', 'DELETE'].includes(method)) return text('Use GET, POST or DELETE.', 405, { allow: 'GET, POST, DELETE' });
  if (method !== 'GET' && !sameOrigin(request)) return refuse(403, 'Change competitors from the dashboard page.');
  const email = await sessionEmail(request, env);
  if (!email) return signedOut();
  const q = db(env);
  if (method === 'GET') return json({ ok: true, ...(await warRoom(q, env, request)) });
  if (!canEditCompetitors(email)) return refuse(403, 'You cannot change competitors.');
  const action = url.searchParams.get('action') || '';
  if (method === 'DELETE') {
    const domain = bareHost(url.searchParams.get('domain') || '');
    if (!domain) return refuse(400, 'Say which competitor, as ?domain=.', 'domain');
    if (!DOMAIN.test(domain)) return refuse(400, 'That is not a website address. Write it like example.com.', 'domain');
    return (await removeCompetitor(q, domain)) ? json({ ok: true }) : refuse(404, 'That competitor is not on the list. Reload the page.');
  }
  const read = await readBody(request);
  if (!read.ok) return read.res;
  if (!action) {
    const r = await addCompetitor(q, env, email, read.body, request);
    return r.ok ? json({ ok: true, competitor: r.competitor }, 201) : refuse(r.status, r.message, r.field);
  }
  if (action === 'refresh') {
    if (!configured(env, 'dataforseo')) return refuse(409, NOT_SET);
    const domain = url.searchParams.get('domain');
    const before = await usage(q, env);
    const r = await refreshWarRoom(q, env, domain ? [domain] : undefined);
    const after = await usage(q, env);
    return json({ ok: true, ...r, cost: spentBetween(before, after), spend: after });
  }
  if (action === 'authority') {
    if (!configured(env, 'dataforseo')) return refuse(409, NOT_SET);
    const before = await usage(q, env);
    const r = await refreshAuthority(q, env, request);
    if (!r.ok) return refuse(r.capped ? 409 : 502, r.error || 'Could not look up authority.');
    const after = await usage(q, env);
    return json({ ok: true, calls: r.calls, cost: spentBetween(before, after), rows: r.rows, spend: after });
  }
  return refuse(400, 'That is not a competitors request.');
}

export async function competitors(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    try { return await route(request, env); }
    catch (err) {
      if (missingTable(err)) return refuse(503, 'Competitors need the database migration. Run it (INSTALL.md step 3), then reload.');
      throw err;
    }
  });
}

export default competitors;
