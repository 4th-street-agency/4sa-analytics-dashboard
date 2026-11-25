import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answers, competitorsIn, divergence, naturalQuestion, promptIdeas, tone, type Competitor } from '../server/answers.ts';
import { prompts } from '../server/prompts.ts';
import { removeKeywords } from '../server/removed.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

const src = (domain: string) => ({ domain, url: `https://${domain}/page`, title: 'A page' });
const RIVAL: Competitor = { domain: 'rival.example', name: 'Rival Studio', aliases: ['RivalCo'] };

async function addPrompt(q: Query, id: string, text: string, engines = ['chatgpt', 'gemini', 'ai-mode'], active = true) {
  await q(`INSERT INTO a_prompts (id, text, engines, active, created_by) VALUES ($1, $2, $3::text[], $4, 'person@sample.test')`, [id, text, engines, active]);
}
let at = 0;
async function addRun(q: Query, promptId: string, engine: string, o: { ok?: boolean; cited?: boolean | null; excerpt?: string; sources?: unknown[]; brands?: string[]; days?: number } = {}) {
  const ok = o.ok ?? true;
  await q(
    `INSERT INTO a_prompt_runs (prompt_id, engine, checked_at, ok, error, cited, named, sources, brands, excerpt, cost_micro)
     VALUES ($1, $2, $3::timestamptz, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, 0)`,
    [promptId, engine, new Date(Date.UTC(2026, 9, 20, 12) - (o.days ?? 0) * 86400000 + (at++) * 1000).toISOString(), ok, ok ? null : 'No answer.',
      ok ? (o.cited ?? false) : null, ok ? false : null, ok ? JSON.stringify(o.sources ?? []) : null, ok ? JSON.stringify(o.brands ?? []) : null, ok ? (o.excerpt ?? 'An answer.') : null]
  );
}

test('a competitor named in the text but not cited counts as named only, and the other way round', () => {
  const comps: Competitor[] = [RIVAL, { domain: 'other.example', name: 'Other Works', aliases: [] }, { domain: 'acme.example', name: 'Acme', aliases: [] }];
  const hits = competitorsIn('Rival Studio is a good pick. Acmeville also works.', [src('other.example'), src('blog.rival.example'), src('unrelated.example')], comps);
  assert.deepEqual(hits, [{ domain: 'rival.example', named: true, cited: true }, { domain: 'other.example', named: false, cited: true }],
    'named and cited are separate; Acmeville is not Acme (whole words); the rest are left out');
  assert.deepEqual(competitorsIn('Rival Studio only.', [src('x.example')], [RIVAL]), [{ domain: 'rival.example', named: true, cited: false }], 'named only');
  assert.deepEqual(competitorsIn('Try RIVALCO today', [], [RIVAL]), [{ domain: 'rival.example', named: true, cited: false }], 'an alias counts, in any case');
  assert.deepEqual(competitorsIn('Nothing here.', [src('notrival.example')], [RIVAL]), [], 'a domain that only ends the same way is not cited');
  assert.deepEqual(competitorsIn('Rival Studio', [], []), [], 'no competitors, no hits');
});

