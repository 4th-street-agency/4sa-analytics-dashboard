// Detectors: changes in search and AI answers that become suggestions (a_gaps), ported from the Search Dashboard's
// alerts/detect.ts and alerts/persist.ts. A change is the signal, not a level: each detector compares two windows (or
// two answers) and has a volume floor, so noise never fills the board.
//   detectAll(q, env)          every finding that holds now, each with a stable identity
//   raise(q, env, found)       writes each new identity to a_alerts and opens one suggestion for it
//   detectJob                  the daily 'detect' job (jobs.ts): detectAll, then raise
// The detectors read a_gsc_rows, a_prompt_runs, a_site_issues and a_keyword_targets directly.
//
// Rules:
//   ranking drop      a query's average position, this week against the week before, fell MIN_POSITION_DROP places
//                     or more; both weeks have MIN_IMPRESSIONS or more; it ranked RANK_CEILING or better before.
//                     The weeks end on the latest day Search Console has sent, since its data lags 2 to 3 days.
//   low click rate    over the last 28 days a query on page one has MIN_IMPRESSIONS or more and a click rate under
//                     half the site's average for its position band (1 to 3, or 4 to 10).
//   citation loss     the latest two answers for a prompt and engine that came back (ok): cited, then not cited.
//                     A failed answer is no answer and is skipped, never read as a loss.
//   engine failure    the latest 3 checks on one engine all failed.
//   site issue        an open site health finding with severity high.
//   keyword target    the 5 open "write" keyword targets with the most searches.
// A removed keyword and a query with a search operator (removed.ts) raise nothing new. What is already on the board stays.
// An identity is raised once. It is raised again only after its suggestion was closed (published or dismissed) at
// least REALERT_AFTER_DAYS ago and the finding still holds.
import { engineLabel } from './monid.ts';
import { registerJob, type Job } from './jobs.ts';
import { kept, OPERATOR, removedKeywords } from './removed.ts';
import { nowOf, type Env, type Query, type Row } from './shared.ts';

export const MIN_IMPRESSIONS = 50;
export const MIN_POSITION_DROP = 3;
export const RANK_CEILING = 20;
/** A drop this large or larger is high priority. */
const BIG_DROP = 10;
/** Days a closed suggestion waits before its finding may be raised again. */
export const REALERT_AFTER_DAYS = 28;
const TOP_TARGETS = 5;

export type DetectedKind = 'ranking-drop' | 'gsc-hilo' | 'citation-loss' | 'engine-failure' | 'site-issue' | 'keyword-target';
export interface Detected {
  kind: DetectedKind;
  identity: string;
  title: string;
  summary: string;
  evidence: Record<string, unknown>;
  priority: 'p1' | 'p2' | 'p3';
  path?: string;
}

const n = (v: unknown) => Number(v ?? 0);
const fmt = (v: number) => v.toLocaleString('en-US');
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const short = (s: string, max = 80) => (s.length > max ? s.slice(0, max - 3).trimEnd() + '...' : s);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/** The path of a page URL ('/services'), or the text itself when it is already a path. Query and hash are dropped. */
export function pathOf(url: unknown): string | undefined {
  const s = String(url ?? '').trim();
  if (!s) return undefined;
  try { return new URL(s, 'https://x.invalid').pathname || '/'; } catch { return undefined; }
}

async function latestGscDay(q: Query): Promise<string | null> {
  const r = (await q(`SELECT max(day)::text AS d FROM a_gsc_rows`, []))[0];
  return r?.d ? String(r.d) : null;
}

// The page that earned a query the most impressions in the window ending on $1, for a suggestion's path.
const TOP_PAGE = (days: number) => `(SELECT r.page FROM a_gsc_rows r WHERE r.query = w.query AND r.day > $1::date - ${days} AND r.day <= $1::date
  GROUP BY r.page ORDER BY sum(r.impressions) DESC, r.page LIMIT 1)`;

