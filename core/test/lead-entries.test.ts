// Form entries (lead-entries.ts): storing one, reading them on the right lead, and deleting them on time. Every person
// and message here is made up. Nothing reaches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: plain JS module without types
import { migrate } from '../db/migrate.mjs';
import { collect } from '../server/collect.ts';
import { ENTRY_BATCH, entryRetentionJob } from '../server/entry-retention.ts';
import { runJobNow } from '../server/jobs.ts';
import { cleanText, entryCleanup, saveLeadEntry, type LeadEntryInput } from '../server/lead-entries.ts';
import { handle } from '../server/router.ts';
import * as index from '../server/index.ts';
import type { Env, Query } from '../server/shared.ts';
import { beacon, id, makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

const CRON = 'cron-secret-value';
const REF_A = '3F2504E0-4F89-41D3-9A0C-0305E82C3301', REF_B = '7d444840-9dc0-41d1-b245-5ffdce74fad2';
const dana: LeadEntryInput = {
  ref: REF_A, status: 'accepted', form: 'contact', path: '/contact', firstName: 'Dana', lastName: 'Reed', company: 'Sample Co',
  message: 'We need a studio.\nTwo days in March.', answers: [{ label: 'Budget', answer: '$12,500' }], deployment: 'abc123', layout: 'two-step'
};
const sam: LeadEntryInput = { ...dana, firstName: 'Sam', lastName: 'Cole', message: 'A short film.' };

async function setup(over: Partial<Env> = {}) {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, { CRON_SECRET: CRON, ...over }, clock);
  const rows = () => q(`SELECT * FROM a_lead_entries ORDER BY id`);
  return { q, env, clock, rows };
}

// ---------- Storing ----------

test('the migration adds the entries table and a_events.lead_ref, and runs twice', async () => {
  const { q } = await newDb();
  await migrate(q);
  await q(`INSERT INTO a_lead_entries (env, ref, status) VALUES ('production', 'x', 'accepted'), ('preview', 'x', 'accepted'), ('production', NULL, 'test'), ('production', NULL, 'test')`);
  await assert.rejects(q(`INSERT INTO a_lead_entries (env, ref, status) VALUES ('production', 'x', 'accepted')`), 'one row per ID and environment');
  await assert.rejects(q(`INSERT INTO a_lead_entries (env, status) VALUES ('production', 'spam')`), 'only the four statuses');
  const col = (await q(`SELECT is_nullable FROM information_schema.columns WHERE table_name = 'a_events' AND column_name = 'lead_ref'`))[0];
  assert.equal(col?.is_nullable, 'YES');
});

test('an entry is stored with every field, its ID in lower case', async () => {
  const { env, rows } = await setup();
  assert.equal(index.saveLeadEntry, saveLeadEntry, 'a site gets it from index.ts');
  assert.deepEqual(await saveLeadEntry(env, { ...dana, rule: 'ignored' }), { saved: true });
  const r = (await rows())[0]!;
  assert.deepEqual([r.ref, r.ref_shared, r.env, r.status, r.rule, r.form, r.first_name, r.last_name, r.company, r.message, r.answers, r.path, r.deployment, r.layout],
    [REF_A.toLowerCase(), false, 'production', 'accepted', null, 'contact', 'Dana', 'Reed', 'Sample Co', 'We need a studio.\nTwo days in March.', [{ label: 'Budget', answer: '$12,500' }], '/contact', 'abc123', 'two-step']);
  assert.equal(new Date(r.created_at as string).toISOString(), NOW.toISOString());
});

test('what may not be stored is refused with a fixed word, before the database is opened', async () => {
  let asked = 0;
  const env = makeEnv((async () => { asked++; return []; }) as Query, { CRON_SECRET: CRON });
  const say = async (e: Env, x: unknown) => saveLeadEntry(e, x as LeadEntryInput);
  for (const v of ['preview', 'development', undefined]) assert.deepEqual(await say({ ...env, VERCEL_ENV: v }, dana), { saved: false, reason: 'not_production' });
  for (const v of [undefined, '', '  ']) assert.deepEqual(await say({ ...env, CRON_SECRET: v }, dana), { saved: false, reason: 'no_cron' });
  for (const ref of ['dana@sample.test', '', undefined, 7, `${REF_A}x`, ` ${REF_A}`, `${REF_A}\n`]) assert.deepEqual(await say(env, { ...dana, ref }), { saved: false, reason: 'bad_ref' }, String(ref));
  for (const x of [null, undefined, 'text', 7, [dana], { ...dana, status: 'spam' }, { ...dana, status: undefined }, { ...dana, status: 'constructor' }]) assert.deepEqual(await say(env, x), { saved: false, reason: 'bad_entry' });
  assert.equal(asked, 0);
  assert.equal((await say(undefined as never, dana)).saved, false, 'no env at all does not throw');
});

