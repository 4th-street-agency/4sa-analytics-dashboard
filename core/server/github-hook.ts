// What starts the review build (spec 2026-12-01-review-board-design.md, section 3): the repository's webhook, the daily
// review-build job, and opening the board (review.ts, through afterReply). The build itself is review-build.ts.
//
// POST /admin/api/github, the repository webhook. Public: no session and no same-origin check (GitHub calls it from its
// own servers); only the signature lets a delivery in.
//   503 GITHUB_WEBHOOK_SECRET is not set (nothing is read).  405 not POST.  413 over BODY_MAX bytes.
//   401 X-Hub-Signature-256 missing or not "sha256=" + the hex HMAC-SHA256 of the raw body under GITHUB_WEBHOOK_SECRET,
//       compared in constant time after a length check. The body is read as bytes and signed as received, before any parse.
//   200 { ok: true, ping: true } for ping.
//   415 a content type other than application/json or application/x-www-form-urlencoded (a payload= field: GitHub's
//       default when the Owner leaves the type as it is). 400 no X-GitHub-Delivery, or a payload that is not a JSON object.
//   200 { ok: true, duplicate: true } a delivery id already in a_github_events: nothing else happens.
//   200 { ok: true, ignored: true } recorded, nothing to do: a push to any branch but main (review and review-build
//       included), a pull_request action that changes nothing on the board, a deployment_status still in progress, a
//       deployment_status whose deployment.ref is review-build or refs/heads/review-build, and any other event.
//   202 { ok: true, queued: true } recorded; the work runs after the reply (afterReply):
//       pull_request opened, reopened, synchronize, closed, edited, ready_for_review: maybeBuild, which reads the pull
//         requests from GitHub itself, so a late or repeated payload never decides anything.
//       push to refs/heads/main: maybeBuild with MAIN_PUSHED, so main's new head is built even when no PR changed.
//       deployment_status success or failure (or error): for the commit last published to review, confirmBuild with Vercel's
//         word and its log link, then maybeBuild, which picks up a rerun asked for meanwhile; for any other commit (a PR
//         head's preview, either way) it is maybeBuild, which refreshes that PR's card.
//   503 before the migration that adds a_github_events.
// An error in the work is logged (env.log, else console.error) with every secret taken out, never answered: the reply
// has gone.
//
// The review-build job, daily (registered here, as other modules register theirs; jobs.ts cannot import the build, as
// the build imports modules that import jobs.ts). On only when GITHUB_TOKEN is set:
//   1. checkPublished (review-build.ts): while the last build waits for its deploy (status published), its review
//      deployment; success or failure confirms it (confirmBuild), pending or none leaves it;
//   2. maybeBuild(..., 'daily'), always, so a rerun asked for during that deploy runs once it is confirmed;
//   3. drops a_github_events rows over 30 days old, whatever 1 and 2 did.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { registerJob, type Job } from './jobs.ts';
import { checkPublished, confirmBuild, maybeBuild, MAIN_PUSHED } from './review-build.ts';
import { db, guard, json, nowOf, redactSecrets, type Env, type Query } from './shared.ts';

/** GitHub's own cap on a payload. A host may cap lower (a Vercel function takes 4.5 MB). */
export const BODY_MAX = 25 * 1024 * 1024;
export const EVENTS_KEEP_DAYS = 30;
const PR_ACTIONS = ['opened', 'reopened', 'synchronize', 'closed', 'edited', 'ready_for_review', 'converted_to_draft'];
const MAIN = 'refs/heads/main';
const DAY_MS = 86_400_000;

const refuse = (status: number, message: string, headers: Record<string, string> = {}) => json({ ok: false, message }, status, headers);
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && ['42P01', '42703'].includes(String((err as { code?: string }).code));

/**
 * Runs work after the reply has gone: Vercel's waitUntil when the request has one, so the function lives until the work
 * ends; otherwise it waits for the work here. The work must catch its own errors.
 */
export async function afterReply(work: Promise<unknown>): Promise<void> {
  const context = (globalThis as Record<symbol, any>)[Symbol.for('@vercel/request-context')]?.get?.();
  if (typeof context?.waitUntil === 'function') { context.waitUntil(work); return; }
  await work;
}

/** One line in the server log, every secret taken out first. */
export function logLine(env: Env, line: string): void {
  const out = redactSecrets(line.replace(/\s+/g, ' '), { ...process.env, ...env }).slice(0, 1000);
  (typeof env.log === 'function' ? env.log : console.error)(out);
}

/** work, after the reply, with its error logged rather than thrown. */
export function inBackground(env: Env, what: string, work: () => Promise<unknown>): Promise<void> {
  return afterReply(work().catch(err => logLine(env, `analytics: ${what} failed: ${err instanceof Error ? err.message : String(err)}`)));
}

