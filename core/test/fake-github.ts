// An in-memory GitHub for tests. Drive it by seeding `state`, then hand `fetch` to the code under test as env.fetch.
//   const g = fakeGitHub({ prs: [fakePr({ number: 7, head: 'aaa' })], prFiles: { 7: [{ name: 'a.md', status: 'added' }] } });
//   gh({ GITHUB_REPO: 'o/r', GITHUB_TOKEN: 't', fetch: g.fetch })
// Every ref that gets written lands in state.refWrites, so a test can assert that only review and review-build were touched.
import type { FileStatus, Pr } from '../server/github.ts';

export interface FakeState {
  /** Matched against the request path. */
  repo: string;
  /** Pull requests. `head` is the head commit sha. */
  prs: Pr[];
  /** Branch name to commit sha. Seed `main` here; review and review-build appear once written. */
  refs: Record<string, string>;
  /** Changed files per pull request number. */
  prFiles: Record<number, { name: string; status: FileStatus | 'copied' | 'changed'; additions?: number; deletions?: number }[]>;
  /** Commits per pull request number, oldest first as GitHub sends them; only the first 250 are served, as GitHub does.
   * An author written "name:Sam" has no account login, so only the commit's author name is sent. */
  prCommits: Record<number, { sha: string; message: string; author: string; at: string }[]>;
  /** Commit status contexts per sha, as the combined status endpoint lists them. */
  statuses: Record<string, { context: string; state: 'success' | 'pending' | 'failure' | 'error' }[]>;
  /** Deployments per sha, newest first, each with its newest status state and the ref it was made for (a branch name, or
   * refs/heads/<branch>; the sha itself when left out, as Vercel may name it). */
  deployments: Record<string, { id: number; state: string; ref?: string }[]>;
  /** Head shas whose merge into review-build answers 409. */
  conflicts: string[];
  /** Head shas already in review-build: merging them answers 204. Filled by successful merges. */
  merged: string[];
  /** File text per "ref:path", for example "review-build:vercel.json". */
  files: Record<string, string>;
  /** Files a head commit writes into the base when it is merged, per head sha: path to text. */
  headFiles: Record<string, Record<string, string>>;
  /** Every request answers 401. */
  unauthorized: boolean;
  /** Every ref write in order, create or update. */
  refWrites: { branch: string; sha: string; created: boolean }[];
}

export interface FakeCall { method: string; path: string; body: any }

export const fakePr = (over: Partial<Pr> & { number: number }): Pr => ({
  title: `PR ${over.number}`,
  url: `https://github.com/o/r/pull/${over.number}`,
  author: 'dev',
  draft: false,
  head: `sha-${over.number}`,
  headRepo: 'o/r',
  state: 'open',
  mergedAt: null,
  updatedAt: '2026-12-01T12:00:00Z',
  ...over
});

const reply = (status: number, body?: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(body ?? {}), { status, headers: { 'content-type': 'application/json' } });

