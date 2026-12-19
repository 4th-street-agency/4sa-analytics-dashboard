import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocksToMd, citedAt, ENGINES, namedIn, readAnswer } from '../server/monid.ts';
import { ANSWER_MD_MAX, prompts } from '../server/prompts.ts';
import { status } from '../server/status.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

// ---------- A fake Monid ----------
// script maps an endpoint to the replies it gives in turn (the last one repeats). A reply with async: true answers 202
// and then the given body when polled.
type Reply = { status?: number; body: Record<string, unknown>; async?: boolean };
let runN = 0;
const done = (output: unknown, cost = 5600, http = 200): Reply => ({
  status: http,
  body: { runId: 'r' + (++runN), status: 'COMPLETED', output: http < 300 ? output : null, providerResponse: { httpStatus: http, ...(http >= 300 ? { error: { message: 'Service Unavailable' } } : {}) },
    billing: { reportedCost: { value: http < 300 ? cost : 0, unit: 'MICRO_DOLLAR' } } }
});
// Google AI Mode's 503 comes back inside a run whose status is COMPLETED, with HTTP 200 from Monid itself.
const completed503: Reply = { status: 200, body: { runId: 'r503', status: 'COMPLETED', output: null, providerResponse: { httpStatus: 503 }, billing: { reportedCost: { value: 0, unit: 'MICRO_DOLLAR' } } } };
const cloro = (text: string, urls: string[], extra: Record<string, unknown>[] = []) => ({ success: true, result: {
  text, entities: [{ type: 'brand', name: 'Rival Co' }, { type: 'product', name: 'Widget' }],
  sources: [...urls.map((url, i) => ({ position: i + 1, url, label: `Source ${i + 1}`, footnote: false })), ...extra] } });

function fakeMonid(script: Record<string, Reply[]>, calls: Array<Record<string, unknown>>, balance = 2.5): typeof fetch {
  const pending = new Map<string, Reply>();
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), res = (r: Reply) => new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer monid_test_key', 'every call carries the site key');
    if (u.endsWith('/wallet/balance')) return res({ body: { balance: { value: balance, currency: 'USD' } } });
    if (u.includes('/runs/')) return res(pending.get(u.split('/runs/')[1]!)!);
    const b = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push(b);
    const list = script[String(b.endpoint)] || [];
    const r = list.length > 1 ? list.shift()! : list[0]!;
    if (r.async) { const id = 'ra' + (++runN); pending.set(id, r); return res({ status: 202, body: { runId: id, status: 'READY' } }); }
    return res(r);
  }) as typeof fetch;
}

