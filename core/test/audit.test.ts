// The AI audit (Workstream 4, Task 4.2): queueing and labels, the steps across cron runs, a failed crawl step, the
// pillar math against the Search Dashboard's weights, AI visibility through Monid with failed answers ignored, the
// shared Monid cap, the reads and the Markdown report, and Run now under the cron's lease. Firecrawl, PageSpeed, Monid
// and the audited site's own pages are answered by a fake env.fetch; nothing leaves the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audit, auditJob, AUDIT_FORMULA_VERSION, CONCURRENCY, createAudit, getAudit, listAudits, pagesToGrade, rollup, SITE_PILLAR_LABEL, SITE_WEIGHTS, suggestAuditPrompts } from '../server/audit.ts';
import { gradePage, normalDomain, parseRobots, isBlocked, visibleTextLength } from '../server/audit-checks.ts';
import { FIRECRAWL, type FcPage } from '../server/firecrawl.ts';
import { cron, runJobNow } from '../server/jobs.ts';
import { MONID } from '../server/monid.ts';
import { PAGESPEED } from '../server/pagespeed.ts';
import { record } from '../server/spend.ts';
import type { Env, Query } from '../server/shared.ts';
import { makeEnv, newDb, NOW, signIn, SITE } from './helpers.ts';

// ---------- A fixed page, graded by hand with the Search Dashboard's formulas ----------
const FILLER = Array.from({ length: 330 }, (_, i) => ['alpha', 'beta', 'gamma', 'delta'][i % 4]).join(' ');
const FIXED_MD = `# Services

## What is a sample service?

Sample Co is a studio that we run. About 40 percent of clients come back. ${FILLER}

## How much does it cost?

- one item
- two item
- three item
`;
const FIXED_HTML = `<html lang="en"><head><title>Sample services and pricing</title>
<meta name="viewport" content="width=device-width">
<link rel="canonical" href="https://sample.test/services">
<meta property="og:title" content="Services"><meta property="og:description" content="Our services"><meta property="og:image" content="https://sample.test/og.png">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"LocalBusiness","name":"Sample Co"}</script>
</head><body><h1>Services</h1><h2>What is a sample service?</h2><h2>How much does it cost?</h2>
<img src="a.png" alt="A photo"><img src="b.png">
<a href="/about">About</a><a href="https://sample.test/work">Work</a><a href="https://www.sample.test/contact">Contact</a><a rel="author" href="/team">Team</a>
<a href="https://other.example/study">Study</a><p>${FIXED_MD}</p></body></html>`;
const fixedPage = (url = 'https://sample.test/services'): FcPage => ({ url, status: 200, html: FIXED_HTML, markdown: FIXED_MD, title: 'Sample services and pricing', meta: { description: 'd'.repeat(100), robots: '' }, links: [] });

test('pillar scores match the Search Dashboard\'s weights on a fixed page', () => {
  const g = gradePage(fixedPage(), { ok: true, status: 200, html: FIXED_HTML, textLength: visibleTextLength(FIXED_HTML) });
  // content: title 100, description 100, headings 100, 368 words 85, 2 question headings 60, 3 list items 70,
  // stats and a citation 100, 4 internal links 75, 1 external link 70: 760 / 9 = 84.
  // technical: canonical 100, 1 schema type 70, Open Graph 100, HTTPS 100, robots 100, lang 100, viewport 100,
  // alt on 1 of 2 images 50, no hints 60, 200 status 100: 880 / 10 = 88.
  // crawlers: all of it in the raw HTML 100, no noai 100. aiOptimization: speakable 40, author 100, no date 20,
  // 2 definitions 60, no comparison 50, first hand 100: 370 / 6 = 62.
  assert.deepEqual(g.pillars, { renderability: 100, structuredData: 70, answerability: 84, eeat: 62, technical: 88 });
  // (100 x 30 + 70 x 20 + 84 x 25 + 62 x 12 + 88 x 13) / 100 = 83.88
  assert.deepEqual([g.score, g.grade, g.wordCount], [84, 'B', 368]);
  assert.deepEqual(g.findings.map(f => `${f.kind} ${f.severity}`), ['freshness medium', 'speakable low', 'image-alt low']);
  assert.equal(AUDIT_FORMULA_VERSION, 2);
  assert.equal(CONCURRENCY, 4);
  assert.deepEqual(SITE_WEIGHTS, { aiAccess: 18, aiVisibility: 18, renderability: 16, structuredData: 13, answerability: 13, performance: 12, eeat: 5, technical: 5 });
  assert.equal(SITE_PILLAR_LABEL.renderability, 'Machine readability');
  // The site score: a weighted average over the pillars that have a number. Speed still missing is left out, not 0.
  const scores = { aiAccess: 100, aiVisibility: 40, renderability: 100, structuredData: 70, answerability: 84, eeat: 62, technical: 88 };
  assert.equal(rollup(scores), 78, '6872 / 88');
  assert.equal(rollup({ ...scores, performance: 50 }), 75, '7472 / 100');
  assert.equal(rollup({ ...scores, aiVisibility: null }), 88, 'AI visibility not measured: left out, 6152 / 70');
  assert.equal(rollup({}), 0);
  // JavaScript only: the raw HTML has almost none of the text, which is the headline finding.
  const js = gradePage(fixedPage(), { ok: true, status: 200, html: '<div id="root"></div>', textLength: 0 });
  assert.equal(js.pillars.renderability, 50);
  assert.equal(js.findings[0]!.kind, 'renders-without-js');
  assert.match(js.findings[0]!.message, /effectively empty without JavaScript/);
  // robots.txt: consecutive user agents share one block; a named group wins over the wildcard.
  const g2 = parseRobots('User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n\nUser-agent: *\nAllow: /');
  assert.deepEqual([isBlocked(g2, 'GPTBot'), isBlocked(g2, 'ClaudeBot'), isBlocked(g2, 'PerplexityBot')], [true, true, false]);
});

