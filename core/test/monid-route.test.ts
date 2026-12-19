// MONID_API_KEY as the default route for DataForSEO, Firecrawl, embeddings, tone and the PageSpeed fallback. A direct
// key still wins; with neither the module is off. Monid and every provider are answered by a fake env.fetch, so
// nothing leaves the test. Monid's output shapes are not published, so each adapter is tried with the provider's raw
// answer and with the unwrapped form.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tone } from '../server/answers.ts';
import { bulkAuthority, call, keywordData, keywordSuggestions, lastFailure, MONID_DATAFORSEO } from '../server/dataforseo.ts';
import { DIMENSIONS, embed, modelFor, OCTEN_MODEL } from '../server/embed.ts';
import { crawl, map, scrape, startCrawl } from '../server/firecrawl.ts';
import { configured, moduleStatus, route } from '../server/keys.ts';
import { MONID, run } from '../server/monid.ts';
import { run as pagespeed } from '../server/pagespeed.ts';
import { record, spent } from '../server/spend.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb } from './helpers.ts';

// ---------- A fake world: Monid, and the providers' own APIs ----------
type Reply = { status?: number; body: unknown };
interface Run { provider: string; endpoint: string; input: any }
interface Seen { url: string; method: string; auth: string | null; body: any }
interface World {
  /** Answers a Monid run: a reply now, or { later } for an async run (202) whose polls answer in turn. */
  monid?: (r: Run) => Reply | { later: Reply[] };
  /** Answers any other URL. */
  other?: (url: string, body: any) => Reply;
}
let runN = 0;
const done = (output: unknown, cost?: number, http = 200): Reply => ({ body: { runId: 'r' + (++runN), status: 'COMPLETED', output,
  providerResponse: { httpStatus: http, ...(http >= 300 ? { error: { message: 'Bad Gateway' } } : {}) },
  ...(cost === undefined ? {} : { billing: { reportedCost: { value: cost, unit: 'MICRO_DOLLAR' } } }) } });

function fake(w: World, seen: Seen[]): typeof fetch {
  const later = new Map<string, Reply[]>();
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    seen.push({ url: u, method, auth: new Headers(init?.headers).get('authorization'), body });
    const res = (r: Reply) => new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
    if (u === `${MONID}/run` && method === 'POST') {
      const r = w.monid ? w.monid(body as Run) : { status: 500, body: {} };
      if ('later' in r) { const id = 'run' + (++runN); later.set(id, r.later); return res({ status: 202, body: { runId: id, status: 'READY' } }); }
      return res(r);
    }
    if (u.startsWith(`${MONID}/runs/`)) {
      const id = decodeURIComponent(u.slice(`${MONID}/runs/`.length)), list = later.get(id);
      if (!list) return res({ status: 404, body: { error: 'not found' } });
      return res(list.length > 1 ? list.shift()! : list[0]!);
    }
    return res(w.other ? w.other(u, body) : { status: 500, body: {} });
  }) as typeof fetch;
}

async function world(w: World, over: Partial<Env> = {}) {
  const { q } = await newDb();
  const seen: Seen[] = [];
  const env = makeEnv(q, { fetch: fake(w, seen), sleep: async () => {}, ...over });
  const runs = () => seen.filter(s => s.url === `${MONID}/run`).map(s => s.body as Run);
  return { q, env, seen, runs };
}
const MONID_ONLY = { MONID_API_KEY: 'monid_test_key' };
const vec = (seed: number) => Array.from({ length: DIMENSIONS }, (_, i) => ((i * 7 + seed) % 13) - 6);
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

// ---------- Routing ----------

test('route: a direct key wins, Monid is the route with only MONID_API_KEY, and the module is off with neither', async () => {
  const { q } = await newDb();
  const env = (over: Record<string, string>) => makeEnv(q, over);
  for (const id of ['dataforseo', 'firecrawl', 'embeddings'] as const) {
    assert.equal(route(env({}), id), null, `${id} off with nothing set`);
    assert.equal(configured(env({}), id), false);
    assert.equal(route(env(MONID_ONLY), id), 'monid', `${id} through Monid`);
    assert.equal(configured(env(MONID_ONLY), id), true);
  }
  assert.equal(route(env({ ...MONID_ONLY, DATAFORSEO_LOGIN: 'l', DATAFORSEO_PASSWORD: 'p' }), 'dataforseo'), 'direct');
  assert.equal(route(env({ ...MONID_ONLY, DATAFORSEO_LOGIN: 'l' }), 'dataforseo'), 'monid', 'half a login is not a direct route');
  assert.equal(route(env({ ...MONID_ONLY, FIRECRAWL_API_KEY: 'f' }), 'firecrawl'), 'direct');
  assert.equal(route(env({ ...MONID_ONLY, GEMINI_API_KEY: 'g' }), 'embeddings'), 'direct');
  for (const id of ['google', 'notion', 'mcp'] as const) assert.equal(route(env(MONID_ONLY), id), null, `Monid does not stand in for ${id}`);
  // Embeddings precedence: OpenAI, then Gemini, then Monid.
  assert.equal(modelFor(env({ ...MONID_ONLY, OPENAI_API_KEY: 'o', GEMINI_API_KEY: 'g' })), 'text-embedding-3-small');
  assert.equal(modelFor(env({ ...MONID_ONLY, GEMINI_API_KEY: 'g' })), 'gemini-embedding-001');
  assert.equal(modelFor(env(MONID_ONLY)), OCTEN_MODEL);
  assert.equal(modelFor(env({})), null);
});

