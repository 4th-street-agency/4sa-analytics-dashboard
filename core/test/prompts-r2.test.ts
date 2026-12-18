import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveEngines, scoreOf } from '../server/prompts.ts';
import { runJobNow } from '../server/jobs.ts';
import { placeIn, pointsOf } from '../server/answers.ts';
import { NOW, SITE } from './helpers.ts';
import { addPrompt, addRun, DEFAULT_SCRIPT, setup } from './r2-helpers.ts';

// ---------- S1 ----------
test('cadence off is saved and the sweep checks nothing', async () => {
  const { q, env, call, calls } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'who does sample service');
  const r = await call('PUT', '?action=settings', { cadence: 'off' });
  assert.equal(r.status, 200);
  assert.equal(r.body.settings.cadence, 'off');
  const ran = await runJobNow(q, env, new Request(`${SITE}/admin/api/cron`), 'prompts');
  assert.match(String(ran.note), /off/i);
  assert.equal(calls.length, 0, 'no Monid call');
  assert.equal((await call('PUT', '?action=settings', { cadence: 'hourly' })).status, 400);
});

test('cadence off before the migration answers with what to do', async () => {
  const { q, call } = await setup();
  await q(`ALTER TABLE a_prompt_settings DROP CONSTRAINT a_prompt_settings_cadence_check, ADD CONSTRAINT a_prompt_settings_cadence_check CHECK (cadence IN ('weekly', 'daily'))`);
  const r = await call('PUT', '?action=settings', { cadence: 'off' });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /Run the database migration to turn checks off\./);
});

test('liveEngines maps perplexity to gemini, drops unknown ids, keeps menu order, deduplicates', () => {
  assert.deepEqual(liveEngines(['perplexity', 'chatgpt', 'gemini', 'bard']), ['chatgpt', 'gemini']);
  assert.deepEqual(liveEngines(['ai-mode', 'perplexity']), ['gemini', 'ai-mode']);
});

test('a prompt that lists perplexity reads and is checked as gemini', async () => {
  const { q, env, call, calls } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'who does sample service', { engines: ['chatgpt', 'perplexity'] });
  const L = (await call('GET')).body;
  assert.deepEqual(L.prompts[0].engines, ['chatgpt', 'gemini']);
  await runJobNow(q, env, new Request(`${SITE}/admin/api/cron`), 'prompts');
  assert.equal(calls.filter(c => c.endpoint === '/gemini/ask').length, 1);
  assert.equal(calls.filter(c => String(c.endpoint).includes('perplexity')).length, 0);
});

test('engine health from the latest runs', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question', { engines: ['chatgpt', 'ai-mode'] });
  await addPrompt(q, 'pb1b2c3d4e', 'second question', { engines: ['chatgpt', 'ai-mode'] });
  for (const id of ['pa1b2c3d4e', 'pb1b2c3d4e']) {
    await addRun(q, id, 'chatgpt', '2026-10-20T13:00:00Z');
    await addRun(q, id, 'ai-mode', '2026-10-19T13:00:00Z', { ok: false, error: '503 from Google' });
    await addRun(q, id, 'ai-mode', '2026-10-20T13:00:00Z', { ok: false, error: '503 from Google' });
  }
  const E = Object.fromEntries((await call('GET')).body.engines.map((e: any) => [e.id, e]));
  assert.deepEqual([E.chatgpt.on, E.chatgpt.health.state, E.chatgpt.health.answered, E.chatgpt.health.of], [true, 'ok', 2, 2]);
  assert.deepEqual([E['ai-mode'].health.state, E['ai-mode'].health.answered, E['ai-mode'].health.of, E['ai-mode'].health.lastError], ['failing', 0, 2, '503 from Google']);
  assert.equal(E['ai-mode'].health.lastAt, '2026-10-20T13:00:00.000Z');
  assert.deepEqual([E.copilot.on, E.copilot.health.state, E.copilot.health.of], [false, 'new', 0]);
  assert.equal(E.gemini.on, false, 'on only when an active prompt lists it');
});

