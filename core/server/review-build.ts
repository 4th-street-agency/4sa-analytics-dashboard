// The review site builds itself (spec 2026-12-01-review-board-design.md, sections 3 to 5). Through GitHub's API, the
// dashboard merges the chosen pull request heads onto refs/heads/review-build, writes the gate into vercel.json as a last
// commit, publishes that commit to refs/heads/review, then confirms Vercel's deploy and probes the gate.
//   refreshPrs       reads open and recently closed same-repo PRs and their files, and stores them (syncPrs).
//   maybeBuild       builds when what it would build changed, no sooner than 2 minutes after the last start.
//   runBuild         the build itself, under a 15 minute lease, each step recorded so a run cut short resumes.
//   confirmBuild     Vercel's word on the published commit; on success the probe, then the build is current and the key moves on.
//   probeReviewSite  the three gate checks against ANALYTICS_REVIEW_URL, redirects not followed.
// The one review site row (a_review_site, id 1) holds the build's state:
//   build_prs    the (PR, head) set the latest build was asked to include, oldest PR first, each with built: true once
//                merged into review-build, false when it clashed. It is what "something changed" is measured against.
//   build_step   the last step done: pick, reset, merge, gate, publish.
//   build_sha    the commit last published to review.
//   status       building, published (waiting for Vercel), current, stopped (nothing published, see status_note), error,
//                token, deploy_failed or probe_failed.
//   sha, built_at, deployed   the last build confirmed live (what the page map's status line reads).
// Only refs/heads/review and refs/heads/review-build are ever written, and github.ts refuses any other.
import { randomBytes, randomUUID } from 'node:crypto';
import { gh, GitHubError, TOKEN_REJECTED, type GitHub, type Pr } from './github.ts';
import { KEY_COOKIE, reviewKey } from './review-key.ts';
import { pagesOf, RULES, type PagesResult } from './review-pages.ts';
import { setReasons, syncPrs, SHIPPED_DAYS, type PrSnapshot } from './review-queue.ts';
import { gateVercelJson } from './review-vercel.ts';
import { ConfigError, type Env, type Query, type Row } from './shared.ts';

// Board sentences, verbatim from the plan's Global Constraints.
export const PREVIEW_PENDING = 'Its preview is still building';
export const PREVIEW_FAILED = 'Its own preview build failed';
export const NEWER_BUILDING = 'A newer version is building';
export const WORKFLOWS = 'Changes GitHub workflows, so it is not built here';
export const DEPLOY_FAILED = 'The review site did not build with these pages together';
export const REVIEW_MOVED = 'The review branch moved during the build; it will run again.';
export const ROLLED_BACK = 'The review site was rolled back to the last good build.';
/** maybeBuild's why for a push to main: main moved, so the review site is rebuilt even when no PR changed. */
export const MAIN_PUSHED = 'main';

export type BuildStatus = 'building' | 'published' | 'current' | 'stopped' | 'error' | 'token' | 'deploy_failed' | 'probe_failed';

const LEASE_MS = 15 * 60000;
const SETTLE_MS = 2 * 60000;
const DAY_MS = 86400000;
const STEPS = ['pick', 'reset', 'merge', 'gate', 'publish'] as const;
type Step = (typeof STEPS)[number];
const stepAt = (s: unknown): number => STEPS.indexOf(s as Step);
/** Statuses after which the same set is tried again: the last try did not get to an answer. */
const RETRY: (string | null)[] = [null, 'building', 'error', 'token'];

interface Entry { pr: number; head: string; built?: boolean }
interface OpenPr { pr: Pr; files: string[]; result: PagesResult }
interface Pick { prs: Entry[]; reasons: Map<number, string | null>; files: Map<number, string[]> }
interface SiteState {
  keyGen: number; leaseUntil: Date | null; rerun: boolean; step: string | null; buildSha: string | null;
  prs: Entry[]; lastStarted: Date | null; status: string | null;
}
export interface BuildResult { ran: boolean; note: string }

const dateOrNull = (v: unknown): Date | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};

function entriesOf(v: unknown): Entry[] {
  let x = v;
  if (typeof x === 'string') { try { x = JSON.parse(x); } catch { return []; } }
  if (!Array.isArray(x)) return [];
  return x.filter(e => e && typeof e === 'object').map(e => {
    const o = e as Record<string, unknown>;
    const out: Entry = { pr: Number(o.pr), head: String(o.head ?? '') };
    if (typeof o.built === 'boolean') out.built = o.built;
    return out;
  }).filter(e => Number.isInteger(e.pr) && e.head !== '');
}