async function setup(script: Record<string, Reply[]> = {}, over: Partial<Env> = {}) {
  const { q } = await newDb(), calls: Array<Record<string, unknown>> = [], clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, { MONID_API_KEY: 'monid_test_key', CRON_SECRET: 'cron-secret-value', fetch: fakeMonid(script, calls), sleep: async () => {}, ...over }, clock);
  const cookie = await signIn(env);
  const call = async (method: string, query = '', body?: unknown, h: Record<string, string> = {}) => {
    const headers: Record<string, string> = { origin: SITE, cookie, ...h };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await prompts(new Request(`${SITE}/admin/api/prompts${query}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: res.status, body: await res.json() as any };
  };
  return { q, env, calls, clock, call };
}

test('reading an answer: cited sources in order, footnotes left out, brands from entities, other shapes', () => {
  const a = readAnswer(cloro('Try Sample Co or Rival Co.', ['https://www.rival.example/a', 'https://blog.sample.test/post?utm_source=chatgpt.com'],
    [{ position: 3, url: 'https://read-only.example/x', label: 'Read but not cited', footnote: true }]))!;
  assert.deepEqual(a.sources.map(s => s.domain), ['rival.example', 'blog.sample.test']);
  assert.deepEqual(a.brands, ['Rival Co'], 'a product entity is not a brand');
  assert.equal(citedAt(a.sources, 'sample.test'), 2, 'a subdomain counts, at its place among the sources');
  assert.equal(citedAt(a.sources, 'www.sample.test'), 2);
  assert.equal(citedAt(a.sources, 'ample.test'), null, 'a domain that only ends the same way does not count');
  const g = readAnswer({ answer: 'Google says hi', references: [{ link: 'https://sample.test/', title: 'Home' }, { link: 'not a url' }] })!;
  assert.deepEqual(g.sources, [{ domain: 'sample.test', url: 'https://sample.test/', title: 'Home' }]);
  assert.equal(readAnswer({ success: true, result: { text: '', sources: [] } }), null, 'nothing to read is no answer');
  assert.equal(readAnswer(null), null);
  assert.equal(namedIn('We like SAMPLE-CO, honestly.', ['Sample Co']), true, 'case and punctuation are ignored');
  assert.equal(namedIn('Samples company', ['Sample Co']), false, 'whole words only');
  assert.equal(namedIn('Ask SampleCo', ['Sample Co', 'SampleCo']), true, 'any alias');
  assert.equal(namedIn('anything', []), null, 'no names set means not checked');
});

test('prompts: add, edit, pause, delete, and every refusal', async () => {
  const { call } = await setup();
  const add = await call('POST', '', { text: '  best   sample service near me ', topic: 'Local' });
  assert.equal(add.status, 201);
  assert.deepEqual({ ...add.body.prompt, id: undefined, createdAt: undefined },
    { id: undefined, text: 'best sample service near me', topic: 'Local', engines: ['chatgpt', 'gemini', 'ai-mode'], active: true, createdBy: 'person@sample.test', createdAt: undefined });
  const id = add.body.prompt.id;
  assert.equal((await call('POST', '', { text: 'BEST SAMPLE SERVICE NEAR ME' })).status, 409, 'the same question twice');
  assert.deepEqual((await call('POST', '', { text: 'ok?', engines: ['bard'] })).body.field, 'engines');
  assert.equal((await call('POST', '', { text: 'x'.repeat(301) })).body.field, 'text');
  assert.equal((await call('POST', '', { text: 'hi' })).status, 400);
  const edit = await call('PUT', `?id=${id}`, { engines: ['copilot', 'chatgpt'], active: false });
  assert.deepEqual([edit.body.prompt.engines, edit.body.prompt.active, edit.body.prompt.topic], [['chatgpt', 'copilot'], false, 'Local'], 'engines keep the menu order; untouched fields stay');
  assert.equal((await call('PUT', `?id=${id}`, { topic: null })).body.prompt.topic, '');
  assert.equal((await call('POST', '', { text: 'another question' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', '', { text: 'another question' }, { cookie: '' })).status, 401);
  assert.equal((await call('PUT', '?id=../x', { active: true })).status, 400);
  assert.equal((await call('PUT', '?id=pnope1234', { active: true })).status, 404);
  assert.equal((await call('DELETE', `?id=${id}`)).status, 200);
  assert.equal((await call('DELETE', `?id=${id}`)).status, 404);
  const list = await call('GET');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.prompts, []);
  assert.equal((await call('POST', '', { text: 'best sample service near me' })).status, 201, 'a deleted question can be added again');
});

test('reading Google AI Mode: text from text_blocks, local cards are brands not sources (real litescrape shape)', () => {
  const a = readAnswer({
    references: [
      { index: 0, link: 'https://www.google.com/searchviewer/10?svid=abc', snippet: '8600 Sweet Valley Dr', source: 'Google', title: 'Gamma Visual Solutions' },
      { index: 1, link: 'https://www.frase.io/blog/how-to-get-cited', snippet: 'GEO', source: 'Frase.io', title: 'Mastering AI Citations' }
    ],
    text_blocks: [{ snippet: 'Shared', type: 'heading' }, { snippet: 'Several companies serve Denver:', type: 'paragraph' },
      { type: 'list', list: [{ title: 'Best for', snippet: 'Commercial AV integration.' }] }],
    search_metadata: {}, billed: true })!;
  assert.match(a.text, /Several companies serve Denver:/);
  assert.match(a.text, /Best for: Commercial AV integration\./);
  assert.deepEqual(a.sources.map(s => s.domain), ['frase.io'], 'a Google viewer link is not a cited source');
  assert.deepEqual(a.brands, ['Gamma Visual Solutions']);
});

test('reading Bing AI Mode: cited pages in order, and a Bing place listing is a brand, not a source (cloro\'s documented shape)', () => {
  const listing = 'https://www.bing.com/search?q=Gamma%20Studio&filters=local_ypid%3a%22YN865E05EC49B1026A%22';
  const a = readAnswer({ success: true, result: {
    text: 'Gamma Studio and Sample Co are both good picks.',
    sources: [{ position: 1, label: 'Gamma Studio - Bing', url: listing }, { position: 2, label: 'Best studios', url: 'https://www.rival.example/best' },
      { position: 3, label: 'Sample Co', url: 'https://sample.test/services' }, { position: 4, label: 'A Bing page', url: 'https://www.bing.com/search?q=studios' }],
    citationPills: [{ position: 2, label: 'Best studios', url: 'https://www.rival.example/best', domain: 'rival.example', citationPillId: 1 }],
    places: [{ index: 0, title: 'Gamma Studio', placeId: 'YN865E05EC49B1026A', link: listing, details: [] }] } })!;
  assert.deepEqual(a.sources.map(s => s.domain), ['rival.example', 'sample.test', 'bing.com'], 'only the place listing is left out');
  assert.equal(a.sources[0]!.title, 'Best studios');
  assert.deepEqual(a.brands, ['Gamma Studio'], 'named as places names it');
  assert.equal(citedAt(a.sources, 'sample.test'), 2, 'the listing does not push the site down');
});

test('a prompt saved with the copilot id is checked on Bing AI Mode, and cited', async () => {
  const { call, calls } = await setup({ '/bing/ai-mode': [done({ success: true, result: { text: 'Sample Co.', sources: [{ position: 1, label: 'Sample Co', url: 'https://sample.test/' }] } }, 4800)] });
  await call('PUT', '?action=settings', { brands: 'Sample Co', country: 'us' });
  const id = (await call('POST', '', { text: 'who does sample service', engines: ['copilot'] })).body.prompt.id;
  const run = await call('POST', `?id=${id}&action=run`);
  assert.deepEqual(run.body.results.map((r: any) => [r.engine, r.state]), [['copilot', 'cited']]);
  const sent = calls.filter(c => c.endpoint === '/bing/ai-mode');
  assert.deepEqual(sent.map(c => [c.provider, c.input]), [['cloro', { prompt: 'who does sample service', country: 'US', include: { markdown: true } }]]);
  assert.equal(calls.some(c => c.endpoint === '/copilot/ask'), false);
  const engine = (await call('GET')).body.engines.find((e: any) => e.id === 'copilot');
  assert.deepEqual([engine.label, engine.price], ['Bing AI Mode', 0.0048]);
});

test('Run now: Google AI Mode answered by the cloro fallback is stored with its sources, its cost and a cloro run id', async () => {
  const { q, call, calls } = await setup({ '/google/ai-mode': [completed503, completed503, completed503, done(cloro('Sample Co films events.', ['https://rival.example/', 'https://sample.test/events']), 4800)] });
  await call('PUT', '?action=settings', { brands: 'Sample Co', country: 'us' });
  const id = (await call('POST', '', { text: 'who films events', engines: ['ai-mode'] })).body.prompt.id;
  const run = await call('POST', `?id=${id}&action=run`);
  assert.deepEqual(run.body.results.map((r: any) => [r.engine, r.state]), [['ai-mode', 'cited']]);
  assert.deepEqual(calls.filter(c => c.endpoint === '/google/ai-mode').map(c => c.provider), ['litescrape', 'litescrape', 'litescrape', 'cloro']);
  const row = (await q(`SELECT ok, cited, position, cost_micro, monid_run_id, attempts FROM a_prompt_runs WHERE engine = 'ai-mode'`))[0]!;
  assert.deepEqual([row.ok, row.cited, row.position, Number(row.cost_micro), row.attempts], [true, true, 2, 4800, 4]);
  assert.match(String(row.monid_run_id), /^cloro:/, 'the stored run id names the provider that answered');
});

test('Run now: cited, named and not found per engine; a 503 inside COMPLETED is no answer and is left out of the shares', async () => {
  const script = {
    '/chatgpt/ask': [done(cloro('Sample Co is a fine pick.', ['https://rival.example/', 'https://sample.test/services']))],
    // Gemini times out once (504, not billed), then answers on the retry.
    '/gemini/ask': [done(null, 0, 504), done(cloro('Rival Co leads here.', ['https://rival.example/', 'https://other.example/']), 4800)],
    '/google/ai-mode': [completed503]
  };
  const { q, call, calls } = await setup(script);
  await call('PUT', '?action=settings', { brands: 'Sample Co, SampleCo', country: 'ca' });
  const id = (await call('POST', '', { text: 'who does sample service' })).body.prompt.id;
  const run = await call('POST', `?id=${id}&action=run`);
  assert.equal(run.status, 200);
  const states = Object.fromEntries(run.body.results.map((r: any) => [r.engine, r.state]));
  assert.deepEqual(states, { chatgpt: 'cited', gemini: 'absent', 'ai-mode': 'none' });
  assert.equal(calls.filter(c => c.endpoint === '/google/ai-mode' && c.provider === 'litescrape').length, 3, 'Google AI Mode gets 3 tries');
  assert.equal(calls.filter(c => c.endpoint === '/google/ai-mode' && c.provider === 'cloro').length, 1, 'then one try through the cloro fallback');
  assert.equal(calls.filter(c => c.endpoint === '/gemini/ask').length, 2, 'the others get 1 retry');
  assert.ok(calls.filter(c => c.provider === 'cloro').every(c => (c.input as any).country === 'CA'), 'every cloro call (POST) asks from the set country, flat');
  const mode = calls.find(c => c.endpoint === '/google/ai-mode')!.input as any;
  assert.deepEqual(Object.keys(mode), ['queryParams'], 'litescrape is a GET endpoint: its parameters go under queryParams');
  assert.deepEqual([mode.queryParams.q, mode.queryParams.gl], ['who does sample service', 'ca'], 'Google AI Mode takes q and a lowercase gl');
  // Right after the run, the tone of the two answers is read (through Monid, the default route) and nothing else.
  assert.equal(calls.filter(c => c.endpoint === '/google/gemini').length, 2, 'one tone read per ok answer, after the check');
  assert.equal((await call('POST', `?id=${id}&action=run`)).status, 429, 'Run now twice in a row');

  const L = (await call('GET')).body;
  assert.equal(L.configured, true);
  assert.deepEqual(L.summary.checks, 2, 'the failed engine is not a check');
  assert.equal(L.summary.citedShare, 50);
  assert.equal(L.summary.namedShare, 50);
  const p = L.prompts[0];
  assert.equal(p.latest.chatgpt.position, 2);
  assert.equal(p.latest['ai-mode'].state, 'none');
  assert.match(p.latest['ai-mode'].error, /503/);
  assert.deepEqual(p.instead, ['rival.example', 'other.example']);
  assert.deepEqual(L.competitors, [['rival.example', 2, 1], ['other.example', 1, 1]]);
  assert.equal(L.spend.month, (5600 + 4800) / 1e6, 'provider errors cost nothing; the answers cost what Monid reported');

  const D = (await call('GET', `?id=${id}`)).body;
  const g = D.runs.find((r: any) => r.engine === 'chatgpt');
  assert.deepEqual([g.cited, g.named, g.brands, g.sources.length, g.excerpt], [true, true, ['Rival Co'], 2, 'Sample Co is a fine pick.']);
  const rows = await q(`SELECT engine, ok, cited, named, attempts FROM a_prompt_runs ORDER BY engine`);
  assert.deepEqual(rows.map(r => [r.engine, r.ok, r.cited, r.named, r.attempts]), [['ai-mode', false, null, null, 4], ['chatgpt', true, true, true, 1], ['gemini', true, false, false, 2]]);
});

test('the whole answer is kept with its line breaks, returned on each engine\'s newest check only, and a check still saves before the migration', async () => {
  const text = '# Shortlist\r\n\n1. **Sample Co** is a fine pick.\n2. Rival Co.\n' + 'More words. '.repeat(80);
  const { q, call } = await setup({ '/chatgpt/ask': [done(cloro(text, ['https://sample.test/'])), done(cloro('Saved without its whole answer.', []))] });
  const id = (await call('POST', '', { text: 'whole answer question', engines: ['chatgpt'] })).body.prompt.id;
  await q(`INSERT INTO a_prompt_runs (prompt_id, engine, checked_at, ok, cited, named, sources, brands, excerpt) VALUES ($1, 'chatgpt', '2026-01-01T00:00:00Z', true, false, false, '[]'::jsonb, '[]'::jsonb, 'Older.')`, [id]);
  assert.equal((await call('POST', `?id=${id}&action=run`)).status, 200);
  const D = (await call('GET', `?id=${id}`)).body;
  assert.equal(D.runs.length, 2);
  assert.equal(D.runs[0].answer, text.replace(/\r\n?/g, '\n').trim(), 'whole, with line breaks, trimmed');
  assert.equal(D.runs[0].excerpt.length, 600, 'the excerpt is still the first 600 characters on one line');
  assert.ok(!D.runs[0].excerpt.includes('\n'));
  assert.equal(D.runs[1].answer, null, 'older checks carry no answer');
  // Before the 0.12.0 migration: no answer column. The check is stored as before and the page still loads.
  await q(`ALTER TABLE a_prompt_runs DROP COLUMN answer`);
  const id2 = (await call('POST', '', { text: 'before the migration', engines: ['chatgpt'] })).body.prompt.id;
  const r2 = await call('POST', `?id=${id2}&action=run`);
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.equal(r2.body.results[0].state, 'absent', 'the check is stored');
  const D2 = (await call('GET', `?id=${id2}`)).body;
  assert.deepEqual([D2.runs.length, D2.runs[0].excerpt, D2.runs[0].answer], [1, 'Saved without its whole answer.', null]);
});

// ---------- The formatted answer (0.23.0) ----------
// The shapes are from real answers; every name, address and link in them is made up.
const ref = (index: number, title: string, link: string | null, snippet = '') => ({ index, title, source: 'Google', ...(link ? { link } : {}), snippet });
const para = (snippet: string, more: Record<string, unknown> = {}) => ({ type: 'paragraph', snippet, ...more });

test('the three cloro engines ask for markdown; Google AI Mode and AI Overviews are asked as before', () => {
  for (const e of ENGINES) assert.deepEqual(e.input('a question', 'US'), e.provider === 'cloro' ? { prompt: 'a question', country: 'US', include: { markdown: true } } : { queryParams: { q: 'a question', gl: 'us' } }, e.id);
});

test('a cloro answer keeps its markdown beside the same plain text; an answer without one has none', () => {
  const r = { ...cloro('Gamma Studio\n\nOpen late.', ['https://a.example/']).result, markdown: '## Gamma Studio\r\n\r\n- Open **late**.\n' };
  const a = readAnswer({ success: true, result: r })!;
  assert.equal(a.text, 'Gamma Studio\n\nOpen late.');
  assert.equal(a.md, '## Gamma Studio\n\n- Open **late**.');
  assert.equal(readAnswer(cloro('Plain only.', []))!.md, '');
});

test('blocksToMd: each kind of block, exactly', () => {
  assert.equal(blocksToMd([
    { type: 'heading', snippet: 'Local options' },
    para('Two companies stand out.'),
    { type: 'list', list: [{ title: 'Best for:', snippet: 'Large walls.' }, { title: 'Is it free?:', snippet: 'Sometimes.' }, { title: 'Timeline' }, { snippet: 'Just text.' }, { title: 'Lock the dates', snippet: ', then the crew.' }] },
    { type: 'table', table: [{ cells: ['Provider', 'Fit'] }, { cells: ['Gamma Studio', 'Homes | offices\nand shops'] }, { cells: ['Sample Co'] }] },
    { type: 'code', language: 'js', code: 'const a = 1;\nrun(a);' },
    { type: 'note', snippet: 'Something new.' }
  ], []), [
    '### Local options',
    'Two companies stand out.',
    '- **Best for:** Large walls.\n- **Is it free?** Sometimes.\n- **Timeline**\n- Just text.\n- **Lock the dates**, then the crew.',
    '| Provider | Fit |\n| --- | --- |\n| Gamma Studio | Homes \\| offices and shops |\n| Sample Co |  |',
    '```js\nconst a = 1;\nrun(a);\n```',
    'Something new.'
  ].join('\n\n'));
  for (const v of [null, undefined, 'text', {}, [null, 3, {}, { type: 'list', list: 'x' }, { type: 'table', table: [] }]]) assert.equal(blocksToMd(v, null), '', JSON.stringify(v));
  assert.equal(blocksToMd([{ type: 'code', code: 'a\n```\nb' }], []), '````\na\n```\nb\n````', 'a fence inside the code does not close it');
});

test('blocksToMd: "Shared" and the source cards go from the formatted version only; a real last list stays', () => {
  const refs = [ref(0, 'A Sample Guide to Picking the Right Installer', 'https://guide.example/a'), ref(1, 'Gamma Studio', 'https://www.google.com/searchviewer/1')];
  const cards = { type: 'list', list: [{ snippet: 'Guide SiteA Sample Guide to Picking the Ri...' }, { snippet: 'GoogleGamma Studio12 Sample St, Springfield · A studio' }] };
  const blocks = [{ type: 'heading', snippet: 'Shared' }, para('Ask Gamma Studio.'), cards];
  assert.equal(blocksToMd(blocks, refs), 'Ask Gamma Studio.');
  const text = readAnswer({ text_blocks: blocks, references: refs })!.text;
  assert.match(text, /^Shared\n/); assert.match(text, /GoogleGamma Studio12 Sample St/);
  const last = (list: unknown[]) => blocksToMd([para('Pick one:'), { type: 'list', list }], refs);
  assert.equal(last([{ snippet: 'Gamma Studio is quick.' }, { snippet: 'Any licensed crew.' }]), 'Pick one:\n\n- Gamma Studio is quick.\n- Any licensed crew.', 'one item names a source, the other does not');
  assert.equal(last([{ title: 'Gamma Studio', snippet: 'Gamma Studio is quick.' }]), 'Pick one:\n\n- **Gamma Studio** Gamma Studio is quick.', 'an item with a title is not a card');
  assert.equal(blocksToMd([cards, para('Then more.')], refs).split('\n')[0], '- Guide SiteA Sample Guide to Picking the Ri...', 'only the last block can be the cards');
  assert.equal(blocksToMd([para('Hi.'), { type: 'heading', snippet: 'Shared' }], refs), 'Hi.\n\n### Shared', 'only the first heading');
  assert.equal(blocksToMd([{ type: 'heading', snippet: 'Shared studios' }], refs), '### Shared studios');
});

test('blocksToMd: AI Overview links and reference indexes are citation links, once per address', () => {
  const refs = [ref(1, 'Prices [2026]', 'https://a.example/prices'), ref(2, 'No address', null), ref(3, 'Guide', 'https://b.example/guide_(new)'), ref(4, 'Bad', 'javascript:alert(1)')];
  assert.equal(blocksToMd([
    para('It depends.', { reference_indexes: [1, 2, 3, 4, 9, 1] }),
    { type: 'list', list: [{ title: 'Small:', snippet: 'A little.', link: 'https://b.example/guide_(new)', reference_indexes: [3, 1] }, { snippet: 'More.', link: 'https://c.example/x y' }, { snippet: 'None.', link: 'javascript:alert(1)' }] }
  ], refs), 'It depends. [Prices [2026]](https://a.example/prices) [Guide](https://b.example/guide_(new))\n\n' +
    '- **Small:** A little. [Guide](https://b.example/guide_(new)) [Prices [2026]](https://a.example/prices)\n- More. [c.example](https://c.example/x%20y)\n- None.');
  assert.equal(blocksToMd([para('Odd.', { reference_indexes: [1] })], [ref(1, 'A ] title', 'https://a.example/)')]), 'Odd. [A title](https://a.example/%29)', 'a lone bracket or parenthesis cannot end the link early');
});

test('blocksToMd: an address with no name gets the one matching source\'s name, and only then', () => {
  const p = para('12 Sample St N Suite 4, Springfield | (555) 010-0100');
  const gamma = ref(0, 'Gamma Studio', null, '12 Sample Street N Suite 4, Springfield · A studio'), rival = ref(1, 'Rival Co', null, 'Find us at 12 sample st n, rear door.');
  const other = ref(2, 'Other Co', null, '112 Sample St N, Springfield');
  assert.equal(blocksToMd([p], [other, gamma]), `**Gamma Studio** ${p.snippet}`);
  assert.equal(blocksToMd([p], [rival]), `**Rival Co** ${p.snippet}`, 'anywhere in the snippet');
  assert.equal(blocksToMd([p], [gamma, rival]), p.snippet, 'two matches would be a guess');
  assert.equal(blocksToMd([p], [other]), p.snippet, 'another number is another address');
  const hours = para('24 hours a day, they answer.');
  assert.equal(blocksToMd([hours], [ref(0, 'Gamma Studio', null, 'Open 24 hours a day, 7 days a week')]), hours.snippet, 'a number that starts a sentence is not an address');
});

test('a business whose name Google left out, and the address gave back, is named: the page shows it in the answer', async () => {
  const out = (title: string) => ({ text_blocks: [para('One to call:'), para('12 Sample Street, Springfield. Open late.')], references: [ref(0, title, null, '12 Sample Street, Springfield')] });
  const { q, call } = await setup({ '/google/ai-mode': [done(out('Sample Co')), done(out('Rival Co'))] });
  await call('PUT', '?action=settings', { brands: ['Sample Co'] });
  for (const text of ['best sample service', 'best other service']) {
    const { body } = await call('POST', '', { text, engines: ['ai-mode'] });
    await call('POST', `?id=${body.prompt.id}&action=run`);
  }
  assert.deepEqual(await q(`SELECT named, position('**' in answer_md) > 0 AS bold, position('Co' in answer) > 0 AS plain FROM a_prompt_runs ORDER BY id`),
    [{ named: true, bold: true, plain: false }, { named: false, bold: true, plain: false }]);
});

test('blocksToMd: a phrase repeated back to back is kept once, and the space before a comma or period goes', () => {
  const md = (s: string) => blocksToMd([para(s)], []);
  assert.equal(md('Ask Gamma Studio Works Gamma Studio Works , or Sample Co .'), 'Ask Gamma Studio Works, or Sample Co.');
  assert.equal(md('See (The Sample Guide to Walls The Sample Guide to Walls ).'), 'See (The Sample Guide to Walls ).');
  assert.equal(md('See Gamma Studio WorksGamma Studio Works today.'), 'See Gamma Studio Works today.', 'joined with no space');
  assert.equal(md('In film production, film production, and more.'), 'In film production, film production, and more.', 'a list the writer repeated is not a doubled link');
  assert.equal(md('Sample Co Sample Co wins.'), 'Sample Co Sample Co wins.', 'under 12 characters');
  assert.equal(md('From .5 to .75, or a .NET app'), 'From .5 to .75, or a .NET app', 'a point that starts a word is not a full stop');
  assert.equal(md('Gamma Studio Worksmanship Gamma Studio Works'), 'Gamma Studio Worksmanship Gamma Studio Works', 'whole words only');
});

test('blocksToMd and the table text stay quick on a 40,000 character answer', () => {
  const n = 40_000, time = (f: () => unknown) => { const t = performance.now(); f(); return performance.now() - t; };
  const hard = ['aA'.repeat(n / 2), 'a '.repeat(n / 2), 'ab'.repeat(n / 2), ' '.repeat(n), 'x' + ' '.repeat(n) + 'y', 'word '.repeat(59).concat('end ').repeat(n / 300), '1 '.repeat(n / 2), '12 ' + 'a'.repeat(n), '12 ' + 'ab '.repeat(n / 3), '['.repeat(n), ' ,'.repeat(n / 2), '`'.repeat(n)];
  for (const s of hard) {
    const ms = time(() => { blocksToMd([para(s), { type: 'list', list: [{ title: s, snippet: s }] }, { type: 'table', table: [{ cells: [s] }] }, { type: 'code', code: s }], [ref(0, s, 'https://a.example/', s)]); });
    assert.ok(ms < 1000, `${JSON.stringify(s.slice(0, 12))}: ${Math.round(ms)} ms`);
  }
});

test('a name that is only in a table is found: the plain text has one line per row', () => {
  const a = readAnswer({ ai_overview: { text_blocks: [para('Three to compare:'), { type: 'table', table: [{ cells: ['Provider', 'Rating'] }, { cells: ['Sample Co', '5/5'] }] }], references: [] } })!;
  assert.equal(a.text, 'Three to compare:\nProvider | Rating\nSample Co | 5/5');
  assert.equal(namedIn(a.text, ['Sample Co']), true);
});

test('the formatted answer is stored, cut at a line end, on a database at any release', async () => {
  const line = `- ${'x'.repeat(97)}\n`, long = line.repeat(500);
  const answer = (text: string, markdown: string) => done({ success: true, result: { ...cloro(text, ['https://sample.test/']).result, markdown } });
  const { q, call } = await setup({ '/chatgpt/ask': [answer('First whole answer.', long), answer('Second\nwhole answer.', '**Second**'), answer('Third answer.', '**Third**')] });
  const run = async (text: string) => {
    const id = (await call('POST', '', { text, engines: ['chatgpt'] })).body.prompt.id;
    const r = await call('POST', `?id=${id}&action=run`);
    assert.equal(r.body.results[0].state, 'cited', 'the check is stored');
    const rows = await q(`SELECT to_jsonb(r) AS j FROM a_prompt_runs r WHERE prompt_id = $1`, [id]);
    assert.equal(rows.length, 1, 'once');
    return rows[0]!.j as any;
  };
  const a = await run('migrated');
  assert.equal(a.answer, 'First whole answer.');
  assert.ok(a.answer_md.length <= ANSWER_MD_MAX && a.answer_md.length > ANSWER_MD_MAX - 100, String(a.answer_md.length));
  assert.ok(a.answer_md.endsWith('x') && a.answer_md.split('\n').every((l: string) => l.length === 99), 'no line is cut in two');
  assert.deepEqual([a.picks, a.place], [null, null], 'not read yet');
  // 0.12.0 to 0.22.x: answer and tone, and none of the new columns.
  await q(`ALTER TABLE a_prompt_runs DROP COLUMN answer_md, DROP COLUMN picks, DROP COLUMN place`);
  const b = await run('the release before');
  assert.equal(b.answer, 'Second\nwhole answer.', 'the whole answer is still kept');
  assert.ok(!('answer_md' in b));
  // Before 0.12.0: neither.
  await q(`ALTER TABLE a_prompt_runs DROP COLUMN answer`);
  assert.equal((await run('an old release')).excerpt, 'Third answer.');
});

test('an async run is polled until it completes', async () => {
  const { call, calls } = await setup({ '/chatgpt/ask': [{ ...done(cloro('From the poll.', ['https://sample.test/'])), async: true }] });
  const id = (await call('POST', '', { text: 'async question', engines: ['chatgpt'] })).body.prompt.id;
  const run = await call('POST', `?id=${id}&action=run`);
  assert.deepEqual(run.body.results, [{ engine: 'chatgpt', state: 'cited', error: null }]);
  assert.equal(calls.filter(c => c.endpoint === '/chatgpt/ask').length, 1);
});

test('the monthly cap: nothing runs past it, and a key or wallet problem is not retried', async () => {
  const { call, calls } = await setup({ '/chatgpt/ask': [done(cloro('x', ['https://a.example/']))] }, { ANALYTICS_MONID_MONTHLY_CAP: '0.01' });
  const id = (await call('POST', '', { text: 'capped question', engines: ['chatgpt', 'ai-mode'] })).body.prompt.id;
  const run = await call('POST', `?id=${id}&action=run`);
  // ChatGPT holds 2 x $0.0056 = $0.0112, past the $0.01 cap, so only Google AI Mode ($0.00045 held) runs.
  assert.deepEqual(run.body.results.map((r: any) => r.engine), ['ai-mode']);
  assert.equal(run.body.capped, 1);
  assert.equal(calls.filter(c => c.endpoint === '/chatgpt/ask').length, 0);

  const s2 = await setup({ '/chatgpt/ask': [{ status: 402, body: { error: 'insufficient funds' } }] });
  const id2 = (await s2.call('POST', '', { text: 'empty wallet', engines: ['chatgpt'] })).body.prompt.id;
  const r2 = await s2.call('POST', `?id=${id2}&action=run`);
  assert.match(r2.body.results[0].error, /wallet is empty/);
  assert.equal(s2.calls.length, 1, 'an empty wallet is not retried');

  const s3 = await setup({}, { MONID_API_KEY: '' });
  const id3 = (await s3.call('POST', '', { text: 'no key yet' })).body.prompt.id;
  assert.equal((await s3.call('POST', `?id=${id3}&action=run`)).status, 409);
  assert.equal((await s3.call('GET')).body.configured, false);
});

// The scheduled sweep is the prompts job now: its test is in jobs.test.ts.

test('a deleted prompt keeps its spend, and Settings shows the Monid row', async () => {
  const { env, call } = await setup({ '/chatgpt/ask': [done(cloro('x', ['https://a.example/']))] });
  const id = (await call('POST', '', { text: 'spend question', engines: ['chatgpt'] })).body.prompt.id;
  await call('POST', `?id=${id}&action=run`);
  await call('DELETE', `?id=${id}`);
  assert.equal((await call('GET')).body.spend.month, 0.0056);
  const cookie = (await signIn(env));
  const st = await (await status(new Request(`${SITE}/admin/api/status`, { headers: { cookie } }), env)).json() as any;
  assert.deepEqual([st.monid.configured, st.monid.balance, st.monid.spentMonth, st.monid.cap, st.monid.ok], [true, 2.5, 0.0056, 5, true]);
  assert.match(st.monid.detail, /\$0\.01 of the \$5\.00 monthly cap/);
  const off = await (await status(new Request(`${SITE}/admin/api/status`, { headers: { cookie } }), { ...env, MONID_API_KEY: undefined })).json() as any;
  assert.deepEqual([off.monid.configured, off.monid.ok], [false, false]);
  assert.doesNotMatch(JSON.stringify(st), /monid_test_key/, 'the key never comes back');
});

test('settings: domain, names, country and cadence are checked; before the migration the route says so', async () => {
  const { q, call } = await setup();
  assert.equal((await call('PUT', '?action=settings', { domain: 'https://www.Sample.test/about' })).body.settings.domain, 'sample.test');
  assert.equal((await call('PUT', '?action=settings', { domain: 'not a domain' })).body.field, 'domain');
  assert.equal((await call('PUT', '?action=settings', { country: 'USA' })).body.field, 'country');
  assert.equal((await call('PUT', '?action=settings', { cadence: 'hourly' })).body.field, 'cadence');
  assert.equal((await call('PUT', '?action=settings', { brands: Array(9).fill('a name').map((n, i) => n + i) })).body.field, 'brands');
  const s = (await call('PUT', '?action=settings', { brands: ['Sample Co', ' Sample Co '], cadence: 'daily', domain: '' })).body.settings;
  assert.deepEqual([s.brands, s.cadence, s.domain, s.domainFrom], [['Sample Co'], 'daily', 'sample.test', 'site']);
  await q(`DROP TABLE a_prompts`);
  const r = await call('GET');
  assert.equal(r.status, 503);
  assert.match(r.body.message, /migration/);
});

// ---------- Suggest prompts ----------
// The home page and the key pages it links to come through Monid's Firecrawl, the suggestions from Gemini. All fake.
const homePage = (url: string) => ({ success: true, data: {
  markdown: '# Sample Co\n\nWe repair sample widgets for homes and offices.',
  rawHtml: '<html><head><title>Sample Co</title></head><body><h1>Sample Co</h1></body></html>',
  links: ['https://sample.test/services', 'https://sample.test/about', 'https://sample.test/blog/a-post', 'https://other.example/elsewhere', 'https://sample.test/brochure.pdf'],
  metadata: { sourceURL: url, title: 'Sample Co', statusCode: 200 } } });
const SUGGESTED = ['BUSINESS: Sample widget repair for homes and offices.',
  ...Array.from({ length: 13 }, (_, i) => `PROMPT: Who is the best sample widget repair service, option ${i + 1}?`),
  'PROMPT: Who does sample service', 'PROMPT: Is Sample Co a good widget repair company?'].join('\n');

test('Suggest prompts: the quote first, then one AI answer from the site\'s own pages, tracked ones left out, nothing added', async () => {
  const script: Record<string, Reply[]> = {
    '/scrape': [done(homePage('https://sample.test/'), 1000)],
    '/gemini/ask': [done(cloro(SUGGESTED, []), 4800)]
  };
  const { q, call, calls } = await setup(script);
  await call('POST', '', { text: 'Who does sample service' });
  // The quote, from Monid's listed prices: three page reads and one Gemini answer, retried once at most.
  const L = (await call('GET')).body;
  assert.deepEqual(L.suggest, { cost: 0.0078, most: 0.0126, left: 5, cap: 5, error: null });
  const r = await call('POST', '?action=suggest');
  assert.equal(r.status, 200);
  assert.equal(r.body.suggestions.length, 14, 'thirteen new questions and the branded one; the tracked one is left out');
  assert.equal(r.body.alreadyTracked, 1);
  assert.ok(!r.body.suggestions.some((t: string) => /who does sample service/i.test(t)));
  assert.deepEqual([r.body.understanding, r.body.pages, r.body.cost, r.body.room], ['Sample widget repair for homes and offices.', 3, 0.0078, 49]);
  // Read: the home page, then the two key pages it links to on its own site. Not the blog post, the PDF or another site.
  assert.deepEqual(calls.filter(c => c.endpoint === '/scrape').map(c => (c.input as any).url), ['https://sample.test/', 'https://sample.test/about', 'https://sample.test/services']);
  const asked = calls.find(c => c.endpoint === '/gemini/ask')!;
  assert.match(String((asked.input as any).prompt), /write 15 questions/);
  assert.equal((String((asked.input as any).prompt).match(/^URL: /gm) || []).length, 3, 'the key pages are in the context');
  assert.match(String((asked.input as any).prompt), /and some of the pages it links to/);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_prompts WHERE deleted_at IS NULL`))[0]!.n), 1, 'nothing is added until someone picks');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_prompt_runs`))[0]!.n), 0, 'and nothing is checked');
  assert.equal(Number((await q(`SELECT micro FROM a_spend WHERE provider = 'monid'`))[0]!.micro), 7800, 'on the shared Monid ledger');
  assert.equal((await call('GET')).body.suggest.left, 4.9922, 'the cap left goes down by what it cost');
});

