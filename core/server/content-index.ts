// The site content index: the site's own pages, embedded, so briefs and suggestions can see what the site already
// covers and which pages to link. A Workstream 0 stub: similar() answers an empty list until Workstream 5 replaces
// this file's body, so briefs (Workstream 2) can call it now.
import type { Env, Query } from './shared.ts';

/** The k pages closest to the text, best first, scored 0 to 1. Empty when there is no index (no embeddings key). */
export async function similar(_q: Query, _env: Env, _text: string, _k: number): Promise<Array<{ url: string; score: number }>> {
  return [];
}