// ---------- The fake world ----------
type Reply = { status?: number; body: Record<string, unknown> };
let runN = 0;
const answer = (text: string, urls: string[], cost: number): Reply => ({ body: { runId: 'r' + (++runN), status: 'COMPLETED', providerResponse: { httpStatus: 200 }, billing: { reportedCost: { value: cost, unit: 'MICRO_DOLLAR' } },
  output: { success: true, result: { text, sources: urls.map((url, i) => ({ position: i + 1, url, label: `Source ${i + 1}`, footnote: false })) } } } });
const provider503: Reply = { body: { runId: 'r503', status: 'COMPLETED', output: null, providerResponse: { httpStatus: 503 }, billing: { reportedCost: { value: 0, unit: 'MICRO_DOLLAR' } } } };
const PRICE: Record<string, number> = { '/chatgpt/ask': 5600, '/gemini/ask': 4800, '/google/ai-mode': 150 };

interface Pg { html: string; md: string; title?: string; description?: string; status?: number; raw?: string; fail?: boolean }
interface World {
  pages: Record<string, Pg>; mapFails: number; robots: string;
  monid: Record<string, (prompt: string) => Reply>; monidCalls: string[]; psi: string[]; scrapes: string[]; selfCalls: number; raw: string[];
}
const plain = (path: string, title: string): Pg => ({ html: `<html lang="en"><head><meta name="viewport" content="width=device-width"></head><body><h1>${title}</h1><h2>More</h2><p>${FILLER}</p></body></html>`, md: `# ${title}\n\n${FILLER}`, title, description: 'x'.repeat(90) });
function world(): World {
  return {
    pages: {
      'https://sample.test': plain('/', 'Sample Co home page'),
      'https://sample.test/services': { html: FIXED_HTML, md: FIXED_MD, title: 'Sample services and pricing', description: 'd'.repeat(100) },
      'https://sample.test/app': { ...plain('/app', 'The app page title'), raw: '<html><body><div id="root"></div><script>window.x = 1</script></body></html>' },
      'https://sample.test/broken': { ...plain('/broken', 'Broken'), fail: true },
      'https://sample.test/logo.png': plain('/logo.png', 'An image'),
      'https://other.example/x': plain('/x', 'Elsewhere')
    },
    mapFails: 0, robots: 'User-agent: *\nAllow: /\nSitemap: https://sample.test/sitemap.xml',
    monid: {
      '/chatgpt/ask': () => answer('Sample Co is a good choice. <b>Bold</b> claims too.', ['https://sample.test/services', 'https://rival.example/'], 5600),
      '/gemini/ask': () => provider503,
      '/google/ai-mode': () => answer('Try rival studios in town.', ['https://rival.example/a'], 150)
    },
    monidCalls: [], psi: [], scrapes: [], selfCalls: 0, raw: []
  };
}
const res = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' } });
function fakeFetch(w: World): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), method = init?.method || 'GET';
    if (url === `${SITE}/admin/api/cron`) { w.selfCalls++; return res({ ok: true }); }
    if (url.startsWith(FIRECRAWL)) {
      const b = JSON.parse(String(init?.body || '{}'));
      if (url === `${FIRECRAWL}/map`) {
        if (w.mapFails > 0) { w.mapFails--; return res({ success: false, error: 'Internal error' }, 500); }
        return res({ success: true, links: Object.keys(w.pages).map(u => ({ url: u === 'https://sample.test' ? 'https://sample.test/' : u })) });
      }
      if (url === `${FIRECRAWL}/scrape`) {
        const key = String(b.url).replace(/\/$/, ''), p = w.pages[key] || w.pages[String(b.url)];
        w.scrapes.push(key);
        if (!p || p.fail) return res({ success: false, error: 'Could not scrape' }, 500);
        return res({ success: true, data: { markdown: p.md, rawHtml: p.html, links: [], metadata: { sourceURL: b.url, statusCode: p.status ?? 200, title: p.title ?? '', description: p.description ?? '' } } });
      }
    }
    if (url.startsWith(PAGESPEED)) { w.psi.push(new URL(url).searchParams.get('url')!); return res({ lighthouseResult: { categories: { performance: { score: 0.5 } }, audits: {} } }); }
    if (url === `${MONID}/run` && method === 'POST') {
      const b = JSON.parse(String(init?.body));
      w.monidCalls.push(String(b.endpoint));
      const prompt = String(b.input.prompt ?? b.input.query);
      const r = w.monid[String(b.endpoint)]!(prompt);
      return res(r.body, r.status ?? 200);
    }
    // The audited site itself, fetched plain.
    w.raw.push(url);
    const u = new URL(url);
    if (u.hostname === 'sample.test' || u.hostname === 'rival.example') {
      if (u.pathname === '/robots.txt') return res(w.robots);
      if (u.pathname === '/sitemap.xml') return res('<urlset><url><loc>https://sample.test/</loc></url><url><loc>https://sample.test/services</loc></url></urlset>');
      const p = w.pages[url.replace(/\/$/, '')];
      if (p) return res(p.raw ?? p.html);
    }
    return res('not found', 404);
  }) as typeof fetch;
}