// ---------- S2 ----------
test('pointsOf: first place or a link 1, second and third 0.75, any other mention 0.5, neither 0, no answer left out', () => {
  const of = (o: Partial<Parameters<typeof pointsOf>[0]>) => pointsOf({ ok: true, cited: false, named: true, place: null, ...o });
  assert.equal(of({ place: 1 }), 1);
  assert.equal(of({ cited: true }), 1);
  assert.equal(of({ cited: true, named: false }), 1);
  assert.equal(of({ cited: true, place: 3 }), 1, 'the highest row that applies');
  assert.deepEqual([of({ place: 2 }), of({ place: 3 }), of({ place: 4 }), of({})], [0.75, 0.75, 0.5, 0.5]);
  assert.equal(of({ named: false }), 0);
  assert.equal(of({ named: null }), 0);
  assert.equal(pointsOf({ ok: false, cited: null, named: null, place: null }), null);
});

test('scoreOf: the mean of the points times 100; an answer with none is left out', () => {
  assert.equal(scoreOf([1, 0.5, null]), 75);
  assert.equal(scoreOf([1, 0.75, 0.5, 0]), 56);
  assert.equal(scoreOf([0, 0]), 0);
  assert.equal(scoreOf([null]), null);
  assert.equal(scoreOf([]), null);
});

test('placeIn finds the first place as whole words, multi word places first', () => {
  assert.equal(placeIn('Who offers the best video wall installation columbus?'), 'Columbus');
  assert.equal(placeIn('best led screens toledo oh?'), 'Toledo');
  assert.equal(placeIn('Who offers the best video walls?'), null);
  assert.equal(placeIn('best installer in new york city'), 'New York');
});

test('prompt and topic scores', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question', { topic: 'T1' });
  await addPrompt(q, 'pb1b2c3d4e', 'second question', { topic: 'T1' });
  await addRun(q, 'pa1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z', { cited: true, position: 2, sources: [{ domain: 'sample.test', url: 'https://sample.test/services?x=1', title: 'S' }] });
  await addRun(q, 'pa1b2c3d4e', 'gemini', '2026-10-20T13:00:00Z', { named: true });
  await addRun(q, 'pa1b2c3d4e', 'ai-mode', '2026-10-20T13:00:00Z', { ok: false });
  for (const e of ['chatgpt', 'gemini', 'ai-mode']) await addRun(q, 'pb1b2c3d4e', e, '2026-10-20T13:00:00Z');
  const L = (await call('GET')).body;
  const A = L.prompts.find((p: any) => p.id === 'pa1b2c3d4e'), B = L.prompts.find((p: any) => p.id === 'pb1b2c3d4e');
  assert.deepEqual([A.score, A.best, A.bestPosition], [75, 'cited', 2]);
  assert.deepEqual([B.score, B.best], [0, 'absent']);
  assert.deepEqual(L.topics[0], { topic: 'T1', score: 30, prompts: 2, cited: 1, named: 0, absent: 1, none: 0 });
  assert.deepEqual(L.center, { cited: 1, of: 2 });
  assert.equal(A.latest.chatgpt.citedUrl, '/services');
  assert.equal(A.latest.gemini.citedUrl, null);
});

test('a place raises a prompt and topic score, and never lowers one', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question', { topic: 'T1' });
  await addRun(q, 'pa1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z', { cited: true, named: true });
  await addRun(q, 'pa1b2c3d4e', 'gemini', '2026-10-20T13:00:00Z', { named: true });
  await addRun(q, 'pa1b2c3d4e', 'ai-mode', '2026-10-20T13:00:00Z');
  const scores = async () => { const L = (await call('GET')).body; assert.equal(L.prompts[0].best, 'cited'); return [L.prompts[0].score, L.topics[0].score]; };
  assert.deepEqual(await scores(), [50, 50]);
  await q(`UPDATE a_prompt_runs SET place = 4 WHERE engine IN ('chatgpt', 'gemini')`);
  assert.deepEqual(await scores(), [50, 50]);
  await q(`UPDATE a_prompt_runs SET place = 2 WHERE engine = 'gemini'`);
  assert.deepEqual(await scores(), [58, 58]);
  await q(`UPDATE a_prompt_runs SET place = 1 WHERE engine = 'gemini'`);
  assert.deepEqual(await scores(), [67, 67]);
});

