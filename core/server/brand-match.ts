// Brand names: which phrases are somebody's name, so a brand is never a seed, an idea, a keyword gap, or a rival offered from
// the AI answers. Many businesses are named for their trade ("Sample Day Window Repair Services"), so a word of a name is
// not a brand word by itself: a trade word in the name must not hide every phrase of the trade. Free: words only, no call.
//   siteNames(q, env)                 the site's whole names: its name, its domain label, the saved domain's label, the
//                                     saved brand names. nameGroups(q, env) is the same with one list per tracked rival
//                                     after it, in the same one query
//   commonWords(groups, queries)      the words that are a trade, not a name (below). groups: one list of names per business
//   isBranded(phrase, names, common)  whether the phrase is one of the names (below)
//   domainLabel(domain)               the name part of a host: blog.sample.co.uk is "sample"
// A word is common (a trade word) when it is filler (WEAK, or a word any search puts in front of a trade), is a place
// (placeIn), is in the names of two or more businesses, or is in TRADE_QUERIES or more of the site's queries whose average
// position, weighted by impressions, is worse than WINNING_AT: a brand word ranks first, a trade word does not. The site's
// searches for a name itself are left out of that average, or a well known name would make its own trade words look like
// brand words. A word run together from common words ("windowrepair") is common too.
// A phrase is branded by a name when it is exactly that name (run together, plurals alike), or the name run together (at
// least RUN_MIN characters) is a run of whole words in the phrase and most of the name is its own words, and either way
// the name has a word that is not common, there as a word or inside the name typed as one ("bluebirdglazing"). A name made
// only of trade words cannot be told from its trade, and a domain label run together from words ("garagedoorrepair") does
// not name "garage door repair": both are shown. Or, word by word, a one word name is there and not common, or a longer name has every one of its own words (the ones
// that are not common) there, at least one, and more than half of all its words, filler not counted: "garage door repair"
// is not Precision Garage Door. Words of two characters or more count, so "a1" counts.
// When unsure a phrase is shown: a person can remove it, while a hidden phrase is never seen.
import { placeIn } from './answers.ts';
import { bareHost } from './dataforseo.ts';
import type { Env, Query } from './shared.ts';

/** Already this high, the job is to hold the ranking, not to chase it. A word whose queries average worse is a trade word. */
export const WINNING_AT = 3;
export const TRADE_QUERIES = 5;
export const RUN_MIN = 6;

/** Words in a business's name that say what kind of business it is, never which one. */
export const WEAK = new Set(['the', 'and', 'inc', 'llc', 'ltd', 'group', 'agency', 'studio', 'media', 'digital', 'marketing', 'design', 'web', 'solutions', 'services', 'company', 'creative', 'consulting', 'partners', 'labs', 'works', 'online']);
// Words a search puts in front of any trade, and so do names: "Affordable Dental" is not why "affordable dental implants" is
// searched. Kept short: a trade word is learned from the site's own queries and rivals, not listed here.
const ASKED = ['a', 'an', 'of', 'in', 'at', 'for', 'by', 'my', 'your', 'our', 'best', 'top', 'near', 'me', 'same', 'day', '24', '7', 'hour', 'emergency', 'affordable',
  'cheap', 'local', 'fast', 'quick', 'quality', 'professional', 'pro', 'expert', 'licensed', 'certified', 'family', 'home', 'residential', 'commercial', 'custom'];

const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
// Plurals alike: "doors" and "door", "companies" and "company". The same crude rule as topics.ts.
const stem = (w: string) => w.replace(/ies$/, 'y').replace(/(?<=[^s])s$/, '');
const FILLER = new Set([...WEAK, ...ASKED].map(stem)), CLOSING = new Set([...WEAK].map(stem));
/** Lowercase words without accents or apostrophes: "Joe's Café" is "joes cafe". */
const wordsOf = (v: string) => v.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const runOf = (words: string[]) => stem(words.join(''));
// A place is whole words placeIn knows ("ohio", "salt lake city"), not a place inside a longer phrase.
const isPlace = (words: string) => placeIn(words)?.toLowerCase() === words;