test('cleanText removes email addresses and phone numbers, and keeps dates, prices and counts', () => {
  const EMAIL = '[email removed]', PHONE = '[phone removed]';
  for (const a of ['dana@sample.test', 'Dana+x@mail.sample.test', 'DANA@SAMPLE.TEST', "dana.o'reed@sample.test", 'dana @ sample.test', 'dana@gmail', 'dana%40sample.test', 'd\u200bana@sample.test', 'dana\u200d@sample.test', 'dana(at)sample.test', 'dana [at] sample.test', 'dana (AT) sample (dot) test']) {
    assert.equal(cleanText(a, 200), EMAIL, a);
    assert.equal(cleanText(`Write to ${a}, thanks`, 200), `Write to ${EMAIL}, thanks`, a);
  }
  for (const n of ['614-555-0123', '(614) 555-0123', '+1 614 555 0123', '614.555.0123', '6145550123', '+44 20 7946 0958', '1-614-555-0123', '1 (614) 555 0123', '+1 (614) 555-0123', '614/555-0123',
    '614\u2011555\u20110123', '614\u00a0555\u00a00123', '\u202d+1 (614) 555-0123\u202c', '614 - 555 - 0123', '020 7946 0958', '01 42 68 53 00', '+33 1 42 68 53 00', '0044 20 7946 0958', '+49 (0)30 12345678', '614-555-0123 ext. 45', '555-0123', '(614) - 555 - 0123', '614 555 01 23', '44 20 7946 0958', '6 1 4 5 5 5 0 1 2 3',
    '555 0123', '555.0123', '614,555,0123', '\uff16\uff11\uff14\uff0d555\uff0d0123', '\uff16\uff11\uff14 555 0123']) {
    assert.equal(cleanText(n, 200), PHONE, n);
    assert.equal(cleanText(`Call ${n}, after lunch`, 200), `Call ${PHONE}, after lunch`, n);
  }
  for (const keep of ['$12,500', '2026-12-16', '10:30', '43215', '3 cameras', '$500-1000', '500-1000 people', '12/16/2026 at 10:30', '2026-12-16 10:30', '01-02-2026 100 guests', '01.02.2026 100 guests', '01/02/2026 100 guests',
    '$1,250,000', '43215-1234', '1920x1080', '3 rooms, 2 days, 40 people', '@sampleco', '3@50.00', '2025 to 2026', '8am-5pm', '0.5 to 1.5 hours', 'Suite 200, 43215', '10000-25000', '2026-12-16 2026-12-18', '2025 2026 2027', '16 12 2026 1030', '1 000 000', '500 1000 people', '2500000', 'Oct 300 2026', 'Suite 400 1215 Elm St', 'Unit 300 4512 Main Street', 'Apt. 212 1415 Oak', 'budget 60000 80000', 'zips 90210 10001', 'Order 2345678', 'photos 5472 3648', '3840 2160', '1920 1080', '2025 2026', '12,500,000', '\u{1F469}\u200d\u{1F3A8}', 'meet (at) noon. Thanks']) assert.equal(cleanText(keep, 200), keep);
  assert.equal(cleanText('dana@sample.test or sam@sample.test, 614-555-0123 / +44 20 7946 0958.', 200), `${EMAIL} or ${EMAIL}, ${PHONE} / ${PHONE}.`);
  assert.equal(cleanText('mailto:dana@sample.test?subject=Hi', 200), `mailto:${EMAIL}?subject=Hi`);
  assert.equal(cleanText('  a\u0000b\r\nc\td  ', 200), 'a b\nc d', 'control characters go, line breaks stay');
  for (const v of [undefined, null, 7, {}, ['x']]) assert.equal(cleanText(v, 200), '');
});

test('text is cut after the addresses are out, and a huge or hostile text is quick', () => {
  for (let at = 1975; at <= 2001; at++) {
    for (const secret of ['dana.reed@sample.test', '(614) 555-0123']) {
      const out = cleanText('x'.repeat(at - 1) + ' ' + secret + ' end', 2000);
      assert.ok(out.length <= 2000);
      assert.ok(!/dana|reed|sample|614|555/.test(out), `${secret} at ${at}`);
    }
  }
  // An address across the point where reading stops, with enough removed before it to bring that point inside the cut.
  const many = 'a.long.address.for.this.test.only.with.a.very.long.name.so.that.it.shrinks.a.lot.once.it.is.taken.out.of.the.text.and.replaced.by.a.short.mark.instead.of.it.all@sample.test ';
  for (const secret of ['dana.reed@sample.test', '614-555-0123']) for (let kept = 1; kept < secret.length; kept++) {
    const before = many.repeat(115);
    const out = cleanText(before + 'y'.repeat(20_000 - before.length - kept - 1) + ' ' + secret, 2000);
    assert.ok(out.length < 2000 && !/dana|reed|614/.test(out), `${secret} with ${kept} characters read`);
  }
  assert.ok(!/\p{Cs}/u.test(cleanText('x'.repeat(1999) + '\u{1F3A5}', 2000)), 'a character is never cut in half');
  const t0 = performance.now();
  for (const s of ['a', '1', '1 ', 'a@', 'a.', '(', '+1', '0 ', '%40', '1-', 'a@1.', 'a(at)', 'a (at) b (dot) ', '(at', '555 ', '5,5', '\uff16', 'a\u200d']) cleanText(s.repeat(500_000), 2000);
  assert.ok(performance.now() - t0 < 1000, `${performance.now() - t0} ms`);
});

test('every field is cleaned and cut to its length, and at most 10 answers are kept', async () => {
  const { env, rows } = await setup();
  const mail = 'dana@sample.test', long = 'n'.repeat(3000);
  await saveLeadEntry(env, { ref: REF_A, status: 'blocked_filter', rule: `address ${mail}`, form: `contact ${mail}`, path: `/thanks/${mail}?email=${mail}#x`, firstName: mail, lastName: '614-555-0123', company: mail, message: mail,
    answers: [{ label: mail, answer: '614-555-0123' }, { label: 'x', answer: '' }, null, ...Array.from({ length: 20 }, () => ({ label: long, answer: long }))] as never, deployment: 'a b', layout: 'l'.repeat(65) });
  await saveLeadEntry(env, { ...dana, ref: REF_B, rule: long, form: long, firstName: `Da\nna ${long}`, lastName: long, company: long, message: long });
  const [a, b] = await rows() as any[];
  assert.ok(!/dana|sample|614|555/.test(JSON.stringify(a)), JSON.stringify(a));
  assert.deepEqual([a.first_name, a.last_name, a.company, a.message, a.rule, a.path], ['[email removed]', '[phone removed]', '[email removed]', '[email removed]', 'address [email removed]', '/thanks/[email removed]']);
  assert.deepEqual(a.answers[0], { label: '[email removed]', answer: '[phone removed]' });
  assert.deepEqual([a.answers.length, a.answers[1].label.length, a.answers[1].answer.length], [10, 60, 200]);
  assert.deepEqual([a.deployment, a.layout], [null, null], 'not a plain name, so not kept');
  assert.deepEqual([b.first_name.length, b.last_name.length, b.company.length, b.form.length, b.message.length], [100, 100, 100, 100, 2000]);
  assert.ok(b.first_name.startsWith('Da na '), 'a name is one line');
  await saveLeadEntry(env, { ...dana, ref: '7d444840-9dc0-41d1-b245-5ffdce74fad3', company: '614        555        0123' });
  assert.equal((await rows())[2]!.company, '[phone removed]', 'wide gaps do not hide a number');
});

