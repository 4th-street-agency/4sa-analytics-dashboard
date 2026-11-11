// Impact measurement, ported from the Search Dashboard's measure/impact.ts: did the published work move anything?
// A null result is a real result: plenty of content moves nothing, and a tool that only shows wins is not believed.
//   markPublished(q, env, id, url?)   the one way a suggestion becomes published outside the board (the Notion read
//                                     back): published_at now and measure_after MEASURE_DELAY_DAYS later
//   measureJob                        the daily 'measure' job: every published suggestion past measure_after and not
//                                     measured yet gets a verdict, stored once in a_gaps.verdict and a_gaps.impact
//
// The comparison, for the suggestion's page (its path, else the path of its published address), in a_gsc_rows:
//   before   the WINDOW_DAYS days before the publish day (site time zone): publish day - 28 to publish day - 1
//   after    the WINDOW_DAYS days from the publish day: publish day to publish day + 27. The two never overlap.
//   measure_after is published_at + MEASURE_DELAY_DAYS (31): the 28 day after window plus Google's 3 day lag, so the
//   whole after window is in Search Console when it is due (the Search Dashboard's windows).
// Verdict, weighing clicks first, then position, then impressions (the Search Dashboard's judge):
//   inconclusive  under MIN_IMPRESSIONS impressions before, or no page to compare
//   improved / declined   clicks moved MATERIAL_CHANGE (10%) or more; else position moved MATERIAL_POSITION places or
//                 more; else impressions moved 10% or more
//   no_change     all three within those bounds
// Nothing is judged before Search Console is connected, or while its data has not reached the end of the after window
// (Google lags 2 to 3 days), unless measure_after is more than GIVE_UP_DAYS old.
import { addDays, localDate, timezone } from './data.ts';
import { registerJob, type Job } from './jobs.ts';
import { ready } from './keys.ts';
import { nowOf, type Env, type Query, type Row } from './shared.ts';

/** Days after publishing before the change is measured: the 28 day after window plus Google's 3 day lag. */
export const MEASURE_DELAY_DAYS = 31;
/** Days compared on each side. */
export const WINDOW_DAYS = 28;
/** Impressions the before window needs for a verdict to mean anything. */
export const MIN_IMPRESSIONS = 30;
/** Relative change that counts as movement rather than drift. */
export const MATERIAL_CHANGE = 0.1;
/** Places of average position that count as movement. */
export const MATERIAL_POSITION = 1.0;
/** Waits this long past measure_after for Search Console to catch up, then measures with what it has. */
const GIVE_UP_DAYS = 7;
const BATCH = 50;

const DAY_MS = 86_400_000;
export const measureAfterOf = (publishedAt: Date): Date => new Date(publishedAt.getTime() + MEASURE_DELAY_DAYS * DAY_MS);

/** Marks a suggestion published and schedules its measurement. False when it is missing or already published. */
export async function markPublished(q: Query, env: Env, id: number, url?: string | null): Promise<boolean> {
  const now = nowOf(env);
  const rows = await q(
    `UPDATE a_gaps SET status = 'published', published_at = $2::timestamptz, measure_after = $3::timestamptz,
       published_url = coalesce($4::text, published_url), updated_at = $2::timestamptz
     WHERE id = $1::bigint AND status <> 'published' RETURNING id`,
    [id, now.toISOString(), measureAfterOf(now).toISOString(), url || null]
  );
  return rows.length > 0;
}

export type Verdict = 'improved' | 'no_change' | 'declined' | 'inconclusive';
export interface Metrics { impressions: number; clicks: number; ctr: number; position: number }
export interface Impact {
  path: string | null;
  windows: { before: { from: string; to: string }; after: { from: string; to: string } } | null;
  before: Metrics; after: Metrics;
  delta: { impressions: number; clicks: number; ctr: number; position: number };
  note: string;
}

const EMPTY: Metrics = { impressions: 0, clicks: 0, ctr: 0, position: 0 };
const r4 = (v: number) => Math.round(v * 10_000) / 10_000;
const r1 = (v: number) => Math.round(v * 10) / 10;

/** The path of a page or a link: '/guide'. A trailing slash is kept off, except for the home page. */
function pathOf(v: unknown): string | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  try { const p = new URL(s, 'https://x.invalid').pathname; return p.length > 1 ? p.replace(/\/+$/, '') : '/'; } catch { return null; }
}

// Search Console sends full page URLs. A row is the suggestion's page when its path, without query, hash or trailing
// slash, is the same.
async function metricsFor(q: Query, path: string, from: string, to: string): Promise<Metrics> {
  const r = (await q(
    `SELECT coalesce(sum(impressions), 0)::int AS impressions, coalesce(sum(clicks), 0)::int AS clicks,
       coalesce(sum(position * impressions) / nullif(sum(impressions), 0), 0)::float8 AS position
     FROM a_gsc_rows
     WHERE day BETWEEN $2::date AND $3::date
       AND rtrim(regexp_replace(regexp_replace(page, '^https?://[^/]+', ''), '[?#].*$', ''), '/') = rtrim($1::text, '/')`,
    [path, from, to]
  ))[0] || {};
  const impressions = Number(r.impressions ?? 0), clicks = Number(r.clicks ?? 0);
  return { impressions, clicks, ctr: impressions ? r4(clicks / impressions) : 0, position: r1(Number(r.position ?? 0)) };
}

const relative = (before: number, after: number) => (before === 0 ? (after > 0 ? 1 : 0) : (after - before) / before);
const pctOf = (v: number) => Math.round(Math.abs(v) * 100);
const fmt = (v: number) => v.toLocaleString('en-US');