test('DataForSEO: the direct login wins over Monid, Monid runs one task per run with the raw field names, and neither is off', async () => {
  // Labs keyword_overview, as captured from a real Monid run: [{ items_count, items: [{ keyword, keyword_info, keyword_properties }] }].
  const volume = [{ items_count: 1, items: [{ keyword: 'garage door repair', keyword_info: { search_volume: 880, cpc: 12.5 }, keyword_properties: { keyword_difficulty: 33 } }] }];
  const direct = await world({ monid: () => { throw new Error('Monid must not be called'); },
    other: () => ({ body: { status_code: 20000, tasks: [{ status_code: 20000, result: volume }] } }) }, { ...MONID_ONLY, DATAFORSEO_LOGIN: 'login@sample.test', DATAFORSEO_PASSWORD: 'pw' });
  const d = await keywordData(direct.q, direct.env, ['garage door repair']);
  assert.equal(d.rows.get('garage door repair')?.volume, 880);
  assert.equal(d.rows.get('garage door repair')?.difficulty, 33);
  assert.ok(direct.seen.every(s => s.url.startsWith('https://api.dataforseo.com/v3/')));
  assert.equal((await spent(direct.q, direct.env, 'dataforseo')).units, 1, 'a direct call counts against the call cap');
  assert.deepEqual(await spent(direct.q, direct.env, 'monid'), { units: 0, micro: 0 });

  const m = await world({ monid: () => done(volume, 12_240) }, MONID_ONLY);
  const r = await keywordData(m.q, m.env, ['garage door repair']);
  assert.equal(r.error, null);
  assert.equal(r.rows.get('garage door repair')?.volume, 880);
  const [run] = m.runs();
  assert.deepEqual([run!.provider, run!.endpoint], ['dataforseo', '/labs/keyword-overview']);
  assert.ok(!Array.isArray(run!.input), 'one task object, not the DataForSEO task array');
  assert.deepEqual(run!.input.keywords, ['garage door repair']);
  assert.equal(run!.input.location_code, 2840);
  assert.equal(m.seen.find(s => s.url === `${MONID}/run`)!.auth, 'Bearer monid_test_key');
  assert.deepEqual(await spent(m.q, m.env, 'monid'), { units: 1, micro: 12_240 }, 'recorded under Monid at the reported cost');
  assert.equal((await spent(m.q, m.env, 'dataforseo')).units, 0, 'the DataForSEO call count is for the direct route only');

  const none = await world({}, {});
  const n = await call(none.q, none.env, '/dataforseo_labs/google/keyword_overview/live', [{ keywords: ['x'] }]);
  assert.equal(n.ok, false);
  assert.equal((n as any).error, 'Add MONID_API_KEY in your hosting settings to turn this on.');
  assert.equal(none.seen.length, 0, 'nothing is called');
  assert.equal(Object.keys(MONID_DATAFORSEO).length, 8, 'every DataForSEO path the features use has a Monid endpoint');
});

test('DataForSEO through Monid reads the raw answer and the unwrapped result, for volume rows, Labs items and Backlinks', async () => {
  const row = { keyword: 'opener repair', keyword_info: { search_volume: 90, cpc: 3 }, keyword_properties: { keyword_difficulty: 12 } };
  for (const output of [{ tasks: [{ status_code: 20000, result: [{ items: [row] }] }] }, [{ items: [row] }], { result: [{ items: [row] }] }, { items: [row] }, [row]]) {
    const m = await world({ monid: () => done(output) }, MONID_ONLY);
    const r = await keywordData(m.q, m.env, ['opener repair']);
    assert.equal(r.rows.get('opener repair')?.volume, 90, JSON.stringify(output));
    assert.equal(r.rows.get('opener repair')?.difficulty, 12);
    assert.deepEqual(await spent(m.q, m.env, 'monid'), { units: 1, micro: 12_120 }, 'no reported cost: the listed $0.012 plus $0.00012 a keyword');
  }
  const idea = { keyword: 'spring repair cost', keyword_info: { search_volume: 320, cpc: 4 }, keyword_properties: { keyword_difficulty: 18 } };
  for (const output of [{ tasks: [{ status_code: 20000, result: [{ items: [idea, { ...idea, keyword: 'spring repair near me' }] }] }] },
    { items: [idea, { ...idea, keyword: 'spring repair near me' }] }, [{ items: [idea, { ...idea, keyword: 'spring repair near me' }] }], [idea, { ...idea, keyword: 'spring repair near me' }]]) {
    const m = await world({ monid: () => done(output) }, MONID_ONLY);
    const r = await keywordSuggestions(m.q, m.env, 'spring repair', 50);
    assert.ok(r.ok, JSON.stringify(output));
    assert.deepEqual((r as any).ideas.map((i: any) => [i.keyword, i.volume, i.difficulty]), [['spring repair cost', 320, 18], ['spring repair near me', 320, 18]]);
    assert.equal(m.runs()[0]!.endpoint, '/labs/keyword-suggestions');
    assert.equal(m.runs()[0]!.input.limit, 50);
    assert.equal((await spent(m.q, m.env, 'monid')).micro, 12_000 + 2 * 120, 'no reported cost: the flat fee plus each result');
  }
  const answers: Record<string, unknown> = {
    '/backlinks/bulk-ranks': [{ target: 'sample.test', rank: 41 }],
    '/backlinks/bulk-backlinks': { tasks: [{ status_code: 20000, result: [{ items: [{ target: 'sample.test', backlinks: 1200 }] }] }] },
    '/backlinks/bulk-referring-domains': { items: [{ target: 'sample.test', referring_domains: 88 }] }
  };
  const m = await world({ monid: r => done(answers[r.endpoint], 30_000) }, MONID_ONLY);
  const a = await bulkAuthority(m.q, m.env, ['https://www.sample.test/']);
  assert.deepEqual(a, { ok: true, rows: [{ domain: 'sample.test', rank: 41, backlinks: 1200, referringDomains: 88 }] });
  assert.deepEqual(m.runs().map(r => r.input.targets), [['sample.test'], ['sample.test'], ['sample.test']]);
  assert.deepEqual(await spent(m.q, m.env, 'monid'), { units: 3, micro: 90_000 });
});

test('a COMPLETED run with the provider\'s own 5xx is a failure, never an empty result, and a DataForSEO task error is kept', async () => {
  const m = await world({ monid: () => done(null, undefined, 503) }, MONID_ONLY);
  const r = await keywordData(m.q, m.env, ['garage door repair']);
  assert.match(String(r.error), /^Keyword data answered with an error \(503\): Bad Gateway/);
  assert.equal(r.rows.size, 0, 'nothing is cached as having no volume');
  assert.match(String(await lastFailure(m.q)), /\(503\)/, 'the failure shows on the Connections row');
  assert.deepEqual(await spent(m.q, m.env, 'monid'), { units: 1, micro: 0 }, 'a provider error with no reported cost costs nothing');
  const f = await world({ monid: () => done(null, undefined, 502) }, MONID_ONLY);
  const s = await scrape(f.env, 'https://sample.test/');
  assert.deepEqual(s, { ok: false, error: 'Site crawl answered with an error (502): Bad Gateway.' });
  const t = await world({ monid: () => done({ tasks: [{ status_code: 40501, status_message: 'Invalid Field' }] }) }, MONID_ONLY);
  const c = await call(t.q, t.env, '/dataforseo_labs/google/domain_rank_overview/live', [{ target: 'sample.test' }]);
  assert.deepEqual(c, { ok: false, error: 'Keyword data answered with a task error (40501): Invalid Field.' });
  const k = await world({ monid: () => ({ status: 401, body: { error: 'bad key' } }) }, MONID_ONLY);
  const kr = await call(k.q, k.env, '/dataforseo_labs/google/domain_rank_overview/live', [{ target: 'sample.test' }]);
  assert.deepEqual(kr, { ok: false, error: 'Monid refused the key. Check MONID_API_KEY.', login: true });
  assert.deepEqual(await spent(k.q, k.env, 'monid'), { units: 0, micro: 0 }, 'a refused key is not charged');
});