test('a submission the bot check blocked leaves its ID, status, rule and form only', async () => {
  const { env, rows } = await setup();
  assert.deepEqual(await saveLeadEntry(env, { ...dana, status: 'blocked_turnstile', rule: 'timeout' }), { saved: true });
  const { id, created_at, ...r } = (await rows())[0]!;
  assert.deepEqual(r, { ref: REF_A.toLowerCase(), ref_shared: false, env: 'production', status: 'blocked_turnstile', rule: 'timeout', form: 'contact', first_name: null, last_name: null, company: null, message: null, answers: [], path: null, deployment: null, layout: null });
});

test('a retry never makes a second row, and an accepted row is never overwritten', async () => {
  const { env, rows } = await setup();
  const send = (x: LeadEntryInput) => saveLeadEntry(env, x);
  await send(dana);
  assert.deepEqual(await send({ ...dana, ref: REF_A.toLowerCase() }), { saved: true });
  assert.deepEqual(await send({ ...dana, status: 'blocked_filter', rule: 'links' }), { saved: true });
  assert.deepEqual(await send({ ...sam, status: 'blocked_turnstile' }), { saved: true }, 'it carries no details to compare');
  assert.deepEqual((await rows()).map(r => [r.status, r.first_name, r.rule, r.ref_shared]), [['accepted', 'Dana', null, false]]);
  // Blocked, then accepted after the person changed the message.
  await send({ ...dana, ref: REF_B, status: 'blocked_turnstile' });
  await send({ ...dana, ref: REF_B, status: 'blocked_filter', rule: 'links' });
  assert.deepEqual((await rows()).slice(1).map(r => [r.status, r.first_name, r.rule]), [['blocked_filter', 'Dana', 'links']]);
  assert.deepEqual(await send({ ...dana, ref: REF_B, message: 'No links now.' }), { saved: true });
  assert.deepEqual((await rows()).slice(1).map(r => [r.status, r.message, r.rule, r.ref_shared]), [['accepted', 'No links now.', null, false]]);
});

test('an ID that comes back with other details is marked as shared, and the new entry has no ID', async () => {
  const { env, rows } = await setup();
  await saveLeadEntry(env, dana);
  assert.deepEqual(await saveLeadEntry(env, sam), { saved: true, reason: 'ref_reused' });
  const seen = async () => (await rows()).map(r => [r.first_name, r.ref, r.ref_shared]);
  const two = [['Dana', REF_A.toLowerCase(), true], ['Sam', null, true]];
  assert.deepEqual(await seen(), two);
  assert.deepEqual(await saveLeadEntry(env, sam), { saved: true, reason: 'ref_reused' });
  assert.deepEqual(await saveLeadEntry(env, dana), { saved: true });
  assert.deepEqual(await seen(), two, 'a retry of either adds nothing');
  // Two blocked people on one ID, then a third who is accepted: nobody is lost.
  await saveLeadEntry(env, { ...dana, ref: REF_B, status: 'blocked_filter' });
  await saveLeadEntry(env, { ...sam, ref: REF_B, status: 'blocked_filter' });
  await saveLeadEntry(env, { ...dana, ref: REF_B, firstName: 'Lee' });
  assert.deepEqual((await rows()).slice(2).map(r => [r.first_name, r.status, r.ref_shared]), [['Dana', 'blocked_filter', true], ['Sam', 'blocked_filter', true], ['Lee', 'accepted', true]]);
});

test('a blocked person and another who is accepted on the same ID are both kept, and neither names a lead', async () => {
  const s = await site();
  await s.lead(1, REF_A); await saveLeadEntry(s.env, { ...dana, status: 'blocked_filter', rule: 'links' });
  // The second person's tracker is blocked, so only the first person's lead carries the ID.
  assert.deepEqual(await saveLeadEntry(s.env, { ...dana, firstName: 'Sam' }), { saved: true, reason: 'ref_reused' });
  assert.deepEqual(await s.names(), ['']);
  assert.deepEqual((await s.rows()).map(r => [r.first_name, r.status, r.rule, r.ref_shared]), [['Dana', 'blocked_filter', 'links', true], ['Sam', 'accepted', null, true]]);
  // No name on either: only the same details are one person.
  const blank = { ...dana, ref: REF_B, firstName: '', lastName: '' };
  await saveLeadEntry(s.env, { ...blank, status: 'blocked_filter' });
  assert.equal((await saveLeadEntry(s.env, { ...blank, message: 'Someone else' })).reason, 'ref_reused');
  // The same person in other capitals is one person.
  const ref = uuid(9);
  await saveLeadEntry(s.env, { ...dana, ref, status: 'blocked_filter' });
  assert.deepEqual(await saveLeadEntry(s.env, { ...dana, ref, firstName: 'DANA', message: 'No links now.' }), { saved: true });
});

test('two people at once on one ID are both kept and neither keeps the ID to themselves', async () => {
  const { env, rows } = await setup();
  const r = await Promise.all([saveLeadEntry(env, dana), saveLeadEntry(env, sam)]);
  assert.deepEqual(r.map(x => x.reason ?? '').sort(), ['', 'ref_reused']);
  assert.deepEqual((await rows()).map(x => x.ref_shared), [true, true]);
});

