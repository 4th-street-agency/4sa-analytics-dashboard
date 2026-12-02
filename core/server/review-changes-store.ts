// Stored review results: what changed on a page of a pull request (one row per PR page, the last one before a merge
// survives) and the commits and files of a pull request at one head. Written by the live dashboard's compare, read by
// the board and by the review deploy, which never fetches a page.
import type { Query } from './shared.ts';
import type { FileStatus } from './github.ts';
import type { Bullet } from './review-blocks.ts';
import { keyOf } from './page-map.ts';

export type ChangeState = 'ready' | 'new_page' | 'no_change' | 'not_built' | 'error';

export interface PageResult {
  state: ChangeState;
  message: string | null;
  bullets: Bullet[];
  /** How many bullets are removals, for the overlay's chip. */
  removed: number;
  others: number[];
  behind: boolean;
  comparedAt: string | null;
}

export interface ChangesKey { pr: number; path: string; head: string; build: string }

export interface Commit { sha: string; message: string; author: string; at: string }
export interface FileChange { name: string; status: FileStatus; additions: number; deletions: number }
export interface PrLog { commits: Commit[]; commitCount: number; files: FileChange[]; fileCount: number }

export const MAX_BULLETS = 200;
export const MAX_LISTED = 20;

const asJson = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);

/** Stores one result and deletes the PR page's other rows, so one row per PR page is kept. */
export async function saveChanges(q: Query, key: ChangesKey, result: PageResult, now: Date): Promise<void> {
  const path = keyOf(key.path);
  const kept: PageResult = { ...result, bullets: result.bullets.slice(0, MAX_BULLETS) };
  await q(
    `INSERT INTO a_review_changes (pr, path, head, build, result, compared_at) VALUES ($1::int, $2::text, $3::text, $4::text, $5::jsonb, $6::timestamptz)
     ON CONFLICT (pr, path, head, build) DO UPDATE SET result = EXCLUDED.result, compared_at = EXCLUDED.compared_at`,
    [key.pr, path, key.head, key.build, JSON.stringify(kept), now.toISOString()]);
  await q(`DELETE FROM a_review_changes WHERE pr = $1::int AND path = $2::text AND NOT (head = $3::text AND build = $4::text)`,
    [key.pr, path, key.head, key.build]);
}

export async function readChanges(q: Query, key: ChangesKey): Promise<PageResult | null> {
  const r = (await q(`SELECT result FROM a_review_changes WHERE pr = $1::int AND path = $2::text AND head = $3::text AND build = $4::text`,
    [key.pr, keyOf(key.path), key.head, key.build]))[0];
  return r ? asJson(r.result) as PageResult : null;
}

/** The PR page's stored result at any head and build (a Shipped card). */
export async function readLastChanges(q: Query, pr: number, path: string): Promise<PageResult | null> {
  const r = (await q(`SELECT result FROM a_review_changes WHERE pr = $1::int AND path = $2::text ORDER BY compared_at DESC LIMIT 1`, [pr, keyOf(path)]))[0];
  return r ? asJson(r.result) as PageResult : null;
}

/** The newest result for a build and page, from any PR (the review deploy). */
export async function readBuildChanges(q: Query, build: string, path: string): Promise<PageResult | null> {
  const r = (await q(`SELECT result FROM a_review_changes WHERE build = $1::text AND path = $2::text ORDER BY compared_at DESC LIMIT 1`, [build, keyOf(path)]))[0];
  return r ? asJson(r.result) as PageResult : null;
}

/** Stores a PR's log at one head and deletes the PR's other heads. At most 20 commits and files are kept, the counts stay. */
export async function saveLog(q: Query, pr: number, head: string, log: PrLog, now: Date): Promise<void> {
  const kept: PrLog = { ...log, commits: log.commits.slice(0, MAX_LISTED), files: log.files.slice(0, MAX_LISTED) };
  await q(
    `INSERT INTO a_review_pr_log (pr, head, log, fetched_at) VALUES ($1::int, $2::text, $3::jsonb, $4::timestamptz)
     ON CONFLICT (pr, head) DO UPDATE SET log = EXCLUDED.log, fetched_at = EXCLUDED.fetched_at`,
    [pr, head, JSON.stringify(kept), now.toISOString()]);
  await q(`DELETE FROM a_review_pr_log WHERE pr = $1::int AND head <> $2::text`, [pr, head]);
}

export async function readLog(q: Query, pr: number, head: string): Promise<PrLog | null> {
  const r = (await q(`SELECT log FROM a_review_pr_log WHERE pr = $1::int AND head = $2::text`, [pr, head]))[0];
  return r ? asJson(r.log) as PrLog : null;
}
