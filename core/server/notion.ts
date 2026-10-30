// Push to Notion and read back, ported from the Search Dashboard's notion/adapter.ts and notion/watch.ts. Every call
// goes to Notion's REST API through env.fetch, on the site's own integration (NOTION_TOKEN). The team picks the
// database on the Suggestions page; its property names are mapped by reading it, so the team keeps its own database.
//   listDatabases(env)               the databases the integration can see
//   inspect(env, database)           a database's title and its mapped properties: the title property, a status (a
//                                    status property, or a select named status, stage, state or workflow), a date and a
//                                    URL property (each preferring a name that says publish, live, due and so on)
//   chooseDatabase(q, env, raw)      inspects it and stores the choice and mapping in a_notion
//   push(q, env, gapId, origin?)     creates a draft page with the brief as blocks, sets a_gaps.notion_page_id
//   watchJob                         the daily 'notion-watch' job: a pushed page whose status is one of PUBLISHED_VALUES
//                                    moves its suggestion to published (measure.ts markPublished), once
// A failure is said plainly and kept in a_notion.error for the Connections row: an integration not shared with the
// database, a token Notion refuses. The token is never part of any message.
import { briefFor } from './brief.ts';
import { configured } from './keys.ts';
import { registerJob, type Job } from './jobs.ts';
import { markPublished } from './measure.ts';
import type { Env, Query, Row } from './shared.ts';

export const NOTION_API = 'https://api.notion.com/v1';
export const NOTION_VERSION = '2022-06-28';
/** Status values that mean the page is live. Matched without case or surrounding spaces. */
export const PUBLISHED_VALUES = ['published', 'live', 'complete', 'completed', 'done', 'shipped'];
const CALL_MS = 15_000;
const MAX_TEXT = 2_000;
const BLOCKS_PER_CALL = 100;
const WATCH_MAX = 100;

export class NotionError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const SHARE = 'In Notion, open the database, choose Connections, and add the integration whose token is NOTION_TOKEN.';
function plain(status: number, code: string, what: 'database' | 'page' | 'call'): string {
  if (status === 401) return 'Notion refused NOTION_TOKEN. Check the token in the hosting settings; it may have been revoked.';
  if (status === 404 || code === 'object_not_found') return what === 'page'
    ? 'The Notion integration cannot see that page any more. It may have been deleted, or the database is no longer shared with the integration.'
    : `The Notion integration cannot see that database. ${SHARE}`;
  if (status === 403 || code === 'restricted_resource') return `The Notion integration is not allowed to do that. ${SHARE}`;
  if (status === 429) return 'Notion is limiting requests right now. Try again in a minute.';
  if (status === 400 && code === 'validation_error') return 'Notion did not accept the page. A property in the database may have changed; pick the database again.';
  return `Notion answered with an error (${status}). Try again later.`;
}

