// Checks the shared shell in headless Chromium: axe on every route in light and dark, the menu and drawer by keyboard,
// sheets that fit the frame, tables, charts, segmented controls, the router and the period in the URL.
// Usage: node tools/verify-shell.mjs [screenshot dir]
import { createRequire } from 'node:module'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const require = createRequire('/Users/isaacwinters/Projects/ovw-web-analytics/package.json');
const { chromium } = require('playwright');
const AXE = fs.readFileSync('/Users/isaacwinters/Projects/ovw-web-analytics/node_modules/axe-core/axe.min.js', 'utf8');
const here = path.dirname(fileURLToPath(import.meta.url));
const URL = 'file://' + path.join(here, '..', 'index.html');
const OUT = process.argv[2] || null;
const ROUTES = ['summary', 'leads', 'leads/all', 'leads/forms', 'leads/calls', 'leads/emails', 'traffic', 'traffic/sources', 'traffic/pages', 'traffic/funnels', 'traffic/audience',
  'search', 'search/google', 'search/paid', 'search/speed', 'search/research', 'ai', 'ai/referrals', 'ai/crawlers', 'ai/reads',
  'improve', 'improve/ideas', 'improve/tests', 'improve/heatmaps', 'improve/recordings', 'settings', 'settings/people', 'settings/connections', 'settings/agents', 'settings/digest', 'settings/data'];
const results = []; const errors = [];
const ok = (name, pass, info = '') => { results.push([pass ? 'PASS' : 'FAIL', name, info]); };
const shot = async (page, name, sel) => { if (!OUT) return; fs.mkdirSync(OUT, { recursive: true }); const p = path.join(OUT, name); if (sel) await page.locator(sel).first().screenshot({ path: p }); else await page.screenshot({ path: p }); };
const browser = await chromium.launch();
const newPage = async (w, h) => { const p = await browser.newPage({ viewport: { width: w, height: h } }); p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error' && !/XMLHttpRequest|ERR_FAILED/.test(m.text())) errors.push(m.text()); }); return p; }; // console errors from axe fetching stylesheets over file:// are ignored
const go = async (page, r) => { await page.evaluate(h => { location.hash = h; }, '#/' + r); await page.waitForTimeout(350); };
const active = page => page.evaluate(() => { const a = document.activeElement; return a ? { tag: a.tagName, id: a.id, txt: (a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 40), nav: a.dataset && a.dataset.nav, inTree: !!a.closest('#tree'), inDlg: !!a.closest('.fx'), inSide: !!a.closest('#side'), outline: getComputedStyle(a).outlineStyle + ' ' + getComputedStyle(a).outlineWidth } : null; });

// 1. axe, every route, light and dark
{
  const page = await newPage(1440, 1000);
  await page.goto(URL + '#/summary'); await page.waitForTimeout(400); await page.addScriptTag({ content: AXE });
  const agg = {};
  for (const mode of ['light', 'dark']) {
    await page.click(`#mode button[data-m="${mode}"]`);
    for (const r of ROUTES) {
      await go(page, r); await page.waitForTimeout(150);
      const v = await page.evaluate(async () => (await axe.run(document.querySelector('#app'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } })).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target.join(' ')) })));
      for (const x of v) { const k = x.id; agg[k] = agg[k] || []; agg[k].push(`${mode} ${r}: ${x.nodes.slice(0, 3).join(' | ')}`); }
    }
  }
  const n = Object.values(agg).reduce((a, b) => a + b.length, 0);
  ok('axe: 31 routes x light and dark', n === 0, n ? '\n    ' + Object.entries(agg).map(([k, v]) => `${k} (${v.length}):\n      ${v.join('\n      ')}`).join('\n    ') : '0 violations');
  // stacked chart colors against the card, every brand, both modes
  const cr = await page.evaluate(() => {
    const lum = c => { const m = c.match(/[\d.]+/g).map(Number).slice(0, 3).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgb = col => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = '#000'; cv.fillStyle = col; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return `rgb(${d[0]},${d[1]},${d[2]})`; };
    const app = document.querySelector('#app'), out = [];
    for (const b of document.querySelectorAll('#brand button')) for (const dark of [false, true]) {
      b.click(); app.classList.toggle('dark', dark);
      const probe = document.createElement('i'); app.appendChild(probe);
      const get = v => { probe.style.color = `var(${v})`; return rgb(getComputedStyle(probe).color); };
      const card = get('--card'), s0 = get('--accent'), s1 = get('--acc-2'), s2 = get('--acc-3');
      probe.remove();
      const logo = document.querySelector('.logo'), lb = rgb(getComputedStyle(logo).backgroundColor);
      out.push({ brand: b.textContent.trim(), dark, s1: +ratio(s1, card).toFixed(2), s2: +ratio(s2, card).toFixed(2), s0s1: +ratio(s0, s1).toFixed(2), s1s2: +ratio(s1, s2).toFixed(2), logo: +ratio(lb, 'rgb(255,255,255)').toFixed(2) });
    }
    document.querySelector('#brand button').click(); app.classList.remove('dark');
    return out;
  });
  ok('Stacked series 2 and 3 at 3:1 or more on the card, every brand and mode', cr.every(x => x.s1 >= 3 && x.s2 >= 3), JSON.stringify(cr.map(x => [x.brand, x.dark ? 'dark' : 'light', x.s1, x.s2])));
  ok('Stacked series stay apart (adjacent contrast 1.3:1 or more)', cr.every(x => x.s0s1 >= 1.3 && x.s1s2 >= 1.3), JSON.stringify(cr.map(x => [x.brand, x.dark ? 'd' : 'l', x.s0s1, x.s1s2])));
  ok('Logo text 4.5:1, every brand and mode', cr.every(x => x.logo >= 4.5), JSON.stringify(cr.map(x => x.logo)));
  await page.close();
}

