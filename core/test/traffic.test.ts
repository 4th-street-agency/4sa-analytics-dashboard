import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { data, windowOf, type Window } from '../server/data.ts';
import { getTraffic, listLeads, type Counts, type TrafficQuery } from '../server/traffic.ts';
import type { Env, Query } from '../server/shared.ts';
import { chicagoDay, history, id, insertAll, makeEnv, newDb, NOW, signIn, SITE, UA, type SeedEvent } from './helpers.ts';

const TZ = 'America/Chicago';
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const KEYS = ['visitors', 'sessions', 'pageviews', 'calls', 'forms', 'emails', 'leads'] as const;

let q: Query, env: Env, cookie: string, seed: SeedEvent[], w: Window;
const base = (over: Partial<TrafficQuery> = {}): TrafficQuery => ({ env: 'production', w, tz: TZ, kinds: ['form', 'call', 'email'], ...over });
const dash = async (qs = '?p=28'): Promise<any> => (await data(new Request(`${SITE}/admin/api/data${qs}`, { headers: { cookie } }), env)).json();

// Hand-made visitors on top of the fake history.
const A = id(1, 'ca'), B = id(2, 'ca'), C = id(3, 'ca'), D = id(4, 'ca'), R = id(5, 'ca'), S = id(6, 'ca'), E = id(7, 'ca');
const THANKS = '/contact/thank-you';
const at = (iso: string) => new Date(iso);
const pv = (visitor: string, ts: string, path: string, extra: Partial<SeedEvent> = {}): SeedEvent =>
  ({ ts: at(ts), env: 'production', visitor, session: visitor.replace('ca', 'cs'), type: 'pageview', path, ua: UA.iphone, ...extra });
const lead = (visitor: string, ts: string, path: string, kind: 'form' | 'call' | 'email', target: string, extra: Partial<SeedEvent> = {}): SeedEvent =>
  ({ ...pv(visitor, ts, path, extra), type: 'lead', lead_kind: kind, lead_target: target });

before(async () => {
  ({ q } = await newDb());
  env = makeEnv(q);
  const win = windowOf(new URL('https://x/?p=28'), NOW, TZ);
  assert.ok(typeof win !== 'string');
  w = win;
  assert.deepEqual([w.from, w.to, w.prevFrom, w.prevTo], ['2026-09-23', '2026-10-20', '2026-08-26', '2026-09-22']);
  seed = history();
  const news = { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'fall-news' };
  seed.push(
    // A lands on /landing-a from the newsletter and reaches the thank you page inside the window.
    pv(A, '2026-10-10T15:00:00Z', '/landing-a', news), pv(A, '2026-10-10T15:05:00Z', THANKS, news),
    // B reached the thank you page at 11:30 PM on Sep 22 local time (Sep 23 in UTC), the night before the window starts.
    pv(B, '2026-09-23T04:30:00Z', THANKS, { referrer_host: 'duckduckgo.com' }),
    pv(B, '2026-09-23T18:00:00Z', '/landing-b', { referrer_host: 'duckduckgo.com', session: id(9, 'cs') }),
    // C reaches it at 11:30 PM on Oct 20 local time, the last day of the window (Oct 21 in UTC).
    pv(C, '2026-10-21T04:00:00Z', '/landing-c', { referrer_host: 'reddit.com', ua: UA.mac }),
    pv(C, '2026-10-21T04:30:00Z', THANKS, { referrer_host: 'reddit.com', ua: UA.mac }),
    // D reaches it this morning, after the window.
    pv(D, '2026-10-21T14:00:00Z', THANKS),
    // R calls, and the call is removed in the dashboard. S taps a share link (mailto:?subject=x).
    pv(R, '2026-10-15T16:00:00Z', '/pricing'), lead(R, '2026-10-15T16:01:00Z', '/pricing', 'call', '+15555550199'),
    pv(S, '2026-10-16T16:00:00Z', '/blog'), lead(S, '2026-10-16T16:01:00Z', '/blog', 'email', '?subject=x'),
    // E clicks an email address at 3:00 PM local time.
    pv(E, '2026-10-19T19:59:00Z', '/faq', { ua: UA.mac }), lead(E, '2026-10-19T20:00:00Z', '/faq', 'email', 'hello@sample.test?subject=Hi', { ua: UA.mac })
  );
  // Noise that must never count: a test event and a preview event.
  seed.push({ ...pv(id(8, 'tv'), '2026-10-18T16:00:00Z', '/contact'), is_test: true });
  seed.push({ ...pv(id(9, 'pv'), '2026-10-18T16:00:00Z', '/contact'), env: 'preview' });
  await insertAll(q, seed);
  const removed = await q(`SELECT id FROM a_events WHERE visitor = $1 AND type = 'lead'`, [R]);
  await q(`INSERT INTO a_lead_removals (event_id, removed_by) VALUES ($1, 'person@sample.test')`, [removed[0]!.id]);
  cookie = await signIn(env);
});