test('Suggest prompts says plainly why it cannot run: no key, the cap, an unreadable home page', async () => {
  const none = await setup({}, { MONID_API_KEY: '' });
  assert.match((await none.call('GET')).body.suggest.error, /Add MONID_API_KEY/);
  const r1 = await none.call('POST', '?action=suggest');
  assert.deepEqual([r1.status, /MONID_API_KEY/.test(r1.body.message)], [409, true]);

  const capped = await setup({ '/scrape': [done(homePage('https://sample.test/'), 1000)] }, { ANALYTICS_MONID_MONTHLY_CAP: '0.01' });
  assert.match((await capped.call('GET')).body.suggest.error, /limit of \$0\.01 is reached/);
  const r2 = await capped.call('POST', '?action=suggest');
  assert.equal(r2.status, 409);
  assert.equal(capped.calls.length, 0, 'nothing ran: the most it could cost is past the cap');

  // A Preview with no site domain would read its own address: refused before anything is paid, saying where to set it.
  const blank = await setup({ '/scrape': [done(homePage('https://sample.test/'), 1000)] }, { site: undefined });
  assert.match((await blank.call('GET')).body.suggest.error, /Your site is still sample\.test, the address this dashboard was opened on/);
  const r3 = await blank.call('POST', '?action=suggest');
  assert.equal(r3.status, 409);
  assert.match(r3.body.message, /Set Your site to the domain you track in Settings, Connections\./);
  assert.equal(blank.calls.length, 0, 'nothing was read or asked');
  assert.equal((await blank.call('POST', '?id=pabcdefg&action=suggest')).status, 400);

  // A home page that cannot be read says so, and no AI answer is paid for without a page.
  const down = await setup({ '/scrape': [done(null, 0, 500)] });
  const r4 = await down.call('POST', '?action=suggest');
  assert.equal(r4.status, 502);
  assert.match(r4.body.message, /The home page could not be read/);
  assert.equal(down.calls.filter(c => c.endpoint === '/gemini/ask').length, 0);
});

