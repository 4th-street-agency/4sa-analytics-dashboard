// How to win: for a target prompt where AI answers cite another site and never ours, compare the winning page with our
// own page that best fits the prompt and say, in one sentence, what to change. Run only on demand (a click on the card),
// through Monid on the shared ledger: two page reads and one Gemini reply, $0.00215 on the default route.
//   losingOf(prompts, runsByPair, ownDomain, ctx)   the losing prompts, pure: no engine cites us and another site is cited
//   volumeIn(text, keywords)                         the volume of the longest stored keyword inside a prompt's words
//   compare(q, env, request, p)                      reads both pages and stores the result, or says why not (nothing stored)
//   readWins(q)                                      every stored compare, by prompt
//   dismiss(q, env, email, promptId, winnerUrl)      hides the card
// A compare is one a_alerts row, kind 'prompt-win', identity prompt-win:<promptId>:<winnerUrl>. It is cached for 28 days.
// list_alerts (mcp.ts) leaves this kind out, and detect.ts reads only its own identities, so it never opens a suggestion.
import { MONID_TONE_MICRO } from './answers.ts';
import { publicHost } from './audit-checks.ts';
import { scrape } from './firecrawl.ts';
import { capMicro, readSettings } from './prompts.ts';
import { spent as spentOn } from './spend.ts';
import { paidRun, textOf } from './via-monid.ts';
import { hit, nowOf, type Env, type Query, type Row } from './shared.ts';

/** The most a compare costs through Monid, in micro dollars: two page reads (1,000 each) and one Gemini reply (150). A literal, not a sum of imports: this file and prompts.ts import each other. */
export const WIN_MICRO = 2_150;
const CACHE_DAYS = 28;
const PAGE_CHARS = 3_000;
const HOUR = 3_600_000, DAY = 24 * HOUR;
const MONID_TONE_TIMEOUT_S = 40;

export interface Winner { domain: string; url: string; engines: string[] }
export interface Losing { promptId: string; winners: Winner[]; volume: number | null; dismissed: boolean }
export interface Win { winnerUrl: string; gaps: string[]; action: string; target: string | null; at: string; cost: number }

const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** The volume of the longest keyword that sits inside the text as whole words, or null when none does. */
export function volumeIn(text: string, keywords: Array<{ keyword: string; volume: number | null }>): number | null {
  const t = words(text);
  let best: { len: number; volume: number | null } | null = null;
  for (const k of keywords) {
    const w = words(k.keyword);
    if (w.trim() && t.includes(w) && (!best || w.length > best.len)) best = { len: w.length, volume: k.volume };
  }
  return best ? best.volume : null;
}

/**
 * The prompts that are losing: active, with at least one ok latest answer, none of which cites the site, and at least one
 * other domain cited. Ranked by volume (highest first, null last), then topic score (lowest first), then text.
 */
export function losingOf(
  prompts: Array<{ id: string; text: string; topic: string; engines: string[]; active: boolean }>,
  runsByPair: Map<string, Row[]>, ownDomain: string,
  ctx: { volume?: (text: string) => number | null; topicScore?: (topic: string) => number | null } = {}
): Losing[] {
  const isOwn = (d: string) => !!ownDomain && (d === ownDomain || d.endsWith('.' + ownDomain));
  const out: Array<Losing & { text: string; topic: string }> = [];
  for (const p of prompts) {
    if (!p.active) continue;
    const winners = new Map<string, Winner>();
    let okAnswers = 0, ours = false;
    for (const e of p.engines) {
      const last = (runsByPair.get(`${p.id}|${e}`) || [])[0];
      if (!last || !last.ok) continue;
      okAnswers++;
      if (last.cited) ours = true;
      const srcs = (typeof last.sources === 'string' ? JSON.parse(last.sources) : last.sources || []) as Array<{ domain: string; url: string }>;
      if (srcs.some(s => isOwn(s.domain))) ours = true;
      for (const s of srcs) {
        if (isOwn(s.domain)) continue;
        const w = winners.get(s.domain) || { domain: s.domain, url: s.url, engines: [] };
        if (!w.engines.includes(e)) w.engines.push(e);
        winners.set(s.domain, w);
      }
    }
    if (!okAnswers || ours || !winners.size) continue;
    out.push({ promptId: p.id, winners: [...winners.values()].sort((a, b) => b.engines.length - a.engines.length || a.domain.localeCompare(b.domain)), volume: ctx.volume ? ctx.volume(p.text) : null, dismissed: false, text: p.text, topic: p.topic });
  }
  out.sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1) || ((ctx.topicScore?.(a.topic) ?? 101) - (ctx.topicScore?.(b.topic) ?? 101)) || a.text.localeCompare(b.text));
  return out.map(({ text: _t, topic: _o, ...rest }) => rest);
}