async function setup(over: Partial<Env> = {}) {
  const { q } = await newDb();
  const w = world();
  const env = makeEnv(q, { FIRECRAWL_API_KEY: 'fc-test-key', MONID_API_KEY: 'monid-test-key', CRON_SECRET: 'cron-secret-value', fetch: fakeFetch(w), sleep: async () => {}, ...over });
  const cookie = await signIn(env);
  return { q, w, env, cookie };
}
const post = (env: Env, cookie: string, body: unknown, qs = '', origin = SITE) => audit(new Request(`${SITE}/admin/api/ai/audit${qs}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env);
const get = async (env: Env, cookie: string, qs = '') => { const r = await audit(new Request(`${SITE}/admin/api/ai/audit${qs}`, { headers: { cookie } }), env); return { status: r.status, body: await r.json() as any }; };
const row = async (q: Query, id: number) => (await q(`SELECT status, step, progress, result, cost_micro, finished_at, error FROM a_audits WHERE id = $1::bigint`, [id]))[0] as any;
const req = () => new Request(`${SITE}/admin/api/ai/audit?action=run`);
const tick = async (env: Env) => (await (await cron(new Request(`${SITE}/admin/api/cron`, { headers: { authorization: 'Bearer cron-secret-value' } }), env)).json()) as any;

test('POST ai/audit queues an audit labeled as this site, a competitor, or Other site', async () => {
  const { q, env, cookie } = await setup();
  await q(`INSERT INTO a_competitors (domain, name, aliases, added_by) VALUES ('rival.example', 'Rival Studio', '{Rival}', 'person@sample.test')`);
  await q(`INSERT INTO a_prompts (id, text, engines, active, created_by, created_at) VALUES ('pabc1234', 'who makes the best sample videos', '{chatgpt}', true, 'person@sample.test', now())`);
  const mk = async (domain: string, prompts?: unknown) => { const r = await post(env, cookie, prompts === undefined ? { domain } : { domain, prompts }); return { status: r.status, body: await r.json() as any }; };
  const own = await mk('https://www.Sample.test/about');
  assert.deepEqual([own.status, own.body.audit.domain, own.body.audit.kind, own.body.audit.label, own.body.audit.status], [201, 'sample.test', 'site', 'This site', 'queued']);
  const r1 = (await row(q, own.body.audit.id)).result;
  assert.deepEqual(r1.ai.prompts, ['who makes the best sample videos'], 'the site\'s target prompts by default');
  assert.deepEqual(r1.ai.engines, ['chatgpt', 'gemini', 'ai-mode']);
  assert.ok(r1.names.includes('Sample Co') && r1.names.includes('sample.test'));
  const rival = await mk('rival.example', 'which studio is best for sample videos\nwho films sample videos near me');
  assert.deepEqual([rival.status, rival.body.audit.kind, rival.body.audit.label], [201, 'competitor', 'Rival Studio']);
  assert.deepEqual((await row(q, rival.body.audit.id)).result.names, ['Rival Studio', 'Rival', 'rival.example']);
  const other = await mk('elsewhere.example');
  assert.deepEqual([other.body.audit.kind, other.body.audit.label], ['other', 'Other site']);
  assert.equal((await mk('another.example')).status, 409, 'three waiting is the most');
  assert.equal((await mk('sample.test')).status, 409, 'the same domain is already waiting');
  for (const bad of ['localhost', '10.0.0.1', 'http://192.168.1.1/', 'intranet.local', 'printer.internal', '', 'a b.com', 42]) {
    const r = await mk(bad as string);
    assert.deepEqual([r.status, r.body.field], [400, 'domain'], String(bad));
  }
  assert.equal(normalDomain('HTTPS://WWW.Example.COM/path?x=1'), 'example.com');
  // No public link: every read needs a session, a write needs this site's own page, and nothing else is a route.
  assert.equal((await audit(new Request(`${SITE}/admin/api/ai/audit?id=${own.body.audit.id}`), env)).status, 401);
  assert.equal((await post(env, cookie, { domain: 'x.example' }, '', 'https://evil.example')).status, 403);
  assert.equal((await post(env, cookie, {}, '?action=share')).status, 400);
  // Neither route: no Monid key and no Firecrawl key.
  const off = await setup({ FIRECRAWL_API_KEY: undefined, MONID_API_KEY: undefined });
  const locked = await post(off.env, off.cookie, { domain: 'sample.test' });
  assert.equal(locked.status, 409);
  assert.match(((await locked.json()) as any).message, /MONID_API_KEY.*FIRECRAWL_API_KEY/);
  assert.equal(auditJob.every, 'continuous');
  assert.equal(auditJob.enabled(off.env), false);
});

test('an audit finishes across several cron runs and survives a failure in the crawl step', async (t) => {
  const { q, w, env, cookie } = await setup();
  w.mapFails = 2;
  const created = await (await post(env, cookie, { domain: 'sample.test', prompts: ['which studio is best for sample videos'] })).json() as any;
  const id = created.audit.id;
  const t0 = Date.now();
  const first = (await tick(env)).ran.find((r: any) => r.id === 'audit');
  const after1 = await row(q, id);
  assert.deepEqual([first.more, first.error, after1.status, after1.step, after1.progress], [true, null, 'running', 'crawl', 5], 'signals done, the crawl failed once and waits for a retry');
  assert.equal(w.selfCalls, 1, 'work is left, so the cron calls itself');
  assert.ok(after1.result.signals.robots.found);
  const t1 = Date.now();
  const second = (await tick(env)).ran.find((r: any) => r.id === 'audit');
  const done = await row(q, id);
  t.diagnostic(`cron run 1: signals, crawl failed once (${t1 - t0} ms). cron run 2: crawl failed again and skipped, pillars, PageSpeed, AI visibility, report (${Date.now() - t1} ms)`);
  assert.deepEqual([second.more, done.status, done.progress, !!done.finished_at], [false, 'done', 100, true]);
  const rep = done.result.report;
  assert.match(rep.notes[0], /^The crawl step failed: The site's pages could not be listed: Firecrawl answered 500: Internal error\. Page pillars are left out of the score\.$/);
  const by = Object.fromEntries(rep.pillars.map((p: any) => [p.id, p.score]));
  assert.deepEqual([by.renderability, by.answerability, by.performance, typeof by.aiAccess, typeof by.aiVisibility], [null, null, 50, 'number', 'number']);
  assert.equal(rep.score, rollup(by), 'the score is the rollup of what was measured');
  assert.deepEqual(w.psi, ['https://sample.test/'], 'no graded pages: PageSpeed on the home page');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM a_audit_pages`))[0]!.n), 0);
  // The next cron has nothing to do.
  assert.equal((await tick(env)).ran.find((r: any) => r.id === 'audit').more, false);
});

