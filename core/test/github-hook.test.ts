// The review build's triggers (core/server/github-hook.ts): the GitHub webhook, the daily review-build job and the board
// view, against a fake GitHub, PGlite and a fake review site. Pull requests, files and addresses here are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { afterReply, githubHook } from '../server/github-hook.ts';
import { jobIds, runJobNow } from '../server/jobs.ts';
import { runBuild } from '../server/review-build.ts';
import { reviewRoute } from '../server/review.ts';
import type { Env } from '../server/shared.ts';
import { fakeGitHub, fakePr } from './fake-github.ts';
import { makeEnv, newDb, signIn, SITE, type Clock } from './helpers.ts';

const REVIEW = 'https://review.sample.test';
const HOOK_SECRET = 'hook-secret-value-0123456789';
const T0 = new Date('2026-12-01T12:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60000);
const VERCEL_CONTEXT = Symbol.for('@vercel/request-context');

/** A repo with main at main-1 and a review site that honours the gate last written to review-build. */
async function world(over: Partial<Env> = {}) {
  const { q } = await newDb();
  const g = fakeGitHub({ refs: { main: 'main-1' }, files: { 'main:vercel.json': '{}\n' } });
  const gateKeys = (): string[] => {
    try { return (JSON.parse(g.state.files['review-build:vercel.json'] ?? '{}').redirects?.[0]?.missing ?? []).map((m: any) => m.value.eq); } catch { return []; }
  };
  const fetchAll = (async (input: any, init: any = {}) => {
    const u = new URL(String(input));
    if (u.origin !== REVIEW) return g.fetch(input, init);
    const key = new Headers(init.headers).get('cookie')?.match(/a_review_key=([^;]+)/)?.[1] ?? null;
    if (key && gateKeys().includes(key)) return new Response('page', { status: 200, headers: { 'x-robots-tag': 'noindex, nofollow' } });
    // As real Vercel answers: the gate's destination /admin/?next=/:path is compiled to /admin/?next=%2F$1, so the
    // first slash of next is percent encoded (checked with @vercel/routing-utils 6.6.0).
    return new Response(null, { status: 307, headers: { location: `/admin/?next=%2F${u.pathname.slice(1)}` } });
  }) as typeof fetch;
  const clock: Clock = { now: new Date(T0) };
  const logs: string[] = [];
  const env: Env = makeEnv(q, {
    GITHUB_REPO: 'o/r', GITHUB_TOKEN: 'tok-secret-value', GITHUB_WEBHOOK_SECRET: HOOK_SECRET, ANALYTICS_REVIEW_URL: REVIEW,
    fetch: fetchAll, log: (m: string) => { logs.push(m); }, ...over
  }, clock);
  const pr = (n: number, preview: 'success' | 'pending' | 'failure' | null = 'success', extra: Partial<ReturnType<typeof fakePr>> = {}) => {
    const p = fakePr({ number: n, ...extra });
    g.state.prs.push(p);
    g.state.prFiles[n] = [{ name: `src/pages/p${n}.astro`, status: 'modified' }];
    if (preview) g.state.statuses[p.head] = [{ context: 'Vercel', state: preview }];
    return p;
  };
  const row = async () => (await q(`SELECT * FROM a_review_site WHERE id = 1`))[0] ?? {};
  const prsOf = async () => {
    const v = (await row()).build_prs;
    return ((typeof v === 'string' ? JSON.parse(v) : v) ?? []) as { pr: number; head: string; built?: boolean }[];
  };
  return { q, g, env, clock, logs, pr, row, prsOf };
}

let deliveries = 0;
/** A webhook delivery, signed with `secret` unless `sig` is given; JSON unless `form`. */
function delivery(event: string, payload: unknown, opts: { secret?: string; sig?: string | null; id?: string; form?: boolean; method?: string; headers?: Record<string, string> } = {}): Request {
  const json = JSON.stringify(payload);
  const body = opts.form ? `payload=${encodeURIComponent(json)}` : json;
  const sig = opts.sig === undefined ? `sha256=${createHmac('sha256', opts.secret ?? HOOK_SECRET).update(body).digest('hex')}` : opts.sig;
  const headers: Record<string, string> = {
    'content-type': opts.form ? 'application/x-www-form-urlencoded' : 'application/json',
    'x-github-event': event,
    'x-github-delivery': opts.id ?? `delivery-${++deliveries}`,
    'user-agent': 'GitHub-Hookshot/abc123',
    ...opts.headers
  };
  if (sig !== null) headers['x-hub-signature-256'] = sig;
  return new Request(`${SITE}/admin/api/github`, { method: opts.method ?? 'POST', headers, body: opts.method === 'GET' ? undefined : body });
}

const send = async (env: Env, req: Request) => {
  const res = await githubHook(req, env);
  return { status: res.status, body: await res.json().catch(() => null) as any };
};
const prEvent = (n: number, action = 'synchronize', head = `sha-${n}`) => ({ action, number: n, pull_request: { number: n, head: { sha: head, repo: { full_name: 'o/r' } }, state: 'open' } });
const events = async (q: Awaited<ReturnType<typeof world>>['q']) => (await q(`SELECT delivery, event FROM a_github_events ORDER BY delivery`)).map(r => [r.delivery, r.event]);

// ---- The signature and the answers before any work ----

test('a missing or bad signature is 401 and nothing is recorded or called', async () => {
  const w = await world();
  w.pr(1);
  for (const sig of [null, '', 'sha256=', 'sha1=abc', `sha256=${'0'.repeat(64)}`, `sha256=${createHmac('sha256', HOOK_SECRET).update('other body').digest('hex')}`]) {
    const r = await send(w.env, delivery('pull_request', prEvent(1), { sig }));
    assert.equal(r.status, 401, String(sig));
  }
  const wrongKey = await send(w.env, delivery('pull_request', prEvent(1), { secret: 'not-the-secret-value' }));
  assert.equal(wrongKey.status, 401, 'signed with another secret');
  const extra = createHmac('sha256', HOOK_SECRET).update(JSON.stringify(prEvent(1))).digest('hex');
  assert.equal((await send(w.env, delivery('pull_request', prEvent(1), { sig: `sha256=${extra}00` }))).status, 401, 'a longer value is refused');
  assert.equal((await send(w.env, delivery('pull_request', prEvent(1), { sig: `sha256=${extra.toUpperCase()}` }))).status, 401, 'compared as GitHub writes it');
  assert.deepEqual(await events(w.q), []);
  assert.equal(w.g.calls.length, 0, 'GitHub is never called');
});

test('the secret unset is 503, before the body is read', async () => {
  for (const unset of [undefined, '', '   ']) {
    const w = await world({ GITHUB_WEBHOOK_SECRET: unset });
    const r = await send(w.env, delivery('pull_request', prEvent(1)));
    assert.equal(r.status, 503, JSON.stringify(unset));
    assert.match(r.body.message, /GITHUB_WEBHOOK_SECRET/);
    assert.ok(!JSON.stringify(r.body).includes(HOOK_SECRET));
  }
});

test('only POST is accepted', async () => {
  const w = await world();
  const res = await githubHook(new Request(`${SITE}/admin/api/github`), w.env);
  assert.deepEqual([res.status, res.headers.get('allow')], [405, 'POST']);
});

test('ping answers 200', async () => {
  const w = await world();
  const r = await send(w.env, delivery('ping', { zen: 'Keep it logically awesome.', hook_id: 1 }));
  assert.deepEqual([r.status, r.body.ok], [200, true]);
  assert.equal(w.g.calls.length, 0);
});

test('a signed delivery that is not JSON, or of another content type, is refused', async () => {
  const w = await world();
  const raw = (body: string, type: string) => new Request(`${SITE}/admin/api/github`, { method: 'POST', body, headers: {
    'content-type': type, 'x-github-event': 'push', 'x-github-delivery': `d-${++deliveries}`,
    'x-hub-signature-256': `sha256=${createHmac('sha256', HOOK_SECRET).update(body).digest('hex')}` } });
  assert.equal((await githubHook(raw('{not json', 'application/json'), w.env)).status, 400);
  assert.equal((await githubHook(raw('payload=%7Bnot', 'application/x-www-form-urlencoded'), w.env)).status, 400);
  assert.equal((await githubHook(raw('nothing=here', 'application/x-www-form-urlencoded'), w.env)).status, 400);
  assert.equal((await githubHook(raw('{}', 'text/plain'), w.env)).status, 415);
  const noId = delivery('push', { ref: 'refs/heads/main' }, { headers: { 'x-github-delivery': '' } });
  assert.equal((await githubHook(noId, w.env)).status, 400, 'a delivery id is needed');
  assert.deepEqual(await events(w.q), []);
});

// ---- Dispatch ----

test('a signed pull_request is 202, is recorded, and builds after the reply', async () => {
  const w = await world();
  w.pr(1);
  const r = await send(w.env, delivery('pull_request', prEvent(1, 'opened'), { id: 'd-open' }));
  assert.deepEqual([r.status, r.body.ok], [202, true]);
  assert.deepEqual(await events(w.q), [['d-open', 'pull_request']]);
  assert.deepEqual((await w.prsOf()).map(e => [e.pr, e.head]), [[1, 'sha-1']]);
  assert.equal(w.g.state.refs.review, (await w.row()).build_sha, 'published to review');
});

test('the form encoded payload GitHub sends by default works too, signed over the raw body', async () => {
  const w = await world();
  w.pr(1);
  const r = await send(w.env, delivery('pull_request', prEvent(1, 'opened'), { form: true }));
  assert.equal(r.status, 202);
  assert.deepEqual((await w.prsOf()).map(e => e.pr), [1]);
});

test('a delivery seen before answers 200 duplicate and does nothing', async () => {
  const w = await world();
  w.pr(1);
  assert.equal((await send(w.env, delivery('pull_request', prEvent(1, 'opened'), { id: 'd-1' }))).status, 202);
  const calls = w.g.calls.length;
  w.clock.now = at(10);
  w.pr(2);
  const again = await send(w.env, delivery('pull_request', prEvent(1, 'opened'), { id: 'd-1' }));
  assert.deepEqual([again.status, again.body], [200, { ok: true, duplicate: true }]);
  assert.equal(w.g.calls.length, calls, 'no GitHub call');
  assert.deepEqual((await w.prsOf()).map(e => e.pr), [1], 'no build');
});

test('state comes from a fresh read of the PR, never from the payload: a late push event for a closed PR builds nothing of it', async () => {
  const w = await world();
  w.pr(1, 'success', { state: 'closed' });
  w.pr(2);
  const r = await send(w.env, delivery('pull_request', prEvent(1, 'synchronize', 'sha-late')));
  assert.equal(r.status, 202);
  assert.deepEqual((await w.prsOf()).map(e => [e.pr, e.head]), [[2, 'sha-2']]);
  assert.ok(!w.g.calls.some(c => c.path === '/merges' && (c.body.head === 'sha-1' || c.body.head === 'sha-late')));
});

test('pull_request actions that change nothing the board shows are ignored', async () => {
  const w = await world();
  w.pr(1);
  const r = await send(w.env, delivery('pull_request', prEvent(1, 'labeled')));
  assert.equal(r.status, 200);
  assert.equal(r.body.ignored, true);
  assert.equal(w.g.calls.length, 0);
});

test('pushes to the review branches are ignored', async () => {
  const w = await world();
  w.pr(1);
  for (const ref of ['refs/heads/review', 'refs/heads/review-build']) {
    const r = await send(w.env, delivery('push', { ref, after: 'gate-1' }));
    assert.deepEqual([r.status, r.body.ignored], [200, true], ref);
  }
  assert.equal(w.g.calls.length, 0, 'no GitHub call, no build');
  assert.equal((await w.row()).build_sha ?? null, null);
});

test('a push to main rebuilds even when no PR changed', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  w.clock.now = at(1);
  await send(w.env, delivery('deployment_status', { deployment_status: { state: 'success' }, deployment: { sha: String((await w.row()).build_sha) } }));
  assert.equal((await w.row()).status, 'current');
  const before = w.g.state.refWrites.length;
  w.clock.now = at(1.5);
  w.g.state.refs.main = 'main-2';
  const r = await send(w.env, delivery('push', { ref: 'refs/heads/main', after: 'main-2' }));
  assert.equal(r.status, 202);
  assert.ok(w.g.state.refWrites.length > before, 'a new build ran at once, with no settle time');
  assert.ok(w.g.state.refWrites.some(x => x.branch === 'review-build' && x.sha === 'main-2'), 'from main\'s new head');
});