export function fakeGitHub(seed: Partial<FakeState> = {}) {
  const state: FakeState = {
    repo: 'o/r', prs: [], refs: {}, prFiles: {}, prCommits: {}, statuses: {}, deployments: {}, conflicts: [], merged: [], files: {}, headFiles: {},
    unauthorized: false, refWrites: [], ...seed
  };
  const calls: FakeCall[] = [];
  let counter = 0;
  const blobOf = (text: string) => `blob-${text.length}-${[...text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;
  const prJson = (p: Pr) => ({
    number: p.number, title: p.title, html_url: p.url, user: { login: p.author }, draft: p.draft, state: p.state,
    merged_at: p.mergedAt, updated_at: p.updatedAt, head: { sha: p.head, repo: { full_name: p.headRepo } }
  });
  // Moving review-build starts it over: nothing is merged into it yet, and when it lands on main's commit it holds main's files.
  const movedRef = (branch: string, sha: string) => {
    if (branch !== 'review-build') return;
    state.merged = [];
    if (sha !== state.refs.main) return;
    for (const k of Object.keys(state.files)) if (k.startsWith('review-build:')) delete state.files[k];
    for (const [k, v] of Object.entries(state.files)) if (k.startsWith('main:')) state.files[`review-build:${k.slice(5)}`] = v;
  };
  const page = <T>(rows: T[], u: URL): T[] => {
    const per = Number(u.searchParams.get('per_page') || 30), n = Number(u.searchParams.get('page') || 1);
    return rows.slice((n - 1) * per, n * per);
  };

  const fakeFetch = (async (input: any, init: any = {}) => {
    const u = new URL(String(input));
    const method = String(init.method || 'GET');
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const prefix = `/repos/${state.repo}`;
    const path = u.pathname.startsWith(prefix) ? u.pathname.slice(prefix.length) : null;
    calls.push({ method, path: path === null ? u.pathname : path + u.search, body });
    if (path === null) return reply(404);
    if (state.unauthorized) return reply(401, { message: 'Bad credentials' });
    let m: RegExpMatchArray | null;

    if (method === 'GET' && path === '/pulls') {
      const want = u.searchParams.get('state');
      let rows = state.prs.filter(p => p.state === want);
      if (want === 'closed') rows = [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return reply(200, page(rows, u).map(prJson));
    }
    if (method === 'GET' && (m = path.match(/^\/pulls\/(\d+)\/files$/))) {
      return reply(200, page(state.prFiles[Number(m[1]!)] ?? [], u).map(f => ({ filename: f.name, status: f.status, additions: f.additions ?? 0, deletions: f.deletions ?? 0 })));
    }
    if (method === 'GET' && (m = path.match(/^\/pulls\/(\d+)\/commits$/))) {
      const rows = (state.prCommits[Number(m[1]!)] ?? []).slice(0, 250);
      return reply(200, page(rows, u).map(c => {
        const nameOnly = c.author.startsWith('name:');
        return { sha: c.sha, author: nameOnly ? null : { login: c.author }, commit: { message: c.message, author: { name: nameOnly ? c.author.slice(5) : c.author, date: c.at } } };
      }));
    }
    if (method === 'GET' && (m = path.match(/^\/commits\/([^/]+)\/status$/))) {
      return reply(200, { statuses: state.statuses[m[1]!] ?? [] });
    }
    if (method === 'GET' && path === '/deployments') {
      const sha = u.searchParams.get('sha') || '';
      return reply(200, page(state.deployments[sha] ?? [], u).map(d => ({ id: d.id, sha, ref: d.ref ?? sha })));
    }
    if (method === 'GET' && (m = path.match(/^\/deployments\/(\d+)\/statuses$/))) {
      const id = Number(m[1]!);
      const d = Object.values(state.deployments).flat().find(x => x.id === id);
      return reply(200, d ? [{ state: d.state }] : []);
    }
    if (method === 'GET' && (m = path.match(/^\/git\/ref\/heads\/(.+)$/))) {
      const sha = state.refs[m[1]!];
      return sha ? reply(200, { ref: `refs/heads/${m[1]!}`, object: { sha } }) : reply(404, { message: 'Not Found' });
    }
    if (method === 'POST' && path === '/git/refs') {
      const branch = String(body.ref).replace(/^refs\/heads\//, '');
      if (state.refs[branch]) return reply(422, { message: 'Reference already exists' });
      state.refs[branch] = body.sha;
      state.refWrites.push({ branch, sha: body.sha, created: true });
      movedRef(branch, body.sha);
      return reply(201, { ref: body.ref, object: { sha: body.sha } });
    }
    if (method === 'PATCH' && (m = path.match(/^\/git\/refs\/heads\/(.+)$/))) {
      if (!state.refs[m[1]!]) return reply(422, { message: 'Reference does not exist' });
      state.refs[m[1]!] = body.sha;
      state.refWrites.push({ branch: m[1]!, sha: body.sha, created: false });
      movedRef(m[1]!, body.sha);
      return reply(200, { ref: `refs/heads/${m[1]!}`, object: { sha: body.sha } });
    }
    if (method === 'POST' && path === '/merges') {
      if (!state.refs[body.base]) return reply(404, { message: 'Base does not exist' });
      if (state.conflicts.includes(body.head)) return reply(409, { message: 'Merge conflict' });
      if (state.merged.includes(body.head)) return reply(204);
      const sha = `merge-${++counter}`;
      state.merged.push(body.head);
      state.refs[body.base] = sha;
      for (const [path, text] of Object.entries(state.headFiles[body.head] ?? {})) state.files[`${body.base}:${path}`] = text;
      return reply(201, { sha });
    }
    if (method === 'GET' && (m = path.match(/^\/contents\/(.+)$/))) {
      const ref = u.searchParams.get('ref') || 'main';
      const text = state.files[`${ref}:${decodeURIComponent(m[1]!)}`];
      if (text === undefined) return reply(404, { message: 'Not Found' });
      return reply(200, { name: m[1]!, sha: blobOf(text), content: Buffer.from(text, 'utf8').toString('base64'), encoding: 'base64' });
    }
    if (method === 'PUT' && (m = path.match(/^\/contents\/(.+)$/))) {
      const key = `${body.branch}:${decodeURIComponent(m[1]!)}`;
      const have = state.files[key];
      if (have !== undefined && body.sha !== blobOf(have)) return reply(409, { message: 'sha does not match' });
      state.files[key] = Buffer.from(body.content, 'base64').toString('utf8');
      const sha = `commit-${++counter}`;
      state.refs[body.branch] = sha;
      return reply(have === undefined ? 201 : 200, { commit: { sha }, content: { sha: blobOf(state.files[key]) } });
    }
    return reply(404, { message: `fake-github has no route for ${method} ${path}` });
  }) as typeof fetch;

  return { fetch: fakeFetch, state, calls };
}
