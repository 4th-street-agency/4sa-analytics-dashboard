// The entry-retention job (daily, before every other job): deletes form entries older than 88 days, in every environment, and
// takes their ID off the leads, so an old lead can no longer be tied to a person. The leads stay. 88 days leaves room for one
// missed day before the 90 that lead-entries.ts stops showing an entry at. A run that stops before everything is gone says
// more: true and clean: false, so the dashboard's warning (entryCleanup) shows the last run that finished.
// A file of its own because jobs.ts reads data.ts, which reads lead-entries.ts.
import { registerJob, type Job } from './jobs.ts';
import { freed, notMigrated } from './lead-entries.ts';
import { nowOf, type Query } from './shared.ts';

const KEEP_DAYS = 88;
export const ENTRY_BATCH = 1000;

// The ID goes from every lead that carries it, not only the old one: were a site to use one ID for everybody, the next entry
// saved with it must not find an earlier person's lead.
const ENTRIES = `WITH gone AS (DELETE FROM a_lead_entries WHERE id IN (SELECT id FROM a_lead_entries WHERE created_at < $1::timestamptz ORDER BY created_at LIMIT ${ENTRY_BATCH}) RETURNING env, ref),
  ${freed} SELECT count(*)::int AS n FROM gone`;
// Old leads with no entry: it was deleted by hand, or never saved. One whose entry is still here waits for it, because the ID
// decides which lead is the earliest.
const LEADS = `WITH done AS (UPDATE a_events SET lead_ref = NULL WHERE id IN (SELECT e.id FROM a_events e WHERE e.lead_ref IS NOT NULL AND e.ts < $1::timestamptz
    AND NOT EXISTS (SELECT 1 FROM a_lead_entries n WHERE n.env = e.env AND n.ref = e.lead_ref) LIMIT ${ENTRY_BATCH}) RETURNING 1)
  SELECT count(*)::int AS n FROM done`;

/** Runs one statement until a batch is short (all done) or the time is up (more). */
async function batches(q: Query, sql: string, before: string, deadline: number): Promise<{ n: number; more: boolean }> {
  for (let n = 0; ;) {
    const got = Number((await q(sql, [before]))[0]?.n ?? 0);
    n += got;
    if (got < ENTRY_BATCH) return { n, more: false };
    if (Date.now() >= deadline) return { n, more: true };
  }
}

export const entryRetentionJob: Job = {
  id: 'entry-retention',
  every: 'daily',
  enabled: () => true,
  async run({ q, env, deadline }) {
    const before = new Date(nowOf(env).getTime() - KEEP_DAYS * 86_400_000).toISOString();
    try {
      const entries = await batches(q, ENTRIES, before, deadline);
      const more = entries.more || (await batches(q, LEADS, before, deadline)).more;
      return { more, clean: !more, note: `Deleted ${entries.n} form entries older than ${KEEP_DAYS} days.${more ? ' More to delete.' : ''}` };
    } catch (err) {
      if (notMigrated(err)) return { more: false, clean: false, note: 'Waiting for the database migration (INSTALL.md step 3).' };
      throw err;
    }
  }
};
registerJob(entryRetentionJob);