test('a push to main while the last build waits for its deploy is built when the deployment_status confirms it', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  const before = w.g.state.refWrites.length;
  w.clock.now = at(1);
  w.g.state.refs.main = 'main-2';
  assert.equal((await send(w.env, delivery('push', { ref: 'refs/heads/main', after: 'main-2' }))).status, 202);
  assert.equal(w.g.state.refWrites.length, before, 'the deploy in flight is not overtaken');
  assert.equal((await w.row()).rerun, true);
  w.clock.now = at(2);
  assert.equal((await send(w.env, delivery('deployment_status', { deployment_status: { state: 'failure' }, deployment: { sha } }))).status, 202);
  assert.ok(w.g.state.refWrites.some(x => x.branch === 'review-build' && x.sha === 'main-2'), 'the rerun ran right after the confirmation');
  const row = await w.row();
  assert.deepEqual([row.status, row.rerun], ['published', false]);
});

test('a deployment_status for refs/heads/review-build is ignored too', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  w.clock.now = at(3);
  const calls = w.g.calls.length;
  const r = await send(w.env, delivery('deployment_status', { deployment_status: { state: 'failure' }, deployment: { sha, ref: 'refs/heads/review-build' } }));
  assert.deepEqual([r.status, r.body.ignored], [200, true]);
  assert.deepEqual([(await w.row()).status, (await w.row()).key_gen], ['published', 0]);
  assert.equal(w.g.calls.length, calls);
});