const setKey = (prs: Entry[]): string => prs.map(e => `${e.pr}:${e.head}`).join(',');

async function ensureRow(q: Query): Promise<void> {
  await q(`INSERT INTO a_review_site (id) VALUES (1) ON CONFLICT (id) DO NOTHING`, []);
}

async function readSite(q: Query): Promise<SiteState> {
  const r: Row = (await q(`SELECT key_gen, lease_until, rerun, build_step, build_sha, build_prs, last_started, status FROM a_review_site WHERE id = 1`, []))[0] ?? {};
  return {
    keyGen: Number(r.key_gen ?? 0), leaseUntil: dateOrNull(r.lease_until), rerun: r.rerun === true,
    step: r.build_step === null || r.build_step === undefined ? null : String(r.build_step),
    buildSha: r.build_sha === null || r.build_sha === undefined ? null : String(r.build_sha),
    prs: entriesOf(r.build_prs), lastStarted: dateOrNull(r.last_started),
    status: r.status === null || r.status === undefined ? null : String(r.status)
  };
}

const isTokenError = (err: unknown): boolean => err instanceof GitHubError && err.status === 401;

async function markToken(q: Query): Promise<void> {
  await ensureRow(q);
  await q(`UPDATE a_review_site SET status = 'token', status_note = $1::text WHERE id = 1`, [TOKEN_REJECTED]);
}

/** Open same-repo PRs with their files (oldest first), and snapshots of those plus same-repo PRs closed in the last 14 days. */
async function readPrs(g: GitHub, env: Env, now: Date): Promise<{ open: OpenPr[]; snaps: PrSnapshot[] }> {
  const repo = String(env.GITHUB_REPO);
  const mine = (p: Pr) => p.headRepo === repo;
  const openList = (await g.openPrs()).filter(mine).sort((a, b) => a.number - b.number);
  const closedList = (await g.recentlyClosed(new Date(now.getTime() - SHIPPED_DAYS * DAY_MS).toISOString())).filter(mine);
  const open: OpenPr[] = [];
  const snaps: PrSnapshot[] = [];
  const snap = (p: Pr, state: PrSnapshot['state'], r: PagesResult | null): PrSnapshot => ({
    pr: p.number, title: p.title, url: p.url, author: p.author, draft: p.draft, head: p.head, state, mergedAt: p.mergedAt,
    pages: r?.pages ?? [], siteWide: r?.siteWide ?? false, inSrc: r?.inSrc ?? false, reason: r?.workflows ? WORKFLOWS : null
  });
  for (const p of openList) {
    const files = await g.prFiles(p.number);
    const result = pagesOf(files, RULES);
    open.push({ pr: p, files: files.map(f => f.name), result });
    snaps.push(snap(p, 'open', result));
  }
  for (const p of closedList) {
    if (p.mergedAt) snaps.push(snap(p, 'merged', pagesOf(await g.prFiles(p.number), RULES)));
    else snaps.push(snap(p, 'closed', null));
  }
  return { open, snaps };
}

/** Reads open and recently closed same-repo PRs and their files, and stores them for the board. A rejected token is
 * recorded on the review site row (status token) and thrown. */
export async function refreshPrs(q: Query, env: Env, now: Date): Promise<PrSnapshot[]> {
  const g = gh(env);
  try {
    const { snaps } = await readPrs(g, env, now);
    await syncPrs(q, snaps, now);
    return snaps;
  } catch (err) {
    if (isTokenError(err)) await markToken(q);
    throw err;
  }
}

/** Step 1, pick the PRs: every open same-repo PR with changes under src/ at its newest head with a green preview; a PR
 * whose newest head is still building keeps the head it had in the last build. Stores the PRs and the reasons of the ones
 * left out (a PR that is in the build keeps its reason until the merge step says otherwise). */
