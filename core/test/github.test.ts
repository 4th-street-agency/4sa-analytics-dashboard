import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gh, GitHubError, GITHUB_TIMEOUT, TOKEN_REJECTED } from '../server/github.ts';
import { ConfigError, type Env } from '../server/shared.ts';
import { fakeGitHub, fakePr } from './fake-github.ts';

const envFor = (g: ReturnType<typeof fakeGitHub>): Env => ({ GITHUB_REPO: 'o/r', GITHUB_TOKEN: 'tok-secret', fetch: g.fetch });

test('setRef refuses any branch but review and review-build, with no request made', async () => {
  const g = fakeGitHub({ refs: { main: 'm1' } });
  const api = gh(envFor(g));
  for (const b of ['main', 'refs/heads/main', 'review/x', 'master', '']) {
    await assert.rejects(() => api.setRef(b as any, 'abc'), GitHubError);
  }
  assert.equal(g.calls.length, 0);
  assert.deepEqual(g.state.refWrites, []);
  await api.setRef('review', 'r1');
  await api.setRef('review-build', 'b1');
  await api.setRef('review-build', 'b2');
  assert.deepEqual(g.state.refWrites, [
    { branch: 'review', sha: 'r1', created: true },
    { branch: 'review-build', sha: 'b1', created: true },
    { branch: 'review-build', sha: 'b2', created: false }
  ]);
  assert.equal(await api.refSha('review-build'), 'b2');
  assert.equal(await api.refSha('main'), 'm1');
  assert.deepEqual(g.calls.find(c => c.method === 'PATCH')?.body, { sha: 'b2', force: true });
});

test('every request carries the token and the GitHub headers; 401 throws the token sentence', async () => {
  const seen: Headers[] = [];
  const g = fakeGitHub();
  const env = envFor(g);
  const inner = env.fetch!;
  env.fetch = (async (i: any, init: any) => { seen.push(new Headers(init.headers)); return inner(i, init); }) as typeof fetch;
  await gh(env).openPrs();
  assert.equal(seen[0]!.get('authorization'), 'Bearer tok-secret');
  assert.equal(seen[0]!.get('accept'), 'application/vnd.github+json');
  assert.equal(seen[0]!.get('x-github-api-version'), '2022-11-28');
  g.state.unauthorized = true;
  await assert.rejects(() => gh(env).openPrs(), (e: any) => e instanceof GitHubError && e.status === 401 && e.message === TOKEN_REJECTED);
  assert.equal(TOKEN_REJECTED, 'GitHub stopped accepting the token. Create a new one in Settings.');
});

test('openPrs maps fields and keeps fork PRs headRepo', async () => {
  const g = fakeGitHub({ prs: [
    fakePr({ number: 1, title: 'Same repo', head: 'h1', author: 'ann', draft: true }),
    fakePr({ number: 2, headRepo: 'someone/fork', head: 'h2' }),
    fakePr({ number: 3, state: 'closed' })
  ] });
  const prs = await gh(envFor(g)).openPrs();
  assert.deepEqual(prs.map(p => p.number), [1, 2]);
  assert.deepEqual(prs[0]!, { number: 1, title: 'Same repo', url: 'https://github.com/o/r/pull/1', author: 'ann', draft: true, head: 'h1', headRepo: 'o/r', state: 'open', mergedAt: null, updatedAt: '2026-12-01T12:00:00Z' });
  assert.equal(prs[1]!.headRepo, 'someone/fork');
});

test('openPrs pages past 100', async () => {
  const g = fakeGitHub({ prs: Array.from({ length: 130 }, (_, i) => fakePr({ number: i + 1 })) });
  assert.equal((await gh(envFor(g)).openPrs()).length, 130);
});

test('recentlyClosed stops at the since time and reads mergedAt', async () => {
  const g = fakeGitHub({ prs: [
    fakePr({ number: 5, state: 'closed', updatedAt: '2026-12-01T10:00:00Z', mergedAt: '2026-12-01T10:00:00Z' }),
    fakePr({ number: 4, state: 'closed', updatedAt: '2026-11-30T10:00:00Z' }),
    fakePr({ number: 3, state: 'closed', updatedAt: '2026-11-01T10:00:00Z' }),
    fakePr({ number: 9 })
  ] });
  const out = await gh(envFor(g)).recentlyClosed('2026-11-29T00:00:00Z');
  assert.deepEqual(out.map(p => p.number), [5, 4]);
  assert.equal(out[0]!.mergedAt, '2026-12-01T10:00:00Z');
});