test('a push to another branch is ignored (its pull_request event triggers the build)', async () => {
  const w = await world();
  w.pr(1);
  const r = await send(w.env, delivery('push', { ref: 'refs/heads/feature-x', after: 'abc' }));
  assert.deepEqual([r.status, r.body.ignored], [200, true]);
  assert.equal(w.g.calls.length, 0);
});

const deploy = (sha: string, state: string, urls: { target_url?: string; log_url?: string } = {}) =>
  ({ deployment_status: { state, ...urls }, deployment: { sha } });

test('a deployment_status success for the build sha confirms it, and a pending rerun is picked up', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  w.clock.now = at(3);
  const r = await send(w.env, delivery('deployment_status', deploy(sha, 'success')));
  assert.equal(r.status, 202);
  const row = await w.row();
  assert.deepEqual([row.status, row.key_gen, row.sha], ['current', 1, sha]);
});

test('a deployment_status failure for the build sha keeps the last good build, with the log link', async () => {
  for (const [urls, link] of [[{ target_url: 'https://vercel.example.test/log/1' }, 'https://vercel.example.test/log/1'], [{ log_url: 'https://vercel.example.test/log/2' }, 'https://vercel.example.test/log/2']] as const) {
    for (const state of ['failure', 'error']) {
      const w = await world();
      w.pr(1);
      await runBuild(w.q, w.env, T0, 'test');
      const sha = String((await w.row()).build_sha);
      w.clock.now = at(3);
      assert.equal((await send(w.env, delivery('deployment_status', deploy(sha, state, urls)))).status, 202);
      const row = await w.row();
      assert.equal(row.status, 'deploy_failed', state);
      assert.equal(row.key_gen, 0);
      assert.match(String(row.status_note), /The review site did not build with these pages together/);
      assert.ok(String(row.status_note).includes(link), 'the log link');
    }
  }
});