test('best is unchecked with no run and none with only failed runs', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'unchecked one');
  await addPrompt(q, 'pb1b2c3d4e', 'failed one');
  await addRun(q, 'pb1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z', { ok: false });
  const L = (await call('GET')).body;
  assert.deepEqual([L.prompts[0].best, L.prompts[0].score, L.prompts[1].best, L.prompts[1].score], ['unchecked', null, 'none', null]);
  assert.deepEqual(L.topics, [{ topic: '', score: null, prompts: 2, cited: 0, named: 0, absent: 0, none: 2 }]);
});

test('sub is the place in the prompt', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'Who offers the best video wall installation columbus?');
  await addPrompt(q, 'pb1b2c3d4e', 'best led screens toledo oh?');
  await addPrompt(q, 'pc1b2c3d4e', 'Who offers the best video walls?');
  const L = (await call('GET')).body;
  assert.deepEqual(L.prompts.map((p: any) => p.sub), ['Columbus', 'Toledo', 'Anywhere']);
});

test('weeks counts the latest ok answer per prompt, engine and week', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question');
  await addRun(q, 'pa1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z', { cited: true, named: true });
  await addRun(q, 'pa1b2c3d4e', 'chatgpt', '2026-10-21T13:00:00Z');
  const W = (await call('GET')).body.weeks;
  assert.deepEqual(W.filter((w: any) => w.week === '2026-10-19'), [{ week: '2026-10-19', engine: 'all', of: 1, cited: 0, named: 0 }, { week: '2026-10-19', engine: 'chatgpt', of: 1, cited: 0, named: 0 }]);
});

test('schedule money and the next due date', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question');
  await addPrompt(q, 'pb1b2c3d4e', 'second question');
  await addRun(q, 'pa1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z');
  for (const id of ['pa1b2c3d4e', 'pb1b2c3d4e']) for (const e of ['gemini', 'ai-mode']) await addRun(q, id, e, '2026-10-20T13:00:00Z');
  await addRun(q, 'pb1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z');
  const S = (await call('GET')).body.schedule;
  assert.equal(S.cadence, 'weekly');
  assert.equal(S.perPrompt, 0.01055);
  assert.ok(Math.abs(S.monthly.weekly - 0.0914) < 0.0001, String(S.monthly.weekly));
  assert.ok(Math.abs(S.monthly.daily - 0.6418) < 0.0001, String(S.monthly.daily));
  assert.deepEqual(S.runAll, { prompts: 2, engines: 3, cost: 0.0211 });
  assert.equal(S.nextDue, '2026-10-27');
  await call('PUT', '?action=settings', { cadence: 'off' });
  assert.equal((await call('GET')).body.schedule.nextDue, null);
});

// ---------- S3 ----------
test('run all checks every pair not checked since and says what is left', async () => {
  const { q, call, calls } = await setup();
  for (let i = 0; i < 5; i++) await addPrompt(q, `pq${i}b2c3d4e`, `question number ${i}`);
  const since = NOW.toISOString();
  const a = await call('POST', '?action=run-all', { since });
  assert.equal(a.status, 200);
  assert.deepEqual([a.body.ran.length, a.body.left, a.body.capped], [12, 3, 0]);
  const b = await call('POST', '?action=run-all', { since });
  assert.deepEqual([b.body.ran.length, b.body.left], [3, 0]);
  const before = calls.length;
  const c = await call('POST', '?action=run-all', { since });
  assert.deepEqual([c.status, c.body.ran.length, c.body.left], [200, 0, 0]);
  assert.equal(calls.length, before, 'no Monid call');
});

test('run all stops at the cap', async () => {
  const { q, call } = await setup(DEFAULT_SCRIPT, { ANALYTICS_MONID_MONTHLY_CAP: '0.01' });
  await addPrompt(q, 'pa1b2c3d4e', 'first question');
  const r = await call('POST', '?action=run-all', { since: NOW.toISOString() });
  assert.ok(r.status === 409 || r.body.capped > 0, `status ${r.status}`);
});