test('the shared Monid cap blocks a routed call before it starts, and leaves the last failure alone', async () => {
  const m = await world({ monid: () => done({ tasks: [{ status_code: 20000, result: [] }] }) }, MONID_ONLY);
  await record(m.q, m.env, 'monid', 1, 4_995_000);
  const r = await keywordData(m.q, m.env, ['garage door repair']);
  assert.match(String(r.error), /monthly limit of \$5\.00 on Monid spending is reached/, 'the keyword pages read "monthly limit" as capped');
  const c = await call(m.q, m.env, '/dataforseo_labs/google/keyword_overview/live', [{ keywords: ['x'] }]);
  assert.equal((c as any).capped, true);
  assert.equal(m.runs().length, 0, 'nothing reached Monid');
  assert.equal(await lastFailure(m.q), null, 'the cap is not a failure of the key');
  // Small calls still fit under the same cap: a $0.001 scrape does.
  const s = await world({ monid: () => done({ success: true, data: { markdown: 'Hi', metadata: { sourceURL: 'https://sample.test/', statusCode: 200 } } }) }, MONID_ONLY);
  await record(s.q, s.env, 'monid', 1, 4_999_500);
  assert.equal((await scrape(s.env, 'https://sample.test/')).ok, false, '$0.001 does not fit in $0.0005');
  const room = await world({ monid: () => done({ success: true, data: { markdown: 'Hi', metadata: { sourceURL: 'https://sample.test/', statusCode: 200 } } }) }, { ...MONID_ONLY, ANALYTICS_MONID_MONTHLY_CAP: '10' });
  await record(room.q, room.env, 'monid', 1, 4_999_500);
  assert.equal((await scrape(room.env, 'https://sample.test/')).ok, true, 'the setting raises the cap for every routed call');
  // Embeddings and tone stop at the cap too.
  const e = await world({ monid: () => done({ data: [{ index: 0, embedding: vec(1) }] }) }, MONID_ONLY);
  await record(e.q, e.env, 'monid', 1, 5_000_000);
  await assert.rejects(embed(e.env, ['a page']), /monthly limit/);
  assert.equal(await tone(e.env, 'A capped answer that names Sample Co.', 'Sample Co'), null, 'capped is Not checked');
  assert.equal(e.runs().length, 0);
});

test('Firecrawl: the direct key wins; through Monid a scrape and a map read the raw answer and the unwrapped one', async () => {
  const page = { markdown: '# Sample', rawHtml: '<h1>Sample</h1>', links: ['https://sample.test/a'], metadata: { sourceURL: 'https://sample.test/', statusCode: 200, title: 'Sample' } };
  const direct = await world({ monid: () => { throw new Error('Monid must not be called'); }, other: () => ({ body: { success: true, data: page } }) }, { ...MONID_ONLY, FIRECRAWL_API_KEY: 'fc-test-key' });
  assert.equal((await scrape(direct.env, 'https://sample.test/')).ok, true);
  assert.ok(direct.seen.every(s => s.url.startsWith('https://api.firecrawl.dev/v2/')));
  for (const output of [{ success: true, data: page }, page, [page]]) {
    const m = await world({ monid: () => done(output, 1000) }, MONID_ONLY);
    const s = await scrape(m.env, 'https://sample.test/');
    assert.ok(s.ok, JSON.stringify(output).slice(0, 60));
    assert.deepEqual([(s as any).page.title, (s as any).page.status, (s as any).page.html], ['Sample', 200, '<h1>Sample</h1>']);
    const [run] = m.runs();
    assert.deepEqual([run!.provider, run!.endpoint, run!.input.url, run!.input.onlyMainContent], ['firecrawl', '/scrape', 'https://sample.test/', false]);
    assert.deepEqual(await spent(m.q, m.env, 'monid'), { units: 1, micro: 1000 });
  }
  for (const output of [{ success: true, links: ['https://sample.test/', { url: 'https://sample.test/b' }] }, ['https://sample.test/', { url: 'https://sample.test/b' }], { data: { links: ['https://sample.test/', 'https://sample.test/b'] } }]) {
    const m = await world({ monid: () => done(output) }, MONID_ONLY);
    const r = await map(m.env, 'https://sample.test/', { limit: 150 });
    assert.deepEqual(r, { ok: true, urls: ['https://sample.test/', 'https://sample.test/b'] }, JSON.stringify(output));
    assert.deepEqual([m.runs()[0]!.endpoint, m.runs()[0]!.input.limit], ['/map', 150]);
    assert.deepEqual(await spent(m.q, m.env, 'monid'), { units: 1, micro: 1000 }, 'no reported cost: the listed $0.001');
  }
  const none = await world({});
  assert.match(String((await scrape(none.env, 'https://sample.test/') as any).error), /MONID_API_KEY is not set/);
});

