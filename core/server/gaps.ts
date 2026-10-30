// Suggestions (gaps) and the publishing calendar, ported from the Search Dashboard's gaps/flow.ts and calendar/month.ts.
// A suggestion is raised by a detector (detect.ts), by another page (a competitor gap), or by a person. It moves
// suggested, in progress, published; dismissed takes it off the board but never deletes it.
//
// /admin/api/content/suggestions (signed in; writes same origin and application/json only):
//   GET                          { ok, gaps, dismissed, counts, today, notion }   open suggestions and the last dismissed
//   GET    ?id=N                 { ok, gap }
//   GET    ?id=N&brief=1         { ok, markdown, filename }   the brief (brief.ts), built now and stored with the gap
//   POST                         { title, summary?, path?, priority?, kind?, evidence? }   201 { ok, gap }. kind is manual
//                                (the default) or competitor-gap; evidence is an object, for a gap another page raises.
//   PUT    ?id=N                 any of { status, priority, title, summary, path, target_date, published_url }
//                                200 { ok, gap }. Published sets published_at and measure_after 21 days on (measure.ts).
//   DELETE ?id=N                 dismisses it (status dismissed). 200 { ok, gap }
//   GET    ?notion=1             { ok, configured, databases: [{ id, title, url }], notion }   what the integration sees
//   PUT    ?notion=1             { database }   a link or id: picks it and maps its properties (notion.ts). { ok, notion }
//   POST   ?id=N&action=push     Push to Notion: a draft page with the brief. { ok, pageId, url, gap }
// /admin/api/content/calendar:
//   GET    ?month=YYYY-MM        { ok, month, label, prev, next, today, days: [{ day, gaps }], unscheduled }. A published
//                                suggestion is on its publish day in the site's time zone, any other on its target date.
// A refused request answers { ok: false, message, field? }.
//
// The plain functions (listGaps, getGap, createGap, updateGap, scheduleGap, calendarMonth) are what the handlers call,
// and what agent tools (the MCP endpoint) call too. Each returns { ok: true, ... } or { ok: false, status, message, field? }.
import { briefFor, GapNotFound, slugOf } from './brief.ts';
import { localDate, timezone } from './data.ts';
import { configured } from './keys.ts';
import { measureAfterOf } from './measure.ts';
import { chooseDatabase, listDatabases, noteError, NotionError, push } from './notion.ts';
import { db, guard, json, nowOf, sameOrigin, sessionEmail, signedOut, text, type Env, type Query, type Row } from './shared.ts';

export const STATUSES = ['suggested', 'in_progress', 'published', 'dismissed'] as const;
export type GapStatus = typeof STATUSES[number];
export const PRIORITIES = ['p1', 'p2', 'p3'] as const;
export type Priority = typeof PRIORITIES[number];
/** Kinds a person or another page may create. The detector kinds come only from detect.ts. */
export const CREATE_KINDS = ['manual', 'competitor-gap'] as const;
export const TITLE_MAX = 200;
export const SUMMARY_MAX = 2000;
export const PATH_MAX = 300;
export const URL_MAX = 500;
export const EVIDENCE_MAX = 8000;
const BODY_MAX = 16_384;
const LIST_MAX = 300;
const DISMISSED_MAX = 50;
const CONTROL = /[\u0000-\u001f\u007f]/;
const ID = /^[1-9][0-9]{0,14}$/;

export type Fail = { ok: false; status: number; message: string; field?: string };
export type Result<T> = ({ ok: true } & T) | Fail;
const fail = (status: number, message: string, field?: string): Fail => ({ ok: false, status, message, ...(field ? { field } : {}) });
const refuse = (f: Fail) => json({ ok: false, message: f.message, ...(f.field ? { field: f.field } : {}) }, f.status);

/** Everyone who can sign in may change suggestions (as with funnels and prompts). Kept here until permissions.ts has a rule. */
export const canEditSuggestions = (email: string): boolean => email.trim().length > 0;

