// The Page map (#/page-map, page-map.js over GET /admin/api/page-map). The mock answers only when the state carries
// pageMap, from fixtures/page-map.mjs: render and groups, search, the sheet with focus return, a dragged card that keeps
// its place across a reload, 100% and Fit, import and remove with their sheets, every state, axe in light and dark, and
// 390 and 320 pixel widths.
import path from 'node:path';
import { legacyRoute, mapEmpty, mapFull, mapNoMap, mapSitemapFailed } from '../fixtures/page-map.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
const wide = page => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
const smallTargets = page => page.evaluate(() => [...document.querySelectorAll('#content button, #content a, #content input')]
  .filter(el => el.getClientRects().length && !el.closest('[hidden]') && !el.closest('.pm-world')).map(el => { const r = el.getBoundingClientRect(); return { t: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }; })
  .filter(x => x.w < 24 || x.h < 24));
const CSV = 'old_url,new_url,decision,reason,live_status,redirect_target\n/tours/old,,redirect,"Renamed, kept the slug",301,/tours\n';

export function mock(ep, req, url, s, answer) {
  if (ep !== 'page-map' || !s.pageMap) return undefined;
  const m = req.method();
  if (m === 'GET') {
    s.pmGets = (s.pmGets || 0) + 1;
    if (s.pmStatus) return answer(s.pmStatus, s.pmStatus === 401 ? { signedIn: false } : { ok: false, message: 'The page map needs the database migration. Run it (INSTALL.md step 3), then reload.' });
    return answer(200, s.pmAnswer || (s.pmRemoved ? mapNoMap() : mapFull()));
  }
  (s.pmWrites = s.pmWrites || []).push({ method: m, action: url.searchParams.get('action'), body: m === 'POST' ? req.postDataJSON() : null, type: req.headers()['content-type'] || '' });
  if (m === 'DELETE') { s.pmRemoved = true; return answer(200, { ok: true, removed: 3 }); }
  const b = req.postDataJSON() || {};
  if (!/old_url/.test(String(b.csv || ''))) return answer(400, { ok: false, message: 'The file has no old_url column. The first line must name the columns, with old_url (or old, from or url) among them.' });
  s.pmRemoved = false;
  return answer(200, { ok: true, rows: 1, skipped: 0, duplicates: 0 });
}

const ready = page => page.waitForSelector('.pm-card');
const pos = (page, p) => page.evaluate(path => { const n = [...document.querySelectorAll('.pm-card')].find(x => x.dataset.pmCard === path); return n ? { left: n.style.left, top: n.style.top } : null; }, p);
const card = (page, p) => page.locator(`.pm-card[data-pm-card="${p}"]`);
// Reads the page again past Proto.get's 30 second cache, as a later visit would.
const reread = page => page.evaluate(() => { Proto.dropGets(); window.dispatchEvent(new HashChangeEvent('hashchange')); });

// A site's own pageMap.groups (config.js) would change the default groups these checks expect, so every page here loads
// that config.js with pageMap left out. The last check below puts a site's groups back and proves they are used.
const plainConfig = page => page.route('**/admin/config.js', async r => {
  const res = await r.fetch();
  await r.fulfill({ response: res, body: (await res.text()) + '\n;if (window.AdminConfig) delete window.AdminConfig.pageMap;\n' });
});

