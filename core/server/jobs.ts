// Scheduled work: one cron route runs every job that is due, each under its own lease, and calls itself again when
// work is left. GET /admin/api/cron with Authorization: Bearer <CRON_SECRET> (Vercel Cron sends it), daily at 13:00 UTC.
//   200 { ok: true, ran: [{ id, more, note, error }], chained }   ran lists only the jobs that were due
//   401 a wrong or missing bearer, or CRON_SECRET not set; 405 not GET; 503 before the migration
//
// A job is { id, every, enabled(env), run(ctx) } and registers itself with registerJob(job) when its module is imported
// (router.ts imports every module). Registering an id that is already there replaces it in place, so the order below
// holds: Workstream 0 registers a stub for each one, and the owning workstream replaces it.
//   due    daily: not finished today in the site time zone. weekly: not finished in the last 7 days. continuous: every
//          call (its run checks its own queue). Any job that said more: true last time is due again, and no job runs
//          more than 12 times a day.
//   clean  a run that returns clean: false did not finish what it must (entry-retention left old rows), so last_ok_at keeps
//          the time of the last run that did. Every other job leaves it out: a run that did not throw counts.
//   lease  a_jobs.lease_until, taken in one statement for 330 seconds, so a second cron call or a Run now click while
//          the job runs does nothing and says so. runJobNow() is Run now: the same lease and the same bookkeeping.
//   time   ctx.deadline is about 240 seconds after the call started; a job stops its batch before it and returns more.
//   chain  when a job returned more: true and has run fewer than 12 times today, or the time ran out before every due
//          job had its turn, the route calls its own URL once more
//          with the same bearer, waiting at most 2 seconds for that call to be sent.
// A job that throws records the message in a_jobs.error (a failed run, never "nothing found") and the next job still runs.
import { timingSafeEqual } from 'node:crypto';
import { localDate, timezone } from './data.ts';
import { db, guard, json, nowOf, redactSecrets, type Env, type Query, type Row } from './shared.ts';

export interface JobContext { q: Query; env: Env; request: Request; deadline: number }
export interface Job {
  id: string;
  every: 'daily' | 'weekly' | 'continuous';
  enabled(env: Env): boolean;
  run(ctx: JobContext): Promise<{ more: boolean; note?: string; clean?: boolean }>;
}
export interface Ran { id: string; more: boolean; note: string | null; error: string | null }

/** The order jobs run in. entry-retention is first because a slow day can end the run before the later ones start. A job registered under another id runs after these, in the order it registered. */
export const JOB_ORDER = ['entry-retention', 'gsc-sync', 'prompts', 'detect', 'notion-watch', 'measure', 'health', 'audit', 'score', 'content-index'] as const;
const EVERY: Record<string, Job['every']> = { health: 'weekly', audit: 'continuous', 'content-index': 'weekly' };

export const MAX_RUNS_A_DAY = 12;
const WORK_MS = 240_000;
const LEASE_MS = 330_000;
const SELF_CALL_WAIT_MS = 2_000;

const jobs: Job[] = [];
export function registerJob(job: Job): void {
  const i = jobs.findIndex(j => j.id === job.id);
  if (i >= 0) jobs[i] = job; else jobs.push(job);
}
export const jobIds = (): string[] => jobs.map(j => j.id);

// Stubs until each workstream lands: on, daily or as the plan says, and they do nothing.
for (const id of JOB_ORDER) registerJob({ id, every: EVERY[id] || 'daily', enabled: () => true, run: async () => ({ more: false, note: 'Not built yet' }) });

const dayNumber = (ymd: string) => Math.round(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) / 86_400_000);

function isDue(job: Job, row: Row | undefined, today: string, tz: string): boolean {
  if (row && row.runs_day === today && Number(row.runs_today) >= MAX_RUNS_A_DAY) return false;
  if (row?.more || job.every === 'continuous') return true;
  if (!row?.last_ok_at) return true;
  const last = localDate(new Date(row.last_ok_at as string), tz);
  return job.every === 'weekly' ? dayNumber(today) - dayNumber(last) >= 7 : last < today;
}

// Every secret is taken out before the error is stored on a_jobs, answered by the cron route or logged.
const message = (err: unknown, env: Env) => redactSecrets(err instanceof Error ? err.message : String(err), { ...process.env, ...env }).slice(0, 500);