export async function detectRankingDrops(q: Query, latest: string): Promise<Detected[]> {
  const rows = await q(
    `WITH w AS (
       SELECT query,
         sum(impressions) FILTER (WHERE day > $1::date - 7)::int AS cur_impr,
         sum(impressions) FILTER (WHERE day <= $1::date - 7)::int AS pri_impr,
         (sum(position * impressions) FILTER (WHERE day > $1::date - 7) / nullif(sum(impressions) FILTER (WHERE day > $1::date - 7), 0))::float8 AS cur_pos,
         (sum(position * impressions) FILTER (WHERE day <= $1::date - 7) / nullif(sum(impressions) FILTER (WHERE day <= $1::date - 7), 0))::float8 AS pri_pos
       FROM a_gsc_rows WHERE day > $1::date - 14 AND day <= $1::date AND query <> ''
       GROUP BY query)
     SELECT query, cur_impr, pri_impr, cur_pos, pri_pos, ${TOP_PAGE(7)} AS page
     FROM w
     WHERE cur_pos IS NOT NULL AND pri_pos IS NOT NULL AND cur_impr >= $2::int AND pri_impr >= $2::int
       AND pri_pos <= $3::float8 AND cur_pos - pri_pos >= $4::float8 AND ${kept('query', 5, 6)}
     ORDER BY cur_pos - pri_pos DESC, query LIMIT 25`,
    [latest, MIN_IMPRESSIONS, RANK_CEILING, MIN_POSITION_DROP, await removedKeywords(q), OPERATOR]
  );
  return rows.map(r => {
    const query = String(r.query), before = n(r.pri_pos), now = n(r.cur_pos), delta = now - before;
    return {
      kind: 'ranking-drop' as const,
      identity: `ranking-drop:${query}`,
      title: `"${short(query)}" fell ${delta.toFixed(1)} places in Google`,
      summary: `Its average position went from ${before.toFixed(1)} to ${now.toFixed(1)} week over week, on ${fmt(n(r.cur_impr))} impressions this week.`,
      evidence: { query, page: r.page ?? null, priorPosition: round1(before), currentPosition: round1(now), delta: round1(delta),
        impressions: n(r.cur_impr), priorImpressions: n(r.pri_impr), weekEnding: latest },
      priority: delta >= BIG_DROP ? 'p1' as const : 'p2' as const,
      path: pathOf(r.page)
    };
  });
}

/**
 * every: true lists removed and operator queries too, as the agent's search_queries does, which reads Search Console as it
 * is. The baseline is over every query either way, so removing one never changes what is found for another.
 */
export async function detectLowClickRate(q: Query, latest: string, { every = true }: { every?: boolean } = {}): Promise<Detected[]> {
  const rows = await q(
    `WITH w AS (
       SELECT query, sum(impressions)::int AS impressions, sum(clicks)::int AS clicks,
         (sum(position * impressions) / nullif(sum(impressions), 0))::float8 AS position
       FROM a_gsc_rows WHERE day > $1::date - 28 AND day <= $1::date AND query <> ''
       GROUP BY query),
     banded AS (SELECT w.*, CASE WHEN position <= 3 THEN 1 WHEN position <= 10 THEN 2 END AS band FROM w WHERE impressions > 0),
     base AS (SELECT band, sum(clicks)::float8 / nullif(sum(impressions), 0) AS avg_ctr FROM banded WHERE band IS NOT NULL GROUP BY band)
     SELECT w.query, w.impressions, w.clicks, w.position, w.band, base.avg_ctr AS baseline, ${TOP_PAGE(28)} AS page
     FROM banded w JOIN base ON base.band = w.band
     WHERE w.impressions >= $2::int AND base.avg_ctr > 0 AND w.clicks::float8 / w.impressions < base.avg_ctr * 0.5
       ${every ? '' : `AND ${kept('w.query', 3, 4)}`}
     ORDER BY w.impressions DESC, w.query LIMIT 15`,
    [latest, MIN_IMPRESSIONS, ...(every ? [] : [await removedKeywords(q), OPERATOR])]
  );
  return rows.map(r => {
    const query = String(r.query), impressions = n(r.impressions), clicks = n(r.clicks), ctr = impressions ? clicks / impressions : 0, baseline = n(r.baseline);
    const band = n(r.band) === 1 ? 'positions 1 to 3' : 'positions 4 to 10';
    return {
      kind: 'gsc-hilo' as const,
      identity: `gsc-hilo:${query}`,
      title: `"${short(query)}" ranks ${n(r.position).toFixed(1)} but few people click`,
      summary: `${fmt(impressions)} impressions and ${fmt(clicks)} ${clicks === 1 ? 'click' : 'clicks'} in 28 days, a ${pct(ctr)} click rate against the site's ${pct(baseline)} at ${band}. The ranking is there; the title and description are losing the click.`,
      evidence: { query, page: r.page ?? null, impressions, clicks, ctr: round4(ctr), baselineCtr: round4(baseline), position: round1(n(r.position)), days: 28, endingOn: latest },
      priority: 'p3' as const,
      path: pathOf(r.page)
    };
  });
}