async function notion(env: Env, method: 'GET' | 'POST' | 'PATCH', path: string, body: unknown, what: 'database' | 'page' | 'call' = 'call'): Promise<any> {
  const token = String(env.NOTION_TOKEN || '').trim();
  if (!token) throw new NotionError(409, 'Add NOTION_TOKEN, the team\'s own Notion integration token, in the hosting settings first.');
  const f = env.fetch || fetch;
  let res: Response;
  try {
    res = await f(`${NOTION_API}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'notion-version': NOTION_VERSION, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(CALL_MS)
    });
  } catch {
    throw new NotionError(502, 'Notion could not be reached. Try again later.');
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new NotionError(res.status, plain(res.status, String(data?.code || ''), what));
  return data;
}

// ---------- Databases ----------
const text = (rich: unknown) => (Array.isArray(rich) ? rich.map(r => String((r as Row)?.plain_text ?? (r as { text?: { content?: string } })?.text?.content ?? '')).join('') : '').trim();

/** A database id from an id with or without hyphens, or from a link to it. Null when there is none. */
export function databaseIdOf(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  const path = s.split(/[?#]/)[0]!;
  const hits = path.replace(/-/g, '').match(/[0-9a-f]{32}/gi);
  const hex = hits ? hits[hits.length - 1]!.toLowerCase() : null;
  return hex ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` : null;
}

export interface Mapping { id: string; title: string; titleProp: string; statusProp?: string; dateProp?: string; urlProp?: string }

const norm = (s: string) => s.trim().toLowerCase();
const STATUS_NAMES = ['status', 'stage', 'state', 'workflow'];
function pick(props: Array<{ name: string; type: string }>, type: string, prefer: RegExp): string | undefined {
  const of = props.filter(p => p.type === type);
  return (of.find(p => prefer.test(p.name)) || of[0])?.name;
}

export async function inspect(env: Env, database: string): Promise<Mapping> {
  const id = databaseIdOf(database);
  if (!id) throw new NotionError(400, 'Paste the link to the database, or its id: 32 letters and digits.');
  const db = await notion(env, 'GET', `/databases/${id}`, undefined, 'database');
  const props = Object.entries((db?.properties || {}) as Record<string, { name?: string; type?: string }>).map(([k, p]) => ({ name: String(p?.name || k), type: String(p?.type || '') }));
  const titleProp = props.find(p => p.type === 'title')?.name;
  if (!titleProp) throw new NotionError(400, 'That database has no title property, so pages cannot be added to it.');
  const statusProp = props.find(p => p.type === 'status')?.name || props.find(p => p.type === 'select' && STATUS_NAMES.includes(norm(p.name)))?.name;
  const m: Mapping = { id: String(db.id || id), title: text(db.title) || 'Untitled database', titleProp };
  if (statusProp) m.statusProp = statusProp;
  const dateProp = pick(props, 'date', /publish|due|target|date/i), urlProp = pick(props, 'url', /publish|live|url|link/i);
  if (dateProp) m.dateProp = dateProp;
  if (urlProp) m.urlProp = urlProp;
  return m;
}

export async function listDatabases(env: Env): Promise<Array<{ id: string; title: string; url: string | null }>> {
  const r = await notion(env, 'POST', '/search', { filter: { property: 'object', value: 'database' }, page_size: 50 });
  return (Array.isArray(r?.results) ? r.results : []).filter((d: Row) => d && d.object === 'database')
    .map((d: Row) => ({ id: String(d.id), title: text(d.title) || 'Untitled database', url: typeof d.url === 'string' ? d.url : null }));
}

/** Keeps the last Notion failure for the Connections row, or clears it after a success. */
export async function noteError(q: Query, message: string | null): Promise<void> {
  await q(`UPDATE a_notion SET error = $1::text WHERE id = 1`, [message ? message.slice(0, 500) : null]);
}

export async function chooseDatabase(q: Query, env: Env, raw: unknown): Promise<Mapping> {
  let m: Mapping;
  try { m = await inspect(env, String(raw ?? '')); } catch (err) {
    if (err instanceof NotionError && err.status !== 400) await noteError(q, err.message);
    throw err;
  }
  await q(
    `UPDATE a_notion SET database_id = $1::text, database_title = $2::text, title_prop = $3::text, status_prop = $4::text, date_prop = $5::text, url_prop = $6::text, error = NULL WHERE id = 1`,
    [m.id, m.title, m.titleProp, m.statusProp ?? null, m.dateProp ?? null, m.urlProp ?? null]
  );
  return m;
}

// ---------- Markdown to blocks ----------
// Deliberately small: headings, lists, quotes and paragraphs. Notion caps a rich text at 2,000 characters, so a long
// paragraph is split rather than refused.
function rich(content: string) {
  const out = [];
  for (let i = 0; i < Math.max(content.length, 1); i += MAX_TEXT) out.push({ type: 'text', text: { content: content.slice(i, i + MAX_TEXT) } });
  return out;
}
const block = (type: string, content: string) => ({ object: 'block', type, [type]: { rich_text: rich(content) } });

export function markdownToBlocks(markdown: string): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  for (const raw of markdown.split(/\n{2,}/)) {
    const b = raw.trim();
    if (!b) continue;
    const h = /^(#{1,3})\s+(.*)$/.exec(b);
    if (h && !b.includes('\n')) { blocks.push(block(`heading_${h[1]!.length}`, h[2]!)); continue; }
    const lines = b.split('\n');
    if (lines.every(l => /^[-*]\s+/.test(l))) { for (const l of lines) blocks.push(block('bulleted_list_item', l.replace(/^[-*]\s+/, '').trim())); continue; }
    if (lines.every(l => /^\d+\.\s+/.test(l))) { for (const l of lines) blocks.push(block('numbered_list_item', l.replace(/^\d+\.\s+/, '').trim())); continue; }
    if (lines.every(l => l.startsWith('>'))) { blocks.push(block('quote', lines.map(l => l.replace(/^>\s?/, '')).join('\n'))); continue; }
    blocks.push(block('paragraph', b));
  }
  return blocks;
}

// ---------- Push ----------
type Fail = { ok: false; status: number; message: string };

/**
 * Creates a draft page for a suggestion in the chosen database: its title, its target date when the database has a
 * date property, and the brief as blocks (more than 100 go in batches). The status is left to the database's default.
 * markdown replaces the built brief (agents may push their own). A suggestion is pushed once.
 */
export async function push(q: Query, env: Env, gapId: number, origin?: string, markdown?: string): Promise<({ ok: true; pageId: string; url: string }) | Fail> {
  if (!configured(env, 'notion')) return { ok: false, status: 409, message: 'Add NOTION_TOKEN, the team\'s own Notion integration token, in the hosting settings first.' };
  const g = (await q(`SELECT id, title, target_date::text AS target_date, notion_page_id FROM a_gaps WHERE id = $1::bigint`, [gapId]))[0];
  if (!g) return { ok: false, status: 404, message: 'That suggestion no longer exists. Reload the page.' };
  if (g.notion_page_id) return { ok: false, status: 409, message: 'This suggestion is already in Notion.' };
  const n = (await q(`SELECT database_id, title_prop, date_prop FROM a_notion WHERE id = 1`, []))[0];
  if (!n?.database_id || !n.title_prop) return { ok: false, status: 409, message: 'Pick the Notion database for briefs first.' };
  const md = markdown ?? await briefFor(q, env, gapId, origin);
  const blocks = markdownToBlocks(md);
  const properties: Record<string, unknown> = { [String(n.title_prop)]: { title: rich(String(g.title)) } };
  if (n.date_prop && g.target_date) properties[String(n.date_prop)] = { date: { start: String(g.target_date) } };
  let page: { id: string; url: string };
  try {
    page = await notion(env, 'POST', '/pages', { parent: { database_id: String(n.database_id) }, properties, children: blocks.slice(0, BLOCKS_PER_CALL) }, 'database');
    for (let i = BLOCKS_PER_CALL; i < blocks.length; i += BLOCKS_PER_CALL) {
      await notion(env, 'PATCH', `/blocks/${page.id}/children`, { children: blocks.slice(i, i + BLOCKS_PER_CALL) }, 'page');
    }
  } catch (err) {
    if (err instanceof NotionError) { await noteError(q, err.message); return { ok: false, status: 502, message: err.message }; }
    throw err;
  }
  await q(`UPDATE a_gaps SET notion_page_id = $2::text WHERE id = $1::bigint`, [gapId, String(page.id)]);
  await noteError(q, null);
  return { ok: true, pageId: String(page.id), url: String(page.url || '') };
}

// ---------- Read back ----------
/** A page's status and published address, read from the mapped properties (or any status property). */
export function pageState(page: any, statusProp: string | null, urlProp: string | null): { status: string | null; url: string | null } {
  const props = (page?.properties || {}) as Record<string, any>;
  const st = statusProp && props[statusProp] ? props[statusProp] : Object.values(props).find(p => p?.type === 'status');
  const u = urlProp ? props[urlProp] : null;
  const url = typeof u?.url === 'string' ? u.url : Array.isArray(u?.rich_text) ? text(u.rich_text) || null : null;
  return { status: st?.status?.name ?? st?.select?.name ?? null, url: url && /^https?:\/\//.test(url) ? url : null };
}

export const watchJob: Job = {
  id: 'notion-watch',
  every: 'daily',
  enabled: env => configured(env, 'notion'),
  async run({ q, env, deadline }) {
    const n = (await q(`SELECT database_id, status_prop, url_prop FROM a_notion WHERE id = 1`, []))[0];
    if (!n?.database_id) return { more: false, note: 'No Notion database picked yet.' };
    const gaps = await q(
      `SELECT id, notion_page_id FROM a_gaps WHERE notion_page_id IS NOT NULL AND status IN ('suggested', 'in_progress') ORDER BY id LIMIT $1::int`,
      [WATCH_MAX + 1]
    );
    if (!gaps.length) return { more: false, note: 'No pushed pages to read.' };
    let checked = 0, moved = 0;
    const errors: string[] = [];
    for (const g of gaps.slice(0, WATCH_MAX)) {
      if (Date.now() > deadline - 5_000) return { more: true, note: `Read ${checked}; time ran out, the rest are next.` };
      checked++;
      try {
        const page = await notion(env, 'GET', `/pages/${String(g.notion_page_id)}`, undefined, 'page');
        const s = pageState(page, (n.status_prop as string) ?? null, (n.url_prop as string) ?? null);
        if (s.status && PUBLISHED_VALUES.includes(norm(s.status)) && await markPublished(q, env, Number(g.id), s.url)) moved++;
      } catch (err) {
        if (!(err instanceof NotionError)) throw err;
        errors.push(err.message);
        // A refused token fails every read the same way: stop and record the run as failed.
        if (err.status === 401) break;
      }
    }
    if (errors.length && errors.length === checked) { await noteError(q, errors[0]!); throw new Error(errors[0]); }
    await noteError(q, errors.length ? `${errors.length} of ${checked} Notion pages could not be read. ${errors[0]}` : null);
    return { more: gaps.length > WATCH_MAX, note: `Read ${checked} ${checked === 1 ? 'page' : 'pages'}; ${moved} published.${errors.length ? ` ${errors.length} could not be read.` : ''}` };
  }
};

registerJob(watchJob);