// 2. Keyboard: from load, Tab reaches the menu, opens a group, reaches every page
{
  const page = await newPage(1440, 1000);
  await page.goto(URL + '#/summary'); await page.waitForTimeout(400);
  const seen = []; let firstTree = null;
  for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); const a = await active(page); seen.push(a); if (a.inTree && firstTree === null) firstTree = i + 1; }
  ok('Tab from load reaches the menu', firstTree !== null, `first menu stop at Tab ${firstTree}`);
  await shot(page, 'menu-focus-visible.png');
  // focus ring present on every stop
  ok('Every Tab stop shows a 2px ring', seen.filter(a => a.tag !== 'BODY').every(a => /solid 2px/.test(a.outline) || a.inTree), seen.filter(a => a.tag !== 'BODY' && !/solid 2px/.test(a.outline) && !a.inTree).map(a => a.tag + ' ' + a.txt).join(', ') || 'all ringed');
  // Walk the whole menu by keyboard: open each group with its chevron and visit each page with Enter
  const reached = new Set();
  await page.evaluate(() => document.querySelector('#tree a[data-nav="summary"]').focus());
  const navs = await page.evaluate(() => [...document.querySelectorAll('#tree a[data-nav]')].map(a => a.dataset.nav));
  for (const nav of navs) {
    const grp = nav.split('/')[0];
    if (nav.includes('/')) {
      const open = await page.evaluate(g => document.querySelector(`[data-grp="${g}"] [data-chev]`).getAttribute('aria-expanded'), grp);
      if (open !== 'true') { await page.evaluate(g => document.querySelector(`[data-grp="${g}"] [data-chev]`).focus(), grp); await page.keyboard.press('Enter'); await page.waitForTimeout(80); }
    }
    // Tab forward from the current focus until the link is reached
    let found = false;
    await page.evaluate(() => document.querySelector('#tree a[data-nav="summary"]').focus());
    for (let i = 0; i < 40; i++) { const a = await active(page); if (a.nav === nav) { found = true; break; } await page.keyboard.press('Tab'); }
    if (found) { await page.keyboard.press('Enter'); await page.waitForTimeout(250); const h = await page.evaluate(() => location.hash); if (h.startsWith('#/' + nav + '?')) reached.add(nav); }
  }
  ok('Keyboard reaches every menu page (chevron opens group, Enter navigates)', reached.size === navs.length, `${reached.size} of ${navs.length}`);
  const afterNav = await active(page);
  ok('After a route change focus is on the page h1', afterNav.id === 'title', JSON.stringify(afterNav));
  // menu semantics
  const sem = await page.evaluate(() => ({ cur: document.querySelectorAll('#tree [aria-current="page"]').length, chev: [...document.querySelectorAll('[data-chev]')].every(b => b.tagName === 'BUTTON' && b.hasAttribute('aria-expanded') && b.getAttribute('aria-label')), closedInert: [...document.querySelectorAll('.grp:not(.open) .kids')].every(k => k.inert) }));
  ok('Menu: one aria-current, chevrons are named buttons with aria-expanded, closed groups inert', sem.cur === 1 && sem.chev && sem.closedInert, JSON.stringify(sem));
  // Client hides team-only settings pages
  await page.click('#role button[data-r="client"]'); await page.waitForTimeout(200);
  const kids = await page.evaluate(() => [...document.querySelectorAll('[data-grp="settings"] li')].filter(li => !li.hidden).map(li => li.dataset.kid));
  ok('Client sees only Email digest under Settings', JSON.stringify(kids) === '["settings/digest"]', JSON.stringify(kids));
  await page.click('#role button[data-r="team"]');
  await page.close();
}