test('a crawl through Monid: the run id comes back as monid:<id>, is picked up later, and is recorded once, at its hold, when it starts', async () => {
  const page = (p: string) => ({ rawHtml: `<title>${p}</title>`, metadata: { sourceURL: `https://sample.test${p}`, statusCode: 200, title: p } });
  for (const output of [{ success: true, status: 'completed', total: 2, completed: 2, data: [page('/'), page('/a')] }, [page('/'), page('/a')]]) {
    const pending: Reply = { body: { runId: 'x', status: 'RUNNING' } };
    const m = await world({ monid: () => ({ later: [pending, done(output)] }) }, MONID_ONLY);
    const first = await crawl(m.env, 'https://sample.test/', { limit: 20, waitMs: 0 });
    assert.equal(first.ok && !first.done, true, 'still going after the first look');
    const id = (first as any).id as string;
    assert.match(id, /^monid:run\d+$/);
    const [run] = m.runs();
    assert.deepEqual([run!.provider, run!.endpoint, run!.input.limit, run!.input.scrapeOptions.formats], ['firecrawl', '/crawl', 20, ['rawHtml']]);
    assert.deepEqual(await spent(m.q, m.env, 'monid'), { units: 1, micro: 20_000 }, 'the page limit at the listed $0.001 each, recorded when it starts');
    const second = await crawl(m.env, 'https://sample.test/', { limit: 20, id, waitMs: 10_000 });
    assert.ok(second.ok && second.done, JSON.stringify(second));
    assert.deepEqual((second as any).pages.map((p: any) => p.url), ['https://sample.test/', 'https://sample.test/a']);
    assert.ok(m.seen.some(s => s.url === `${MONID}/runs/${id.slice('monid:'.length)}`), 'polled at /v1/runs/:id');
    assert.deepEqual(await spent(m.q, m.env, 'monid'), { units: 1, micro: 20_000 }, 'reading it finished records nothing more');
    assert.equal(m.runs().length, 1, 'one run for the whole crawl');
  }
  // A Monid run that answers 404 may still be going and billing: it keeps its id and is looked at again, never started over.
  const g = await world({ monid: () => ({ later: [done([page('/')], 1000)] }) }, MONID_ONLY);
  const again = await crawl(g.env, 'https://sample.test/', { limit: 5, id: 'monid:gone1234', waitMs: 0 });
  assert.ok(again.ok && !again.done && (again as any).id === 'monid:gone1234');
  assert.equal(g.runs().length, 0, 'no new crawl was started');
  assert.deepEqual(await spent(g.env.db!, g.env, 'monid'), { units: 0, micro: 0 }, 'nothing more is recorded');
  // The whole page limit must fit under the cap before a crawl starts.
  const capped = await world({ monid: () => ({ later: [done([])] }) }, MONID_ONLY);
  await record(capped.q, capped.env, 'monid', 1, 4_900_000);
  const s = await startCrawl(capped.env, 'https://sample.test/', { limit: 150 });
  assert.equal(s.ok, false);
  assert.match((s as any).error, /monthly limit/);
});

test('embeddings: OpenAI wins, then Gemini, else Octen through Monid at 1536 dimensions, raw and unwrapped answers', async () => {
  const direct = await world({ monid: () => { throw new Error('Monid must not be called'); }, other: () => ({ body: { data: [{ index: 0, embedding: vec(2) }] } }) }, { ...MONID_ONLY, OPENAI_API_KEY: 'sk-test' });
  assert.equal((await embed(direct.env, ['x']))!.model, 'text-embedding-3-small');
  // The first is what a real Octen run answers through Monid, and what Octen's API reference publishes.
  for (const output of [{ code: 0, msg: 'success', request_id: 'r', data: { results: [{ index: 1, embedding: vec(4) }, { index: 0, embedding: vec(3) }], model: OCTEN_MODEL }, meta: { usage: { input_tokens: 9 }, latency: 1, warning: '' } },
    { data: [{ index: 1, embedding: vec(4) }, { index: 0, embedding: vec(3) }], meta: { usage: { input_tokens: 9 } } }, [vec(3), vec(4)], { embeddings: [vec(3), vec(4)] }, [{ embedding: vec(3) }, { embedding: vec(4) }]]) {
    const m = await world({ monid: () => done(output) }, MONID_ONLY);
    const e = (await embed(m.env, ['first page text', 'second page text']))!;
    assert.equal(e.model, OCTEN_MODEL, 'stored under the Octen model, so a switch re-embeds');
    assert.equal(e.vectors.length, 2);
    const unit = (v: number[]) => Math.sqrt(v.reduce((a, x) => a + x * x, 0));
    assert.ok(near(unit(e.vectors[0]!), 1) && near(unit(e.vectors[1]!), 1), 'unit length');
    const scale = unit(vec(3));
    assert.ok(near(e.vectors[0]![0]!, vec(3)[0]! / scale), 'in input order');
    const [run] = m.runs();
    assert.deepEqual([run!.provider, run!.endpoint, run!.input.model, run!.input.dimension, run!.input.input_type], ['octen', '/embedding', OCTEN_MODEL, 1536, 'document']);
    assert.deepEqual(run!.input.input, ['first page text', 'second page text']);
    assert.equal((await spent(m.q, m.env, 'monid')).units, 1);
  }
  const q = await world({ monid: () => done({ data: [{ index: 0, embedding: vec(5) }] }) }, MONID_ONLY);
  await embed(q.env, ['what does a spring repair cost'], { kind: 'query' });
  assert.equal(q.runs()[0]!.input.input_type, 'query', 'a search is embedded as a query');
  const short = await world({ monid: () => done({ data: [{ index: 0, embedding: [1, 2, 3] }] }) }, MONID_ONLY);
  await assert.rejects(embed(short.env, ['x']), /3 dimensions, not 1536/);
  const bad = await world({ monid: () => done(null, undefined, 500) }, MONID_ONLY);
  await assert.rejects(embed(bad.env, ['x']), /Monid embeddings: Octen answered with an error \(500\)/);
});

test('tone: the direct key wins, Monid asks Gemini on litescrape with the same instruction, and reads the reply tolerantly', async () => {
  const direct = await world({ monid: () => { throw new Error('Monid must not be called'); },
    other: () => ({ body: { choices: [{ message: { content: '{"tone":"positive"}' } }] } }) }, { ...MONID_ONLY, OPENAI_API_KEY: 'sk-test' });
  assert.equal(await tone(direct.env, 'Direct answer about Sample Co.', 'Sample Co'), 'positive');
  const replies: unknown[] = ['```json\n{"tone": "negative"}\n```', { text: '{"tone":"neutral"}' }, { result: { reply: 'Sure. {"tone": "positive"}' } }, { candidates: [{ content: { parts: [{ text: '{"tone":"negative"}' }] } }] }];
  const want = ['negative', 'neutral', 'positive', 'negative'];
  for (let i = 0; i < replies.length; i++) {
    const m = await world({ monid: () => done(replies[i], 150) }, MONID_ONLY);
    assert.equal(await tone(m.env, `Answer number ${i} that names Sample Co.`, 'Sample Co'), want[i], JSON.stringify(replies[i]));
    const [run] = m.runs();
    // A GET endpoint: its parameters go under queryParams (a flat { prompt, timeout } made the run fail: tone stayed Not checked).
    assert.deepEqual([run!.provider, run!.endpoint, Object.keys(run!.input), Object.keys(run!.input.queryParams).sort()], ['litescrape', '/google/gemini', ['queryParams'], ['prompt', 'timeout']]);
    assert.match(run!.input.queryParams.prompt, /Reply with JSON only/);
    assert.match(run!.input.queryParams.prompt, new RegExp(`Answer number ${i}`));
    assert.ok(run!.input.queryParams.timeout <= 50, 'within litescrape\'s own limit');
    assert.deepEqual(await spent(m.q, m.env, 'monid'), { units: 1, micro: 150 });
  }
  const unread = await world({ monid: () => done({ text: 'I cannot say.' }) }, MONID_ONLY);
  assert.equal(await tone(unread.env, 'An unreadable reply answer.', 'Sample Co'), null, 'an unreadable reply is Not checked');
  const none = await world({});
  assert.equal(await tone(none.env, 'No route answer.', 'Sample Co'), null);
  assert.equal(none.seen.length, 0);
});

