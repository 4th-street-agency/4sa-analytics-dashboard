import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embed, DIMENSIONS, GEMINI_MODEL, OPENAI_MODEL } from '../server/embed.ts';
import { chunkWords, indexJob, readPage, similar } from '../server/content-index.ts';
import { jobIds, runJobNow } from '../server/jobs.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, SITE, type Clock } from './helpers.ts';

// ---------- A fake site and a fake embeddings API ----------
// Pages are about one topic each. A text embeds to a mostly empty vector with a weight on each topic word it contains,
// which is enough to tell "garage door" from "roof" from "pool", and is 1536 long like the real thing.
const TOPICS = ['garage', 'roof', 'pool'];
const vec = (text: string): number[] => { const v = new Array(DIMENSIONS).fill(0); TOPICS.forEach((t, i) => { v[i] = (text.toLowerCase().match(new RegExp(t, 'g')) || []).length; }); v[10] = 0.01; return v; };
const words = (topic: string, n: number) => Array.from({ length: n }, (_, i) => `${topic} word${i}`).join(' ');
const page = (title: string, body: string, extra = '') => `<html><head><title>${title}</title><script>var secret = 'script text';</script></head><body><nav>Menu Home Contact</nav><main><h1>${title}</h1><p>${body}</p></main><footer>Footer text</footer>${extra}</body></html>`;
const sitemap = (...paths: string[]) => `<?xml version="1.0"?><urlset>${paths.map(p => `<url><loc>${p.startsWith('http') ? p : 'https://sample.test' + p}</loc></url>`).join('')}</urlset>`;

interface Site { pages: Record<string, string | number>; sitemap: string | number; embedCalls: Array<{ host: string; key: string | null; body: any }>; embedStatus: number; fetched: string[] }
function makeSite(over: Partial<Site> = {}): Site {
  return { pages: {
    '/': page('Home', words('garage', 40) + ' ' + words('roof', 10)),
    '/garage': page('Garage doors', words('garage', 60)),
    '/roof': page('Roofing', words('roof', 60)),
    '/pool': page('Pools', words('pool', 60)) },
  sitemap: sitemap('/', '/garage', '/roof', '/pool'), embedCalls: [], embedStatus: 200, fetched: [], ...over };
}
function fakeFetch(site: Site): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url)), h = new Headers(init?.headers);
    if (u.hostname === 'api.openai.com' || u.hostname === 'generativelanguage.googleapis.com') {
      const body = JSON.parse(String(init?.body));
      site.embedCalls.push({ host: u.hostname, key: h.get('authorization') || h.get('x-goog-api-key'), body });
      if (site.embedStatus !== 200) return new Response(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-test-openai-key-123.' } }), { status: site.embedStatus });
      if (u.hostname === 'api.openai.com') return new Response(JSON.stringify({ data: (body.input as string[]).map((t, i) => ({ index: i, embedding: vec(t) })).reverse() }));
      return new Response(JSON.stringify({ embeddings: body.requests.map((r: any) => ({ values: vec(r.content.parts[0].text) })) }));
    }
    site.fetched.push(u.pathname);
    if (u.pathname === '/sitemap.xml') return typeof site.sitemap === 'number' ? new Response('', { status: site.sitemap }) : new Response(site.sitemap, { headers: { 'content-type': 'application/xml' } });
    const p = site.pages[u.pathname];
    return p === undefined ? new Response('', { status: 404 }) : typeof p === 'number' ? new Response('', { status: p }) : new Response(p, { headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
}
async function setup(site = makeSite(), over: Partial<Env> = { OPENAI_API_KEY: 'sk-test-openai-key-123' }) {
  const { q } = await newDb(), clock: Clock = { now: new Date(NOW) };
  const env = makeEnv(q, { fetch: fakeFetch(site), sleep: async () => {}, ...over }, clock);
  const req = new Request(`${SITE}/admin/api/cron`);
  const index = async () => runJobNow(q, env, req, 'content-index');
  const rows = async () => (await q(`SELECT url, chunk, model, text FROM a_content_chunks ORDER BY url, chunk`, [])) as Array<{ url: string; chunk: number; model: string; text: string }>;
  return { q, env, site, clock, index, rows };
}

test('embeddings: OpenAI first, else Gemini, both at 1536 dimensions, null without a key, and the key never in an error', async () => {
  const site = makeSite();
  const { q } = await newDb();
  const both = makeEnv(q, { OPENAI_API_KEY: 'sk-test-openai-key-123', GEMINI_API_KEY: 'gm-test-key', fetch: fakeFetch(site) });
  const a = (await embed(both, ['garage door', 'roof']))!;
  assert.equal(a.model, OPENAI_MODEL);
  assert.equal(a.vectors.length, 2);
  assert.ok(a.vectors.every(v => v.length === DIMENSIONS && Math.abs(Math.hypot(...v) - 1) < 1e-9), 'unit length');
  assert.deepEqual([site.embedCalls[0]!.host, site.embedCalls[0]!.key, site.embedCalls[0]!.body.dimensions], ['api.openai.com', 'Bearer sk-test-openai-key-123', 1536]);
  assert.ok(a.vectors[0]![0]! > a.vectors[1]![0]!, 'the answer is read in the order of the texts, though the API sent it reversed');
  const g = (await embed(makeEnv(q, { GEMINI_API_KEY: 'gm-test-key', fetch: fakeFetch(site) }), ['pool']))!;
  assert.equal(g.model, GEMINI_MODEL);
  assert.deepEqual([site.embedCalls[1]!.host, site.embedCalls[1]!.key, site.embedCalls[1]!.body.requests[0].outputDimensionality], ['generativelanguage.googleapis.com', 'gm-test-key', 1536]);
  assert.equal(await embed(makeEnv(q, { fetch: fakeFetch(site) }), ['x']), null, 'no key, no call');
  assert.equal(site.embedCalls.length, 2);
  site.embedStatus = 401;
  await assert.rejects(embed(both, ['x']), (e: Error) => /refused the request \(401\)/.test(e.message) && !e.message.includes('sk-test-openai-key-123'));
  const short = makeEnv(q, { OPENAI_API_KEY: 'sk-test-openai-key-123', fetch: (async () => new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 2, 3] }] }))) as typeof fetch });
  await assert.rejects(embed(short, ['x']), /3 dimensions, not 1536/);
});