const identityOf = (promptId: string, winnerUrl: string) => `prompt-win:${promptId}:${winnerUrl}`;
const detailOf = (v: unknown): Record<string, unknown> => (typeof v === 'string' ? JSON.parse(v) : (v as Record<string, unknown>)) || {};

/** The newest stored row per prompt: its compare (gaps may be empty for a card dismissed before any compare) and whether it was dismissed. A missing table reads as none. */
export async function readWins(q: Query): Promise<Map<string, Win & { dismissed: boolean }>> {
  let rows: Row[] = [];
  try { rows = await q(`SELECT detail FROM a_alerts WHERE kind = 'prompt-win' ORDER BY detected_at, id`, []); } catch (err) { if ((err as { code?: string })?.code !== '42P01') throw err; }
  const out = new Map<string, Win & { dismissed: boolean }>();
  for (const r of rows) {
    const d = detailOf(r.detail), id = String(d.promptId || '');
    if (!id) continue;
    out.set(id, { winnerUrl: String(d.winnerUrl || ''), gaps: Array.isArray(d.gaps) ? (d.gaps as unknown[]).map(String) : [], action: String(d.action || ''), target: d.target ? String(d.target) : null,
      at: String(d.at || ''), cost: Number(d.cost || 0), dismissed: !!d.dismissed });
  }
  return out;
}

export async function dismiss(q: Query, env: Env, email: string, promptId: string, winnerUrl: string): Promise<boolean> {
  const at = nowOf(env).toISOString(), id = identityOf(promptId, winnerUrl);
  await q(
    `INSERT INTO a_alerts (kind, identity, detected_at, detail) VALUES ('prompt-win', $1::text, $2::timestamptz, $3::jsonb)
     ON CONFLICT (identity) DO UPDATE SET detected_at = $2::timestamptz, detail = a_alerts.detail || jsonb_build_object('dismissed', jsonb_build_object('by', $4::text, 'at', $5::text))`,
    [id, at, JSON.stringify({ promptId, winnerUrl, ourUrl: null, gaps: [], action: '', target: null, cost: 0, at, dismissed: { by: email, at } }), email, at]
  );
  return true;
}

const FAIL = (status: number, message: string) => ({ ok: false as const, status, message });

/** The path or URL on our site that best fits a prompt: the top Search Console page for the longest matched keyword, else the home page. */
async function ourPage(q: Query, domain: string, text: string): Promise<string> {
  const home = `https://${domain}/`;
  try {
    const kws = await q(`SELECT keyword, volume FROM a_keywords`, []);
    const t = words(text);
    const match = kws.map(k => String(k.keyword)).filter(k => words(k).trim() && t.includes(words(k))).sort((a, b) => b.length - a.length)[0];
    if (!match) return home;
    const row = (await q(`SELECT page FROM a_gsc_rows WHERE lower(query) = $1::text GROUP BY page ORDER BY sum(impressions) DESC, page LIMIT 1`, [match.toLowerCase()]))[0];
    const page = row ? String(row.page) : '';
    return page.startsWith('http') ? page : page.startsWith('/') ? `https://${domain}${page}` : home;
  } catch (err) { if ((err as { code?: string })?.code === '42P01') return home; throw err; }
}

const cut = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);
const short = (s: string) => cut(s, 80).split(' ').slice(0, 6).join(' ');

function readCompare(body: string): { gaps: string[]; action: string; target: string | null } | null {
  const m = /\{[\s\S]*\}/.exec(body);
  if (!m) return null;
  try {
    const v = JSON.parse(m[0]) as Record<string, unknown>;
    const gaps = Array.isArray(v.gaps) ? v.gaps.filter((g): g is string => typeof g === 'string' && !!g.trim()).slice(0, 3).map(short) : [];
    const action = typeof v.action === 'string' ? cut(v.action, 200) : '';
    if (!gaps.length || !action) return null;
    const target = typeof v.target === 'string' && v.target.startsWith('/') ? cut(v.target, 200) : null;
    return { gaps, action, target };
  } catch { return null; }
}

async function monidMicro(q: Query, env: Env): Promise<number> {
  try { return (await spentOn(q, env, 'monid')).micro; } catch (err) { if ((err as { code?: string })?.code === '42P01') return 0; throw err; }
}