test('a crawl grades pages in steps, writes progress, and the report rolls up the pillars', async (t) => {
  const { q, w, env, cookie } = await setup();
  await q(`INSERT INTO a_prompts (id, text, engines, active, created_by, created_at) VALUES ('pabc1234', 'who makes the best sample videos', '{chatgpt}', true, 'person@sample.test', now())`);
  const id = ((await (await post(env, cookie, { domain: 'sample.test' })).json()) as any).audit.id;
  const t0 = Date.now();
  // A short run: everything but PageSpeed, which needs 95 seconds left to start.
  const r1 = await runJobNow(q, env, req(), 'audit', 70_000);
  const a1 = await row(q, id);
  assert.deepEqual([r1.more, a1.status, a1.step, a1.progress], [true, 'running', 'pagespeed', 72]);
  assert.match(String(r1.note), /Measuring page speed, 0 of 3/);
  assert.deepEqual(w.scrapes.sort(), ['https://sample.test', 'https://sample.test/app', 'https://sample.test/broken', 'https://sample.test/services'], 'same host only, no image files');
  const t1 = Date.now();
  const r2 = await runJobNow(q, env, req(), 'audit');
  t.diagnostic(`run 1 (70 s budget): signals, crawl of 4 pages, pillars (${t1 - t0} ms). run 2: PageSpeed for 3 pages, AI visibility, report (${Date.now() - t1} ms)`);
  const a2 = await row(q, id);
  assert.deepEqual([r2.more, a2.status], [false, 'done']);
  const rep = a2.result.report;
  assert.deepEqual([rep.pagesGraded, rep.pagesFailed, rep.discovered, rep.speedMeasured], [3, 1, 4, 3]);
  assert.match(rep.notes.join(' '), /1 of 4 pages could not be read/);
  const js = rep.headline.find((f: any) => f.kind === 'renders-without-js');
  assert.ok(js && js.pageCount === 1 && /^1 page: This page is effectively empty without JavaScript/.test(js.message) && js.pages[0].url === 'https://sample.test/app', JSON.stringify(js));
  const pages = await q(`SELECT url, score, pillars FROM a_audit_pages WHERE audit_id = $1::bigint ORDER BY url`, [id]);
  const services = pages.find(p => p.url === 'https://sample.test/services')!;
  assert.deepEqual([(services.pillars as any).scores, services.score], [{ renderability: 100, structuredData: 70, answerability: 84, eeat: 62, technical: 88 }, 84], 'the fixed page grades the same in the job');
  const by = Object.fromEntries(rep.pillars.map((p: any) => [p.id, p.score]));
  const avg = (k: string) => Math.round(pages.reduce((s, p) => s + (p.pillars as any).scores[k], 0) / pages.length);
  assert.deepEqual([by.renderability, by.technical, by.performance], [avg('renderability'), avg('technical'), 50]);
  assert.equal(rep.score, rollup(by));
  assert.equal(rep.formulaVersion, 2);
  assert.equal(Number(a2.cost_micro), 5750, 'what the AI calls cost: 5600 + 150, the failed Gemini calls cost nothing');
});