export interface Gap {
  id: number; kind: string; title: string; summary: string; evidence: Record<string, unknown>;
  priority: Priority; status: GapStatus; path: string | null; targetDate: string | null;
  notionPageId: string | null; notionUrl: string | null; publishedUrl: string | null; publishedAt: string | null;
  measureAfter: string | null; measuredAt: string | null; verdict: string | null; impact: Record<string, unknown> | null;
  hasBrief: boolean; createdBy: string; createdAt: string | null; updatedAt: string | null;
}

export const GAP_COLS = `id, kind, title, summary, evidence, priority, status, path, target_date::text AS target_date, notion_page_id, published_url,
  published_at, measure_after, measured_at, verdict, impact, brief_md IS NOT NULL AS has_brief, created_by, created_at, updated_at`;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const obj = (v: unknown): Record<string, unknown> | null => {
  if (v == null) return null;
  if (typeof v === 'string') { try { const p = JSON.parse(v); return p && typeof p === 'object' ? p : null; } catch { return null; } }
  return typeof v === 'object' ? v as Record<string, unknown> : null;
};
/** A Notion page id as Notion's own link: https://www.notion.so/<id without hyphens>. */
export const notionUrlOf = (pageId: unknown) => (pageId ? `https://www.notion.so/${String(pageId).replace(/-/g, '')}` : null);

export function gapOut(r: Row): Gap {
  return {
    id: Number(r.id), kind: String(r.kind), title: String(r.title), summary: String(r.summary ?? ''), evidence: obj(r.evidence) || {},
    priority: r.priority as Priority, status: r.status as GapStatus, path: (r.path as string) ?? null, targetDate: (r.target_date as string) ?? null,
    notionPageId: (r.notion_page_id as string) ?? null, notionUrl: notionUrlOf(r.notion_page_id), publishedUrl: (r.published_url as string) ?? null,
    publishedAt: iso(r.published_at), measureAfter: iso(r.measure_after), measuredAt: iso(r.measured_at), verdict: (r.verdict as string) ?? null,
    impact: obj(r.impact), hasBrief: !!r.has_brief, createdBy: String(r.created_by), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at)
  };
}

// ---------- Input ----------
export interface GapInput {
  title?: string; summary?: string; path?: string | null; priority?: Priority; status?: GapStatus;
  targetDate?: string | null; publishedUrl?: string | null; kind?: string; evidence?: Record<string, unknown>;
}

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Checks a create (creating) or an update body. Snake case (target_date) and camel case (targetDate) are both read. */
export function checkGap(raw: unknown, creating: boolean): { ok: true; value: GapInput } | Fail {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(400, 'Send the suggestion as a JSON object.');
  const o = raw as Record<string, unknown>, v: GapInput = {};
  const pick = (a: string, b: string) => (has(o, a) ? o[a] : o[b]);
  const present = (a: string, b = a) => has(o, a) || has(o, b);
  if (creating || present('title')) {
    const t = typeof o.title === 'string' ? o.title.trim().replace(/\s+/g, ' ') : '';
    if (t.length < 3) return fail(400, 'Give it a title of at least 3 characters.', 'title');
    if (t.length > TITLE_MAX) return fail(400, `Keep the title under ${TITLE_MAX} characters.`, 'title');
    v.title = t;
  }
  if (present('summary')) {
    if (o.summary != null && typeof o.summary !== 'string') return fail(400, 'The summary is text.', 'summary');
    const s = String(o.summary ?? '').trim();
    if (s.length > SUMMARY_MAX) return fail(400, `Keep the summary under ${SUMMARY_MAX.toLocaleString('en-US')} characters.`, 'summary');
    v.summary = s;
  }
  if (present('path')) {
    const p = o.path == null ? '' : typeof o.path === 'string' ? o.path.trim() : null;
    if (p === null || (p && (!p.startsWith('/') || p.startsWith('//') || p.length > PATH_MAX || CONTROL.test(p) || /\s/.test(p)))) {
      return fail(400, 'Write the page path the way it appears after the domain, starting with /, such as /services.', 'path');
    }
    v.path = p || null;
  }
  if (present('priority')) {
    if (!PRIORITIES.includes(o.priority as Priority)) return fail(400, 'Priority is p1, p2 or p3.', 'priority');
    v.priority = o.priority as Priority;
  }
  if (present('target_date', 'targetDate')) {
    const d = pick('target_date', 'targetDate');
    if (d != null && d !== '' && !(typeof d === 'string' && isDay(d))) return fail(400, 'Use a real date, as YYYY-MM-DD.', 'target_date');
    v.targetDate = d ? String(d) : null;
  }
  if (present('published_url', 'publishedUrl')) {
    const u = pick('published_url', 'publishedUrl');
    if (u != null && u !== '') {
      let ok = typeof u === 'string' && u.length <= URL_MAX;
      if (ok) { try { ok = /^https?:$/.test(new URL(String(u)).protocol); } catch { ok = false; } }
      if (!ok) return fail(400, 'The published address is a full link, starting with https://.', 'published_url');
    }
    v.publishedUrl = u ? String(u) : null;
  }
  if (creating) {
    if (has(o, 'kind') && o.kind != null) {
      if (!CREATE_KINDS.includes(o.kind as typeof CREATE_KINDS[number])) return fail(400, 'A suggestion made here is manual or competitor-gap.', 'kind');
      v.kind = String(o.kind);
    }
    if (has(o, 'evidence') && o.evidence != null) {
      if (typeof o.evidence !== 'object' || Array.isArray(o.evidence)) return fail(400, 'Evidence is a JSON object.', 'evidence');
      if (JSON.stringify(o.evidence).length > EVIDENCE_MAX) return fail(400, 'The evidence is too large. Keep it under 8,000 characters.', 'evidence');
      v.evidence = o.evidence as Record<string, unknown>;
    }
  } else {
    if (present('status')) {
      if (!STATUSES.includes(o.status as GapStatus)) return fail(400, 'Status is suggested, in_progress, published or dismissed.', 'status');
      v.status = o.status as GapStatus;
    }
    if (present('kind') || present('evidence')) return fail(400, 'The kind and evidence of a suggestion cannot be changed.', present('kind') ? 'kind' : 'evidence');
    if (!Object.keys(v).length) return fail(400, 'Say what to change.');
  }
  return { ok: true, value: v };
}

