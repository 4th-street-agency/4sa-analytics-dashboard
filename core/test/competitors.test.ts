import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCompetitor, AI_WINDOW_DAYS, KEYWORD_LIMIT, MIN_GAP_VOLUME, domainAuthority, refreshAuthority, refreshWarRoom, storedAuthority, suggestCompetitors, warRoom } from '../server/competitors.ts';
import { LOGIN_WRONG } from '../server/dataforseo.ts';
import { handle } from '../server/router.ts';
import { spent } from '../server/spend.ts';
import type { Env, Query } from '../server/shared.ts';
import { chicagoDay, makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

// ---------- A fake DataForSEO ----------
type Reply = { status?: number; body: unknown };
interface Seen { path: string; body: any }
const ok = (result: unknown): Reply => ({ body: { status_code: 20000, status_message: 'Ok.', tasks: [{ status_code: 20000, result }] } });
function fakeDfs(script: Record<string, Reply | ((body: any, n: number) => Reply)>, seen: Seen[]): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).slice('https://api.dataforseo.com/v3'.length), body = JSON.parse(String(init?.body));
    seen.push({ path, body });
    const s = script[path];
    const r = typeof s === 'function' ? s(body, seen.length) : s || ok([]);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

const OVERVIEW = '/dataforseo_labs/google/domain_rank_overview/live';
const RANKED = '/dataforseo_labs/google/ranked_keywords/live';
const overview = (count: number, etv: number): Reply => ok([{ items: [{ metrics: { organic: { count, etv } } }] }]);
const rk = (keyword: string, position: number, volume: number | null, o: { url?: string; etv?: number; kd?: number } = {}) => ({
  keyword_data: { keyword, keyword_info: { search_volume: volume, cpc: 2 }, keyword_properties: { keyword_difficulty: o.kd ?? 30 } },
  ranked_serp_element: { serp_item: { rank_absolute: position, url: o.url ?? `https://rival.example/${keyword.replace(/\s+/g, '-')}`, etv: o.etv ?? 10 } }
});
const SCRIPT = {
  [OVERVIEW]: overview(1200, 5400.7),
  [RANKED]: ok([{ items: [rk('door spring repair', 3, 900, { etv: 300 }), rk('tiny volume', 2, 20), rk('exactly fifty', 5, 50), rk('deep rank', 40, 800)] }])
};

async function setup(script: Record<string, Reply | ((body: any, n: number) => Reply)> = SCRIPT, over: Partial<Env> = {}) {
  const { q } = await newDb(), seen: Seen[] = [], clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, { DATAFORSEO_LOGIN: 'login@sample.test', DATAFORSEO_PASSWORD: 'pw-test-value', fetch: fakeDfs(script, seen), ...over }, clock);
  return { q, env, seen, clock };
}

const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
let promptN = 0;
interface Run { ago?: number; ok?: boolean; cited?: boolean | null; named?: boolean | null; excerpt?: string; sources?: string[]; brands?: string[]; prompt?: string }
async function run(q: Query, r: Run) {
  const good = r.ok !== false;
  await q(
    `INSERT INTO a_prompt_runs (prompt_id, engine, checked_at, ok, error, cited, named, sources, brands, excerpt)
     VALUES ($1::text, 'chatgpt', $2::timestamptz, $3::bool, $4::text, $5::bool, $6::bool, $7::jsonb, $8::jsonb, $9::text)`,
    [r.prompt || 'p' + ++promptN, daysAgo(r.ago ?? 1).toISOString(), good, good ? null : 'Timed out.', good ? (r.cited ?? false) : null, good ? (r.named ?? null) : null,
      JSON.stringify((r.sources || []).map(d => ({ domain: d, url: `https://${d}/page`, title: '' }))), JSON.stringify(r.brands || []), r.excerpt ?? 'An answer about doors.']);
}
async function competitor(q: Query, domain: string, name: string, aliases: string[] = []) {
  await q(`INSERT INTO a_competitors (domain, name, aliases, added_by) VALUES ($1::text, $2::text, $3::text[], 'owner@sample.test')`, [domain, name, aliases]);
}
async function snapshot(q: Query, domain: string, top: unknown[], at = NOW) {
  await q(`INSERT INTO a_competitor_snapshots (domain, taken_at, organic_keywords, organic_traffic, top_keywords) VALUES ($1::text, $2::timestamptz, 900, 4000, $3::jsonb)`, [domain, at.toISOString(), JSON.stringify(top)]);
}
const find = (rows: Array<{ domain: string }>, d: string) => rows.find(r => r.domain === d) as any;