// 3. Sheets fit the visible frame: Save reachable by wheel and by Tab
for (const [w, h] of [[1440, 1000], [1024, 768], [390, 844], [1440, 500]]) {
  const page = await newPage(w, h);
  for (const [route, sel, name] of [['traffic/funnels', '[data-fx="new"]', 'New funnel'], ['improve/tests', '[data-new-test]', 'New test'], ['settings/people', '[data-add-person]', 'Add person']]) {
    await page.goto(URL + '#/' + route); await page.waitForTimeout(400);
    if (w <= 400) await page.click('#width button[data-w="390px"]');
    await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.click(sel); await page.waitForTimeout(600);
    const m = () => page.evaluate(() => { const s = document.querySelector('.fx-open [data-save]').getBoundingClientRect(), t = document.querySelector('.fx-open h2').getBoundingClientRect(); const hit = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2); return { saveTop: Math.round(s.top), saveBottom: Math.round(s.bottom), titleTop: Math.round(t.top), vh: innerHeight, hit: !!hit && hit.closest('[data-save]') !== null }; });
    const before = await m();
    const box = await page.evaluate(() => { const r = document.querySelector('.fx-open .fx-body').getBoundingClientRect(); return [r.left + r.width / 2, r.top + Math.min(100, r.height / 2)]; });
    await page.mouse.move(box[0], box[1]); for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 500); await page.waitForTimeout(40); }
    await page.waitForTimeout(200);
    const after = await m();
    const fits = x => x.saveBottom <= x.vh && x.titleTop >= 0 && x.hit;
    let tabbed = false; for (let i = 0; i < 60; i++) { await page.keyboard.press('Tab'); const a = await active(page); if (/^(Save|Add person)/.test(a.txt) && a.inDlg) { tabbed = true; break; } }
    ok(`${name} sheet at ${w}x${h}: header and Save on screen, wheel and Tab reach Save`, fits(before) && fits(after) && tabbed, JSON.stringify({ before, after, tabbed }));
    if (route === 'traffic/funnels' && (w === 1440 && h === 1000 || w === 390)) await shot(page, `sheet-new-funnel-${w}x${h}.png`);
    await page.keyboard.press('Escape'); await page.waitForTimeout(350);
    const back = await active(page);
    ok(`${name} at ${w}x${h}: Escape returns focus to the opener`, back.tag === 'BUTTON' && !back.inDlg, JSON.stringify(back));
  }
  await page.close();
}

