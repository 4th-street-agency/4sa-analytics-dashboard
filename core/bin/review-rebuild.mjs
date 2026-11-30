#!/usr/bin/env node
// Rebuild a site's review branch: main plus every page branch waiting in the review queue.
//
//   node analytics/bin/review-rebuild.mjs --site <production url> --review-url <review url>
//        [--install "npm ci"] [--build "npm run build"] [--remote origin] [--main main] [--gate copy|wired] [--timeout-min 15]
//
// Run it inside the site's repo, after a page branch is pushed or merged. It reads the open queue through the
// agent endpoint (ANALYTICS_AGENT_KEY), merges each queued branch onto origin/main in a temporary worktree, installs its dependencies, builds,
// pushes the result to the `review` branch only, waits for the deploy of that commit, checks that a signed-out
// visitor is turned away (the gate is on), then reports back.
// It never touches main and never pushes any other branch. Plain Node, no dependency.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_GATE = join(HERE, '..', 'edge', 'review-gate.ts');
const REVIEW = 'review';
const POLL_MS = 10_000;
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];
const GATE_OFF = 'The review site showed a page to a signed-out visitor, so its gate is not on. Check ANALYTICS_REVIEW_SITE on the review branch.';

const BRANCH = /^[A-Za-z0-9._\/-]{1,120}$/;
const safeBranch = (b) => typeof b === 'string' && BRANCH.test(b) && !b.includes('..') && !b.startsWith('-');
const tail = (text, n = 600) => String(text ?? '').trim().slice(-n);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function outcome(base, pushed, message, extra = {}) {
  return { sha: '', branches: [], heads: {}, clashes: [], shipped: [], shippedHeads: {}, deployed: false, ...base, ...extra, pushed, message };
}

/**
 * Rebuild the review branch. `opts`: repo (the site repo), remote, main, gate ('copy' | 'wired'), gateFile,
 * timeoutMin, pollMs. `deps` are the outside world (git, gh, build, agent tools, deploy check), so tests can fake them.
 * Anything that goes wrong is returned as `pushed: false` with a plain message, never thrown.
 */