test('constants: 30 days of answers, 200 keywords a pull, a gap needs 50 searches a month', () => {
  assert.deepEqual([AI_WINDOW_DAYS, KEYWORD_LIMIT, MIN_GAP_VOLUME], [30, 200, 50]);
});

test('AI share counts named and cited separately, ignores failed answers and answers older than 30 days', async () => {
  const { q, env } = await setup();
  await competitor(q, 'rival.example', 'Rival Co', ['RivalCo']);
  await run(q, { excerpt: 'Many people pick Rival Co for doors.', named: false });                                     // named only
  await run(q, { excerpt: 'Doors are heavy.', sources: ['blog.rival.example', 'other.example'], cited: false });       // cited only (a subdomain counts)
  await run(q, { excerpt: 'Try rivalco, they are good.', sources: ['rival.example'] });                                 // both, by alias
  await run(q, { excerpt: 'Rivalcorp is a different firm.', sources: ['notrival.example'] });                           // neither: whole words, not a longer domain
  await run(q, { excerpt: 'Short.', brands: ['Rival Co', 'Someone'] });                                                 // named through the brands the engine listed
  await run(q, { ok: false, excerpt: 'Rival Co Rival Co', sources: ['rival.example'] });                                // a failed answer: no answer, not a mention
  await run(q, { ago: AI_WINDOW_DAYS + 5, excerpt: 'Rival Co again', sources: ['rival.example'] });                    // too old
  await run(q, { excerpt: 'Our own pick.', cited: true, named: true, sources: ['sample.test'] });
  const w = await warRoom(q, env);
  const r = find(w.competitors, 'rival.example');
  assert.equal(r.answers, 6, 'only answers that worked, in the window');
  assert.equal(r.aiNamed, 3, 'by name, by alias, and through the engine\'s brand list');
  assert.equal(r.aiCited, 2, 'by source domain, a subdomain included');
  assert.equal(r.aiNamedShare, 50);
  assert.equal(r.aiCitedShare, 33.3);
  assert.equal(w.site.answers, 6);
  assert.equal(w.site.aiCited, 1);
  assert.equal(w.site.aiNamed, 1);
  assert.equal(w.site.aiCitedShare, 16.7);
});

test('a competitor with no answers yet has no share, not zero', async () => {
  const { q, env } = await setup();
  await competitor(q, 'rival.example', 'Rival Co');
  const r = find((await warRoom(q, env)).competitors, 'rival.example');
  assert.deepEqual([r.answers, r.aiNamed, r.aiCited, r.aiNamedShare, r.aiCitedShare], [0, 0, 0, null, null]);
  assert.equal(r.organicKeywords, null, 'no snapshot is no number');
  assert.equal(r.authority, null);
});

