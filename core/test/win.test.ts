import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../server/router.ts';
import { losingOf, volumeIn, WIN_MICRO } from '../server/win.ts';
import { makeEnv, NOW, SITE } from './helpers.ts';
import { addPrompt, addRun, done, setup, type Script } from './r2-helpers.ts';

const RIVAL = [{ domain: 'rival.test', url: 'https://rival.test/page', title: 'Rival page' }];
const page = (url: string, markdown = 'Some page text. '.repeat(20), status = 200) => ({ success: true, data: { markdown, metadata: { sourceURL: url, statusCode: status, title: 'T' } } });
const GEMINI_OK = { text: '{"gaps":["FAQ answers the question","Comparison table"],"action":"Answer the question in the FAQ","target":"/faq"}' };
/** A Monid that reads any page and answers the compare; scrapes records the urls read. */
const script = (scrapes: string[], over: Script = {}): Script => ({
  '/scrape': b => { scrapes.push(String(b.input.url)); return done(page(String(b.input.url)), 1000); },
  '/google/gemini': done(GEMINI_OK, 150),
  ...over
});
const losingSetup = async (s: Script, over = {}) => {
  const t = await setup(s, over);
  await addPrompt(t.q, 'pa1b2c3d4e', 'Who offers the best video walls?', { engines: ['chatgpt', 'gemini'] });
  await addRun(t.q, 'pa1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z', { sources: RIVAL });
  await addRun(t.q, 'pa1b2c3d4e', 'gemini', '2026-10-20T13:00:00Z', { sources: RIVAL });
  return t;
};
const monidMicro = async (q: any) => Number((await q(`SELECT micro FROM a_spend WHERE provider = 'monid'`))[0]?.micro ?? 0);

test('a prompt is losing when no engine cites us and another site is cited', async () => {
  const { call, q } = await losingSetup(script([]));
  const L = (await call('GET')).body.losing;
  assert.deepEqual(L, [{ promptId: 'pa1b2c3d4e', winners: [{ domain: 'rival.test', url: 'https://rival.test/page', engines: ['chatgpt', 'gemini'] }], volume: null, dismissed: false }]);
  // A prompt any engine cites, and a prompt with no ok answer, are not losing.
  await addPrompt(q, 'pb1b2c3d4e', 'second question', { engines: ['chatgpt'] });
  await addRun(q, 'pb1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z', { cited: true, sources: [...RIVAL, { domain: 'sample.test', url: 'https://sample.test/x', title: 'x' }] });
  await addPrompt(q, 'pc1b2c3d4e', 'third question', { engines: ['chatgpt'] });
  await addRun(q, 'pc1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z', { ok: false });
  assert.deepEqual((await call('GET')).body.losing.map((l: any) => l.promptId), ['pa1b2c3d4e']);
});

test('volume is the longest stored keyword in the prompt, and losing is ranked by it', async () => {
  const { call, q } = await losingSetup(script([]));
  await q(`INSERT INTO a_keywords (keyword, volume) VALUES ('video walls', 5400), ('walls', 10), ('wall', 99999)`);
  await addPrompt(q, 'pb1b2c3d4e', 'Which installer is best?', { engines: ['chatgpt'] });
  await addRun(q, 'pb1b2c3d4e', 'chatgpt', '2026-10-20T13:00:00Z', { sources: RIVAL });
  const L = (await call('GET')).body.losing;
  assert.deepEqual(L.map((l: any) => [l.promptId, l.volume]), [['pa1b2c3d4e', 5400], ['pb1b2c3d4e', null]]);
  assert.equal(volumeIn('Who offers the best video walls?', [{ keyword: 'video walls', volume: 5400 }, { keyword: 'walls', volume: 10 }]), 5400);
  assert.equal(volumeIn('anything', []), null);
});

test('losingOf is pure and skips paused prompts', () => {
  const run = (sources: unknown[]) => [{ ok: true, cited: false, sources }];
  const m = new Map([['p1|chatgpt', run(RIVAL)], ['p2|chatgpt', run(RIVAL)]]);
  const out = losingOf([{ id: 'p1', text: 'a', topic: '', engines: ['chatgpt'], active: true }, { id: 'p2', text: 'b', topic: '', engines: ['chatgpt'], active: false }], m, 'sample.test');
  assert.deepEqual(out.map(x => x.promptId), ['p1']);
});