/** The name part of a host: no www, no subdomain, no ending (".co.uk" whole). Empty for a bare host such as localhost or an address. */
export function domainLabel(domain: string): string {
  const parts = bareHost(domain).split('.');
  parts.pop();
  while (parts.length > 1 && /^(co|com|net|org|gov|edu|ac)$/.test(parts[parts.length - 1]!)) parts.pop();
  const label = parts[parts.length - 1] || '';
  return /[a-z]/.test(label) ? label : '';
}

/** The site's names, then each tracked competitor's (name, other names, domain label). One query; before the migration, the route's own name only. */
export async function nameGroups(q: Query, env: Env): Promise<string[][]> {
  const site = [String(env.site?.name || '').trim(), domainLabel(String(env.site?.domain || ''))];
  const rivals: string[][] = [];
  try {
    const r = (await q(
      `SELECT (SELECT domain FROM a_prompt_settings WHERE id = 1) AS domain, (SELECT brand_names FROM a_prompt_settings WHERE id = 1) AS brand_names,
              (SELECT coalesce(json_agg(json_build_array(name, aliases, domain) ORDER BY domain), '[]'::json) FROM a_competitors) AS rivals`, []))[0] || {};
    site.push(domainLabel(String(r.domain || '')));
    if (Array.isArray(r.brand_names)) site.push(...(r.brand_names as unknown[]).map(String));
    const list = typeof r.rivals === 'string' ? JSON.parse(r.rivals) : r.rivals;
    for (const [name, aliases, domain] of Array.isArray(list) ? list as [unknown, unknown, unknown][] : [])
      rivals.push([String(name || ''), ...(Array.isArray(aliases) ? aliases.map(String) : []), domainLabel(String(domain || ''))]);
  } catch (err) { if (!missingTable(err)) throw err; }
  const clean = (names: string[]) => [...new Set(names.map(n => n.replace(/\s+/g, ' ').trim()).filter(Boolean))];
  return [clean(site), ...rivals.map(clean)];
}
export async function siteNames(q: Query, env: Env): Promise<string[]> {
  return (await nameGroups(q, env))[0]!;
}

export function commonWords(groups: string[][], queries: { keyword: string; impressions: number; position: number }[]): Set<string> {
  const out = new Set(FILLER), businesses = new Map<string, number>(), names = new Set<string>(), onlyRival = new Map<string, boolean>();
  for (const [g, group] of groups.entries()) {
    const mine = new Set<string>();
    for (const name of group) {
      const words = wordsOf(name);
      if (words.length) names.add(runOf(words));
      for (const w of words) mine.add(stem(w));
      for (let i = 0; i < words.length; i++) for (let n = 1; n <= 3 && i + n <= words.length; n++) {
        const span = words.slice(i, i + n);
        if (isPlace(span.join(' '))) for (const w of span) out.add(stem(w));
      }
    }
    for (const w of mine) { businesses.set(w, (businesses.get(w) || 0) + 1); onlyRival.set(w, g > 0 && !onlyRival.has(w)); }
  }
  for (const [w, n] of businesses) if (n >= 2) out.add(w);
  const seen = new Map<string, { queries: number; impressions: number; weighted: number }>();
  for (const g of queries) {
    const words = wordsOf(g.keyword);
    if (!words.length) continue;
    const ownName = names.has(runOf(words)), imp = Math.max(0, Number(g.impressions) || 0);
    for (const w of new Set(words.map(stem))) {
      const e = seen.get(w) || { queries: 0, impressions: 0, weighted: 0 };
      e.queries++;
      if (!ownName) { e.impressions += imp; e.weighted += imp * Number(g.position); }
      seen.set(w, e);
    }
  }
  // A word only one rival's names hold is that rival's own. The site often shows low for searches of a rival's name, which
  // must not make the rival's word look like a trade word (groups[0] is the site, the rest are rivals).
  for (const [w, e] of seen) if (e.queries >= TRADE_QUERIES && e.impressions > 0 && e.weighted / e.impressions > WINNING_AT && !(onlyRival.get(w) && businesses.get(w) === 1)) out.add(w);
  return out;
}

