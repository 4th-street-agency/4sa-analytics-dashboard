// Form entries: who sent a form and what they wrote, kept for up to 90 days so a name can show on its lead.
//   saveLeadEntry(env, entry)   what the site's own form route calls, after the inbox and CRM delivery. It never throws and
//                               gives up after 2 seconds. { saved, reason? }, where reason is one of SaveReason: a fixed
//                               word, never what the person typed, so it is safe to log. Nothing is logged here.
// Stored only on the live site (VERCEL_ENV production) and only with CRON_SECRET set, because the daily cleanup runs nowhere
// else. Email addresses and phone numbers are taken out of every text before it is cut to length (cleanText).
//
// The submission ID (ref) is made in the visitor's browser and comes with the lead event too. For an ID that is there already:
//   blocked, now accepted                 the row becomes the accepted one
//   blocked by the bot check, now not     the same, since such a row holds no details
//   the same details, or a bot check row  a retry: nothing changes
//   other details                         the site used one ID for two people: the new row has no ID, both are marked
//                                         ref_shared, neither names a lead, and the answer says ref_reused
import { db, nowOf, REF, type Env, type Query } from './shared.ts';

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
const EMAIL = new RegExp(String.raw`(?<![${LOCAL}])[${LOCAL}]+(?:\s{0,2}(?:[@\uff20\ufe6b]|%40)\s{0,2}(?:[${HOST}]+\.)+\p{L}[${HOST}]*|(?:[@\uff20\ufe6b]|%40)\p{L}[${HOST}]{2,})`, 'giu');
// Phone numbers, tried in this order where a number starts. Between digits: spaces, brackets, dots and every kind of dash.
const DASH = String.raw`\-\u2010-\u2015\u2212`, GAP = String.raw`[\s().${DASH}\u00b7\u2022_/]`, GAP0 = String.raw`[\s().${DASH}\u00b7\u2022_]`;
const NATIONAL = String.raw`\(?\d{3}${GAP}{0,3}\d{3}${GAP}{0,3}\d{4}(?!\d)(?:[\s,]{0,2}(?:x|ext\.?|extension)\s{0,2}\d{1,6})?`;
const PHONE = new RegExp([
  String.raw`[+\uff0b]\s{0,2}1${GAP}{0,3}${NATIONAL}`,                       // +1 614 555 0123
  String.raw`[+\uff0b]\s{0,2}\(?\d(?:${GAP}{0,3}\d){6,14}\d*`,               // +44 20 7946 0958
  String.raw`(?<!\d)(?:1${GAP}{0,3})?${NATIONAL}`,                           // (614) 555-0123, 6145550123
  // 020 7946 0958 and 01 42 68 53 00: 9 digits or more from a leading 0, but not a date such as 01-02-2026.
  String.raw`(?<![\d.,$\-])(?!\d{1,2}[\s.\-]\d{1,2}[\s.\-]\d{4}(?!\d))0\d(?:${GAP0}{0,2}\d){7,12}\d*`,
  String.raw`(?<![\d.,])\d{9,}`,                                             // any other run of 9 digits or more
  // 555-0123, with no area code. A round second half is a range, such as 500-1000, and stays.
  String.raw`(?<![\d$\u00a3\u20ac.,\-])[2-9]\d{2}[${DASH}](?![1-9]\d{2}0)\d{4}(?![\d\-])`
].join('|'), 'giu');

/** Text safe to store: no email address or phone number, then at most max characters. Not text: ''. Line breaks stay.
 *  This is pattern matching, so an unusual way of writing one ("dana at sample dot test") gets through. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const long = v.length > READ_MAX;
  let s = (long ? v.slice(0, READ_MAX) : v)
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    // Marks nobody sees, which would hide an address from the patterns (phones add them around a pasted number).
    .replace(/[\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ')
    .replace(EMAIL, '[email removed]')
    .replace(PHONE, '[phone removed]');
  if (long) s = s.slice(0, -READ_TAIL);
  // Half a character at the cut (or one sent that way) is dropped: Postgres refuses it.
  return s.trim().slice(0, max).replace(/\p{Cs}/gu, '').trim();
}

// ---------- Storing ----------

const line = (v: unknown, max: number): string | null => cleanText(v, max).replace(/\s+/g, ' ') || null;
const plain = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(v) ? v : null);
const pathOf = (v: unknown): string | null => (typeof v === 'string' && v.startsWith('/') ? line(v.split(/[?#]/)[0], MAX.path) : null);

function answersOf(v: unknown): Array<{ label: string; answer: string }> {
  const out: Array<{ label: string; answer: string }> = [];
  if (Array.isArray(v)) for (const a of v.slice(0, 50) as unknown[]) {
    if (!a || typeof a !== 'object') continue;
    const answer = line((a as Record<string, unknown>).answer, MAX.answer);
    if (answer) out.push({ label: line((a as Record<string, unknown>).label, MAX.label) ?? '', answer });
    if (out.length === MAX.answers) break;
  }
  return out;
}

const COLS = 'created_at, env, status, rule, form, first_name, last_name, company, message, answers, path, deployment, layout';
const VALS = `$2::timestamptz, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::text, $10::text, $11::jsonb, $12::text, $13::text, $14::text`;
/** The stored row holds what this person typed. */
const SAME = `(first_name IS NOT DISTINCT FROM $7::text AND last_name IS NOT DISTINCT FROM $8::text AND company IS NOT DISTINCT FROM $9::text
  AND message IS NOT DISTINCT FROM $10::text AND answers = $11::jsonb)`;

const INSERT = `INSERT INTO a_lead_entries (ref, ${COLS}) VALUES ($1::text, ${VALS})
  ON CONFLICT (env, ref) WHERE ref IS NOT NULL DO NOTHING RETURNING id`;
const REPLACE = `UPDATE a_lead_entries SET (${COLS}) = ROW(${VALS}) WHERE env = $3::text AND ref = $1::text
  AND ((status = 'blocked_turnstile' AND $4::text <> 'blocked_turnstile')
    OR (status = 'blocked_filter' AND $4::text = 'accepted' AND (NOT ref_shared OR ${SAME}))) RETURNING id`;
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
const notMigrated = (err: unknown) => ['42P01', '42703', '42P10'].includes(String((err as { code?: unknown } | null)?.code));

/** Stores one form submission for the live site. See the top of this file. */
export async function saveLeadEntry(env: Env, entry: LeadEntryInput): Promise<Saved> {
  let timer: ReturnType<typeof setTimeout> | undefined;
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
    const late = new Promise<Saved>(done => { timer = setTimeout(() => done(no('timeout')), GIVE_UP_MS); });
    // The database's own words can quote the row, so they go nowhere: only a fixed word comes out.
    const work = store(db(env), params).catch(err => no(notMigrated(err) ? 'not_migrated' : 'failed'));
    return await Promise.race([work, late]);
  } catch {
    return { saved: false, reason: 'failed' };
  } finally { clearTimeout(timer); }
}