test('divergence lists a prompt cited by ChatGPT and not by Gemini, and ignores a failed answer', async () => {
  const { q } = await newDb();
  await addPrompt(q, 'pdiv1aaaaaa', 'Who makes the best sample widgets');
  await addRun(q, 'pdiv1aaaaaa', 'chatgpt', { cited: true });
  await addRun(q, 'pdiv1aaaaaa', 'gemini', { cited: false });
  await addRun(q, 'pdiv1aaaaaa', 'ai-mode', { ok: false });            // no answer: neither cited nor not cited
  // Everyone cites: not a disagreement. A failed latest check does not turn an ok answer into a miss.
  await addPrompt(q, 'pdiv2aaaaaa', 'Where to buy sample widgets');
  await addRun(q, 'pdiv2aaaaaa', 'chatgpt', { cited: true, days: 1 });
  await addRun(q, 'pdiv2aaaaaa', 'gemini', { cited: true });
  await addRun(q, 'pdiv2aaaaaa', 'gemini', { ok: false });
  // Only the latest ok answer counts: Gemini cited last week and does not now.
  await addPrompt(q, 'pdiv3aaaaaa', 'Sample widget repair near me', ['chatgpt', 'gemini']);
  await addRun(q, 'pdiv3aaaaaa', 'chatgpt', { cited: true });
  await addRun(q, 'pdiv3aaaaaa', 'gemini', { cited: true, days: 7 });
  await addRun(q, 'pdiv3aaaaaa', 'gemini', { cited: false });
  // One engine only, and a paused prompt: nothing to compare.
  await addPrompt(q, 'pdiv4aaaaaa', 'Single engine question', ['chatgpt']);
  await addRun(q, 'pdiv4aaaaaa', 'chatgpt', { cited: true });
  await addPrompt(q, 'pdiv5aaaaaa', 'Paused question', ['chatgpt', 'gemini'], false);
  await addRun(q, 'pdiv5aaaaaa', 'chatgpt', { cited: true });
  await addRun(q, 'pdiv5aaaaaa', 'gemini', { cited: false });
  assert.deepEqual(await divergence(q), [
    { promptId: 'pdiv1aaaaaa', cited: ['chatgpt'], notCited: ['gemini'] },
    { promptId: 'pdiv3aaaaaa', cited: ['chatgpt'], notCited: ['gemini'] }
  ]);
});

