// A small GitHub REST client for the review board. It uses fetch (env.fetch when set, for tests) and no package.
// The only refs it will ever write are refs/heads/review and refs/heads/review-build; setRef throws before any request otherwise.
import { ConfigError, type Env } from './shared.ts';

export const TOKEN_REJECTED = 'GitHub stopped accepting the token. Create a new one in Settings.';
/** A request (or its body) that took longer than TIMEOUT_MS: a GitHubError with status 0 and this message. */
export const GITHUB_TIMEOUT = 'GitHub did not answer in time.';
const TIMEOUT_MS = 15000;
const isTimeout = (err: unknown): boolean => {
  const name = (err as { name?: unknown } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
};
/** The review-build branch, by name or by full ref; its deploys are skipped and never stand for the review deploy. */
const isReviewBuildRef = (ref: unknown): boolean => ref === 'review-build' || ref === 'refs/heads/review-build';

export class GitHubError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface Pr {
  number: number;
  title: string;
  url: string;
  author: string;
  draft: boolean;
  /** The head commit sha. */
  head: string;
  /** The repository the head lives in, "owner/name". Fork pull requests carry another repository here. */
  headRepo: string;
  state: 'open' | 'closed';
  mergedAt: string | null;
  updatedAt: string;
}

export type FileStatus = 'added' | 'modified' | 'removed' | 'renamed';
export interface PrFile { name: string; status: FileStatus; additions: number; deletions: number }
export type PreviewState = 'success' | 'pending' | 'failure' | 'none';
export type MergeResult = { ok: true; sha: string } | { ok: false; conflict: true };

const WRITABLE = ['review', 'review-build'];
const API = 'https://api.github.com';
const MAX_FILES = 3000;

type Json = Record<string, any>;

const fileStatus = (s: unknown): FileStatus => {
  if (s === 'added' || s === 'copied') return 'added';
  if (s === 'removed') return 'removed';
  if (s === 'renamed') return 'renamed';
  return 'modified';
};

const toPr = (p: Json): Pr => ({
  number: Number(p.number),
  title: String(p.title ?? ''),
  url: String(p.html_url ?? ''),
  author: String(p.user?.login ?? ''),
  draft: p.draft === true,
  head: String(p.head?.sha ?? ''),
  headRepo: String(p.head?.repo?.full_name ?? ''),
  state: p.state === 'closed' ? 'closed' : 'open',
  mergedAt: p.merged_at ? String(p.merged_at) : null,
  updatedAt: String(p.updated_at ?? '')
});

export function gh(env: Env) {
  const repo = String(env.GITHUB_REPO ?? '').trim();
  const token = env.GITHUB_TOKEN;
  if (!repo) throw new ConfigError('GITHUB_REPO is not set.');
  if (!token) throw new ConfigError('GITHUB_TOKEN is not set.');
  const doFetch: typeof fetch = env.fetch ?? fetch;

  /** One request, given TIMEOUT_MS for the answer and its body. Returns the status and parsed body; throws GitHubError for
   * 401, for a timeout (status 0, GITHUB_TIMEOUT) and, unless allowed, any other non-2xx. */
  async function call(method: string, path: string, body?: unknown, allow: number[] = []): Promise<{ status: number; data: any }> {
    let res: Response;
    let data: any = null;
    try {
      res = await doFetch(`${API}/repos/${repo}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      if (res.status === 401) throw new GitHubError(TOKEN_REJECTED, 401);
      if (res.status !== 204) {
        try { data = await res.json(); } catch (err) { if (isTimeout(err)) throw err; data = null; }
      }
    } catch (err) {
      if (isTimeout(err)) throw new GitHubError(GITHUB_TIMEOUT, 0);
      throw err;
    }
    if (!res.ok && !allow.includes(res.status)) throw new GitHubError(`GitHub answered ${res.status} for ${method} ${path.split('?')[0]}.`, res.status);
    return { status: res.status, data };
  }

  /** The newest deployment of a commit that was not made for review-build, by its newest status. */
  async function deployState(sha: string): Promise<PreviewState> {
    const deps = (await call('GET', `/deployments?sha=${encodeURIComponent(sha)}&per_page=30`)).data;
    const dep: Json | undefined = Array.isArray(deps) ? deps.find((d: Json) => !isReviewBuildRef(d?.ref)) : undefined;
    if (!dep) return 'none';
    const sts = (await call('GET', `/deployments/${dep.id}/statuses?per_page=1`)).data;
    const state = String((Array.isArray(sts) ? sts[0] : undefined)?.state ?? '');
    if (state === 'success') return 'success';
    if (state === 'failure' || state === 'error') return 'failure';
    return 'pending';
  }

  async function refSha(branch: 'main' | 'review' | 'review-build'): Promise<string | null> {
    const r = await call('GET', `/git/ref/heads/${branch}`, undefined, [404]);
    return r.status === 404 ? null : String(r.data?.object?.sha ?? '') || null;
  }

  return {
    async openPrs(): Promise<Pr[]> {
      const out: Pr[] = [];
      for (let page = 1; page <= 30; page++) {
        const { data } = await call('GET', `/pulls?state=open&per_page=100&page=${page}`);
        const rows: Json[] = Array.isArray(data) ? data : [];
        out.push(...rows.map(toPr));
        if (rows.length < 100) break;
      }
      return out;
    },

    async recentlyClosed(sinceIso: string): Promise<Pr[]> {
      const since = Date.parse(sinceIso);
      const out: Pr[] = [];
      for (let page = 1; page <= 30; page++) {
        const { data } = await call('GET', `/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`);
        const rows: Json[] = Array.isArray(data) ? data : [];
        let older = false;
        for (const row of rows) {
          if (Date.parse(String(row.updated_at)) < since) { older = true; break; }
          out.push(toPr(row));
        }
        if (older || rows.length < 100) break;
      }
      return out;
    },

    async prFiles(n: number): Promise<PrFile[]> {
      const out: PrFile[] = [];
      for (let page = 1; page <= MAX_FILES / 100; page++) {
        const { data } = await call('GET', `/pulls/${n}/files?per_page=100&page=${page}`);
        const rows: Json[] = Array.isArray(data) ? data : [];
        for (const row of rows) {
          out.push({ name: String(row.filename), status: fileStatus(row.status), additions: Number(row.additions) || 0, deletions: Number(row.deletions) || 0 });
        }
        if (rows.length < 100) break;
      }
      return out.slice(0, MAX_FILES);
    },

    /** A pull request's commits, newest first. GitHub lists at most 250, oldest first, so three pages of 100 cover them. */
    async prCommits(n: number): Promise<{ sha: string; message: string; author: string; at: string }[]> {
      const out: { sha: string; message: string; author: string; at: string }[] = [];
      for (let page = 1; page <= 3; page++) {
        const { data } = await call('GET', `/pulls/${n}/commits?per_page=100&page=${page}`);
        const rows: Json[] = Array.isArray(data) ? data : [];
        for (const row of rows) {
          out.push({
            sha: String(row.sha ?? ''),
            message: String(row.commit?.message ?? ''),
            author: String(row.author?.login ?? row.commit?.author?.name ?? ''),
            at: String(row.commit?.author?.date ?? '')
          });
        }
        if (rows.length < 100) break;
      }
      return out.reverse();
    },

    async previewState(sha: string): Promise<PreviewState> {
      const { data } = await call('GET', `/commits/${sha}/status?per_page=100`);
      const vercel: Json[] = (Array.isArray(data?.statuses) ? data.statuses : []).filter((s: Json) => String(s.context ?? '').startsWith('Vercel'));
      if (vercel.length) {
        const states = vercel.map(s => String(s.state));
        if (states.some(s => s === 'failure' || s === 'error')) return 'failure';
        if (states.some(s => s === 'pending')) return 'pending';
        return 'success';
      }
      // review and review-build can point at one commit; a skipped review-build deploy must not stand for the review deploy.
      return deployState(sha);
    },

    /** The review deploy's state for a commit. review and review-build share the gate commit and commit statuses are keyed
     * by sha, so only deployments are read, and only those not made for review-build (by name or by full ref). Used to
     * confirm a published build; previewState stays for PR heads. */
    deployState,

    refSha,

    /** Creates or force-updates refs/heads/review or refs/heads/review-build. Any other branch throws before any request. */
    async setRef(branch: 'review' | 'review-build', sha: string): Promise<void> {
      if (!WRITABLE.includes(branch)) throw new GitHubError(`Refusing to write the branch "${String(branch)}". Only review and review-build may be written.`, 0);
      const exists = await refSha(branch);
      if (exists === null) await call('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha });
      else await call('PATCH', `/git/refs/heads/${branch}`, { sha, force: true });
    },

    async merge(base: 'review-build', headSha: string, message: string): Promise<MergeResult> {
      // A merge moves its base ref, so it gets the same guard as setRef.
      if (base !== 'review-build') throw new GitHubError(`Refusing to merge into the branch "${String(base)}".`, 0);
      const r = await call('POST', '/merges', { base, head: headSha, commit_message: message }, [409]);
      if (r.status === 409) return { ok: false, conflict: true };
      if (r.status === 204) return { ok: true, sha: (await refSha(base)) ?? '' };
      return { ok: true, sha: String(r.data?.sha ?? '') };
    },

    async readFile(path: 'vercel.json', ref: 'review-build'): Promise<{ text: string; sha: string } | null> {
      const r = await call('GET', `/contents/${path}?ref=${ref}`, undefined, [404]);
      if (r.status === 404) return null;
      return { text: Buffer.from(String(r.data?.content ?? ''), 'base64').toString('utf8'), sha: String(r.data?.sha ?? '') };
    },

    async writeFile(path: 'vercel.json', branch: 'review-build', text: string, blobSha: string | null, message: string): Promise<string> {
      if (branch !== 'review-build') throw new GitHubError(`Refusing to write to the branch "${String(branch)}".`, 0);
      const body: Json = { message, content: Buffer.from(text, 'utf8').toString('base64'), branch };
      if (blobSha) body.sha = blobSha;
      const r = await call('PUT', `/contents/${path}`, body);
      return String(r.data?.commit?.sha ?? '');
    },

    /** The first of these file names that exists at the ref, or null. */
    async hasConfigFile(ref: string, names: string[]): Promise<string | null> {
      for (const name of names) {
        const r = await call('GET', `/contents/${name}?ref=${encodeURIComponent(ref)}`, undefined, [404]);
        if (r.status !== 404) return name;
      }
      return null;
    }
  };
}

export type GitHub = ReturnType<typeof gh>;