async function pickPrs(g: GitHub, env: Env, q: Query, now: Date, last: Entry[]): Promise<Pick> {
  const { open, snaps } = await readPrs(g, env, now);
  await syncPrs(q, snaps, now);
  const prs: Entry[] = [];
  const reasons = new Map<number, string | null>();
  const files = new Map<number, string[]>();
  for (const o of open) {
    const n = o.pr.number;
    files.set(n, o.files);
    if (o.result.workflows) { reasons.set(n, WORKFLOWS); continue; }
    if (!o.result.inSrc) continue;
    const preview = await g.previewState(o.pr.head);
    if (preview === 'success') { prs.push({ pr: n, head: o.pr.head }); continue; }
    if (preview === 'failure') { reasons.set(n, PREVIEW_FAILED); continue; }
    const before = last.find(e => e.pr === n && e.built !== false);
    if (before) {
      prs.push({ pr: n, head: before.head });
      if (before.head !== o.pr.head) reasons.set(n, NEWER_BUILDING);
    } else reasons.set(n, PREVIEW_PENDING);
  }
  await setReasons(q, reasons, new Map(), now);
  return { prs, reasons, files };
}

/** The clash sentence: the earliest PR already merged into this build that touched one of the same files, else main. */
function clashOf(e: Entry, entries: Entry[], files: Map<number, string[]>): string {
  const mine = files.get(e.pr) ?? [];
  for (const other of entries) {
    if (other === e) break;
    if (other.built !== true) continue;
    const theirs = new Set(files.get(other.pr) ?? []);
    const file = mine.find(f => theirs.has(f));
    if (file) return `Clashes with #${other.pr} in ${file}`;
  }
  return 'Clashes with main';
}

/** True when the gated vercel.json carries the redirect (or route) with both keys and the noindex header. */
function gateIsIn(text: string, keys: [string, string]): boolean {
  let doc: any;
  try { doc = JSON.parse(text); } catch { return false; }
  const both = (missing: unknown) => Array.isArray(missing)
    && keys.every(k => missing.some((m: any) => m?.type === 'cookie' && m?.key === KEY_COOKIE && m?.value?.eq === k));
  if (Array.isArray(doc?.routes)) {
    return doc.routes.some((r: any) => r?.status === 307 && both(r?.missing))
      && doc.routes.some((r: any) => r?.headers?.['x-robots-tag'] === 'noindex, nofollow');
  }
  return Array.isArray(doc?.redirects) && both(doc.redirects[0]?.missing) && doc.redirects[0]?.permanent === false
    && Array.isArray(doc?.headers) && doc.headers.some((h: any) => Array.isArray(h?.headers) && h.headers.some((x: any) => x?.key === 'x-robots-tag' && x?.value === 'noindex, nofollow'));
}

