import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configured, MODULES, moduleStatus, ready, type ModuleId } from '../server/keys.ts';
import { seal, unseal } from '../server/seal.ts';
import { ourNames } from '../server/shared.ts';
import { canSpend, monthOf, record, spent } from '../server/spend.ts';
import { status } from '../server/status.ts';
import { makeEnv, newDb, signIn, SITE, type Clock } from './helpers.ts';

// One sentinel per setting, so a test can prove no value is ever sent back.
const VALUES: Record<string, string> = {
  MONID_API_KEY: 'sentinel-monid-0001', GOOGLE_OAUTH_CLIENT_ID: 'sentinel-gid-0002', GOOGLE_OAUTH_CLIENT_SECRET: 'sentinel-gsecret-0003',
  DATAFORSEO_LOGIN: 'sentinel-dlogin-0004', DATAFORSEO_PASSWORD: 'sentinel-dpass-0005', FIRECRAWL_API_KEY: 'sentinel-fire-0006',
  PAGESPEED_API_KEY: 'sentinel-psi-0007', NOTION_TOKEN: 'sentinel-notion-0008', OPENAI_API_KEY: 'sentinel-openai-0009',
  GEMINI_API_KEY: 'sentinel-gemini-0010', ANALYTICS_MCP_KEY: 'sentinel-mcp-0011'
};

