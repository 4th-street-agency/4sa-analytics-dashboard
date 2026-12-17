// GET /admin/api/status for Settings, Connections (0.8.1): Your site (site), the scheduled jobs (cron) and the Monid
// spend from the shared ledger. Older fields keep their shape; the new ones are additions an older page ignores.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { record } from '../server/spend.ts';
import { status } from '../server/status.ts';
import type { Env } from '../server/shared.ts';
import { makeEnv, newDb, signIn, SITE } from './helpers.ts';

const wallet = (async () => new Response(JSON.stringify({ balance: { value: 2.5, currency: 'USD' } }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
async function ask(env: Env, host = SITE) {
  const cookie = await signIn(env);
  const res = await status(new Request(`${host}/admin/api/status`, { headers: { cookie } }), env);
  return { code: res.status, body: await res.json() as any };
}

test('status: Your site is the site domain from config until one is saved, and says when it is only this address', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { fetch: wallet });
  const a = (await ask(env)).body;
  assert.deepEqual(a.site, { ok: true, domain: 'sample.test', domainFrom: 'site', brands: [], country: 'US' });
  // A Preview with no site domain in config: Your site is the request host, which no check can use.
  const preview = makeEnv(q, { fetch: wallet, site: undefined });
  const b = (await ask(preview, 'https://my-branch-abc123.vercel.app')).body;
  assert.deepEqual([b.site.ok, b.site.domain, b.site.domainFrom], [false, 'my-branch-abc123.vercel.app', 'host']);
  // A saved domain wins, with the brand names and country.
  await q(`UPDATE a_prompt_settings SET domain = 'sample.test', brand_names = ARRAY['Sample Co'], country = 'CA' WHERE id = 1`);
  const c = (await ask(preview, 'https://my-branch-abc123.vercel.app')).body;
  assert.deepEqual(c.site, { ok: true, domain: 'sample.test', domainFrom: 'settings', brands: ['Sample Co'], country: 'CA' });
  // Before the 0.8.0 migration there is no a_prompt_settings: site is null and the rest still answers.
  await q(`DROP TABLE a_prompt_settings`);
  const d = await ask(env);
  assert.equal(d.code, 200);
  assert.equal(d.body.site, null);
  assert.ok(d.body.tracking && Array.isArray(d.body.modules));
});

test('status: cron says whether CRON_SECRET is set and when a job last ran, and never the secret', async () => {
  const { q } = await newDb();
  const off = (await ask(makeEnv(q, { fetch: wallet, CRON_SECRET: undefined }))).body;
  assert.deepEqual(off.cron, { ok: false, set: false, lastRunAt: null, entries: null });
  const env = makeEnv(q, { fetch: wallet, CRON_SECRET: 'sentinel-cron-0099' });
  assert.deepEqual((await ask(env)).body.cron, { ok: true, set: true, lastRunAt: null, entries: null });
  await q(`INSERT INTO a_jobs (id, last_run_at) VALUES ('gsc-sync', '2026-10-20T13:00:00Z'), ('health', '2026-10-21T13:00:00Z')`);
  const ran = (await ask(env)).body;
  assert.equal(ran.cron.lastRunAt, '2026-10-21T13:00:00.000Z');
  assert.ok(!JSON.stringify(ran).includes('sentinel-cron-0099'), 'the secret never comes back');
  // Before the rollup migration there is no a_jobs: lastRunAt is null and the rest still answers.
  await q(`DROP TABLE a_jobs`);
  const before = await ask(env);
  assert.equal(before.code, 200);
  assert.deepEqual(before.body.cron, { ok: true, set: true, lastRunAt: null, entries: null });
});

test('status: Monid spend is the shared ledger every Monid feature counts against, with the cap', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { fetch: wallet, MONID_API_KEY: 'monid_test_key' });
  // A crawl and an audit through Monid, no prompt checks: before 0.8.1 the row said $0.00.
  await record(q, env, 'monid', 2, 1_840_000);
  const st = (await ask(env)).body;
  assert.deepEqual([st.monid.configured, st.monid.spentMonth, st.monid.cap, st.monid.ok], [true, 1.84, 5, true]);
  assert.match(st.monid.detail, /^\$1\.84 of the \$5\.00 monthly cap spent this month\./);
  await record(q, env, 'monid', 1, 3_200_000);
  const capped = (await ask(env)).body;
  assert.equal(capped.monid.ok, false, 'at the cap the row needs attention');
  assert.match(capped.monid.detail, /Checks are paused until the 1st\./);
  // Before the rollup migration there is no a_spend: the prompt checks alone, as before.
  await q(`DROP TABLE a_spend`);
  const before = (await ask(env)).body;
  assert.deepEqual([before.monid.spentMonth, before.monid.ok], [0, true]);
});