test('a database that refuses, hangs or is not migrated never fails the form, and nothing typed is logged', async () => {
  const lines: string[] = [], saved = { log: console.log, error: console.error, warn: console.warn };
  for (const k of ['log', 'error', 'warn'] as const) console[k] = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  const loose: unknown[] = [];
  const onLoose = (e: unknown) => { loose.push(e); };
  process.on('unhandledRejection', onLoose);
  try {
    const on = (q: unknown) => makeEnv(q as Query, { CRON_SECRET: CRON });
    const quoted = new Error('duplicate key: (Dana, Reed, We need a studio.)');
    assert.deepEqual(await saveLeadEntry(on(async () => { throw quoted; }), dana), { saved: false, reason: 'failed' });
    assert.deepEqual(await saveLeadEntry(on(() => { throw quoted; }), dana), { saved: false, reason: 'failed' });
    assert.deepEqual(await saveLeadEntry({ ...on(undefined), db: undefined, DATABASE_URL: undefined }, dana), { saved: false, reason: 'failed' });
    for (const code of ['42P01', '42703']) assert.deepEqual(await saveLeadEntry(on(async () => { throw Object.assign(new Error('missing'), { code }); }), dana), { saved: false, reason: 'not_migrated' });
    const t0 = Date.now();
    assert.deepEqual(await saveLeadEntry(on(() => new Promise(() => {})), dana), { saved: false, reason: 'timeout' });
    assert.ok(Date.now() - t0 < 2200, `${Date.now() - t0} ms`);
    // Each statement is quick enough alone, but not all of them together; and one that fails after the answer is quiet.
    const t1 = Date.now();
    assert.deepEqual(await saveLeadEntry(on(() => new Promise(r => setTimeout(() => r([]), 900))), dana), { saved: false, reason: 'timeout' });
    assert.ok(Date.now() - t1 < 2200, `${Date.now() - t1} ms`);
    assert.equal((await saveLeadEntry(on(() => new Promise((_, no) => setTimeout(() => no(quoted), 2050))), dana)).reason, 'timeout');
    await new Promise(r => setTimeout(r, 300));
    // The time spent cleaning counts too, and only the answers that can be kept are cleaned.
    const huge = '6 1 a@'.repeat(350_000), t2 = Date.now();
    await saveLeadEntry(on(() => new Promise(() => {})), { ...dana, firstName: huge, lastName: huge, company: huge, message: huge, answers: Array.from({ length: 50 }, () => ({ label: huge, answer: huge })) });
    assert.ok(Date.now() - t2 < 2200, `${Date.now() - t2} ms`);
    const trap = { ...dana, get firstName(): string { throw quoted; } };
    assert.deepEqual(await saveLeadEntry(on(async () => []), trap), { saved: false, reason: 'failed' });
  } finally { Object.assign(console, saved); process.off('unhandledRejection', onLoose); }
  assert.deepEqual([lines, loose], [[], []]);
  const { q, env } = await setup();
  await q(`DROP TABLE a_lead_entries`);
  assert.deepEqual(await saveLeadEntry(env, dana), { saved: false, reason: 'not_migrated' });
});

// ---------- Reading ----------

