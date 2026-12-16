// Form entries: who sent a form and what they wrote, kept for up to 90 days so a name can show on its lead.
//   saveLeadEntry(env, entry)   what the site's own form route calls, after the inbox and CRM delivery. It never throws and
//                               gives up after 2 seconds. { saved, reason? }, where reason is one of SaveReason: a fixed
//                               word, never what the person typed, so it is safe to log. Nothing is logged here.
// Stored only on the live site (VERCEL_ENV production) and only with CRON_SECRET set, because the daily cleanup runs nowhere
// else. Email addresses and phone numbers are taken out of every text before it is cut to length (cleanText).
//
// The submission ID (ref) is made in the visitor's browser and comes with the lead event too. For an ID that is there already:
//   blocked, now accepted, the same name  the row becomes the accepted one
//   blocked by the bot check, now not     the same, since such a row holds no details
//   the same details, or a bot check row  a retry: nothing changes
//   other details                         the site used one ID for two people: the new row has no ID, both are marked
//                                         ref_shared, neither names a lead, and the answer says ref_reused
//
// Reading, signed in only:
//   GET    /admin/api/lead-entries?p=28 or ?from=&to=   the period's entries, newest first, at most 500. Optional &status=accepted,
//          blocked or test, and &env= as on /admin/api/data. { ok, count, cut, entries }: count is every entry that fits,
//          cut says the list holds fewer
//   GET    /admin/api/lead-entries?id=ID                one entry with its message, answers and lead. { ok, entry }, or 404.
//          Optional &env=, the same
//   DELETE /admin/api/lead-entries?id=ID                deletes it for good and takes its ID off the lead, which still counts.
//          { ok: true }, or 404 when it is gone. Same origin and canRemoveLeads
//   A refusal is { ok: false, message }. Before the migration the list is empty.
// An entry names a lead when it is accepted, its ID was used for one person (not ref_shared, and no two visitors' leads carry
// it), and it is under 90 days old. The lead is the earliest form lead with that ID in the same environment (LEAD below, the
// only place this rule is written). Nothing 90 days old is in any answer, whether or not the cleanup ran.
import { attr, DAYS, localDate, timezone, whenText, windowOf, type Window } from './data.ts';
import { canRemoveLeads } from './permissions.ts';
import { db, guard, json, nowOf, REF, sameOrigin, sessionEmail, signedOut, type Env, type Query, type Row } from './shared.ts';

export { REF };
export type EntryStatus = 'accepted' | 'blocked_filter' | 'blocked_turnstile' | 'test';
export interface LeadEntryInput {
  ref: string; status: EntryStatus; form: string; path: string; rule?: string;
  firstName?: string; lastName?: string; company?: string; message?: string;
  answers?: Array<{ label: string; answer: string }>; deployment?: string; layout?: string;
}
export type SaveReason = 'not_production' | 'no_cron' | 'bad_ref' | 'bad_entry' | 'ref_reused' | 'not_migrated' | 'timeout' | 'failed';

const STATUSES: readonly string[] = ['accepted', 'blocked_filter', 'blocked_turnstile', 'test'];
/** A little under the 2 seconds promised to the form, so the answer is back inside them. */
const GIVE_UP_MS = 1_900;
const MAX = { name: 100, rule: 100, form: 100, message: 2000, label: 60, answer: 200, path: 300, answers: 10 };

// ---------- Taking email addresses and phone numbers out ----------