export async function detectCitationLoss(q: Query): Promise<Detected[]> {
  const rows = await q(
    `WITH r AS (
       SELECT prompt_id, engine, cited, checked_at, row_number() OVER (PARTITION BY prompt_id, engine ORDER BY checked_at DESC, id DESC) AS rn
       FROM a_prompt_runs WHERE ok AND cited IS NOT NULL)
     SELECT a.prompt_id, a.engine, p.text, a.checked_at AS lost_at, b.checked_at AS cited_at
     FROM r a
     JOIN r b ON b.prompt_id = a.prompt_id AND b.engine = a.engine AND b.rn = 2
     JOIN a_prompts p ON p.id = a.prompt_id AND p.deleted_at IS NULL AND p.active
     WHERE a.rn = 1 AND a.cited = false AND b.cited = true
     ORDER BY a.checked_at DESC, a.prompt_id, a.engine LIMIT 25`,
    []
  );
  return rows.map(r => {
    const engine = String(r.engine), label = engineLabel(engine), text = String(r.text);
    return {
      kind: 'citation-loss' as const,
      identity: `citation-loss:${String(r.prompt_id)}:${engine}`,
      title: `No longer cited on ${label} for "${short(text, 70)}"`,
      summary: `${label} cited the site for this prompt in the answer before, and its latest answer does not. Both answers came back without an error.`,
      evidence: { promptId: String(r.prompt_id), prompt: text, engine, citedAt: iso(r.cited_at), lostAt: iso(r.lost_at) },
      priority: 'p2' as const
    };
  });
}

export async function detectEngineFailures(q: Query): Promise<Detected[]> {
  const rows = await q(
    `WITH r AS (SELECT engine, ok, error, checked_at, row_number() OVER (PARTITION BY engine ORDER BY checked_at DESC, id DESC) AS rn FROM a_prompt_runs)
     SELECT engine, count(*)::int AS n, (array_agg(error ORDER BY rn))[1] AS sample, max(checked_at) AS last_at
     FROM r WHERE rn <= 3 GROUP BY engine HAVING count(*) = 3 AND bool_and(NOT ok)
     ORDER BY engine`,
    []
  );
  return rows.map(r => {
    const engine = String(r.engine), label = engineLabel(engine), sample = short(String(r.sample || 'No reason was given.'), 200);
    return {
      kind: 'engine-failure' as const,
      identity: `engine-failure:${engine}`,
      title: `${label} failed its last 3 checks`,
      summary: `The last 3 checks on ${label} came back with no answer, so its results are missing. The latest error: ${sample}`,
      evidence: { engine, failures: 3, sample, lastAt: iso(r.last_at) },
      priority: 'p1' as const
    };
  });
}

export async function detectSiteIssues(q: Query): Promise<Detected[]> {
  const rows = await q(
    `SELECT kind, url, detail, first_seen FROM a_site_issues WHERE resolved_at IS NULL AND detail -> 'ignored' IS NULL AND severity = 'high' ORDER BY first_seen, kind, url LIMIT 25`,
    []
  );
  return rows.map(r => {
    const kind = String(r.kind), url = String(r.url), path = pathOf(url) || url, label = kind.replace(/[-_]+/g, ' ');
    const detail = r.detail && typeof r.detail === 'object' ? r.detail as Row : {};
    const said = typeof detail.message === 'string' ? ` ${short(detail.message, 200)}` : '';
    return {
      kind: 'site-issue' as const,
      identity: `site-issue:${kind}:${url}`,
      title: `Fix the ${label} on ${short(path, 70)}`,
      summary: `Site health found a high severity ${label} on this page.${said}`,
      evidence: { issue: kind, url, detail, firstSeen: iso(r.first_seen) },
      priority: 'p2' as const,
      path: pathOf(url)
    };
  });
}