/** Takes the lease, runs one batch, records it and lets the lease go. held: true when another run has the lease. */
async function runOne(q: Query, env: Env, request: Request, job: Job, deadline: number): Promise<Ran & { held: boolean; runsToday: number }> {
  const now = nowOf(env);
  const got = await q(
    `INSERT INTO a_jobs (id, lease_until) VALUES ($1::text, $2::timestamptz)
     ON CONFLICT (id) DO UPDATE SET lease_until = EXCLUDED.lease_until WHERE a_jobs.lease_until IS NULL OR a_jobs.lease_until < $3::timestamptz
     RETURNING id`,
    [job.id, new Date(now.getTime() + LEASE_MS).toISOString(), now.toISOString()]
  );
  if (!got.length) return { id: job.id, more: false, note: 'Already running. This run was skipped.', error: null, held: true, runsToday: 0 };
  let out: Ran, clean = false;
  try {
    const r = await job.run({ q, env, request, deadline });
    out = { id: job.id, more: !!r?.more, note: r?.note ? String(r.note).slice(0, 500) : null, error: null };
    clean = r?.clean !== false;
  } catch (err) {
    out = { id: job.id, more: false, note: null, error: message(err, env) };
  }
  const done = nowOf(env);
  const rows = await q(
    `UPDATE a_jobs SET lease_until = NULL, last_run_at = $2::timestamptz, last_ok_at = CASE WHEN $3::bool THEN $2::timestamptz ELSE last_ok_at END,
       more = $4::bool, note = $5::text, error = $6::text,
       runs_today = CASE WHEN runs_day = $7::date THEN runs_today + 1 ELSE 1 END, runs_day = $7::date
     WHERE id = $1::text RETURNING runs_today`,
    [job.id, done.toISOString(), clean, out.more, out.note, out.error, localDate(done, timezone(env))]
  );
  return { ...out, held: false, runsToday: Number(rows[0]?.runs_today ?? 0) };
}

/**
 * Run now: one batch of one job, under the same lease as the cron, for a page's Run now or Refresh button. The caller
 * checks who is signed in. ran: false when the job is unknown, off, or already running (note says which).
 */
export async function runJobNow(q: Query, env: Env, request: Request, id: string, ms = WORK_MS): Promise<Ran & { ran: boolean }> {
  const job = jobs.find(j => j.id === id);
  if (!job) return { ran: false, id, more: false, note: 'There is no such job.', error: null };
  if (!job.enabled(env)) return { ran: false, id, more: false, note: 'Off until its settings are set.', error: null };
  const r = await runOne(q, env, request, job, Date.now() + ms);
  return { ran: !r.held, id: r.id, more: r.more, note: r.note, error: r.error };
}

/** Compares the Authorization header with "Bearer <CRON_SECRET>" in constant time. Unset means nothing matches. */
function bearerOk(request: Request, env: Env): boolean {
  const secret = String(env.CRON_SECRET || '');
  if (!secret) return false;
  const a = Buffer.from(request.headers.get('authorization') || ''), b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Postgres "undefined table": the site runs this code before the migration that adds a_jobs.
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';

export async function cron(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    if (request.method !== 'GET') return json({ ok: false, message: 'Use GET.' }, 405, { allow: 'GET' });
    if (!bearerOk(request, env)) return json({ ok: false, message: 'That is not this site\'s CRON_SECRET.' }, 401);
    try {
      return await runAll(request, env);
    } catch (err) {
      if (NOT_MIGRATED(err)) return json({ ok: false, message: 'The scheduled jobs need the database migration. Run it (INSTALL.md step 3).' }, 503);
      throw err;
    }
  });
}

async function runAll(request: Request, env: Env): Promise<Response> {
  const q = db(env), tz = timezone(env), deadline = Date.now() + WORK_MS;
  const today = localDate(nowOf(env), tz);
  const rows = new Map((await q(`SELECT id, last_ok_at, runs_today, runs_day::text AS runs_day, more FROM a_jobs`, [])).map(r => [String(r.id), r]));
  const ran: Ran[] = [];
  let chain = false;
  for (const job of jobs.slice()) {
    if (!job.enabled(env) || !isDue(job, rows.get(job.id), today, tz)) continue;
    // Too little time left for another batch: what is due gets the next call, also when no job asked for one. Each call
    // runs at least one job, and a job runs at most MAX_RUNS_A_DAY times, so this ends.
    if (Date.now() + 15_000 > deadline) { chain = true; break; }
    const r = await runOne(q, env, request, job, deadline);
    ran.push({ id: r.id, more: r.more, note: r.note, error: r.error });
    if (r.more && !r.held && r.runsToday < MAX_RUNS_A_DAY) chain = true;
  }
  if (chain) await callSelf(request, env);
  return json({ ok: true, ran, chained: chain });
}

// The next run is its own function call, so it gets its own 300 seconds. The answer is not awaited past 2 seconds.
async function callSelf(request: Request, env: Env): Promise<void> {
  const f = env.fetch || fetch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<void>(resolve => { timer = setTimeout(resolve, SELF_CALL_WAIT_MS); });
  const call = Promise.resolve()
    .then(() => f(request.url, { method: 'GET', headers: { authorization: `Bearer ${String(env.CRON_SECRET)}` } }))
    .then(() => undefined, err => { console.error(`analytics: the cron could not call itself: ${message(err, env)}`); });
  await Promise.race([call, wait]);
  clearTimeout(timer);
}

export default cron;