// ---------- Reads and writes ----------
const notFound = (): Fail => fail(404, 'That suggestion no longer exists. Reload the page.');

export async function getGap(q: Query, _env: Env, id: number): Promise<Result<{ gap: Gap }>> {
  const r = (await q(`SELECT ${GAP_COLS} FROM a_gaps WHERE id = $1::bigint`, [id]))[0];
  return r ? { ok: true, gap: gapOut(r) } : notFound();
}

export interface Counts { suggested: number; in_progress: number; published: number; dismissed: number }
export interface NotionState { configured: boolean; databaseId: string | null; database: string | null; error: string | null }

async function notionState(q: Query, env: Env): Promise<NotionState> {
  const r = (await q(`SELECT database_id, database_title, error FROM a_notion WHERE id = 1`, []))[0] || {};
  return { configured: configured(env, 'notion'), databaseId: (r.database_id as string) ?? null, database: (r.database_title as string) ?? null, error: (r.error as string) ?? null };
}

/** Open suggestions (best first), the most recently dismissed, the count per status, today in the site's time zone. */
export async function listGaps(q: Query, env: Env): Promise<Result<{ gaps: Gap[]; dismissed: Gap[]; counts: Counts; today: string; notion: NotionState }>> {
  const open = await q(
    `SELECT ${GAP_COLS} FROM a_gaps WHERE status <> 'dismissed'
     ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'suggested' THEN 1 ELSE 2 END, priority, coalesce(target_date, '9999-12-31'::date), created_at DESC, id DESC
     LIMIT $1::int`, [LIST_MAX]);
  const dismissed = await q(`SELECT ${GAP_COLS} FROM a_gaps WHERE status = 'dismissed' ORDER BY updated_at DESC, id DESC LIMIT $1::int`, [DISMISSED_MAX]);
  const counts: Counts = { suggested: 0, in_progress: 0, published: 0, dismissed: 0 };
  for (const r of await q(`SELECT status, count(*)::int AS n FROM a_gaps GROUP BY status`, [])) counts[r.status as GapStatus] = Number(r.n);
  return { ok: true, gaps: open.map(gapOut), dismissed: dismissed.map(gapOut), counts, today: localDate(nowOf(env), timezone(env)), notion: await notionState(q, env) };
}

