// What the review board shows about a pull request: its commits and files from GitHub, cached per head commit.
// The page comparison joins this file in a later task.
import { ConfigError, type Env, type Query } from './shared.ts';
import { gh, GitHubError } from './github.ts';
import { MAX_LISTED, readLog, saveLog, type PrLog } from './review-changes-store.ts';

/** The cached log for (pr, head), else GitHub's, saved. Null when GitHub settings are missing or GitHub fails; nothing is saved then. */
export async function prLog(q: Query, env: Env, pr: number, head: string, now: Date): Promise<PrLog | null> {
  const cached = await readLog(q, pr, head);
  if (cached) return cached;
  try {
    const g = gh(env);
    const [commits, files] = await Promise.all([g.prCommits(pr), g.prFiles(pr)]);
    const log: PrLog = { commits: commits.slice(0, MAX_LISTED), commitCount: commits.length, files: files.slice(0, MAX_LISTED), fileCount: files.length };
    await saveLog(q, pr, head, log, now);
    return log;
  } catch (err) {
    if (err instanceof ConfigError || err instanceof GitHubError) return null;
    throw err;
  }
}