/** Production events inside the window, test events, removed leads and share clicks left out. */
const inWindow = () => seed.filter(e => e.env === 'production' && !e.is_test && chicagoDay(e.ts) >= w.from && chicagoDay(e.ts) <= w.to
  && !(e.type === 'lead' && (e.visitor === R || (e.lead_target || '').startsWith('?'))));
const pick = (c: Counts) => Object.fromEntries(KEYS.map(k => [k, c[k]]));

test('getTraffic total matches the dashboard', async () => {
  const [t, d] = await Promise.all([getTraffic(q, base(), 'total'), dash()]);
  assert.deepEqual(t.window, { from: w.from, to: w.to, prevFrom: w.prevFrom, prevTo: w.prevTo });
  assert.deepEqual(t.rows, []);
  assert.equal(t.totals.visitors, d.traffic.visitors);
  assert.equal(t.totals.pageviews, d.traffic.views);
  assert.equal(t.totals.sessions, d.traffic.sessions);
  assert.equal(t.totals.calls, d.leads.calls);
  assert.equal(t.totals.forms, d.leads.forms);
  assert.equal(t.totals.emails, d.leads.emails);
  assert.equal(t.totals.leads, d.leads.total);
  assert.equal(t.previous.visitors, d.traffic.prevVisitors);
  assert.deepEqual([t.previous.calls, t.previous.forms, t.previous.emails, t.previous.leads],
    [d.leads.prev.calls, d.leads.prev.forms, d.leads.prev.emails, d.leads.prev.total]);
  assert.equal('conversions' in t.totals, false, 'no conversions without a conversion page');
  assert.ok(t.totals.visitors > 300 && t.totals.calls > 0 && t.totals.forms > 0 && t.totals.emails > 0, 'the seed has every kind');
  // Counted kinds follow the site's setting; each kind still counts its own events.
  const fc = await getTraffic(q, base({ kinds: ['form', 'call'] }), 'total');
  assert.equal(fc.totals.leads, fc.totals.forms + fc.totals.calls);
  assert.equal(fc.totals.emails, t.totals.emails);
});

test('by source sums to totals', async () => {
  const [t, d] = await Promise.all([getTraffic(q, base(), 'source'), dash()]);
  for (const k of KEYS) assert.equal(sum(t.rows.map(r => r[k])), t.totals[k], `${k} by source sums to the total`);
  assert.ok(t.rows.every((r, i) => !i || t.rows[i - 1]!.visitors > r.visitors || (t.rows[i - 1]!.visitors === r.visitors && t.rows[i - 1]!.leads >= r.leads)), 'biggest first');
  for (const r of t.rows) assert.deepEqual(Object.keys(r).filter(k => !(KEYS as readonly string[]).includes(k)).sort(), ['campaign', 'channel', 'medium', 'source']);
  // Folded by source name, the rows are the dashboard's Sources table.
  const bySource = new Map<string, [number, number]>();
  for (const r of t.rows) { const x = bySource.get(r.source!) || [0, 0]; bySource.set(r.source!, [x[0] + r.visitors, x[1] + r.leads]); }
  assert.deepEqual([...bySource.entries()].map(([k, v]) => [k, ...v]).sort(), [...d.traffic.sources].sort());
  const news = t.rows.find(r => r.source === 'newsletter')!;
  assert.deepEqual([news.channel, news.medium, news.campaign, news.visitors], ['Email', 'email', 'fall-news', 1]);
});

