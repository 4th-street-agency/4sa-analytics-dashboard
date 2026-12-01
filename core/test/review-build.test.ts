// The review site's build engine (core/server/review-build.ts) against a fake GitHub, PGlite and a fake review site.
// Pull requests, files and addresses here are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPublished, confirmBuild, maybeBuild, probeReviewSite, refreshPrs, runBuild, MAIN_PUSHED } from '../server/review-build.ts';
import { TOKEN_REJECTED } from '../server/github.ts';
import { reviewKey } from '../server/review-key.ts';
import { listBoard } from '../server/review-queue.ts';
import type { Env } from '../server/shared.ts';
import { fakeGitHub, fakePr, type FakeState } from './fake-github.ts';
import { makeEnv, newDb } from './helpers.ts';

const REVIEW = 'https://review.sample.test';
const T0 = new Date('2026-12-01T12:00:00Z');
const later = (min: number) => new Date(T0.getTime() + min * 60000);
type Preview = 'success' | 'pending' | 'failure';
type FileRow = { name: string; status: 'added' | 'modified' | 'removed' | 'renamed' };

/** A repo with main at main-1, a vercel.json on main, and a review site that honours the gate last written to review-build. */
async function world(seed: Partial<FakeState> = {}) {
  const { q } = await newDb();
  const g = fakeGitHub({ refs: { main: 'main-1' }, files: { 'main:vercel.json': '{\n  "redirects": [{ "source": "/old", "destination": "/new" }]\n}\n' }, ...seed });
  const site = { broken: false, calls: [] as { url: string; cookie: string | null; redirect: unknown }[] };
  const gateKeys = (): string[] => {
    try {
      const doc = JSON.parse(g.state.files['review-build:vercel.json'] ?? '{}');
      return (doc.redirects?.[0]?.missing ?? []).map((m: any) => m.value.eq);
    } catch { return []; }
  };
  const fetchAll = (async (input: any, init: any = {}) => {
    const u = new URL(String(input));
    if (u.origin !== REVIEW) return g.fetch(input, init);
    const cookie = new Headers(init.headers).get('cookie');
    site.calls.push({ url: u.href, cookie, redirect: init.redirect });
    const key = cookie?.match(/a_review_key=([^;]+)/)?.[1] ?? null;
    if (site.broken) return new Response('page', { status: 200 });
    if (key && gateKeys().includes(key)) return new Response('page', { status: 200, headers: { 'x-robots-tag': 'noindex, nofollow' } });
    // As real Vercel answers: the gate's destination /admin/?next=/:path is compiled to /admin/?next=%2F$1, so the
    // first slash of next is percent encoded (checked with @vercel/routing-utils 6.6.0).
    return new Response(null, { status: 307, headers: { location: `/admin/?next=%2F${u.pathname.slice(1)}` } });
  }) as typeof fetch;
  const env: Env = makeEnv(q, { GITHUB_REPO: 'o/r', GITHUB_TOKEN: 'tok-secret', ANALYTICS_REVIEW_URL: REVIEW, fetch: fetchAll });
  /** Adds an open PR with its files and its head's preview state. */
  const pr = (n: number, files: FileRow[], preview: Preview | null = 'success', over: Parameters<typeof fakePr>[0] | {} = {}) => {
    const p = fakePr({ number: n, ...over });
    g.state.prs.push(p);
    g.state.prFiles[n] = files;
    if (preview) g.state.statuses[p.head] = [{ context: 'Vercel', state: preview }];
    return p;
  };
  /** A new head for a PR, with its preview state. */
  const push = (n: number, head: string, preview: Preview | null) => {
    const p = g.state.prs.find(x => x.number === n)!;
    p.head = head;
    if (preview) g.state.statuses[head] = [{ context: 'Vercel', state: preview }];
  };
  const row = async () => (await q(`SELECT * FROM a_review_site WHERE id = 1`))[0]!;
  const reasonOf = async (n: number) => (await q(`SELECT reason FROM a_review_queue WHERE pr = $1::int AND state NOT IN ('shipped', 'removed') LIMIT 1`, [n]))[0]?.reason ?? null;
  return { q, g, env, site, pr, push, row, reasonOf, gateKeys };
}

const page = (name: string, status: FileRow['status'] = 'modified'): FileRow => ({ name, status });
const writes = (g: ReturnType<typeof fakeGitHub>) => [...new Set(g.state.refWrites.map(w => w.branch))].sort();
const prsOf = (r: Record<string, unknown>) => (typeof r.build_prs === 'string' ? JSON.parse(r.build_prs) : r.build_prs) as { pr: number; head: string; built?: boolean }[];

