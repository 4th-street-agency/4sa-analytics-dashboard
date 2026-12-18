import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cron, JOB_ORDER, jobIds, registerJob, runJobNow } from '../server/jobs.ts';
import { prompts, SWEEP_CHECKS } from '../server/prompts.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, NOW, signIn, SITE, type Clock } from './helpers.ts';

const SECRET = 'cron-secret-value';
const tick = async (env: Env, auth: string | null = `Bearer ${SECRET}`, method = 'GET') => {
  const res = await cron(new Request(`${SITE}/admin/api/cron`, { method, headers: auth === null ? {} : { authorization: auth } }), env);
  return { status: res.status, body: await res.json() as any };
};
// Test jobs run only when their flag is on the env, so they never run in another test's cron call.
const counter = () => { const c = { n: 0 }; return c; };
const ranOf = (body: any, id: string) => body.ran.find((r: any) => r.id === id);

test('the jobs are registered in the plan order, with stubs until each workstream lands', async () => {
  assert.deepEqual(JOB_ORDER, ['entry-retention', 'gsc-sync', 'prompts', 'detect', 'notion-watch', 'measure', 'health', 'audit', 'score', 'content-index']);
  assert.deepEqual(jobIds().slice(0, JOB_ORDER.length), JOB_ORDER, 'replacing a stub keeps its place');
  const { q } = await newDb();
  const { body } = await tick(makeEnv(q, { CRON_SECRET: SECRET }));
  assert.equal(ranOf(body, 'detect').note, 'Not built yet');
  assert.equal(ranOf(body, 'detect').more, false);
  assert.equal(ranOf(body, 'prompts'), undefined, 'the prompts job is off without MONID_API_KEY');
});

test('the review build registers its daily job, review-build, on only when GITHUB_TOKEN is set', async () => {
  await import('../server/github-hook.ts');
  assert.ok(jobIds().includes('review-build'));
  assert.deepEqual(jobIds().slice(0, JOB_ORDER.length), JOB_ORDER, 'after the plan order');
  const { q } = await newDb();
  const { body } = await tick(makeEnv(q, { CRON_SECRET: SECRET }));
  assert.equal(ranOf(body, 'review-build'), undefined, 'off without GITHUB_TOKEN');
  const on = await tick(makeEnv(q, { CRON_SECRET: SECRET, GITHUB_TOKEN: 'tok-value-123' }));
  const r = ranOf(on.body, 'review-build');
  assert.deepEqual([r.error, r.more, r.note], [null, false, 'GITHUB_REPO is not set.'], 'on with the token; without a repository it says so and does nothing');
});