test('by day has one row per day', async () => {
  const [t, d] = await Promise.all([getTraffic(q, base(), 'day'), dash()]);
  assert.equal(t.rows.length, 28);
  assert.equal(t.rows[0]!.day, w.from);
  assert.equal(t.rows[27]!.day, w.to);
  assert.ok(t.rows.every((r, i) => !i || r.day! > t.rows[i - 1]!.day!), 'oldest first');
  assert.deepEqual(t.rows.map(r => r.visitors), d.traffic.byDay);
  assert.deepEqual(t.rows.map(r => r.sessions), d.traffic.sessionsByDay);
  assert.deepEqual(t.rows.map(r => r.leads), d.leads.byDay);
  assert.deepEqual(t.rows.map(r => r.calls), d.leads.callsByDay);
  for (const k of KEYS) assert.equal(sum(t.rows.map(r => r[k])), t.totals[k], `${k} by day sums to the total`);
});

test('by page matches the dashboard Pages table', async () => {
  const [t, d] = await Promise.all([getTraffic(q, base(), 'page'), dash()]);
  assert.ok(t.rows.length > 5 && t.rows.length <= 100);
  assert.ok(t.rows.every((r, i) => !i || t.rows[i - 1]!.visitors >= r.visitors), 'most visitors first');
  for (const [path, views, visitors, , , leads] of d.traffic.pages) {
    const r = t.rows.find(x => x.path === path)!;
    assert.deepEqual([r.pageviews, r.visitors, r.leads], [views, visitors, leads], path);
  }
  assert.equal(sum(t.rows.map(r => r.pageviews)), t.totals.pageviews);
});

test('path filter', async () => {
  const ev = inWindow();
  const viewers = new Set(ev.filter(e => e.type === 'pageview' && e.path === '/contact').map(e => e.visitor));
  const t = await getTraffic(q, base({ path: '/contact' }), 'total');
  assert.ok(viewers.size > 5);
  assert.equal(t.totals.visitors, viewers.size);
  assert.equal(t.totals.pageviews, ev.filter(e => e.type === 'pageview' && e.path === '/contact').length);
  assert.equal(t.totals.sessions, new Set(ev.filter(e => e.type === 'pageview' && e.path === '/contact').map(e => e.session)).size);
  assert.equal(t.totals.forms, ev.filter(e => e.type === 'lead' && e.lead_kind === 'form' && e.path === '/contact').length);
  assert.equal(t.totals.calls, ev.filter(e => e.type === 'lead' && e.lead_kind === 'call' && e.path === '/contact').length);
  // By source, the filtered rows still add up.
  const s = await getTraffic(q, base({ path: '/contact' }), 'source');
  for (const k of KEYS) assert.equal(sum(s.rows.map(r => r[k])), s.totals[k], k);
  // starts matches the page and everything under it.
  const st = await getTraffic(q, base({ path: '/contact', match: 'starts' }), 'total');
  assert.equal(st.totals.visitors, new Set(ev.filter(e => e.type === 'pageview' && e.path.startsWith('/contact')).map(e => e.visitor)).size);
  assert.equal(st.totals.pageviews, t.totals.pageviews + 2, 'plus the two thank you views in the window');
});