test('without a key the job is disabled and similar returns an empty list', async () => {
  const { q, env, site, index } = await setup(makeSite(), {});
  assert.ok(jobIds().includes('content-index'));
  assert.deepEqual([indexJob.id, indexJob.every, indexJob.enabled(env)], ['content-index', 'weekly', false]);
  assert.equal(indexJob.enabled({ ...env, GEMINI_API_KEY: 'gm-test-key' }), true, 'either key turns it on');
  const r = await index();
  assert.deepEqual([r.ran, r.note], [false, 'Off until its settings are set.']);
  assert.deepEqual(await similar(q, env, 'garage door repair', 3), []);
  assert.deepEqual([site.fetched.length, site.embedCalls.length], [0, 0], 'nothing was fetched or embedded');
});

test('the job reads the sitemap, chunks pages at about 800 words, and stores them under the model', async () => {
  const long = page('Guide', words('garage', 900) + ' ' + words('roof', 800));   // 3400 words
  const site = makeSite({ pages: { '/': page('Home', words('garage', 40)), '/guide': long, '/tiny': page('Tiny', 'Hello there'), '/gone': 404, '/files': 'x' },
    sitemap: `<urlset>${['/', '/guide', '/tiny', '/gone', 'https://other.example/x', '/brochure.pdf', '/guide#top'].map(p => `<url><loc>${p.startsWith('http') ? p : 'https://sample.test' + p}</loc></url>`).join('')}</urlset>` });
  const { q, index, rows } = await setup(site);
  const r = await index();
  assert.deepEqual([r.ran, r.error, r.more], [true, null, false]);
  const got = await rows();
  assert.deepEqual([...new Set(got.map(x => x.url))], ['https://sample.test/', 'https://sample.test/guide'], 'a page with too little text, a 404, another host and a pdf are not indexed');
  const guide = got.filter(x => x.url.endsWith('/guide'));
  assert.deepEqual(guide.map(x => x.text.split(/\s+/).length - 1), [800, 800, 800, 800, 201], '800 words a chunk after the one word title (the page repeats it as its heading, so 3401 words)');
  assert.ok(guide.every(x => x.model === OPENAI_MODEL && x.text.startsWith('Guide\n\n')));
  assert.ok(!got.some(x => /secret|Menu Home|Footer text/.test(x.text)), 'scripts, menus and footers are left out');
  assert.match(String(r.note), /2 pages indexed, 6 chunks/);
  assert.equal((await q(`SELECT count(*)::int AS n FROM a_content_chunks WHERE array_length(embedding, 1) = 1536`, []))[0]!.n, 6);
  assert.deepEqual(chunkWords('T', words('a', 1700)).map(c => c.split(/\s+/).length - 1), [800, 800, 800, 800, 200]);
  assert.deepEqual(readPage('<title>A &amp; B</title><body><script>x()</script><p>Hi&nbsp;there &#169; <b>you</b></p></body>'), { title: 'A & B', text: 'Hi there © you' });
});