test('a deployment_status for review-build is ignored, though review holds the same commit; review by name or by sha counts', async () => {
  for (const state of ['success', 'failure', 'error']) {
    const w = await world();
    w.pr(1);
    await runBuild(w.q, w.env, T0, 'test');
    const sha = String((await w.row()).build_sha);
    assert.equal(w.g.state.refs['review-build'], sha, 'review-build and review end on the same commit');
    w.clock.now = at(3);
    const calls = w.g.calls.length;
    const r = await send(w.env, delivery('deployment_status', { ...deploy(sha, state), deployment: { sha, ref: 'review-build' } }));
    assert.deepEqual([r.status, r.body.ignored], [200, true], state);
    assert.deepEqual([(await w.row()).status, (await w.row()).key_gen], ['published', 0], `${state}: nothing is confirmed`);
    assert.equal(w.g.calls.length, calls, 'no GitHub call');
  }
  for (const ref of ['review', 'by-sha']) {
    const w = await world();
    w.pr(1);
    await runBuild(w.q, w.env, T0, 'test');
    const sha = String((await w.row()).build_sha);
    w.clock.now = at(3);
    const r = await send(w.env, delivery('deployment_status', { ...deploy(sha, 'success'), deployment: { sha, ref: ref === 'by-sha' ? sha : ref } }));
    assert.equal(r.status, 202, ref);
    assert.deepEqual([(await w.row()).status, (await w.row()).key_gen], ['current', 1], ref);
  }
});