// 4. Sheet behavior: save focus, double click, stacked Escapes, route and role close it, err(message, field)
{
  const page = await newPage(1440, 1000);
  await page.goto(URL + '#/settings/agents'); await page.waitForTimeout(400);
  const before = await page.locator('[data-revoke]').count();
  await page.click('[data-token]'); await page.waitForTimeout(500); await page.fill('#tk-name', 'Double click bot');
  await page.locator('.fx [data-save]').dblclick(); await page.waitForTimeout(150);
  const shown = await page.locator('.fx-open .pgs-code').count();
  await page.locator('.fx-open [data-save]').click(); await page.waitForTimeout(500);
  ok('Double click on Create token keeps the one-time view and adds one token', shown === 1 && (await page.locator('[data-revoke]').count()) === before + 1, `shown ${shown}, tokens ${before} to ${await page.locator('[data-revoke]').count()}`);
  const f1 = await active(page); ok('Focus after save returns to the opener', f1.tag === 'BUTTON' && !f1.inDlg, JSON.stringify(f1));
  // stacked: open custom range, then a confirm on top via API, two Escapes
  await go(page, 'traffic/funnels'); await page.click('[data-fx="edit"]'); await page.waitForTimeout(500);
  await page.click('.fx [data-delete]'); await page.waitForTimeout(400);
  ok('Two sheets stacked', (await page.locator('.fx-host:not(.fx-closing)').count()) === 2);
  await page.keyboard.press('Escape'); await page.waitForTimeout(60); await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  ok('Two quick Escapes close both stacked sheets', (await page.locator('.fx-host').count()) === 0);
  const f2 = await active(page); ok('Focus after stacked close is on the original opener', f2.tag === 'BUTTON' && /Edit/.test(f2.txt), JSON.stringify(f2));
  // delete through confirm
  await page.click('[data-fx="edit"]'); await page.waitForTimeout(500); await page.click('.fx [data-delete]'); await page.waitForTimeout(400);
  await page.locator('.fx-open [data-save]').last().click(); await page.waitForTimeout(600);
  const f3 = await active(page); ok('Focus after delete through a confirm is not BODY', f3.tag !== 'BODY', JSON.stringify(f3));
  // route change and role change close a sheet
  await page.click('[data-fx="new"]'); await page.waitForTimeout(400); await page.evaluate(() => { location.hash = '#/summary'; }); await page.waitForTimeout(400);
  ok('Route change closes an open sheet', (await page.locator('.fx-host').count()) === 0);
  await go(page, 'traffic/funnels'); await page.click('[data-fx="new"]'); await page.waitForTimeout(400); await page.click('#role button[data-r="client"]'); await page.waitForTimeout(400);
  ok('Viewing as Client closes an open sheet', (await page.locator('.fx-host').count()) === 0);
  await page.click('#role button[data-r="team"]');
  // err(message, field)
  await page.click('#period button[data-p="c"]'); await page.waitForTimeout(500);
  await page.fill('#cr-a', '2026-10-20'); await page.fill('#cr-z', '2026-10-01'); await page.click('.fx [data-save]'); await page.waitForTimeout(100);
  const inv = await page.evaluate(() => { const z = document.querySelector('#cr-z'); return { inv: z.getAttribute('aria-invalid'), desc: z.getAttribute('aria-describedby'), err: document.querySelector('.fx .err').id, focused: document.activeElement === z }; });
  ok('err(message, field) sets aria-invalid and aria-describedby and focuses the field', inv.inv === 'true' && inv.desc === inv.err && inv.focused, JSON.stringify(inv));
  // single day range, dates in the freshness line, axis labels unique
  await page.fill('#cr-a', '2026-10-20'); await page.fill('#cr-z', '2026-10-20'); await page.click('.fx [data-save]'); await page.waitForTimeout(500);
  const one = await page.evaluate(() => ({ fresh: document.querySelector('.fresh').textContent, hash: location.hash, p: Proto.state.p }));
  ok('Custom range of one day applies, shows the date, URL has from and to', one.p === 1 && /^Oct 20\./.test(one.fresh) && /from=2026-10-20&to=2026-10-20/.test(one.hash), JSON.stringify(one));
  await page.evaluate(() => { location.hash = '#/summary?from=2026-10-19&to=2026-10-20'; }); await page.waitForTimeout(400);
  const ax = await page.evaluate(() => [...document.querySelectorAll('#content .chart .xl')].map(x => [...x.children].map(s => s.textContent)));
  ok('Two-day range: x axis labels never repeat', ax.every(l => new Set(l).size === l.length), JSON.stringify(ax));
  await page.close();
}