export async function rebuild(opts, deps) {
  const o = {
    remote: 'origin', main: 'main', gate: 'copy', install: 'npm ci', gateFile: DEFAULT_GATE, timeoutMin: 15, pollMs: POLL_MS, ...opts,
  };
  let tmp = null;
  let worktree = null;
  try {
    return await run(o, deps, (t, w) => { tmp = t; worktree = w; });
  } catch (err) {
    return outcome({}, false, `Stopped: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await cleanup(o, deps, tmp, worktree);
  }
}

async function cleanup(o, deps, tmp, worktree) {
  if (worktree) {
    try { await deps.git(['worktree', 'remove', '--force', worktree], o.repo); } catch { /* removed below */ }
  }
  if (tmp) {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* nothing more to do */ }
  }
  if (worktree) {
    try { await deps.git(['worktree', 'prune'], o.repo); } catch { /* best effort */ }
  }
}

async function run(o, deps, track) {
  const { git, log } = deps;
  const stop = (message) => { log(message); return outcome({}, false, message); };

  // 0. The deploy identity: the person running this sets it on their own machine, nothing is written to the repo.
  const wantEmail = deps.env.ANALYTICS_GIT_EMAIL;
  const wantName = deps.env.ANALYTICS_GIT_NAME;
  if (!wantEmail || !wantName) {
    return stop('Set ANALYTICS_GIT_EMAIL and ANALYTICS_GIT_NAME to the deploy git identity before running this. Nothing was pushed.');
  }
  const haveEmail = (await git(['config', 'user.email'], o.repo)).out.trim();
  const haveName = (await git(['config', 'user.name'], o.repo)).out.trim();
  if (haveEmail !== wantEmail || haveName !== wantName) {
    return stop('The git identity in this repo is not the deploy identity (ANALYTICS_GIT_EMAIL and ANALYTICS_GIT_NAME). Fix git config user.email and user.name, then run again. Nothing was pushed.');
  }
  if (o.gate === 'copy' && !existsSync(o.gateFile)) {
    return stop(`The gate file is missing: ${o.gateFile}. Update the analytics folder from the core package, or run with --gate wired when the site calls the gate itself. Nothing was pushed.`);
  }

  // 1. Fetch, remember where review was, read the queue.
  const fetched = await git(['fetch', o.remote, '--prune'], o.repo);
  if (fetched.code !== 0) return stop(`Could not fetch ${o.remote}: ${tail(fetched.out)}`);
  const base = `${o.remote}/${o.main}`;
  if ((await git(['rev-parse', '--verify', '--quiet', `refs/remotes/${base}`], o.repo)).code !== 0) {
    return stop(`There is no ${base}. Check --remote and --main.`);
  }
  const listed = await git(['ls-remote', o.remote, `refs/heads/${REVIEW}`], o.repo);
  if (listed.code !== 0) return stop(`Could not read the ${REVIEW} branch on ${o.remote}: ${tail(listed.out)}`);
  const reviewAtFetch = listed.out.trim().split(/\s+/)[0] ?? '';
  const queue = await deps.callTool('list_review_queue', {});
  const rows = Array.isArray(queue?.rows) ? queue.rows : [];
  log(`Queue: ${plural(rows.length, 'page')} waiting.`);

  // 2. Shipped by the latest merged pull request, then branches that are gone.
  const shipped = [];
  const shippedHeads = {};
  const clashes = [];
  const candidates = [];
  for (const r of rows) {
    const branch = r?.branch;
    if (candidates.includes(branch) || shipped.includes(branch)) continue;
    if (!safeBranch(branch)) { clashes.push({ branch: String(branch), with: null, files: [], reason: 'missing' }); continue; }
    const pr = await deps.prState(branch);
    const there = await git(['rev-parse', '--verify', '--quiet', `refs/remotes/${o.remote}/${branch}`], o.repo);
    // Shipped: the latest pull request from this branch name merged, and the branch is gone or still at that pull request's
    // head. A branch that moved on since is a new version of the page, so it is built.
    if (pr?.state === 'merged' && (there.code !== 0 || (pr.head && there.out.trim() === pr.head))) {
      shipped.push(branch);
      if (pr.head) shippedHeads[branch] = pr.head;
      continue;
    }
    if (there.code !== 0) { clashes.push({ branch, with: null, files: [], reason: 'missing' }); log(`Branch ${branch} is not on ${o.remote}.`); continue; }
    candidates.push(branch);
  }

  // 3. A temporary worktree from the remote's main.
  const tmp = mkdtempSync(join(tmpdir(), 'review-rebuild-'));
  const wt = join(tmp, 'tree');
  track(tmp, null);
  const added = await git(['worktree', 'add', '--detach', wt, base], o.repo);
  if (added.code !== 0) return stop(`Could not make a temporary worktree: ${tail(added.out)}`);
  track(tmp, wt);

  const baseSha = (await git(['rev-parse', 'HEAD'], wt)).out.trim();
  const merged = [];
  const changedBy = new Map();

  const mergeOne = async (branch) => {
    const ref = `${o.remote}/${branch}`;
    const files = (await git(['diff', '--name-only', `${base}...${ref}`], wt)).out.split('\n').map(s => s.trim()).filter(Boolean);
    const m = await git([...NO_HOOKS, 'merge', '--no-ff', '--no-edit', ref], wt);
    if (m.code === 0) { changedBy.set(branch, files); return { ok: true }; }
    const unmerged = (await git(['diff', '--name-only', '--diff-filter=U'], wt)).out.split('\n').map(s => s.trim()).filter(Boolean);
    await git(['merge', '--abort'], wt);
    await git(['reset', '--hard', 'HEAD'], wt);
    return { ok: false, files: unmerged, out: m.out };
  };

  const conflictWith = (files) => {
    for (const b of merged) if ((changedBy.get(b) ?? []).some(f => files.includes(f))) return b;
    return null;
  };

  for (const branch of candidates) {
    const before = (await git(['rev-parse', 'HEAD'], wt)).out.trim();
    const res = await mergeOne(branch);
    if (res.ok) { merged.push(branch); log(`Merged ${branch}.`); continue; }
    await git(['reset', '--hard', before], wt);
    clashes.push({ branch, with: conflictWith(res.files), files: res.files, reason: 'conflict' });
    log(`Left out ${branch}: it conflicts${res.files.length ? ` in ${res.files.join(', ')}` : ''}.`);
  }

  // The temporary worktree has no dependencies yet, so install them once before the first build. The build below, and
  // the one-by-one rebuild if it fails, reuse that install.
  const install = typeof o.install === 'string' ? o.install.trim() : '';
  if (install && install !== 'none') {
    log(`Installing: ${install}`);
    const installed = await deps.install(wt, install);
    if (!installed.ok) return stop(`The install command failed (${install}), so no review build was made. Nothing was pushed.\n${tail(installed.out)}`);
  }

  // 4. Build. On failure, rebuild from main adding branches one at a time to find the one that breaks it.
  log('Building.');
  let built = await deps.build(wt);
  if (!built.ok) {
    await git(['reset', '--hard', baseSha], wt);
    const baseBuild = await deps.build(wt);
    if (!baseBuild.ok) {
      return stop(`The build fails on ${base} itself, so no review build was made. Nothing was pushed.\n${tail(baseBuild.out)}`);
    }
    const kept = [];
    for (const branch of merged) {
      const before = (await git(['rev-parse', 'HEAD'], wt)).out.trim();
      const res = await mergeOne(branch);
      const ok = res.ok && (await deps.build(wt)).ok;
      if (ok) { kept.push(branch); continue; }
      await git(['reset', '--hard', before], wt);
      clashes.push({ branch, with: null, files: [], reason: 'build' });
      log(`Left out ${branch}: the review build fails with this page.`);
    }
    merged.splice(0, merged.length, ...kept);
    built = { ok: true, out: '' };
  }

  // 5. The gate, as a last commit, unless the site calls it from its own middleware.
  if (o.gate === 'copy') {
    const own = ownMiddleware(wt);
    if (own) {
      return stop(`This site already has ${own}. The gate is not copied over it. Call the review gate from that middleware and run again with --gate wired. Nothing was pushed.`);
    }
    copyFileSync(o.gateFile, join(wt, 'middleware.ts'));
    const add = await git(['add', 'middleware.ts'], wt);
    const commit = add.code === 0 ? await git([...NO_HOOKS, 'commit', '-m', 'review site gate'], wt) : add;
    if (commit.code !== 0) return stop(`Could not commit the gate: ${tail(commit.out)}`);
  }

  const sha = (await git(['rev-parse', 'HEAD'], wt)).out.trim();
  const heads = {};
  for (const branch of merged) heads[branch] = (await git(['rev-parse', `refs/remotes/${o.remote}/${branch}`], o.repo)).out.trim();
  const base_ = { sha, branches: merged, heads, clashes, shipped, shippedHeads };

  // 6. Push the review branch only, with a lease on what it was when this run fetched.
  const pushed = await git(['push', `--force-with-lease=${REVIEW}:${reviewAtFetch}`, o.remote, `HEAD:refs/heads/${REVIEW}`], wt);
  if (pushed.code !== 0) {
    const stale = /stale info|rejected|fetch first|non-fast-forward|lease/i.test(pushed.out);
    const message = stale
      ? `The ${REVIEW} branch changed on ${o.remote} after this run started, so nothing was pushed and the queue is unchanged. Run the rebuild again.`
      : `The push of ${REVIEW} failed, so the queue is unchanged: ${tail(pushed.out)}`;
    return outcome(base_, false, message);
  }
  log(`Pushed ${sha.slice(0, 7)} to ${REVIEW}. Waiting for the deploy.`);

  // 7. Wait for the deploy of that commit.
  const timeoutMs = o.timeoutMin * 60_000;
  let waited = 0;
  let deployed = false;
  for (;;) {
    let seen = null;
    try { seen = await deps.deployedSha(); } catch { seen = null; }
    if (seen === sha) { deployed = true; break; }
    if (waited >= timeoutMs) break;
    await deps.sleep(o.pollMs);
    waited += o.pollMs;
  }
  let note = deployed ? undefined : `Timed out after ${plural(o.timeoutMin, 'minute')} waiting for the review deploy of ${sha.slice(0, 7)} to be live.`;

  // 8. With the deploy live, ask it for a page as a signed-out visitor. Redirected to sign in (307) or refused (401) means
  // the gate is on. Anything else means a page was shown to anyone, or the gate could not be asked.
  let gateOk = true;
  if (deployed) {
    const first = rows.find(r => merged.includes(r?.branch));
    const path = typeof first?.path === 'string' && first.path.startsWith('/') ? first.path : '/';
    try {
      const status = await deps.probe(path);
      if (status !== 307 && status !== 401) { gateOk = false; note = GATE_OFF; }
    } catch (err) {
      gateOk = false;
      note = `Could not check the review site's gate: ${err instanceof Error ? err.message : String(err)}.`;
    }
  }

  // Only a deploy whose gate was confirmed counts as deployed: otherwise the rows keep their state and the dashboard
  // does not offer a public, ungated build for comments.
  const report = { ...base_, deployed: deployed && gateOk, ...(note ? { note } : {}) };
  await deps.callTool('report_review_build', report);
  const message = deployed && gateOk
    ? `Review site rebuilt at ${sha.slice(0, 7)}: ${plural(merged.length, 'page')} on it, ${plural(clashes.length, 'clash')}, ${shipped.length} shipped.`
    : note;
  log(message);
  return { ...outcome(report, true, message), gateOk };
}