test('a deployment_status success for a PR head starts a build', async () => {
  const w = await world();
  const p = w.pr(1, 'pending');
  await runBuild(w.q, w.env, T0, 'test');
  assert.deepEqual(await w.prsOf(), []);
  w.clock.now = at(3);
  await send(w.env, delivery('deployment_status', deploy(String((await w.row()).build_sha), 'success')));
  assert.equal((await w.row()).status, 'current');
  w.g.state.statuses[p.head] = [{ context: 'Vercel', state: 'success' }];
  w.clock.now = at(5);
  const r = await send(w.env, delivery('deployment_status', deploy(p.head, 'success')));
  assert.equal(r.status, 202);
  assert.deepEqual((await w.prsOf()).map(e => [e.pr, e.head]), [[1, p.head]]);
});

test('a deployment_status still in progress is ignored; a failed PR head preview refreshes the board', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  const calls = w.g.calls.length;
  w.clock.now = at(5);
  for (const state of ['pending', 'in_progress', 'queued']) {
    const r = await send(w.env, delivery('deployment_status', deploy(sha, state)));
    assert.deepEqual([r.status, r.body.ignored], [200, true], state);
  }
  assert.equal(w.g.calls.length, calls, 'no GitHub call while in progress');
  const other = await send(w.env, delivery('deployment_status', deploy('sha-somewhere', 'failure')));
  assert.equal(other.status, 202);
  assert.ok(w.g.calls.length > calls, 'the PR list is read again');
});

test('other events are recorded and ignored', async () => {
  const w = await world();
  const r = await send(w.env, delivery('issues', { action: 'opened' }));
  assert.deepEqual([r.status, r.body.ignored], [200, true]);
  assert.equal(w.g.calls.length, 0);
});

// ---- After the reply ----

test('afterReply hands the work to Vercel\'s waitUntil when there is one, and the reply does not wait for it', async () => {
  const w = await world();
  w.pr(1);
  const handed: Promise<unknown>[] = [];
  const g = globalThis as Record<symbol, unknown>;
  const saved = g[VERCEL_CONTEXT];
  g[VERCEL_CONTEXT] = { get: () => ({ waitUntil: (p: Promise<unknown>) => { handed.push(p); } }) };
  try {
    const r = await send(w.env, delivery('pull_request', prEvent(1, 'opened')));
    assert.equal(r.status, 202);
    assert.equal(handed.length, 1, 'the work went to waitUntil');
    await handed[0];
    assert.deepEqual((await w.prsOf()).map(e => e.pr), [1], 'and ran');
  } finally {
    if (saved === undefined) delete g[VERCEL_CONTEXT]; else g[VERCEL_CONTEXT] = saved;
  }
  let done = false;
  await afterReply(new Promise(resolve => setTimeout(() => { done = true; resolve(null); }, 5)));
  assert.equal(done, true, 'without Vercel it waits for the work');
});

test('an error in the work is caught and logged without the secrets, and the reply is still 202', async () => {
  const w = await world();
  w.pr(1);
  const env: Env = { ...w.env, fetch: (async () => { throw new Error('socket closed near tok-secret-value and hook-secret-value-0123456789'); }) as typeof fetch };
  const r = await send(env, delivery('pull_request', prEvent(1, 'opened')));
  assert.equal(r.status, 202);
  assert.equal(w.logs.length, 1);
  assert.match(w.logs[0]!, /^analytics: the GitHub webhook work for pull_request failed/);
  assert.ok(!w.logs[0]!.includes('tok-secret-value') && !w.logs[0]!.includes(HOOK_SECRET), w.logs[0]);
});

test('before the migration the webhook answers 503', async () => {
  const w = await world();
  await w.q(`DROP TABLE a_github_events`);
  const r = await send(w.env, delivery('push', { ref: 'refs/heads/main' }));
  assert.equal(r.status, 503);
});

// ---- The daily job ----

test('the review-build job is registered, daily, and on only when GITHUB_TOKEN is set', async () => {
  assert.ok(jobIds().includes('review-build'));
  const w = await world({ GITHUB_TOKEN: undefined });
  const off = await runJobNow(w.q, w.env, new Request(`${SITE}/admin/api/cron`), 'review-build');
  assert.deepEqual([off.ran, off.note], [false, 'Off until its settings are set.']);
});