test('PageSpeed stays free first and falls back to Monid Lighthouse only on a 429 with MONID_API_KEY set', async () => {
  const lighthouse = { categories: { performance: { score: 0.61 } }, audits: { 'largest-contentful-paint': { numericValue: 3200.4 }, 'cumulative-layout-shift': { numericValue: 0.08 },
    'total-blocking-time': { numericValue: 410 }, 'server-response-time': { numericValue: 380 } } };
  const psi = (status: number) => (url: string) => (url.startsWith('https://www.googleapis.com/pagespeedonline/') ? (status === 200 ? { body: { lighthouseResult: lighthouse } } : { status, body: { error: { message: 'Quota exceeded' } } }) : { status: 500, body: {} });
  const fine = await world({ monid: () => { throw new Error('Monid must not be called'); }, other: psi(200) }, MONID_ONLY);
  const a = await pagespeed(fine.env, 'https://sample.test/', 'mobile');
  assert.ok(a.ok && a.vitals.performance === 61);
  assert.equal(fine.runs().length, 0, 'a good PageSpeed answer costs nothing');
  const want = { url: 'https://sample.test/', strategy: 'mobile', performance: 61, lcpMs: 3200, cls: 0.08, tbtMs: 410, ttfbMs: 380 };
  for (const output of [{ tasks: [{ status_code: 20000, result: [lighthouse] }] }, [lighthouse], lighthouse, { lighthouseResult: lighthouse }, { result: [lighthouse] }]) {
    const m = await world({ monid: () => done(output), other: psi(429) }, MONID_ONLY);
    const r = await pagespeed(m.env, 'https://sample.test/', 'mobile');
    assert.deepEqual(r, { ok: true, vitals: want }, JSON.stringify(output).slice(0, 60));
    const [run] = m.runs();
    assert.deepEqual([run!.provider, run!.endpoint, run!.input.url, run!.input.for_mobile], ['dataforseo', '/onpage/lighthouse', 'https://sample.test/', true]);
    assert.deepEqual(await spent(m.q, m.env, 'monid'), { units: 1, micro: 5000 }, 'the listed $0.005');
  }
  // other(): every non-Monid URL answers 429 here, so this covers the keyed call too.
  const keyed = await world({ monid: () => done([lighthouse]), other: psi(429) }, { ...MONID_ONLY, PAGESPEED_API_KEY: 'psi-test-key' });
  assert.equal((await pagespeed(keyed.env, 'https://sample.test/', 'desktop')).ok, true, 'a keyed 429 falls back too');
  assert.equal(keyed.runs()[0]!.input.for_mobile, false);
  const noMonid = await world({ other: psi(429) });
  const n = await pagespeed(noMonid.env, 'https://sample.test/', 'mobile');
  assert.deepEqual(n, { ok: false, error: 'PageSpeed is limiting requests without a key (429). Add PAGESPEED_API_KEY to raise the quota.' });
  const other = await world({ monid: () => { throw new Error('Monid must not be called'); }, other: psi(500) }, MONID_ONLY);
  assert.equal((await pagespeed(other.env, 'https://sample.test/', 'mobile')).ok, false, 'only a 429 falls back');
  const failed = await world({ monid: () => done(null, undefined, 504), other: psi(429) }, MONID_ONLY);
  const f = await pagespeed(failed.env, 'https://sample.test/', 'mobile');
  assert.equal(f.ok, false);
  assert.match((f as any).error, /\(429\).*Monid could not measure it either: Lighthouse answered with an error \(504\)/);
});

test('PageSpeed through Monid reads the report from the file link Monid sends for a large answer (real shape: output.data.download_link)', async () => {
  // Captured from a real /onpage/lighthouse run: the output is a link to a public JSON file holding [ { categories, audits, ... } ].
  const lighthouse = { lighthouseVersion: '13.4.0', categories: { performance: { score: 0.61 } }, audits: { 'largest-contentful-paint': { numericValue: 3200.4 }, 'cumulative-layout-shift': { numericValue: 0.08 },
    'total-blocking-time': { numericValue: 410 }, 'server-response-time': { numericValue: 380 } } };
  const link = 'https://sfs.monid.ai/abc123';
  const other = (url: string) => (url === link ? { body: [lighthouse] } : { status: 429, body: { error: { message: 'Quota exceeded' } } });
  const file = { data: { download_link: link, content_type: 'application/json', link_expires_at: '2026-11-11T16:05:04.000Z' } };
  const m = await world({ monid: () => done(file, 5000), other }, MONID_ONLY);
  const r = await pagespeed(m.env, 'https://sample.test/', 'mobile');
  assert.deepEqual(r, { ok: true, vitals: { url: 'https://sample.test/', strategy: 'mobile', performance: 61, lcpMs: 3200, cls: 0.08, tbtMs: 410, ttfbMs: 380 } });
  assert.ok(m.seen.some(s => s.url === link), 'the file was fetched');
  assert.equal(m.seen.find(s => s.url === link)!.auth, null, 'with no Monid key: the link is public');
  const off = await world({ monid: () => done({ data: { download_link: 'https://evil.example/x.json' } }, 5000), other }, MONID_ONLY);
  const n = await pagespeed(off.env, 'https://sample.test/', 'mobile');
  assert.equal(n.ok, false, 'a link on any other host is not fetched');
  assert.ok(!off.seen.some(s => s.url.startsWith('https://evil.example')));
});

