// The site content index: the site's own pages, embedded, so briefs and suggestions can see what the site already
// covers and which pages to link. Off until embeddings have a route (MONID_API_KEY, or OPENAI_API_KEY or GEMINI_API_KEY
// as an override), so a small database is not filled by default. No pgvector: similarity is computed here, on vectors
// from one model.
//   similar(q, env, text, k)   the k pages closest to the text, best first, scored 0 to 1 (cosine; the best chunk of each
//                              page), or [] when there is no key or no index. Only chunks made by the model that embeds
//                              the text are compared. An embeddings failure also reads as [], so a brief still builds.
//   indexJob                   the `content-index` job, weekly: pages from the sitemap, chunked at about 800 words,
//                              embedded and stored in a_content_chunks. A re-index replaces a page's chunks. It does a
//                              batch a run and says more when pages are left. A failure is thrown, so the run is
//                              recorded as failed on the Embeddings row in Settings > Connections.
// Sitemap and page fetches go through guarded-fetch.ts (env.fetch, every hop checked). At most MAX_PAGES pages are indexed, at most MAX_CHUNKS chunks each.
import { configured } from './keys.ts';
import { embed, modelFor } from './embed.ts';
import { guardedFetch } from './guarded-fetch.ts';
import { registerJob, type Job, type JobContext } from './jobs.ts';
import { readSettings } from './prompts.ts';
import { nowOf, type Env, type Query, type Row } from './shared.ts';

export const MAX_PAGES = 100;
export const MAX_CHUNKS = 12;
export const CHUNK_WORDS = 800;
const MIN_WORDS = 30;
const PAGES_PER_RUN = 25;
const FRESH_MS = 6 * 86_400_000;
const FETCH_MS = 15_000;
const MAX_HTML = 2_000_000;
const URL_MAX = 2000;

const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';

// ---------- Similar pages ----------

const vector = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number) : typeof v === 'string' ? v.replace(/^[{[]|[}\]]$/g, '').split(',').map(Number) : []);

function cosine(a: number[], b: number[]): number {
  let dot = 0, x = 0, y = 0;
  for (let i = 0; i < a.length && i < b.length; i++) { dot += a[i]! * b[i]!; x += a[i]! * a[i]!; y += b[i]! * b[i]!; }
  return x > 0 && y > 0 ? dot / Math.sqrt(x * y) : 0;
}

/** The k pages closest to the text, best first. See the top of this file. */
export async function similar(q: Query, env: Env, text: string, k: number): Promise<Array<{ url: string; score: number }>> {
  const want = Math.max(0, Math.min(50, Math.floor(Number(k) || 0)));
  if (!want || !String(text || '').trim() || !configured(env, 'embeddings')) return [];
  try {
    const e = await embed(env, [String(text).slice(0, 8000)], { kind: 'query' });
    if (!e) return [];
    const rows = await q(`SELECT url, embedding FROM a_content_chunks WHERE model = $1::text`, [e.model]);
    const best = new Map<string, number>();
    for (const r of rows) {
      const s = cosine(e.vectors[0]!, vector(r.embedding)), u = String(r.url);
      if (s > (best.get(u) ?? -Infinity)) best.set(u, s);
    }
    return [...best.entries()].map(([url, s]) => ({ url, score: Math.round(Math.max(0, Math.min(1, s)) * 10_000) / 10_000 }))
      .sort((a, b) => b.score - a.score || a.url.localeCompare(b.url)).slice(0, want);
  } catch (err) {
    if (missingTable(err)) return [];
    console.error(`analytics: content index search failed: ${err instanceof Error ? err.message.slice(0, 200) : 'error'}`);
    return [];
  }
}

// ---------- Reading pages ----------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: '...' };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') { const n = e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : ' '; }
  return ENTITIES[e.toLowerCase()] ?? m;
});

/** The page's title and its readable text: main content when there is a main element, scripts and menus left out. */
export function readPage(html: string): { title: string; text: string } {
  const src = String(html).slice(0, MAX_HTML);
  const title = decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(src)?.[1] ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 200);
  const main = /<main[\s>][\s\S]*?<\/main>/i.exec(src)?.[0] ?? /<body[\s>][\s\S]*<\/body>/i.exec(src)?.[0] ?? src;
  const text = decode(main
    .replace(/<(script|style|noscript|svg|template|head|nav|footer|aside|form|iframe)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  return { title, text };
}

/** Text in chunks of at most `size` words, each starting with the page title for context. At most MAX_CHUNKS. */
export function chunkWords(title: string, text: string, size = CHUNK_WORDS): string[] {
  const words = text.split(/\s+/).filter(Boolean), out: string[] = [];
  for (let i = 0; i < words.length && out.length < MAX_CHUNKS; i += size) out.push((title ? title + '\n\n' : '') + words.slice(i, i + size).join(' '));
  return out;
}

// ---------- Sitemap ----------

const SKIP = /\.(pdf|jpe?g|png|gif|svg|webp|avif|zip|xml|json|txt|css|js|mp4|mov|ico)$/i;
const locs = (xml: string) => [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s][^<\]]*?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map(m => decode(m[1]!.trim()));
const host = (u: string) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };

async function getText(env: Env, url: string): Promise<{ status: number; body: string }> {
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), FETCH_MS);
  try {
    // Every hop of a redirect is checked (guarded-fetch.ts): a sitemap cannot send the server to its own network.
    const res = await guardedFetch(env, url, { headers: { accept: 'text/html,application/xml;q=0.9,*/*;q=0.5', 'user-agent': 'AnalyticsContentIndex/1' }, signal: ac.signal });
    if (!res) return { status: 0, body: '' };
    return { status: res.status, body: res.ok ? await res.text() : '' };
  } catch {
    return { status: 0, body: '' };
  } finally {
    clearTimeout(timer);
  }
}

/** The site's own pages from /sitemap.xml, following a sitemap index one level down. Throws when no sitemap can be read. */
export async function sitemapPages(env: Env, domain: string): Promise<string[]> {
  const root = `https://${domain}/sitemap.xml`, own = host(root);
  const first = await getText(env, root);
  if (!first.body) throw new Error(`The sitemap at ${root} could not be read${first.status ? ` (${first.status})` : ''}.`);
  const pages: string[] = [];
  const take = (xml: string) => { for (const u of locs(xml)) if (!/<sitemap/i.test(u)) pages.push(u); };
  if (/<sitemapindex/i.test(first.body)) {
    for (const child of locs(first.body).filter(u => host(u) === own).slice(0, 5)) {
      const r = await getText(env, child);
      if (r.body) take(r.body);
    }
  } else take(first.body);
  const seen = new Set<string>(), out: string[] = [];
  for (const raw of pages) {
    let u: URL;
    try { u = new URL(raw); } catch { continue; }
    u.hash = '';
    const s = u.toString();
    if (!/^https?:$/.test(u.protocol) || host(s) !== own || s.length > URL_MAX || SKIP.test(u.pathname) || seen.has(s)) continue;
    seen.add(s); out.push(s);
  }
  if (!out.length) throw new Error('The sitemap lists no pages on this site.');
  return out;
}

// ---------- The job ----------

async function storePage(q: Query, env: Env, url: string, texts: string[], model: string, vectors: number[][]): Promise<void> {
  const at = nowOf(env).toISOString();
  for (let i = 0; i < texts.length; i++) {
    await q(
      `INSERT INTO a_content_chunks (url, chunk, text, model, embedding, indexed_at) VALUES ($1::text, $2::int, $3::text, $4::text, $5::real[], $6::timestamptz)
       ON CONFLICT (url, chunk) DO UPDATE SET text = EXCLUDED.text, model = EXCLUDED.model, embedding = EXCLUDED.embedding, indexed_at = EXCLUDED.indexed_at`,
      [url, i, texts[i], model, vectors[i], at]
    );
  }
  // The page may have shrunk: chunks beyond the new count go.
  await q(`DELETE FROM a_content_chunks WHERE url = $1::text AND chunk >= $2::int`, [url, texts.length]);
}

async function run({ q, env, request, deadline }: JobContext): Promise<{ more: boolean; note: string }> {
  const model = modelFor(env);
  if (!model) return { more: false, note: 'No embeddings key.' };
  const domain = (await readSettings(q, env, request)).domain;
  if (!domain) return { more: false, note: 'The site has no domain set, so there is no sitemap to read.' };
  const all = await sitemapPages(env, domain), urls = all.slice(0, MAX_PAGES);
  const have = new Map((await q(
    `SELECT url, min(indexed_at) AS oldest, bool_and(model = $1::text) AS same FROM a_content_chunks GROUP BY url`, [model]
  )).map((r: Row) => [String(r.url), r]));
  const cutoff = nowOf(env).getTime() - FRESH_MS;
  const due = urls.filter(u => { const r = have.get(u); return !r || !r.same || new Date(r.oldest as string).getTime() < cutoff; });
  let done = 0, chunks = 0, empty = 0, unread = 0;
  for (const url of due) {
    if (done + empty + unread >= PAGES_PER_RUN || Date.now() + 20_000 > deadline) break;
    const page = await getText(env, url);
    if (page.status === 404 || page.status === 410) { await q(`DELETE FROM a_content_chunks WHERE url = $1::text`, [url]); unread++; continue; }
    if (!page.body) { unread++; continue; }
    const { title, text } = readPage(page.body);
    if (text.split(/\s+/).filter(Boolean).length < MIN_WORDS) { await q(`DELETE FROM a_content_chunks WHERE url = $1::text`, [url]); empty++; continue; }
    const texts = chunkWords(title, text), e = await embed(env, texts);
    if (!e) return { more: false, note: 'No embeddings key.' };
    await storePage(q, env, url, texts, e.model, e.vectors);
    done++; chunks += texts.length;
  }
  const left = due.length - (done + empty + unread);
  // Once every page is current, pages the sitemap no longer lists leave the index.
  if (left <= 0) await q(`DELETE FROM a_content_chunks WHERE NOT (url = ANY($1::text[]))`, [all]);
  const note = `${done} ${done === 1 ? 'page' : 'pages'} indexed, ${chunks} ${chunks === 1 ? 'chunk' : 'chunks'}${empty ? `, ${empty} with too little text` : ''}${unread ? `, ${unread} that could not be read` : ''}. ${urls.length - due.length + done} of ${urls.length} current.`;
  return { more: left > 0, note };
}

export const indexJob: Job = { id: 'content-index', every: 'weekly', enabled: env => configured(env, 'embeddings'), run };
registerJob(indexJob);