test('starts with / equals no filter', async () => {
  for (const by of ['total', 'day', 'source', 'page'] as const) {
    const [all, slash] = await Promise.all([getTraffic(q, base(), by), getTraffic(q, base({ path: '/', match: 'starts' }), by)]);
    assert.deepEqual(slash.totals, all.totals, `totals by ${by}`);
    assert.deepEqual(slash.previous, all.previous, `previous by ${by}`);
    assert.deepEqual(slash.rows, all.rows, `rows by ${by}`);
  }
});

test('no match is zeros', async () => {
  const zero = { visitors: 0, sessions: 0, pageviews: 0, calls: 0, forms: 0, emails: 0, leads: 0 };
  const t = await getTraffic(q, base({ path: '/nope' }), 'page');
  assert.deepEqual(t.totals, zero);
  assert.deepEqual(t.previous, zero);
  assert.deepEqual(t.rows, []);
  assert.deepEqual((await getTraffic(q, base({ path: '/nope' }), 'source')).rows, []);
  assert.deepEqual((await getTraffic(q, base({ path: '/contact/thank-you/' }), 'total')).totals, zero, 'a trailing slash is a different page');
  // % and _ in a starts match are plain characters, not wildcards.
  for (const path of ['%', '_', '/%', '/_ontact']) {
    assert.deepEqual((await getTraffic(q, base({ path, match: 'starts' }), 'total')).totals, zero, path);
    assert.deepEqual((await listLeads(q, base({ path, match: 'starts' }), undefined, 100)).count, 0, path);
  }
  const c = await getTraffic(q, base({ path: '/nope', conversionPath: THANKS }), 'day');
  assert.equal(c.totals.conversions, 0);
  assert.equal(c.rows.length, 28);
  assert.ok(c.rows.every(r => KEYS.every(k => r[k] === 0) && r.conversions === 0));
});

test('conversion page', async () => {
  const conv = base({ conversionPath: THANKS });
  const t = await getTraffic(q, conv, 'total');
  assert.equal(t.totals.conversions, 2, 'A and C, not B (before the window) or D (after it)');
  assert.equal(t.previous.conversions, 1, 'B counts in the previous window');
  const s = await getTraffic(q, conv, 'source');
  assert.equal(sum(s.rows.map(r => r.conversions!)), 2);
  assert.equal(s.rows.find(r => r.source === 'newsletter')!.conversions, 1);
  const reddit = s.rows.find(r => r.source === 'Reddit')!;
  assert.deepEqual([reddit.channel, reddit.conversions], ['Organic Social', 1]);
  const p = await getTraffic(q, conv, 'page');
  assert.equal(sum(p.rows.map(r => r.conversions!)), 2);
  assert.equal(p.rows.find(r => r.path === '/landing-a')!.conversions, 1);
  assert.equal(p.rows.find(r => r.path === '/landing-c')!.conversions, 1);
  assert.equal(p.rows.find(r => r.path === THANKS)!.conversions, 0, 'credited to the landing page, not the thank you page');
  assert.equal(p.rows.find(r => r.path === THANKS)!.visitors, 2);
  const d = await getTraffic(q, conv, 'day');
  assert.equal(d.rows.find(r => r.day === '2026-10-10')!.conversions, 1);
  assert.equal(d.rows[27]!.conversions, 1, 'on the last local day');
  assert.equal(sum(d.rows.map(r => r.conversions!)), 2);
  // starts on the conversion page, and a path filter that only C passes.
  assert.equal((await getTraffic(q, base({ conversionPath: '/contact/thank', conversionMatch: 'starts' }), 'total')).totals.conversions, 2);
  assert.equal((await getTraffic(q, base({ conversionPath: '/contact/thank' }), 'total')).totals.conversions, 0);
  assert.equal((await getTraffic(q, base({ conversionPath: THANKS, path: '/landing-c' }), 'total')).totals.conversions, 1);
});