test('the AI visibility pillar ignores failed answers', async () => {
  const { q, w, env, cookie } = await setup();
  const id = ((await (await post(env, cookie, { domain: 'sample.test', prompts: ['which studio is best for sample videos', 'who films sample videos near me'] })).json()) as any).audit.id;
  await runJobNow(q, env, req(), 'audit');
  const ai = (await row(q, id)).result.report.ai;
  // 2 prompts x 3 engines. ChatGPT cites and names the site, Google AI Mode does neither, Gemini failed both times.
  assert.deepEqual([ai.ran, ai.answered, ai.failed, ai.mentionRate, ai.citationRate, ai.score], [true, 4, 2, 0.5, 0.5, 50], 'counting failures as absent would give 33');
  assert.deepEqual(ai.byEngine.map((b: any) => [b.engine, b.answered, b.failed]), [['chatgpt', 2, 0], ['gemini', 0, 2], ['ai-mode', 2, 0]]);
  const failed = ai.prompts.find((p: any) => p.engine === 'gemini');
  assert.deepEqual([failed.ok, failed.mentioned, /answered with an error \(503\)/.test(failed.error)], [false, null, true]);
  assert.deepEqual(ai.topCompetitors, [{ domain: 'rival.example', times: 4 }]);
  assert.ok(ai.findings.some((f: any) => f.kind === 'partial-ai-check' && /2 of 6 calls failed and were left out/.test(f.message)));
  assert.equal(w.monidCalls.filter(e => e === '/gemini/ask').length, 4, 'Gemini is retried once per prompt, as for target prompts');
  // Every engine fails: the pillar is not measured and is left out of the score.
  const all = await setup();
  all.w.monid['/chatgpt/ask'] = () => provider503; all.w.monid['/google/ai-mode'] = () => provider503;
  const id2 = ((await (await post(all.env, all.cookie, { domain: 'sample.test', prompts: ['which studio is best for sample videos'] })).json()) as any).audit.id;
  await runJobNow(all.q, all.env, req(), 'audit');
  const rep = (await row(all.q, id2)).result.report;
  assert.deepEqual([rep.ai.ran, rep.ai.score, rep.pillars.find((p: any) => p.id === 'aiVisibility').score], [false, null, null]);
  assert.match(rep.ai.findings[0].message, /^AI visibility was not measured: .*It is left out of the score\.$/);
});