test('builds main plus every same-repo page PR with a green preview, oldest first', async () => {
  const w = await world();
  w.pr(2, [page('src/pages/b.astro', 'added')]);
  w.pr(1, [page('src/pages/a.astro')]);
  const out = await runBuild(w.q, w.env, T0, 'test');
  assert.equal(out.ran, true);
  assert.deepEqual(writes(w.g), ['review', 'review-build'], 'only the two review refs are written');
  const merges = w.g.calls.filter(c => c.method === 'POST' && c.path === '/merges').map(c => c.body.head);
  assert.deepEqual(merges, ['sha-1', 'sha-2'], 'oldest PR first');
  const r = await w.row();
  assert.equal(w.g.state.refs.review, r.build_sha, 'review ends at the gate commit');
  assert.equal(w.g.state.refs.review, w.g.state.refs['review-build']);
  assert.deepEqual(prsOf(r).map(e => [e.pr, e.head, e.built]), [[1, 'sha-1', true], [2, 'sha-2', true]]);
  assert.equal(r.status, 'published');
  assert.equal(r.lease_holder, null, 'the lease is released');
  const gate = JSON.parse(w.g.state.files['review-build:vercel.json']!);
  assert.equal(gate.redirects.length, 2, 'the gate goes first and the site redirect stays');
  assert.equal(gate.redirects[1].source, '/old');
  assert.deepEqual(w.gateKeys(), [reviewKey(w.env, 0), reviewKey(w.env, 1)]);
});

test('a PR whose newest head is pending keeps its last good head, with "A newer version is building"', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro')]);
  await runBuild(w.q, w.env, T0, 'test');
  w.push(1, 'sha-1b', 'pending');
  await runBuild(w.q, w.env, later(5), 'test');
  const r = await w.row();
  assert.deepEqual(prsOf(r).map(e => [e.pr, e.head]), [[1, 'sha-1']]);
  const merges = w.g.calls.filter(c => c.path === '/merges').map(c => c.body.head);
  assert.deepEqual(merges, ['sha-1', 'sha-1'], 'the old head is merged again, never the pending one');
  assert.equal(await w.reasonOf(1), 'A newer version is building');
});

test('a pending head with no earlier build is left out with "Its preview is still building"', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro')], 'pending');
  w.pr(2, [page('src/pages/b.astro')], null);
  await runBuild(w.q, w.env, T0, 'test');
  assert.deepEqual(prsOf(await w.row()), []);
  assert.equal(await w.reasonOf(1), 'Its preview is still building');
  assert.equal(await w.reasonOf(2), 'Its preview is still building', 'no status at all counts as still building');
});

test('a PR whose preview failed is left out with "Its own preview build failed"', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro')], 'failure');
  w.pr(2, [page('src/pages/b.astro')]);
  await runBuild(w.q, w.env, T0, 'test');
  assert.deepEqual(prsOf(await w.row()).map(e => e.pr), [2]);
  assert.equal(await w.reasonOf(1), 'Its own preview build failed');
  assert.equal(await w.reasonOf(2), null);
});

test('a merge conflict leaves the PR out as a clash naming the earlier PR and file', async () => {
  const w = await world({ conflicts: ['sha-3'] });
  w.pr(1, [page('src/pages/a.astro'), page('src/styles/x.css')]);
  w.pr(2, [page('src/pages/b.astro')]);
  w.pr(3, [page('src/pages/c.astro'), page('src/styles/x.css')]);
  w.pr(4, [page('src/pages/d.astro')], 'success', { head: 'sha-4' });
  w.g.state.conflicts.push('sha-4');
  await runBuild(w.q, w.env, T0, 'test');
  assert.equal(await w.reasonOf(3), 'Clashes with #1 in src/styles/x.css');
  assert.equal(await w.reasonOf(4), 'Clashes with main', 'no earlier PR touched its files');
  assert.deepEqual(prsOf(await w.row()).map(e => [e.pr, e.built]), [[1, true], [2, true], [3, false], [4, false]]);
  assert.equal((await w.row()).status, 'published', 'the build goes on without the clashing PRs');
});

test('a PR changing .github/workflows is left out with "Changes GitHub workflows, so it is not built here"', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro'), page('.github/workflows/ci.yml', 'added')]);
  await runBuild(w.q, w.env, T0, 'test');
  assert.deepEqual(prsOf(await w.row()), []);
  assert.equal(w.g.calls.filter(c => c.path === '/merges').length, 0);
  assert.equal(await w.reasonOf(1), 'Changes GitHub workflows, so it is not built here');
  assert.ok(!w.g.calls.some(c => c.path.startsWith('/commits/sha-1/')), 'its preview is never read');
});