export async function createGap(q: Query, env: Env, raw: unknown, createdBy: string): Promise<Result<{ gap: Gap }>> {
  const c = checkGap(raw, true);
  if (!c.ok) return c;
  const v = c.value, now = nowOf(env).toISOString();
  const rows = await q(
    `INSERT INTO a_gaps (kind, title, summary, evidence, priority, status, path, target_date, created_by, created_at, updated_at)
     VALUES ($1::text, $2::text, $3::text, $4::jsonb, $5::text, 'suggested', $6::text, $7::date, $8::text, $9::timestamptz, $9::timestamptz)
     RETURNING ${GAP_COLS}`,
    [v.kind || 'manual', v.title, v.summary || '', JSON.stringify(v.evidence || {}), v.priority || 'p2', v.path ?? null, v.targetDate ?? null, createdBy, now]
  );
  return { ok: true, gap: gapOut(rows[0]!) };
}

/**
 * Changes a suggestion. Becoming published sets published_at and measure_after (once: saving it as published again
 * keeps the first date). Leaving published before it was measured clears both, so it is not measured.
 */
export async function updateGap(q: Query, env: Env, id: number, raw: unknown): Promise<Result<{ gap: Gap }>> {
  const c = checkGap(raw, false);
  if (!c.ok) return c;
  const v = c.value, now = nowOf(env);
  const rows = await q(
    `UPDATE a_gaps SET
       title = coalesce($2::text, title), summary = coalesce($3::text, summary),
       path = CASE WHEN $4::bool THEN $5::text ELSE path END,
       priority = coalesce($6::text, priority),
       target_date = CASE WHEN $7::bool THEN $8::date ELSE target_date END,
       published_url = CASE WHEN $9::bool THEN $10::text ELSE published_url END,
       published_at = CASE WHEN $11::text = 'published' AND status <> 'published' THEN $12::timestamptz
                           WHEN $11::text IS NOT NULL AND $11::text <> 'published' AND status = 'published' AND measured_at IS NULL THEN NULL
                           ELSE published_at END,
       measure_after = CASE WHEN $11::text = 'published' AND status <> 'published' THEN $13::timestamptz
                            WHEN $11::text IS NOT NULL AND $11::text <> 'published' AND status = 'published' AND measured_at IS NULL THEN NULL
                            ELSE measure_after END,
       status = coalesce($11::text, status),
       updated_at = $12::timestamptz
     WHERE id = $1::bigint RETURNING ${GAP_COLS}`,
    [id, v.title ?? null, v.summary ?? null, v.path !== undefined, v.path ?? null, v.priority ?? null, v.targetDate !== undefined, v.targetDate ?? null,
      v.publishedUrl !== undefined, v.publishedUrl ?? null, v.status ?? null, now.toISOString(), measureAfterOf(now).toISOString()]
  );
  return rows[0] ? { ok: true, gap: gapOut(rows[0]) } : notFound();
}

/** Sets or clears (null) the target date: the day it should be published, which puts it on the calendar. */
export function scheduleGap(q: Query, env: Env, id: number, date: string | null): Promise<Result<{ gap: Gap }>> {
  return updateGap(q, env, id, { target_date: date });
}

export const dismissGap = (q: Query, env: Env, id: number) => updateGap(q, env, id, { status: 'dismissed' });

// ---------- The calendar ----------
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const shiftMonth = (ym: string, by: number) => { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + by, 1)); return d.toISOString().slice(0, 7); };

export type CalendarGap = Gap & { onDay: string; dateKind: 'published' | 'target'; overdue: boolean };