test('Connections: a module Monid runs says "Uses Monid." and names the setting it runs on', async () => {
  const { q } = await newDb();
  const rows = async (over: Record<string, string>) => Object.fromEntries((await moduleStatus(makeEnv(q, over), q)).map(r => [r.key, r]));
  const off = await rows({});
  for (const k of ['dataforseo', 'firecrawl', 'embeddings']) {
    assert.deepEqual([off[k]!.configured, off[k]!.set], [false, false], k);
    assert.match(off[k]!.settings, /^MONID_API_KEY(, or |$)/, `${k} names Monid first while it is off`);
  }
  assert.deepEqual([off.dataforseo!.settings, off.firecrawl!.settings], ['MONID_API_KEY', 'MONID_API_KEY']);
  assert.equal(off.embeddings!.settings, 'MONID_API_KEY, or OPENAI_API_KEY or GEMINI_API_KEY');
  assert.equal(off.pagespeed!.detail, 'Without a key, at low volume.');
  const monid = await rows(MONID_ONLY);
  for (const k of ['dataforseo', 'firecrawl', 'embeddings']) {
    assert.deepEqual([monid[k]!.configured, monid[k]!.ok, monid[k]!.set, monid[k]!.detail], [true, true, false, 'Uses Monid.'], k);
  }
  assert.deepEqual([monid.dataforseo!.settings, monid.firecrawl!.settings], ['MONID_API_KEY', 'MONID_API_KEY'], 'their own keys are not named');
  assert.equal(monid.pagespeed!.detail, 'Without a key, at low volume. Falls back to Monid when Google is limiting it.');
  assert.deepEqual([monid.google!.configured, monid.notion!.configured, monid.mcp!.configured], [false, false, false]);
  const direct = await rows({ ...MONID_ONLY, DATAFORSEO_LOGIN: 'l', DATAFORSEO_PASSWORD: 'p', FIRECRAWL_API_KEY: 'f', GEMINI_API_KEY: 'g', PAGESPEED_API_KEY: 'k' });
  assert.deepEqual([direct.dataforseo!.detail, direct.firecrawl!.detail, direct.embeddings!.detail], ['Set.', 'Set.', 'Uses Gemini.']);
  assert.equal(direct.dataforseo!.set, true);
  assert.equal(direct.pagespeed!.detail, 'Uses the site\'s own key. Falls back to Monid when Google is limiting it.');
  // A routed failure shows on the row like a direct one.
  await q(`INSERT INTO a_jobs (id, error) VALUES ('health', 'Site crawl answered with an error (502).')`);
  const failed = await rows(MONID_ONLY);
  assert.deepEqual([failed.firecrawl!.ok, failed.firecrawl!.detail], [false, 'Site crawl answered with an error (502).']);
  for (const r of Object.values(failed)) assert.doesNotMatch(`${r.detail} ${r.uses} ${r.settings}`, /[\u2013\u2014]/);
});

test('the engines keep their behaviour on the shared run helper (a COMPLETED 503 is no answer and costs nothing)', async () => {
  const { check, engineOf } = await import('../server/monid.ts');
  const m = await world({ monid: () => done(null, 0, 503) }, MONID_ONLY);
  const c = await check(m.env, engineOf('ai-mode')!, 'who repairs garage doors', 'US', Date.now() + 60_000);
  assert.deepEqual([c.ok, c.costMicro, c.attempts], [false, 0, 4], '3 litescrape tries, then the cloro fallback, which also answered 503');
  assert.match(String(c.error), /Google AI Mode answered with an error \(503\)/);
  assert.match(String(c.error), /The fallback also failed/);
  const q: Query = m.q;
  assert.deepEqual(await spent(q, m.env, 'monid'), { units: 0, micro: 0 }, 'check() itself records nothing; prompts.ts records');
});

// ---------- Google AI Mode: litescrape first, cloro once when litescrape fails on its side ----------

const cloroAnswer = (text: string, urls: string[]) => ({ success: true, result: { text, sources: urls.map((url, i) => ({ position: i + 1, label: 'Source ' + (i + 1), url })) } });
const litescrapeAnswer = (text: string, urls: string[]) => ({ text_blocks: [{ type: 'paragraph', snippet: text }], references: urls.map((link, index) => ({ index, link, title: 'Ref ' + index, source: 'x' })) });
async function aiMode(monid: (r: Run) => Reply, deadline = Date.now() + 120_000) {
  const { check, engineOf } = await import('../server/monid.ts');
  const m = await world({ monid }, MONID_ONLY);
  return { c: await check(m.env, engineOf('ai-mode')!, 'who repairs garage doors', 'US', deadline), runs: m.runs() };
}

test('AI Mode fallback: a litescrape answer is used as it is, and cloro is never called', async () => {
  const { c, runs } = await aiMode(() => done(litescrapeAnswer('Sample Co repairs doors.', ['https://sample.test/']), 150));
  assert.equal(c.ok, true);
  assert.deepEqual(runs.map(r => r.provider), ['litescrape']);
  assert.deepEqual([c.provider, c.costMicro, c.attempts], ['litescrape', 150, 1]);
  assert.doesNotMatch(String(c.runId), /^cloro:/, 'a litescrape run id is stored as it was');
});

test('AI Mode fallback: after 3 litescrape 503s, cloro answers once and its answer, cost and provider are kept', async () => {
  const { c, runs } = await aiMode(r => r.provider === 'litescrape' ? done(null, 0, 503) : done(cloroAnswer('Sample Co and Rival Co.', ['https://rival.example/', 'https://sample.test/a']), 4800));
  assert.deepEqual(runs.map(r => r.provider), ['litescrape', 'litescrape', 'litescrape', 'cloro']);
  const fb = runs[3]!;
  assert.deepEqual([fb.endpoint, fb.input], ['/google/ai-mode', { prompt: 'who repairs garage doors', country: 'US', include: { markdown: true } }], 'cloro takes a POST body like its other engines');
  assert.equal(c.ok, true);
  assert.deepEqual(c.answer!.sources.map(s => s.domain), ['rival.example', 'sample.test'], 'cited pages read the same way as the other cloro engines');
  assert.equal(c.provider, 'cloro');
  assert.match(String(c.runId), /^cloro:r\d+$/, 'the stored run id names the provider that answered');
  assert.deepEqual([c.costMicro, c.attempts, c.error], [4800, 4, null], 'the litescrape 503s cost nothing; the fallback costs what it reported');
});

test('AI Mode fallback: when cloro fails too the check is failed, with both reasons, and costs only what was billed', async () => {
  const { c, runs } = await aiMode(r => r.provider === 'litescrape' ? done(null, 0, 503) : done(null, 0, 502));
  assert.deepEqual(runs.map(r => r.provider), ['litescrape', 'litescrape', 'litescrape', 'cloro']);
  assert.deepEqual([c.ok, c.answer, c.costMicro, c.attempts], [false, null, 0, 4]);
  assert.match(String(c.error), /\(503\).*The fallback also failed: .*\(502\)/);
});

