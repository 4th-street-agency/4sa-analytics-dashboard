// Workstream 0 plumbing: the Content group and the AI audit page are in the menu, each page renders with its title
// and no period control, only the Content summary reads the period data, and a page loader (Proto.addPages load)
// hands its answer to the page as ctx.x, through Proto.get's 30 second cache, which Proto.write drops.
import path from 'node:path';

const CORE = ['Summary', 'Leads', 'Traffic', 'AI search', 'Content', 'Settings'];
const PAGES = [['content', 'Content'], ['content/search', 'Search Console'], ['content/keywords', 'Keywords'], ['content/competitors', 'Competitors'],
  ['content/health', 'Site health'], ['content/suggestions', 'Suggestions'], ['content/calendar', 'Calendar'], ['ai/audit', 'AI audit']];
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];

// The probe: replaces the Keywords stub with a page that prints ctx.x and Proto.loadError, and loads content/keywords.
// It registers on DOMContentLoaded, after every page file and before /admin/api/me answers, so the first route sees it.
const PROBE = () => document.addEventListener('DOMContentLoaded', () => {
  Proto.addPages('content', {
    pages: { keywords: ({ c, x }) => `<p class="pg-probe">${c.esc(JSON.stringify(x))} ${Proto.loadError('content', 'keywords')}</p>` },
    load: page => (page === 'keywords' ? Proto.get('content/keywords') : null)
  });
});