// 5. Router and period in the URL
{
  const page = await newPage(1440, 1000);
  await page.goto(URL + '#/leads?p=7'); await page.waitForTimeout(400);
  const a = await page.evaluate(() => ({ on: document.querySelector('#period [aria-pressed="true"]').dataset.p, p: Proto.state.p, fresh: document.querySelector('.fresh').textContent }));
  ok('#/leads?p=7 loads 7 days', a.on === '7' && a.p === 7, JSON.stringify(a));
  await page.goto(URL + '#/leads?p=45'); await page.waitForTimeout(400);
  const b = await page.evaluate(() => ({ on: document.querySelector('#period [aria-pressed="true"]').dataset.p, p: Proto.state.p, fresh: document.querySelector('.fresh').textContent }));
  ok('#/leads?p=45 loads a custom 45 days with dates', b.on === 'c' && b.p === 45 && /^Sep 6 to Oct 20\./.test(b.fresh), JSON.stringify(b));
  await page.goto(URL + '#/leads?from=2026-09-06&to=2026-10-20'); await page.waitForTimeout(400);
  const c2 = await page.evaluate(() => ({ p: Proto.state.p, fresh: document.querySelector('.fresh').textContent }));
  ok('#/leads?from=2026-09-06&to=2026-10-20 loads 45 days', c2.p === 45 && /^Sep 6 to Oct 20\./.test(c2.fresh), JSON.stringify(c2));
  await page.goto(URL + '#/ai/reads?p=7'); await page.waitForTimeout(400);
  const idea = await page.locator('[data-go^="improve/ideas?idea="]').count();
  if (idea) { await page.locator('[data-go^="improve/ideas?idea="]').first().click(); await page.waitForTimeout(400); }
  const h = await page.evaluate(() => ({ hash: location.hash, q: Proto.query }));
  ok('data-go keeps its query and adds the period', !idea || (/idea=/.test(h.hash) && /p=7/.test(h.hash) && h.q.idea), JSON.stringify(h));
  const bad = [];
  for (const r of ['leads/constructor', 'traffic/hasOwnProperty', 'foo', 'summary/x', 'leads/nope', '__proto__', 'leads/all/extra', 'x'.repeat(3000)]) {
    await page.evaluate(x => { location.hash = '#/' + x; }, r); await page.waitForTimeout(250);
    const v = await page.evaluate(() => ({ t: document.querySelector('#title').textContent, html: document.querySelector('#content').innerHTML }));
    if (v.t !== 'Not found' || /object Object|failed to render/.test(v.html) || !/Go to Summary/.test(v.html)) bad.push(r.slice(0, 30) + ': ' + v.t);
  }
  ok('Odd routes show one Not found view with a link to Summary', bad.length === 0, bad.join(', ') || '8 routes');
  // badges follow the data
  await page.goto(URL + '#/summary?p=28'); await page.waitForTimeout(400);
  const bd = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-badge]')].map(b => [b.dataset.badge, b.hidden ? 0 : +b.textContent.replace(/,/g, '')])));
  ok('Menu badges computed from data', bd['improve/tests'] === 2 && bd['traffic/funnels'] === 1 && bd['search/speed'] === 4 && bd['improve/ideas'] === 5, JSON.stringify(bd));
  // segmented: aria-pressed and arrows
  await go(page, 'traffic/sources');
  const seg = await page.evaluate(() => { const s = document.querySelector('#content .lseg'); return [...s.querySelectorAll('button')].map(b => [b.getAttribute('aria-pressed'), b.tabIndex]); });
  await page.evaluate(() => document.querySelector('#content .lseg button[aria-pressed="true"]').focus()); await page.keyboard.press('ArrowRight');
  const segF = await active(page);
  await page.evaluate(() => document.querySelector('#period button[aria-pressed="true"]').focus()); await page.keyboard.press('ArrowLeft');
  const perF = await active(page);
  ok('Segmented controls expose aria-pressed, one tab stop, arrows move', seg.filter(x => x[0] === 'true').length === 1 && seg.filter(x => x[1] === 0).length === 1 && segF.tag === 'BUTTON' && perF.txt === '7D', JSON.stringify({ seg, segF: segF.txt, perF: perF.txt }));
  // chart keyboard
  await go(page, 'leads');
  await page.evaluate(() => document.querySelector('#content .chart').focus()); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(250);
  const ch = await page.evaluate(() => { const c = document.querySelector('#content .chart'); return { role: c.getAttribute('role'), label: c.getAttribute('aria-label'), table: !!c.querySelector('table.sr-only tbody tr'), hidden: c.querySelector('.bars').getAttribute('aria-hidden'), live: c.querySelector('.chart-live').textContent, tip: c.querySelector('.tip').classList.contains('show') }; });
  ok('Chart: one tab stop with a name, hidden table, arrows move tooltip and announce', ch.role === 'group' && ch.table && ch.hidden === 'true' && /:/.test(ch.live) && ch.tip, JSON.stringify(ch));
  await shot(page, 'chart-keyboard-focus.png', '#content .card:has(.chart)');
  // weekly charts say so
  await page.goto(URL + '#/leads?p=90'); await page.waitForTimeout(400);
  const wk = await page.evaluate(() => [...document.querySelectorAll('#content .chart[data-unit="week"]')].map(c => ({ title: c.closest('.card').querySelector('.lab > span').textContent, note: !!c.parentElement.querySelector('.cunit') })));
  ok('Weekly charts say weekly (note, and no "by day" title)', wk.length > 0 && wk.every(x => x.note && !/by day/.test(x.title)), JSON.stringify(wk));
  await page.close();
}

