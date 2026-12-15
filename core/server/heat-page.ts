// The live page a heatmap names its rows from, read through the review board's guarded fetch (review-changes.ts fetchPage)
// and kept in this server's memory for a short while. A heatmap never waits on it for long and never fails because of it.
//   pageTree(q, env, origin, path, now)   the page as a tree (html-tree.ts), or null. Never throws.
// Null: the page took over PAGE_READ_MS in all, did not answer 200, is too large or nested to read, sent us to another
// page (its names are not this page's), or is /admin, /api or under them, which are never fetched. A running A/B test is
// read as its original page.
// A page is kept CACHE_MS and a null MISS_MS, at most CACHE_MAX of them, the oldest dropped first. Reads of the same page
// at the same moment share one fetch.
import { cleanHeatPath } from './heat.ts';
import { treeOf, type PageNode } from './html-tree.ts';
import { controlCookie, fetchPage } from './review-changes.ts';
import type { Env, Query } from './shared.ts';

export const PAGE_READ_MS = 4000;
export const CACHE_MS = 600_000;
export const MISS_MS = 60_000;
export const CACHE_MAX = 50;

interface Kept { until: number; tree: Promise<PageNode | null> }
const cache = new Map<string, Kept>();
export const clearPageCache = (): void => cache.clear();

/** The page a URL names, as heat rows write it. */
const pageOf = (url: string): string | null => cleanHeatPath(new URL(url).pathname);

/** /admin, /api and anything under them, with any dots, escapes and extra slashes worked out first. */
function offLimits(url: string): boolean {
  const path = new URL(url).pathname;
  let plain = path;
  try { plain = decodeURIComponent(path); } catch { /* a stray percent sign: the path as it is */ }
  return [path, plain].some(p => /^\/+(?:admin|api)(?:\/|$)/i.test(p));
}

async function readPage(q: Query, env: Env, url: string): Promise<PageNode | null> {
  const got = await fetchPage(env, url, await controlCookie(q, pageOf(url) ?? '/'), { timeoutMs: PAGE_READ_MS });
  if ('error' in got || got.status !== 200 || !got.url || pageOf(got.url) !== pageOf(url)) return null;
  return treeOf(got.html);
}

/** read, or null once PAGE_READ_MS is up or it fails. The fetch has its own timeout; this one covers the name lookup too. */
async function inTime(read: Promise<PageNode | null>): Promise<PageNode | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>(resolve => { timer = setTimeout(resolve, PAGE_READ_MS, null); });
  try { return await Promise.race([read, late]); } catch { return null; } finally { clearTimeout(timer); }
}

export async function pageTree(q: Query, env: Env, origin: string, path: string, now: Date): Promise<PageNode | null> {
  let url: string;
  try { url = new URL(origin + path).toString(); if (offLimits(url)) return null; } catch { return null; }
  const at = now.getTime(), have = cache.get(url);
  if (have && at < have.until) return have.tree;
  const kept: Kept = { until: at + CACHE_MS, tree: inTime(readPage(q, env, url)) };
  cache.delete(url);
  cache.set(url, kept);
  for (const oldest of cache.keys()) { if (cache.size <= CACHE_MAX) break; cache.delete(oldest); }
  const tree = await kept.tree;
  if (!tree) kept.until = at + MISS_MS;
  return tree;
}