test('similar returns the closest pages and never mixes models', async () => {
  const { q, env, rows, index } = await setup();
  await index();
  assert.equal((await rows()).length, 4);
  // A decoy from another model whose vector is exactly the query's: it must not be returned.
  const decoy = vec('garage garage garage'), unit = decoy.map(x => x / Math.hypot(...decoy));
  await q(`INSERT INTO a_content_chunks (url, chunk, text, model, embedding) VALUES ('https://sample.test/decoy', 0, 'decoy', 'some-other-model', $1::real[])`, [unit]);
  const hits = await similar(q, env, 'garage garage garage', 3);
  assert.equal(hits.length, 3);
  assert.deepEqual(hits.slice(0, 2).map(h => h.url), ['https://sample.test/garage', 'https://sample.test/'], 'the garage page, then the home page that is mostly about garages');
  assert.ok(!hits.some(h => h.url.endsWith('/decoy')), 'a vector from another model is not compared');
  assert.ok(hits[0]!.score > hits[1]!.score && hits.every(h => h.score >= 0 && h.score <= 1), 'best first, scored 0 to 1');
  assert.deepEqual((await similar(q, env, 'roof', 1)).map(h => h.url), ['https://sample.test/roof']);
  assert.equal((await similar(q, env, 'garage', 0)).length, 0);
  // Switch to Gemini: the index holds only OpenAI vectors, so nothing is comparable until the pages are re-embedded.
  const gem = { ...env, OPENAI_API_KEY: undefined, GEMINI_API_KEY: 'gm-test-key' } as Env;
  assert.deepEqual(await similar(q, gem, 'garage garage garage', 3), []);
  // A provider failure reads as no matches, not as a crash.
  const down = { ...env, fetch: (async () => new Response('{}', { status: 500 })) as typeof fetch } as Env;
  assert.deepEqual(await similar(q, down, 'garage', 3), []);
});

test('a re-index replaces a page\'s chunks, and a page that left the sitemap leaves the index', async () => {
  const site = makeSite({ pages: { '/': page('Home', words('garage', 1700)), '/roof': page('Roofing', words('roof', 60)), '/old': page('Old', words('pool', 60)) }, sitemap: sitemap('/', '/roof', '/old') });
  const { q, clock, index, rows } = await setup(site);
  await index();
  let got = await rows();
  assert.deepEqual(got.filter(x => x.url === 'https://sample.test/').map(x => x.chunk), [0, 1, 2, 3, 4], 'a 3400 word page');
  assert.ok(got.some(x => x.url.endsWith('/old')));
  // A day later nothing is due: no page is fetched again.
  clock.now = new Date(NOW.getTime() + 86_400_000);
  site.fetched.length = 0; site.embedCalls.length = 0;
  await q(`UPDATE a_jobs SET lease_until = NULL`, []);
  assert.match(String((await index()).note), /0 pages indexed.*3 of 3 current/);
  assert.deepEqual([site.fetched.filter(p => p !== '/sitemap.xml'), site.embedCalls.length], [[], 0]);
  // A week later the home page is shorter, and /old has left the sitemap.
  clock.now = new Date(NOW.getTime() + 8 * 86_400_000);
  site.pages['/'] = page('Home now', words('garage', 100));
  site.sitemap = sitemap('/', '/roof');
  const r = await index();
  assert.equal(r.error, null);
  got = await rows();
  assert.deepEqual(got.filter(x => x.url === 'https://sample.test/').map(x => [x.chunk, x.text.startsWith('Home now\n\n')]), [[0, true]], 'one chunk now, the other four are gone');
  assert.ok(!got.some(x => x.url.endsWith('/old')), 'a page the sitemap no longer lists is removed');
  assert.equal(got.filter(x => x.url.endsWith('/roof')).length, 1);
});

test('a switch of provider re-embeds, a failure is a failed run that keeps what was stored, and an unreadable sitemap deletes nothing', async () => {
  const { q, env, site, index, rows } = await setup();
  await index();
  const before = (await rows()).length;
  // Gemini key only: every page is stale (another model), so each is embedded again under Gemini.
  const gem = { ...env, OPENAI_API_KEY: undefined, GEMINI_API_KEY: 'gm-test-key' } as Env;
  await q(`UPDATE a_jobs SET lease_until = NULL`, []);
  const r = await runJobNow(q, gem, new Request(`${SITE}/admin/api/cron`), 'content-index');
  assert.equal(r.error, null);
  assert.ok((await rows()).every(x => x.model === GEMINI_MODEL) && (await rows()).length === before);
  assert.equal((await similar(q, gem, 'pool', 1))[0]!.url, 'https://sample.test/pool');
  // The provider refuses: the run fails, says why without the key, and the stored chunks stay.
  site.embedStatus = 401;
  await q(`UPDATE a_jobs SET lease_until = NULL`, []);
  const bad = await runJobNow(q, env, new Request(`${SITE}/admin/api/cron`), 'content-index');
  assert.match(String(bad.error), /refused the request \(401\)/);
  assert.ok(!String(bad.error).includes('sk-test-openai-key-123'));
  assert.equal((await q(`SELECT error FROM a_jobs WHERE id = 'content-index'`, []))[0]!.error, bad.error, 'the Embeddings row reads the job\'s error');
  assert.equal((await rows()).length, before);
  // The sitemap cannot be read: a failed run, and no page is deleted for being missing from it.
  site.embedStatus = 200; site.sitemap = 503;
  await q(`UPDATE a_jobs SET lease_until = NULL`, []);
  const nosm = await runJobNow(q, env, new Request(`${SITE}/admin/api/cron`), 'content-index');
  assert.match(String(nosm.error), /sitemap.*could not be read \(503\)/);
  assert.equal((await rows()).length, before);
});