const DAY = 86_400_000;
/** A site with a signed-in person, and shortcuts for the events and answers these tests use. */
async function site(over: Partial<Env> = {}) {
  const s = await setup(over), cookie = await signIn(s.env);
  const call = async (path: string, init: RequestInit = {}, jar = cookie) => {
    // data and leads have route files of their own on a site, so the catch-all does not know them.
    const route = path.startsWith('data?') ? index.data : path.startsWith('leads?') ? index.leads : handle;
    const res = await route(new Request(`${SITE}/admin/api/${path}`, { ...init, headers: { cookie: jar, ...(init.headers || {}) } }), s.env);
    return { status: res.status, body: JSON.parse(await res.text().then(t => (t.startsWith('{') ? t : '{}'))) as any };
  };
  /** One form lead from visitor n, at the clock's time. */
  const lead = async (n: number, lead_ref?: string, extra: Record<string, unknown> = {}) => {
    const who = { visitor: id(n, 'v'), session: id(n, 's'), path: '/contact', ...extra };
    assert.equal((await collect(beacon({ type: 'pageview', ...who, path: '/' }, { ip: `203.0.113.${n}` }), s.env)).status, 204);
    assert.equal((await collect(beacon({ type: 'lead', ...who, lead_kind: 'form', lead_target: 'contact', lead_ref }, { ip: `203.0.113.${n}` }), s.env)).status, 204);
  };
  const at = (ms: number) => { s.clock.now = new Date(NOW.getTime() + ms); };
  const leads = async (query = `from=2026-10-01&to=2026-10-21`) => { const r = await call(`data?${query}`); assert.equal(r.status, 200); return r.body.leads; };
  const list = async (query = `from=2026-10-01&to=2026-10-21`) => { const r = await call(`lead-entries?${query}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  /** Names on the lead log, oldest lead first; '' for a lead with no entry. */
  const names = async (query?: string) => (await leads(query)).log.map((l: any) => l.entry?.name ?? '').reverse();
  return { ...s, cookie, call, lead, at, leads, list, names };
}
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('two people in the same second on one page each get their own name, whichever arrives first', async () => {
  const s = await site();
  await s.lead(1, uuid(1));
  await saveLeadEntry(s.env, { ...dana, ref: uuid(1) });
  await saveLeadEntry(s.env, { ...sam, ref: uuid(2), company: '' });
  await s.lead(2, uuid(2).toUpperCase());
  await s.lead(3);
  const L = await s.leads(), rows = (await s.list()).entries;
  const of = (name: string) => rows.find((r: any) => r.name === name);
  assert.deepEqual(L.log.map((l: any) => l.entry), [undefined, { id: of('Sam Cole').id, name: 'Sam Cole', company: '' }, { id: of('Dana Reed').id, name: 'Dana Reed', company: 'Sample Co' }]);
  assert.ok(!('entry' in L.log[0]), 'a lead with no entry has no such key');
  assert.deepEqual([L.entries, L.entryCleanup, L.total], [true, null, 3]);
});

test('the list: newest first, with the fields of the contract, filtered by status and period', async () => {
  const s = await site();
  s.at(-2 * DAY);
  await saveLeadEntry(s.env, { ...dana, ref: uuid(1), status: 'blocked_filter', rule: 'links' });
  await saveLeadEntry(s.env, { ...dana, ref: uuid(2), status: 'blocked_turnstile', rule: 'timeout' });
  s.at(-DAY);
  await saveLeadEntry(s.env, { ...dana, ref: uuid(3), status: 'test', lastName: '' });
  s.at(0);
  await s.lead(4, uuid(4));
  await saveLeadEntry(s.env, { ...dana, ref: uuid(4) });
  await saveLeadEntry(s.env, { ...sam, ref: uuid(5) });
  const all = await s.list();
  assert.deepEqual([all.ok, all.count, all.cut], [true, 5, false]);
  assert.deepEqual(all.entries.map((r: any) => [r.status, r.name, r.matched, r.shared]), [['accepted', 'Sam Cole', false, false], ['accepted', 'Dana Reed', true, false], ['test', 'Dana', false, false], ['blocked_turnstile', '', false, false], ['blocked_filter', 'Dana Reed', false, false]]);
  const last = all.entries[4];
  assert.deepEqual(last, { id: last.id, when: 'Oct 19, 12:00 PM', t: NOW.getTime() - 2 * DAY, status: 'blocked_filter', rule: 'links', form: 'contact', name: 'Dana Reed', company: 'Sample Co', page: '/contact', matched: false, shared: false });
  assert.equal(typeof last.id, 'string');
  const n = async (query: string) => (await s.list(query)).entries.length;
  const span = 'from=2026-10-01&to=2026-10-21';
  assert.deepEqual([await n(`${span}&status=accepted`), await n(`${span}&status=blocked`), await n(`${span}&status=test`), await n(`${span}&status=all`)], [2, 2, 1, 5]);
  assert.equal(await n('from=2026-10-20&to=2026-10-20'), 1);
  assert.equal(await n('p=28'), 3, 'p ends yesterday, as on every page');
  assert.equal(await n(`${span}&env=preview`), 0);
  for (const bad of ['status=spam', 'from=2026-10-20', 'p=0', 'env=x']) { const r = await s.call(`lead-entries?${bad}`); assert.deepEqual([r.status, r.body.ok, typeof r.body.message], [400, false, 'string'], bad); }
});

test('the list stops at 500 and says there are more', async () => {
  const s = await site();
  await s.q(`INSERT INTO a_lead_entries (env, ref, status, created_at, first_name) SELECT 'production', 'r' || n, 'accepted', $1::timestamptz - n * interval '1 second', 'N' || n FROM generate_series(1, 501) n`, [NOW.toISOString()]);
  const r = await s.list();
  assert.deepEqual([r.entries.length, r.count, r.cut, r.entries[0].name, r.entries[499].name], [500, 501, true, 'N1', 'N500']);
});

test('one entry by id has the message, the answers and the lead it belongs to', async () => {
  const s = await site();
  await s.lead(1, uuid(1), { referrer_host: 'google.com', utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'fall' });
  await saveLeadEntry(s.env, { ...dana, ref: uuid(1), firstName: '<img src=x onerror=alert(1)>' });
  await saveLeadEntry(s.env, { ...sam, ref: uuid(2), status: 'blocked_turnstile' });
  const list = (await s.list()).entries, log = (await s.leads()).log[0];
  const one = await s.call(`lead-entries?id=${list[1].id}`);
  assert.deepEqual([one.status, one.body], [200, { ok: true, entry: {
    ...list[1], message: 'We need a studio.\nTwo days in March.', answers: [{ label: 'Budget', answer: '$12,500' }], deployment: 'abc123', layout: 'two-step',
    lead: { id: log.id, when: 'Oct 21, 12:00 PM', source: log.source, medium: log.medium, campaign: 'fall', device: 'Phone', landing: '/' }
  } }]);
  assert.equal(one.body.entry.name, '<img src=x onerror=alert(1)> Reed', 'text is answered as it was typed; the page shows it as text');
  const bot = (await s.call(`lead-entries?id=${list[0].id}`)).body.entry;
  assert.deepEqual([bot.name, bot.page, bot.message, bot.answers, bot.deployment, bot.layout, bot.lead], ['', '', '', [], '', '', null]);
  assert.equal((await s.call('lead-entries?id=999')).status, 404);
  for (const bad of ['0', 'abc', '1;2', '-1', '9'.repeat(30)]) assert.equal((await s.call(`lead-entries?id=${encodeURIComponent(bad)}`)).status, 400, bad);
});

test('a shared ID, a blocked or test entry, and a second lead with the ID get no name', async () => {
  const s = await site();
  // The same visitor's event twice: the earliest lead only, also when a period leaves the earliest out.
  s.at(-5 * DAY); await s.lead(1, uuid(1)); await saveLeadEntry(s.env, { ...dana, ref: uuid(1) });
  s.at(-DAY); await s.lead(1, uuid(1));
  s.at(0);
  assert.deepEqual(await s.names(), ['Dana Reed', '']);
  assert.deepEqual(await s.names('from=2026-10-20&to=2026-10-20'), [''], 'the second lead does not take the name over');
  for (const [n, status] of [[3, 'blocked_filter'], [4, 'blocked_turnstile'], [5, 'test']] as const) { await s.lead(n, uuid(n)); await saveLeadEntry(s.env, { ...sam, ref: uuid(n), status }); }
  assert.deepEqual(await s.names(), ['Dana Reed', '', '', '', '']);
  // A second person on the first ID: the name that was there goes too, and both are in the list.
  await saveLeadEntry(s.env, { ...sam, ref: uuid(1) });
  assert.deepEqual(await s.names(), ['', '', '', '', '']);
  const rows = (await s.list('from=2026-10-01&to=2026-10-21&status=accepted')).entries;
  assert.deepEqual(rows.map((r: any) => [r.name, r.matched, r.shared]), [['Sam Cole', false, true], ['Dana Reed', false, true]]);
  assert.equal((await s.call(`lead-entries?id=${rows[1].id}`)).body.entry.lead, null);
});

test('one ID on the leads of two visitors names neither, even when only one entry was saved', async () => {
  const s = await site();
  // The first person's entry failed to save, so the second person's is the only one with this ID.
  s.at(-5 * DAY); await s.lead(1, uuid(1));
  s.at(-DAY); await s.lead(2, uuid(1)); await saveLeadEntry(s.env, { ...sam, ref: uuid(1) });
  s.at(0);
  assert.deepEqual(await s.names(), ['', '']);
  for (const day of ['2026-10-16', '2026-10-20']) assert.deepEqual(await s.names(`from=${day}&to=${day}`), [''], 'a period that holds one of the two leads');
  const [row] = (await s.list()).entries;
  assert.deepEqual([row.name, row.matched, row.shared], ['Sam Cole', false, true]);
  const one = (await s.call(`lead-entries?id=${row.id}`)).body.entry;
  assert.deepEqual([one.matched, one.shared, one.lead], [false, true, null]);
});

test('an entry of another environment, or a call with its ID, names no lead', async () => {
  const s = await site();
  await collect(beacon({ type: 'lead', visitor: id(1, 'v'), session: id(1, 's'), path: '/contact', lead_kind: 'form', lead_ref: uuid(1) }), { ...s.env, VERCEL_ENV: 'preview' });
  await saveLeadEntry(s.env, { ...dana, ref: uuid(1) });
  const p = await s.leads('from=2026-10-01&to=2026-10-21&env=preview');
  assert.deepEqual([p.log.length, 'entry' in p.log[0], p.entries], [1, false, false]);
  assert.equal((await s.list()).entries[0].matched, false);
  await s.q(`UPDATE a_events SET env = 'production', lead_kind = 'call'`);
  assert.deepEqual([(await s.names()), (await s.list()).entries[0].matched], [[''], false]);
});

test('a reused ID: both rows answer shared: true, in the list and by id, and neither has a lead', async () => {
  const s = await site();
  await s.lead(1, uuid(1)); await saveLeadEntry(s.env, { ...dana, ref: uuid(1) });
  await s.lead(2, uuid(1)); await saveLeadEntry(s.env, { ...sam, ref: uuid(1) });
  assert.deepEqual((await s.rows()).map(r => [r.ref, r.ref_shared]), [[uuid(1), true], [null, true]]);
  const rows = (await s.list()).entries;
  assert.deepEqual(rows.map((r: any) => [r.shared, r.matched]), [[true, false], [true, false]]);
  for (const r of rows) { const one = (await s.call(`lead-entries?id=${r.id}`)).body.entry; assert.deepEqual([one.shared, one.lead], [true, null]); }
  assert.deepEqual(await s.names(), ['', '']);
});

test('count is every entry of the period and status, before the cut at 500', async () => {
  const s = await site();
  const add = (status: string, n: number, at: Date) => s.q(`INSERT INTO a_lead_entries (env, status, created_at) SELECT 'production', $1::text, $2::timestamptz FROM generate_series(1, ${n})`, [status, at.toISOString()]);
  await add('accepted', 503, NOW); await add('blocked_filter', 500, NOW); await add('accepted', 40, new Date(NOW.getTime() - 60 * DAY));
  const of = async (status: string) => { const r = await s.list(`from=2026-10-01&to=2026-10-21&status=${status}`); return [r.entries.length, r.count, r.cut]; };
  assert.deepEqual([await of('accepted'), await of('blocked'), await of('all'), await of('test')], [[500, 503, true], [500, 500, false], [500, 1003, true], [0, 0, false]]);
});

test('env works on both reads as it does on data, and a delete takes none', async () => {
  const s = await site();
  await saveLeadEntry(s.env, dana);
  const one = (await s.list()).entries[0].id;
  for (const env of ['', 'production']) {
    assert.equal((await s.list(`from=2026-10-01&to=2026-10-21&env=${env}`)).count, 1);
    assert.equal((await s.call(`lead-entries?id=${one}&env=${env}`)).status, 200);
  }
  for (const env of ['preview', 'development']) {
    assert.deepEqual(await s.list(`from=2026-10-01&to=2026-10-21&env=${env}`), { ok: true, count: 0, cut: false, entries: [] });
    assert.equal((await s.call(`lead-entries?id=${one}&env=${env}`)).status, 404);
  }
  for (const path of ['p=28', `id=${one}`]) assert.equal((await s.call(`lead-entries?${path}&env=other`)).status, 400, path);
  assert.equal((await s.call(`lead-entries?id=${one}&env=other`, { method: 'DELETE', headers: { origin: SITE } })).status, 200);
});

test('a lead removed from the figures keeps its name in the removed list', async () => {
  const s = await site();
  await s.lead(1, uuid(1)); await saveLeadEntry(s.env, { ...dana, ref: uuid(1) });
  const before = (await s.leads()).log[0];
  const put = await s.call(`leads?id=${before.id}`, { method: 'PUT', headers: { origin: SITE, 'content-type': 'application/json' }, body: '{"removed":true}' });
  assert.equal(put.status, 200);
  const L = await s.leads();
  assert.deepEqual([L.total, L.removed[0].entry], [0, before.entry]);
  await s.lead(2);
  await s.q(`INSERT INTO a_lead_removals (event_id, removed_by) SELECT max(id), 'person@sample.test' FROM a_events`);
  assert.ok(!('entry' in (await s.leads()).removed[0]));
});

test('an entry 90 days old is in no answer, even when the cleanup never ran', async () => {
  const s = await site();
  const ages = [89, 89.99, 90.01, 91];
  for (const [i, age] of ages.entries()) { s.at(-age * DAY); await s.lead(i + 1, uuid(i + 1)); await saveLeadEntry(s.env, { ...dana, ref: uuid(i + 1), firstName: `Day${Math.floor(age)}` }); }
  s.at(0);
  const span = 'from=2026-07-01&to=2026-10-21';
  const ids = (await s.q(`SELECT id FROM a_lead_entries ORDER BY id`)).map(r => String(r.id));
  assert.deepEqual((await s.list(span)).entries.map((r: any) => r.name), ['Day89 Reed', 'Day89 Reed']);
  assert.equal((await s.list(span)).count, 2);
  assert.deepEqual(await s.names(span), ['', '', 'Day89 Reed', 'Day89 Reed']);
  assert.deepEqual(await Promise.all(ids.map(async i => (await s.call(`lead-entries?id=${i}`)).status)), [200, 200, 404, 404]);
  await s.q(`DELETE FROM a_lead_entries WHERE created_at > $1::timestamptz`, [new Date(NOW.getTime() - 90 * DAY).toISOString()]);
  const L = await s.leads(span);
  assert.deepEqual([L.entries, L.entryCleanup], [false, { lastOk: null }], 'nothing to show, and the warning still says rows are left');
});

test('deleting an entry takes the name off and keeps the lead', async () => {
  const s = await site();
  await s.lead(1, uuid(1)); await s.lead(2, uuid(1)); await s.lead(3, uuid(3));
  await saveLeadEntry(s.env, { ...dana, ref: uuid(1) }); await saveLeadEntry(s.env, { ...sam, ref: uuid(3) });
  const one = (await s.list()).entries.find((r: any) => r.name === 'Dana Reed').id;
  const del = (q: string, headers: Record<string, string> = { origin: SITE }, jar?: string) => s.call(`lead-entries?${q}`, { method: 'DELETE', headers }, jar);
  assert.equal((await del(`id=${one}`, { origin: 'https://elsewhere.test' })).status, 403);
  assert.equal((await del(`id=${one}`, { origin: SITE }, 'x=1')).status, 401);
  assert.equal((await del('id=')).status, 400);
  assert.equal((await s.list()).count, 2, 'a refused delete deletes nothing');
  assert.deepEqual(await del(`id=${one}`), { status: 200, body: { ok: true } });
  const gone = await del(`id=${one}`);
  assert.deepEqual([gone.status, gone.body.ok, typeof gone.body.message], [404, false, 'string']);
  assert.equal((await s.call(`lead-entries?id=${one}`)).status, 404);
  assert.deepEqual([(await s.leads()).total, await s.names()], [3, ['', '', 'Sam Cole']]);
  assert.deepEqual((await s.q(`SELECT lead_ref FROM a_events WHERE type = 'lead' ORDER BY id`)).map(r => r.lead_ref), [null, null, uuid(3)], 'the ID goes from every lead that carried it');
});

test('signed out is 401, and another method is 405', async () => {
  const s = await site();
  for (const p of ['lead-entries', 'lead-entries?id=1']) assert.equal((await s.call(p, {}, 'x=1')).status, 401);
  for (const method of ['POST', 'PUT']) assert.equal((await s.call('lead-entries', { method, headers: { origin: SITE } })).status, 405);
});

test('before the migration the pages work, the list is empty and one entry is 404', async () => {
  for (const drop of [[`DROP TABLE a_lead_entries`], [`ALTER TABLE a_events DROP COLUMN lead_ref`], [`DROP TABLE a_lead_entries`, `ALTER TABLE a_events DROP COLUMN lead_ref`]]) {
    const s = await site();
    await s.lead(1);
    for (const d of drop) await s.q(d);
    const L = await s.leads();
    assert.deepEqual([L.total, L.entries, L.entryCleanup, 'entry' in L.log[0]], [1, false, null, false]);
    assert.deepEqual(await s.list(), { ok: true, count: 0, cut: false, entries: [] });
    assert.equal((await s.call('lead-entries?id=1')).status, 404);
    assert.equal((await s.call('lead-entries?id=1', { method: 'DELETE', headers: { origin: SITE } })).status, 404);
  }
});

test('the cleanup warning: quiet while nothing is old, and on when the last clean run is missing, old or left rows', async () => {
  const { q } = await newDb();
  const is = (env = 'production') => entryCleanup(q, env, NOW);
  const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
  const job = (lastOk: string | null, more: boolean) => q(`INSERT INTO a_jobs (id, last_ok_at, more) VALUES ('entry-retention', $1::timestamptz, $2::bool) ON CONFLICT (id) DO UPDATE SET last_ok_at = EXCLUDED.last_ok_at, more = EXCLUDED.more`, [lastOk, more]);
  const entry = (h: number) => q(`INSERT INTO a_lead_entries (env, status, created_at) VALUES ('production', 'accepted', $1::timestamptz)`, [ago(h)]);
  assert.equal(await is(), null, 'no entries');
  await entry(47);
  assert.equal(await is(), null, 'every entry is newer than 48 hours');
  await entry(49);
  assert.deepEqual(await is(), { lastOk: null }, 'it never ran');
  assert.equal(await is('preview'), null);
  await job(ago(47), false);
  assert.equal(await is(), null);
  await job(ago(49), false);
  assert.deepEqual(await is(), { lastOk: ago(49) });
  await job(ago(1), true);
  assert.deepEqual(await is(), { lastOk: ago(1) }, 'rows were left behind');
  await q(`UPDATE a_jobs SET last_ok_at = NULL, more = false`);
  assert.deepEqual(await is(), { lastOk: null });
});

// ---------- Deleting on time ----------

test('entry-retention deletes entries older than 88 days and clears the ID from old leads, in batches', async () => {
  const s = await site();
  const run = (ms: number) => entryRetentionJob.run({ q: s.q, env: s.env, request: new Request(`${SITE}/admin/api/cron`), deadline: Date.now() + ms });
  for (const [i, age] of [87, 87.9, 88.1, 91].entries()) { s.at(-age * DAY); await s.lead(i + 1, uuid(i + 1)); await saveLeadEntry(s.env, { ...dana, ref: uuid(i + 1) }); }
  s.at(-89 * DAY); await s.lead(5, uuid(5));
  // The same ID on a new lead: it goes with the entry, or the next entry with that ID would name the wrong person.
  s.at(-DAY); await s.lead(6, uuid(4));
  s.at(0);
  const first = await run(60_000);
  assert.deepEqual([first.more, first.clean], [false, true]);
  assert.match(String(first.note), /2 form entries older than 88 days/);
  const refs = async () => (await s.q(`SELECT lead_ref FROM a_events WHERE type = 'lead' ORDER BY id`)).map(r => r.lead_ref);
  assert.deepEqual((await s.rows()).map(r => r.ref), [uuid(1), uuid(2)]);
  assert.deepEqual(await refs(), [uuid(1), uuid(2), null, null, null, null]);
  assert.deepEqual((await s.q(`SELECT count(*)::int AS n FROM a_events`))[0], { n: 12 }, 'the events stay');

  const old = new Date(NOW.getTime() - 95 * DAY).toISOString();
  await s.q(`INSERT INTO a_lead_entries (env, status, created_at) SELECT CASE WHEN n % 2 = 0 THEN 'production' ELSE 'preview' END, 'test', $1::timestamptz FROM generate_series(1, ${ENTRY_BATCH + 7}) n`, [old]);
  await s.q(`UPDATE a_events SET ts = $1::timestamptz, lead_ref = 'x' || id WHERE type = 'lead' AND lead_ref IS NULL`, [old]);
  const cut = await run(-1);
  assert.deepEqual([cut.more, cut.clean], [true, false]);
  assert.equal((await s.rows()).length, 9, 'one batch ran');
  const rest = await run(60_000);
  assert.deepEqual([rest.more, (await s.rows()).length, await refs()], [false, 2, [uuid(1), uuid(2), null, null, null, null]]);
});

test('an old lead keeps its ID until its entry is gone, so a newer lead with that ID never takes the name', async () => {
  const s = await site();
  s.at(-88 * DAY - 1000); await s.lead(1, uuid(1));
  s.at(-88 * DAY + 1000); await saveLeadEntry(s.env, { ...dana, ref: uuid(1) });
  s.at(-DAY); await s.lead(1, uuid(1));
  s.at(0);
  const run = () => entryRetentionJob.run({ q: s.q, env: s.env, request: new Request(SITE), deadline: Date.now() + 60_000 });
  await run();
  assert.deepEqual(await s.names('from=2026-07-01&to=2026-10-21'), ['Dana Reed', '']);
  s.at(DAY / 2);
  await run();
  assert.deepEqual([(await s.rows()).length, (await s.q(`SELECT count(lead_ref)::int AS n FROM a_events`))[0]!.n], [0, 0]);
});

test('the cleanup runs before every other job, and a run that left rows behind turns the warning on', async () => {
  const s = await site();
  const status = async () => (await (await index.status(new Request(`${SITE}/admin/api/status`, { headers: { cookie: s.cookie } }), s.env)).json() as any).cron;
  assert.equal((await status()).entries, null);
  const tick = async () => (await s.call('cron', { headers: { authorization: `Bearer ${CRON}` } })).body.ran;
  s.at(-95 * DAY); await saveLeadEntry(s.env, dana);
  s.at(0);
  assert.deepEqual([(await status()).entries, (await s.leads()).entryCleanup], [{ lastOk: null }, { lastOk: null }]);
  const ran = await tick();
  assert.deepEqual([ran[0].id, ran[0].error, ran[0].more], ['entry-retention', null, false]);
  assert.equal((await s.rows()).length, 0);
  await saveLeadEntry(s.env, dana);
  // Three days with no cron at all, then a run that ran out of time, then a clean one.
  s.at(3 * DAY);
  s.env.ANALYTICS_ALLOWLIST = 'person@sample.test';
  const cookie = await signIn(s.env);
  const cleanup = async () => { const st = await (await index.status(new Request(`${SITE}/admin/api/status`, { headers: { cookie } }), s.env)).json() as any; return st.cron.entries; };
  assert.deepEqual(await cleanup(), { lastOk: NOW.toISOString() });
  await s.q(`INSERT INTO a_lead_entries (env, status, created_at) SELECT 'production', 'test', '2026-01-01' FROM generate_series(1, ${ENTRY_BATCH})`);
  const slow = await runJobNow(s.q, s.env, new Request(`${SITE}/admin/api/cron`), 'entry-retention', -1);
  assert.deepEqual([slow.ran, slow.more, await cleanup()], [true, true, { lastOk: NOW.toISOString() }], 'a run that left rows is not a clean run');
  await runJobNow(s.q, s.env, new Request(`${SITE}/admin/api/cron`), 'entry-retention');
  assert.equal(await cleanup(), null);
});

test('before the migration the cleanup does nothing, says why, and status still answers', async () => {
  const s = await site();
  await s.q(`DROP TABLE a_lead_entries`);
  const r = await entryRetentionJob.run({ q: s.q, env: s.env, request: new Request(SITE), deadline: Date.now() + 60_000 });
  assert.deepEqual([r.more, r.clean], [false, false], 'a run that found no table is not a clean one');
  assert.match(String(r.note), /migration/);
  const st = await index.status(new Request(`${SITE}/admin/api/status`, { headers: { cookie: s.cookie } }), s.env);
  assert.deepEqual([st.status, (await st.json() as any).cron.entries], [200, null]);
});