export function mock(ep, req, url, s, answer) {
  if (!s.plumbing) return undefined;
  if (ep === 'content/keywords' && req.method() === 'GET') {
    s.probeGets = (s.probeGets || 0) + 1;
    return s.probeStatus ? answer(s.probeStatus, { ok: false, message: 'Not built yet.' }) : answer(200, { ok: true, probe: `answer ${s.probeGets}` });
  }
  if ((ep === 'content/keywords' || ep === 'content/competitors') && req.method() !== 'GET') return answer(200, { ok: true });
  return undefined;
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const go = (page, hash) => page.evaluate(h => { location.hash = h; }, hash);
  // After the page's entrance transition, so colors are measured at rest.
  const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };

  // The menu, and every new page at 1440.
  {
    const s = { signedIn: true, plumbing: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/content' });
    await page.waitForSelector('.pg-stub[data-stub="content"]');
    const groups = await page.evaluate(() => [...document.querySelectorAll('#tree > .grp')].map(g => g.querySelector('.lbl').textContent.trim()));
    const kids = id => page.evaluate(g => [...document.querySelectorAll(`#kids-${g} .lbl`)].map(x => x.textContent.trim()), id);
    ok('plumbing: the menu runs Summary, Leads, Traffic, AI search, Content, Settings', groups.filter(g => CORE.includes(g)).join() === CORE.join(), groups.join(', '));
    ok('plumbing: Content lists Search Console, Keywords, Competitors, Site health, Suggestions, Calendar; AI search ends with AI audit',
      (await kids('content')).join() === 'Search Console,Keywords,Competitors,Site health,Suggestions,Calendar' && (await kids('ai')).join() === 'AI referrals,Target prompts,AI audit',
      `${(await kids('content')).join()} | ${(await kids('ai')).join()}`);
    ok('plumbing: the Content summary reads the period data', s.hits.some(h => h.startsWith('GET data?')), s.hits.join(' | '));
    await page.screenshot({ path: path.join(OUT, 'content-summary-1440.png') });
    const bad = [];
    for (const [hash, title] of PAGES) {
      await go(page, `#/${hash}`);
      // A page whose workstream has landed no longer shows the stub; it has its own checks, so here only its chrome is checked.
      await page.waitForFunction(([h, t]) => document.querySelector('#title').textContent === t && !!document.querySelector(`.pg-stub[data-stub="${h}"], #content .card`), [hash, title]);
      const m = await page.evaluate(h => ({ title: document.querySelector('#title').textContent, period: !document.querySelector('#period').hidden, fresh: !document.querySelector('#fresh').hidden,
        current: (document.querySelector('#tree [aria-current="page"]') || {}).dataset?.nav, stub: !!document.querySelector(`.pg-stub[data-stub="${h}"]`), text: document.querySelector('#content').innerText }), hash);
      if (m.period || m.fresh || m.current !== hash || (m.stub && !/Not built yet/.test(m.text))) bad.push(`${hash}: ${JSON.stringify(m)}`);
    }
    ok('plumbing: each Content page and the AI audit shows its title, Not built yet, the menu item as current, and no period or freshness line', !bad.length, bad.join(' | '));
    await ctx.close();
  }

  // content/search, opened directly, reads no period data and no endpoint of its own (a stub has no loader).
  {
    const s = { signedIn: true, plumbing: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/content/search' });
    await page.waitForSelector('.pg-stub[data-stub="content/search"]');
    await page.waitForTimeout(200);
    ok('plumbing: content/search does not request /admin/api/data', !s.hits.some(h => / data[?]/.test(h)), s.hits.join(' | '));
    await page.addScriptTag({ content: AXE });
    let v = await axeRun(page);
    ok('plumbing: axe on a Content stub, light: 0 violations', v.length === 0, v.join('; '));
    await go(page, '#/ai/audit'); await page.waitForSelector('.pg-stub[data-stub="ai/audit"]');
    v = await axeRun(page);
    ok('plumbing: axe on the AI audit stub, light: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
    const dk = await open(1440, 900, { signedIn: true, plumbing: true }, { scheme: 'dark', url: BASE + '#/content/suggestions' });
    await dk.page.waitForSelector('.pg-stub[data-stub="content/suggestions"]');
    await dk.page.addScriptTag({ content: AXE });
    v = await axeRun(dk.page);
    ok('plumbing: axe on a Content stub, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
    for (const w of [390, 320]) {
      const p = await open(w, 800, { signedIn: true, plumbing: true }, { url: BASE + '#/content/competitors' });
      await p.page.waitForSelector('.pg-stub[data-stub="content/competitors"]');
      const m = await p.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
      ok(`plumbing: at ${w}px a Content stub does not scroll sideways`, m.doc <= m.vw, JSON.stringify(m));
      await p.ctx.close();
    }
  }

  // A page loader: ctx.x, the 30 second cache, a write that drops it, a failure, and a 401.
  {
    const s = { signedIn: true, plumbing: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/content/keywords', init: PROBE });
    const probe = () => page.locator('.pg-probe').innerText();
    await page.waitForSelector('.pg-probe');
    ok('plumbing: a loader\'s answer is ctx.x, with no error', (await probe()) === '{"ok":true,"probe":"answer 1"} 0' && !s.hits.some(h => / data[?]/.test(h)), await probe());
    await go(page, '#/content/search'); await page.waitForSelector('.pg-stub[data-stub="content/search"]');
    await go(page, '#/content/keywords'); await page.waitForSelector('.pg-probe');
    ok('plumbing: going back within 30 seconds reuses the answer (Proto.get cache)', s.probeGets === 1 && (await probe()).includes('answer 1'), `${s.probeGets} gets`);
    const other = await page.evaluate(() => Proto.write('POST', 'content/competitors', { domain: 'a.example' }));
    await go(page, '#/content/search'); await page.waitForSelector('.pg-stub[data-stub="content/search"]');
    await go(page, '#/content/keywords'); await page.waitForSelector('.pg-probe');
    ok('plumbing: Proto.write resolves { ok, status } and a write elsewhere leaves this cache alone', other.ok === true && other.status === 200 && s.probeGets === 1, JSON.stringify(other));
    const w = await page.evaluate(() => Proto.write('POST', 'content/keywords?action=refresh', {}));
    await go(page, '#/content/search'); await page.waitForSelector('.pg-stub[data-stub="content/search"]');
    await go(page, '#/content/keywords'); await page.waitForFunction(() => /answer 2/.test((document.querySelector('.pg-probe') || {}).textContent || ''));
    ok('plumbing: a write under content/keywords drops its cache, so the next visit reads again', w.ok && s.probeGets === 2, `${s.probeGets} gets`);
    s.probeStatus = 503;
    await page.evaluate(() => Proto.dropGets());
    await go(page, '#/content/search'); await page.waitForSelector('.pg-stub[data-stub="content/search"]');
    await go(page, '#/content/keywords'); await page.waitForFunction(() => /^null /.test((document.querySelector('.pg-probe') || {}).textContent || ''));
    ok('plumbing: after a failed load ctx.x is null and Proto.loadError gives the status', (await probe()) === 'null 503', await probe());
    s.probeStatus = 401;
    await page.evaluate(() => Proto.dropGets());
    await go(page, '#/content/search'); await page.waitForSelector('.pg-stub[data-stub="content/search"]');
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