/** Clicks are the outcome; position and impressions are how a page gets there. */
export function judge(before: Metrics, after: Metrics): { verdict: Verdict; note: string } {
  if (before.impressions < MIN_IMPRESSIONS) {
    return { verdict: 'inconclusive', note: `Only ${fmt(before.impressions)} impressions before publishing, under the ${MIN_IMPRESSIONS} needed for a fair comparison.` };
  }
  const clicks = relative(before.clicks, after.clicks), impressions = relative(before.impressions, after.impressions);
  const places = before.position - after.position; // positive is better: position 8 to 5 is 3 places up
  if (clicks >= MATERIAL_CHANGE) return { verdict: 'improved', note: `Clicks up ${pctOf(clicks)}% (${fmt(before.clicks)} to ${fmt(after.clicks)}).` };
  if (clicks <= -MATERIAL_CHANGE) return { verdict: 'declined', note: `Clicks down ${pctOf(clicks)}% (${fmt(before.clicks)} to ${fmt(after.clicks)}).` };
  if (places >= MATERIAL_POSITION) return { verdict: 'improved', note: `Average position up ${places.toFixed(1)} places (${before.position.toFixed(1)} to ${after.position.toFixed(1)}), with no clear change in clicks yet.` };
  if (places <= -MATERIAL_POSITION) return { verdict: 'declined', note: `Average position down ${Math.abs(places).toFixed(1)} places (${before.position.toFixed(1)} to ${after.position.toFixed(1)}).` };
  if (Math.abs(impressions) >= MATERIAL_CHANGE) {
    return { verdict: impressions > 0 ? 'improved' : 'declined', note: `Impressions ${impressions > 0 ? 'up' : 'down'} ${pctOf(impressions)}%, with clicks and position flat.` };
  }
  return { verdict: 'no_change', note: 'Clicks, position and impressions all stayed within 10% of where they started.' };
}

/** Measures one published suggestion and stores the verdict, once. Null when Search Console has not caught up yet. */
export async function measureGap(q: Query, env: Env, gap: Row, latestGscDay: string | null): Promise<Verdict | null> {
  const tz = timezone(env), now = nowOf(env);
  const path = pathOf(gap.path) || pathOf(gap.published_url);
  let impact: Impact, verdict: Verdict;
  if (!path) {
    verdict = 'inconclusive';
    impact = { path: null, windows: null, before: EMPTY, after: EMPTY, delta: { impressions: 0, clicks: 0, ctr: 0, position: 0 },
      note: 'This suggestion has no page path, so there is no page to compare in Search Console.' };
  } else {
    const pubDay = localDate(new Date(gap.published_at as string), tz);
    const windows = { before: { from: addDays(pubDay, -WINDOW_DAYS), to: addDays(pubDay, -1) }, after: { from: pubDay, to: addDays(pubDay, WINDOW_DAYS - 1) } };
    const late = now.getTime() - new Date(gap.measure_after as string).getTime() > GIVE_UP_DAYS * DAY_MS;
    if ((!latestGscDay || latestGscDay < windows.after.to) && !late) return null;
    const before = await metricsFor(q, path, windows.before.from, windows.before.to);
    const after = await metricsFor(q, path, windows.after.from, windows.after.to);
    const j = judge(before, after);
    verdict = j.verdict;
    impact = { path, windows, before, after, note: j.note,
      delta: { impressions: after.impressions - before.impressions, clicks: after.clicks - before.clicks, ctr: r4(after.ctr - before.ctr), position: r1(after.position - before.position) } };
  }
  const rows = await q(
    `UPDATE a_gaps SET measured_at = $2::timestamptz, verdict = $3::text, impact = $4::jsonb WHERE id = $1::bigint AND measured_at IS NULL RETURNING id`,
    [gap.id, now.toISOString(), verdict, JSON.stringify(impact)]
  );
  return rows.length ? verdict : null;
}

export const measureJob: Job = {
  id: 'measure',
  every: 'daily',
  enabled: () => true,
  async run({ q, env, deadline }) {
    const due = await q(
      `SELECT id, path, published_url, published_at, measure_after FROM a_gaps
       WHERE status = 'published' AND measured_at IS NULL AND measure_after IS NOT NULL AND published_at IS NOT NULL AND measure_after <= $1::timestamptz
       ORDER BY measure_after, id LIMIT $2::int`,
      [nowOf(env).toISOString(), BATCH + 1]
    );
    if (!due.length) return { more: false, note: 'Nothing to measure.' };
    // Without Search Console there is nothing to compare, and judging every page "inconclusive" would be wrong.
    if (!(await ready(q, env, 'google'))) return { more: false, note: `Waiting for Search Console to be connected. ${due.length > BATCH ? `More than ${BATCH}` : due.length} published ${due.length === 1 ? 'suggestion is' : 'suggestions are'} due.` };
    const latest = (await q(`SELECT max(day)::text AS d FROM a_gsc_rows`, []))[0]?.d as string | null ?? null;
    let measured = 0, waiting = 0;
    for (const g of due.slice(0, BATCH)) {
      if (Date.now() > deadline - 5_000) return { more: true, note: `Measured ${measured}. Time ran out; the rest are next.` };
      if (await measureGap(q, env, g, latest)) measured++; else waiting++;
    }
    const note = `Measured ${measured} ${measured === 1 ? 'suggestion' : 'suggestions'}.${waiting ? ` ${waiting} ${waiting === 1 ? 'waits' : 'wait'} for Search Console to catch up.` : ''}`;
    return { more: due.length > BATCH && measured > 0, note };
  }
};

registerJob(measureJob);
