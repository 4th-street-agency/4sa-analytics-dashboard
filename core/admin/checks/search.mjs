// Workstream 1: the Search Console page (#/content/search). Its mock answers content/search only when the state has
// search set to one of the fixture kinds (fixtures/search.mjs answer()): off, connect, new, empty, data, long, revoked.
// s.searchStatus makes the read fail with that status and s.searchMessage as the server's message.
// Screenshots: search-locked-1440.png, search-data-1440.png, search-data-390.png, search-long-query-320.png.
import path from 'node:path';
import { answer as A, HTML_QUERY, LONG_QUERY } from '../fixtures/search.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];

export function mock(ep, req, url, s, answer) {
  if (!s.search || ep !== 'content/search') return undefined;
  if (req.method() === 'DELETE') {
    (s.searchDeletes = s.searchDeletes || []).push(url.search);
    s.search = 'connect';
    return answer(200, { ok: true });
  }
  if (s.searchStatus) return answer(s.searchStatus, { ok: false, message: s.searchMessage || 'Something went wrong.' });
  return answer(200, A(s.search, Number(url.searchParams.get('days')) || 28));
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const URL0 = BASE + '#/content/search';
  const axeRun = async page => {
    await page.waitForTimeout(450);
    return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS);
  };
  const text = page => page.locator('#content').innerText();
  const gets = s => s.hits.filter(h => h.startsWith('GET content/search'));

  // Not set up, then set up but not connected.
  {
    const s = { signedIn: true, search: 'off' };
    const { ctx, page } = await open(1440, 900, s, { url: URL0 });
    await page.waitForSelector('.pg-gsc .locked');
    const t = await text(page);
    ok('search: the locked card names GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET, "In production" and a Google user with access',
      /GOOGLE_OAUTH_CLIENT_ID/.test(t) && /GOOGLE_OAUTH_CLIENT_SECRET/.test(t) && /"In production"/.test(t) && /Google user with access/.test(t), t.slice(0, 400));
    ok('search: without the settings there is no Connect button', await page.locator('.pg-gsc a[href$="/google/connect"]').count() === 0);
    ok('search: the page reads content/search?days=28 and not the period data', gets(s).includes('GET content/search?days=28') && !s.hits.some(h => / data[?]/.test(h)), s.hits.join(' | '));
    ok('search: no period control or freshness line', await page.evaluate(() => document.querySelector('#period').hidden && document.querySelector('#fresh').hidden));
    await ctx.close();
    const c2 = await open(1440, 900, { signedIn: true, search: 'connect' }, { url: URL0 });
    await c2.page.waitForSelector('.pg-gsc a[href$="/google/connect"]');
    const href = await c2.page.locator('.pg-gsc a[href$="/google/connect"]').getAttribute('href');
    ok('search: set up but not connected, Connect Search Console links to /admin/api/google/connect', href === '/admin/api/google/connect', href);
    await c2.page.screenshot({ path: path.join(OUT, 'search-locked-1440.png') });
    await c2.page.addScriptTag({ content: AXE });
    let v = await axeRun(c2.page);
    ok('search: axe on the locked card, light: 0 violations', v.length === 0, v.join('; '));
    await c2.ctx.close();
    const dk = await open(1440, 900, { signedIn: true, search: 'connect' }, { scheme: 'dark', url: URL0 });
    await dk.page.waitForSelector('.pg-gsc .locked');
    await dk.page.addScriptTag({ content: AXE });
    v = await axeRun(dk.page);
    ok('search: axe on the locked card, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
    // Back from Google with a refusal: the page says why.
    const back = await open(1440, 900, { signedIn: true, search: 'connect' }, { url: URL0 + '?google=state' });
    await back.page.waitForSelector('.pg-gsc .locked');
    ok('search: a refused Connect says why', /expired or was started in another session/.test(await text(back.page)));
    await back.ctx.close();
  }

  // Connected with data: highlights, four tiles, the chart, both tables, movers; the range; Disconnect.
  {
    const s = { signedIn: true, search: 'data' };
    const { ctx, page } = await open(1440, 900, s, { url: URL0 });
    await page.waitForSelector('.pg-gsc .tiles');
    const m = await page.evaluate(() => ({
      tiles: [...document.querySelectorAll('.pg-gsc .tiles .card .lab span')].map(x => x.textContent.trim()),
      cards: [...document.querySelectorAll('.pg-gsc .card .lab > span')].map(x => x.textContent.trim()),
      tables: document.querySelectorAll('.pg-gsc table.tbl').length,
      last: [...document.querySelectorAll('.pg-gsc-chart .xl span')].map(x => x.textContent).pop()
    }));
    ok('search: four tiles, Clicks, Impressions, CTR and Average position', m.tiles.join() === 'Clicks,Impressions,CTR,Average position', m.tiles.join());
    ok('search: the Queries and Pages tables and both movers lists show', ['Queries', 'Pages', 'Moved up', 'Moved down'].every(n => m.cards.includes(n)) && m.tables === 4, `${m.cards.join()} | ${m.tables} tables`);
    ok('search: the chart\'s dates end on the last day of Search Console data, not yesterday', m.last === 'Oct 18', m.last);
    const t = await text(page), T = A('data', 28).totals, up = Math.round((T.clicks - T.prev.clicks) / T.prev.clicks * 100);
    ok('search: the highlights say clicks, the change and the average position',
      t.includes(`${T.clicks.toLocaleString('en-US')} clicks from Google search in the last 28 days, up ${up}% from the 28 days before`) && /Average position 7\.4/.test(t), t.slice(0, 300));
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(OUT, 'search-data-1440.png'), fullPage: true });
    await page.addScriptTag({ content: AXE });
    let v = await axeRun(page);
    ok('search: axe with data, light: 0 violations', v.length === 0, v.join('; '));
    // The range: a click refetches with days=90, and the keyboard reaches it.
    await page.locator('.lseg[data-seg="gsc-days"] button[data-val="90"]').click();
    try { await page.waitForFunction(() => /Clicks by week/.test(document.querySelector('#content').innerText) && /days=90/.test(location.hash), null, { timeout: 5000 }); }
    catch (err) { ok('search: the 90 days segment re-renders', false, `${await page.evaluate(() => location.hash)} | ${gets(s).join(' | ')} | ${(await text(page)).slice(0, 200)}`); throw err; }
    ok('search: the 90 days segment refetches with days=90 and shows weeks', gets(s).includes('GET content/search?days=90'), gets(s).join(' | '));
    await page.locator('.lseg[data-seg="gsc-days"] button[aria-pressed="true"]').focus();
    await page.keyboard.press('ArrowRight');
    const moved = await page.evaluate(() => document.activeElement && document.activeElement.dataset.val);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /days=365/.test(location.hash));
    for (let i = 0; i < 50 && !gets(s).includes('GET content/search?days=365'); i++) await page.waitForTimeout(100);
    await page.waitForSelector('.lseg[data-seg="gsc-days"] button[data-val="365"][aria-pressed="true"]');
    ok('search: the range is keyboard reachable: Right arrow then Enter picks 365 days', moved === '365' && gets(s).includes('GET content/search?days=365'), `${moved} | ${gets(s).join(' | ')}`);
    // Disconnect: a confirm sheet that Escape closes; confirming sends DELETE grant=1 and the page shows Connect again.
    const opener = page.locator('[data-gsc-disconnect]');
    await opener.click();
    const dlg = page.getByRole('dialog', { name: 'Disconnect Search Console?' });
    await dlg.waitFor();
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
    ok('search: Escape closes the Disconnect sheet and sends nothing', !(s.searchDeletes || []).length && await page.evaluate(() => document.activeElement && document.activeElement.hasAttribute('data-gsc-disconnect')));
    await opener.click();
    await dlg.waitFor();
    await dlg.getByRole('button', { name: 'Disconnect' }).click();
    await page.waitForSelector('.pg-gsc a[href$="/google/connect"]');
    ok('search: Disconnect sends DELETE content/search?grant=1 and the page reads again', (s.searchDeletes || []).join() === '?grant=1' && s.hits.includes('DELETE content/search?grant=1'), s.hits.slice(-4).join(' | '));
    await ctx.close();
    const dk = await open(1440, 900, { signedIn: true, search: 'data' }, { scheme: 'dark', url: URL0 });
    await dk.page.waitForSelector('.pg-gsc .tiles');
    await dk.page.addScriptTag({ content: AXE });
    v = await axeRun(dk.page);
    ok('search: axe with data, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
  }

  // A revoked grant shows Google's error above the figures; a brand new connection shows an empty state.
  {
    const r = await open(1440, 900, { signedIn: true, search: 'revoked' }, { url: URL0 });
    await r.page.waitForSelector('.pg-gsc .tiles');
    const t = await text(r.page);
    ok('search: a revoked grant says so above the figures, with Connect again', /revoked or expired/.test(t) && await r.page.locator('.pg-gsc-alert a[href$="/google/connect"]').count() === 1 && await r.page.locator('.pg-gsc .tiles .card').count() === 4);
    await r.ctx.close();
    const n = await open(1440, 900, { signedIn: true, search: 'new' }, { url: URL0 });
    await n.page.waitForSelector('.pg-gsc .empty');
    const tn = await text(n.page);
    ok('search: connected with no rows shows an empty state, no tiles of zeros', /first sync runs with the next daily run/.test(tn) && await n.page.locator('.pg-gsc .tiles').count() === 0, tn.slice(0, 200));
    await n.ctx.close();
  }

  // A failed read shows the server's message; anything else offers Retry.
  {
    const s = { signedIn: true, search: 'data', searchStatus: 503, searchMessage: 'Search Console needs the database migration. Run it (INSTALL.md step 3), then reload.' };
    const { ctx, page } = await open(1440, 900, s, { url: URL0 });
    await page.waitForSelector('.pg-stub[data-stub="content/search"] .locked');
    ok('search: before the migration the page shows the server\'s message', /needs the database migration/.test(await text(page)));
    s.searchStatus = 500; s.searchMessage = 'Something went wrong on the analytics server.';
    await page.evaluate(() => Proto.dropGets());
    await page.evaluate(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
    await page.waitForSelector('.pg-gsc [data-retry]');
    s.searchStatus = 0;
    await page.locator('.pg-gsc [data-retry]').click();
    await page.waitForSelector('.pg-gsc .tiles');
    ok('search: a failed read offers Retry, and Retry reads again', true);
    await ctx.close();
  }

  // Phones: no sideways scroll, a 300 character query wraps, markup is shown as text, targets at least 24px.
  for (const w of [390, 320]) {
    const s = { signedIn: true, search: 'long' };
    const { ctx, page } = await open(w, 800, s, { url: URL0 });
    await page.waitForSelector('.pg-gsc .tiles');
    const m = await page.evaluate(([long, html]) => {
      const cells = [...document.querySelectorAll('.pg-gsc td')];
      const cell = cells.find(td => td.textContent === long), hc = cells.find(td => td.textContent === html);
      const sizes = [...document.querySelectorAll('.pg-gsc .btn, .pg-gsc .lseg button')].filter(b => b.getClientRects().length).map(b => b.getBoundingClientRect().height);
      return { doc: document.documentElement.scrollWidth, vw: innerWidth, cell: !!cell, wraps: !!cell && cell.getBoundingClientRect().height > 30 && cell.scrollWidth <= cell.clientWidth + 1,
        right: cell ? Math.round(cell.getBoundingClientRect().right) : 0, markup: !!hc && !document.querySelector('.pg-gsc td img') && !window.__xss, minH: Math.min(...sizes) };
    }, [LONG_QUERY, HTML_QUERY]);
    ok(`search: at ${w}px no sideways scroll, and the 300 character query wraps inside the page`, m.doc <= m.vw && m.cell && m.wraps && m.right <= m.vw, JSON.stringify(m));
    ok(`search: at ${w}px markup in a query is shown as text`, m.markup, JSON.stringify(m));
    ok(`search: at ${w}px buttons and the range are at least 24px tall`, m.minH >= 24, JSON.stringify(m));
    if (w === 320) {
      await page.locator('.pg-gsc td', { hasText: LONG_QUERY.slice(0, 20) }).first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(OUT, 'search-long-query-320.png') });
    }
    await ctx.close();
    const lk = await open(w, 800, { signedIn: true, search: 'connect' }, { url: URL0 });
    await lk.page.waitForSelector('.pg-gsc .locked');
    const ml = await lk.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
    ok(`search: at ${w}px the locked card does not scroll sideways`, ml.doc <= ml.vw, JSON.stringify(ml));
    await lk.ctx.close();
  }
  {
    const { ctx, page } = await open(390, 844, { signedIn: true, search: 'data' }, { url: URL0 });
    await page.waitForSelector('.pg-gsc .tiles');
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(OUT, 'search-data-390.png'), fullPage: true });
    await ctx.close();
  }
}
