// The review site rebuild script, against real temporary git repos (a bare remote plus clones) with fake
// gh, build, agent tools and deploy. Nothing here touches this repo or any real remote.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EMAIL = 'deploy@sample.test';
const NAME = 'Sample Deployer';
const GATE_TEXT = 'export default function gate() { return null; }\n';

type Result = { code: number; out: string };
type Dep = Record<string, any>;

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };

function git(args: string[], cwd: string): Result {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
function must(args: string[], cwd: string): string {
  const r = git(args, cwd);
  assert.equal(r.code, 0, `git ${args.join(' ')} failed: ${r.out}`);
  return r.out.trim();
}

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

interface Fixture { root: string; remote: string; site: string; gateFile: string; other: string }

// A bare remote with main, a site clone (the repo the script runs in) and a second clone (someone else).
function fixture(): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rq-rebuild-test-')));
  roots.push(root);
  const remote = join(root, 'remote.git');
  must(['init', '--bare', '-b', 'main', remote], root);
  const seed = join(root, 'seed');
  must(['init', '-b', 'main', seed], root);
  setIdentity(seed);
  writeFileSync(join(seed, 'nav.txt'), 'home\n');
  writeFileSync(join(seed, 'index.txt'), 'index\n');
  must(['add', '.'], seed);
  must(['commit', '-m', 'start'], seed);
  must(['remote', 'add', 'origin', remote], seed);
  must(['push', 'origin', 'main'], seed);
  const site = join(root, 'site');
  const other = join(root, 'other');
  must(['clone', remote, site], root);
  must(['clone', remote, other], root);
  setIdentity(site);
  setIdentity(other);
  const gateFile = join(root, 'gate.ts');
  writeFileSync(gateFile, GATE_TEXT);
  return { root, remote, site, gateFile, other };
}

function setIdentity(dir: string): void {
  must(['config', 'user.email', EMAIL], dir);
  must(['config', 'user.name', NAME], dir);
  must(['config', 'commit.gpgsign', 'false'], dir);
}

// Create a page branch on the remote from main, with the given files, from the other clone.
function pageBranch(f: Fixture, branch: string, files: Record<string, string>, base = 'origin/main'): string {
  must(['fetch', 'origin'], f.other);
  must(['checkout', '-B', branch, base], f.other);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(f.other, p, '..'), { recursive: true });
    writeFileSync(join(f.other, p), text);
  }
  must(['add', '.'], f.other);
  must(['commit', '-m', `work on ${branch}`], f.other);
  must(['push', 'origin', `HEAD:refs/heads/${branch}`], f.other);
  return must(['rev-parse', 'HEAD'], f.other);
}