test('a PR with no change under src is not built and stays in No page to review', async () => {
  const w = await world();
  w.pr(1, [page('README.md')]);
  await runBuild(w.q, w.env, T0, 'test');
  assert.deepEqual(prsOf(await w.row()), []);
  const { cards } = await listBoard(w.q, T0);
  assert.equal(cards[0]!.column, 'no_page');
});

test('a vercel.json that no longer parses after the merges stops the build and publishes nothing', async () => {
  const w = await world({ refs: { main: 'main-1', review: 'old-review' } });
  w.pr(1, [page('src/pages/a.astro'), page('vercel.json')]);
  w.g.state.headFiles['sha-1'] = { 'vercel.json': '{ "redirects": [' };
  const out = await runBuild(w.q, w.env, T0, 'test');
  assert.equal(out.ran, true);
  assert.equal(w.g.state.refs.review, 'old-review', 'review is unchanged');
  assert.deepEqual(writes(w.g), ['review-build']);
  const r = await w.row();
  assert.equal(r.status, 'stopped');
  assert.match(String(r.status_note), /vercel\.json does not parse/);
  assert.equal(r.lease_holder, null);
});

test('a PR that edits vercel.json gets the gate applied to the merged file', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro'), page('vercel.json')]);
  w.g.state.headFiles['sha-1'] = { 'vercel.json': '{ "redirects": [{ "source": "/x", "destination": "/y" }], "cleanUrls": true }' };
  await runBuild(w.q, w.env, T0, 'test');
  const gate = JSON.parse(w.g.state.files['review-build:vercel.json']!);
  assert.equal(gate.cleanUrls, true);
  assert.deepEqual(gate.redirects.slice(1), [{ source: '/x', destination: '/y' }]);
  assert.equal((await w.row()).status, 'published');
});

test('vercel.ts on review-build stops the build', async () => {
  const w = await world({ refs: { main: 'main-1', review: 'old-review' } });
  w.g.state.files['main:vercel.ts'] = 'export default {};';
  w.pr(1, [page('src/pages/a.astro')]);
  await runBuild(w.q, w.env, T0, 'test');
  const r = await w.row();
  assert.equal(r.status, 'stopped');
  assert.match(String(r.status_note), /vercel\.ts/);
  assert.equal(w.g.state.refs.review, 'old-review');
  assert.ok(!w.g.calls.some(c => c.method === 'PUT'), 'no gate commit is written');
});

test('a token rejected mid-build releases the lease and shows the token sentence', async () => {
  const w = await world({ refs: { main: 'main-1', review: 'old-review' } });
  w.pr(1, [page('src/pages/a.astro')]);
  w.pr(2, [page('src/pages/b.astro')]);
  const inner = w.env.fetch!;
  let merges = 0;
  w.env.fetch = (async (i: any, init: any) => {
    if (String(i).endsWith('/merges') && ++merges === 2) w.g.state.unauthorized = true;
    return inner(i, init);
  }) as typeof fetch;
  const out = await runBuild(w.q, w.env, T0, 'test');
  assert.equal(out.note, TOKEN_REJECTED);
  const r = await w.row();
  assert.equal(r.status, 'token');
  assert.equal(r.status_note, TOKEN_REJECTED);
  assert.equal(r.lease_holder, null);
  assert.equal(r.lease_until, null);
  assert.equal(w.g.state.refs.review, 'old-review', 'nothing half published');
  assert.ok(!JSON.stringify(r).includes('tok-secret'));
});

test('a rejected token when reading PRs is recorded too', async () => {
  const w = await world({ unauthorized: true });
  await assert.rejects(() => refreshPrs(w.q, w.env, T0), /GitHub stopped accepting the token/);
  assert.equal((await w.row()).status, 'token');
  const out = await maybeBuild(w.q, w.env, T0, 'test');
  assert.deepEqual(out, { ran: false, note: TOKEN_REJECTED });
});