test('keyword gaps need 50 searches a month and a keyword the site does not rank for', async () => {
  const { q, env } = await setup();
  await competitor(q, 'rival.example', 'Rival Co');
  await q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ($1::date, 'already ranking', 'https://sample.test/a', 'DESKTOP', 1, 30, 0.03, 12), ($2::date, 'old ranking', 'https://sample.test/b', 'DESKTOP', 1, 30, 0.03, 12)`,
    [chicagoDay(daysAgo(5)), chicagoDay(daysAgo(60))]);
  await snapshot(q, 'rival.example', [
    { keyword: 'door spring repair', position: 3, volume: 900, difficulty: 40, url: 'https://rival.example/springs', traffic: 300 },
    { keyword: 'exactly fifty', position: 5, volume: 50, traffic: 20 },
    { keyword: 'forty nine', position: 5, volume: 49, traffic: 20 },
    { keyword: 'no volume known', position: 2, volume: null, traffic: 99 },
    { keyword: 'already ranking', position: 2, volume: 700, traffic: 50 },
    { keyword: 'old ranking', position: 4, volume: 600, traffic: 70 },
    { keyword: 'deep rank', position: 40, volume: 800, traffic: 9 },
    { keyword: 'rival co pricing', position: 1, volume: 400, traffic: 80 },
    { keyword: '3254 e broadway rd phoenix az 85040', position: 1, volume: 300, traffic: 30 },
    { keyword: 'case study door', position: 2, volume: 300, traffic: 30, url: 'https://rival.example/work/case-study-door/' }
  ]);
  const gaps = find((await warRoom(q, env)).competitors, 'rival.example').gaps;
  assert.deepEqual(gaps.map((g: any) => g.keyword), ['door spring repair', 'old ranking', 'exactly fifty'], 'best traffic first; a ranking older than 28 days does not count');
  assert.deepEqual(gaps[0], { keyword: 'door spring repair', position: 3, volume: 900, difficulty: 40, url: 'https://rival.example/springs', traffic: 300 });
});

test('refresh spends 2 calls per competitor, pulls 200 keywords, keeps a snapshot, and stops at the cap', async () => {
  const { q, env, seen } = await setup(SCRIPT, { ANALYTICS_DATAFORSEO_MONTHLY_CALLS: '5' });
  for (const d of ['a.example', 'b.example', 'c.example']) await competitor(q, d, d.split('.')[0]!);
  const r = await refreshWarRoom(q, env);
  assert.equal(seen.length, 4, 'two competitors, two calls each');
  assert.deepEqual(r.results.map(x => [x.domain, x.ok]), [['a.example', true], ['b.example', true]]);
  assert.equal(r.calls, 4);
  assert.equal(r.capped, true);
  assert.equal(r.skipped, 1);
  assert.equal((await spent(q, env, 'dataforseo')).units, 4);
  assert.deepEqual(seen.map(s => s.path), [OVERVIEW, RANKED, OVERVIEW, RANKED]);
  assert.equal(seen[1]!.body[0].limit, KEYWORD_LIMIT);
  assert.equal(seen[1]!.body[0].target, 'a.example');
  const snaps = await q(`SELECT domain, organic_keywords, organic_traffic, jsonb_array_length(top_keywords) AS n FROM a_competitor_snapshots ORDER BY domain`, []);
  assert.deepEqual(snaps.map(s => [s.domain, s.organic_keywords, s.organic_traffic, s.n]), [['a.example', 1200, 5401, 4], ['b.example', 1200, 5401, 4]]);
  const again = await refreshWarRoom(q, env);
  assert.equal(seen.length, 4, 'with 1 call left a competitor is not started');
  assert.equal(again.calls, 0);
  assert.equal(again.capped, true);
  const w = await warRoom(q, env);
  assert.equal(find(w.competitors, 'a.example').organicKeywords, 1200);
  assert.equal(find(w.competitors, 'c.example').organicKeywords, null, 'never refreshed is no number');
});

test('refresh one competitor, and a wrong login ends the pull with the reason and no snapshot', async () => {
  const one = await setup();
  for (const d of ['a.example', 'b.example']) await competitor(one.q, d, d);
  const r = await refreshWarRoom(one.q, one.env, ['b.example']);
  assert.deepEqual(r.results.map(x => x.domain), ['b.example']);
  assert.equal(one.seen.length, 2);
  const bad = await setup({ [OVERVIEW]: { status: 401, body: {} }, [RANKED]: SCRIPT[RANKED] });
  for (const d of ['a.example', 'b.example']) await competitor(bad.q, d, d);
  const f = await refreshWarRoom(bad.q, bad.env);
  assert.equal(bad.seen.length, 1, 'it stops at the first refusal rather than paying for the rest');
  assert.equal(f.results[0]!.ok, false);
  assert.equal(f.results[0]!.error, LOGIN_WRONG);
  assert.equal((await bad.q(`SELECT count(*)::int AS n FROM a_competitor_snapshots`, []))[0]!.n, 0, 'a failed pull is not stored as an empty one');
  const w = await warRoom(bad.q, bad.env);
  assert.equal(w.error, LOGIN_WRONG);
});

test('authority: three bulk calls however many domains, stored per domain, and no call without room for all three', async () => {
  const script = {
    '/backlinks/bulk_ranks/live': ok([{ items: [{ target: 'sample.test', rank: 35 }, { target: 'rival.example', rank: 52 }] }]),
    '/backlinks/bulk_backlinks/live': ok([{ items: [{ target: 'sample.test', backlinks: 1200 }, { target: 'rival.example', backlinks: 98000 }] }]),
    '/backlinks/bulk_referring_domains/live': ok([{ items: [{ target: 'sample.test', referring_domains: 80 }] }])
  };
  const { q, env, seen } = await setup(script);
  await competitor(q, 'rival.example', 'Rival Co');
  await competitor(q, 'unknown.example', 'Unknown');
  const r = await refreshAuthority(q, env);
  assert.equal(r.ok, true);
  assert.equal(seen.length, 3);
  assert.deepEqual(seen[0]!.body[0].targets, ['sample.test', 'rival.example', 'unknown.example']);
  assert.equal(seen[0]!.body[0].rank_scale, 'one_hundred');
  const stored = await storedAuthority(q);
  assert.deepEqual(find(stored, 'sample.test'), { domain: 'sample.test', rank: 35, backlinks: 1200, referringDomains: 80, fetchedAt: NOW.toISOString() });
  assert.equal(find(stored, 'rival.example').referringDomains, null, 'a number DataForSEO did not send is no number');
  assert.equal(find(stored, 'unknown.example').rank, null);
  const w = await warRoom(q, env);
  assert.equal(w.site.authority?.rank, 35);
  assert.equal(find(w.competitors, 'rival.example').authority.rank, 52);
  const direct = await domainAuthority(q, env, ['sample.test']);
  assert.equal(direct.ok, true);
  assert.equal(seen.length, 6);
  const tight = await setup(script, { ANALYTICS_DATAFORSEO_MONTHLY_CALLS: '2' });
  const t = await refreshAuthority(tight.q, tight.env);
  assert.equal(t.ok, false);
  assert.equal(t.capped, true);
  assert.equal(tight.seen.length, 0, 'two calls left is not enough for three: nothing is sent');
});

test('authority that DataForSEO will not sell says why', async () => {
  const { q, env } = await setup({ '/backlinks/bulk_ranks/live': { body: { status_code: 20000, tasks: [{ status_code: 40204, status_message: 'Access denied. Visit Subscriptions page to activate your subscription.' }] } } });
  const r = await refreshAuthority(q, env);
  assert.equal(r.ok, false);
  assert.match(r.error || '', /40204.*Subscriptions/);
  assert.deepEqual(await storedAuthority(q), []);
});

test('suggested competitors are the domains cited most across prompts, without your own site, ones you track, or directories', async () => {
  const { q, env } = await setup();
  await competitor(q, 'tracked.example', 'Tracked');
  const cite = (prompt: string, sources: string[], extra: Partial<Run> = {}) => run(q, { prompt, sources, ...extra });
  await cite('p-a', ['rival.example', 'clutch.co', 'sample.test', 'tracked.example']);
  await cite('p-b', ['www.rival.example', 'clutch.co', 'tracked.example', 'once.example']);
  await cite('p-b', ['rival.example'], { ago: 3 });
  await cite('p-c', ['other.example', 'rival.example', 'clutch.co']);
  await cite('p-c', ['other.example']);
  await cite('p-d', ['other.example'], { ok: false });
  await cite('p-e', ['rival.example'], { ago: AI_WINDOW_DAYS + 2 });
  const s = await suggestCompetitors(q, env);
  assert.deepEqual(s, [{ domain: 'rival.example', answers: 4, prompts: 3 }], 'only a domain cited for 2 or more prompts, however often it is cited for one');
});

test('adding a competitor: checked, kept once, limited, and removed with its numbers', async () => {
  const { q, env } = await setup();
  const add = (o: any) => addCompetitor(q, env, 'owner@sample.test', o);
  const a = await add({ domain: 'https://www.Rival.example/pricing?x=1', name: ' Rival   Co ', aliases: 'RivalCo, Rival Company, rival co' });
  assert.equal(a.ok, true);
  assert.deepEqual(a.ok && a.competitor, { domain: 'rival.example', name: 'Rival Co', aliases: ['RivalCo', 'Rival Company'], addedBy: 'owner@sample.test', addedAt: NOW.toISOString() });
  assert.deepEqual(await add({ domain: 'rival.example', name: 'Again' }), { ok: false, status: 409, message: 'rival.example is already on the list.', field: 'domain' });
  assert.equal((await add({ domain: 'sample.test' })).ok, false, 'your own site is not a competitor');
  assert.equal((await add({ domain: 'not a domain' })).ok, false);
  assert.equal((await add({ domain: 'a.example', name: 'x'.repeat(61) })).ok, false);
  assert.equal((await add({ domain: 'b.example', aliases: Array.from({ length: 9 }, (_, i) => 'alias ' + i) })).ok, false);
  const defaulted = await add({ domain: 'blog.example' });
  assert.equal(defaulted.ok && defaulted.competitor.name, 'blog', 'the name defaults to the domain without its ending');
  for (let i = 0; i < 18; i++) assert.equal((await add({ domain: `site${i}.example` })).ok, true);
  const full = await add({ domain: 'one-more.example' });
  assert.deepEqual([full.ok, !full.ok && full.status], [false, 409]);
});

test('content/competitors: AI share works without DataForSEO; paid actions need the login; add, refresh, authority and delete over the route', async () => {
  const script = { ...SCRIPT, '/backlinks/bulk_ranks/live': ok([{ items: [{ target: 'sample.test', rank: 35 }] }]) };
  const off = await setup(script, { DATAFORSEO_LOGIN: undefined, DATAFORSEO_PASSWORD: undefined });
  const url = `${SITE}/admin/api/content/competitors`;
  assert.equal((await handle(new Request(url), off.env)).status, 401);
  const cookie = await signIn(off.env);
  const go = async (env: Env, ck: string, method: string, suffix: string, body?: unknown, h: Record<string, string> = {}) => {
    const res = await handle(new Request(url + suffix, { method, headers: { cookie: ck, origin: SITE, 'content-type': 'application/json', ...h }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: res.status, body: await res.json() as any };
  };
  const added = await go(off.env, cookie, 'POST', '', { domain: 'rival.example', name: 'Rival Co' });
  assert.equal(added.status, 201);
  await run(off.q, { excerpt: 'Rival Co is popular.', sources: ['rival.example'] });
  const g = await go(off.env, cookie, 'GET', '');
  assert.equal(g.body.configured, false);
  assert.equal(g.body.competitors[0].aiNamed, 1, 'the free half works with no key');
  assert.equal(g.body.competitors[0].aiCited, 1);
  assert.equal(g.body.refreshCalls, 2);
  assert.equal(g.body.authorityCalls, 3);
  for (const suffix of ['?action=refresh', '?action=authority']) assert.equal((await go(off.env, cookie, 'POST', suffix, {})).status, 409, suffix);
  assert.equal((await go(off.env, cookie, 'POST', '', { domain: 'x.example' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await go(off.env, cookie, 'POST', '', { domain: '' })).status, 400);
  assert.equal((await go(off.env, cookie, 'POST', '', { domain: 'rival.example' })).status, 409);
  const on = await setup(script);
  const ck = await signIn(on.env);
  await go(on.env, ck, 'POST', '', { domain: 'rival.example', name: 'Rival Co' });
  const ref = await go(on.env, ck, 'POST', '?action=refresh&domain=rival.example', {});
  assert.equal(ref.status, 200);
  assert.equal(ref.body.calls, 2);
  assert.equal(ref.body.results[0].ok, true);
  const au = await go(on.env, ck, 'POST', '?action=authority', {});
  assert.equal(au.status, 200);
  assert.equal(au.body.ok, true);
  const list = await go(on.env, ck, 'GET', '');
  assert.equal(list.body.spend.calls, 5);
  assert.equal(list.body.competitors[0].organicKeywords, 1200);
  assert.equal(list.body.competitors[0].gaps.length, 2);
  assert.equal(list.body.site.authority.rank, 35);
  assert.equal((await go(on.env, ck, 'DELETE', '?domain=nobody.example')).status, 404);
  assert.equal((await go(on.env, ck, 'DELETE', '?domain=rival.example')).status, 200);
  assert.deepEqual((await go(on.env, ck, 'GET', '')).body.competitors, []);
  assert.equal((await on.q(`SELECT count(*)::int AS n FROM a_competitor_snapshots`, []))[0]!.n, 0, 'its numbers go with it');
});

test('brands the AI answers named are offered as competitors, with the website of the cited source that looks like theirs, and no paid call', async () => {
  const { q, env, seen } = await setup();
  await competitor(q, 'tracked.example', 'Tracked Co');
  const ins = (prompt: string, brands: string[], sources: Array<[string, string]>, ago = 1) => q(
    `INSERT INTO a_prompt_runs (prompt_id, engine, checked_at, ok, cited, named, sources, brands, excerpt) VALUES ($1::text, 'chatgpt', $2::timestamptz, true, false, false, $3::jsonb, $4::jsonb, 'An answer.')`,
    [prompt, daysAgo(ago).toISOString(), JSON.stringify(sources.map(([domain, title]) => ({ domain, url: `https://${domain}/`, title }))), JSON.stringify(brands)]);
  await ins('pa', ['Alpha Display Works', 'Bridgewater-Gamma Technologies', 'Delta Signs', 'Epsilon Etc.', 'Zeta Electronic Displays', 'Sample Co', 'Tracked Co'],
    [['alphadisplay.com', 'Alpha Display Works | Denver'], ['bridgewatergamma.com', 'Neon signs'], ['deltasigns.com', 'Home'], ['clutch.co', 'Zeta Electronic Displays reviews'], ['sample.test', 'Sample Co']]);
  await ins('pb', ['Alpha Display Works', 'Delta Signs'], [['alphadisplay.com', 'Alpha']]);
  await ins('pc', ['Old Brand LLC'], [], AI_WINDOW_DAYS + 5);
  const before = seen.length;
  const room = await warRoom(q, env);
  const by = new Map(room.namedBrands.map(b => [b.name, b]));
  assert.deepEqual(by.get('Alpha Display Works'), { name: 'Alpha Display Works', domain: 'alphadisplay.com', answers: 2, prompts: 2 }, 'the title names it, so its own site is the cited one');
  assert.equal(by.get('Bridgewater-Gamma Technologies')!.domain, 'bridgewatergamma.com', 'a domain that holds the name, hyphen and all');
  assert.equal(by.get('Delta Signs')!.domain, 'deltasigns.com');
  assert.equal(by.get('Epsilon Etc.')!.domain, null, 'no cited source looks like it: offered by name only');
  assert.equal(by.get('Zeta Electronic Displays')!.domain, null, 'a directory is never its website');
  assert.equal(by.has('Sample Co'), false, 'the site\'s own name');
  assert.equal(by.has('Tracked Co'), false, 'already tracked');
  assert.equal(by.has('Old Brand LLC'), false, 'older than the window');
  assert.deepEqual(room.namedBrands.slice(0, 2).map(b => b.name), ['Alpha Display Works', 'Delta Signs'], 'most prompts first, then the name');
  assert.equal(seen.length, before, 'no DataForSEO call');
});