/** The most of one text that is read. */
const READ_MAX = 20_000;
/** When a text was longer than that, this much of the end is dropped too, so an address cut there leaves nothing. */
const READ_TAIL = 400;
// An address: the characters before the @ (also %40, as in a pasted link), then a domain with a dot, or a word of 3 letters
// or more right after it ("dana@gmail"). The lookbehind lets a match start only where a run of these characters starts, so a
// long text takes time in step with its length.
const LOCAL = String.raw`\p{L}\p{M}\p{N}!#$&'*+^_\x60{|}~.%\-`, HOST = String.raw`\p{L}\p{M}\p{N}\-`;
// "(at)" and "(dot)" in brackets count as the signs they stand for.
const AT = String.raw`(?:[@\uff20\ufe6b]|%40|[(\[]\s?at\s?[)\]])`, DOT = String.raw`(?:\.|\s?[(\[]\s?dot\s?[)\]]\s?)`;
const EMAIL = new RegExp(String.raw`(?<![${LOCAL}])[${LOCAL}]+(?:\s{0,2}${AT}\s{0,2}(?:[${HOST}]+${DOT})+\p{L}[${HOST}]*|(?:[@\uff20\ufe6b]|%40)\p{L}[${HOST}]{2,})`, 'giu');
// Phone numbers, tried in this order where a number starts. Between digits: spaces, brackets, dots and every kind of dash.
const DASH = String.raw`\-\u2010-\u2015\u2212`, GAP = String.raw`[\s().${DASH}\u00b7\u2022_/]`, GAP0 = String.raw`[\s().${DASH}\u00b7\u2022_]`;
const NATIONAL = String.raw`\(?\d{3}${GAP}{0,4}\d{3}${GAP}{0,4}\d{4}(?!\d)(?:[\s,]{0,2}(?:x|ext\.?|extension)\s{0,2}\d{1,6})?`;
const PHONE = new RegExp([
  String.raw`[+\uff0b]\s{0,2}1${GAP}{0,3}${NATIONAL}`,                       // +1 614 555 0123
  String.raw`[+\uff0b]\s{0,2}\(?\d(?:${GAP}{0,3}\d){6,14}\d*`,               // +44 20 7946 0958
  String.raw`(?<!\d)(?:1${GAP}{0,3})?${NATIONAL}`,                           // (614) 555-0123, 6145550123
  // 020 7946 0958 and 01 42 68 53 00: 9 digits or more from a leading 0, but not a date such as 01-02-2026.
  String.raw`(?<![\d.,$\-])(?!\d{1,2}[\s.\-]\d{1,2}[\s.\-](?:19|20)\d{2}(?!\d))0\d(?:${GAP0}{0,2}\d){7,12}\d*`,
  // 44 20 7946 0958 and 614 555 01 23: 3 groups or more that make 10 to 15 digits, unless they start with a date or a year.
  String.raw`(?<![\d.,$${DASH}])(?!(?:(?:0?[1-9]|[12]\d|3[01])[ .${DASH}]){0,2}(?:19|20)\d{2}(?!\d))(?=\d+[ .${DASH}]{1,2}\d+[ .${DASH}]{1,2}\d)\d(?:[ .${DASH}]{0,2}\d){9,14}(?!\d)`,
  String.raw`(?<![\d.,$])\d{3},\d{3},\d{4}(?!,?\d)`,                       // 614,555,0123
  String.raw`(?<![\d.,])\d{9,}`,                                       // any other run of 9 digits or more
  // 555-0123, with no area code. A round second half is a range, such as 500-1000, and stays.
  String.raw`(?<![\d$\u00a3\u20ac.,\-])[2-9]\d{2}[${DASH}](?![1-9]\d{2}0)\d{4}(?![\d\-])`,
  // 555 0123 and 555.0123, under the same rule, unless the end is a year or a room number comes before a street number
  // ("Suite 400 1215 Elm St"). Longer shapes with no sign of a phone number, such as 5550123, could be an order or a budget.
  String.raw`(?<![\d.,$\u00a3\u20ac\-#]|\d[ \u00a0]|\b(?:suite|ste|unit|apt|apartment|room|rm|floor|box|building|bldg|no|number)\.?[ \u00a0]#?)[2-9]\d{2}[ .\u00a0](?!(?:19|20)\d{2}(?!\d))(?![1-9]\d{2}0)\d{4}(?![\d\-]|[ .]\d)`
].join('|'), 'giu');

/** Text safe to store: no email address or phone number, then at most max characters. Not text: ''. Line breaks stay.
 *  This is pattern matching, so an unusual way of writing one ("dana at sample dot test") gets through. */