test('a wrong or missing bearer is 401, and no CRON_SECRET means no run', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { CRON_SECRET: SECRET });
  assert.equal((await tick(env, 'Bearer wrong')).status, 401);
  assert.equal((await tick(env, `Bearer ${SECRET}x`)).status, 401);
  assert.equal((await tick(env, null)).status, 401);
  assert.equal((await tick(env, SECRET)).status, 401, 'the Bearer word is part of it');
  const unset = makeEnv(q);
  assert.equal((await tick(unset, 'Bearer ')).status, 401);
  assert.equal((await tick(unset, 'Bearer undefined')).status, 401);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_jobs`))[0]!.n), 0, 'nothing ran');
  assert.equal((await tick(env, `Bearer ${SECRET}`, 'POST')).status, 405);
  const ok = await tick(env);
  assert.deepEqual([ok.status, ok.body.ok, ok.body.chained], [200, true, false]);
  await q(`DROP TABLE a_jobs`);
  const before = await tick(env);
  assert.equal(before.status, 503);
  assert.match(before.body.message, /migration/);
});

test('a job that says clean: false keeps the time of its last clean run', async () => {
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, { T_CLEAN: '1' } as Partial<Env>, clock);
  let clean: boolean | undefined;
  registerJob({ id: 't-clean', every: 'daily', enabled: e => !!(e as Record<string, unknown>).T_CLEAN, run: async () => ({ more: clean === false, ...(clean === undefined ? {} : { clean }) }) });
  const lastOk = async () => { await runJobNow(q, env, new Request(SITE), 't-clean'); const v = (await q(`SELECT last_ok_at FROM a_jobs WHERE id = 't-clean'`))[0]!.last_ok_at; return v ? new Date(v as string).toISOString() : null; };
  clean = false;
  assert.equal(await lastOk(), null);
  clean = undefined;
  assert.equal(await lastOk(), NOW.toISOString(), 'every other job is as it was');
  clock.now = new Date(NOW.getTime() + 60_000);
  clean = false;
  assert.equal(await lastOk(), NOW.toISOString());
  clean = true;
  assert.equal(await lastOk(), clock.now.toISOString());
});

test('a daily job runs once a day in the site time zone', async () => {
  const c = counter();
  registerJob({ id: 'test-daily', every: 'daily', enabled: env => !!env.testDaily, run: async () => { c.n++; return { more: false, note: `Run ${c.n}` }; } });
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) }; // noon in Chicago
  const env = makeEnv(q, { CRON_SECRET: SECRET, testDaily: true }, clock);
  assert.equal(ranOf((await tick(env)).body, 'test-daily').note, 'Run 1');
  assert.equal(ranOf((await tick(env)).body, 'test-daily'), undefined, 'not due again today');
  clock.now = new Date('2026-10-22T04:30:00Z'); // 11:30 PM in Chicago, still Oct 21
  await tick(env);
  assert.equal(c.n, 1);
  clock.now = new Date('2026-10-22T05:30:00Z'); // 12:30 AM in Chicago, Oct 22
  await tick(env);
  assert.equal(c.n, 2);
  const row = (await q(`SELECT last_run_at, last_ok_at, lease_until, note, error, runs_today, runs_day::text AS day FROM a_jobs WHERE id = 'test-daily'`))[0]!;
  assert.deepEqual([row.lease_until, row.note, row.error, row.runs_today, row.day], [null, 'Run 2', null, 1, '2026-10-22']);
  assert.equal(new Date(row.last_ok_at as string).toISOString(), '2026-10-22T05:30:00.000Z');
  // Weekly: 7 days in the site time zone.
  const w = counter();
  registerJob({ id: 'test-weekly', every: 'weekly', enabled: env => !!env.testWeekly, run: async () => { w.n++; return { more: false }; } });
  const we = makeEnv(q, { CRON_SECRET: SECRET, testWeekly: true }, clock);
  await tick(we);
  clock.now = new Date('2026-10-28T05:30:00Z'); await tick(we);
  assert.equal(w.n, 1, '6 days later it is not due');
  clock.now = new Date('2026-10-29T05:30:00Z'); await tick(we);
  assert.equal(w.n, 2, '7 days later it is');
});

test('a held lease skips the job and says so', async () => {
  const c = counter();
  registerJob({ id: 'test-held', every: 'daily', enabled: env => !!env.testHeld, run: async () => { c.n++; return { more: false }; } });
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, { CRON_SECRET: SECRET, testHeld: true }, clock);
  await q(`INSERT INTO a_jobs (id, lease_until) VALUES ('test-held', $1::timestamptz)`, [new Date(NOW.getTime() + 60_000).toISOString()]);
  const r = ranOf((await tick(env)).body, 'test-held');
  assert.match(r.note, /already running/i);
  assert.equal(c.n, 0);
  const now = await runJobNow(q, env, new Request(`${SITE}/admin/api/content/health?action=run`), 'test-held');
  assert.deepEqual([now.ran, /already running/i.test(String(now.note))], [false, true], 'Run now shares the lease');
  clock.now = new Date(NOW.getTime() + 61_000);
  await tick(env);
  assert.equal(c.n, 1, 'the lease ran out, so the job runs');
  // Two at once: only one takes the lease.
  const slow = counter();
  registerJob({ id: 'test-slow', every: 'continuous', enabled: env => !!env.testSlow, run: async () => { slow.n++; await new Promise(r => setTimeout(r, 50)); return { more: false }; } });
  const se = makeEnv(q, { CRON_SECRET: SECRET, testSlow: true }, clock);
  const [a, b] = await Promise.all([runJobNow(q, se, new Request(SITE), 'test-slow'), runJobNow(q, se, new Request(SITE), 'test-slow')]);
  assert.equal(slow.n, 1);
  assert.deepEqual([a.ran, b.ran].sort(), [false, true]);
  assert.equal((await runJobNow(q, se, new Request(SITE), 'no-such-job')).ran, false);
});

test('more: true chains once more, up to 12 runs a day, then waits for tomorrow', async () => {
  const c = counter();
  registerJob({ id: 'test-more', every: 'daily', enabled: env => !!env.testMore, run: async ({ deadline }) => {
    c.n++;
    assert.ok(deadline > Date.now() + 200_000 && deadline <= Date.now() + 240_000, 'about 240 seconds to work in');
    return { more: true, note: `Batch ${c.n}` };
  } });
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const calls: Array<{ url: string; auth: string | null }> = [];
  const fetchFake = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  const env = makeEnv(q, { CRON_SECRET: SECRET, testMore: true, fetch: fetchFake }, clock);
  const chained: boolean[] = [];
  for (let i = 0; i < 14; i++) chained.push((await tick(env)).body.chained);
  assert.equal(c.n, 12, 'twelve runs in a day');
  assert.deepEqual(chained, [...Array(11).fill(true), false, false, false], 'the twelfth run does not call itself');
  assert.equal(calls.length, 11);
  assert.ok(calls.every(x => x.url === `${SITE}/admin/api/cron` && x.auth === `Bearer ${SECRET}`), 'it calls its own URL with the same bearer');
  clock.now = new Date(NOW.getTime() + 86_400_000);
  const next = await tick(env);
  assert.deepEqual([c.n, next.body.chained], [13, true], 'tomorrow it carries on');
  // A self call that hangs does not hold the run past 2 seconds.
  const hang = makeEnv(q, { CRON_SECRET: SECRET, testMore: true, fetch: (() => new Promise(() => {})) as unknown as typeof fetch }, { now: new Date(NOW.getTime() + 2 * 86_400_000) });
  const t0 = Date.now();
  assert.equal((await tick(hang)).body.chained, true);
  assert.ok(Date.now() - t0 < 3000);
});

test('a job that uses all the time leaves the jobs after it to a run of their own, the same day', async t => {
  const real = Date.now, after = counter(), slow = counter();
  let ahead = 0;
  t.mock.method(Date, 'now', () => real() + ahead);
  registerJob({ id: 'test-slow', every: 'daily', enabled: env => !!env.testSlow, run: async () => { slow.n++; ahead += 230_000; return { more: false }; } });
  registerJob({ id: 'test-late', every: 'daily', enabled: env => !!env.testSlow, run: async () => { after.n++; return { more: false }; } });
  const { q: db } = await newDb();
  // The test database keeps its own timers, so it never sees the clock jump.
  const q: typeof db = async (text, params) => { const was = ahead; ahead = 0; try { return await db(text, params); } finally { ahead = was; } };
  const env = makeEnv(q, { CRON_SECRET: SECRET, testSlow: true, fetch: (async () => new Response('{}')) as unknown as typeof fetch });
  const first = await tick(env);
  assert.deepEqual([slow.n, after.n, first.body.chained], [1, 0, true], 'no job said more, and one is still due');
  const second = await tick(env);
  assert.deepEqual([slow.n, after.n, second.body.chained], [1, 1, false]);
});

test('a job that throws records its error and the next job still runs', async () => {
  const after = counter();
  registerJob({ id: 'test-throw', every: 'daily', enabled: env => !!env.testThrow, run: async () => { throw new Error('The provider refused the key (401).'); } });
  registerJob({ id: 'test-after', every: 'daily', enabled: env => !!env.testThrow, run: async () => { after.n++; return { more: false, note: 'Fine.' }; } });
  const { q } = await newDb();
  const env = makeEnv(q, { CRON_SECRET: SECRET, testThrow: true });
  const { status, body } = await tick(env);
  assert.equal(status, 200);
  assert.deepEqual(ranOf(body, 'test-throw'), { id: 'test-throw', more: false, note: null, error: 'The provider refused the key (401).' });
  assert.equal(after.n, 1);
  const row = (await q(`SELECT last_run_at, last_ok_at, lease_until, error FROM a_jobs WHERE id = 'test-throw'`))[0]!;
  assert.ok(row.last_run_at && !row.last_ok_at && !row.lease_until, 'run recorded, not ok, lease released');
  assert.equal(row.error, 'The provider refused the key (401).');
  // A failed daily job is tried again on the next call, and a success clears the error.
  registerJob({ id: 'test-throw', every: 'daily', enabled: env => !!env.testThrow, run: async () => ({ more: false, note: 'Recovered.' }) });
  assert.deepEqual(ranOf((await tick(env)).body, 'test-throw'), { id: 'test-throw', more: false, note: 'Recovered.', error: null });
  assert.equal((await q(`SELECT error FROM a_jobs WHERE id = 'test-throw'`))[0]!.error, null);
});

// ---------- The prompts sweep, moved from prompts.test.ts ----------
type Reply = { status?: number; body: Record<string, unknown> };
let runN = 0;
const done = (output: unknown, cost = 5600): Reply => ({ body: { runId: 'r' + (++runN), status: 'COMPLETED', output, providerResponse: { httpStatus: 200 }, billing: { reportedCost: { value: cost, unit: 'MICRO_DOLLAR' } } } });
const completed503: Reply = { body: { runId: 'r503', status: 'COMPLETED', output: null, providerResponse: { httpStatus: 503 }, billing: { reportedCost: { value: 0, unit: 'MICRO_DOLLAR' } } } };
const cloro = (text: string, urls: string[]) => ({ success: true, result: { text, sources: urls.map((url, i) => ({ position: i + 1, url, label: `Source ${i + 1}`, footnote: false })) } });

test('the prompts sweep now runs as the prompts job', async () => {
  const script: Record<string, Reply> = { '/chatgpt/ask': done(cloro('a', ['https://sample.test/'])), '/gemini/ask': done(cloro('b', ['https://b.example/']), 4800), '/google/ai-mode': completed503 };
  const self: string[] = [];
  const fetchFake = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith('/admin/api/cron')) { self.push(u); return new Response('{}'); }
    if (u.endsWith('/wallet/balance')) return new Response(JSON.stringify({ balance: { value: 2.5, currency: 'USD' } }));
    const b = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify(script[String(b.endpoint)]!.body), { status: 200 });
  }) as typeof fetch;
  const { q } = await newDb();
  const clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, { MONID_API_KEY: 'monid_test_key', CRON_SECRET: SECRET, fetch: fetchFake, sleep: async () => {} }, clock);
  const cookie = await signIn(env);
  for (let i = 0; i < 6; i++) {
    await prompts(new Request(`${SITE}/admin/api/prompts`, { method: 'POST', headers: { origin: SITE, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ text: `question number ${i}` }) }), env);
  }
  const runs = async () => Number((await q(`SELECT count(*)::int AS n FROM a_prompt_runs`))[0]!.n);
  // The old way in, a bearer GET on the prompts route, no longer sweeps: without a session it is signed out.
  const old = await prompts(new Request(`${SITE}/admin/api/prompts`, { headers: { authorization: `Bearer ${SECRET}` } }), env);
  assert.equal(old.status, 401);
  assert.equal(await runs(), 0);

  const first = ranOf((await tick(env)).body, 'prompts');
  assert.deepEqual([first.more, await runs()], [true, SWEEP_CHECKS], '6 prompts x 3 engines is more than one batch');
  assert.equal(self.length, 1, 'work is left, so the route calls itself');
  const second = ranOf((await tick(env)).body, 'prompts');
  assert.deepEqual([second.more, await runs()], [false, 18]);
  assert.equal(ranOf((await tick(env)).body, 'prompts'), undefined, 'nothing is due again today');
  clock.now = new Date(NOW.getTime() + 21 * 3_600_000);
  await tick(env);
  assert.equal(await runs(), 24, 'the next day only the failed Google AI Mode checks are tried again');
  clock.now = new Date(NOW.getTime() + 7 * 86_400_000);
  await tick(env);
  assert.equal(await runs(), 24 + SWEEP_CHECKS, 'a week later every pair is due again');
  await q(`UPDATE a_jobs SET lease_until = $1::timestamptz, more = true WHERE id = 'prompts'`, [new Date(clock.now.getTime() + 60_000).toISOString()]);
  assert.match(ranOf((await tick(env)).body, 'prompts').note, /already running/i);
  // Spend goes on the shared Monid ledger too.
  assert.ok(Number((await q(`SELECT micro FROM a_spend WHERE provider = 'monid'`))[0]!.micro) > 0);
});