test('the daily job confirms an unconfirmed build from its review deployment, builds, and drops webhook records over 30 days old', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  w.g.state.deployments[sha] = [{ id: 1, state: 'success', ref: 'review' }];
  w.pr(2);
  await w.q(`INSERT INTO a_github_events (delivery, event, received_at) VALUES ('old', 'push', $1::timestamptz), ('new', 'push', $2::timestamptz)`,
    [new Date(T0.getTime() - 31 * 86400000).toISOString(), new Date(T0.getTime() - 29 * 86400000).toISOString()]);
  w.clock.now = at(10);
  const r = await runJobNow(w.q, w.env, new Request(`${SITE}/admin/api/cron`), 'review-build');
  assert.equal(r.error, null);
  assert.equal(r.ran, true);
  const row = await w.row();
  assert.equal(row.key_gen, 1, 'the build was confirmed');
  assert.deepEqual((await w.prsOf()).map(e => e.pr), [1, 2], 'and the next build ran');
  assert.equal(row.status, 'published');
  assert.deepEqual((await events(w.q)).map(e => e[0]), ['new']);
});

test('the daily job leaves a build whose deploy is still pending, and records a failed deploy', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  w.clock.now = at(10);
  await runJobNow(w.q, w.env, new Request(`${SITE}/admin/api/cron`), 'review-build');
  assert.deepEqual([(await w.row()).status, (await w.row()).key_gen, (await w.row()).rerun], ['published', 0, false], 'no deployment yet: nothing changes, and the poll asks for no rerun');
  w.g.state.deployments[sha] = [{ id: 1, state: 'failure', ref: 'review' }];
  w.clock.now = at(20);
  await runJobNow(w.q, w.env, new Request(`${SITE}/admin/api/cron`), 'review-build');
  assert.equal((await w.row()).status, 'deploy_failed', 'and the same set is not built again inside the backoff');
});

test('the daily job builds a rerun asked for during the deploy once it confirms that deploy', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  w.clock.now = at(1);
  w.pr(2);
  assert.equal((await send(w.env, delivery('pull_request', prEvent(2, 'opened')))).status, 202);
  assert.deepEqual([(await w.row()).rerun, (await w.prsOf()).map(e => e.pr).join()], [true, '1'], 'deferred while the deploy is in flight');
  w.g.state.deployments[sha] = [{ id: 1, state: 'success', ref: 'review' }];
  w.clock.now = at(30);
  await runJobNow(w.q, w.env, new Request(`${SITE}/admin/api/cron`), 'review-build');
  assert.equal((await w.row()).key_gen, 1);
  assert.deepEqual((await w.prsOf()).map(e => e.pr), [1, 2]);
});

// ---- The board view ----

async function board(w: Awaited<ReturnType<typeof world>>) {
  const cookie = await signIn(w.env);
  const res = await reviewRoute(new Request(`${SITE}/admin/api/review?action=board`, { headers: { cookie } }), w.env);
  return { status: res.status, body: await res.json() as any };
}

test('opening the board with no build yet starts one after the reply', async () => {
  const w = await world();
  w.pr(1);
  const r = await board(w);
  assert.deepEqual([r.status, r.body.ok, Array.isArray(r.body.cards)], [200, true, true]);
  assert.deepEqual((await w.prsOf()).map(e => e.pr), [1], 'built');
});

test('opening the board inside 10 minutes of the last build start does nothing', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  // Confirmed, so only the 10 minute rule is in play (a build waiting for its deploy is checked after 2 minutes).
  await w.q(`UPDATE a_review_site SET status = 'current' WHERE id = 1`);
  w.pr(2);
  const calls = w.g.calls.length;
  w.clock.now = at(9);
  assert.equal((await board(w)).status, 200);
  assert.equal(w.g.calls.length, calls, 'no GitHub call');
  w.clock.now = at(11);
  await board(w);
  assert.deepEqual((await w.prsOf()).map(e => e.pr), [1, 2], 'over 10 minutes: built');
});

