// Impact measurement, ported from the Search Dashboard's measure/impact.ts: did the published work move anything?
// A null result is a real result: plenty of content moves nothing, and a tool that only shows wins is not believed.
//   markPublished(q, env, id, url?)   the one way a suggestion becomes published (board, Notion read back, agents):
//                                     published_at now and measure_after MEASURE_DELAY_DAYS later
import { nowOf, type Env, type Query } from './shared.ts';

/** Days after publishing before the change is measured. */
export const MEASURE_DELAY_DAYS = 21;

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