test('a fork PR is never listed or built', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro')]);
  w.pr(2, [page('src/pages/fork.astro')], 'success', { headRepo: 'someone/r' });
  const snaps = await refreshPrs(w.q, w.env, T0);
  assert.deepEqual(snaps.map(s => s.pr), [1]);
  await runBuild(w.q, w.env, T0, 'test');
  assert.deepEqual(prsOf(await w.row()).map(e => e.pr), [1]);
  assert.ok(!w.g.calls.some(c => c.body?.head === 'sha-2'));
  assert.ok(!w.g.calls.some(c => c.path.startsWith('/pulls/2/')), 'its files are never read');
  assert.equal((await w.q(`SELECT count(*)::int AS n FROM a_review_queue WHERE pr = 2`))[0]!.n, 0);
});

test('refreshPrs maps open, merged and closed PRs', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro', 'added')]);
  w.pr(2, [page('src/pages/b.astro')], 'success', { state: 'closed', mergedAt: '2026-11-30T10:00:00Z', updatedAt: '2026-11-30T10:00:00Z' });
  w.pr(3, [page('src/pages/c.astro')], 'success', { state: 'closed', updatedAt: '2026-11-30T11:00:00Z' });
  w.pr(4, [page('src/components/Nav.astro'), page('.github/workflows/x.yml')]);
  const snaps = await refreshPrs(w.q, w.env, T0);
  const by = new Map(snaps.map(s => [s.pr, s]));
  assert.equal(by.get(1)!.state, 'open');
  assert.deepEqual(by.get(1)!.pages, [{ path: '/a', kind: 'new' }]);
  assert.equal(by.get(2)!.state, 'merged');
  assert.equal(by.get(2)!.mergedAt, '2026-11-30T10:00:00Z');
  assert.equal(by.get(3)!.state, 'closed');
  assert.equal(by.get(4)!.siteWide, true);
  assert.equal(by.get(4)!.reason, 'Changes GitHub workflows, so it is not built here');
  const { cards } = await listBoard(w.q, T0);
  assert.deepEqual(cards.map(c => [c.pr, c.column]), [[1, 'draft'], [2, 'shipped'], [4, 'draft']]);
});

test('a held lease makes a second run set rerun; an expired lease is taken over', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro')]);
  await w.q(`INSERT INTO a_review_site (id, lease_holder, lease_until) VALUES (1, 'other', $1::timestamptz)`, [later(10).toISOString()]);
  const busy = await runBuild(w.q, w.env, T0, 'test');
  assert.equal(busy.ran, false);
  let r = await w.row();
  assert.equal(r.rerun, true);
  assert.equal(r.lease_holder, 'other', 'the holder keeps its lease');
  assert.deepEqual(w.g.state.refWrites, []);
  const viaMaybe = await maybeBuild(w.q, w.env, T0, 'test');
  assert.equal(viaMaybe.ran, false);
  assert.equal(w.g.calls.length, 0, 'a held lease costs no GitHub call');
  const taken = await runBuild(w.q, w.env, later(16), 'test');
  assert.equal(taken.ran, true);
  r = await w.row();
  assert.equal(r.status, 'published');
  assert.equal(r.rerun, false);
  assert.equal(r.lease_holder, null);
});

test('two runs at the same moment: one holds the lease, the other sets rerun', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro')]);
  const [a, b] = await Promise.all([runBuild(w.q, w.env, T0, 'a'), runBuild(w.q, w.env, T0, 'b')]);
  assert.deepEqual([a.ran, b.ran].sort(), [false, true]);
  assert.equal(w.g.state.refWrites.filter(x => x.branch === 'review').length, 1);
  assert.equal((await w.row()).rerun, true);
});

test('nothing changed means no build', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro')]);
  const first = await maybeBuild(w.q, w.env, T0, 'test');
  assert.equal(first.ran, true, 'the first build runs');
  const before = w.g.state.refWrites.length;
  const again = await maybeBuild(w.q, w.env, later(10), 'test');
  assert.equal(again.ran, false);
  assert.match(again.note, /Nothing changed/);
  assert.equal(w.g.state.refWrites.length, before);
});

test('a build inside 2 minutes of the last start is deferred, and runs at the next trigger', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro')]);
  await maybeBuild(w.q, w.env, T0, 'test');
  w.push(1, 'sha-1b', 'success');
  const soon = await maybeBuild(w.q, w.env, later(1), 'test');
  assert.equal(soon.ran, false);
  assert.equal((await w.row()).rerun, true, 'the change is remembered');
  const next = await maybeBuild(w.q, w.env, later(3), 'test');
  assert.equal(next.ran, true);
  assert.deepEqual(prsOf(await w.row()).map(e => e.head), ['sha-1b']);
});