test('prFiles paginates and maps statuses', async () => {
  const many = Array.from({ length: 250 }, (_, i) => ({ name: `f${i}.md`, status: 'modified' as const }));
  many[0] = { name: 'new.md', status: 'copied' as any };
  const g = fakeGitHub({ prFiles: { 7: many } });
  const files = await gh(envFor(g)).prFiles(7);
  assert.equal(files.length, 250);
  assert.equal(files[0]!.status, 'added');
  assert.equal(g.calls.filter(c => c.path.startsWith('/pulls/7/files')).length, 3);
});

test('prFiles stops at 3000 files', async () => {
  const many = Array.from({ length: 3100 }, (_, i) => ({ name: `f${i}`, status: 'added' as const }));
  const g = fakeGitHub({ prFiles: { 1: many } });
  assert.equal((await gh(envFor(g)).prFiles(1)).length, 3000);
});

test('prCommits pages, caps at 250 and answers newest first', async () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ sha: `c${i}`, message: `m${i}`, author: 'dev', at: '2026-12-01T00:00:00Z' }));
  const g = fakeGitHub({ prCommits: { 7: many } });
  const out = await gh(envFor(g)).prCommits(7);
  assert.equal(out.length, 250);
  assert.equal(out[0]!.sha, 'c249');
  assert.equal(out[249]!.sha, 'c0');
  assert.equal(g.calls.filter(c => c.path.startsWith('/pulls/7/commits')).length, 3);
  assert.ok(g.calls.some(c => c.path === '/pulls/7/commits?per_page=100&page=3'));
});

test("prCommits takes the login, else the commit author's name", async () => {
  const g = fakeGitHub({ prCommits: { 7: [
    { sha: 'a', message: 'one', author: 'name:Sam Sample', at: '2026-12-01T01:00:00Z' },
    { sha: 'b', message: 'two', author: 'samsample', at: '2026-12-01T02:00:00Z' }
  ] } });
  const out = await gh(envFor(g)).prCommits(7);
  assert.deepEqual(out, [
    { sha: 'b', message: 'two', author: 'samsample', at: '2026-12-01T02:00:00Z' },
    { sha: 'a', message: 'one', author: 'Sam Sample', at: '2026-12-01T01:00:00Z' }
  ]);
});

test('prFiles carries additions and deletions', async () => {
  const g = fakeGitHub({ prFiles: { 7: [{ name: 'a.md', status: 'modified', additions: 12, deletions: 3 }, { name: 'b.md', status: 'added' }] } });
  const files = await gh(envFor(g)).prFiles(7);
  assert.deepEqual(files, [
    { name: 'a.md', status: 'modified', additions: 12, deletions: 3 },
    { name: 'b.md', status: 'added', additions: 0, deletions: 0 }
  ]);
});

test('previewState reads Vercel contexts, then deployments', async () => {
  const g = fakeGitHub({
    statuses: {
      a: [{ context: 'Vercel', state: 'success' }, { context: 'ci/other', state: 'failure' }],
      b: [{ context: 'Vercel: site', state: 'pending' }, { context: 'Vercel: other', state: 'success' }],
      c: [{ context: 'Vercel', state: 'error' }],
      d: [{ context: 'ci/other', state: 'success' }]
    },
    deployments: { d: [{ id: 11, state: 'in_progress' }], e: [{ id: 12, state: 'success' }], f: [{ id: 13, state: 'failure' }] }
  });
  const api = gh(envFor(g));
  assert.equal(await api.previewState('a'), 'success');
  assert.equal(await api.previewState('b'), 'pending');
  assert.equal(await api.previewState('c'), 'failure');
  assert.equal(await api.previewState('d'), 'pending');
  assert.equal(await api.previewState('e'), 'success');
  assert.equal(await api.previewState('f'), 'failure');
  assert.equal(await api.previewState('nothing'), 'none');
});

test('merge reports a 409 as a conflict, 201 as the new sha, 204 as ok with the base unchanged', async () => {
  const g = fakeGitHub({ refs: { 'review-build': 'base1' }, conflicts: ['bad'] });
  const api = gh(envFor(g));
  assert.deepEqual(await api.merge('review-build', 'bad', 'm'), { ok: false, conflict: true });
  const first = await api.merge('review-build', 'good', 'Merge #1');
  const tip = g.state.refs['review-build'];
  assert.deepEqual(first, { ok: true, sha: tip });
  assert.deepEqual(await api.merge('review-build', 'good', 'again'), { ok: true, sha: tip });
  assert.deepEqual(g.calls.find(c => c.path === '/merges')?.body, { base: 'review-build', head: 'bad', commit_message: 'm' });
});