test('run all refuses a bad since', async () => {
  const { call } = await setup();
  assert.equal((await call('POST', '?action=run-all', {})).status, 400);
  assert.equal((await call('POST', '?action=run-all', { since: new Date(NOW.getTime() + 3_600_000).toISOString() })).status, 400);
  assert.equal((await call('POST', '?action=run-all', { since: new Date(NOW.getTime() - 3 * 3_600_000).toISOString() })).status, 400);
});

test('run all needs an editor and the same origin', async () => {
  // Everyone who can sign in may edit prompts (permissions.ts), so the gates are the session and the origin.
  const { call } = await setup();
  assert.equal((await call('POST', '?action=run-all', { since: NOW.toISOString() }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', '?action=run-all', { since: NOW.toISOString() }, { cookie: '' })).status, 401);
});

// ---------- S4 ----------
test('turning a platform off removes it from every prompt', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question');
  await addPrompt(q, 'pb1b2c3d4e', 'second question', { engines: ['chatgpt', 'ai-mode', 'copilot'] });
  const r = await call('PUT', '?action=engines', { engine: 'ai-mode', on: false });
  assert.equal(r.status, 200);
  const rows = await q(`SELECT engines FROM a_prompts ORDER BY id`);
  assert.deepEqual(rows.map(x => x.engines), [['chatgpt', 'gemini'], ['chatgpt', 'copilot']]);
  assert.equal(r.body.engines.find((e: any) => e.id === 'ai-mode').on, false);
});

test('turning a platform on adds it to every prompt', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question');
  await addPrompt(q, 'pb1b2c3d4e', 'second question', { engines: ['chatgpt'] });
  const r = await call('PUT', '?action=engines', { engine: 'copilot', on: true });
  assert.equal(r.status, 200);
  assert.deepEqual((await q(`SELECT engines FROM a_prompts ORDER BY id`)).map(x => x.engines), [['chatgpt', 'gemini', 'ai-mode', 'copilot'], ['chatgpt', 'copilot']]);
  assert.equal(r.body.engines.find((e: any) => e.id === 'copilot').on, true);
});

test('a platform cannot be the last one off', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question');
  await addPrompt(q, 'pb1b2c3d4e', 'second question', { engines: ['chatgpt'] });
  const r = await call('PUT', '?action=engines', { engine: 'chatgpt', on: false });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /Keep at least one platform on for every prompt\./);
  assert.deepEqual((await q(`SELECT engines FROM a_prompts ORDER BY id`)).map(x => x.engines), [['chatgpt', 'gemini', 'ai-mode'], ['chatgpt']]);
});

test('an unknown engine gives 400', async () => {
  const { call } = await setup();
  assert.equal((await call('PUT', '?action=engines', { engine: 'bard', on: true })).status, 400);
  assert.equal((await call('PUT', '?action=engines', { engine: 'chatgpt' })).status, 400);
});

test('a perplexity list is rewritten as gemini on a toggle', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question', { engines: ['chatgpt', 'perplexity'] });
  assert.equal((await call('PUT', '?action=engines', { engine: 'copilot', on: true })).status, 200);
  assert.deepEqual((await q(`SELECT engines FROM a_prompts`))[0]!.engines, ['chatgpt', 'gemini', 'copilot']);
});