/** The build under the lease. `given` is a pick made just before (by maybeBuild); without one the run picks for itself. */
async function build(q: Query, env: Env, now: Date, g: GitHub, given: Pick | null): Promise<BuildResult> {
  await ensureRow(q);
  const holder = randomUUID();
  const at = now.toISOString();
  const got = await q(
    `UPDATE a_review_site s SET lease_holder = $1::text, lease_until = $2::timestamptz, last_started = $3::timestamptz, rerun = false
     FROM (SELECT rerun AS was FROM a_review_site WHERE id = 1) o
     WHERE s.id = 1 AND (s.lease_until IS NULL OR s.lease_until < $3::timestamptz) RETURNING o.was`,
    [holder, new Date(now.getTime() + LEASE_MS).toISOString(), at]);
  if (!got.length) {
    await q(`UPDATE a_review_site SET rerun = true WHERE id = 1`, []);
    return { ran: false, note: 'A build is running; this change is built when it ends.' };
  }
  const mark = (fields: string, params: unknown[] = []) =>
    q(`UPDATE a_review_site SET ${fields} WHERE id = 1 AND lease_holder = $1::text`, [holder, ...params]);
  const stop = async (status: BuildStatus, note: string): Promise<BuildResult> => {
    await mark(`status = $2::text, status_note = $3::text`, [status, note]);
    return { ran: true, note };
  };
  try {
    const site = await readSite(q);
    const reviewAtStart = await g.refSha('review');
    const pick = given ?? await pickPrs(g, env, q, now, site.prs);
    const resume = site.status === 'building' && stepAt(site.step) >= stepAt('reset') && stepAt(site.step) <= stepAt('gate')
      && setKey(site.prs) === setKey(pick.prs);
    const entries: Entry[] = resume ? site.prs : pick.prs.map(e => ({ pr: e.pr, head: e.head }));
    const done = resume ? stepAt(site.step) : stepAt('pick');
    if (resume && got[0]!.was === true) await mark(`rerun = true`);
    if (!resume) await mark(`status = 'building', status_note = NULL, build_step = 'pick', build_prs = $2::jsonb`, [JSON.stringify(entries)]);

    // Step 2, reset review-build to main's head.
    if (done < stepAt('reset')) {
      const main = await g.refSha('main');
      if (!main) return await stop('stopped', 'The main branch was not found on GitHub.');
      await g.setRef('review-build', main);
      await mark(`build_step = 'reset'`);
    }

    // Step 3, merge each PR head, oldest first. A conflict leaves that PR out as a clash. Progress is kept per PR.
    if (done < stepAt('gate')) {
      const clashes = new Map<number, string | null>();
      for (const e of entries) {
        if (e.built !== undefined) continue;
        const r = await g.merge('review-build', e.head, `Review build: #${e.pr} at ${e.head.slice(0, 7)}`);
        e.built = r.ok;
        if (r.ok) { if (!pick.reasons.has(e.pr)) clashes.set(e.pr, null); }
        else clashes.set(e.pr, clashOf(e, entries, pick.files));
        await mark(`build_step = 'merge', build_prs = $2::jsonb`, [JSON.stringify(entries)]);
      }
      await setReasons(q, clashes, new Map(), now);
    }

    // Step 4, the gate: vercel.json as it stands after the merges, plus the gate, as the last commit.
    let gateSha: string | null;
    if (done < stepAt('gate')) {
      const config = await g.hasConfigFile('review-build', ['vercel.ts', 'vercel.js']);
      if (config) return await stop('stopped', `The site has ${config}, so the review gate cannot be added to vercel.json.`);
      const file = await g.readFile('vercel.json', 'review-build');
      const keys: [string, string] = [reviewKey(env, site.keyGen), reviewKey(env, site.keyGen + 1)];
      const gated = gateVercelJson(file ? file.text : null, keys);
      if (!gated.ok) return await stop('stopped', gated.reason);
      if (!gateIsIn(gated.text, keys)) return await stop('stopped', 'The review gate was not found in vercel.json after it was written.');
      gateSha = await g.writeFile('vercel.json', 'review-build', gated.text, file ? file.sha : null, 'Review build: gate');
      await mark(`build_step = 'gate'`);
    } else gateSha = await g.refSha('review-build');
    if (!gateSha) return await stop('stopped', 'The review build commit was not found on GitHub.');

    // Step 5, publish: review moves only when it still holds the value read at the start.
    if ((await g.refSha('review')) !== reviewAtStart) {
      await mark(`rerun = true`);
      return await stop('stopped', REVIEW_MOVED);
    }
    await g.setRef('review', gateSha);
    await mark(`build_step = 'publish', build_sha = $2::text, status = 'published', status_note = NULL`, [gateSha]);
    return { ran: true, note: 'Published to the review branch; waiting for its deploy.' };
  } catch (err) {
    if (isTokenError(err)) return await stop('token', TOKEN_REJECTED);
    return await stop('error', err instanceof GitHubError ? err.message : `The build stopped: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await q(`UPDATE a_review_site SET lease_holder = NULL, lease_until = NULL WHERE id = 1 AND lease_holder = $1::text`, [holder]);
  }
}

const github = (env: Env): GitHub | string => {
  try { return gh(env); } catch (err) { if (err instanceof ConfigError) return err.message; throw err; }
};

/** Steps 1 to 5 under the lease, whatever changed. A run that finds the lease held sets rerun and returns. */
export async function runBuild(q: Query, env: Env, now: Date, why: string): Promise<BuildResult> {
  void why;
  const g = github(env);
  if (typeof g === 'string') return { ran: false, note: g };
  return build(q, env, now, g, null);
}

/** Builds only when what it would build changed (the (PR, head) set, a push to main, rerun, or a last try that did not
 * finish), and no sooner than 2 minutes after the last build started; a change that has to wait sets rerun, so the next
 * trigger builds it. While a lease is held it only sets rerun. It refreshes the board's PRs itself. */
export async function maybeBuild(q: Query, env: Env, now: Date, why: string): Promise<BuildResult> {
  const g = github(env);
  if (typeof g === 'string') return { ran: false, note: g };
  await ensureRow(q);
  const site = await readSite(q);
  if (site.leaseUntil && site.leaseUntil.getTime() >= now.getTime()) {
    await q(`UPDATE a_review_site SET rerun = true WHERE id = 1`, []);
    return { ran: false, note: 'A build is running; this change is built when it ends.' };
  }
  let pick: Pick;
  try {
    pick = await pickPrs(g, env, q, now, site.prs);
  } catch (err) {
    if (isTokenError(err)) { await markToken(q); return { ran: false, note: TOKEN_REJECTED }; }
    throw err;
  }
  const changed = setKey(pick.prs) !== setKey(site.prs) || site.rerun || why === MAIN_PUSHED || RETRY.includes(site.status);
  if (!changed) return { ran: false, note: 'Nothing changed since the last build.' };
  if (site.lastStarted && now.getTime() - site.lastStarted.getTime() < SETTLE_MS) {
    await q(`UPDATE a_review_site SET rerun = true WHERE id = 1`, []);
    return { ran: false, note: 'The last build started under 2 minutes ago; this change is built at the next trigger.' };
  }
  return build(q, env, now, g, pick);
}

const isRedirect = (s: number): boolean => s >= 300 && s < 400;

/** The three gate checks on one page of the review site, redirects not followed: no cookie and a wrong key must answer 307
 * to /admin/ on the review site's own origin with a next that starts with /, and the next key must not be sent to /admin/
 * and must carry x-robots-tag: noindex, nofollow. The Location is parsed, not compared as text, because Vercel compiles
 * the gate's /admin/?next=/:path to /admin/?next=%2F<path>: query values are percent encoded. Both forms pass. */
export async function probeReviewSite(env: Env, path: string, keys: { wrong: string; next: string }): Promise<{ ok: boolean; note: string | null }> {
  const base = env.ANALYTICS_REVIEW_URL;
  if (!base) return { ok: false, note: 'ANALYTICS_REVIEW_URL is not set.' };
  let url: URL;
  try { url = new URL(path, base); } catch { return { ok: false, note: 'ANALYTICS_REVIEW_URL is not a web address.' }; }
  const doFetch: typeof fetch = env.fetch ?? fetch;
  const open = async (key: string | null) => {
    const res = await doFetch(url.href, { method: 'GET', redirect: 'manual', headers: key === null ? {} : { cookie: `${KEY_COOKIE}=${key}` } });
    const location = res.headers.get('location');
    let target: URL | null = null;
    if (location) { try { target = new URL(location, url); } catch { target = null; } }
    const robots = (res.headers.get('x-robots-tag') ?? '').toLowerCase();
    // The body is not read; it is let go without waiting, since a cancel can wait on a reader that never comes.
    res.body?.cancel().catch(() => {});
    const onSite = target !== null && target.origin === url.origin;
    return {
      status: res.status,
      toSignIn: res.status === 307 && onSite && target!.pathname === '/admin/' && (target!.searchParams.get('next') ?? '').startsWith('/'),
      toAdmin: isRedirect(res.status) && onSite && /^\/admin(\/|$)/.test(target!.pathname),
      noindex: robots.includes('noindex') && robots.includes('nofollow')
    };
  };
  const shown = url.pathname;
  try {
    for (const [label, key] of [['Without a key', null], ['With a wrong key', keys.wrong]] as const) {
      const r = await open(key);
      if (!r.toSignIn) return { ok: false, note: `${label}, ${shown} answered ${r.status} instead of sending the visitor to sign in.` };
    }
    const r = await open(keys.next);
    if (r.toAdmin) return { ok: false, note: `With the current key, ${shown} still sent the visitor to sign in.` };
    if (!r.noindex) return { ok: false, note: `With the current key, ${shown} answered without x-robots-tag: noindex, nofollow.` };
    return { ok: true, note: null };
  } catch (err) {
    return { ok: false, note: `The review site did not answer: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Step 6's fallback when no deployment_status arrives: while the last build waits for its deploy (status published),
 * its commit's Vercel status. Success or failure confirms it (confirmBuild) and returns a note; pending or none, any other
 * status, or no GitHub settings does nothing and returns null. Called by the daily job and by opening the board. */
export async function checkPublished(q: Query, env: Env, now: Date): Promise<string | null> {
  const r = (await q(`SELECT status, build_sha FROM a_review_site WHERE id = 1`, []))[0];
  const sha = r?.build_sha === null || r?.build_sha === undefined ? '' : String(r.build_sha);
  if (r?.status !== 'published' || !sha) return null;
  const g = github(env);
  if (typeof g === 'string') return null;
  const state = await g.previewState(sha);
  if (state !== 'success' && state !== 'failure') return null;
  await confirmBuild(q, env, now, sha, state, null);
  return `The review build's deploy: ${state}.`;
}

/** Step 6. Vercel's word on a commit; only the commit last published, while it waits, counts. Failure keeps the last good
 * build and says so with the log link. Success runs the probe on the first page of the first built PR (else /): a pass
 * makes the build current, moves key_gen from n to n + 1 (compare and set on n), and records each built PR's head; a
 * PR left out of this build loses the head it had in the last one. A fail is probe_failed, and review moves back to the
 * last good build (a_review_site.sha) when there is one, so the deploy that failed the check does not stay live. */
export async function confirmBuild(q: Query, env: Env, now: Date, sha: string, state: 'success' | 'failure', logUrl: string | null): Promise<void> {
  await ensureRow(q);
  const site = await readSite(q);
  if (!sha || site.buildSha !== sha || site.status !== 'published') return;
  const waiting = `id = 1 AND build_sha = $1::text AND status = 'published'`;
  if (state === 'failure') {
    let link: string | null = null;
    if (logUrl) { try { if (new URL(logUrl).protocol === 'https:') link = logUrl; } catch { link = null; } }
    await q(`UPDATE a_review_site SET status = 'deploy_failed', status_note = $2::text WHERE ${waiting}`,
      [sha, `${DEPLOY_FAILED}.${link ? ` Vercel log: ${link}` : ''}`]);
    return;
  }
  const n = site.keyGen;
  const built = site.prs.filter(e => e.built === true);
  let path = '/';
  if (built.length) {
    const r = (await q(`SELECT path FROM a_review_queue WHERE pr = $1::int AND path <> '' AND state NOT IN ('shipped', 'removed') ORDER BY seq LIMIT 1`, [built[0]!.pr]))[0];
    if (r) path = String(r.path);
  }
  const probe = await probeReviewSite(env, path, { wrong: randomBytes(32).toString('base64url'), next: reviewKey(env, n + 1) });
  if (!probe.ok) {
    // The deploy that failed its gate check is live on the review address, so review goes back to the last good build
    // (sha, the last build confirmed current) when there is one. Only the call that moved the row to probe_failed does it.
    const note = `The review site failed its gate check. ${probe.note}`;
    const failed = await q(`UPDATE a_review_site SET status = 'probe_failed', status_note = $2::text WHERE ${waiting} RETURNING sha`, [sha, note]);
    const lastGood = failed[0]?.sha === null || failed[0]?.sha === undefined ? '' : String(failed[0].sha);
    if (!lastGood || lastGood === sha) return;
    const g = github(env);
    let after: string;
    try {
      if (typeof g === 'string') throw new Error(g);
      await g.setRef('review', lastGood);
      after = ROLLED_BACK;
    } catch (err) {
      after = `Moving the review site back to the last good build failed: ${err instanceof Error ? err.message : String(err)}`;
    }
    await q(`UPDATE a_review_site SET status_note = $2::text WHERE id = 1 AND build_sha = $1::text AND status = 'probe_failed'`, [sha, `${note} ${after}`]);
    return;
  }
  const at = now.toISOString();
  const moved = await q(
    `UPDATE a_review_site SET key_gen = $2::int + 1, status = 'current', status_note = NULL, sha = $1::text, built_at = $3::timestamptz,
       deployed = true, note = NULL, branches = '[]'::jsonb
     WHERE ${waiting} AND key_gen = $2::int RETURNING id`, [sha, n, at]);
  if (!moved.length) return;
  await setReasons(q, new Map(), new Map(built.map(e => [e.pr, e.head])), now);
  // setReasons cannot clear a head, so a PR that was in the last build and is not in this one is cleared here.
  await q(`UPDATE a_review_queue SET built_head = NULL, updated_at = $2::timestamptz
           WHERE pr IS NOT NULL AND built_head IS NOT NULL AND NOT (pr = ANY($1::int[])) AND state NOT IN ('shipped', 'removed')`,
    [built.map(e => e.pr), at]);
}
