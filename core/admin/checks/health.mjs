// Workstream 4: Site health (content/health) and the AI audit (ai/audit). Mocks answer only when the state carries
// health (Site health) or audit (the AI audit), so other sections see the router stubs.
import path from 'node:path';
import { healthFull, healthEmpty } from '../fixtures/health.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
const wide = page => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
const smallTargets = page => page.evaluate(() => [...document.querySelectorAll('#content button, #content a, #content input, #content summary')]
  .filter(el => el.getClientRects().length && !el.closest('[hidden]')).map(el => { const r = el.getBoundingClientRect(); return { t: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }; })
  .filter(x => x.w < 24 || x.h < 24));

export function mock(ep, req, url, s, answer) {
  if (ep === 'content/health' && s.health) {
    if (req.method() === 'GET') { s.healthGets = (s.healthGets || 0) + 1; return answer(200, s.healthAnswer || healthFull()); }
    s.healthRuns = (s.healthRuns || 0) + 1;
    if (s.healthHeld) return answer(409, { ok: false, message: 'A site health check is already running. This click did nothing; the page updates when it finishes.' });
    return new Promise(r => setTimeout(() => r(answer(200, { ok: true, more: false, note: 'Checked 42 pages.' })), 300));
  }
  return undefined;
}

export async function run(H) {
  await healthChecks(H);
}

async function healthChecks({ open, ok, BASE, OUT, AXE }) {
  // The full page at 1440, with a title that came back from a crawl with markup in it.
  {
    const s = { signedIn: true, health: true };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/content/health' });
    await page.waitForSelector('.pg-hl .tbl');
    const m = await page.evaluate(() => ({
      tiles: [...document.querySelectorAll('.pg-hl .tiles .card .lab')].map(x => x.textContent.trim()),
      scripts: document.querySelectorAll('#content script').length,
      text: document.querySelector('#content').innerText,
      period: !document.querySelector('#period').hidden
    }));
    ok('health: four tiles (open issues, high severity, pages crawled, mobile performance)', m.tiles.join() === 'Open issues,High severity,Pages crawled,Mobile performance', m.tiles.join());
    ok('health: a crawled title with <script> in it shows as text and runs nothing', m.scripts === 0 && m.text.includes('<script>alert("title")</script>'), `${m.scripts} scripts`);
    ok('health: high severity issues lead, with their impressions', /Hidden from search \(noindex\)[\s\S]*High[\s\S]*1,240/.test(m.text), m.text.slice(0, 300));
    ok('health: a failed PageSpeed call reads No answer, not a score', m.text.includes('No answer') && m.text.includes('PAGESPEED_API_KEY'));
    ok('health: no period control on a Content page', !m.period);
    await page.screenshot({ path: path.join(OUT, 'site-health-1440.png'), fullPage: true });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('health: axe, light: 0 violations', v.length === 0, v.join('; '));
    // Run now, by keyboard: one POST, the button says it is checking, then the page reads its answer again.
    const before = s.healthGets;
    await page.focus('[data-hl-run]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-hl-run]').getAttribute('aria-disabled') === 'true');
    const status = await page.locator('.pg-hl-status').innerText();
    await page.waitForFunction(() => document.querySelector('[data-hl-run]') && document.querySelector('[data-hl-run]').getAttribute('aria-disabled') !== 'true');
    ok('health: Run now posts once, says it is checking, then reads the page again', s.healthRuns === 1 && /Checking the site/.test(status) && s.healthGets === before + 1 && s.hits.includes('POST content/health?action=run'), `${s.healthRuns} runs, ${s.healthGets - before} reads, "${status}"`);
    // A second click while the scheduled crawl holds the lease says so.
    s.healthHeld = true;
    await page.click('[data-hl-run]');
    await page.waitForFunction(() => /already running/.test(document.querySelector('.pg-hl-status').textContent));
    ok('health: Run now while a check holds the lease says it is already running', await page.locator('[data-hl-run]').getAttribute('aria-disabled') === null);
    ok('health: buttons and links are at least 24px', (await smallTargets(page)).length === 0, JSON.stringify(await smallTargets(page)));
    await ctx.close();
  }
  // Dark, and narrow screens.
  {
    const { ctx, page } = await open(1440, 1000, { signedIn: true, health: true }, { scheme: 'dark', url: BASE + '#/content/health' });
    await page.waitForSelector('.pg-hl .tbl');
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('health: axe, dark: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
  }
  for (const w of [390, 320]) {
    const { ctx, page } = await open(w, 800, { signedIn: true, health: true }, { url: BASE + '#/content/health' });
    await page.waitForSelector('.pg-hl .tbl');
    const m = await wide(page);
    ok(`health: at ${w}px no sideways scroll, with a very long URL in the table`, m.doc <= m.vw, JSON.stringify(m));
    await ctx.close();
  }
  // Locked without the key, and the empty state.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, health: true, healthAnswer: { ...healthEmpty(), configured: false } }, { url: BASE + '#/content/health' });
    await page.waitForSelector('.pg-hl .locked');
    const t = await page.locator('.pg-hl').innerText();
    ok('health: without the key the page is locked and names FIRECRAWL_API_KEY', t.includes('FIRECRAWL_API_KEY') && !(await page.locator('[data-hl-run]').count()), t.slice(0, 200));
    await ctx.close();
    const e = await open(1440, 900, { signedIn: true, health: true, healthAnswer: healthEmpty() }, { url: BASE + '#/content/health' });
    await e.page.waitForSelector('.pg-hl .tiles');
    const et = await e.page.locator('.pg-hl').innerText();
    ok('health: configured but never checked says so, with Run now', /Not checked yet/.test(et) && await e.page.locator('[data-hl-run]').count() === 1, et.slice(0, 200));
    await e.ctx.close();
  }
}