/** "sha256=" + the hex HMAC of the bytes, against the header, in constant time. */
function signed(secret: string, body: Buffer, header: string | null): boolean {
  if (!header) return false;
  const given = Buffer.from(header, 'utf8');
  const want = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`, 'utf8');
  return given.length === want.length && timingSafeEqual(given, want);
}

/** The payload as an object, from JSON or from a form's payload field; else the status and message to refuse with. */
function payloadOf(type: string, text: string): { payload: Record<string, any> } | { status: number; message: string } {
  const kind = type.split(';')[0]!.trim().toLowerCase();
  let raw: string | null;
  if (kind === 'application/json') raw = text;
  else if (kind === 'application/x-www-form-urlencoded') raw = new URLSearchParams(text).get('payload');
  else return { status: 415, message: 'Set the webhook\'s content type to application/json.' };
  if (raw === null) return { status: 400, message: 'The delivery has no payload.' };
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === 'object' && !Array.isArray(v)) return { payload: v };
  } catch { /* refused below */ }
  return { status: 400, message: 'The payload is not JSON.' };
}

type Work = { why: string; run: (q: Query, env: Env) => Promise<unknown> } | null;

async function buildSha(q: Query): Promise<string | null> {
  const r = (await q(`SELECT build_sha FROM a_review_site WHERE id = 1`, []))[0];
  return r?.build_sha === null || r?.build_sha === undefined ? null : String(r.build_sha);
}

/** What a delivery asks for. null: nothing. */
function dispatch(event: string, p: Record<string, any>): Work {
  if (event === 'pull_request') {
    const action = String(p.action ?? '');
    if (!PR_ACTIONS.includes(action)) return null;
    return { why: 'pull_request', run: (q, env) => maybeBuild(q, env, nowOf(env), 'pull_request') };
  }
  if (event === 'push') {
    // Pushes to review and review-build are the build's own; a push to a PR branch arrives as pull_request synchronize.
    if (p.ref !== MAIN) return null;
    return { why: 'push', run: (q, env) => maybeBuild(q, env, nowOf(env), MAIN_PUSHED) };
  }
  if (event === 'deployment_status') {
    const state = String(p.deployment_status?.state ?? '');
    const sha = String(p.deployment?.sha ?? '');
    const failed = state === 'failure' || state === 'error';
    if ((state !== 'success' && !failed) || !sha) return null;
    // review-build ends on the same commit as review, and its deploys are skipped (Ignored Build Step), so its status says
    // nothing about the review site. Vercel may name the ref by branch, by full ref or by sha, so only review-build is refused.
    if (p.deployment?.ref === 'review-build' || p.deployment?.ref === 'refs/heads/review-build') return null;
    const rawLog = p.deployment_status?.target_url || p.deployment_status?.log_url;
    const logUrl = typeof rawLog === 'string' && rawLog ? rawLog : null;
    return {
      why: 'deployment_status',
      run: async (q, env) => {
        if (sha === await buildSha(q)) {
          await confirmBuild(q, env, nowOf(env), sha, failed ? 'failure' : 'success', logUrl);
          return maybeBuild(q, env, nowOf(env), 'deployment');
        }
        // A PR head's preview finished either way: a build refreshes its card (in, or "Its own preview build failed").
        return maybeBuild(q, env, nowOf(env), 'preview');
      }
    };
  }
  return null;
}

async function hook(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return refuse(405, 'Use POST.', { allow: 'POST' });
  const secret = String(env.GITHUB_WEBHOOK_SECRET ?? '').trim();
  if (!secret) return refuse(503, 'GITHUB_WEBHOOK_SECRET is not set, so deliveries cannot be checked. Set it in the site settings.');
  if (Number(request.headers.get('content-length') ?? 0) > BODY_MAX) return refuse(413, 'The delivery is too large.');
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > BODY_MAX) return refuse(413, 'The delivery is too large.');
  if (!signed(secret, body, request.headers.get('x-hub-signature-256'))) return refuse(401, 'The delivery is not signed with this site\'s GITHUB_WEBHOOK_SECRET.');

  const event = String(request.headers.get('x-github-event') ?? '').trim();
  if (event === 'ping') return json({ ok: true, ping: true });
  const parsed = payloadOf(request.headers.get('content-type') ?? '', body.toString('utf8'));
  if ('status' in parsed) return refuse(parsed.status, parsed.message);
  const delivery = String(request.headers.get('x-github-delivery') ?? '').trim();
  if (!delivery || delivery.length > 200) return refuse(400, 'The delivery has no X-GitHub-Delivery id.');

  const q = db(env);
  const fresh = await q(
    `INSERT INTO a_github_events (delivery, event, received_at) VALUES ($1::text, $2::text, $3::timestamptz)
     ON CONFLICT (delivery) DO NOTHING RETURNING delivery`, [delivery, event.slice(0, 100), nowOf(env).toISOString()]);
  if (!fresh.length) return json({ ok: true, duplicate: true });

  const work = dispatch(event, parsed.payload);
  if (!work) return json({ ok: true, ignored: true });
  await inBackground(env, `the GitHub webhook work for ${work.why}`, () => work.run(q, env));
  return json({ ok: true, queued: true }, 202);
}

/** POST /admin/api/github: the repository webhook (see the top of this file). */
export async function githubHook(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    try {
      return await hook(request, env);
    } catch (err) {
      if (NOT_MIGRATED(err)) return refuse(503, 'The review board needs the database migration. Run it (INSTALL.md step 3).');
      throw err;
    }
  });
}

/** The daily review-build job (see the top of this file). */
export const reviewBuildJob: Job = {
  id: 'review-build',
  every: 'daily',
  enabled: env => !!String(env.GITHUB_TOKEN ?? '').trim(),
  async run({ q, env }) {
    const notes: string[] = [];
    try {
      const seen = await checkPublished(q, env, nowOf(env));
      if (seen) notes.push(seen);
      const built = await maybeBuild(q, env, nowOf(env), 'daily');
      notes.push(built.note);
    } finally {
      await q(`DELETE FROM a_github_events WHERE received_at < $1::timestamptz`, [new Date(nowOf(env).getTime() - EVENTS_KEEP_DAYS * DAY_MS).toISOString()]);
    }
    return { more: false, note: notes.join(' ') };
  }
};
registerJob(reviewBuildJob);

export default githubHook;