test('the compare reads both pages once and stores the result', async () => {
  const scrapes: string[] = [];
  const { call, calls } = await losingSetup(script(scrapes));
  const r = await call('POST', '?id=pa1b2c3d4e&action=win', { winnerUrl: 'https://rival.test/page' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.win.gaps, ['FAQ answers the question', 'Comparison table']);
  assert.equal(r.body.win.cost, 0.00215);
  assert.equal(WIN_MICRO, 2150);
  assert.equal(r.body.win.target, '/faq');
  const G = (await call('GET')).body;
  assert.equal(G.wins.pa1b2c3d4e.winnerUrl, 'https://rival.test/page');
  assert.deepEqual(Object.keys(G.wins.pa1b2c3d4e).sort(), ['action', 'at', 'cost', 'gaps', 'target', 'winnerUrl']);
  const before = calls.length;
  const again = await call('POST', '?id=pa1b2c3d4e&action=win', { winnerUrl: 'https://rival.test/page' });
  assert.equal(again.status, 200);
  assert.equal(calls.length, before, 'a cached compare makes no Monid call');
  assert.equal(scrapes.length, 2);
});

test('our page is the top Search Console page for the matched keyword, else the home page', async () => {
  const scrapes: string[] = [];
  const { call, q } = await losingSetup(script(scrapes));
  await call('POST', '?id=pa1b2c3d4e&action=win', { winnerUrl: 'https://rival.test/page' });
  assert.deepEqual(scrapes.sort(), ['https://rival.test/page', 'https://sample.test/']);
  await q(`DELETE FROM a_alerts`);
  scrapes.length = 0;
  await q(`INSERT INTO a_keywords (keyword, volume) VALUES ('video walls', 100)`);
  await q(`INSERT INTO a_gsc_rows (day, query, page, device, clicks, impressions, ctr, position) VALUES
    ('2026-10-10', 'video walls', 'https://sample.test/walls', 'desktop', 1, 50, 0.02, 4), ('2026-10-10', 'video walls', 'https://sample.test/other', 'desktop', 1, 5, 0.2, 9)`);
  await call('POST', '?id=pa1b2c3d4e&action=win', { winnerUrl: 'https://rival.test/page' });
  assert.deepEqual(scrapes.sort(), ['https://rival.test/page', 'https://sample.test/walls']);
});

test('a failed read or compare caches nothing and records only the real cost', async () => {
  const blocked = { body: { runId: 'r403', status: 'COMPLETED', output: null, providerResponse: { httpStatus: 403 }, billing: { reportedCost: { value: 0, unit: 'MICRO_DOLLAR' } } } };
  const scrapes: string[] = [];
  const { call, q } = await losingSetup(script(scrapes, { '/scrape': b => (String(b.input.url).includes('rival.test') ? blocked : done(page(String(b.input.url)), 1000)) }));
  const r = await call('POST', '?id=pa1b2c3d4e&action=win', { winnerUrl: 'https://rival.test/page' });
  assert.equal(r.status, 502);
  assert.equal(r.body.ok, false);
  assert.match(r.body.message, /rival\.test\/page/);
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_alerts WHERE kind = 'prompt-win'`))[0]!.n), 0);
  assert.equal(await monidMicro(q), 1000, 'only our page read was paid for');
  // A Gemini reply that is not JSON also stores nothing.
  const t = await losingSetup(script([], { '/google/gemini': done({ text: 'no idea' }, 150) }));
  const bad = await t.call('POST', '?id=pa1b2c3d4e&action=win', { winnerUrl: 'https://rival.test/page' });
  assert.equal(bad.status, 502);
  assert.equal(Number((await t.q(`SELECT count(*)::int AS n FROM a_alerts`))[0]!.n), 0);
});

test('a compare stops at the cap and without a key', async () => {
  const capped = await losingSetup(script([]), { ANALYTICS_MONID_MONTHLY_CAP: '0.001' });
  assert.equal((await capped.call('POST', '?id=pa1b2c3d4e&action=win', { winnerUrl: 'https://rival.test/page' })).status, 409);
  const nokey = await losingSetup(script([]), { MONID_API_KEY: '' });
  assert.equal((await nokey.call('POST', '?id=pa1b2c3d4e&action=win', { winnerUrl: 'https://rival.test/page' })).status, 409);
  assert.equal((await nokey.call('POST', '?id=pa1b2c3d4e&action=win', { winnerUrl: 'not a url' })).status, 400);
  assert.equal((await nokey.call('POST', '?id=pnope1234&action=win', { winnerUrl: 'https://rival.test/page' })).status, 404);
});

test('dismiss hides the card', async () => {
  const { call } = await losingSetup(script([]));
  await call('POST', '?id=pa1b2c3d4e&action=win', { winnerUrl: 'https://rival.test/page' });
  assert.equal((await call('POST', '?id=pa1b2c3d4e&action=dismiss', { winnerUrl: 'https://rival.test/page' })).status, 200);
  const G = (await call('GET')).body;
  assert.equal(G.losing[0].dismissed, true);
  assert.equal(G.wins.pa1b2c3d4e, undefined);
});

test('list_alerts leaves these rows out', async () => {
  const { q, env } = await setup();
  await q(`INSERT INTO a_alerts (kind, identity, detail) VALUES ('prompt-win', 'prompt-win:p:u', '{}'), ('audit-intended', 'audit-intended:d:k', '{}'), ('ranking-drop', 'ranking-drop:x', '{}')`);
  const KEY = 'mcp-key-for-tests-0123456789-abcdefgh';
  const e = makeEnv(q, { ANALYTICS_MCP_KEY: KEY }, { now: NOW });
  void env;
  const res = await handle(new Request(`${SITE}/admin/api/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_alerts', arguments: {} } }) }), e);
  const body = await res.json() as any;
  const alerts = JSON.parse(body.result.content[0].text).alerts;
  assert.deepEqual(alerts.map((a: any) => a.kind), ['ranking-drop']);
});
