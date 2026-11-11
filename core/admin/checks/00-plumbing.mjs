// The rollup's plumbing, now that every page is built: the Content group and the AI audit are in the menu, each page
// renders its title, its menu item as current and a card of its own (no stub, no "Not built yet"), with no period
// control or freshness line, and no Content page reads the period data. A page loader (Proto.addPages load) hands its
// answer to the page as ctx.x, through Proto.get's 30 second cache, which Proto.write drops.
// The mock answers every rollup read from the workstreams' fixtures when the state has plumbing set; probe swaps the
// Keywords read for a counter the loader checks read.
import path from 'node:path';
import { full as summaryFull } from '../fixtures/content-summary.mjs';
import { auditList, healthFull } from '../fixtures/health.mjs';
import { competitorsAnswer, keywordsAnswer } from '../fixtures/keywords.mjs';
import { answer as searchAnswer } from '../fixtures/search.mjs';
import { calendarAnswer, listAnswer, sampleGaps } from '../fixtures/suggestions.mjs';

const CORE = ['Summary', 'Leads', 'Traffic', 'AI search', 'Content', 'Settings'];
const PAGES = [['content', 'Content'], ['content/search', 'Search Console'], ['content/keywords', 'Keywords'], ['content/competitors', 'Competitors'],
  ['content/health', 'Site health'], ['content/suggestions', 'Suggestions'], ['content/calendar', 'Calendar'], ['ai/audit', 'AI audit']];
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

// The probe: replaces the Keywords page with one that prints ctx.x and Proto.loadError, and loads content/keywords.
// It registers on DOMContentLoaded, after every page file and before /admin/api/me answers, so the first route sees it.
const PROBE = () => document.addEventListener('DOMContentLoaded', () => {
  Proto.addPages('content', {
    pages: { keywords: ({ c, x }) => `<p class="pg-probe">${c.esc(JSON.stringify(x))} ${Proto.loadError('content', 'keywords')}</p>` },
    load: page => (page === 'keywords' ? Proto.get('content/keywords') : null)
  });
});

export function mock(ep, req, url, s, answer) {
  if (!s.plumbing) return undefined;
  const get = req.method() === 'GET';
  if (ep === 'content/keywords' && get && s.probe) {
    s.probeGets = (s.probeGets || 0) + 1;
    return s.probeStatus ? answer(s.probeStatus, { ok: false, message: 'Something went wrong.' }) : answer(200, { ok: true, probe: `answer ${s.probeGets}` });
  }
  if ((ep === 'content/keywords' || ep === 'content/competitors') && !get) return answer(200, { ok: true });
  if (!get) return undefined;
  const gaps = sampleGaps(TODAY);
  switch (ep) {
    case 'content/summary': return answer(200, summaryFull(TODAY));
    case 'content/search': return answer(200, searchAnswer('data', Number(url.searchParams.get('days')) || 28));
    case 'content/keywords': return answer(200, keywordsAnswer('live'));
    case 'content/competitors': return answer(200, competitorsAnswer('live'));
    case 'content/health': return answer(200, healthFull());
    case 'content/suggestions': return answer(200, listAnswer(gaps, TODAY));
    case 'content/calendar': return answer(200, calendarAnswer(gaps, TODAY, url.searchParams.get('month')));
    case 'ai/audit': return answer(200, auditList());
    case 'ai/answers': return answer(200, { ok: true, view: url.searchParams.get('view'), divergence: [], ideas: [] });
    default: return undefined;
  }
}