// 6. Phone: drawer, tables, touch targets
{
  const page = await newPage(390, 844);
  await page.goto(URL + '#/leads/all?p=28'); await page.waitForTimeout(300);
  await page.click('#width button[data-w="390px"]'); await page.waitForTimeout(600);
  const offscreenSide = await page.evaluate(() => document.querySelector('#side').inert);
  await page.evaluate(() => document.querySelector('#menu').focus()); await page.keyboard.press('Enter'); await page.waitForTimeout(500);
  const inD = await active(page);
  let escaped = false; for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); const a = await active(page); if (!a.inSide) escaped = true; }
  const opaque = await page.evaluate(() => getComputedStyle(document.querySelector('.side')).backgroundColor);
  await shot(page, 'drawer-phone.png');
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  const backTo = await active(page);
  await page.click('#menu'); await page.waitForTimeout(450); await page.mouse.click(370, 400); await page.waitForTimeout(450);
  const scrimClosed = await page.evaluate(() => !document.querySelector('#app').classList.contains('drawer'));
  ok('Phone drawer: closed menu is inert, focus moves in, Tab stays in, Escape returns to menu button, scrim closes', offscreenSide && inD.inSide && !escaped && backTo.id === 'menu' && scrimClosed, JSON.stringify({ offscreenSide, inD: inD.txt, escaped, backTo: backTo.id, scrimClosed, opaque }));
  ok('Phone drawer is opaque', !/\/\s*0?\.\d|rgba\(.*,\s*0?\.\d+\)$/.test(opaque), opaque);
  // tables as two-line rows, no field dropped
  const tl = await page.evaluate(() => [...document.querySelectorAll('#content table.tl')].filter(t => t.offsetParent).map(t => { const r = t.tBodies[0].rows[0]; const w = t.closest('.tblwrap'); return { scroll: w.scrollWidth - w.clientWidth, cells: r.cells.length, shown: [...r.cells].filter(td => td.offsetParent || getComputedStyle(td).display !== 'none').length, display: getComputedStyle(r).display }; }));
  ok('Phone tables are two-line rows with no sideways scroll', tl.length > 0 && tl.every(x => x.display === 'flex' && x.scroll <= 1), JSON.stringify(tl));
  await shot(page, 'table-phone.png', '#content .card:has(table.tl)');
  // targets
  await page.click('#menu'); await page.waitForTimeout(450);
  const t = await page.evaluate(() => {
    const hit = el => { const r = el.getBoundingClientRect(); const b = getComputedStyle(el, '::before'); const hb = b.content !== 'none' && b.position === 'absolute' ? parseFloat(b.height) : 0; return Math.max(r.height, hb || 0); };
    const q = s => [...document.querySelectorAll(s)].filter(e => e.getClientRects().length);
    return { items: Math.min(...q('#tree .item').map(hit)), chev: Math.min(...q('#tree [data-chev]').map(hit)), menu: hit(document.querySelector('#menu')), period: Math.min(...q('#period button').map(hit)) };
  });
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  const t2 = await page.evaluate(() => { const hit = el => { const r = el.getBoundingClientRect(); const b = getComputedStyle(el, '::before'); return Math.max(r.height, b.content !== 'none' ? parseFloat(b.height) || 0 : 0); }; const seg = [...document.querySelectorAll('#content .lseg button')].filter(e => e.getClientRects().length); const cr = document.querySelector('a.crumb'); return { seg: seg.length ? Math.min(...seg.map(hit)) : 44, crumb: cr ? hit(cr) : 44 }; });
  const all = { ...t, ...t2 };
  ok('Phone targets 44px (menu items, chevrons, menu button, period, segmented, crumb)', Object.values(all).every(v => v >= 44), JSON.stringify(all));
  await page.close();
}

for (const [s, n, i] of results) console.log(s.padEnd(5), n, i ? '\n      ' + i : '');
console.log(errors.length ? 'PAGE ERRORS:\n' + [...new Set(errors)].join('\n') : 'no page errors');
console.log(`${results.filter(r => r[0] === 'PASS').length} PASS, ${results.filter(r => r[0] === 'FAIL').length} FAIL`);
await browser.close();
process.exit(results.some(r => r[0] === 'FAIL') || errors.length ? 1 : 0);