// ---------- A brand name that holds its trade (brand-match.ts) ----------
const TRADE_SITE: Partial<Env> = { site: { name: 'Sample Day Window Repair Services', domain: 'sampledaywindowrepair.test' } };

test('keyword gaps keep the trade words rivals share and leave out each business\'s own name', async () => {
  const { q, env } = await setup(SCRIPT, TRADE_SITE);
  await competitor(q, 'a1window.example', 'A1 Window Repair Service');
  await competitor(q, 'bestwindowrepair.example', 'Best Window Repair');
  await competitor(q, 'mesawindow.example', 'Mesa Window and Door');
  const top = ['window repair mesa', 'window opener fix', 'emergency spring repair', 'a1 window repair reviews', 'a1window', 'sample day window repair services', 'best window repair']
    .map((keyword, i) => ({ keyword, position: 2, volume: 500 - i * 10, traffic: 100 - i, url: `https://a1window.example/${i}` }));
  await snapshot(q, 'a1window.example', top);
  const gaps = find((await warRoom(q, env)).competitors, 'a1window.example').gaps.map((g: any) => g.keyword);
  // "Best Window Repair" is made only of words a search uses, so its exact name is the search too, and is shown.
  assert.deepEqual(gaps, ['window repair mesa', 'window opener fix', 'emergency spring repair', 'best window repair']);
});

test('a site named only with trade words is never offered as its own rival', async () => {
  const { q, env } = await setup(SCRIPT, { site: { name: 'Same Day Window Services', domain: 'samedaywindowservices.test' } });
  await competitor(q, 'z9window.example', 'Z9 Window Service');
  await competitor(q, 'lumenwindow.example', 'Lumen Window Service');
  await run(q, { brands: ['Same Day Window Services', 'Same Day Window Service', 'SameDay Window Services LLC', 'Corvid Window Services'] });
  assert.deepEqual((await warRoom(q, env)).namedBrands.map(b => b.name), ['Corvid Window Services']);
});

test('a rival named in AI answers that shares the site\'s trade words is offered; the site\'s own name is not', async () => {
  const { q, env } = await setup(SCRIPT, TRADE_SITE);
  await run(q, { brands: ['A1 Window Repair Service', 'Sample Day Window Repair Services', 'Sample Day Window Repair', 'SampleDayWindowRepair'] });
  assert.deepEqual((await warRoom(q, env)).namedBrands.map(b => b.name), ['A1 Window Repair Service']);
});
