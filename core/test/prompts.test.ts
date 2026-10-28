import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citedAt, namedIn, readAnswer } from '../server/monid.ts';
import { prompts, SWEEP_CHECKS } from '../server/prompts.ts';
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
    { id: undefined, text: 'best sample service near me', topic: 'Local', engines: ['chatgpt', 'perplexity', 'ai-mode'], active: true, createdBy: 'person@sample.test', createdAt: undefined });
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

test('Run now: cited, named and not found per engine; a 503 inside COMPLETED is no answer and is left out of the shares', async () => {
  const script = {
    '/chatgpt/ask': [done(cloro('Sample Co is a fine pick.', ['https://rival.example/', 'https://sample.test/services']))],
    // Perplexity times out once (504, not billed), then answers on the retry.
    '/perplexity/ask': [done(null, 0, 504), done(cloro('Rival Co leads here.', ['https://rival.example/', 'https://other.example/']), 4800)],
    '/google/ai-mode': [completed503]
  };
  const { q, call, calls } = await setup(script);
  await call('PUT', '?action=settings', { brands: 'Sample Co, SampleCo', country: 'ca' });
  const id = (await call('POST', '', { text: 'who does sample service' })).body.prompt.id;
  const run = await call('POST', `?id=${id}&action=run`);
  assert.equal(run.status, 200);
  const states = Object.fromEntries(run.body.results.map((r: any) => [r.engine, r.state]));
  assert.deepEqual(states, { chatgpt: 'cited', perplexity: 'absent', 'ai-mode': 'none' });
  assert.equal(calls.filter(c => c.endpoint === '/google/ai-mode').length, 3, 'Google AI Mode gets 3 tries');
  assert.equal(calls.filter(c => c.endpoint === '/perplexity/ask').length, 2, 'the others get 1 retry');
  assert.ok(calls.every(c => (c.input as any).country === 'CA'), 'every call asks from the set country');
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
  assert.deepEqual(rows.map(r => [r.engine, r.ok, r.cited, r.named, r.attempts]), [['ai-mode', false, null, null, 3], ['chatgpt', true, true, true, 1], ['perplexity', true, false, false, 2]]);
});

test('an async run is polled until it completes', async () => {
  const { call, calls } = await setup({ '/chatgpt/ask': [{ ...done(cloro('From the poll.', ['https://sample.test/'])), async: true }] });
  const id = (await call('POST', '', { text: 'async question', engines: ['chatgpt'] })).body.prompt.id;
  const run = await call('POST', `?id=${id}&action=run`);
  assert.deepEqual(run.body.results, [{ engine: 'chatgpt', state: 'cited', error: null }]);
  assert.equal(calls.length, 1);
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

test('the scheduled sweep: cron secret, batch size, cadence, retrying failures, and one sweep at a time', async () => {
  const script = { '/chatgpt/ask': [done(cloro('a', ['https://sample.test/']))], '/perplexity/ask': [done(cloro('b', ['https://b.example/']), 4800)], '/google/ai-mode': [completed503] };
  const { q, env, call, calls, clock } = await setup(script);
  for (let i = 0; i < 6; i++) await call('POST', '', { text: `question number ${i}` });
  const tick = async (auth = 'Bearer cron-secret-value') => {
    const res = await prompts(new Request(`${SITE}/admin/api/prompts`, { headers: { authorization: auth } }), env);
    return { status: res.status, body: await res.json() as any };
  };
  assert.equal((await tick('Bearer wrong')).status, 401);
  const first = await tick();
  assert.deepEqual([first.body.ran, first.body.more], [SWEEP_CHECKS, true], '6 prompts x 3 engines is more than one batch');
  const second = await tick();
  assert.deepEqual([second.body.ran, second.body.more], [6, false]);
  assert.equal((await tick()).body.ran, 0, 'nothing is due right after');
  clock.now = new Date(NOW.getTime() + 21 * 3_600_000);
  assert.equal((await tick()).body.ran, 6, 'after 20 hours only the failed Google AI Mode checks are tried again');
  clock.now = new Date(NOW.getTime() + 7 * 86_400_000);
  assert.equal((await tick()).body.ran, SWEEP_CHECKS, 'a week later every pair is due again');
  await q(`UPDATE a_prompt_settings SET sweep_until = $1::timestamptz`, [new Date(clock.now.getTime() + 60_000).toISOString()]);
  assert.match((await tick()).body.message, /already running/);
  const n = calls.length;
  // The session has expired by now (the clock moved a week), so the pause goes straight to the table.
  await q(`UPDATE a_prompts SET active = false WHERE id = (SELECT id FROM a_prompts ORDER BY id LIMIT 1)`);
  await q(`UPDATE a_prompt_settings SET sweep_until = NULL`);
  clock.now = new Date(NOW.getTime() + 15 * 86_400_000);
  const after = await tick();
  assert.ok(calls.length > n && after.body.ran <= SWEEP_CHECKS);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_prompt_runs r JOIN a_prompts p ON p.id = r.prompt_id WHERE NOT p.active AND r.checked_at > $1::timestamptz`, [new Date(NOW.getTime() + 8 * 86_400_000).toISOString()]))[0]!.n, 0, 'a paused prompt is not checked');
  const noSecret = makeEnv(q, { ...env, CRON_SECRET: undefined });
  assert.equal((await prompts(new Request(`${SITE}/admin/api/prompts`, { headers: { authorization: 'Bearer ' } }), noSecret)).status, 401, 'no CRON_SECRET means no sweep');
});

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