// ---------- 0.23.0: the formatted answer and the placement ----------
test('the list and one prompt give the place, the picks and the formatted answer; the recommended share leaves out answers that recommend nobody', async () => {
  const { q, call, calls } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question', { engines: ['chatgpt', 'gemini', 'ai-mode', 'copilot'] });
  await addPrompt(q, 'pb1b2c3d4e', 'paused question', { engines: ['chatgpt'], active: false });
  const set = (engine: string, at: string, o: { picks?: unknown; place?: number; md?: string }, id = 'pa1b2c3d4e') =>
    q(`UPDATE a_prompt_runs SET picks = $3::jsonb, place = $4::int, answer_md = $5::text WHERE prompt_id = $6 AND engine = $1 AND checked_at = $2::timestamptz`,
      [engine, at, o.picks ? JSON.stringify(o.picks) : null, o.place ?? null, o.md ?? null, id]);
  const old = '2026-10-13T13:00:00Z', at = '2026-10-20T13:00:00Z';
  await addRun(q, 'pa1b2c3d4e', 'chatgpt', old, { named: true }); await set('chatgpt', old, { picks: ['Sample Co'], place: 1, md: 'Older.' });
  await addRun(q, 'pa1b2c3d4e', 'chatgpt', at, { named: true }); await set('chatgpt', at, { picks: [null, 'Sample Co', 'Gamma Studio'], place: 2, md: '**Sample Co**' });
  await addRun(q, 'pa1b2c3d4e', 'gemini', at, { named: true, cited: true }); await set('gemini', at, { picks: ['Sample Co'], place: 1 });
  await addRun(q, 'pa1b2c3d4e', 'ai-mode', at); await set('ai-mode', at, { picks: [] });
  await addRun(q, 'pa1b2c3d4e', 'copilot', at, { ok: false });
  await addRun(q, 'pb1b2c3d4e', 'chatgpt', at, { named: true }); await set('chatgpt', at, { picks: ['Sample Co'], place: 1 }, 'pb1b2c3d4e');
  const L = (await call('GET')).body, latest = L.prompts[0].latest;
  const of = (e: string) => [latest[e].state, latest[e].cited, latest[e].place, latest[e].placeOf];
  assert.deepEqual([of('chatgpt'), of('gemini'), of('ai-mode'), of('copilot')], [['named', false, 2, 3], ['cited', true, 1, 1], ['absent', false, null, 0], ['none', null, null, null]]);
  assert.deepEqual(L.summary.recommended, { first: 1, of: 2, firstShare: 50 }, 'two answers recommend someone; a paused prompt is left out');
  const D = (await call('GET', '?id=pa1b2c3d4e')).body.runs as any[];
  const run = (e: string, n = 0) => { const r = D.filter(x => x.engine === e)[n]; return [r.answerMd, r.place, r.picks]; };
  assert.deepEqual(run('chatgpt'), ['**Sample Co**', 2, [null, 'Sample Co', 'Gamma Studio']]);
  assert.deepEqual(run('chatgpt', 1), [null, 1, ['Sample Co']], 'the formatted answer is on the newest run only');
  assert.deepEqual([run('ai-mode'), run('copilot')], [[null, null, []], [null, null, null]]);
  assert.equal(calls.length, 0, 'reading makes no call');
});

test('before the migration the list and one prompt load, with no place, picks or formatted answer', async () => {
  const { q, call } = await setup();
  await addPrompt(q, 'pa1b2c3d4e', 'first question', { engines: ['chatgpt', 'gemini'] });
  await addRun(q, 'pa1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z', { named: true });
  await q(`UPDATE a_prompt_runs SET answer = 'Sample Co.', tone = 'positive'`);
  const check = async (answer: string | null, tone: string | null) => {
    const L = (await call('GET')).body, c = L.prompts[0].latest.chatgpt;
    assert.deepEqual([c.state, c.cited, c.place, c.placeOf, c.tone, L.prompts[0].score], ['named', false, null, null, tone, 50]);
    assert.deepEqual(L.summary.recommended, { first: 0, of: 0, firstShare: null });
    const [r] = (await call('GET', '?id=pa1b2c3d4e')).body.runs;
    assert.deepEqual([r.answer, r.answerMd, r.place, r.picks, r.tone], [answer, null, null, null, tone]);
  };
  await check('Sample Co.', 'positive');
  await q(`ALTER TABLE a_prompt_runs DROP COLUMN answer_md, DROP COLUMN picks, DROP COLUMN place`);
  await check('Sample Co.', 'positive');
  await q(`ALTER TABLE a_prompt_runs DROP COLUMN answer, DROP COLUMN tone`);
  await check(null, null);
});
