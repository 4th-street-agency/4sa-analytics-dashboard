// Workstream 7: the Content summary, the AI search summary's score and audit, Sync now on Search Console, and focus
// returning into the parent sheet when a sheet opened from inside it closes. The mock answers content/summary when the
// state has cs set ('full', 'fresh' or a status number), and POST content/search?action=sync when it has syncNow set.
import path from 'node:path';
import { fresh, full } from '../fixtures/content-summary.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (day, n) => { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// The score's last day, on purpose not yesterday: the chart must end on the day it carries, not on the period's end.
const SCORE_END = addDays(TODAY, -10);
const short = ymd => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const LEASE = 'A sync is already running. This click did nothing; the page updates when it finishes.';

export async function mock(ep, req, url, s, answer) {
  if (ep === 'content/summary' && s.cs) {
    s.csGets = (s.csGets || 0) + 1;
    if (typeof s.cs === 'number') return answer(s.cs, { ok: false, message: 'The content summary needs the database migration. Run it (INSTALL.md step 3), then reload.' });
    return answer(200, s.cs === 'fresh' ? fresh() : full(SCORE_END));
  }
  if (ep === 'content/search' && s.syncNow && req.method() === 'POST' && url.searchParams.get('action') === 'sync') {
    (s.syncPosts = s.syncPosts || []).push({ type: req.headers()['content-type'] || '' });
    if (s.syncRunning) return answer(409, { ok: false, message: LEASE });
    s.syncRunning = true;
    // A test can hold the sync open (s.syncGate, a promise) so a second click lands while it runs, whatever the load.
    await (s.syncGate || new Promise(r => setTimeout(r, 1200)));
    s.syncRunning = false;
    return answer(200, { ok: true, more: false, note: 'Synced sc-domain:sample.test from 2025-06-18 to 2026-10-18. 1,204 rows this run.' });
  }
  return undefined;
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const axeRun = async page => {
    await page.waitForTimeout(450);
    return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS);
  };
  const text = page => page.locator('#content').innerText();
  const broken = t => ['undefined', 'NaN', 'null', '[object Object]', '\u2014', '\u2013'].filter(x => t.includes(x));
  const URL0 = BASE + '#/content';

  // A full site at 1440: the score, its chart, its parts, the top three suggestions, what was published, every area.
  {
    const s = { signedIn: true, cs: 'full' };
    const { ctx, page } = await open(1440, 1000, s, { url: URL0 });
    await page.waitForSelector('.pg-cs .pg-cs-chart .bars .b');
    const X = full(SCORE_END), t = await text(page);
    ok('content summary: the score and its change, from content/summary, with no period data read', t.includes(`Visibility score ${X.score.today}`) && !s.hits.some(h => /^GET data[?]/.test(h)) && s.csGets === 1, t.slice(0, 200));
    const axis = await page.evaluate(() => [...document.querySelectorAll('.pg-cs-chart .xl span')].map(x => x.textContent));
    ok('content summary: the score chart ends on the score\'s own last day, not on yesterday', axis[axis.length - 1] === short(SCORE_END), `${axis.join(', ')} vs ${short(SCORE_END)}`);
    const parts = await page.evaluate(() => [...document.querySelectorAll('.pg-cs-parts li b')].map(x => x.textContent));
    ok('content summary: the parts are search, AI answers and engagement', parts.join() === 'Search,AI answers,Engagement', parts.join());
    ok('content summary: open suggestions show the top three, highest priority first', t.indexOf(X.suggestions.top[0].title) > 0 && t.indexOf(X.suggestions.top[0].title) < t.indexOf(X.suggestions.top[2].title.replace(/"/g, '"')), '');
    ok('content summary: published work shows its verdict, and the one still measuring says when', /Improved/.test(t) && /Clicks up 24%/.test(t) && /Measuring/.test(t) && /Measured after/.test(t));
    const areas = await page.evaluate(() => [...document.querySelectorAll('.pg-cs-area')].map(a => [a.querySelector('.lab span').textContent.trim(), a.dataset.go, a.classList.contains('pg-cs-off')]));
    ok('content summary: one card per area, each linking to its page, none locked with every key set',
      JSON.stringify(areas) === JSON.stringify([['Search Console', 'content/search', false], ['Keywords', 'content/keywords', false], ['Competitors', 'content/competitors', false],
        ['Site health', 'content/health', false], ['Suggestions', 'content/suggestions', false], ['Calendar', 'content/calendar', false]]), JSON.stringify(areas));
    ok('content summary: no broken values', !broken(t).length, broken(t).join());
    await page.screenshot({ path: path.join(OUT, 'content-summary-1440.png'), fullPage: true });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('content summary: axe, light: 0 violations', v.length === 0, v.join('; '));
    // An area card opens its page, by keyboard.
    await page.locator('.pg-cs-area[data-go="content/health"]').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Site health');
    ok('content summary: Enter on an area card opens its page', true);
    await ctx.close();
    const dk = await open(1440, 1000, { signedIn: true, cs: 'full' }, { scheme: 'dark', url: URL0 });
    await dk.page.waitForSelector('.pg-cs .pg-cs-chart .bars .b');
    await dk.page.addScriptTag({ content: AXE });
    const vd = await axeRun(dk.page);
    ok('content summary: axe, dark: 0 violations', vd.length === 0, vd.join('; '));
    await dk.ctx.close();
    for (const w of [390, 320]) {
      const p = await open(w, 800, { signedIn: true, cs: 'full' }, { url: URL0 });
      await p.page.waitForSelector('.pg-cs .pg-cs-chart .bars .b');
      await p.page.waitForTimeout(300);
      const m = await p.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth, wide: [...document.querySelectorAll('#content *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).length }));
      ok(`content summary: at ${w}px nothing scrolls sideways`, m.doc <= m.vw && !m.wide, JSON.stringify(m));
      if (w === 390) await p.page.screenshot({ path: path.join(OUT, 'content-summary-390.png'), fullPage: true });
      await p.ctx.close();
    }
  }

  // A brand new site: no score yet, a locked card naming the missing setting for each area that needs one, nothing broken.
  {
    const s = { signedIn: true, cs: 'fresh' };
    const { ctx, page } = await open(1440, 1000, s, { url: URL0 });
    await page.waitForSelector('.pg-cs .pg-cs-area');
    const t = await text(page);
    const locked = await page.evaluate(() => [...document.querySelectorAll('.pg-cs-area.pg-cs-off')].map(a => [a.querySelector('.lab span').textContent.trim(), [...a.querySelectorAll('code')].map(x => x.textContent).join(' ')]));
    ok('content summary, new site: Search Console, Keywords, Competitors and Site health are locked and name their settings',
      JSON.stringify(locked) === JSON.stringify([['Search Console', 'GOOGLE_OAUTH_CLIENT_ID GOOGLE_OAUTH_CLIENT_SECRET'], ['Keywords', 'MONID_API_KEY DATAFORSEO_LOGIN DATAFORSEO_PASSWORD'],
        ['Competitors', 'MONID_API_KEY DATAFORSEO_LOGIN DATAFORSEO_PASSWORD'], ['Site health', 'MONID_API_KEY FIRECRAWL_API_KEY']]), JSON.stringify(locked));
    ok('content summary, new site: no score yet, said plainly, with no 0 standing in for it', /No visibility score yet/.test(t) && /None yet/.test(t) && /No score yet/.test(t), t.slice(0, 300));
    ok('content summary, new site: Suggestions names NOTION_TOKEN for Push to Notion', /Push to Notion is off until NOTION_TOKEN is set/.test(t));
    ok('content summary, new site: no broken values', !broken(t).length, broken(t).join());
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('content summary, new site: axe, light: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
    const dk = await open(1440, 1000, { signedIn: true, cs: 'fresh' }, { scheme: 'dark', url: URL0 });
    await dk.page.waitForSelector('.pg-cs .pg-cs-area');
    await dk.page.addScriptTag({ content: AXE });
    const vd = await axeRun(dk.page);
    ok('content summary, new site: axe, dark: 0 violations', vd.length === 0, vd.join('; '));
    await dk.ctx.close();
    for (const w of [390, 320]) {
      const p = await open(w, 800, { signedIn: true, cs: 'fresh' }, { url: URL0 });
      await p.page.waitForSelector('.pg-cs .pg-cs-area');
      const m = await p.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
      ok(`content summary, new site: at ${w}px nothing scrolls sideways`, m.doc <= m.vw, JSON.stringify(m));
      await p.ctx.close();
    }
    const mig = await open(1440, 900, { signedIn: true, cs: 503 }, { url: URL0 });
    await mig.page.waitForSelector('#content .locked');
    ok('content summary: before the migration it says to run it', /database update/.test(await mig.page.locator('#content').innerText()));
    await mig.ctx.close();
  }

  // The AI search summary: the Cited tile stays, and the AI part of the score and an AI audit card join it.
  {
    const s = { signedIn: true, cs: 'full' };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/ai' });
    await page.waitForSelector('[data-go="ai/audit"]');
    const t = await text(page);
    const tiles = await page.evaluate(() => [...document.querySelectorAll('#content .tiles .lab span')].map(x => x.textContent.trim()));
    ok('ai summary: the Cited tile stays and the AI part of the score is a tile', tiles.includes('Cited in AI answers') && tiles.includes('AI part of the score') && /AI part of the score\s*40/.test(t), tiles.join(', '));
    ok('ai summary: the AI audit card shows the newest audit of the site', /sample\.test scored 71 of 100, grade C/.test(t), t.slice(0, 400));
    ok('ai summary: no broken values', !broken(t).length, broken(t).join());
    await page.screenshot({ path: path.join(OUT, 'ai-summary-1440.png'), fullPage: true });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('ai summary: axe, light: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
    const dk = await open(1440, 1000, { signedIn: true, cs: 'full' }, { scheme: 'dark', url: BASE + '#/ai' });
    await dk.page.waitForSelector('[data-go="ai/audit"]');
    await dk.page.addScriptTag({ content: AXE });
    const vd = await axeRun(dk.page);
    ok('ai summary: axe, dark: 0 violations', vd.length === 0, vd.join('; '));
    await dk.ctx.close();
    const nf = await open(1440, 1000, { signedIn: true, cs: 'fresh' }, { url: BASE + '#/ai' });
    await nf.page.waitForSelector('[data-go="ai/audit"]');
    const tf = await text(nf.page);
    ok('ai summary, new site: the audit card names FIRECRAWL_API_KEY and there is no score tile', /FIRECRAWL_API_KEY/.test(tf) && !/AI part of the score/.test(tf));
    await nf.ctx.close();
    const failed = await open(1440, 1000, { signedIn: true, cs: 500 }, { url: BASE + '#/ai' });
    await failed.page.waitForSelector('#content .tiles');
    const tx = await text(failed.page);
    ok('ai summary: when content/summary fails, the rest of the page still shows', /Cited in AI answers/.test(tx) && !/AI part of the score/.test(tx) && !(await failed.page.locator('#content .card.err').count()));
    for (const w of [390, 320]) {
      const p = await open(w, 800, { signedIn: true, cs: 'full' }, { url: BASE + '#/ai' });
      await p.page.waitForSelector('[data-go="ai/audit"]');
      const m = await p.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
      ok(`ai summary: at ${w}px nothing scrolls sideways`, m.doc <= m.vw, JSON.stringify(m));
      await p.ctx.close();
    }
    await failed.ctx.close();
  }

  // Sync now on Search Console: the first click runs a batch, and the button is disabled while it runs, so a second
  // click sends nothing. A sync the daily run already holds answers with the lease message.
  {
    let release; const s = { signedIn: true, search: 'data', syncNow: true, syncGate: new Promise(r => { release = r; }) };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/content/search' });
    const btn = page.locator('[data-gsc-sync]');
    await btn.waitFor();
    await page.screenshot({ path: path.join(OUT, 'search-sync-now-1440.png') });
    const gets0 = s.hits.filter(h => h.startsWith('GET content/search')).length;
    await btn.click();
    await page.waitForFunction(() => /Syncing/.test(document.querySelector('[data-gsc-sync]').textContent));
    ok('sync now: the first click says it is syncing and disables the button', /Syncing with Search Console/.test(await page.locator('.pg-gsc-sync-msg').innerText()) && await btn.getAttribute('aria-disabled') === 'true');
    // The button is aria-disabled now, so Playwright will not click it; a person still can, so dispatch the click.
    await btn.dispatchEvent('click'); await page.waitForTimeout(200);
    release();
    await page.waitForFunction(() => /Synced\. The figures below are up to date\./.test(document.querySelector('#content').innerText));
    ok('sync now: a double click sends one POST, as JSON, and the page reads again when the sync is done', (s.syncPosts || []).length === 1 && s.syncPosts.every(p => p.type.startsWith('application/json'))
      && s.hits.filter(h => h.startsWith('GET content/search')).length > gets0, JSON.stringify(s.syncPosts));
    await ctx.close();
    // The daily run holds the lease: the click says so, and the button is ready again.
    const held = { signedIn: true, search: 'data', syncNow: true, syncRunning: true };
    const h = await open(1440, 1000, held, { url: BASE + '#/content/search' });
    await h.page.locator('[data-gsc-sync]').click();
    await h.page.waitForFunction(l => document.querySelector('.pg-gsc-sync-msg').textContent === l, LEASE);
    ok('sync now: while the daily run holds the lease, the click gets the lease message and the button comes back', await h.page.locator('[data-gsc-sync]').getAttribute('aria-disabled') === null);
    await h.page.screenshot({ path: path.join(OUT, 'search-sync-now-lease-1440.png') });
    await h.ctx.close();
  }

  // A sheet opened from inside another: when it closes, focus goes back to its opener inside the parent sheet.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, cs: 'full' }, { url: URL0 });
    await page.waitForSelector('.pg-cs');
    await page.evaluate(() => {
      const o = document.createElement('button'); o.type = 'button'; o.id = 'nest-o'; o.textContent = 'Open parent'; document.querySelector('.pg-cs').prepend(o);
      o.addEventListener('click', () => {
        const a = Proto.sheet({ opener: o, title: 'Parent', saveLabel: 'Done', rerender: false, onSave: () => true });
        a.body.innerHTML = '<p><button type="button" class="btn" id="nest-first">First</button></p><p><button type="button" class="btn" id="nest-inner">Open child</button></p>';
        a.body.querySelector('#nest-inner').addEventListener('click', e => {
          const b = Proto.sheet({ opener: e.currentTarget, title: 'Child', saveLabel: 'Done', rerender: false, onSave: () => true });
          b.body.innerHTML = '<p>Child sheet</p>';
        });
      });
    });
    await page.click('#nest-o');
    await page.getByRole('dialog', { name: 'Parent' }).waitFor();
    await page.click('#nest-inner');
    await page.getByRole('dialog', { name: 'Child' }).waitFor();
    await page.waitForTimeout(100);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Child' }).waitFor({ state: 'detached' });
    const a1 = await page.evaluate(() => ({ id: document.activeElement.id, inParent: !!document.activeElement.closest('[role="dialog"]') }));
    ok('sheets: closing a sheet opened from inside another returns focus to its opener in the parent sheet', a1.id === 'nest-inner' && a1.inParent, JSON.stringify(a1));
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Parent' }).waitFor({ state: 'detached' });
    ok('sheets: closing the parent then returns focus to the page', await page.evaluate(() => document.activeElement.id) === 'nest-o');
    await ctx.close();
  }

  // Target prompts: Edit from inside a prompt's sheet, then Escape, puts focus back on Edit in that sheet.
  {
    const { ctx, page } = await open(1440, 1000, { signedIn: true }, { url: BASE + '#/ai/prompts' });
    await page.locator('[data-pr-open]').first().click();
    const detail = page.getByRole('dialog', { name: 'Target prompt' });
    await detail.locator('[data-pr-edit]').waitFor();
    await detail.locator('[data-pr-edit]').click();
    await page.getByRole('dialog', { name: 'Edit prompt' }).waitFor();
    await page.waitForTimeout(100);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Edit prompt' }).waitFor({ state: 'detached' });
    const a = await page.evaluate(() => ({ edit: document.activeElement.hasAttribute('data-pr-edit'), dialog: (document.activeElement.closest('[role="dialog"]') || {}).getAttribute?.('aria-labelledby') || '' }));
    ok('sheets: Edit inside a target prompt, then Escape, returns focus to Edit in the prompt\'s sheet', a.edit && !!a.dialog && await detail.isVisible(), JSON.stringify(a));
    await ctx.close();
  }
}