function ownMiddleware(root) {
  for (const f of ['middleware.ts', 'middleware.js']) if (existsSync(join(root, f))) return f;
  const src = join(root, 'src');
  if (existsSync(src)) {
    const hit = readdirSync(src).find(n => /^middleware\./.test(n));
    if (hit) return `src/${hit}`;
  }
  return null;
}

// ---- The command line, wiring the real outside world ----

const USAGE = `Rebuild the review site: main plus every page branch waiting in the review queue.

Usage:
  node analytics/bin/review-rebuild.mjs --site <production url> --review-url <review url> [options]

Run it inside the site's repo. Needs ANALYTICS_AGENT_KEY (an agent key for the live dashboard),
ANALYTICS_GIT_EMAIL and ANALYTICS_GIT_NAME (the deploy git identity, which must match git config),
and the git and gh command line tools. When the deploy is live it asks the review site for a page as a
signed-out visitor; if that page is shown instead of sending the visitor to sign in, it says the gate is
not on and exits with an error.

Options:
  --site <url>         The live dashboard's address (where the agent endpoint is)
  --review-url <url>   The review site's address
  --install <command>  Installs dependencies in the temporary worktree before the first build (default: npm ci).
                       Use --install none to skip it, for a site that needs no install.
  --build <command>    The site's build command (default: npm run build)
  --remote <name>      Git remote (default: origin)
  --main <branch>      Main branch (default: main)
  --gate <copy|wired>  copy: add the review gate as middleware.ts in the review build (default).
                       wired: the site's own middleware already calls the gate, copy nothing.
  --timeout-min <n>    Minutes to wait for the review deploy (default: 15)
  --help               Show this text
`;