test('a push to main rebuilds with the same PRs', async () => {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro')]);
  await maybeBuild(w.q, w.env, T0, 'test');
  w.g.state.refs.main = 'main-2';
  assert.equal((await maybeBuild(w.q, w.env, later(5), 'cron')).ran, false);
  assert.equal((await maybeBuild(w.q, w.env, later(5), MAIN_PUSHED)).ran, true);
  assert.equal(w.g.state.refWrites.filter(x => x.branch === 'review-build').at(-1)!.sha, 'main-2');
});

test('the first build runs even with no PRs, so the review site is gated', async () => {
  const w = await world();
  assert.equal((await maybeBuild(w.q, w.env, T0, 'test')).ran, true);
  assert.equal((await w.row()).status, 'published');
  assert.equal((await maybeBuild(w.q, w.env, later(5), 'test')).ran, false);
});

test('a build that ran out of time resumes from its last step', async () => {
  const w = await world({ refs: { main: 'main-1', 'review-build': 'merge-x' } });
  w.pr(1, [page('src/pages/a.astro')]);
  w.pr(2, [page('src/pages/b.astro')]);
  w.g.state.files['review-build:vercel.json'] = w.g.state.files['main:vercel.json']!;
  // The last run reset review-build and merged PR 1, then stopped without releasing its lease.
  await w.q(`INSERT INTO a_review_site (id, lease_holder, lease_until, status, build_step, build_prs, last_started)
             VALUES (1, 'gone', $1::timestamptz, 'building', 'merge', $2::jsonb, $3::timestamptz)`,
    [later(-1).toISOString(), JSON.stringify([{ pr: 1, head: 'sha-1', built: true }, { pr: 2, head: 'sha-2' }]), later(-16).toISOString()]);
  const out = await maybeBuild(w.q, w.env, T0, 'test');
  assert.equal(out.ran, true);
  assert.ok(!w.g.state.refWrites.some(x => x.branch === 'review-build'), 'review-build is not reset again');
  assert.deepEqual(w.g.calls.filter(c => c.path === '/merges').map(c => c.body.head), ['sha-2'], 'only the PR not merged yet');
  const r = await w.row();
  assert.equal(r.status, 'published');
  assert.deepEqual(prsOf(r).map(e => [e.pr, e.built]), [[1, true], [2, true]]);
});

test('review moving during the build stops the publish and sets rerun', async () => {
  const w = await world({ refs: { main: 'main-1', review: 'r-1' } });
  w.pr(1, [page('src/pages/a.astro')]);
  const inner = w.env.fetch!;
  w.env.fetch = (async (i: any, init: any) => {
    if (init?.method === 'PUT') w.g.state.refs.review = 'someone-else';
    return inner(i, init);
  }) as typeof fetch;
  await runBuild(w.q, w.env, T0, 'test');
  assert.equal(w.g.state.refs.review, 'someone-else');
  assert.ok(!w.g.state.refWrites.some(x => x.branch === 'review'));
  const r = await w.row();
  assert.equal(r.rerun, true);
  assert.equal(r.status_note, 'The review branch moved during the build; it will run again.');
});

// ---- Confirm and probe ----

async function published() {
  const w = await world();
  w.pr(1, [page('src/pages/a.astro')]);
  w.pr(2, [page('src/components/Nav.astro')]);
  await refreshPrs(w.q, w.env, T0);
  await runBuild(w.q, w.env, T0, 'test');
  const sha = String((await w.row()).build_sha);
  return { ...w, sha };
}

test('confirmBuild success with a passing probe makes the build current and moves key_gen from n to n + 1 once', async () => {
  const w = await published();
  await confirmBuild(w.q, w.env, later(3), w.sha, 'success', null);
  let r = await w.row();
  assert.equal(r.key_gen, 1);
  assert.equal(r.status, 'current');
  assert.equal(r.sha, w.sha);
  assert.equal(r.deployed, true);
  assert.equal(w.site.calls[0]!.url, `${REVIEW}/a`, 'the probe opens the first page of the first built PR');
  assert.ok(w.site.calls.every(c => c.redirect === 'manual'));
  const { cards } = await listBoard(w.q, later(3));
  assert.deepEqual(cards.map(c => [c.pr, c.column, c.builtHead]), [[1, 'on_review_site', 'sha-1'], [2, 'on_review_site', 'sha-2']]);
  await confirmBuild(w.q, w.env, later(4), w.sha, 'success', null);
  r = await w.row();
  assert.equal(r.key_gen, 1, 'a second call changes nothing');
});