function remoteFile(f: Fixture, ref: string, path: string): string | null {
  const r = git(['--git-dir', f.remote, 'show', `${ref}:${path}`], f.root);
  return r.code === 0 ? r.out : null;
}
function remoteRef(f: Fixture, ref: string): string | null {
  const r = git(['--git-dir', f.remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${ref}`], f.root);
  return r.code === 0 ? r.out.trim() : null;
}

interface Row { path: string; title: string; kind: 'new' | 'changed'; branch: string; state: string }
const row = (branch: string): Row => ({ path: `/${branch.split('/').pop()}`, title: branch, kind: 'new', branch, state: 'waiting' });

interface Harness { deps: Dep; calls: { name: string; args: any }[]; logs: string[]; builds: number; probed: string[]; steps: { step: string; cwd: string; command?: string }[] }

function harness(f: Fixture, rows: Row[], over: Dep = {}, o: { prs?: Record<string, string | { state: string; head: string | null }>; sha?: (calls: number) => string | null } = {}): Harness {
  const h: Harness = { deps: {}, calls: [], logs: [], builds: 0, probed: [], steps: [] };
  let polls = 0;
  h.deps = {
    git: async (args: string[], cwd: string) => git(args, cwd),
    prState: async (branch: string) => {
      const p = o.prs?.[branch];
      return typeof p === 'string' ? { state: p, head: null } : p ?? { state: 'open', head: null };
    },
    install: async (cwd: string, command: string) => { h.steps.push({ step: 'install', cwd, command }); return { ok: true, out: '' }; },
    build: async (cwd: string) => { h.builds++; h.steps.push({ step: 'build', cwd }); return { ok: true, out: '' }; },
    callTool: async (name: string, args: any) => {
      h.calls.push({ name, args });
      if (name === 'list_review_queue') return { rows, site: {} };
      return { moved: 1 };
    },
    deployedSha: async () => {
      polls++;
      return o.sha ? o.sha(polls) : 'old';
    },
    // A signed-out visitor to the review site is redirected to sign in, unless a test says otherwise.
    probe: async (path: string) => { h.probed.push(path); return 307; },
    sleep: async () => {},
    log: (line: string) => { h.logs.push(line); },
    env: { ANALYTICS_GIT_EMAIL: EMAIL, ANALYTICS_GIT_NAME: NAME },
    ...over,
  };
  return h;
}

async function load(): Promise<{ rebuild: (opts: any, deps: Dep) => Promise<any> }> {
  const url = new URL('../bin/review-rebuild.mjs', import.meta.url).href;
  return await import(url);
}

function opts(f: Fixture, extra: Record<string, unknown> = {}) {
  return { repo: f.site, remote: 'origin', main: 'main', gate: 'copy', gateFile: f.gateFile, timeoutMin: 15, ...extra };
}

// A deploy that shows the pushed sha: the fake reads it from the remote's review branch.
function deployFollowsRemote(f: Fixture) {
  return (calls: number) => (calls >= 2 ? remoteRef(f, 'review') : 'old');
}

function worktreeCount(f: Fixture): number {
  return must(['worktree', 'list', '--porcelain'], f.site).split('\n').filter(l => l.startsWith('worktree ')).length;
}

test('merges every queued branch and reports them on the review site', async () => {
  const { rebuild } = await load();
  const f = fixture();
  const a = pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const b = pageBranch(f, 'page/b', { 'b.txt': 'b\n' });
  // An older review branch already exists, so the push must replace it under a lease.
  must(['push', 'origin', 'origin/main:refs/heads/review'], f.site);
  const h = harness(f, [row('page/a'), row('page/b')], {}, { sha: deployFollowsRemote(f) });
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.equal(r.deployed, true);
  assert.deepEqual(r.branches, ['page/a', 'page/b']);
  assert.deepEqual(r.heads, { 'page/a': a, 'page/b': b });
  assert.deepEqual(r.clashes, []);
  assert.deepEqual(r.shipped, []);
  assert.equal(r.sha, remoteRef(f, 'review'));
  assert.equal(remoteFile(f, 'review', 'a.txt'), 'a\n');
  assert.equal(remoteFile(f, 'review', 'b.txt'), 'b\n');
  assert.equal(remoteFile(f, 'review', 'middleware.ts'), GATE_TEXT);
  assert.equal(remoteFile(f, 'main', 'middleware.ts'), null);
  const report = h.calls.find(c => c.name === 'report_review_build');
  assert.ok(report, 'reports the build');
  assert.equal(report.args.sha, r.sha);
  assert.equal(report.args.deployed, true);
  assert.deepEqual(report.args.branches, ['page/a', 'page/b']);
  assert.equal(worktreeCount(f), 1);
});

test('only the review branch is pushed', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const mainBefore = remoteRef(f, 'main');
  const branchBefore = remoteRef(f, 'page/a');
  const h = harness(f, [row('page/a')], {}, { sha: deployFollowsRemote(f) });
  const pushes: string[][] = [];
  const inner = h.deps.git;
  h.deps.git = async (args: string[], cwd: string) => { if (args[0] === 'push') pushes.push(args); return inner(args, cwd); };
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.equal(pushes.length, 1);
  assert.deepEqual(pushes[0]!.slice(0, 4), ['push', '--force-with-lease=review:', 'origin', 'HEAD:refs/heads/review']);
  assert.equal(remoteRef(f, 'main'), mainBefore);
  assert.equal(remoteRef(f, 'page/a'), branchBefore);
});

test('a conflicting branch is left out and named', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'nav.txt': 'home\nguide\n' });
  pageBranch(f, 'page/b', { 'nav.txt': 'home\npricing\n' });
  const h = harness(f, [row('page/a'), row('page/b')], {}, { sha: deployFollowsRemote(f) });
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.deepEqual(r.branches, ['page/a']);
  assert.deepEqual(r.clashes, [{ branch: 'page/b', with: 'page/a', files: ['nav.txt'], reason: 'conflict' }]);
  assert.equal(remoteFile(f, 'review', 'nav.txt'), 'home\nguide\n');
  assert.equal(worktreeCount(f), 1);
});

test('a branch that breaks the build is found and left out', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  pageBranch(f, 'page/b', { 'broken.txt': 'x\n' });
  pageBranch(f, 'page/c', { 'c.txt': 'c\n' });
  const h = harness(f, [row('page/a'), row('page/b'), row('page/c')], {
    build: async (cwd: string) => { h.builds++; return existsSync(join(cwd, 'broken.txt')) ? { ok: false, out: 'broken page' } : { ok: true, out: '' }; },
  }, { sha: deployFollowsRemote(f) });
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.deepEqual(r.branches, ['page/a', 'page/c']);
  assert.equal(r.clashes.length, 1);
  assert.equal(r.clashes[0].branch, 'page/b');
  assert.equal(r.clashes[0].reason, 'build');
  assert.equal(remoteFile(f, 'review', 'broken.txt'), null);
  assert.equal(remoteFile(f, 'review', 'a.txt'), 'a\n');
  assert.equal(remoteFile(f, 'review', 'c.txt'), 'c\n');
});

test('a merged pull request is reported shipped and not merged again', async () => {
  const { rebuild } = await load();
  const f = fixture();
  const a = pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  pageBranch(f, 'page/b', { 'b.txt': 'b\n' });
  const h = harness(f, [row('page/a'), row('page/b')], {}, { prs: { 'page/a': { state: 'merged', head: a } }, sha: deployFollowsRemote(f) });
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.deepEqual(r.shipped, ['page/a']);
  assert.deepEqual(r.shippedHeads, { 'page/a': a });
  assert.deepEqual(h.calls.find(c => c.name === 'report_review_build')!.args.shippedHeads, { 'page/a': a });
  assert.deepEqual(r.branches, ['page/b']);
  assert.equal(remoteFile(f, 'review', 'a.txt'), null);
  assert.equal(remoteFile(f, 'review', 'b.txt'), 'b\n');
});

test('a reused branch name whose old PR merged is built, not shipped', async () => {
  const { rebuild } = await load();
  const f = fixture();
  const old = pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  // The branch name is reused: it moved on after the old pull request merged.
  const next = pageBranch(f, 'page/a', { 'a.txt': 'a2\n' }, old);
  assert.notEqual(old, next);
  const h = harness(f, [row('page/a')], {}, { prs: { 'page/a': { state: 'merged', head: old } }, sha: deployFollowsRemote(f) });
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.deepEqual(r.shipped, []);
  assert.deepEqual(r.shippedHeads, {});
  assert.deepEqual(r.branches, ['page/a']);
  assert.deepEqual(r.heads, { 'page/a': next });
  assert.equal(remoteFile(f, 'review', 'a.txt'), 'a2\n');
  // A merged pull request whose branch is gone from the remote is shipped.
  const g = fixture();
  const gone = pageBranch(g, 'page/a', { 'a.txt': 'a\n' });
  must(['push', 'origin', ':refs/heads/page/a'], g.other);
  const hg = harness(g, [row('page/a')], {}, { prs: { 'page/a': { state: 'merged', head: gone } }, sha: deployFollowsRemote(g) });
  const rg = await rebuild(opts(g), hg.deps);
  assert.deepEqual(rg.shipped, ['page/a']);
  assert.deepEqual(rg.shippedHeads, { 'page/a': gone });
});

test('a missing branch is a missing clash', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const h = harness(f, [row('page/gone'), row('page/a')], {}, { sha: deployFollowsRemote(f) });
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.deepEqual(r.clashes, [{ branch: 'page/gone', with: null, files: [], reason: 'missing' }]);
  assert.deepEqual(r.branches, ['page/a']);
});

test('a moved review branch stops the push', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  must(['push', 'origin', 'origin/main:refs/heads/review'], f.site);
  const h = harness(f, [row('page/a')], {}, { sha: deployFollowsRemote(f) });
  const inner = h.deps.git;
  let moved: string | null = null;
  // Someone else pushes to review after this run has fetched.
  h.deps.git = async (args: string[], cwd: string) => {
    if (args[0] === 'worktree' && args[1] === 'add' && !moved) {
      writeFileSync(join(f.other, 'theirs.txt'), 'theirs\n');
      must(['fetch', 'origin'], f.other);
      must(['checkout', '-B', 'review', 'origin/review'], f.other);
      must(['add', '.'], f.other);
      must(['commit', '-m', 'someone else'], f.other);
      must(['push', 'origin', 'HEAD:refs/heads/review'], f.other);
      moved = must(['rev-parse', 'HEAD'], f.other);
    }
    return inner(args, cwd);
  };
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, false);
  assert.match(r.message, /review branch changed/i);
  assert.equal(remoteRef(f, 'review'), moved);
  assert.equal(h.calls.some(c => c.name === 'report_review_build'), false);
  assert.equal(worktreeCount(f), 1);
});

test('a site with its own middleware stops before pushing', async () => {
  const { rebuild } = await load();
  for (const where of ['middleware.ts', 'middleware.js', 'src/middleware.ts']) {
    const f = fixture();
    pageBranch(f, 'page/a', { [where]: 'export {};\n' });
    const h = harness(f, [row('page/a')], {}, { sha: deployFollowsRemote(f) });
    const r = await rebuild(opts(f), h.deps);
    assert.equal(r.pushed, false, where);
    assert.match(r.message, /middleware/i);
    assert.match(r.message, /--gate wired/);
    assert.equal(remoteRef(f, 'review'), null);
    assert.equal(h.calls.some(c => c.name === 'report_review_build'), false);
  }
});

test('gate wired skips the copy', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'middleware.ts': 'export {};\n' });
  const h = harness(f, [row('page/a')], {}, { sha: deployFollowsRemote(f) });
  const r = await rebuild(opts(f, { gate: 'wired' }), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.equal(remoteFile(f, 'review', 'middleware.ts'), 'export {};\n');
});

test('a missing gate file is reported plainly', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const h = harness(f, [row('page/a')]);
  const r = await rebuild(opts(f, { gateFile: join(f.root, 'no-such-gate.ts') }), h.deps);
  assert.equal(r.pushed, false);
  assert.match(r.message, /gate file/i);
  assert.equal(remoteRef(f, 'review'), null);
});

test('a deploy that never shows the sha is reported not deployed', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const h = harness(f, [row('page/a')], {}, { sha: () => 'old' });
  const r = await rebuild(opts(f, { timeoutMin: 1 }), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.equal(r.deployed, false);
  assert.match(r.note, /timed out/i);
  assert.match(r.note, /1 minute/);
  const report = h.calls.find(c => c.name === 'report_review_build');
  assert.ok(report);
  assert.equal(report.args.deployed, false);
  assert.match(report.args.note, /timed out/i);
});

test('an unset or different git identity stops before anything is pushed', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const cases: Record<string, string | undefined>[] = [
    {},
    { ANALYTICS_GIT_EMAIL: EMAIL },
    { ANALYTICS_GIT_EMAIL: 'someone@sample.test', ANALYTICS_GIT_NAME: NAME },
    { ANALYTICS_GIT_EMAIL: EMAIL, ANALYTICS_GIT_NAME: 'Another Person' },
  ];
  for (const env of cases) {
    const h = harness(f, [row('page/a')], { env });
    const r = await rebuild(opts(f), h.deps);
    assert.equal(r.pushed, false);
    assert.match(r.message, /ANALYTICS_GIT_EMAIL|ANALYTICS_GIT_NAME|git identity/i);
    assert.equal(remoteRef(f, 'review'), null);
    assert.equal(h.calls.length, 0);
  }
});

test('the temp worktree is removed after a failure', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const h = harness(f, [row('page/a')]);
  const inner = h.deps.git;
  h.deps.git = async (args: string[], cwd: string) => {
    if (args.includes('merge')) throw new Error('disk went away');
    return inner(args, cwd);
  };
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, false);
  assert.match(r.message, /disk went away/);
  assert.equal(worktreeCount(f), 1);
  assert.equal(remoteRef(f, 'review'), null);
});

test('the install command runs in the temp worktree before the build', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const h = harness(f, [row('page/a')], {}, { sha: deployFollowsRemote(f) });
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.deepEqual(h.steps.map(x => x.step), ['install', 'build'], 'once, then the build');
  assert.equal(h.steps[0]!.command, 'npm ci', 'npm ci is the default');
  assert.equal(h.steps[0]!.cwd, h.steps[1]!.cwd, 'the same temporary worktree as the build');
  assert.notEqual(h.steps[0]!.cwd, f.site, 'never the site repo itself');
  const custom = harness(f, [row('page/a')], {}, { sha: deployFollowsRemote(f) });
  await rebuild(opts(f, { install: 'pnpm install --frozen-lockfile' }), custom.deps);
  assert.equal(custom.steps[0]!.command, 'pnpm install --frozen-lockfile');
  // A failed install stops before any build or push, with its output in the message.
  const g = fixture();
  pageBranch(g, 'page/a', { 'a.txt': 'a\n' });
  const bad = harness(g, [row('page/a')], { install: async () => ({ ok: false, out: 'registry unreachable' }) });
  const failed = await rebuild(opts(g), bad.deps);
  assert.equal(failed.pushed, false);
  assert.match(failed.message, /install/i);
  assert.match(failed.message, /registry unreachable/);
  assert.equal(bad.builds, 0);
  assert.equal(remoteRef(g, 'review'), null);
  assert.equal(worktreeCount(g), 1);
});

test('--install none skips it', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const h = harness(f, [row('page/a')], {}, { sha: deployFollowsRemote(f) });
  const r = await rebuild(opts(f, { install: 'none' }), h.deps);
  assert.equal(r.pushed, true, r.message);
  assert.deepEqual(h.steps.map(x => x.step), ['build']);
});

test('a main that does not build stops before pushing', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const h = harness(f, [row('page/a')], { build: async () => ({ ok: false, out: 'nope' }) });
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.pushed, false);
  assert.match(r.message, /main/);
  assert.equal(remoteRef(f, 'review'), null);
  assert.equal(h.calls.some(c => c.name === 'report_review_build'), false);
});

const GATE_OFF = 'The review site showed a page to a signed-out visitor, so its gate is not on. Check ANALYTICS_REVIEW_SITE on the review branch.';

test('a review site that shows pages to a signed-out visitor is reported', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  const asked = async (status: number | Error) => {
    const h = harness(f, [row('page/a')], { probe: async (path: string) => { h.probed.push(path); if (status instanceof Error) throw status; return status; } }, { sha: deployFollowsRemote(f) });
    const r = await rebuild(opts(f), h.deps);
    return { r, h, report: h.calls.find(c => c.name === 'report_review_build')! };
  };
  for (const status of [200, 404, 302, 500]) {
    const { r, h, report } = await asked(status);
    assert.equal(r.pushed, true, r.message);
    assert.equal(r.deployed, false, 'an ungated build is not reported as deployed');
    assert.equal(r.gateOk, false, `status ${status}`);
    assert.equal(r.note, GATE_OFF);
    assert.equal(report.args.deployed, false);
    assert.equal(report.args.note, GATE_OFF);
    assert.ok(h.logs.includes(GATE_OFF), 'the log says the same');
  }
  const threw = await asked(new Error('connect refused'));
  assert.equal(threw.r.deployed, false);
  assert.equal(threw.report.args.deployed, false);
  assert.equal(threw.r.gateOk, false);
  assert.equal(threw.r.note, "Could not check the review site's gate: connect refused.");
  assert.equal(threw.report.args.note, "Could not check the review site's gate: connect refused.");
});

test('a gated review site passes the check', async () => {
  const { rebuild } = await load();
  const f = fixture();
  pageBranch(f, 'page/a', { 'a.txt': 'a\n' });
  for (const status of [307, 401]) {
    const h = harness(f, [row('page/a')], { probe: async (path: string) => { h.probed.push(path); return status; } }, { sha: deployFollowsRemote(f) });
    const r = await rebuild(opts(f), h.deps);
    assert.equal(r.deployed, true, r.message);
    assert.notEqual(r.gateOk, false, `status ${status}`);
    assert.equal(r.note, undefined);
    assert.deepEqual(h.probed, ['/a'], 'it asks for the first queued page on the review site');
    assert.equal(h.calls.find(c => c.name === 'report_review_build')!.args.note, undefined);
  }
  // No page on the review site (the only branch is missing): it asks for the home page.
  const h = harness(f, [row('page/gone')], {}, { sha: deployFollowsRemote(f) });
  const r = await rebuild(opts(f), h.deps);
  assert.equal(r.deployed, true, r.message);
  assert.deepEqual(h.probed, ['/']);
  // A deploy that never shows is not probed: there is nothing live to ask.
  const late = harness(f, [row('page/a')], {}, { sha: () => 'old' });
  await rebuild(opts(f, { timeoutMin: 1 }), late.deps);
  assert.deepEqual(late.probed, []);
});