export async function compare(q: Query, env: Env, request: Request, p: { promptId: string; text: string; winnerUrl: string }):
  Promise<{ ok: true; win: Win } | { ok: false; status: number; message: string }> {
  let host = '';
  try { const u = new URL(p.winnerUrl); if (u.protocol === 'https:' || u.protocol === 'http:') host = u.hostname.toLowerCase().replace(/^www\./, ''); } catch { /* not a URL */ }
  if (!host || !publicHost(host)) return FAIL(400, 'Send the winning page as a full address.');
  const now = nowOf(env), id = identityOf(p.promptId, p.winnerUrl);
  const cached = (await q(`SELECT detail FROM a_alerts WHERE identity = $1::text`, [id]))[0];
  if (cached) {
    const d = detailOf(cached.detail);
    if (Array.isArray(d.gaps) && d.gaps.length && !d.dismissed && now.getTime() - new Date(String(d.at)).getTime() < CACHE_DAYS * DAY) {
      return { ok: true, win: { winnerUrl: String(d.winnerUrl), gaps: (d.gaps as unknown[]).map(String), action: String(d.action), target: d.target ? String(d.target) : null, at: String(d.at), cost: Number(d.cost || 0) } };
    }
  }
  if (!String(env.MONID_API_KEY || '').trim()) return FAIL(409, 'Add MONID_API_KEY in the hosting settings first. The comparison runs on the site\'s own Monid account.');
  if (await hit(q, 'prompt-win', HOUR, now) > 20) return FAIL(429, 'How to win was used 20 times in the last hour. Try again later.');
  const s = await readSettings(q, env, request);
  const before = await monidMicro(q, env);
  if (before + WIN_MICRO > capMicro(env)) return FAIL(409, 'This month\'s Monid limit is reached, so nothing was compared. It resets on the 1st, or raise ANALYTICS_MONID_MONTHLY_CAP.');
  const spentSince = async () => Math.max(0, (await monidMicro(q, env)) - before);
  const ourUrl = await ourPage(q, s.domain, p.text);
  const [theirs, ours] = await Promise.all([scrape(env, p.winnerUrl, { formats: ['markdown'] }), scrape(env, ourUrl, { formats: ['markdown'] })]);
  const unread = (u: string, r: Awaited<ReturnType<typeof scrape>>) => !r.ok ? `Could not read ${u}: ${r.error}` : r.page.status && r.page.status >= 400 ? `Could not read ${u}: it answered ${r.page.status}.` : !r.page.markdown.trim() ? `Could not read ${u}: the page has no text.` : null;
  const problem = unread(p.winnerUrl, theirs) || unread(ourUrl, ours);
  if (problem || !theirs.ok || !ours.ok) return FAIL(502, problem || 'The pages could not be read.');
  const prompt = `A buyer asks an AI assistant: "${cut(p.text, 300)}". AI answers cite the WINNING page and not OUR page. Compare them and reply with JSON only: ` +
    '{"gaps": [up to 3 things the winning page has that ours lacks, each at most 6 words], "action": "one sentence on what to change on our site", "target": "the path on our site to change, starting with /"}.\n\n' +
    `WINNING PAGE (${p.winnerUrl}):\n${cut(theirs.page.markdown, PAGE_CHARS)}\n\nOUR PAGE (${ourUrl}):\n${cut(ours.page.markdown, PAGE_CHARS)}`;
  const r = await paidRun(env, { provider: 'litescrape', endpoint: '/google/gemini', label: 'Gemini', holdMicro: MONID_TONE_MICRO, priceMicro: MONID_TONE_MICRO,
    input: { queryParams: { prompt, timeout: MONID_TONE_TIMEOUT_S } }, timeoutMs: (MONID_TONE_TIMEOUT_S + 8) * 1000, q });
  if (!r.ok) return FAIL(502, `The comparison failed: ${r.error}`);
  const read = readCompare(textOf(r.output));
  if (!read) return FAIL(502, 'The comparison could not be read. Try again.');
  const cost = (await spentSince()) / 1e6, at = now.toISOString();
  const win: Win = { winnerUrl: p.winnerUrl, gaps: read.gaps, action: read.action, target: read.target, at, cost };
  await q(
    `INSERT INTO a_alerts (kind, identity, detected_at, detail) VALUES ('prompt-win', $1::text, $2::timestamptz, $3::jsonb)
     ON CONFLICT (identity) DO UPDATE SET detected_at = EXCLUDED.detected_at, detail = EXCLUDED.detail`,
    [id, at, JSON.stringify({ promptId: p.promptId, winnerUrl: p.winnerUrl, ourUrl, gaps: read.gaps, action: read.action, target: read.target, cost, at, dismissed: null })]
  );
  return { ok: true, win };
}