test('prompt ideas come from question-shaped queries with impressions, plus open keyword targets, with no AI call', async () => {
  const { q } = await newDb();
  let calls = 0;
  const env = makeEnv(q, { fetch: (async () => { calls++; return new Response('{}'); }) as typeof fetch });
  const row = (query: string, impressions: number, day = '2026-10-10') =>
    q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES ($1::date, $2, '/p', 'DESKTOP', 0, $3, 0, 9)`, [day, query, impressions]);
  await row('how much does a sample widget cost', 120);
  await row('how much does a sample widget cost', 30, '2026-10-11');
  await row('what is the best sample widget', 40);
  await row('sample widget near me', 900);                      // not a question
  await row('who makes sample widgets', 0);                      // no impressions
  await row('why is my sample co widget loud', 80);             // names the brand ("Sample Co")
  await row('how old is the oldest widget', 500, '2025-01-01');  // outside the 90 days
  await row('where to buy tracked widgets', 60);                // already tracked below
  await addPrompt(q, 'pidea1aaaaa', 'Where to buy tracked widgets?');
  await q(`INSERT INTO a_keyword_targets (keyword, action, impressions, status) VALUES ('widget installation', 'write', 70, 'open'), ('widget rust', 'improve', 90, 'rejected'), ('how to oil a widget', 'write', 50, 'open')`, []);
  assert.deepEqual(await promptIdeas(q, env), [
    'How much does a sample widget cost?',
    'What is the best sample widget?',
    'Who offers the best widget installation?',
    'How to oil a widget?'
  ], 'questions by impressions, then open keyword targets; none tracked, rejected, empty or naming the brand');
  assert.equal(calls, 0, 'no AI call');
});

test('prompt ideas leave out removed and operator queries and still fill to their limit', async () => {
  const { q } = await newDb(), env = makeEnv(q);
  // 502 queries: the two biggest are a removed one and an operator one, and the one question is the 502nd by impressions.
  await q(`INSERT INTO a_gsc_rows SELECT '2026-10-10'::date, 'widget ' || n, '/p', 'DESKTOP', 0, 1000 - n, 0, 9 FROM generate_series(1, 499) n`, []);
  for (const [query, n] of [['how do i remove a widget', 5000], ['how to oil a widget site:other.test', 4000], ['who oils widgets', 10]] as const)
    await q(`INSERT INTO a_gsc_rows VALUES ('2026-10-10', $1::text, '/p', 'DESKTOP', 0, $2::int, 0, 9)`, [query, n]);
  // 101 open targets the same way: an operator one first, then ones that name the brand, and the one worth asking about last.
  await q(`INSERT INTO a_keyword_targets (keyword, action, impressions) SELECT 'sample co widget ' || n, 'write', 500 - n FROM generate_series(1, 99) n`, []);
  await q(`INSERT INTO a_keyword_targets (keyword, action, impressions) VALUES ('what is inurl:widget', 'write', 900), ('what is a widget', 'write', 1)`, []);
  assert.deepEqual((await promptIdeas(q, env)).slice(0, 2), ['How do i remove a widget?', 'What is a widget?']);
  await removeKeywords(q, env, ['how do i remove a widget']);
  const ideas = await promptIdeas(q, env);
  assert.equal(ideas[0], 'Who oils widgets?', 'the 502nd query has a place among the 500 now');
  assert.ok(ideas.includes('What is a widget?'));
  assert.ok(!ideas.some(i => /remove a widget|site:|inurl:/i.test(i)), ideas.join(' '));
});

test('a keyword becomes a natural question, with a place put last and near-duplicates dropped', async () => {
  const cases: Array<[string, string]> = [
    ['neon sign', 'Who are the best neon sign companies?'],
    ['denver neon sign', 'Who are the best neon sign companies in Denver?'],
    ['neon sign installers in denver', 'Who are the best neon sign installers in Denver?'],
    ['best neon sign installers', 'Who are the best neon sign installers?'],
    ['widget installation', 'Who offers the best widget installation?'],
    ['dentist near me', 'Who are the best dentist companies near me?'],
    ['wedding photographer', 'Who are the best wedding photographer companies?'],
    ['led display cost', 'How much does led display cost?'],
    ['ohio roofing contractor', 'Who is the best roofing contractor in Ohio?']
  ];
  for (const [k, want] of cases) assert.equal(naturalQuestion(k), want, k);
  const { q } = await newDb();
  const env = makeEnv(q, { fetch: (async () => new Response('{}')) as typeof fetch });
  await q(`INSERT INTO a_keyword_targets (keyword, action, impressions, status) VALUES ('neon sign', 'write', 90, 'open'), ('neonsigns', 'write', 80, 'open'), ('neon signs', 'write', 70, 'open'), ('denver neon sign', 'write', 60, 'open'), ('best neon signs', 'write', 50, 'open')`, []);
  assert.deepEqual(await promptIdeas(q, env), [
    'Who are the best neon sign companies?',
    'Who are the best neon sign companies in Denver?'
  ], 'neon sign, neon signs and neonsigns are one idea; a place keeps its own');
});

test('tone is null without a key, and reads the answer through the site\'s own key with one', async () => {
  const { q } = await newDb();
  const calls: Array<{ url: string; key: string | null }> = [];
  const f = ((reply: unknown, status = 200) => (async (url: string, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    calls.push({ url: String(url), key: h.get('authorization') || h.get('x-goog-api-key') });
    return new Response(JSON.stringify(reply), { status });
  }) as unknown as typeof fetch);
  const none = makeEnv(q, { fetch: f({}) });
  assert.equal(await tone(none, 'A lovely answer about Sample Co.'), null, 'no key: Not checked');
  assert.equal(calls.length, 0, 'and no call');
  const openai = makeEnv(q, { OPENAI_API_KEY: 'sk-test-openai', GEMINI_API_KEY: 'gm-test', fetch: f({ choices: [{ message: { content: '```json\n{"tone": "positive"}\n```' } }] }) });
  assert.equal(await tone(openai, 'Sample Co is excellent and trusted.', 'Sample Co'), 'positive');
  assert.deepEqual(calls.map(c => [new URL(c.url).hostname, c.key]), [['api.openai.com', 'Bearer sk-test-openai']], 'OpenAI first');
  assert.equal(await tone(openai, 'Sample Co is excellent and trusted.', 'Sample Co'), 'positive');
  assert.equal(calls.length, 1, 'the same answer is read once');
  const gemini = makeEnv(q, { GEMINI_API_KEY: 'gm-test', fetch: f({ candidates: [{ content: { parts: [{ text: '{"tone":"negative"}' }] } }] }) });
  assert.equal(await tone(gemini, 'Avoid Sample Co, say reviewers.', 'Sample Co'), 'negative');
  assert.equal(new URL(calls[1]!.url).hostname, 'generativelanguage.googleapis.com');
  assert.equal(await tone(makeEnv(q, { OPENAI_API_KEY: 'sk-test-openai', fetch: f({ error: 'quota' }, 429) }), 'Some other answer text.'), null, 'a failed call is Not checked, never neutral');
  assert.equal(await tone(makeEnv(q, { OPENAI_API_KEY: 'sk-test-openai', fetch: f({ choices: [{ message: { content: 'I cannot say.' } }] }) }), 'Yet another answer text.'), null, 'an unreadable reply is Not checked');
});

test('the prompts list and detail carry the tracked competitors and the stored tone, and reading never makes an AI call', async () => {
  const { q } = await newDb();
  let calls = 0;
  const env = makeEnv(q, { OPENAI_API_KEY: 'sk-test-openai', fetch: (async () => { calls++; return new Response(JSON.stringify({ choices: [{ message: { content: '{"tone":"positive"}' } }] })); }) as typeof fetch });
  const cookie = await signIn(env);
  const get = async (query = '') => (await prompts(new Request(`${SITE}/admin/api/prompts${query}`, { headers: { cookie } }), env)).json() as Promise<any>;
  await q(`INSERT INTO a_competitors (domain, name, aliases, added_by) VALUES ('rival.example', 'Rival Studio', '{RivalCo}', 'person@sample.test'), ('quiet.example', 'Quiet Co', '{}', 'person@sample.test')`, []);
  await addPrompt(q, 'pcomp1aaaaa', 'Who makes the best sample widgets');
  await addRun(q, 'pcomp1aaaaa', 'chatgpt', { cited: true, excerpt: 'Rival Studio and Sample Co both do this.', sources: [src('sample.test')] });
  await addRun(q, 'pcomp1aaaaa', 'gemini', { cited: false, excerpt: 'Ten widget makers.', sources: [src('www.rival.example')] });
  await addRun(q, 'pcomp1aaaaa', 'ai-mode', { ok: false });
  let list = await get();
  assert.equal(list.trackedCompetitors, 2);
  assert.deepEqual(list.prompts[0].competitors, [{ domain: 'rival.example', named: true, cited: true }], 'merged over engines; the failed one adds nothing; Quiet Co is not in any answer');
  assert.equal(list.prompts[0].latest.chatgpt.tone, null, 'a list never makes an AI call, so a tone not read yet is null');
  const d = await get('?id=pcomp1aaaaa');
  const by = Object.fromEntries(d.runs.map((r: any) => [r.engine, r]));
  assert.equal(by.chatgpt.tone, null, 'opening a prompt never waits on an AI call: a tone no check has read yet is Not checked');
  assert.equal(calls, 0, 'no AI call on either read');
  assert.deepEqual(by.chatgpt.competitors, [{ domain: 'rival.example', named: true, cited: false }]);
  assert.deepEqual(by.gemini.competitors, [{ domain: 'rival.example', named: false, cited: true }]);
  assert.deepEqual([by['ai-mode'].competitors, by['ai-mode'].tone], [[], null], 'no answer: no competitors, no tone');
  // A tone a check stored shows in the list and the detail.
  await q(`UPDATE a_prompt_runs SET tone = 'positive' WHERE engine = 'chatgpt'`);
  list = await get();
  assert.equal(list.prompts[0].latest.chatgpt.tone, 'positive', 'a stored tone shows in the list');
  const d2 = await get('?id=pcomp1aaaaa');
  assert.deepEqual(d2.runs.map((r: any) => [r.engine, r.tone]).sort(), [['ai-mode', null], ['chatgpt', 'positive'], ['gemini', null]]);
  assert.equal(calls, 0);
});

test('tone is read right after Run now and stored on the answer\'s row; later reads use it with no AI call and no key', async () => {
  const { q } = await newDb();
  let toneCalls = 0;
  const answer = { runId: 'rt1', status: 'COMPLETED', providerResponse: { httpStatus: 200 }, billing: { reportedCost: { value: 5600, unit: 'MICRO_DOLLAR' } },
    output: { success: true, result: { text: 'Stored tone check: reviewers warn about Sample Co delays.', sources: [{ position: 1, url: 'https://a.example/', label: 'A', footnote: false }] } } };
  // The engine answers through Monid; the tone comes from the site's own OpenAI key, the override, which wins.
  const env = makeEnv(q, { MONID_API_KEY: 'monid_test_key', OPENAI_API_KEY: 'sk-test-openai', sleep: async () => {}, fetch: (async (url: string | URL | Request) => {
    if (String(url).startsWith('https://api.openai.com/')) { toneCalls++; return new Response(JSON.stringify({ choices: [{ message: { content: '{"tone":"negative"}' } }] })); }
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch });
  const cookie = await signIn(env);
  const call = async (e: Env, method: string, query = '') => (await prompts(new Request(`${SITE}/admin/api/prompts${query}`, { method, headers: { cookie, origin: SITE } }), e)).json() as Promise<any>;
  await addPrompt(q, 'ptone1aaaaa', 'Who repairs sample widgets', ['chatgpt']);
  const run = await call(env, 'POST', '?id=ptone1aaaaa&action=run');
  assert.deepEqual(run.results.map((r: any) => r.engine), ['chatgpt']);
  assert.equal(toneCalls, 1, 'one tone read, right after the check');
  const stored = await q(`SELECT tone FROM a_prompt_runs WHERE prompt_id = 'ptone1aaaaa'`);
  assert.deepEqual(stored.map(r => r.tone), ['negative'], 'kept on the row');
  const d = await call(env, 'GET', '?id=ptone1aaaaa');
  assert.equal(d.runs[0].tone, 'negative');
  // Another instance with no key and an empty cache still sees it: a tone written straight to a row reads back.
  await addRun(q, 'ptone1aaaaa', 'chatgpt', { cited: true, excerpt: 'An older answer nobody has read the tone of.' });
  await q(`UPDATE a_prompt_runs SET tone = 'positive' WHERE excerpt = 'An older answer nobody has read the tone of.'`);
  const noKey = makeEnv(q, { fetch: (async () => { toneCalls++; return new Response('{}'); }) as typeof fetch });
  const list = await call(noKey, 'GET');
  assert.equal(list.prompts[0].latest.chatgpt.tone, 'negative', 'the list reads the stored tone of the latest answer');
  const d2 = await call(noKey, 'GET', '?id=ptone1aaaaa');
  assert.deepEqual(d2.runs.map((r: any) => r.tone), ['negative', 'positive'], 'every run shows its stored tone');
  assert.equal(toneCalls, 1, 'no further AI call');
});

test('GET ai/answers: divergence and ideas views, signed in only, nothing else', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const cookie = await signIn(env);
  await addPrompt(q, 'pans1aaaaaa', 'Who makes the best sample widgets');
  await addRun(q, 'pans1aaaaaa', 'chatgpt', { cited: true });
  await addRun(q, 'pans1aaaaaa', 'gemini', { cited: false });
  const call = async (query: string, init: RequestInit = {}, cookieValue: string | null = cookie) => {
    const res = await answers(new Request(`${SITE}/admin/api/ai/answers${query}`, { ...init, headers: { ...(cookieValue ? { cookie: cookieValue } : {}), ...(init.headers || {}) } }), env);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  assert.equal((await call('?view=divergence', {}, null)).status, 401);
  assert.deepEqual((await call('?view=divergence')).body, { ok: true, view: 'divergence', divergence: [{ promptId: 'pans1aaaaaa', text: 'Who makes the best sample widgets', cited: ['chatgpt'], notCited: ['gemini'] }] });
  assert.deepEqual((await call('?view=ideas')).body, { ok: true, view: 'ideas', ideas: [] });
  assert.equal((await call('')).status, 400);
  assert.equal((await call('?view=other')).status, 400);
  const post = await answers(new Request(`${SITE}/admin/api/ai/answers?view=ideas`, { method: 'POST', headers: { cookie } }), env);
  assert.equal(post.status, 405);
});