test('two confirmations at once move key_gen once', async () => {
  const w = await published();
  await Promise.all([
    confirmBuild(w.q, w.env, later(3), w.sha, 'success', null),
    confirmBuild(w.q, w.env, later(3), w.sha, 'success', null)
  ]);
  assert.equal((await w.row()).key_gen, 1);
});

test('confirmBuild ignores a commit that is not the published build', async () => {
  const w = await published();
  await confirmBuild(w.q, w.env, later(3), 'some-other-sha', 'success', null);
  const r = await w.row();
  assert.equal(r.status, 'published');
  assert.equal(r.key_gen, 0);
  assert.equal(w.site.calls.length, 0);
});

test('confirmBuild success with a failing probe leaves the old build current', async () => {
  const w = await published();
  w.site.broken = true;
  await confirmBuild(w.q, w.env, later(3), w.sha, 'success', null);
  const r = await w.row();
  assert.equal(r.key_gen, 0);
  assert.equal(r.status, 'probe_failed');
  assert.equal(r.sha, null, 'the last good build is still the one on record');
  assert.match(String(r.status_note), /Without a key, \/a answered 200/);
  const { cards } = await listBoard(w.q, later(3));
  assert.ok(cards.every(c => c.builtHead === null));
});

test('a failed probe with no last good build leaves review where it is and says only why', async () => {
  const w = await published();
  w.site.broken = true;
  const before = w.g.state.refWrites.length;
  await confirmBuild(w.q, w.env, later(3), w.sha, 'success', null);
  const r = await w.row();
  assert.equal(r.status, 'probe_failed');
  assert.equal(w.g.state.refs.review, w.sha, 'nothing to roll back to');
  assert.equal(w.g.state.refWrites.length, before, 'no ref is written');
  assert.equal(r.status_note, 'The review site failed its gate check. Without a key, /a answered 200 instead of sending the visitor to sign in.');
});

test('a failed probe moves review back to the last good build and says so', async () => {
  const w = await published();
  await confirmBuild(w.q, w.env, later(3), w.sha, 'success', null);
  const good = String((await w.row()).sha);
  assert.equal(good, w.sha);
  w.push(1, 'sha-1b', 'success');
  await runBuild(w.q, w.env, later(5), 'test');
  const ungated = String((await w.row()).build_sha);
  assert.notEqual(ungated, good);
  assert.equal(w.g.state.refs.review, ungated, 'the new build was published');
  w.site.broken = true;
  await confirmBuild(w.q, w.env, later(8), ungated, 'success', null);
  const r = await w.row();
  assert.equal(r.status, 'probe_failed');
  assert.equal(w.g.state.refs.review, good, 'review is back on the last good build');
  assert.deepEqual([w.g.state.refWrites.at(-1)!.branch, w.g.state.refWrites.at(-1)!.sha], ['review', good]);
  assert.equal(r.sha, good, 'the last good build stays on record');
  assert.equal(r.key_gen, 1, 'the key does not move');
  assert.equal(r.status_note, 'The review site failed its gate check. Without a key, /a answered 200 instead of sending the visitor to sign in. '
    + 'The review site was rolled back to the last good build.');
  assert.deepEqual(writes(w.g), ['review', 'review-build'], 'only the two review refs are written');
  // A later confirmation of the same commit changes nothing.
  const n = w.g.state.refWrites.length;
  await confirmBuild(w.q, w.env, later(9), ungated, 'success', null);
  assert.equal(w.g.state.refWrites.length, n);
});

test('confirmBuild failure keeps the last good build and notes "The review site did not build with these pages together"', async () => {
  const w = await published();
  await confirmBuild(w.q, w.env, later(3), w.sha, 'failure', 'https://vercel.com/o/r/dpl_1');
  const r = await w.row();
  assert.equal(r.status, 'deploy_failed');
  assert.equal(r.status_note, 'The review site did not build with these pages together. Vercel log: https://vercel.com/o/r/dpl_1');
  assert.equal(r.key_gen, 0);
  assert.equal(r.sha, null);
  assert.equal(w.site.calls.length, 0, 'no probe on a failed deploy');
});

test('a PR left out of the next build loses its built head when that build is confirmed', async () => {
  const w = await published();
  await confirmBuild(w.q, w.env, later(3), w.sha, 'success', null);
  w.pr(3, [page('src/components/Nav.astro')], 'success', { head: 'sha-3' });
  w.g.state.conflicts.push('sha-2');
  await refreshPrs(w.q, w.env, later(5));
  await runBuild(w.q, w.env, later(5), 'test');
  const sha = String((await w.row()).build_sha);
  await confirmBuild(w.q, w.env, later(8), sha, 'success', null);
  assert.equal((await w.row()).key_gen, 2);
  const { cards } = await listBoard(w.q, later(8));
  const two = cards.find(c => c.pr === 2)!;
  assert.equal(two.column, 'draft');
  assert.equal(two.reason, 'Clashes with main');
});