function runProc(cmd, args, cwd, shell = false) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, shell, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('error', e => resolve({ code: 127, out: `${out}${e.message}` }));
    child.on('close', code => resolve({ code: code ?? 1, out }));
  });
}

function realDeps(cli, env) {
  const key = env.ANALYTICS_AGENT_KEY;
  const site = cli.site.replace(/\/+$/, '');
  const reviewUrl = cli['review-url'].replace(/\/+$/, '');
  return {
    git: (args, cwd) => runProc('git', args, cwd),
    // The state of the most recent pull request from this branch name, and its head commit.
    prState: async (branch) => {
      const r = await runProc('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--json', 'state,headRefOid,mergedAt,createdAt', '--limit', '30'], process.cwd());
      if (r.code !== 0) throw new Error(`gh could not read pull requests for ${branch}: ${tail(r.out)}`);
      let prs;
      try { prs = JSON.parse(r.out); if (!Array.isArray(prs)) throw new Error('not a list'); } catch { throw new Error(`gh gave an answer this script could not read for ${branch}.`); }
      const latest = [...prs].sort((a, b) => String(b?.createdAt ?? '').localeCompare(String(a?.createdAt ?? '')))[0];
      if (!latest) return { state: 'none', head: null };
      const state = String(latest.state).toUpperCase();
      const head = typeof latest.headRefOid === 'string' && latest.headRefOid ? latest.headRefOid : null;
      return { state: state === 'MERGED' ? 'merged' : state === 'OPEN' ? 'open' : state === 'CLOSED' ? 'closed' : 'none', head };
    },
    install: async (cwd, command) => {
      const r = await runProc(command, [], cwd, true);
      return { ok: r.code === 0, out: r.out };
    },
    build: async (cwd) => {
      const r = await runProc(cli.build, [], cwd, true);
      return { ok: r.code === 0, out: r.out };
    },
    callTool: async (name, args) => {
      const res = await fetch(`${site}/admin/api/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      if (!res.ok) throw new Error(`The agent endpoint answered ${res.status} for ${name}.`);
      const body = await res.json();
      if (body.error) throw new Error(`The agent endpoint refused ${name}: ${body.error.message ?? 'no reason given'}`);
      const text = body.result?.content?.[0]?.text ?? '';
      if (body.result?.isError) throw new Error(`The tool ${name} failed: ${tail(text, 300)}`);
      try { return JSON.parse(text); } catch { throw new Error(`The tool ${name} gave an answer this script could not read.`); }
    },
    // The status of a signed-out GET of one review page, redirects not followed. The gate answers 307 or 401.
    probe: async (path) => {
      const res = await fetch(`${reviewUrl}${path}`, { redirect: 'manual', headers: { 'cache-control': 'no-cache' } });
      return res.status;
    },
    deployedSha: async () => {
      try {
        const res = await fetch(`${reviewUrl}/admin/api/review/site`, { headers: { 'cache-control': 'no-cache' } });
        if (!res.ok) return null;
        const body = await res.json();
        return typeof body.sha === 'string' ? body.sha : null;
      } catch { return null; }
    },
    sleep: (ms) => new Promise(r => setTimeout(r, ms)),
    log: (line) => console.log(line),
    env,
  };
}

async function main(argv, env) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        site: { type: 'string' }, 'review-url': { type: 'string' }, install: { type: 'string', default: 'npm ci' }, build: { type: 'string', default: 'npm run build' },
        remote: { type: 'string', default: 'origin' }, main: { type: 'string', default: 'main' },
        gate: { type: 'string', default: 'copy' }, 'timeout-min': { type: 'string', default: '15' }, help: { type: 'boolean' },
      },
      allowPositionals: false,
    });
  } catch (err) {
    console.error(`${err.message}\n\n${USAGE}`);
    return 2;
  }
  const cli = parsed.values;
  if (cli.help) { console.log(USAGE); return 0; }
  const timeoutMin = Number(cli['timeout-min']);
  const problems = [];
  if (!cli.site || !/^https?:\/\//.test(cli.site)) problems.push('--site must be the live dashboard address, starting with https://');
  if (!cli['review-url'] || !/^https?:\/\//.test(cli['review-url'])) problems.push('--review-url must be the review site address, starting with https://');
  if (cli.gate !== 'copy' && cli.gate !== 'wired') problems.push('--gate must be copy or wired');
  if (!cli.install || !cli.install.trim()) problems.push('--install must be a command, or none');
  if (!Number.isFinite(timeoutMin) || timeoutMin <= 0) problems.push('--timeout-min must be a number above zero');
  if (!env.ANALYTICS_AGENT_KEY) problems.push('ANALYTICS_AGENT_KEY is not set in the environment');
  if (problems.length) { console.error(`${problems.join('\n')}\n\n${USAGE}`); return 2; }

  const result = await rebuild(
    { repo: process.cwd(), remote: cli.remote, main: cli.main, gate: cli.gate, install: cli.install, timeoutMin },
    realDeps(cli, env),
  );
  if (!result.pushed) { console.error(result.message); return 1; }
  return result.deployed && result.gateOk !== false ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).then(code => { process.exitCode = code; }, err => {
    console.error(`Stopped: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