test('listLeads hides removed and share clicks', async () => {
  const [l, t] = await Promise.all([listLeads(q, base(), undefined, 500), getTraffic(q, base(), 'total')]);
  assert.equal(l.count, t.totals.calls + t.totals.forms + t.totals.emails);
  assert.equal(l.count, inWindow().filter(e => e.type === 'lead').length);
  assert.equal(l.leads.length, l.count);
  assert.equal(l.leads.some(x => x.target.includes('15555550199')), false, 'the removed call');
  assert.equal(l.leads.some(x => x.kind === 'email' && !x.target), false, 'the share click');
  assert.equal(l.leads.some(x => x.page === '/blog' && x.at.startsWith('2026-10-16 11:01')), false);
  // Row for row, the list is the dashboard's lead log.
  const d = await dash(), pad = (n: number) => String(n).padStart(2, '0');
  const mine = l.leads.map(x => [x.at, x.kind, x.page, x.landing, x.channel, x.source, x.medium, x.campaign, x.keyword, x.device].join('|'));
  const theirs = d.leads.log.map((x: any) => [`${x.date} ${pad(x.hour)}:${pad(x.min)}`, x.type.toLowerCase(), x.page, x.landing, x.channel, x.source,
    x.medium, x.campaign, x.keyword, x.device].join('|'));
  assert.deepEqual(mine, theirs);
  // The removed call is gone from the per kind list and its count too.
  const calls = await listLeads(q, base(), 'call', 500);
  assert.equal(calls.count, t.totals.calls);
});

test('listLeads fields', async () => {
  const t = base({ kinds: ['form', 'call'] });
  const all = await listLeads(q, t, undefined, 500);
  assert.equal(all.cut, false);
  assert.ok(all.count > 10);
  assert.ok(all.leads.every((l, i) => !i || all.leads[i - 1]!.at >= l.at), 'newest first');
  assert.ok(all.leads.every(l => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(l.at)));
  assert.deepEqual(Object.keys(all.leads[0]!).sort(),
    ['at', 'campaign', 'channel', 'counted', 'device', 'keyword', 'kind', 'landing', 'medium', 'page', 'source', 'target']);
  assert.ok(all.leads.every(l => l.counted === (l.kind !== 'email')));
  const e = all.leads.find(l => l.at === '2026-10-19 15:00')!;
  assert.deepEqual(e, { at: '2026-10-19 15:00', kind: 'email', counted: false, page: '/faq', landing: '/faq', channel: 'Direct', source: 'Direct',
    medium: '(none)', campaign: '', keyword: '', device: 'Desktop', target: 'hello@sample.test' });
  // A paid lead carries its keyword.
  assert.ok(all.leads.some(l => l.channel === 'Paid Search' && l.keyword && l.campaign));
  const calls = await listLeads(q, t, 'call', 500);
  assert.ok(calls.count > 0 && calls.leads.every(l => l.kind === 'call' && l.counted && l.target === '+15555550100'));
  const forms = await listLeads(q, base({ path: '/contact' }), 'form', 500);
  assert.ok(forms.count > 0 && forms.leads.every(l => l.page === '/contact' && l.target === 'contact-form'));
  const small = await listLeads(q, t, undefined, 5);
  assert.deepEqual([small.count, small.cut, small.leads.length], [all.count, true, 5]);
  assert.deepEqual(small.leads, all.leads.slice(0, 5));
  // Nothing that identifies a visitor.
  const text = JSON.stringify(all) + JSON.stringify(await getTraffic(q, t, 'source')) + JSON.stringify(await getTraffic(q, t, 'page'));
  const ids = new Set(seed.flatMap(x => [x.visitor, x.session]));
  for (const v of ids) assert.equal(text.includes(v), false, v);
  assert.doesNotMatch(JSON.stringify(all), /visitor|session|"ip"|user.?agent|Mozilla/i);
});