export async function calendarMonth(q: Query, env: Env, month?: string | null): Promise<Result<{
  month: string; label: string; prev: string; next: string; today: string; days: Array<{ day: string; gaps: CalendarGap[] }>; unscheduled: Gap[];
}>> {
  const tz = timezone(env), today = localDate(nowOf(env), tz);
  const ym = month || today.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym) || +ym.slice(0, 4) < 2000 || +ym.slice(0, 4) > 2100) return fail(400, 'Use month as YYYY-MM.', 'month');
  const first = `${ym}-01`, count = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate(), last = `${ym}-${String(count).padStart(2, '0')}`;
  const rows = await q(
    `SELECT ${GAP_COLS}, (published_at AT TIME ZONE $3::text)::date::text AS pub_day FROM a_gaps
     WHERE status <> 'dismissed' AND (
       (status = 'published' AND published_at IS NOT NULL AND (published_at AT TIME ZONE $3::text)::date BETWEEN $1::date AND $2::date)
       OR ((status <> 'published' OR published_at IS NULL) AND target_date BETWEEN $1::date AND $2::date))
     ORDER BY priority, created_at, id`,
    [first, last, tz]
  );
  const byDay = new Map<string, CalendarGap[]>();
  for (const r of rows) {
    const g = gapOut(r), published = g.status === 'published' && !!r.pub_day;
    const onDay = published ? String(r.pub_day) : String(g.targetDate);
    const list = byDay.get(onDay) || [];
    list.push({ ...g, onDay, dateKind: published ? 'published' : 'target', overdue: !published && !!g.targetDate && g.targetDate < today });
    byDay.set(onDay, list);
  }
  const days = Array.from({ length: count }, (_, i) => { const day = `${ym}-${String(i + 1).padStart(2, '0')}`; return { day, gaps: byDay.get(day) || [] }; });
  const unscheduled = await q(
    `SELECT ${GAP_COLS} FROM a_gaps WHERE status IN ('suggested', 'in_progress') AND target_date IS NULL
     ORDER BY CASE status WHEN 'in_progress' THEN 0 ELSE 1 END, priority, created_at DESC, id DESC LIMIT 100`, []);
  return { ok: true, month: ym, label: `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`, prev: shiftMonth(ym, -1), next: shiftMonth(ym, 1), today, days, unscheduled: unscheduled.map(gapOut) };
}

// ---------- Briefs ----------
/** Where the site's own pages are read from (its sitemap): the configured domain, else this request's origin. */
export function siteOrigin(request: Request, env: Env): string {
  const d = String(env.site?.domain || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return d ? `https://${d}` : new URL(request.url).origin;
}

/** The brief for a suggestion, as Markdown, with its download name brief-<slug>.md. */
export async function briefOf(q: Query, env: Env, id: number, origin?: string): Promise<Result<{ markdown: string; filename: string }>> {
  try {
    const markdown = await briefFor(q, env, id, origin);
    const title = String((await q(`SELECT title FROM a_gaps WHERE id = $1::bigint`, [id]))[0]?.title || '');
    return { ok: true, markdown, filename: `brief-${slugOf(title, id)}.md` };
  } catch (err) {
    if (err instanceof GapNotFound) return notFound();
    throw err;
  }
}

// ---------- Notion ----------
/** The databases the Notion integration can see, for the picker. Without NOTION_TOKEN the list is empty. */
export async function notionDatabases(q: Query, env: Env): Promise<Result<{ configured: boolean; databases: Array<{ id: string; title: string; url: string | null }>; notion: NotionState }>> {
  if (!configured(env, 'notion')) return { ok: true, configured: false, databases: [], notion: await notionState(q, env) };
  try {
    const databases = await listDatabases(env);
    return { ok: true, configured: true, databases, notion: await notionState(q, env) };
  } catch (err) {
    if (!(err instanceof NotionError)) throw err;
    await noteError(q, err.message);
    return fail(502, err.message);
  }
}

/** Picks the database briefs go to: { database } is a link to it or its id. */
export async function pickDatabase(q: Query, env: Env, raw: unknown): Promise<Result<{ notion: NotionState & { titleProp: string; statusProp: string | null; dateProp: string | null; urlProp: string | null } }>> {
  if (!configured(env, 'notion')) return fail(409, 'Add NOTION_TOKEN, the team\'s own Notion integration token, in the hosting settings first.');
  const database = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).database : null;
  if (typeof database !== 'string' || !database.trim() || database.length > 500) return fail(400, 'Pick a database, or paste the link to it.', 'database');
  try {
    const m = await chooseDatabase(q, env, database);
    return { ok: true, notion: { ...(await notionState(q, env)), titleProp: m.titleProp, statusProp: m.statusProp ?? null, dateProp: m.dateProp ?? null, urlProp: m.urlProp ?? null } };
  } catch (err) {
    if (!(err instanceof NotionError)) throw err;
    return fail(err.status === 400 ? 400 : 502, err.message, err.status === 400 ? 'database' : undefined);
  }
}

