// The topic map: open keyword targets grouped by the head term they share, so the page shows subjects ("garage door")
// rather than a long list of phrasings.
//   groupTopics(items)   pure: [{ keyword, volume }] to [{ topic, keywords, volume }], biggest topic first
//   topicsOf(q)          the open targets, grouped, with each keyword's volume from the keyword cache (removed.ts: not an operator query)
//   labelTopics(q)       writes each open target's topic into a_keyword_targets.topic (a refresh calls it)
// Grouping is by words, not by a model or by embeddings: it costs nothing, runs the same way every time, and a topic map that
// reshuffles on every refresh cannot be planned against. Head terms are one word or two adjacent words. The head that
// holds the most keywords not yet placed is taken first (a two word head wins a tie, then the one nearer the front of
// its phrases, since the subject comes first: "roof repair cost" is about roofs), and a head needs MIN_TOPIC keywords.
import { OPERATOR } from './removed.ts';
import type { Query } from './shared.ts';

export const MIN_TOPIC = 2;
const STOP = new Set(['a', 'an', 'and', 'the', 'for', 'of', 'in', 'on', 'to', 'as', 'is', 'are', 'with', 'your', 'my', 'best', 'top', 'near', 'me', 'how', 'what', 'do', 'does', 'can', 'vs']);

export interface Topic { topic: string; keywords: string[]; volume: number }
interface Item { keyword: string; volume: number | null }

// Crude stemming: "doors" and "door" are one word here. A real stemmer is a dependency for no gain.
const stem = (t: string) => t.replace(/ies$/, 'y').replace(/(?<=[^s])s$/, '');
const tokensOf = (keyword: string): string[] =>
  keyword.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(t => t.length > 2 && !STOP.has(t));

export function groupTopics(items: Item[]): Topic[] {
  const rows = items.map(it => {
    const raw = tokensOf(it.keyword), stems = raw.map(stem);
    const heads = new Map<string, number>(); // head -> index of its first word in the phrase
    stems.forEach((s, i) => { if (!heads.has(s)) heads.set(s, i); });
    for (let i = 0; i + 1 < stems.length; i++) { const h = stems[i] + ' ' + stems[i + 1]; if (!heads.has(h)) heads.set(h, i); }
    return { ...it, raw, stems, heads };
  });
  // The spelling shown for each stem: the one used most.
  const spell = new Map<string, Map<string, number>>();
  for (const r of rows) r.raw.forEach((w, i) => { const m = spell.get(r.stems[i]!) || new Map<string, number>(); m.set(w, (m.get(w) || 0) + 1); spell.set(r.stems[i]!, m); });
  const show = (stemmed: string) => stemmed.split(' ').map(s => [...(spell.get(s) || new Map([[s, 1]])).entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0]).join(' ');

  const left = new Set(rows.keys()), out: Topic[] = [];
  while (left.size >= MIN_TOPIC) {
    const tally = new Map<string, { n: number; at: number; vol: number }>();
    for (const i of left) {
      const r = rows[i]!;
      for (const [h, at] of r.heads) { const t = tally.get(h) || { n: 0, at: 0, vol: 0 }; t.n++; t.at += at; t.vol += r.volume || 0; tally.set(h, t); }
    }
    const words = (x: string) => x.split(' ').length;
    const best = [...tally].filter(([, t]) => t.n >= MIN_TOPIC)
      .sort(([ha, a], [hb, b]) => b.n - a.n || words(hb) - words(ha) || a.at / a.n - b.at / b.n || b.vol - a.vol || ha.localeCompare(hb))[0]?.[0];
    if (!best) break;
    const members = [...left].filter(i => rows[i]!.heads.has(best));
    members.forEach(i => left.delete(i));
    const list = members.map(i => rows[i]!).sort((a, b) => (b.volume || 0) - (a.volume || 0) || a.keyword.localeCompare(b.keyword));
    out.push({ topic: show(best), keywords: list.map(r => r.keyword), volume: list.reduce((a, r) => a + (r.volume || 0), 0) });
  }
  return out.sort((a, b) => b.volume - a.volume || b.keywords.length - a.keywords.length || a.topic.localeCompare(b.topic));
}

async function openTargets(q: Query): Promise<Item[]> {
  const rows = await q(
    `SELECT t.keyword, k.volume FROM a_keyword_targets t LEFT JOIN a_keywords k ON k.keyword = t.keyword WHERE t.status = 'open' AND t.keyword !~* $1::text ORDER BY t.keyword`, [OPERATOR]);
  return rows.map(r => ({ keyword: String(r.keyword), volume: r.volume == null ? null : Number(r.volume) }));
}

export async function topicsOf(q: Query): Promise<Topic[]> {
  return groupTopics(await openTargets(q));
}

/** Keeps the topic on each open target (and clears it where the keyword has no topic any more). */
export async function labelTopics(q: Query): Promise<void> {
  const topics = await topicsOf(q);
  const keywords: string[] = [], names: string[] = [];
  for (const t of topics) for (const k of t.keywords) { keywords.push(k); names.push(t.topic); }
  await q(`UPDATE a_keyword_targets SET topic = NULL WHERE status = 'open' AND topic IS NOT NULL AND NOT (keyword = ANY($1::text[]))`, [keywords]);
  if (keywords.length) await q(`UPDATE a_keyword_targets t SET topic = x.topic FROM unnest($1::text[], $2::text[]) AS x(keyword, topic) WHERE t.keyword = x.keyword`, [keywords, names]);
}