export const cleanText = (v: unknown, max: number): string => clean(v, max, false);
function clean(v: unknown, max: number, oneLine: boolean): string {
  if (typeof v !== 'string') return '';
  const long = v.length > READ_MAX;
  let s = long ? v.slice(0, READ_MAX) : v;
  // Spaces are joined first in a one line field, so a number typed with wide gaps is still seen as one.
  if (oneLine) s = s.replace(/\s+/g, ' ');
  s = s
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    // Marks nobody sees, which would hide an address from the patterns (phones add them around a pasted number).
    .replace(/[\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/(?<=[!-~])[\u200c\u200d]+(?=[!-~])/g, '')
    .replace(/[\uff10-\uff19]/g, d => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/(?<=\d)\uff0d(?=\d)/g, '-')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ')
    .replace(EMAIL, '[email removed]')
    .replace(PHONE, '[phone removed]');
  if (long) s = s.slice(0, -READ_TAIL);
  // Half a character at the cut (or one sent that way) is dropped: Postgres refuses it.
  return s.trim().slice(0, max).replace(/\p{Cs}/gu, '').trim();
}

// ---------- Storing ----------

/** One line of clean text. */
const line = (v: unknown, max: number): string | null => clean(v, max, true).replace(/\s+/g, ' ') || null;
const plain = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(v) ? v : null);
const pathOf = (v: unknown): string | null => (typeof v === 'string' && v.startsWith('/') ? line(v.split(/[?#]/)[0], MAX.path) : null);

function answersOf(v: unknown): Array<{ label: string; answer: string }> {
  const out: Array<{ label: string; answer: string }> = [];
  // Only as many as can be kept are cleaned, since cleaning a long text takes time.
  const given = (a: any) => typeof a?.answer === 'string' && /\S/.test(a.answer);
  if (Array.isArray(v)) for (const a of v.slice(0, 50).filter(given).slice(0, MAX.answers) as unknown[]) {
    const answer = line((a as Record<string, unknown>).answer, MAX.answer);
    if (answer) out.push({ label: line((a as Record<string, unknown>).label, MAX.label) ?? '', answer });
  }
  return out;
}

const COLS = 'created_at, env, status, rule, form, first_name, last_name, company, message, answers, path, deployment, layout';
const VALS = `$2::timestamptz, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::text, $10::text, $11::jsonb, $12::text, $13::text, $14::text`;
/** The stored row holds what this person typed. */
const SAME = `(first_name IS NOT DISTINCT FROM $7::text AND last_name IS NOT DISTINCT FROM $8::text AND company IS NOT DISTINCT FROM $9::text
  AND message IS NOT DISTINCT FROM $10::text AND answers = $11::jsonb)`;

/** The stored row has this person's name. A row with no name is nobody's. */
const SAME_NAME = `(coalesce(first_name, last_name) IS NOT NULL AND lower(first_name) IS NOT DISTINCT FROM lower($7::text) AND lower(last_name) IS NOT DISTINCT FROM lower($8::text))`;

const INSERT = `INSERT INTO a_lead_entries (ref, ${COLS}) VALUES ($1::text, ${VALS})
  ON CONFLICT (env, ref) WHERE ref IS NOT NULL DO NOTHING RETURNING id`;
const REPLACE = `UPDATE a_lead_entries SET (${COLS}) = ROW(${VALS}) WHERE env = $3::text AND ref = $1::text
  AND ((status = 'blocked_turnstile' AND $4::text <> 'blocked_turnstile')
    OR (status = 'blocked_filter' AND $4::text = 'accepted' AND (${SAME} OR (NOT ref_shared AND ${SAME_NAME})))) RETURNING id`;
// One statement, so an ID is never marked without its second entry being kept. A retry of that second entry, which has no ID
// to find it by, is known by its details within a day.
const COMPARE = `WITH had AS (SELECT id, ($4::text = 'blocked_turnstile' OR ${SAME}) AS same FROM a_lead_entries WHERE env = $3::text AND ref = $1::text),
  marked AS (UPDATE a_lead_entries SET ref_shared = true WHERE id IN (SELECT id FROM had WHERE NOT same)),
  added AS (INSERT INTO a_lead_entries (ref, ref_shared, ${COLS}) SELECT NULL, true, ${VALS}
    WHERE EXISTS (SELECT 1 FROM had WHERE NOT same) AND NOT EXISTS (SELECT 1 FROM a_lead_entries
      WHERE env = $3::text AND ref IS NULL AND status = $4::text AND created_at > $2::timestamptz - interval '1 day' AND ${SAME}))
  SELECT same FROM had`;

type Saved = { saved: boolean; reason?: SaveReason };
async function store(q: Query, params: unknown[]): Promise<Saved> {
  // Twice, for a row that is deleted between the first statement and the last.
  for (let i = 0; i < 2; i++) {
    if ((await q(INSERT, params)).length || (await q(REPLACE, params)).length) return { saved: true };
    const had = (await q(COMPARE, params))[0];
    if (had) return had.same ? { saved: true } : { saved: true, reason: 'ref_reused' };
  }
  return { saved: false, reason: 'failed' };
}

/** A table, column or index of the 0.22.0 migration is not there yet. */
export const notMigrated = (err: unknown) => ['42P01', '42703', '42P10'].includes(String((err as { code?: unknown } | null)?.code));

/** Stores one form submission for the live site. See the top of this file. */
export async function saveLeadEntry(env: Env, entry: LeadEntryInput): Promise<Saved> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const started = performance.now();
  try {
    const no = (reason: SaveReason): Saved => ({ saved: false, reason });
    if (env.VERCEL_ENV !== 'production') return no('not_production');
    if (!String(env.CRON_SECRET ?? '').trim()) return no('no_cron');
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return no('bad_entry');
    const { ref, status } = entry;
    if (typeof ref !== 'string' || !REF.test(ref)) return no('bad_ref');
    if (!STATUSES.includes(status)) return no('bad_entry');
    const bot = status === 'blocked_turnstile', e: Partial<LeadEntryInput> = bot ? {} : entry;
    const params = [
      ref.toLowerCase(), nowOf(env).toISOString(), 'production', status, status.startsWith('blocked') ? line(entry.rule, MAX.rule) : null, line(entry.form, MAX.form),
      line(e.firstName, MAX.name), line(e.lastName, MAX.name), line(e.company, MAX.name), cleanText(e.message, MAX.message) || null,
      JSON.stringify(answersOf(e.answers)), pathOf(e.path), plain(e.deployment), plain(e.layout)
    ];
    const late = new Promise<Saved>(done => { timer = setTimeout(() => done(no('timeout')), Math.max(0, GIVE_UP_MS - (performance.now() - started))); });
    // The database's own words can quote the row, so they go nowhere: only a fixed word comes out.
    const work = store(db(env), params).catch(err => no(notMigrated(err) ? 'not_migrated' : 'failed'));
    return await Promise.race([work, late]);
  } catch {
    return { saved: false, reason: 'failed' };
  } finally { clearTimeout(timer); }
}

// ---------- Reading ----------

const DAY_MS = 86_400_000;
export const SHOWN_DAYS = 90;
const LIST_MAX = 500;
const shownFrom = (now: Date) => new Date(now.getTime() - SHOWN_DAYS * DAY_MS).toISOString();

const WITH_REF = `e.env = n.env AND e.lead_ref = n.ref AND e.type = 'lead' AND e.lead_kind = 'form'`;
/** The lead an entry (n) belongs to, as l. Every column of l is null when there is none. u.shared says the ID was used for
 *  two people: two entries with other details, or the leads of two visitors, which also catches an entry that was never saved. */
const LEAD = `LEFT JOIN LATERAL (SELECT n.ref_shared OR count(DISTINCT e.visitor) > 1 AS shared FROM a_events e WHERE ${WITH_REF}) u ON true
  LEFT JOIN LATERAL (SELECT e.* FROM a_events e WHERE n.status = 'accepted' AND NOT u.shared AND ${WITH_REF} ORDER BY e.ts, e.id LIMIT 1) l ON true`;
const localTime = (col: string) => `to_char(${col} AT TIME ZONE $4::text, 'YYYY-MM-DD HH24:MI')`;

/** Takes the ID of every entry in `gone` off the leads that carry it, in the statement that deletes those entries. */
export const freed = `freed AS (UPDATE a_events e SET lead_ref = NULL FROM gone WHERE e.env = gone.env AND e.lead_ref = gone.ref)`;

const nameOf = (r: Row) => [r.first_name, r.last_name].filter(Boolean).join(' ');
const str = (v: unknown) => (v == null ? '' : String(v));

export interface LeadName { id: string; name: string; company: string }
export interface EntriesForLeads { any: boolean; byLead: Map<string, LeadName>; cleanup: Cleanup }

/** For /admin/api/data: the entry of each lead in the period, by lead id. A site with no entries table gets none. */
export async function entriesForLeads(q: Query, env: string, w: Window, tz: string, now: Date): Promise<EntriesForLeads> {
  try {
    const [any, rows, cleanup] = await Promise.all([
      q(`SELECT EXISTS (SELECT 1 FROM a_lead_entries WHERE env = $1::text AND created_at > $2::timestamptz) AS any`, [env, shownFrom(now)]),
      q(`SELECT l.id AS lead_id, n.id, n.first_name, n.last_name, n.company FROM a_lead_entries n ${LEAD}
         WHERE n.env = $1::text AND n.created_at > $5::timestamptz AND ${DAYS.replace(/\bts\b/g, 'l.ts')}`, [env, w.from, w.to, tz, shownFrom(now)]),
      entryCleanup(q, env, now)
    ]);
    return { any: !!any[0]?.any, byLead: new Map(rows.map(r => [String(r.lead_id), { id: String(r.id), name: nameOf(r), company: str(r.company) }])), cleanup };
  } catch (err) {
    if (!notMigrated(err)) throw err;
    return { any: false, byLead: new Map(), cleanup: null };
  }
}

export interface EntryRow {
  id: string; when: string; t: number; status: EntryStatus; rule: string; form: string; name: string; company: string; page: string;
  matched: boolean; shared: boolean;
}
export interface EntryLead { id: string; when: string; source: string; medium: string; campaign: string; device: string; landing: string }
/** An entry with everything it holds. at is the local time as 'YYYY-MM-DD HH:MM'. */
export interface FullEntry { row: EntryRow; at: string; message: string; answers: Array<{ label: string; answer: string }>; deployment: string; layout: string; lead: EntryLead | null }

// The lead's source is the one its own visit came from. landing is the first page of that visit.
const FIELDS = `n.id, n.status, n.rule, n.form, n.first_name, n.last_name, n.company, n.path, u.shared, n.message, n.answers, n.deployment, n.layout,
  n.created_at, ${localTime('n.created_at')} AS local, l.id AS lead_id, ${localTime('l.ts')} AS lead_local, l.path AS lead_path, l.channel, l.referrer_host,
  l.utm_source, l.utm_medium, l.utm_campaign, l.device,
  (SELECT p.path FROM a_events p WHERE p.env = l.env AND p.session = l.session AND p.type = 'pageview' ORDER BY p.ts, p.id LIMIT 1) AS landing`;

function entryOf(r: Row, year: string): FullEntry {
  const a = r.lead_id == null ? null : attr(r as unknown as Parameters<typeof attr>[0]);
  return {
    row: {
      id: String(r.id), when: whenText(String(r.local), year), t: new Date(r.created_at as string).getTime(), status: r.status as EntryStatus,
      rule: str(r.rule), form: str(r.form), name: nameOf(r), company: str(r.company), page: str(r.path), matched: !!a, shared: !!r.shared
    },
    at: String(r.local), message: str(r.message), answers: (r.answers || []) as FullEntry['answers'], deployment: str(r.deployment), layout: str(r.layout),
    lead: a && {
      id: String(r.lead_id), when: whenText(String(r.lead_local), year), source: a.source, medium: a.medium, campaign: a.campaign,
      device: str(r.device), landing: str(r.landing ?? r.lead_path)
    }
  };
}

/** What a status filter keeps. */
export const ENTRY_FILTERS: Record<string, readonly EntryStatus[]> = {
  all: ['accepted', 'blocked_filter', 'blocked_turnstile', 'test'], accepted: ['accepted'], blocked: ['blocked_filter', 'blocked_turnstile'], test: ['test']
};

/** The period's entries, newest first. count is every one that fits, cut says the list holds fewer. Throws before the migration. */
export async function listEntries(q: Query, env: string, w: Window, tz: string, statuses: readonly EntryStatus[], limit: number, now: Date): Promise<{ count: number; cut: boolean; entries: FullEntry[] }> {
  const rows = await q(`SELECT ${FIELDS}, n.total FROM (SELECT *, count(*) OVER ()::int AS total FROM a_lead_entries n
      WHERE env = $1::text AND created_at > $5::timestamptz AND status = ANY($6::text[]) AND ${DAYS.replace(/\bts\b/g, 'created_at')}
      ORDER BY created_at DESC, id DESC LIMIT $7::int) n ${LEAD} ORDER BY n.created_at DESC, n.id DESC`,
    [env, w.from, w.to, tz, shownFrom(now), statuses, limit]);
  const count = Number(rows[0]?.total ?? 0);
  return { count, cut: count > rows.length, entries: rows.map(r => entryOf(r, w.to.slice(0, 4))) };
}

export type Cleanup = { lastOk: string | null } | null;
const CLEANUP_LATE_MS = 48 * 3_600_000;
/** Not null when old entries are not being deleted: some entry is over 48 hours old, and the entry-retention job has not had
 *  a clean run in 48 hours or left rows behind. lastOk is that job's last clean run. Throws before the migration. */
export async function entryCleanup(q: Query, env: string, now: Date): Promise<Cleanup> {
  const late = new Date(now.getTime() - CLEANUP_LATE_MS);
  const r = (await q(`SELECT EXISTS (SELECT 1 FROM a_lead_entries WHERE env = $1::text AND created_at < $2::timestamptz) AS old, j.last_ok_at, j.more
    FROM (SELECT 1) one LEFT JOIN a_jobs j ON j.id = 'entry-retention'`, [env, late.toISOString()]))[0];
  const last = r?.last_ok_at ? new Date(r.last_ok_at as string) : null;
  return r?.old && (!last || last < late || r.more) ? { lastOk: last && last.toISOString() } : null;
}

// ---------- The route ----------

const ID = /^[1-9]\d{0,17}$/;
const GONE = 'That entry no longer exists. Reload the page.';
const no = (message: string, status: number) => json({ ok: false, message }, status);

export async function leadEntries(request: Request, env: Env): Promise<Response> {
  return guard(async () => {
    const del = request.method === 'DELETE';
    if (!del && request.method !== 'GET') return json({ ok: false, message: 'Use GET or DELETE.' }, 405, { allow: 'GET, DELETE' });
    if (del && !sameOrigin(request)) return no('Delete entries from the dashboard page.', 403);
    const email = await sessionEmail(request, env);
    if (!email) return signedOut();
    if (del && !canRemoveLeads(email)) return no('You cannot delete entries.', 403);

    const url = new URL(request.url), id = url.searchParams.get('id'), tz = timezone(env), now = nowOf(env), q = db(env);
    if ((del || id !== null) && !ID.test(id || '')) return no('Say which entry, as ?id=.', 400);
    if (del) {
      // One statement, so the row and the ID on its lead go together. The lead itself stays.
      const gone = await q(`WITH gone AS (DELETE FROM a_lead_entries WHERE id = $1::bigint RETURNING env, ref),
          ${freed} SELECT 1 FROM gone`, [id]).catch(orNone);
      return gone.length ? json({ ok: true }) : no(GONE, 404);
    }
    const of = url.searchParams.get('env') || 'production';
    if (!['production', 'preview', 'development'].includes(of)) return no('env must be production or preview.', 400);
    if (id !== null) {
      const r = (await q(`SELECT ${FIELDS.replaceAll('$4', '$2')} FROM a_lead_entries n ${LEAD} WHERE n.id = $1::bigint AND n.env = $4::text AND n.created_at > $3::timestamptz`, [id, tz, shownFrom(now), of]).catch(orNone))[0];
      if (!r) return no(GONE, 404);
      const { row, message, answers, deployment, layout, lead } = entryOf(r, localYear(now, tz));
      return json({ ok: true, entry: { ...row, message, answers, deployment, layout, lead } });
    }

    const status = url.searchParams.get('status') || 'all';
    if (!Object.hasOwn(ENTRY_FILTERS, status)) return no('status must be accepted, blocked or test.', 400);
    const w = windowOf(url, now, tz);
    if (typeof w === 'string') return no(w, 400);
    try {
      const { count, cut, entries } = await listEntries(q, of, w, tz, ENTRY_FILTERS[status]!, LIST_MAX, now);
      return json({ ok: true, count, cut, entries: entries.map(e => e.row) });
    } catch (err) {
      if (!notMigrated(err)) throw err;
      return json({ ok: true, count: 0, cut: false, entries: [] });
    }
  });
}

const orNone = (err: unknown): Row[] => { if (notMigrated(err)) return []; throw err; };
const localYear = (now: Date, tz: string) => localDate(now, tz).slice(0, 4);