test('opening the board confirms a build waiting for its deploy once its last start is over 2 minutes old', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  w.g.state.deployments[sha] = [{ id: 1, state: 'success', ref: 'review' }];
  const calls = w.g.calls.length;
  w.clock.now = at(2);
  await board(w);
  assert.equal(w.g.calls.length, calls, 'at 2 minutes: no GitHub call');
  assert.equal((await w.row()).status, 'published');
  w.g.state.deployments[sha] = [{ id: 1, state: 'in_progress', ref: 'review' }];
  w.clock.now = at(3);
  await board(w);
  assert.equal((await w.row()).status, 'published', 'still building: nothing changes');
  w.g.state.deployments[sha] = [{ id: 1, state: 'success', ref: 'review' }];
  const writes = w.g.state.refWrites.length;
  w.clock.now = at(4);
  await board(w);
  const row = await w.row();
  assert.deepEqual([row.status, row.key_gen, row.sha], ['current', 1, sha], 'confirmed from its review deployment');
  assert.equal(w.g.state.refWrites.length, writes, 'nothing changed, so no build runs');
});

test('opening the board confirms a deploy and then builds the rerun asked for meanwhile, inside 10 minutes', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  w.clock.now = at(1);
  w.pr(2);
  await send(w.env, delivery('pull_request', prEvent(2, 'opened')));
  assert.equal((await w.row()).rerun, true);
  w.g.state.deployments[sha] = [{ id: 1, state: 'success', ref: 'review' }];
  w.clock.now = at(3);
  await board(w);
  assert.equal((await w.row()).key_gen, 1, 'confirmed');
  assert.deepEqual((await w.prsOf()).map(e => e.pr), [1, 2], 'and the rerun built right after');
});

test('opening the board runs maybeBuild whenever rerun is set, not only after 10 minutes', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  await w.q(`UPDATE a_review_site SET status = 'current', rerun = true WHERE id = 1`);
  w.pr(2);
  w.clock.now = at(3);
  await board(w);
  assert.deepEqual((await w.prsOf()).map(e => e.pr), [1, 2]);
  assert.equal((await w.row()).rerun, false);
});

test('opening the board records a failed deploy of a build waiting for it; the 10 minute rule still builds after', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  w.g.state.deployments[sha] = [{ id: 1, state: 'failure', ref: 'review' }];
  w.pr(2);
  w.clock.now = at(11);
  await board(w);
  assert.equal((await w.prsOf()).map(e => e.pr).join(), '1,2', 'the stale rule built after the check');
  assert.equal((await w.row()).status, 'published', 'the new build waits for its own deploy');
  assert.ok(w.g.calls.some(c => c.path === `/deployments?sha=${sha}&per_page=30`), 'the old build\'s deployment was read first');
});

test('a status read that fails from the board is logged, and the stale build still runs', async () => {
  const w = await world();
  w.pr(1);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  w.pr(2);
  const inner = w.env.fetch!;
  w.env.fetch = (async (i: any, init: any) => {
    if (String(i).includes(`/deployments?sha=${sha}`)) throw new Error('status read refused');
    return inner(i, init);
  }) as typeof fetch;
  // Past the 15 minutes a published build counts as in flight.
  w.clock.now = at(16);
  assert.equal((await board(w)).status, 200);
  assert.deepEqual((await w.prsOf()).map(e => e.pr), [1, 2], 'built');
  assert.equal(w.logs.length, 1);
  assert.match(w.logs[0]!, /^analytics: the review build from the board failed: status read refused/);
});

test('opening the board while a build holds its lease does nothing; a building status whose lease ran out is resumed', async () => {
  const w = await world();
  w.pr(1);
  await w.q(`INSERT INTO a_review_site (id, status, last_started, lease_holder, lease_until) VALUES (1, 'building', $1::timestamptz, 'other', $2::timestamptz)`,
    [at(-12).toISOString(), at(3).toISOString()]);
  await board(w);
  assert.equal(w.g.calls.length, 0, 'held: nothing');
  await w.q(`UPDATE a_review_site SET lease_until = $1::timestamptz WHERE id = 1`, [at(-1).toISOString()]);
  await board(w);
  assert.deepEqual((await w.prsOf()).map(e => e.pr), [1], 'a lease that ran out is a build that stopped');
});

test('the board without GitHub settings answers as before and calls nothing', async () => {
  const w = await world({ GITHUB_TOKEN: undefined, GITHUB_REPO: undefined });
  w.pr(1);
  const r = await board(w);
  assert.equal(r.status, 200);
  assert.equal(w.g.calls.length, 0);
});