test('seal and unseal round trip, and a changed byte returns null', async () => {
  const { q } = await newDb();
  const env = makeEnv(q);
  const plain = '1//refresh-token-with-unicode-é';
  const a = seal(env, plain), b = seal(env, plain);
  assert.match(a, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.notEqual(a, b, 'a fresh IV each time');
  assert.ok(!a.includes(plain));
  assert.equal(unseal(env, a), plain);
  const parts = a.split('.');
  const data = Buffer.from(parts[3]!, 'base64url'); data[0]! ^= 1;
  assert.equal(unseal(env, [parts[0], parts[1], parts[2], data.toString('base64url')].join('.')), null, 'changed data');
  const tag = Buffer.from(parts[2]!, 'base64url'); tag[0]! ^= 1;
  assert.equal(unseal(env, [parts[0], parts[1], tag.toString('base64url'), parts[3]].join('.')), null, 'changed tag');
  assert.equal(unseal(env, 'v2.' + parts.slice(1).join('.')), null, 'unknown version');
  assert.equal(unseal(env, 'nonsense'), null);
  const other = makeEnv(q, { ANALYTICS_SECRET: Buffer.alloc(32, 7).toString('base64') });
  assert.equal(unseal(other, a), null, 'another site secret cannot open it');
});

test('configured: each module is off until its settings are set, PageSpeed is always on, Google also needs a stored grant', async () => {
  const { q } = await newDb();
  const none = makeEnv(q);
  const ids = MODULES.map(m => m.id);
  assert.deepEqual(ids, ['monid', 'google', 'dataforseo', 'firecrawl', 'pagespeed', 'notion', 'embeddings', 'mcp']);
  for (const m of MODULES) {
    assert.equal(configured(none, m.id), m.id === 'pagespeed', `${m.id} with nothing set`);
    assert.ok(m.name && m.uses && m.env.length && m.optional === true, `${m.id} is described`);
    assert.doesNotMatch(m.uses, /[\u2013\u2014]/);
  }
  const one = (id: ModuleId, over: Record<string, string>) => configured(makeEnv(q, over), id);
  assert.equal(one('google', { GOOGLE_OAUTH_CLIENT_ID: 'x' }), false, 'both Google settings are needed');
  assert.equal(one('dataforseo', { DATAFORSEO_LOGIN: 'x' }), false, 'both DataForSEO settings are needed');
  assert.equal(one('dataforseo', { DATAFORSEO_LOGIN: 'x', DATAFORSEO_PASSWORD: 'y' }), true);
  assert.equal(one('embeddings', { GEMINI_API_KEY: 'x' }), true, 'either embeddings key');
  assert.equal(one('monid', { MONID_API_KEY: '   ' }), false, 'blank is not set');
  // Google: the settings alone are not enough, the stored grant is the rest.
  const g = makeEnv(q, { GOOGLE_OAUTH_CLIENT_ID: 'x', GOOGLE_OAUTH_CLIENT_SECRET: 'y' });
  assert.equal(await ready(q, g, 'google'), false);
  let row = (await moduleStatus(g, q)).find(r => r.key === 'google')!;
  assert.deepEqual([row.configured, row.ok, row.set], [false, false, true]);
  assert.match(row.detail, /Connect Search Console/);
  await q(`UPDATE a_google SET grant_sealed = $1::text, property = 'sc-domain:sample.test', granted_by = 'person@sample.test' WHERE id = 1`, [seal(g, 'token')]);
  assert.equal(await ready(q, g, 'google'), true);
  row = (await moduleStatus(g, q)).find(r => r.key === 'google')!;
  assert.deepEqual([row.configured, row.ok], [true, true]);
  assert.match(row.detail, /sc-domain:sample\.test/);
  assert.match(row.detail, /person@sample\.test/);
  await q(`UPDATE a_google SET error = 'The Google grant was revoked or expired. Connect Search Console again.' WHERE id = 1`);
  row = (await moduleStatus(g, q)).find(r => r.key === 'google')!;
  assert.deepEqual([row.configured, row.ok], [true, false], 'a stored error is not ok');
  assert.match(row.detail, /revoked/);
  const ps = (await moduleStatus(none, q)).find(r => r.key === 'pagespeed')!;
  assert.deepEqual([ps.configured, ps.ok, ps.set], [true, true, false]);
  assert.match(ps.detail, /Without a key, at low volume/);
  // A job's last failure shows on its module's row, so a wrong key never reads as fine.
  const f = makeEnv(q, { FIRECRAWL_API_KEY: 'x' });
  await q(`INSERT INTO a_jobs (id, error) VALUES ('health', 'Firecrawl refused the key (401).')`);
  const fr = (await moduleStatus(f, q)).find(r => r.key === 'firecrawl')!;
  assert.deepEqual([fr.configured, fr.ok], [true, false]);
  assert.match(fr.detail, /refused the key/);
});

test('canSpend: DataForSEO stops at 200 calls by default and at the setting when set; the month rolls over on the 1st in the site time zone', async () => {
  const { q } = await newDb();
  // 23:30 on Oct 31 in Chicago is already Nov 1 in UTC.
  const clock: Clock = { now: new Date('2026-11-01T04:30:00Z') };
  const env = makeEnv(q, {}, clock);
  assert.equal(monthOf(env), '2026-10');
  assert.deepEqual(await spent(q, env, 'dataforseo'), { units: 0, micro: 0 });
  await record(q, env, 'dataforseo', 199, 0);
  assert.equal(await canSpend(q, env, 'dataforseo', 1, 0), true, 'the 200th call is allowed');
  assert.equal(await canSpend(q, env, 'dataforseo', 2, 0), false, 'two more would pass 200');
  await record(q, env, 'dataforseo', 1, 0);
  assert.deepEqual(await spent(q, env, 'dataforseo'), { units: 200, micro: 0 });
  assert.equal(await canSpend(q, env, 'dataforseo', 1, 0), false, 'the 201st call is refused');
  assert.equal(await canSpend(q, makeEnv(q, { ANALYTICS_DATAFORSEO_MONTHLY_CALLS: '500' }, clock), 'dataforseo', 1, 0), true, 'the setting raises the cap');
  assert.equal(await canSpend(q, makeEnv(q, { ANALYTICS_DATAFORSEO_MONTHLY_CALLS: 'lots' }, clock), 'dataforseo', 1, 0), false, 'a setting that is not a number means the default');
  clock.now = new Date('2026-11-01T06:00:00Z');
  assert.equal(monthOf(env), '2026-11');
  assert.equal(await canSpend(q, env, 'dataforseo', 1, 0), true, 'a new month starts at 0');
  // Monid counts dollars: the cap is ANALYTICS_MONID_MONTHLY_CAP, default $5.
  await record(q, env, 'monid', 3, 4_990_000);
  assert.equal(await canSpend(q, env, 'monid', 1, 10_000), true);
  assert.equal(await canSpend(q, env, 'monid', 1, 10_001), false);
  assert.equal(await canSpend(q, makeEnv(q, { ANALYTICS_MONID_MONTHLY_CAP: '10' }, clock), 'monid', 1, 10_001), true);
  assert.deepEqual(await spent(q, env, 'monid'), { units: 3, micro: 4_990_000 });
});

test('target prompts record Monid spend on the shared ledger, and the shared cap stops them', async () => {
  const { q } = await newDb();
  const answer = { runId: 'r1', status: 'COMPLETED', output: { success: true, result: { text: 'An answer.', sources: [{ position: 1, url: 'https://a.example/', label: 'A' }] } },
    providerResponse: { httpStatus: 200 }, billing: { reportedCost: { value: 5600, unit: 'MICRO_DOLLAR' } } };
  // The tone of the answer is read after the check, through Monid too: Gemini on litescrape at its listed $0.00015.
  const tone = { runId: 'r2', status: 'COMPLETED', output: '{"tone":"neutral"}', providerResponse: { httpStatus: 200 }, billing: { reportedCost: { value: 150, unit: 'MICRO_DOLLAR' } } };
  const fetchFake = (async (_u: unknown, init?: RequestInit) => new Response(JSON.stringify(/gemini/.test(String(init?.body)) ? tone : answer), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
  const env = makeEnv(q, { MONID_API_KEY: 'monid_test_key', fetch: fetchFake, sleep: async () => {} });
  const cookie = await signIn(env);
  const { prompts } = await import('../server/prompts.ts');
  const call = async (method: string, query: string, body?: unknown) => {
    const headers: Record<string, string> = { origin: SITE, cookie, ...(body ? { 'content-type': 'application/json' } : {}) };
    const res = await prompts(new Request(`${SITE}/admin/api/prompts${query}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
    return { status: res.status, body: await res.json() as any };
  };
  const a = (await call('POST', '', { text: 'first shared question', engines: ['chatgpt'] })).body.prompt.id;
  assert.equal((await call('POST', `?id=${a}&action=run`)).status, 200);
  assert.deepEqual(await spent(q, env, 'monid'), { units: 2, micro: 5750 }, 'the check and the tone read after it');
  // Another feature (the audit, say) spends almost all of the $5 this month: target prompts stop before the call.
  await record(q, env, 'monid', 1, 4_990_000);
  const b = (await call('POST', '', { text: 'second shared question', engines: ['chatgpt'] })).body.prompt.id;
  const r = await call('POST', `?id=${b}&action=run`);
  assert.equal(r.status, 409);
  assert.match(r.body.message, /cap is reached/);
  assert.deepEqual(await spent(q, env, 'monid'), { units: 3, micro: 4_995_750 }, 'nothing more was spent');
});

test('status lists every module by name and never returns a value', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { ...VALUES, CRON_SECRET: 'sentinel-cron-0012', fetch: (async () => new Response('{}', { status: 500 })) as typeof fetch });
  const cookie = await signIn(env);
  const res = await status(new Request(`${SITE}/admin/api/status`, { headers: { cookie } }), env);
  const raw = await res.text(), body = JSON.parse(raw);
  assert.equal(res.status, 200);
  assert.deepEqual(body.modules.map((m: any) => m.key), MODULES.map(m => m.id));
  for (const m of body.modules) assert.ok(m.name && typeof m.ok === 'boolean' && typeof m.configured === 'boolean' && typeof m.detail === 'string' && m.settings, JSON.stringify(m));
  assert.ok(body.monid, 'the Monid row for the Target prompts page stays');
  for (const v of [...Object.values(VALUES), 'sentinel-cron-0012']) assert.ok(!raw.includes(v), `the body never carries ${v.split('-')[1]}`);
  const unnamed = ['DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD', 'FIRECRAWL_API_KEY'];
  for (const name of Object.keys(VALUES).filter(n => !unnamed.includes(n))) assert.ok(raw.includes(name), `the body names ${name}`);
  for (const name of unnamed) assert.ok(!raw.includes(name), `the body no longer names ${name}`);
  assert.deepEqual(body.modules.filter((m: any) => ['dataforseo', 'firecrawl'].includes(m.key)).map((m: any) => [m.name, m.settings]), [['Keyword data', 'MONID_API_KEY'], ['Site crawl', 'MONID_API_KEY']]);
  // Before the rollup migration the status page still answers.
  await q(`DROP TABLE a_google`); await q(`DROP TABLE a_jobs`);
  const before = await status(new Request(`${SITE}/admin/api/status`, { headers: { cookie } }), env);
  assert.equal(before.status, 200);
  const g = (await before.json() as any).modules.find((m: any) => m.key === 'google');
  assert.match(g.detail, /migration/);
});

test('the Monid row carries the last failure of what runs through Monid, and is not blamed for a site\'s own keys', async () => {
  const { q } = await newDb();
  const monid = async (over: Record<string, string> = { MONID_API_KEY: 'x' }) => { const r = (await moduleStatus(makeEnv(q, over), q)).find(m => m.key === 'monid')!; return [r.configured, r.ok, r.detail]; };
  const fail = (id: string, error: string | null) => q(`INSERT INTO a_jobs (id, error) VALUES ($1::text, $2::text) ON CONFLICT (id) DO UPDATE SET error = EXCLUDED.error`, [id, error]);
  assert.deepEqual(await monid(), [true, true, 'Set.'], 'neither failed');
  await fail('dataforseo', 'Monid refused the request (422).');
  assert.deepEqual(await monid(), [true, false, 'Set. Keyword data: Monid refused the request (422).'], 'a failed keyword lookup');
  await fail('health', 'The crawl found no pages');
  assert.deepEqual(await monid(), [true, false, 'Set. Keyword data: Monid refused the request (422). Site crawl: The crawl found no pages.'], 'both');
  await fail('dataforseo', null);
  assert.deepEqual(await monid(), [true, false, 'Set. Site crawl: The crawl found no pages.'], 'a failed crawl');
  await fail('health', null);
  // An audit can crawl an outside domain, so its failure is not the site's crawl failing.
  await fail('audit', 'Site crawl answered with an error (502): Bad Gateway.');
  assert.deepEqual(await monid(), [true, true, 'Set.'], 'a failed audit crawl is not on the Monid row');
  // Errors stored by an older version name the provider; they read in the new words.
  await fail('dataforseo', 'DataForSEO answered with an error (40501): Invalid Field.');
  await fail('health', 'firecrawl: https://api.firecrawl.dev/v1/map timed out');
  assert.deepEqual(await monid(), [true, false, 'Set. Keyword data answered with an error (40501): Invalid Field. Site crawl: Site crawl timed out.'], 'older errors');
  await fail('health', 'Bad Gateway');
  assert.deepEqual(await monid(), [true, false, 'Set. Keyword data answered with an error (40501): Invalid Field. Site crawl: Bad Gateway.']);
  // A module on the site's own key does not run through Monid, so its failure is its own.
  await fail('dataforseo', 'Keyword data did not accept the login. Check its settings in your hosting.');
  const own = { MONID_API_KEY: 'x', DATAFORSEO_LOGIN: 'l', DATAFORSEO_PASSWORD: 'p', FIRECRAWL_API_KEY: 'f' };
  assert.deepEqual(await monid(own), [true, true, 'Set.']);
  assert.deepEqual(await monid({ ...own, FIRECRAWL_API_KEY: '' }), [true, false, 'Set. Site crawl: Bad Gateway.']);
  const off = await monid({});
  assert.deepEqual(off.slice(0, 2), [false, false]);
  assert.match(String(off[2]), /^Off\. /, 'off stays off, whatever failed before');
  const rows = Object.fromEntries((await moduleStatus(makeEnv(q, { MONID_API_KEY: 'x' }), q)).map(r => [r.key, r]));
  assert.equal(rows.dataforseo!.ok, false, 'and the modules keep their own rows');
  await fail('dataforseo', 'DataForSEO did not accept the login.');
  const named = Object.fromEntries((await moduleStatus(makeEnv(q, { MONID_API_KEY: 'x' }), q)).map(r => [r.key, r.detail]));
  assert.equal(named.dataforseo, 'Keyword data did not accept the login.', 'in their words too');
});

test('a provider\'s name in a message reads as the pages say it: Keyword data, Site crawl', () => {
  const cases: Array<[string, string]> = [
    ['DataForSEO did not accept the login.', 'Keyword data did not accept the login.'],
    ['dataforseo: 40501 Invalid Field', 'Keyword data: 40501 Invalid Field'],
    ['The DATAFORSEO login and DataForSeo\'s password', 'The Keyword data login and Keyword data\'s password'],
    ['Firecrawl answered with an error (502).', 'Site crawl answered with an error (502).'],
    ['firecrawl timed out. FIRECRAWL again.', 'Site crawl timed out. Site crawl again.'],
    ['POST https://api.dataforseo.com/v3/dataforseo_labs/google/keyword_overview/live failed', 'POST Keyword data failed'],
    ['/dataforseo_labs/google/x: 404', 'Keyword data: 404'],
    ['api.firecrawl.dev refused it', 'Site crawl refused it'],
    ['Monid could not run it.', 'Monid could not run it.'],
    ['', '']
  ];
  for (const [said, reads] of cases) assert.equal(ourNames(said), reads, said);
});