export async function run({ open: openAny, ok, BASE, OUT, AXE }) {
  const open = (w, h, s, o = {}) => openAny(w, h, s, { ...o, routes: async page => { await plainConfig(page); if (o.routes) await o.routes(page); } });
  // The page at 1440: menu place, groups, cards, markup shown as text, no period.
  {
    const s = { signedIn: true, pageMap: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
    await ready(page);
    const m = await page.evaluate(() => ({
      nav: [...document.querySelectorAll('#tree > *')].map(n => n.matches('.sep') ? '|' : n.querySelector('.lbl').textContent.trim()),
      current: document.querySelector('#tree [aria-current="page"]') && document.querySelector('#tree [aria-current="page"]').textContent.trim(),
      icon: !!document.querySelector('#tree a[data-nav="page-map"] svg path'),
      title: document.querySelector('#title').textContent, heads: [...document.querySelectorAll('.pm-head h2')].map(x => x.textContent),
      cards: document.querySelectorAll('.pm-card').length, scripts: document.querySelectorAll('#content script').length, text: document.querySelector('#content').innerText,
      period: !document.querySelector('#period').hidden, full: document.querySelector('#app').classList.contains('fullpage'),
      width: Math.round(document.querySelector('.pm-card').getBoundingClientRect().width / (parseFloat(document.querySelector('[data-pm-pct]').textContent) / 100))
    }));
    ok('page map: a top-level menu item between AI search and Settings, with the map icon, and current on its page',
      m.nav.join() === 'Summary,Leads,Traffic,AI search,Content,Optimize,Page map,|,Settings' && m.current === 'Page map' && m.icon && m.title === 'Page map', JSON.stringify(m.nav));
    ok('page map: Search Console figures name their own days, the same as Content, Search Console',
      /Search Console figures are Sep 20 to Oct 17, as on Content, Search Console\./.test(m.text), m.text.slice(0, 300));
    ok('page map: groups run Home, Pages, then sections, then Redirects', m.heads.join() === 'Home,Pages,Blog,Services,Redirects', m.heads.join());
    ok('page map: one 240px card per page, the full page with no period control', m.cards === 11 && m.full && !m.period && Math.abs(m.width - 240) <= 2, JSON.stringify({ cards: m.cards, width: m.width, period: m.period }));
    ok('page map: a crawled title with <script> in it shows as text and runs nothing', m.scripts === 0 && m.text.includes('<script>alert("title")</script>'));
    const c1 = await card(page, '/services').innerText(), c2 = await card(page, '/old-services').innerText(), c3 = await card(page, '/gone').innerText(), c4 = await card(page, '/blog/first-post').innerText();
    ok('page map: a card shows the path, title, views, leads, search clicks and OK', /\/services\s+Services\s+900\s+views\s+8\s+leads\s+120\s+search clicks\s+OK/.test(c1), c1);
    ok('page map: the URL map lines: "Was /old-services, 301" on the target, and the decision on the old URL, which is not live',
      /Was \/old-services, 301/.test(c1) && /Not live/.test(c2) && /Retire 301 to \/services\. Merged into services/.test(c2), `${c1} | ${c2}`);
    ok('page map: issue counts, a bad status and the not-in-sitemap mark', /Status 404/.test(c3) && /1 issue/.test(c3) && /Not in sitemap/.test(c4), `${c3} | ${c4}`);
    await page.screenshot({ path: path.join(OUT, 'page-map-1440.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('page map: axe, light: 0 violations', v.length === 0, v.join('; '));
    ok('page map: toolbar buttons and links are at least 24px', (await smallTargets(page)).length === 0, JSON.stringify(await smallTargets(page)));

    // Search: path, title, decision and note.
    const shown = () => page.evaluate(() => [...document.querySelectorAll('.pm-card')].filter(n => !n.hidden).map(n => n.dataset.pmCard));
    await page.fill('#pm-q', 'retire');
    const a = await shown();
    await page.fill('#pm-q', 'merged into');
    const b = await shown();
    await page.fill('#pm-q', 'about us');
    const t = await shown();
    const status = await page.locator('[data-pm-status]').innerText();
    const count = await page.evaluate(() => [...document.querySelectorAll('.pm-head')].map(h => h.querySelector('[data-pm-n]').textContent).join());
    ok('page map: search filters on decision, note and title, says how many match, and recounts each group',
      a.join() === '/old-services' && b.join() === '/old-services' && t.join() === '/about' && status === '1 page of 11 match.' && count === '0,1,0,0,0', JSON.stringify({ a, b, t, status, count }));
    await page.fill('#pm-q', '');
    ok('page map: clearing the search shows every card again', (await shown()).length === 11);

    // The sheet, by pointer and by keyboard, with focus back on the card.
    await card(page, '/services').click();
    await page.waitForSelector('.fx-host.fx-open .pm-det');
    const sh = await page.evaluate(() => {
      const h = document.querySelector('.fx-host'), a = h.querySelector('a.pm-open');
      return { title: h.querySelector('h2').textContent, text: h.querySelector('.fx-body').innerText, href: a && a.getAttribute('href'), rel: a && a.getAttribute('rel'), target: a && a.getAttribute('target'), health: !!h.querySelector('a[href="#/content/health"]') };
    });
    ok('page map: clicking a card opens a sheet with its numbers, the page sent to it, and the live page in a new tab',
      sh.title === '/services' && /Views\s+900/.test(sh.text) && /Sent here by the URL map[\s\S]*\/old-services/.test(sh.text) && sh.href === 'https://sample.test/services?_4sa_review=1&_4sa_nt=1' && sh.rel === 'noopener' && sh.target === '_blank', JSON.stringify(sh));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    ok('page map: Escape closes the sheet and focus goes back to the card', await page.evaluate(() => document.activeElement && document.activeElement.dataset.pmCard) === '/services');
    await card(page, '/') .focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.fx-host.fx-open .pm-det');
    const sk = await page.evaluate(() => ({ title: document.querySelector('.fx-host h2').textContent, text: document.querySelector('.fx-host .fx-body').innerText }));
    ok('page map: Enter on a focused card opens it, with its top Search Console queries and the AI answers that cite it',
      sk.title === '/' && /Top Search Console queries[\s\S]*sample studio/.test(sk.text) && /best design studio/.test(sk.text), sk.text.slice(0, 300));
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.fx-host h2').textContent !== '/');
    const next = await page.locator('.fx-host h2').innerText();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    ok('page map: the sheet walks to the next card, and Escape returns focus to the card that opened it', next === '/about' && await page.evaluate(() => document.activeElement.dataset.pmCard) === '/', next);
    const issues = await (async () => { await card(page, '/services/design').click(); await page.waitForSelector('.fx-host.fx-open .pm-det'); const x = await page.locator('.fx-host .fx-body').innerText(); await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.fx-host')); return x; })();
    ok('page map: the sheet lists open issues with their severity and links to Site health', /Open site health issues[\s\S]*Title too long[\s\S]*Low[\s\S]*Hidden from search \(noindex\)[\s\S]*High[\s\S]*Open Site health/.test(issues), issues.slice(0, 300));

    // Drag a card, then reload: it stays where it was put.
    const before = await pos(page, '/about');
    const box = await card(page, '/about').boundingBox();
    await page.mouse.move(box.x + 40, box.y + 20); await page.mouse.down();
    await page.mouse.move(box.x + 140, box.y + 80, { steps: 6 }); await page.mouse.move(box.x + 240, box.y + 140, { steps: 6 }); await page.mouse.up();
    const after = await pos(page, '/about');
    ok('page map: dragging a card moves it and opens nothing', after.left !== before.left && after.top !== before.top && !(await page.locator('.fx-host').count()), JSON.stringify({ before, after }));
    // Dragging empty space pans the canvas.
    const tf0 = await page.locator('[data-pm-world]').evaluate(n => n.style.transform);
    const st = await page.locator('[data-pm-stage]').boundingBox();
    await page.mouse.move(st.x + st.width - 30, st.y + st.height - 60); await page.mouse.down(); await page.mouse.move(st.x + st.width - 130, st.y + st.height - 100, { steps: 5 }); await page.mouse.up();
    const tf1 = await page.locator('[data-pm-world]').evaluate(n => n.style.transform);
    ok('page map: dragging empty space pans', tf0 !== tf1, `${tf0} -> ${tf1}`);
    await page.reload();
    await ready(page);
    const kept = await pos(page, '/about'), tf2 = await page.locator('[data-pm-world]').evaluate(n => n.style.transform);
    const key = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('4sa-page-map:')));
    ok('page map: the card keeps its place and the view is kept across a reload, under a key for the site and the layout version',
      kept.left === after.left && kept.top === after.top && tf2 === tf1 && key.join() === '4sa-page-map:sample.test:v1', JSON.stringify({ kept, after, key, tf1, tf2 }));

    // 100% and Fit.
    await page.click('[data-pm-z="100"]');
    const p100 = await page.locator('[data-pm-pct]').innerText();
    await page.click('[data-pm-z="fit"]');
    const fit = await page.evaluate(() => {
      const s = document.querySelector('[data-pm-stage]').getBoundingClientRect();
      const out = [...document.querySelectorAll('.pm-card, .pm-head')].filter(n => !n.hidden).map(n => n.getBoundingClientRect()).filter(r => r.left < s.left - 1 || r.right > s.right + 1 || r.top < s.top - 1 || r.bottom > s.bottom + 1).length;
      return { pct: document.querySelector('[data-pm-pct]').textContent, out };
    });
    ok('page map: 100% shows the map at full size, and Fit brings every card into view', p100 === '100%' && fit.out === 0 && parseInt(fit.pct, 10) <= 100, JSON.stringify({ p100, fit }));
    await page.click('[data-pm-z="in"]');
    const zin = await page.locator('[data-pm-pct]').innerText();
    ok('page map: Zoom in zooms', parseInt(zin, 10) > parseInt(fit.pct, 10), `${fit.pct} -> ${zin}`);
    // The dot grid is on the map: its gap is a 24, 48 or 96 map px step times the zoom, never under 12 screen px, and a
    // dot sits on the map's origin, so the dots pan with the cards and their spacing shows the scale.
    const gridAt = async () => page.evaluate(() => {
      const st = document.querySelector('[data-pm-stage]'), cs = getComputedStyle(st), m = /translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/.exec(document.querySelector('[data-pm-world]').style.transform);
      const [tx, ty, k] = m.slice(1).map(Number), gs = parseFloat(cs.getPropertyValue('--pm-gs')), gx = parseFloat(cs.getPropertyValue('--pm-gx')), gy = parseFloat(cs.getPropertyValue('--pm-gy'));
      const off = n => { const r = ((n % gs) + gs) % gs; return Math.min(r, gs - r); };
      return { k, gs, step: +(gs / k).toFixed(2), offX: +off(gx + gs / 2 - tx).toFixed(2), offY: +off(gy + gs / 2 - ty).toFixed(2), r: cs.getPropertyValue('--pm-gr').trim(), size: cs.backgroundSize };
    });
    const gridOk = g => [24, 48, 96].includes(g.step) && g.gs >= 12 && g.gs <= 58 && g.offX < 0.1 && g.offY < 0.1 && g.size === `${g.gs}px ${g.gs}px`;
    const gIn = await gridAt();
    for (let i = 0; i < 12; i++) await page.click('[data-pm-z="out"]');
    const gOut = await gridAt();
    await page.screenshot({ path: path.join(OUT, 'page-map-grid-20.png') });
    for (let i = 0; i < 16; i++) await page.click('[data-pm-z="in"]');
    const gMax = await gridAt();
    await page.screenshot({ path: path.join(OUT, 'page-map-grid-240.png') });
    ok('page map: the dot grid follows the zoom, wider apart zoomed in (58px at 240%) and a coarser grid zoomed out, with a dot on the map origin',
      gridOk(gIn) && gridOk(gOut) && gridOk(gMax) && gOut.k <= 0.21 && gOut.step === 96 && gMax.k >= 2.39 && gMax.step === 24 && gMax.gs > gIn.gs * 2 && parseFloat(gMax.r) > parseFloat(gOut.r), JSON.stringify({ gIn, gOut, gMax }));
    const st2 = await page.locator('[data-pm-stage]').boundingBox();
    await page.mouse.move(st2.x + st2.width - 30, st2.y + st2.height - 60); await page.mouse.down(); await page.mouse.move(st2.x + st2.width - 97, st2.y + st2.height - 101, { steps: 4 }); await page.mouse.up();
    const gPan = await gridAt();
    ok('page map: panning moves the dots with the cards', gridOk(gPan) && gPan.gs === gMax.gs, JSON.stringify({ gMax, gPan }));
    await page.click('[data-pm-z="fit"]');
    await page.keyboard.press('Escape');
    // Reset layout asks first, then puts the card back in its column.
    await page.click('[data-pm-reset]');
    await page.waitForSelector('.fx-host.fx-open [data-save]');
    await page.click('.fx-host [data-save]');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    ok('page map: Reset layout, after its confirm, puts the card back', JSON.stringify(await pos(page, '/about')) === JSON.stringify(before), JSON.stringify(await pos(page, '/about')));

    // Keyboard: Tab reaches every card, a card that takes focus off screen comes into view, and arrow keys move it.
    const reach = await page.evaluate(() => [...document.querySelectorAll('.pm-card')].every(n => n.tabIndex === 0 && n.tagName === 'BUTTON'));
    await page.click('[data-pm-z="100"]');
    await card(page, '/old-services').focus();
    await page.waitForTimeout(50);
    const seen = await page.evaluate(() => { const s = document.querySelector('[data-pm-stage]').getBoundingClientRect(), r = document.activeElement.getBoundingClientRect(); return r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom; });
    const k0 = await pos(page, '/old-services');
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Shift+ArrowRight');
    const k1 = await pos(page, '/old-services');
    ok('page map: every card is a button in the tab order, one focused off screen is brought into view, and arrow keys move it',
      reach && seen && parseInt(k1.top, 10) === parseInt(k0.top, 10) + 16 && parseInt(k1.left, 10) === parseInt(k0.left, 10) + 64, JSON.stringify({ reach, seen, k0, k1 }));
    await page.click('[data-pm-reset]'); await page.waitForSelector('.fx-host.fx-open [data-save]'); await page.click('.fx-host [data-save]'); await page.waitForFunction(() => !document.querySelector('.fx-host'));

    // Replace the URL map with a file, then remove it.
    await page.click('[data-pm-import]');
    await page.waitForSelector('.fx-host.fx-open #pm-file');
    const imp = await page.evaluate(() => ({ title: document.querySelector('.fx-host h2').textContent, save: document.querySelector('.fx-host [data-save]').textContent, text: document.querySelector('.fx-host .fx-body').innerText }));
    await page.click('.fx-host [data-save]');
    const noFile = await page.locator('.fx-host .fx-foot .err').innerText();
    await page.setInputFiles('#pm-file', { name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('decision\nkeep\n') });
    await page.click('.fx-host [data-save]');
    await page.waitForFunction(() => /no old_url column/.test(document.querySelector('.fx-host .fx-foot .err').textContent));
    await page.setInputFiles('#pm-file', { name: 'url-map.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
    await page.click('.fx-host [data-save]');
    await page.waitForFunction(() => !document.querySelector('.fx-host') && /Imported 1 row\./.test(document.querySelector('.pm-notes').textContent));
    const w = s.pmWrites.filter(x => x.method === 'POST');
    ok('page map: Replace URL map opens a sheet that says it replaces the map, asks for a file, shows the server\'s reason, and posts the CSV as JSON',
      imp.title === 'Replace the URL map' && imp.save === 'Replace URL map' && /replaces the URL map of 3 rows/.test(imp.text) && noFile === 'Choose a CSV file.' && w.length === 2 && w[1].action === 'import' && w[1].body.csv === CSV && w[1].body.name === 'url-map.csv' && /application\/json/.test(w[1].type),
      JSON.stringify({ imp: imp.title, noFile, w: w.map(x => x.action) }));
    ok('page map: after the import the page reads the map again and focus is back on the import button', s.pmGets >= 3 && await page.evaluate(() => document.activeElement && document.activeElement.hasAttribute('data-pm-import')));
    await page.click('[data-pm-remove]');
    await page.waitForSelector('.fx-host.fx-open [data-save]');
    const conf = await page.evaluate(() => ({ title: document.querySelector('.fx-host h2').textContent, save: document.querySelector('.fx-host [data-save]').textContent }));
    await page.click('.fx-host [data-save]');
    await page.waitForFunction(() => !document.querySelector('[data-pm-remove]') && /Removed the URL map/.test(document.querySelector('.pm-notes').textContent));
    const after2 = await page.evaluate(() => ({ btn: document.querySelector('[data-pm-import]').textContent, focus: document.activeElement && document.activeElement.hasAttribute('data-pm-import'), redirects: [...document.querySelectorAll('.pm-head h2')].some(h => h.textContent === 'Redirects') }));
    ok('page map: Remove URL map asks first, deletes, and the page goes back to Import URL map with focus on it',
      conf.title === 'Remove the URL map?' && conf.save === 'Remove URL map' && s.pmWrites.some(x => x.method === 'DELETE') && after2.btn === 'Import URL map' && after2.focus && !after2.redirects, JSON.stringify({ conf, after2 }));
    await ctx.close();
  }

  // Dark mode: readable (axe colour contrast in the scheme) and the dark tokens are in use.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, pageMap: true }, { scheme: 'dark', url: BASE + '#/page-map' });
    await ready(page);
    await page.screenshot({ path: path.join(OUT, 'page-map-1440-dark.png') });
    const bg = await page.evaluate(() => ({ dark: document.querySelector('#app').classList.contains('dark'), card: getComputedStyle(document.querySelector('.pm-card')).backgroundColor, ink: getComputedStyle(document.querySelector('.pm-path')).color }));
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('page map: axe, dark: 0 violations, on the dark theme', v.length === 0 && bg.dark && bg.card !== bg.ink, `${JSON.stringify(bg)} ${v.join('; ')}`);
    await ctx.close();
  }

  // Phones: the toolbar wraps, nothing scrolls sideways, the hint is hidden, and the canvas still pans by touch drag.
  for (const width of [390, 320]) {
    const { ctx, page } = await open(width, 844, { signedIn: true, pageMap: true }, { url: BASE + '#/page-map' });
    await ready(page);
    const m = await wide(page);
    const bar = await page.evaluate(() => { const b = document.querySelector('.pm-bar').getBoundingClientRect(), t = [...document.querySelectorAll('.pm-tools .btn')].map(x => x.getBoundingClientRect()); return { inside: t.every(r => r.right <= b.right + 1 && r.left >= b.left - 1), hint: getComputedStyle(document.querySelector('.pm-hint')).display }; });
    const tf0 = await page.locator('[data-pm-world]').evaluate(n => n.style.transform);
    const st = await page.locator('[data-pm-stage]').boundingBox();
    await page.mouse.move(st.x + st.width - 10, st.y + st.height - 10); await page.mouse.down(); await page.mouse.move(st.x + st.width - 120, st.y + st.height - 60, { steps: 5 }); await page.mouse.up();
    const tf1 = await page.locator('[data-pm-world]').evaluate(n => n.style.transform);
    ok(`page map: at ${width}px no sideways scroll, the toolbar wraps inside the frame, the hint is hidden and the canvas pans`, m.doc <= m.vw && bar.inside && bar.hint === 'none' && tf0 !== tf1, JSON.stringify({ m, bar, tf0, tf1 }));
    if (width === 390) {
      await page.screenshot({ path: path.join(OUT, 'page-map-390.png') });
      await page.addScriptTag({ content: AXE });
      const v = await axeRun(page);
      ok('page map: axe at 390px: 0 violations', v.length === 0, v.join('; '));
    }
    await ctx.close();
  }

  // Reduced motion: no lift on hover or drag.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, pageMap: true }, { url: BASE + '#/page-map', motion: 'reduce' });
    await ready(page);
    await card(page, '/about').hover();
    const r = await page.evaluate(() => { const n = document.querySelector('.pm-card[data-pm-card="/about"]'), cs = getComputedStyle(n); return { t: cs.transform, p: cs.transitionProperty }; });
    ok('page map: with reduced motion a card does not lift, and its movement is not animated', r.t === 'none' && !/transform|all/.test(r.p), JSON.stringify(r));
    await ctx.close();
  }

  // States: before the migration, a failed read with Retry, an older site route, a brand new site, a sitemap that
  // could not be read, and signed out.
  {
    const s = { signedIn: true, pageMap: true, pmStatus: 503 };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
    await page.waitForSelector('[data-pm-state] .locked');
    ok('page map: before the migration it says the database needs an update', /needs a database update/.test(await page.locator('#content').innerText()));
    s.pmStatus = 500;
    await reread(page);
    await page.waitForSelector('[data-pm-state] [data-retry]');
    const t = await page.locator('#content').innerText();
    s.pmStatus = 0;
    await page.click('[data-retry]');
    await ready(page);
    ok('page map: a failed read says so with Retry, and Retry loads it', /Could not load the page map/.test(t) && await page.locator('.pm-card').count() === 11, t.slice(0, 120));
    s.pmAnswer = legacyRoute();
    await reread(page);
    await page.waitForFunction(() => /older page map route/.test(document.querySelector('#content').innerText));
    ok('page map: an older site route that answers instead is named, with what to remove', /\/admin\/api\/page-map/.test(await page.locator('#content').innerText()));
    s.pmAnswer = mapEmpty();
    await reread(page);
    await page.waitForFunction(() => /No pages yet/.test(document.querySelector('#content').innerText));
    ok('page map: a brand new site says what the map lists, and Import URL map is there', await page.locator('[data-pm-import]').innerText() === 'Import URL map');
    s.pmAnswer = mapSitemapFailed();
    await reread(page);
    await page.waitForFunction(() => /could not be read/.test(document.querySelector('.pm-notes') ? document.querySelector('.pm-notes').textContent : ''));
    const n = await page.locator('.pm-notes').innerText();
    ok('page map: a sitemap that could not be read is said plainly, never as no pages', /The sitemap could not be read\. The sitemap at https:\/\/sample\.test\/sitemap\.xml could not be read \(503\)/.test(n) && await page.locator('.pm-card').count() > 0, n.slice(0, 200));
    s.pmStatus = 401;
    await reread(page);
    await page.waitForSelector('#signin');
    ok('page map: a 401 goes back to the sign-in card', await page.locator('#signin').isVisible());
    await ctx.close();
  }

  // A site's own groups: a config.js with pageMap.groups orders them after Home, before Pages and the sections.
  {
    const groups = "{ groups: [{ label: 'Offer', match: ['/services'] }, { label: 'Company', match: ['/about', '/contact'] }] }";
    const { ctx, page } = await openAny(1440, 900, { signedIn: true, pageMap: true }, { url: BASE + '#/page-map', routes: page => page.route('**/admin/config.js', async r => {
      const res = await r.fetch();
      await r.fulfill({ response: res, body: (await res.text()) + `\n;window.AdminConfig = Object.assign(window.AdminConfig || {}, { pageMap: ${groups} });\n` });
    }) });
    await ready(page);
    const heads = await page.evaluate(() => [...document.querySelectorAll('.pm-head h2')].map(x => x.textContent));
    ok('page map: a site\'s pageMap.groups come after Home, in config order, and their pages leave the default groups',
      heads[0] === 'Home' && heads[1] === 'Offer' && heads[2] === 'Company' && !heads.includes('Services'), heads.join());
    await ctx.close();
  }

  // The sheet's values (.pm-det .q): the query numbers, the URL map values and the "Sent here by" values. The dashboard's
  // body is .bare, whose rule hides the prototype's title (.wrap > .q); it must not hide these.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, pageMap: true }, { url: BASE + '#/page-map' });
    await ready(page);
    const values = async p => {
      await card(page, p).click();
      await page.waitForSelector('.fx-host.fx-open .pm-det');
      const v = await page.evaluate(() => [...document.querySelectorAll('.fx-host .pm-det .q')].map(n => {
        const r = n.getBoundingClientRect();
        return { text: n.innerText.trim(), display: getComputedStyle(n).display, shown: r.width > 0 && r.height > 0 && n.checkVisibility() };
      }));
      if (p === '/old-services') await page.screenshot({ path: path.join(OUT, 'page-map-sheet-values.png') });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.fx-host'));
      return v;
    };
    const seen = v => v.length > 0 && v.every(x => x.display !== 'none' && x.shown && x.text);
    const home = await values('/'), old = await values('/old-services'), services = await values('/services');
    ok('page map sheet shows query numbers and URL map values',
      seen(home) && home.some(x => x.text === '210 clicks, 1,200 impressions, position 1.4') &&
      seen(old) && old.some(x => x.text === 'Retire') && old.some(x => /^\/services \(301\)$/.test(x.text)) &&
      seen(services) && services.some(x => x.text === 'Retire, 301'),
      JSON.stringify({ home, old, services }));
    await ctx.close();
  }
}