// ---------- Handlers ----------
async function readBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return { ok: false, res: refuse(fail(415, 'Send application/json.')) };
  const raw = await request.text();
  if (raw.length > BODY_MAX) return { ok: false, res: refuse(fail(413, 'That request is too large.')) };
  try { return { ok: true, body: JSON.parse(raw) }; } catch { return { ok: false, res: refuse(fail(400, 'The request is not valid JSON.')) }; }
}
const answer = <T extends object>(r: Result<T>, status = 200) => (r.ok ? json(r, status) : refuse(r));

// Postgres "undefined table": the site runs this code before the migration that adds a_gaps.
const NOT_MIGRATED = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';
const migrate = () => refuse(fail(503, 'Suggestions need the database migration. Run it (INSTALL.md step 3), then reload.'));

function withTables(fn: () => Promise<Response>): Promise<Response> {
  return guard(async () => {
    try { return await fn(); } catch (err) { if (NOT_MIGRATED(err)) return migrate(); throw err; }
  });
}

export async function suggestions(request: Request, env: Env): Promise<Response> {
  return withTables(async () => {
    const method = request.method, url = new URL(request.url);
    if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) return text('Use GET, POST, PUT or DELETE.', 405, { allow: 'GET, POST, PUT, DELETE' });
    if (method !== 'GET' && !sameOrigin(request)) return refuse(fail(403, 'Change suggestions from the dashboard page.'));
    const email = await sessionEmail(request, env);
    if (!email) return signedOut();
    const q = db(env), rawId = url.searchParams.get('id');
    if (rawId !== null && !ID.test(rawId)) return refuse(fail(400, 'Say which suggestion, as ?id=.'));
    const id = rawId ? Number(rawId) : null;
    const notionAsk = url.searchParams.get('notion') === '1';
    if (method === 'GET' && notionAsk) return answer(await notionDatabases(q, env));
    if (method === 'GET' && id && url.searchParams.get('brief')) return answer(await briefOf(q, env, id, siteOrigin(request, env)));
    if (method === 'GET') return id ? answer(await getGap(q, env, id)) : answer(await listGaps(q, env));
    if (!canEditSuggestions(email)) return refuse(fail(403, 'You cannot change suggestions.'));
    if (method === 'DELETE') return id ? answer(await dismissGap(q, env, id)) : refuse(fail(400, 'Say which suggestion, as ?id=.'));
    if (method === 'POST' && id && url.searchParams.get('action') === 'push') {
      const r = await push(q, env, id, siteOrigin(request, env));
      if (!r.ok) return refuse(fail(r.status, r.message));
      const g = await getGap(q, env, id);
      return answer(g.ok ? { ok: true, pageId: r.pageId, url: r.url, gap: g.gap } : g);
    }
    if (method === 'POST' && (id || url.searchParams.get('action'))) return refuse(fail(400, 'That is not a suggestions request.'));
    const read = await readBody(request);
    if (!read.ok) return read.res;
    if (method === 'PUT' && notionAsk) return answer(await pickDatabase(q, env, read.body));
    if (method === 'PUT') return id ? answer(await updateGap(q, env, id, read.body)) : refuse(fail(400, 'Say which suggestion, as ?id=.'));
    return answer(await createGap(q, env, read.body, email), 201);
  });
}

export async function calendar(request: Request, env: Env): Promise<Response> {
  return withTables(async () => {
    if (request.method !== 'GET') return text('Use GET. Schedule a suggestion with PUT content/suggestions?id=.', 405, { allow: 'GET' });
    if (!(await sessionEmail(request, env))) return signedOut();
    return answer(await calendarMonth(db(env), env, new URL(request.url).searchParams.get('month')));
  });
}