test('readFile and writeFile round trip vercel.json; hasConfigFile finds the first present name', async () => {
  const g = fakeGitHub({ refs: { 'review-build': 'base1' }, files: { 'review-build:vercel.ts': 'export {}' } });
  const api = gh(envFor(g));
  assert.equal(await api.readFile('vercel.json', 'review-build'), null);
  assert.equal(await api.hasConfigFile('review-build', ['vercel.js', 'vercel.ts']), 'vercel.ts');
  assert.equal(await api.hasConfigFile('review-build', ['vercel.js']), null);
  const c1 = await api.writeFile('vercel.json', 'review-build', '{"a":1}', null, 'add');
  assert.equal(g.state.refs['review-build'], c1);
  const read = await api.readFile('vercel.json', 'review-build');
  assert.equal(read?.text, '{"a":1}');
  await api.writeFile('vercel.json', 'review-build', '{"a":2}', read!.sha, 'edit');
  assert.equal((await api.readFile('vercel.json', 'review-build'))?.text, '{"a":2}');
  await assert.rejects(() => api.writeFile('vercel.json', 'review-build', '{}', 'stale', 'x'), GitHubError);
  await assert.rejects(() => api.writeFile('vercel.json', 'main' as any, '{}', null, 'x'), GitHubError);
});

test('missing settings name the setting', () => {
  assert.throws(() => gh({ GITHUB_TOKEN: 't' }), (e: any) => e instanceof ConfigError && /GITHUB_REPO/.test(e.message));
  assert.throws(() => gh({ GITHUB_REPO: 'o/r' }), (e: any) => e instanceof ConfigError && /GITHUB_TOKEN/.test(e.message));
});

test('other failures surface the status and never the token', async () => {
  const g = fakeGitHub();
  await assert.rejects(() => gh(envFor(g)).merge('review-build', 'h', 'm'),
    (e: any) => e instanceof GitHubError && e.status === 404 && !e.message.includes('tok-secret'));
});

test('deployState reads only deployments not made for review-build, and their newest status', async () => {
  const g = fakeGitHub({
    statuses: { s: [{ context: 'Vercel', state: 'failure' }] },
    deployments: {
      s: [{ id: 1, state: 'failure', ref: 'review-build' }, { id: 2, state: 'success', ref: 'review' }],
      t: [{ id: 3, state: 'success', ref: 'refs/heads/review-build' }, { id: 4, state: 'error', ref: 'review-build' }],
      u: [{ id: 5, state: 'in_progress', ref: 'refs/heads/review' }],
      v: [{ id: 6, state: 'error' }]
    }
  });
  const api = gh(envFor(g));
  assert.equal(await api.deployState('s'), 'success', 'the commit status and the review-build deployment are not read as the review deploy');
  assert.equal(await api.deployState('t'), 'none', 'review-build by name or by full ref is skipped');
  assert.equal(await api.deployState('u'), 'pending');
  assert.equal(await api.deployState('v'), 'failure', 'a deployment named by sha counts');
  assert.equal(await api.deployState('nothing'), 'none');
  assert.ok(!g.calls.some(c => c.path.startsWith('/commits/')), 'commit statuses are never read');
  assert.equal(await api.previewState('t'), 'none', 'the preview fallback skips refs/heads/review-build too');
});

test('every GitHub request carries a 15 second timeout; a timeout is a GitHubError with status 0', async () => {
  const g = fakeGitHub();
  const env = envFor(g);
  const inner = env.fetch!;
  const signals: unknown[] = [];
  env.fetch = (async (i: any, init: any) => { signals.push(init?.signal); return inner(i, init); }) as typeof fetch;
  await gh(env).openPrs();
  assert.ok(signals[0] instanceof AbortSignal, 'a signal is passed');
  assert.equal((signals[0] as AbortSignal).aborted, false);
  env.fetch = (async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }) as typeof fetch;
  await assert.rejects(() => gh(env).openPrs(), (e: any) => e instanceof GitHubError && e.status === 0 && e.message === GITHUB_TIMEOUT);
  assert.equal(GITHUB_TIMEOUT, 'GitHub did not answer in time.');
  // A body that stops arriving is the same timeout.
  env.fetch = (async () => new Response(new ReadableStream({ start(c) { c.error(new DOMException('timed out', 'TimeoutError')); } }), { status: 200 })) as typeof fetch;
  await assert.rejects(() => gh(env).openPrs(), (e: any) => e instanceof GitHubError && e.status === 0 && e.message === GITHUB_TIMEOUT);
});

test('GITHUB_REPO is trimmed before it goes into the address', async () => {
  const g = fakeGitHub({ prs: [fakePr({ number: 1 })] });
  assert.deepEqual((await gh({ ...envFor(g), GITHUB_REPO: '  o/r \n' }).openPrs()).map(p => p.number), [1]);
});