test('probe: no cookie and a wrong key must be sent to sign in; the next key must open with noindex', async () => {
  const w = await world();
  const keys = { wrong: 'nope', next: 'good' };
  const answers: Record<string, Response> = {};
  const seen: { cookie: string | null; redirect: unknown }[] = [];
  w.env.fetch = (async (_i: any, init: any) => {
    const cookie = new Headers(init.headers).get('cookie');
    seen.push({ cookie, redirect: init.redirect });
    return answers[cookie ?? 'none']!.clone();
  }) as typeof fetch;
  const to = (loc: string, status = 307) => new Response(null, { status, headers: { location: loc } });
  const ok = (robots: string | null) => new Response('x', { status: 200, headers: robots ? { 'x-robots-tag': robots } : {} });

  Object.assign(answers, { none: to('/admin/?next=/p'), 'a_review_key=nope': to('/admin/?next=/p'), 'a_review_key=good': ok('noindex, nofollow') });
  assert.deepEqual(await probeReviewSite(w.env, '/p', keys), { ok: true, note: null });
  assert.deepEqual(seen.map(s => s.cookie), [null, 'a_review_key=nope', 'a_review_key=good']);
  assert.ok(seen.every(s => s.redirect === 'manual'));

  answers.none = ok('noindex, nofollow');
  assert.match((await probeReviewSite(w.env, '/p', keys)).note!, /^Without a key/);
  answers.none = to('/admin/?next=/p', 302);
  assert.equal((await probeReviewSite(w.env, '/p', keys)).ok, false, 'the gate answers 307');
  answers.none = to('/elsewhere');
  assert.equal((await probeReviewSite(w.env, '/p', keys)).ok, false);
  answers.none = to('/admin/?next=/p');
  answers['a_review_key=nope'] = ok('noindex, nofollow');
  assert.match((await probeReviewSite(w.env, '/p', keys)).note!, /^With a wrong key/);
  answers['a_review_key=nope'] = to(`${REVIEW}/admin/?next=/p`);
  assert.equal((await probeReviewSite(w.env, '/p', keys)).ok, true, 'an absolute Location on the same site counts');
  answers['a_review_key=good'] = to('/admin/?next=/p');
  assert.match((await probeReviewSite(w.env, '/p', keys)).note!, /still sent the visitor to sign in/);
  answers['a_review_key=good'] = ok(null);
  assert.match((await probeReviewSite(w.env, '/p', keys)).note!, /x-robots-tag/);
  answers['a_review_key=good'] = to('/p/');
  assert.equal((await probeReviewSite(w.env, '/p', keys)).ok, false, 'a redirect elsewhere still needs noindex');
  answers['a_review_key=good'] = new Response(null, { status: 308, headers: { location: '/p/', 'x-robots-tag': 'noindex, nofollow' } });
  assert.equal((await probeReviewSite(w.env, '/p', keys)).ok, true, 'anything but a redirect to /admin/');
});

test('probe: the sign-in Location is accepted encoded, as Vercel sends it, and literal; another origin fails', async () => {
  const w = await world();
  const keys = { wrong: 'nope', next: 'good' };
  let gate = '';
  w.env.fetch = (async (_i: any, init: any) => {
    const cookie = new Headers(init.headers).get('cookie');
    if (cookie === 'a_review_key=good') return new Response('x', { status: 200, headers: { 'x-robots-tag': 'noindex, nofollow' } });
    return new Response(null, { status: 307, headers: { location: gate } });
  }) as typeof fetch;
  const probe = async (loc: string) => { gate = loc; return probeReviewSite(w.env, '/blog/post', keys); };
  assert.deepEqual(await probe('/admin/?next=%2Fblog/post'), { ok: true, note: null }, 'encoded, as Vercel compiles /admin/?next=/:path');
  assert.deepEqual(await probe('/admin/?next=%2Fblog%2Fpost'), { ok: true, note: null }, 'fully encoded');
  assert.deepEqual(await probe('/admin/?next=/blog/post'), { ok: true, note: null }, 'literal');
  assert.deepEqual(await probe(`${REVIEW}/admin/?next=%2Fblog/post`), { ok: true, note: null }, 'absolute, same origin');
  assert.equal((await probe('https://elsewhere.sample.test/admin/?next=%2Fblog/post')).ok, false, 'another origin');
  assert.equal((await probe('//elsewhere.sample.test/admin/?next=%2Fblog/post')).ok, false, 'another origin, scheme relative');
  assert.equal((await probe('http://review.sample.test/admin/?next=%2Fblog/post')).ok, false, 'same host over http is another origin');
  assert.equal((await probe('/admin/?next=blog/post')).ok, false, 'next must start with /');
  assert.equal((await probe('/admin/?next=')).ok, false, 'an empty next');
  assert.equal((await probe('/admin/')).ok, false, 'no next');
  assert.equal((await probe('/admin?next=%2Fblog/post')).ok, false, 'the pathname must be /admin/');
  assert.equal((await probe('/admin/x?next=%2Fblog/post')).ok, false, 'the pathname must be /admin/');
});