test('AI Mode fallback: never for a 4xx the request caused, a key or wallet problem, or with no time left', async () => {
  const bad = await aiMode(() => done(null, 0, 400));
  assert.deepEqual(bad.runs.map(r => r.provider), ['litescrape', 'litescrape', 'litescrape'], 'a 400 is not retried on another provider');
  assert.equal(bad.c.ok, false);
  const { check, engineOf } = await import('../server/monid.ts');
  for (const status of [402, 401]) {
    const m = await world({ monid: () => ({ status, body: {} }) }, MONID_ONLY);
    await check(m.env, engineOf('ai-mode')!, 'q', 'US', Date.now() + 120_000);
    assert.deepEqual(m.runs().map(r => r.provider), ['litescrape'], `a ${status} stops at once`);
  }
  const late = await aiMode(() => done(null, 0, 503), Date.now() + 20_000);
  assert.equal(late.runs.some(r => r.provider === 'cloro'), false, 'too close to the deadline for a fallback call');
});

test('AI Mode fallback: a litescrape run lost while it was going falls back, without a second litescrape run', async () => {
  const { c, runs } = await aiMode(r => r.provider === 'litescrape' ? { later: [{ status: 500, body: {} }] } as any : done(cloroAnswer('Sample Co.', ['https://sample.test/']), 4800));
  assert.deepEqual(runs.map(r => r.provider), ['litescrape', 'cloro'], 'the lost run may still bill, so it is not started again; cloro is asked once');
  assert.deepEqual([c.ok, c.provider, c.costMicro], [true, 'cloro', 150 + 4800], 'the lost run is counted at its price, the fallback at what it reported');
});

test('AI Mode fallback: a request Monid refused as wrong (400, 422) or a rate limit (429) is not sent to cloro', async () => {
  for (const status of [400, 422, 429]) {
    const { c, runs } = await aiMode(() => ({ status, body: { message: 'input is not valid' } }));
    assert.equal(c.ok, false);
    assert.equal(runs.some(r => r.provider === 'cloro'), false, `a Monid ${status} stays on litescrape`);
  }
});

test('AI Mode fallback: a litescrape run with no answer in it falls back too, and the hold covers the fallback', async () => {
  const { holdOf, engineOf } = await import('../server/monid.ts');
  const { c, runs } = await aiMode(r => r.provider === 'litescrape' ? done({}, 150) : done(cloroAnswer('Sample Co.', ['https://sample.test/']), 4800));
  assert.deepEqual(runs.map(r => r.provider), ['litescrape', 'litescrape', 'litescrape', 'cloro']);
  assert.deepEqual([c.ok, c.costMicro], [true, 3 * 150 + 4800], 'billed empty answers are kept in the cost');
  assert.equal(holdOf(engineOf('ai-mode')!), 3 * 150 + 4800);
  assert.equal(holdOf(engineOf('chatgpt')!), 2 * 5600, 'engines with no fallback hold as before');
});

test('the weekly health job keeps a Monid crawl id in its note and picks it up on the next run', async () => {
  const { healthJob } = await import('../server/health.ts');
  assert.equal(healthJob.enabled(MONID_ONLY as Env), true, 'on with only MONID_API_KEY');
  const page = (p: string, title: string) => ({ rawHtml: `<html lang="en"><title>${title}</title></html>`, metadata: { sourceURL: `https://sample.test${p}`, statusCode: 200, title, description: 'About us.' } });
  const m = await world({ monid: () => ({ later: [{ body: { status: 'RUNNING' } }, done({ status: 'completed', data: [page('/', 'Home'), page('/about', 'About')] }, 2000)] }),
    other: () => ({ status: 500, body: {} }) }, MONID_ONLY);
  const ctx = (ms: number) => ({ q: m.q, env: m.env, request: new Request('https://sample.test/admin/api/cron'), deadline: Date.now() + ms });
  const first = await healthJob.run(ctx(31_000));
  assert.equal(first.more, true);
  assert.match(String(first.note), /^Crawl monid:run\d+ started\./);
  await m.q(`INSERT INTO a_jobs (id, more, note) VALUES ('health', true, $1::text)`, [first.note]);
  const second = await healthJob.run(ctx(250_000));
  assert.match(String(second.note), /^Checked 2 pages/, 'the second run read the same Monid crawl');
  assert.equal(m.runs().filter(r => r.endpoint === '/crawl').length, 1, 'no second crawl was started');
  assert.equal((await spent(m.q, m.env, 'monid')).micro, 150_000, 'the crawl is recorded once, at its 150 page hold, when it starts; the pick up records nothing');
});

// ---------- Keywords and Competitors count dollars through Monid ----------

