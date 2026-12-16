// Form entries (lead-entries.ts): storing one, reading them on the right lead, and deleting them on time. Every person
// and message here is made up. Nothing reaches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: plain JS module without types
import { migrate } from '../db/migrate.mjs';
import { cleanText, saveLeadEntry, type LeadEntryInput } from '../server/lead-entries.ts';
import * as index from '../server/index.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, type Clock } from './helpers.ts';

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
  for (const a of ['dana@sample.test', 'Dana+x@mail.sample.test', 'DANA@SAMPLE.TEST', "dana.o'reed@sample.test", 'dana @ sample.test', 'dana@gmail', 'dana%40sample.test', 'd\u200bana@sample.test']) {
    assert.equal(cleanText(a, 200), EMAIL, a);
    assert.equal(cleanText(`Write to ${a}, thanks`, 200), `Write to ${EMAIL}, thanks`, a);
  }
  for (const n of ['614-555-0123', '(614) 555-0123', '+1 614 555 0123', '614.555.0123', '6145550123', '+44 20 7946 0958', '1-614-555-0123', '1 (614) 555 0123', '+1 (614) 555-0123', '614/555-0123',
    '614\u2011555\u20110123', '614\u00a0555\u00a00123', '\u202d+1 (614) 555-0123\u202c', '614 - 555 - 0123', '020 7946 0958', '01 42 68 53 00', '+33 1 42 68 53 00', '0044 20 7946 0958', '+49 (0)30 12345678', '614-555-0123 ext. 45', '555-0123']) {
    assert.equal(cleanText(n, 200), PHONE, n);
    assert.equal(cleanText(`Call ${n}, after lunch`, 200), `Call ${PHONE}, after lunch`, n);
  }
  for (const keep of ['$12,500', '2026-12-16', '10:30', '43215', '3 cameras', '$500-1000', '500-1000 people', '12/16/2026 at 10:30', '2026-12-16 10:30', '01-02-2026 100 guests', '01.02.2026 100 guests', '01/02/2026 100 guests',
    '$1,250,000', '43215-1234', '1920x1080', '3 rooms, 2 days, 40 people', '@sampleco', '3@50.00', '2025 to 2026', '8am-5pm', '0.5 to 1.5 hours', 'Suite 200, 43215']) assert.equal(cleanText(keep, 200), keep);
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
  for (let pad = 0; pad < 30; pad++) assert.ok(!/dana|reed/.test(cleanText(' '.repeat(0) + 'y'.repeat(pad) + ' ' + many.repeat(Math.floor((19_985 - pad) / many.length)) + 'z '.repeat(5) + 'dana.reed@sample.test', 2000)));
  assert.ok(!/\p{Cs}/u.test(cleanText('x'.repeat(1999) + '\u{1F3A5}', 2000)), 'a character is never cut in half');
  const t0 = performance.now();
  for (const s of ['a', '1', '1 ', 'a@', 'a.', '(', '+1', '0 ', '%40', '1-', 'a@1.']) cleanText(s.repeat(500_000), 2000);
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
    const trap = { ...dana, get firstName(): string { throw quoted; } };
    assert.deepEqual(await saveLeadEntry(on(async () => []), trap), { saved: false, reason: 'failed' });
  } finally { Object.assign(console, saved); process.off('unhandledRejection', onLoose); }
  assert.deepEqual([lines, loose], [[], []]);
  const { q, env } = await setup();
  await q(`DROP TABLE a_lead_entries`);
  assert.deepEqual(await saveLeadEntry(env, dana), { saved: false, reason: 'not_migrated' });
});