test('the Monid cap stops AI calls before the call that would pass it, and the report says so', async () => {
  const { q, w, env, cookie } = await setup({ ANALYTICS_MONID_MONTHLY_CAP: '0.03' });
  // Target prompts and the tone of answers spent half of this month's $0.03 already.
  await record(q, env, 'monid', 3, 15_000);
  const id = ((await (await post(env, cookie, { domain: 'sample.test', prompts: ['which studio is best for sample videos', 'who films sample videos near me'] })).json()) as any).audit.id;
  w.monid['/gemini/ask'] = () => answer('Fine.', [], 4800);
  await runJobNow(q, env, req(), 'audit');
  const a = await row(q, id), ai = a.result.report.ai;
  // ChatGPT holds 2 tries x $0.0056 = $0.0112 of the $0.015 left; Gemini's hold would pass the cap, so it stops there.
  assert.deepEqual(ai.capped, { ran: 1, planned: 6 });
  assert.deepEqual(w.monidCalls, ['/chatgpt/ask'], 'no call after the cap');
  const capped = ai.findings.find((f: any) => f.kind === 'ai-check-capped');
  assert.equal(capped.message, 'The monthly Monid cap (ANALYTICS_MONID_MONTHLY_CAP) stopped the AI check after 1 of 6 planned calls. Rates cover only the calls that ran.');
  assert.ok(Number((await q(`SELECT micro FROM a_spend WHERE provider = 'monid'`))[0]!.micro) <= 30_000);
  const md = ((await get(env, cookie, `?id=${id}&md=1`)).body).markdown as string;
  assert.ok(md.includes('stopped the AI check after 1 of 6 planned calls'), 'the Markdown report says so too');
  // Cap already reached: no engine is asked, and the pillar is left out of the score.
  const full = await setup({ ANALYTICS_MONID_MONTHLY_CAP: '0.03' });
  await record(full.q, full.env, 'monid', 6, 30_000);
  const id2 = ((await (await post(full.env, full.cookie, { domain: 'sample.test', prompts: ['which studio is best for sample videos'] })).json()) as any).audit.id;
  await runJobNow(full.q, full.env, req(), 'audit');
  const rep = (await row(full.q, id2)).result.report;
  assert.deepEqual([full.w.monidCalls.length, rep.ai.ran, rep.pillars.find((p: any) => p.id === 'aiVisibility').score], [0, false, null]);
  assert.match(rep.ai.skipped, /monthly Monid cap \(ANALYTICS_MONID_MONTHLY_CAP\) is reached/);
});