export async function detectKeywordTargets(q: Query): Promise<Detected[]> {
  const rows = await q(
    `SELECT t.keyword, t.topic, t.impressions, t.position, k.volume, k.difficulty
     FROM a_keyword_targets t LEFT JOIN a_keywords k ON k.keyword = t.keyword
     WHERE t.status = 'open' AND t.action = 'write' AND t.keyword !~* $2::text
     ORDER BY k.volume DESC NULLS LAST, t.impressions DESC NULLS LAST, t.keyword LIMIT $1::int`,
    [TOP_TARGETS, OPERATOR]
  );
  return rows.map(r => {
    const keyword = String(r.keyword), volume = r.volume == null ? null : n(r.volume), difficulty = r.difficulty == null ? null : n(r.difficulty);
    const facts = [volume == null ? '' : `About ${fmt(volume)} searches a month`, difficulty == null ? '' : `difficulty ${difficulty} of 100`].filter(Boolean).join(', ');
    return {
      kind: 'keyword-target' as const,
      identity: `keyword-target:${keyword}`,
      title: `Write a page for "${short(keyword)}"`,
      summary: `${facts ? facts + '. ' : ''}No page on the site ranks for it yet.`,
      evidence: { keyword, query: keyword, volume, difficulty, topic: r.topic ?? null, impressions: r.impressions == null ? null : n(r.impressions) },
      priority: 'p3' as const
    };
  });
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** Every finding that holds now. A site with no Search Console rows and no checks has none. */
export async function detectAll(q: Query, _env: Env): Promise<Detected[]> {
  const latest = await latestGscDay(q);
  const parts = await Promise.all([
    detectEngineFailures(q),
    latest ? detectRankingDrops(q, latest) : Promise.resolve([]),
    detectCitationLoss(q),
    latest ? detectLowClickRate(q, latest, { every: false }) : Promise.resolve([]),
    detectSiteIssues(q),
    detectKeywordTargets(q)
  ]);
  return parts.flat();
}

const TITLE_MAX = 200;

/** Opens a suggestion for a finding. created_by 'detector' marks it as raised by the daily check. */
async function openGap(q: Query, env: Env, d: Detected): Promise<number> {
  const now = nowOf(env).toISOString();
  const rows = await q(
    `INSERT INTO a_gaps (kind, title, summary, evidence, priority, status, path, created_by, created_at, updated_at)
     VALUES ($1::text, $2::text, $3::text, $4::jsonb, $5::text, 'suggested', $6::text, 'detector', $7::timestamptz, $7::timestamptz) RETURNING id`,
    [d.kind, d.title.slice(0, TITLE_MAX), d.summary, JSON.stringify({ ...d.evidence, identity: d.identity }), d.priority, d.path ?? null, now]
  );
  return Number(rows[0]!.id);
}

/**
 * Writes each new finding to a_alerts and opens one suggestion for it. A finding already raised is held while its
 * suggestion is open, and for REALERT_AFTER_DAYS after it was closed. The detect job holds a lease, so two runs never
 * race on one identity; the unique identity is the backstop.
 */
export async function raise(q: Query, env: Env, found: Detected[]): Promise<{ raised: number; held: number }> {
  let raised = 0, held = 0;
  const now = nowOf(env);
  const cutoff = new Date(now.getTime() - REALERT_AFTER_DAYS * 86_400_000).toISOString();
  for (const d of found) {
    const detail = JSON.stringify({ title: d.title, summary: d.summary, evidence: d.evidence });
    const prior = (await q(
      `SELECT a.id, a.gap_id, g.status, g.updated_at FROM a_alerts a LEFT JOIN a_gaps g ON g.id = a.gap_id WHERE a.identity = $1::text`,
      [d.identity]
    ))[0];
    if (!prior) {
      const made = await q(
        `INSERT INTO a_alerts (kind, identity, detected_at, detail) VALUES ($1::text, $2::text, $3::timestamptz, $4::jsonb)
         ON CONFLICT (identity) DO NOTHING RETURNING id`,
        [d.kind, d.identity, now.toISOString(), detail]
      );
      if (!made.length) { held++; continue; }
      const gapId = await openGap(q, env, d);
      await q(`UPDATE a_alerts SET gap_id = $2::bigint WHERE id = $1::bigint`, [made[0]!.id, gapId]);
      raised++;
      continue;
    }
    // Held while the suggestion is open, and for 28 days after it closed. A missing suggestion counts as closed.
    const closed = prior.gap_id == null || prior.status == null || prior.status === 'published' || prior.status === 'dismissed';
    const closedLongAgo = closed && (prior.updated_at == null || new Date(prior.updated_at as string).toISOString() <= cutoff);
    if (!closedLongAgo) { held++; continue; }
    const gapId = await openGap(q, env, d);
    await q(`UPDATE a_alerts SET kind = $2::text, detected_at = $3::timestamptz, detail = $4::jsonb, gap_id = $5::bigint WHERE id = $1::bigint`,
      [prior.id, d.kind, now.toISOString(), detail, gapId]);
    raised++;
  }
  return { raised, held };
}

const plural = (k: number, one: string, many: string) => `${fmt(k)} ${k === 1 ? one : many}`;

export const detectJob: Job = {
  id: 'detect',
  every: 'daily',
  enabled: () => true,
  async run({ q, env }) {
    const found = await detectAll(q, env);
    const { raised, held } = await raise(q, env, found);
    const note = !found.length ? 'Nothing new was found.'
      : `Raised ${plural(raised, 'suggestion', 'suggestions')}.${held ? ` ${plural(held, 'finding was', 'findings were')} already raised.` : ''}`;
    return { more: false, note };
  }
};

registerJob(detectJob);