test('Keywords and Competitors through Monid: the spend and the estimates are in dollars on the shared cap; direct stays in calls', async () => {
  const ideas = { tasks: [{ status_code: 20000, result: [{ items: [{ keyword: 'sample widget repair', keyword_info: { search_volume: 90 } }] }] }] };
  const m = await world({ monid: r => (r.endpoint === '/labs/keyword-suggestions' ? done(ideas, 18_000) : done({}, 0, 500)) }, MONID_ONLY);
  const { handle } = await import('../server/router.ts');
  const { SITE, signIn } = await import('./helpers.ts');
  const cookie = await signIn(m.env);
  const go = async (env: Env, method: string, path: string, body?: unknown) => {
    const res = await handle(new Request(`${SITE}/admin/api/${path}`, { method, headers: { cookie, origin: SITE, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: res.status, body: await res.json() as any };
  };
  await record(m.q, m.env, 'monid', 1, 420_000);
  const k = (await go(m.env, 'GET', 'content/keywords')).body;
  assert.deepEqual(k.spend, { calls: 0, cap: 200, via: 'monid', month: 0.42, monthCap: 5 }, 'every Monid feature counts in month');
  assert.deepEqual([k.refreshCost, k.researchCost], [0, 0.018], 'no Search Console queries yet: a refresh would cost nothing; one research is the listed $0.018');
  const r = await go(m.env, 'POST', 'content/keywords?action=research', { seed: 'sample widget' });
  assert.deepEqual([r.status, r.body.cost, r.body.spend.month], [200, 0.018, 0.438]);
  // Competitors: one pull is the overview and the top 200 keywords; authority is three bulk calls for the site and each rival.
  assert.equal((await go(m.env, 'POST', 'content/competitors', { domain: 'rival.example' })).status, 201);
  const c = (await go(m.env, 'GET', 'content/competitors')).body;
  assert.equal(c.spend.via, 'monid');
  assert.deepEqual([c.refreshCost, c.authorityCost], [0.04812, 0.072216]);
  // The direct route keeps counting calls, and sends no dollar estimate.
  const direct = { ...m.env, DATAFORSEO_LOGIN: 'login@sample.test', DATAFORSEO_PASSWORD: 'pw' };
  const d = (await go(direct, 'GET', 'content/keywords')).body;
  assert.deepEqual([d.spend, d.refreshCost, d.researchCost], [{ calls: 0, cap: 200, via: 'direct' }, null, null]);
  assert.deepEqual([(await go(direct, 'GET', 'content/competitors')).body.refreshCost], [null]);
});

// ---------- A run Monid refused before it existed ----------

test('a keyword data failure stored by an older version reads in the new words', async () => {
  const { q } = await newDb();
  await q(`INSERT INTO a_jobs (id, error) VALUES ('dataforseo', 'DataForSEO answered with an error (40501): Invalid Field.')`);
  assert.equal(await lastFailure(q), 'Keyword data answered with an error (40501): Invalid Field.');
});

test('a refused run says why', async () => {
  let reply: Reply = { body: {} };
  const m = await world({ monid: () => reply }, MONID_ONLY);
  const ask = async (status: number, body: unknown) => {
    reply = { status, body };
    const r = await keywordData(m.q, m.env, ['garage door repair']);
    assert.equal(r.rows.size, 0);
    assert.equal((await spent(m.q, m.env, 'monid')).micro, 0, 'the cost is 0');
    assert.equal(await lastFailure(m.q), r.error);
    return r.error;
  };
  const said = 'Monid refused the request: keywords.3 must be 80 characters or fewer';
  for (const body of [
    { error: { message: 'keywords.3 must be 80 characters or fewer' } }, { message: 'keywords.3 must be 80 characters or fewer' }, { error: 'keywords.3 must be 80 characters or fewer' },
    // The exact shape is not published, so the usual ones are read too.
    { error: { code: 'BAD_INPUT', details: [{ path: ['keywords', 3], message: 'keywords.3 must be 80 characters or fewer' }] } },
    { error: 'Bad Request', message: 'keywords.3 must be 80 characters or fewer', statusCode: 422 }, { error: 'Bad Request', message: ['keywords.3 must be 80 characters or fewer'] },
    { errors: [{ message: 'keywords.3 must be 80 characters or fewer' }] }, { detail: 'keywords.3 must be 80 characters or fewer' }, { status: 'error', message: 'keywords.3 must be 80 characters or fewer' },
    { success: false, error: { issues: [{ message: 'keywords.3 must be 80 characters or fewer' }] } }
  ]) assert.equal(await ask(422, body), said + '.', JSON.stringify(body));
  // A general word and the detail under it are both said.
  for (const body of [{ message: 'Invalid input', errors: [{ message: 'keywords.3 is too long' }] }, { error: { message: 'Invalid input', details: ['keywords.3 is too long'] } }, { message: 'Invalid input', error: { message: 'keywords.3 is too long' } }])
    assert.equal(await ask(422, body), 'Monid refused the request: Invalid input: keywords.3 is too long.', JSON.stringify(body));
  for (const body of [{}, null, [], 5, { error: {} }, { message: '' }, { error: { code: 5 } }]) assert.equal(await ask(422, body), 'Monid refused the request (422).', JSON.stringify(body));
  assert.equal(await ask(400, { message: '  Two\n lines.  ' }), 'Monid refused the request: Two lines.', 'one line, one full stop');
  // The provider's own name reads as the pages say it.
  assert.equal(await ask(422, { message: 'DataForSEO rejected it', errors: [{ message: 'dataforseo_labs keywords.3 is too long' }] }), 'Monid refused the request: Keyword data rejected it: Keyword data keywords.3 is too long.');
  // Redacted before it is cut, and cut to 160 characters.
  const secret = await ask(400, { message: `no such key monid_test_key for ${'x'.repeat(400)}` });
  assert.match(secret!, /^Monid refused the request: no such key \[redacted\] for x+\.$/);
  assert.equal(secret!.length, 'Monid refused the request: '.length + 160 + 1);
  // What already had its own words keeps them.
  assert.equal(await ask(200, { runId: 'r1', status: 'FAILED' }), 'Monid could not run it.');
  assert.equal(await ask(422, { runId: 'r1', status: 'FAILED', message: 'late' }), 'Monid could not run it.', 'a run that exists failed, it was not refused');
  assert.equal(await ask(422, { status: 'BLOCKED', reason: 'over the limit' }), 'Monid blocked the run: over the limit.');
  assert.equal(await ask(401, { message: 'no' }), 'Monid refused the key. Check MONID_API_KEY.');
  assert.equal(await ask(402, { message: 'no' }), 'The Monid wallet is empty. Add funds at app.monid.ai.');
  assert.equal(await ask(500, { message: 'oops' }), 'Monid could not run it.', 'a server error is not a refusal');
});

test('a provider that nests its reason still has it in the error; the flat shape and one with no words read as before', async () => {
  const said = async (error: unknown) => {
    const env = makeEnv((async () => []) as any, { MONID_API_KEY: 'monid_test_key', fetch: (async () => new Response(JSON.stringify({ runId: 'r1', status: 'COMPLETED', output: null, providerResponse: { httpStatus: 400, error } }))) as unknown as typeof fetch });
    const r = await run(env, 'monid_test_key', { provider: 'cloro', endpoint: '/copilot/ask', input: {} }, Date.now() + 5000, { label: 'Bing AI Mode' });
    assert.ok(!r.ok && r.kind === 'provider' && r.http === 400);
    return r.ok ? '' : r.error;
  };
  const none = 'Bing AI Mode answered with an error (400).';
  const blocked = await said({ success: false, error: { code: 'MODEL_UNAVAILABLE', message: "Copilot now blocks logged-out sessions, so this endpoint no longer returns answers. For Bing's AI answers, run cloro /bing/ai-mode; for other assistants, /chatgpt/ask or /gemini/ask." } });
  assert.ok(blocked.startsWith('Bing AI Mode answered with an error (400): Copilot now blocks logged-out sessions, so this endpoint no longer returns answers.'), blocked);
  assert.ok(blocked.length <= none.length + 2 + 160, 'cut at the limit');
  assert.equal(await said({ message: 'Bad Gateway' }), 'Bing AI Mode answered with an error (400): Bad Gateway.');
  assert.equal(await said({ message: 'Bad Gateway', details: ['more'] }), 'Bing AI Mode answered with an error (400): Bad Gateway.', 'a flat message is not added to');
  for (const e of [undefined, null, {}, { message: '' }, { success: false, error: { code: 'X' } }]) assert.equal(await said(e), none, JSON.stringify(e));
});