test('reads: the list, one audit, the Markdown report, and Run now under the cron lease', async () => {
  const { q, env, cookie } = await setup();
  await q(`INSERT INTO a_competitors (domain, name, added_by) VALUES ('rival.example', 'Rival Studio', 'person@sample.test')`);
  const id = ((await (await post(env, cookie, { domain: 'sample.test', prompts: ['which studio is best for sample videos'] })).json()) as any).audit.id;
  // The cron holds the lease: Run now says so and does nothing.
  await q(`INSERT INTO a_jobs (id, lease_until) VALUES ('audit', $1::timestamptz)`, [new Date(NOW.getTime() + 60_000).toISOString()]);
  const held = await post(env, cookie, {}, '?action=run');
  assert.equal(held.status, 409);
  assert.match(((await held.json()) as any).message, /already running/);
  assert.equal((await row(q, id)).status, 'queued');
  await q(`UPDATE a_jobs SET lease_until = NULL WHERE id = 'audit'`);
  const ran = await post(env, cookie, {}, '?action=run');
  assert.deepEqual([ran.status, ((await ran.json()) as any).more], [200, false]);
  const list = (await get(env, cookie)).body;
  assert.deepEqual([list.ok, list.configured, list.site, list.competitors], [true, { firecrawl: true, monid: true }, { domain: 'sample.test' }, [{ domain: 'rival.example', name: 'Rival Studio' }]]);
  const a = list.audits[0];
  assert.deepEqual([a.id, a.status, a.step, a.progress, a.label, typeof a.score, a.grade.length], [id, 'done', 'Done', 100, 'This site', 'number', 1]);
  const one = (await get(env, cookie, `?id=${id}`)).body.audit;
  assert.deepEqual([one.report.pillars.length, one.pages.length, one.pages[0].grade.length], [8, 3, 1]);
  assert.equal(one.report.ai.prompts[0].excerpt, 'Sample Co is a good choice. <b>Bold</b> claims too.', 'stored as the text it is; the page escapes it');
  const md = (await get(env, cookie, `?id=${id}&md=1`)).body;
  assert.equal(md.filename, `ai-audit-sample.test-${NOW.toISOString().slice(0, 10)}.md`);
  for (const h of ['# AI audit: sample.test', '**Overall score: ', '## Pillars', '## Top findings', '## AI visibility', '### Transcripts', '## Pages']) assert.ok(md.markdown.includes(h), h);
  assert.ok(md.markdown.includes('&lt;b&gt;Bold&lt;/b&gt;') && !md.markdown.includes('<b>'), 'markup from an answer is escaped');
  assert.ok(!/[\u2013\u2014]/.test(md.markdown), 'no dashes');
  assert.equal((await get(env, cookie, '?id=999')).status, 404);
  assert.equal((await get(env, cookie, '?id=abc')).status, 400);
  assert.equal((await getAudit(q, 999)), null);
  assert.equal((await listAudits(q, env, req())).audits.length, 1);
  // Before the migration it says so.
  await q(`DROP TABLE a_audits`);
  const before = await get(env, cookie);
  assert.deepEqual([before.status, /database migration/.test(before.body.message)], [503, true]);
});

test('createAudit and suggestAuditPrompts for agents', async () => {
  const { q, w, env } = await setup();
  const c = await createAudit(q, env, req(), { domain: 'sample.test', prompts: ['which studio is best for sample videos'], by: 'agent' });
  assert.ok(c.ok && c.value.status === 'queued' && c.value.createdBy === 'agent');
  w.monid['/gemini/ask'] = () => answer('BUSINESS: A video studio.\nPROMPT: Who are the best video studios for small brands?\n2. Which studio films product videos well?\n- short\nPROMPT: Is Sample Co a good studio?', [], 4800);
  const s = await suggestAuditPrompts(q, env, req(), 'sample.test');
  assert.deepEqual(s, { prompts: ['Who are the best video studios for small brands?', 'Which studio films product videos well?', 'Is Sample Co a good studio?'], understanding: 'A video studio.', locality: '', error: null });
  assert.equal(Number((await q(`SELECT units FROM a_spend WHERE provider = 'monid'`))[0]!.units), 1, 'one paid call, recorded');
  assert.equal((await suggestAuditPrompts(q, env, req(), 'localhost')).error, 'Enter a public domain, for example example.com.');
  assert.deepEqual(pagesToGrade(['https://sample.test/a/b', 'https://sample.test/', 'https://sample.test/llms.txt', 'https://sample.test/site.webmanifest', 'https://sample.test/data.json?v=1', 'https://sample.test/x.pdf', 'https://cdn.example/y', 'https://sample.test/a'], 'sample.test'),
    ['https://sample.test', 'https://sample.test/a', 'https://sample.test/a/b']);
});