test('a paid crawl or audit of Your site waits until it is set: never the preview address the dashboard was opened on', async () => {
  const { siteNotSet, readSettings } = await import('../server/prompts.ts');
  const { createAudit } = await import('../server/audit.ts');
  const { q, env } = await setup({}, { site: undefined });
  const req = new Request('https://my-branch-abc123.vercel.app/admin/api/ai/audit');
  const s = await readSettings(q, env, req);
  assert.deepEqual([s.domain, s.domainFrom], ['my-branch-abc123.vercel.app', 'host']);
  assert.match(siteNotSet(s, 'crawled')!, /^Your site is still my-branch-abc123\.vercel\.app, the address this dashboard was opened on, so nothing was crawled\./);
  const a = await createAudit(q, env, req, { domain: 'my-branch-abc123.vercel.app', by: 'person@sample.test' });
  assert.deepEqual([a.ok, !a.ok && a.status], [false, 400]);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_audits`))[0]!.n), 0, 'nothing queued');
  // The weekly health crawl refuses the same way, before any Monid run.
  await import('../server/health.ts');
  const { runJobNow } = await import('../server/jobs.ts');
  const h = await runJobNow(q, env, req, 'health');
  assert.match(String(h.error), /so nothing was crawled\. Set Your site/);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_spend WHERE provider = 'monid'`))[0]!.n), 0, 'nothing spent');
  // A saved domain is Your site: then nothing is refused.
  await q(`UPDATE a_prompt_settings SET domain = 'sample.test' WHERE id = 1`);
  assert.equal(siteNotSet(await readSettings(q, env, req), 'crawled'), null);
});