export async function run({ open, ok, BASE, OUT }) {
  const go = (page, hash) => page.evaluate(h => { location.hash = h; }, hash);

  // The menu, and every rollup page at 1440, in one visit that starts on the Content summary.
  {
    const s = { signedIn: true, plumbing: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/content' });
    await page.waitForSelector('#content .pg-cs');
    const groups = await page.evaluate(() => [...document.querySelectorAll('#tree > .grp')].map(g => g.querySelector('.lbl').textContent.trim()));
    const kids = id => page.evaluate(g => [...document.querySelectorAll(`#kids-${g} .lbl`)].map(x => x.textContent.trim()), id);
    ok('plumbing: the menu runs Summary, Leads, Traffic, AI search, Content, Settings', groups.filter(g => CORE.includes(g)).join() === CORE.join(), groups.join(', '));
    ok('plumbing: Content lists Search Console, Keywords, Keyword map, Competitors, Site health, Suggestions, Calendar; AI search lists AI referrals, Target prompts, Topic map, AI audit',
      (await kids('content')).join() === 'Search Console,Keywords,Keyword map,Competitors,Site health,Suggestions,Calendar' && (await kids('ai')).join() === 'AI referrals,Target prompts,Topic map,AI audit',
      `${(await kids('content')).join()} | ${(await kids('ai')).join()}`);
    ok('plumbing: Settings lists Company, Search Console, AI platforms, Connections, People', (await kids('settings')).join() === 'Company,Search Console,AI platforms,Connections,People', (await kids('settings')).join());
    const bad = [];
    for (const [hash, title] of PAGES) {
      await go(page, `#/${hash}`);
      await page.waitForFunction(t => document.querySelector('#title').textContent === t && !!document.querySelector('#content .card:not(.skel)'), title);
      await page.waitForTimeout(150);
      const m = await page.evaluate(h => ({ title: document.querySelector('#title').textContent, period: !document.querySelector('#period').hidden, fresh: !document.querySelector('#fresh').hidden,
        current: (document.querySelector('#tree [aria-current="page"]') || {}).dataset?.nav, cards: document.querySelectorAll('#content .card:not(.skel):not(.err)').length,
        stub: document.querySelectorAll('#content .pg-stub, #content .notbuilt, #content .card.err').length, text: document.querySelector('#content').innerText }), hash);
      if (m.period || m.fresh || m.current !== hash || !m.cards || m.stub || /not built yet/i.test(m.text) || /\b(undefined|NaN)\b/.test(m.text)) bad.push(`${hash}: ${JSON.stringify({ ...m, text: m.text.slice(0, 160) })}`);
    }
    ok('plumbing: each Content page and the AI audit shows its title, the menu item as current, a card of its own, no stub, and no period or freshness line', !bad.length, bad.join(' | '));
    ok('plumbing: no Content page and not the AI audit reads the period data', !s.hits.some(h => /^GET data[?]/.test(h)), s.hits.filter(h => /^GET data/.test(h)).join(' | '));
    ok('plumbing: the Content summary reads content/summary', s.hits.includes('GET content/summary'), s.hits.join(' | '));
    await ctx.close();
  }

  // A page loader: ctx.x, the 30 second cache, a write that drops it, a failure, and a 401.
  {
    const s = { signedIn: true, plumbing: true, probe: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/content/keywords', init: PROBE });
    const probe = () => page.locator('.pg-probe').innerText();
    const away = async () => { await go(page, '#/content/calendar'); await page.waitForSelector('.pg-sg-cal, #content .card:not(.skel)'); };
    await page.waitForSelector('.pg-probe');
    ok('plumbing: a loader\'s answer is ctx.x, with no error', (await probe()) === '{"ok":true,"probe":"answer 1"} 0' && !s.hits.some(h => /^GET data[?]/.test(h)), await probe());
    await away();
    await go(page, '#/content/keywords'); await page.waitForSelector('.pg-probe');
    ok('plumbing: going back within 30 seconds reuses the answer (Proto.get cache)', s.probeGets === 1 && (await probe()).includes('answer 1'), `${s.probeGets} gets`);
    const other = await page.evaluate(() => Proto.write('POST', 'content/competitors', { domain: 'a.example' }));
    await away();
    await go(page, '#/content/keywords'); await page.waitForSelector('.pg-probe');
    ok('plumbing: Proto.write resolves { ok, status } and a write elsewhere leaves this cache alone', other.ok === true && other.status === 200 && s.probeGets === 1, JSON.stringify(other));
    const w = await page.evaluate(() => Proto.write('POST', 'content/keywords?action=refresh', {}));
    await away();
    await go(page, '#/content/keywords'); await page.waitForFunction(() => /answer 2/.test((document.querySelector('.pg-probe') || {}).textContent || ''));
    ok('plumbing: a write under content/keywords drops its cache, so the next visit reads again', w.ok && s.probeGets === 2, `${s.probeGets} gets`);
    s.probeStatus = 503;
    await page.evaluate(() => Proto.dropGets());
    await away();
    await go(page, '#/content/keywords'); await page.waitForFunction(() => /^null /.test((document.querySelector('.pg-probe') || {}).textContent || ''));
    ok('plumbing: after a failed load ctx.x is null and Proto.loadError gives the status', (await probe()) === 'null 503', await probe());
    s.probeStatus = 401;
    await page.evaluate(() => Proto.dropGets());
    await away();
    await go(page, '#/content/keywords'); await page.waitForSelector('#signin');
    ok('plumbing: a 401 from a loader goes back to sign in', await page.locator('#signin').count() === 1);
    await ctx.close();
  }

  // Settings > Connections with every module row, for the record.
  {
    const { ctx, page } = await open(1440, 1700, { signedIn: true, plumbing: true }, { url: BASE + '#/settings/connections' });
    await page.waitForSelector('.pgs-item[data-module="mcp"]');
    await page.screenshot({ path: path.join(OUT, 'connections-1440.png'), fullPage: true });
    await ctx.close();
  }
}