interface Name { words: string[]; own: string[]; run: string; trimmed: string | null; strong: boolean }
// The war room checks each of up to 4000 gap phrases against every name, so a name is read once, and a word's answer is
// kept per set of common words (a set is made once per page load).
const parsedNames = new Map<string, Name | null>(), rareIn = new WeakMap<Set<string>, Map<string, boolean>>();
function parse(name: string): Name | null {
  let n = parsedNames.get(name);
  if (n === undefined) { if (parsedNames.size > 5000) parsedNames.clear(); n = read(name); parsedNames.set(name, n); }
  return n;
}
function read(name: string): Name | null {
  const raw = wordsOf(name);
  if (!raw.length) return null;
  const words = [...new Set(raw.map(stem))];
  // Run together without its closing business words too: "Bluebird Glazing LLC" is searched as "bluebirdglazing".
  let end = raw.length;
  while (end > 2 && CLOSING.has(stem(raw[end - 1]!))) end--;
  return {
    words, own: words.filter(w => w.length >= 2 && !FILLER.has(w)), run: runOf(raw),
    trimmed: end < raw.length && end * 2 > raw.length ? runOf(raw.slice(0, end)) : null,
    // Mostly its own words: "Affordable Dental" is filler and one word, so "affordable dental implants" is not that name.
    strong: words.filter(w => !FILLER.has(w)).length * 2 > words.length
  };
}

/** Whether two names are the same name, whatever their spacing, plurals and closing business words ("LLC", "Services"). */
export function isOwnName(name: string, names: string[]): boolean {
  const key = (v: string) => { const w = wordsOf(v).map(stem); while (w.length > 1 && CLOSING.has(w[w.length - 1]!)) w.pop(); return w.join(''); };
  const a = key(name);
  return !!a && names.some(m => key(m) === a);
}

export function isBranded(phrase: string, names: string[], common: Set<string>): boolean {
  const p = wordsOf(phrase);
  if (!p.length) return false;
  const has = (w: string) => FILLER.has(w) || common.has(w) || isPlace(w);
  // A word run together from common words ("windowrepair", "ohiodisplaywalls") is common: a domain label is often one.
  const tiled = (w: string) => {
    const ok: boolean[] = [true];
    for (let i = 2; i <= w.length; i++) for (let j = 0; j <= i - 2 && !ok[i]; j++) if (ok[j] && has(stem(w.slice(j, i)))) ok[i] = true;
    return !!ok[w.length];
  };
  let known = rareIn.get(common);
  if (!known) rareIn.set(common, known = new Map());
  const rare = (w: string) => { let r = known!.get(w); if (r === undefined) known!.set(w, r = !has(w) && !tiled(w)); return r; };
  const words = new Set(p.map(stem)), whole = runOf(p), runs = new Set<string>();
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j <= p.length; j++) runs.add(runOf(p.slice(i, j)));
  for (const raw of names) {
    const n = parse(raw);
    if (!n) continue;
    const own = n.own.filter(rare);
    // Run together, the name counts by a word of its own: one the phrase has as a word, or the name typed as one word.
    const ownRun = (run: string | null) => !!run && own.length > 0 && (n.words.length > 1 || words.has(run) || own.some(w => words.has(w)));
    if (whole === n.run && ownRun(n.run)) return true;
    if (n.strong && ((n.run.length >= RUN_MIN && runs.has(n.run) && ownRun(n.run)) || (!!n.trimmed && n.trimmed.length >= RUN_MIN && runs.has(n.trimmed) && ownRun(n.trimmed)))) return true;
    if (n.words.length === 1) { if (n.own.length && words.has(n.own[0]!) && rare(n.own[0]!)) return true; continue; }
    // Its trade words alone are the trade, not the name: every own word must be there, not one of them.
    const hits = n.own.filter(w => words.has(w));
    // Every own word must be there. When some of the name's words are known trade words, the rest are its own, and two
    // words of the name are enough: "lumen windows" is Lumen Window Service. With nothing known yet, more than half of
    // the name is needed, so a name of trade words alone does not hide its trade before there is evidence.
    const known = own.length < n.own.length;
    if (own.length && own.every(w => words.has(w)) && (known ? hits.length >= 2 : hits.length * 2 > n.words.length)) return true;
  }
  return false;
}