test('checkPublished: a published build is confirmed from its commit status; pending or none leaves it', async () => {
  const w = await published();
  w.g.state.statuses[w.sha] = [{ context: 'Vercel', state: 'pending' }];
  assert.equal(await checkPublished(w.q, w.env, later(3)), null);
  assert.deepEqual([(await w.row()).status, (await w.row()).key_gen], ['published', 0], 'pending: nothing');
  delete w.g.state.statuses[w.sha];
  assert.equal(await checkPublished(w.q, w.env, later(4)), null);
  assert.equal((await w.row()).status, 'published', 'no status at all: nothing');
  assert.equal(w.site.calls.length, 0, 'no probe while it waits');
  w.g.state.statuses[w.sha] = [{ context: 'Vercel', state: 'success' }];
  assert.equal(await checkPublished(w.q, w.env, later(5)), 'The review build\'s deploy: success.');
  assert.deepEqual([(await w.row()).status, (await w.row()).key_gen, (await w.row()).sha], ['current', 1, w.sha]);
  const calls = w.g.calls.length;
  assert.equal(await checkPublished(w.q, w.env, later(6)), null);
  assert.equal(w.g.calls.length, calls, 'a current build costs no GitHub call');
});

test('checkPublished: a failed deploy is recorded; no build or no GitHub settings does nothing', async () => {
  const w = await published();
  w.g.state.statuses[w.sha] = [{ context: 'Vercel', state: 'failure' }];
  assert.equal(await checkPublished(w.q, w.env, later(3)), 'The review build\'s deploy: failure.');
  assert.equal((await w.row()).status, 'deploy_failed');
  const { q } = await newDb();
  assert.equal(await checkPublished(q, makeEnv(q), T0), null);
  const empty = await world();
  assert.equal(await checkPublished(empty.q, empty.env, T0), null);
  assert.equal(empty.g.calls.length, 0);
});

test('probe: no review address or no answer fails closed', async () => {
  const w = await world();
  assert.deepEqual(await probeReviewSite({ ...w.env, ANALYTICS_REVIEW_URL: undefined }, '/', { wrong: 'a', next: 'b' }), { ok: false, note: 'ANALYTICS_REVIEW_URL is not set.' });
  w.env.fetch = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
  const r = await probeReviewSite(w.env, '/', { wrong: 'a', next: 'b' });
  assert.equal(r.ok, false);
  assert.match(r.note!, /did not answer/);
});

test('no GitHub settings: nothing runs and the setting is named', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  assert.deepEqual(await maybeBuild(q, env, T0, 'test'), { ran: false, note: 'GITHUB_REPO is not set.' });
  assert.deepEqual(await runBuild(q, env, T0, 'test'), { ran: false, note: 'GITHUB_REPO is not set.' });
});

test('the ref guard: across every path above, only review and review-build are written', async () => {
  const w = await world({ conflicts: ['sha-2'] });
  w.pr(1, [page('src/pages/a.astro')]);
  w.pr(2, [page('src/pages/a.astro')]);
  w.pr(3, [page('src/pages/c.astro')], 'pending');
  await maybeBuild(w.q, w.env, T0, 'test');
  w.push(1, 'sha-1b', 'success');
  await maybeBuild(w.q, w.env, later(3), MAIN_PUSHED);
  for (const x of w.g.state.refWrites) assert.ok(['review', 'review-build'].includes(x.branch), x.branch);
  assert.ok(!w.g.calls.some(c => c.method !== 'GET' && /\/git\/refs\/heads\/(?!review$|review-build$)/.test(c.path)));
  assert.equal(await w.reasonOf(2), 'Clashes with #1 in src/pages/a.astro');
});

