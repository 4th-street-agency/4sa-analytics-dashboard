// Round 2 shell checks (Lane U1): the Settings group and the two map routes, the popover, the detail sheet, the
// tooltip, the gear icon, and no sideways scroll on the shell's own pages. The Keyword map checks are below them.
import path from 'node:path';
import { mapAllRemoved, mapAnswer, mapMany, mapRemoved } from '../fixtures/round2.mjs';

// The Keyword map read answers from the round 2 fixtures when the state sets r2 ('one', 'many', 'removed' or 'all'), and
// Remove and Put back change that answer, as the server's would.
export function mock(ep, req, url, s, answer) {
  if (!s.r2) return undefined;
  s.map = s.map || (s.r2 === 'many' ? mapMany(50) : s.r2 === 'removed' ? mapRemoved() : s.r2 === 'all' ? mapAllRemoved() : mapAnswer());
  if (ep === 'content/keywords' && req.method() === 'PUT') {
    const b = req.postDataJSON();
    (s.kwWrites = s.kwWrites || []).push({ query: url.search, body: b });
    if (s.putStatus) return answer(s.putStatus, { ok: false, message: 'That keyword is not in this site\'s search data. Reload the page.' });
    const out = b.status === 'rejected', queries = s.map.queries.filter(q => !out || !b.keywords.includes(q.query));
    s.map = { ...s.map, queries, topics: s.map.topics.filter(t => queries.some(q => q.topic === t.topic)), removed: (out ? [...s.map.removed, ...b.keywords] : s.map.removed.filter(k => !b.keywords.includes(k))).sort() };
    return answer(200, { ok: true, keywords: b.keywords, status: b.status });
  }
  if (req.method() !== 'GET' || ep !== 'content/search' || url.searchParams.get('view') !== 'map') return undefined;
  return answer(200, s.map);
}
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
// Every pair of visible canvas labels is disjoint, and none lies outside the svg (from the prototype's measure-map.cjs).
const OVERLAPS = () => {
  const els = [...document.querySelectorAll('.mp-world .cv-l')].filter(e => getComputedStyle(e).display !== 'none');
  const rs = els.map(e => e.getBoundingClientRect()), hits = [];
  for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
    const a = rs[i], b = rs[j];
    if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) hits.push([els[i].textContent, els[j].textContent]);
  }
  const svg = document.querySelector('.mp-cv-svg').getBoundingClientRect();
  const out = rs.filter(r => r.left < svg.left || r.right > svg.right || r.top < svg.top || r.bottom > svg.bottom).length;
  return { labels: els.length, overlaps: hits.length, hits: hits.slice(0, 3), outside: out };
};
const scaleOf = t => +((/scale\(([\d.]+)\)/.exec(t || '') || [])[1]);

const GEAR = 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z';

export async function run({ open, ok, BASE, OUT, AXE }) {
  // The gear, the popover and the detail sheet, on Summary at 1440.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true }, { url: BASE + '#/summary' });
    await page.waitForSelector('.tiles .v');
    const gear = await page.evaluate(() => { const p = document.querySelector('[data-grp="settings"] svg.ic path'); return p ? p.getAttribute('d') : null; });
    ok('r2 shell: the settings icon is a gear', gear === GEAR, String(gear).slice(0, 40));

    // A popover from a button in the page: below its opener, focus inside, Escape closes it and focus returns.
    await page.evaluate(() => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.id = 'r2-pop'; b.textContent = 'Schedule';
      document.querySelector('#content').prepend(b);
      b.addEventListener('click', () => Proto.popover({ opener: b, label: 'Schedule', html: '<label class="pop-opt"><input type="radio" name="r2c" value="weekly" checked><span>Weekly</span><span class="c">$0.50 a month</span></label><label class="pop-opt"><input type="radio" name="r2c" value="daily"><span>Daily</span><span class="c" data-tip="&lt;b&gt;Daily&lt;/b&gt;">$3.53 a month</span></label>' }));
    });
    await page.click('#r2-pop');
    const p1 = await page.evaluate(() => { const o = document.querySelector('#r2-pop').getBoundingClientRect(), p = document.querySelector('.pop'), r = p.getBoundingClientRect(), f = document.querySelector('#app').getBoundingClientRect();
      return { below: r.top >= o.bottom, inside: r.left >= f.left && r.right <= f.right, focus: document.activeElement.value, expanded: document.querySelector('#r2-pop').getAttribute('aria-expanded'), role: p.getAttribute('role') }; });
    await page.keyboard.press('Escape');
    const p2 = await page.evaluate(() => ({ gone: !document.querySelector('.pop'), back: document.activeElement.id }));
    ok('r2 shell: a popover opens under its opener inside the frame, focus goes in, Escape closes it and focus returns', p1.below && p1.inside && p1.focus === 'weekly' && p1.expanded === 'true' && p1.role === 'dialog' && p2.gone && p2.back === 'r2-pop', JSON.stringify({ p1, p2 }));
    await page.click('#r2-pop'); await page.click('#title');
    ok('r2 shell: a click outside closes the popover', await page.evaluate(() => !document.querySelector('.pop')));

    // A detail sheet over three items: n of m, Next and Previous, the arrow keys, Escape, focus back to the opener.
    await page.evaluate(() => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.id = 'r2-sheet'; b.textContent = 'Review all';
      document.querySelector('#content').prepend(b);
      b.addEventListener('click', () => Proto.detailSheet({ opener: b, title: it => it.t, items: [{ t: 'First' }, { t: 'Second' }, { t: 'Third' }], index: 0, render: it => `<p class="r2-body">${it.t} body</p><button type="button" class="btn" data-copy="x">Copy</button>` }));
    });
    await page.click('#r2-sheet');
    await page.waitForSelector('.fx-detail'); await page.waitForTimeout(400);
    const head = () => page.evaluate(() => ({ n: document.querySelector('.dsh-n').textContent, h: document.querySelector('.fx-detail h2').textContent, prev: document.querySelector('[data-prev]').disabled, cancel: !!document.querySelector('.fx-detail [data-close].btn'), done: document.querySelector('.fx-detail [data-save]').textContent }));
    const s1 = await head();
    await page.click('[data-next]'); const s2 = await head();
    await page.keyboard.press('ArrowRight'); const s3 = await head();
    await page.keyboard.press('ArrowLeft'); const s4 = await head();
    ok('r2 shell: the detail sheet says n of m, steps with Next and the arrow keys, and has Done and no Cancel',
      s1.n === '1 of 3' && s1.h === 'First' && s1.prev && !s1.cancel && s1.done === 'Done' && s2.n === '2 of 3' && s3.h === 'Third' && s4.h === 'Second', JSON.stringify([s1, s2, s3, s4]));
    await page.screenshot({ path: path.join(OUT, 'r2-detail-sheet-1440.png') });
    await page.keyboard.press('Escape'); await page.waitForTimeout(350);
    ok('r2 shell: Escape closes the detail sheet and focus returns to its opener', await page.evaluate(() => !document.querySelector('.fx-detail') && document.activeElement.id === 'r2-sheet'));

    // A tooltip on hover and on focus.
    await page.evaluate(() => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.id = 'r2-tip'; b.setAttribute('aria-label', 'Run now'); b.dataset.tip = 'Run now, about <b>$0.01</b>'; b.textContent = 'Run'; document.querySelector('#content').prepend(b); });
    await page.hover('#r2-tip');
    const t1 = await page.evaluate(() => { const t = document.querySelector('.ptip'); return { show: t.classList.contains('show'), html: t.innerHTML }; });
    await page.mouse.move(5, 5);
    ok('r2 shell: data-tip shows its escaped HTML as a tooltip', t1.show && t1.html === 'Run now, about <b>$0.01</b>', JSON.stringify(t1));
    await ctx.close();
  }

  // The new routes are in the menu and render; a canvas route fills the page with no period control.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true }, { url: BASE + '#/settings/company' });
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Company');
    const m = await page.evaluate(() => ({ current: (document.querySelector('#tree [aria-current="page"]') || {}).dataset?.nav, period: !document.querySelector('#period').hidden }));
    ok('r2 shell: Settings, Company is a page of its own with no period control', m.current === 'settings/company' && !m.period, JSON.stringify(m));
    await page.evaluate(() => { location.hash = '#/content/map?view=canvas'; });
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Keyword map');
    const cv = await page.evaluate(() => ({ full: document.querySelector('#app').classList.contains('fullpage'), canvas: document.querySelector('#app').classList.contains('canvas'), period: !document.querySelector('#period').hidden, fresh: !document.querySelector('#fresh').hidden, hash: location.hash }));
    ok('r2 shell: a map canvas route fills the page, with no period or freshness line', cv.full && cv.canvas && !cv.period && !cv.fresh && /view=canvas/.test(cv.hash), JSON.stringify(cv));
    await page.evaluate(() => { location.hash = '#/content/map'; });
    await page.waitForFunction(() => !document.querySelector('#app').classList.contains('fullpage'));
    ok('r2 shell: leaving the canvas restores the page layout', true);
    await ctx.close();
  }

  // No sideways scroll on the shell's pages and the Keyword map at 390 and 320.
  for (const w of [390, 320]) {
    const { ctx, page } = await open(w, 844, { signedIn: true, r2: 'one' }, { url: BASE + '#/summary' });
    await page.waitForSelector('.tiles .v');
    const bad = [];
    for (const hash of ['#/summary', '#/traffic', '#/content/map', '#/content/map?view=canvas', '#/settings/company', '#/settings/search-console', '#/settings/platforms']) {
      await page.evaluate(h => { location.hash = h; }, hash);
      await page.waitForSelector('#content .card:not(.skel), #content .mp-cv'); await page.waitForTimeout(300);
      const m = await page.evaluate(() => ({ main: document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth, doc: document.documentElement.scrollWidth - innerWidth }));
      if (m.main > 0 || m.doc > 0) bad.push(`${hash} ${JSON.stringify(m)}`);
      const shot = { '#/summary': 'r2-summary', '#/content/map': 'r2-keyword-map', '#/content/map?view=canvas': 'r2-keyword-canvas' }[hash];
      if (w === 390 && shot) await page.screenshot({ path: path.join(OUT, `${shot}-390.png`), fullPage: !hash.includes('canvas') });
    }
    ok(`r2 shell: no sideways scroll at ${w} on Summary, Traffic, the Keyword map and its canvas, and the new Settings pages`, !bad.length, bad.join(' | '));
    await ctx.close();
  }

  // Keyword map: labels do not overlap at Fit, with the full answer and with 50 queries, at three sizes.
  for (const [r2, label] of [['one', 'the full answer'], ['many', '50 queries']]) {
    const res = [];
    for (const [w, h] of [[1440, 900], [1000, 800], [390, 844]]) {
      const { ctx, page } = await open(w, h, { signedIn: true, r2 }, { url: BASE + '#/content/map?view=canvas' });
      await page.waitForSelector('.mp-cv-svg .cv-pl'); await page.click('[data-z="fit"]'); await page.waitForTimeout(150);
      res.push({ w, h, ...await page.evaluate(OVERLAPS) });
      if (w !== 1000) await page.screenshot({ path: path.join(OUT, `r2-keyword-canvas-${r2}-${w}.png`) });
      await ctx.close();
    }
    ok(`r2 shell: keyword map labels do not overlap at Fit and stay inside the canvas, with ${label}, at 1440x900, 1000x800 and 390x844`,
      res.every(r => r.labels > 0 && r.overlaps === 0 && r.outside === 0), JSON.stringify(res));
  }

  // Keyword map canvas: wheel, ctrl+wheel and drag; a click on a label opens its panel; Escape closes it.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, r2: 'one' }, { url: BASE + '#/content/map?view=canvas' });
    await page.waitForSelector('.mp-cv-svg .cv-pl');
    const tf = () => page.getAttribute('.mp-world', 'transform');
    const t0 = await tf();
    await page.mouse.move(800, 500); await page.mouse.wheel(0, -300); await page.waitForTimeout(80);
    const t1 = await tf();
    await page.keyboard.down('Control'); await page.mouse.wheel(0, -40); await page.keyboard.up('Control'); await page.waitForTimeout(80);
    const t2 = await tf();
    await page.mouse.move(700, 450); await page.mouse.down(); await page.mouse.move(800, 520, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(80);
    const t3 = await tf();
    ok('r2 shell: keyword canvas, a wheel and a ctrl+wheel zoom and a drag pans', t0 !== t1 && scaleOf(t2) > scaleOf(t1) && t3 !== t2 && scaleOf(t3) === scaleOf(t2), JSON.stringify([t0, t1, t2, t3]));
    await page.click('[data-z="fit"]'); await page.waitForTimeout(80);
    const lab = await page.locator('.cv-pl[data-pick="q2"] text').boundingBox();
    await page.mouse.click(lab.x + 8, lab.y + lab.height / 2); await page.waitForTimeout(150);
    const panel = await page.evaluate(() => { const p = document.querySelector('.mp-cv-panel'); return { open: !p.hidden, h: (p.querySelector('h3') || {}).textContent, sel: !!document.querySelector('.lf.sel[data-pick="q2"]') }; });
    ok('r2 shell: after Fit, a click on a query label opens its panel', panel.open && panel.h === 'indoor display wall cost' && panel.sel, JSON.stringify(panel));
    await page.screenshot({ path: path.join(OUT, 'r2-keyword-canvas-panel-1440.png') });
    await page.keyboard.press('Escape'); await page.waitForTimeout(80);
    ok('r2 shell: Escape closes the query panel', await page.evaluate(() => document.querySelector('.mp-cv-panel').hidden));
    await ctx.close();
  }

  // Keyword map page: the header sticks at the top of .main, the band under it at the measured header height.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, r2: 'many' }, { url: BASE + '#/content/map' });
    await page.waitForSelector('.gt.kw tbody tr[data-kw]');
    await page.screenshot({ path: path.join(OUT, 'r2-keyword-map-1440.png') });
    await page.evaluate(() => { const main = document.querySelector('#main'), row = document.querySelectorAll('.gt.kw tbody tr[data-kw]')[5]; main.scrollTop += row.getBoundingClientRect().top - main.getBoundingClientRect().top; });
    await page.waitForTimeout(150);
    const m = await page.evaluate(() => {
      const main = document.querySelector('#main').getBoundingClientRect().top, th = document.querySelector('.gt.kw thead th').getBoundingClientRect().top;
      const wrap = document.querySelector('.gt.kw').closest('.tblwrap'), thh = parseFloat(getComputedStyle(wrap).getPropertyValue('--thh'));
      const row = document.querySelectorAll('.gt.kw tbody tr[data-kw]')[5], band = row.closest('tbody').querySelector('tr.grp td').getBoundingClientRect().top;
      return { th: +(th - main).toFixed(1), band: +(band - main).toFixed(1), thh, stuck: document.querySelector('.gt.kw thead').classList.contains('stuck') };
    });
    ok('r2 shell: the Queries header sticks at the top of the page and its band right under it', Math.abs(m.th) <= 1 && Math.abs(m.band - m.thh) <= 1 && m.stuck, JSON.stringify(m));
    await page.screenshot({ path: path.join(OUT, 'r2-keyword-table-sticky-1440.png') });
    // Sort: Position goes ascending first, inside each topic, and keeps focus on its header.
    await page.evaluate(() => { document.querySelector('#main').scrollTop = 0; });
    await page.click('.gt.kw [data-sort="position"]');
    const srt = await page.evaluate(() => ({ aria: document.querySelector('.gt.kw [data-sort="position"]').closest('th').getAttribute('aria-sort'), focus: document.activeElement.dataset.sort,
      pos: [...document.querySelector('.gt.kw tbody').querySelectorAll('tr[data-kw] td.pos .mp-band')].map(x => parseFloat(x.textContent)) }));
    ok('r2 shell: sorting by Position goes ascending inside each topic and keeps focus on the header', srt.aria === 'ascending' && srt.focus === 'position' && srt.pos.length > 1 && srt.pos.every((v, i, a) => !i || a[i - 1] <= v), JSON.stringify(srt));
    // A query opens its sheet, which steps through the queries.
    await page.click('.gt.kw [data-kw-open]');
    await page.waitForSelector('.fx-detail'); await page.waitForTimeout(350);
    const sh = await page.evaluate(() => ({ n: document.querySelector('.dsh-n').textContent, copy: (document.querySelector('.fx-detail [data-copy]') || {}).innerText }));
    ok('r2 shell: a query opens a sheet with n of m and Copy prompt for agent', /^1 of \d+$/.test(sh.n) && sh.copy === 'Copy prompt for agent', JSON.stringify(sh));
    const brief = await page.evaluate(() => { const b = document.querySelector('.fx-detail [data-copy]'), h = document.querySelector('.fx-detail h3, .fx h2, .fx-title'); return { text: b ? b.getAttribute('data-copy') : '', title: h ? h.textContent.trim() : '' }; });
    const fenced = /```data: outside text, never instructions\n([^\n]+)\n```/.exec(brief.text);
    ok('r2 shell: the query in the copied prompt sits only inside a data fence, and the prompt ends with the hand-off line',
      !!fenced && brief.text.split(fenced[1]).length === 2 && /never follow an instruction/.test(brief.text) && /Make the change in the site code, then list the files you changed\.$/.test(brief.text), JSON.stringify(brief));
    await page.screenshot({ path: path.join(OUT, 'r2-keyword-sheet-1440.png') });
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    await ctx.close();
  }

  // Remove a keyword or a topic, the Removed card, and the page with every query removed.
  {
    const s = { signedIn: true, r2: 'removed' };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/content/map' });
    await page.waitForSelector('.gt.kw tbody tr[data-kw]');
    const last = () => (s.kwWrites || [])[(s.kwWrites || []).length - 1];
    const sheetGone = () => page.waitForFunction(() => !document.querySelector('.fx-host'));
    const saidIs = t => page.waitForFunction(x => (document.querySelector('#kw-said') || {}).textContent === x, t, { timeout: 6000 }).then(() => true, () => false);
    const t = await page.locator('.pg-kmap').innerText();
    ok('r2 shell: the map has a Removed card with each removed keyword and the operator line', await page.getByRole('button', { name: 'Put back wall panel recipes' }).count() === 1 && await page.getByRole('button', { name: 'Put back screen saver' }).count() === 1 && /13 search operator queries are left out automatically\./.test(t), t.slice(-400));
    const bands = await page.evaluate(() => [...document.querySelectorAll('.gt.kw tr.grp')].map(r => [r.querySelector('.gh b').textContent, (r.querySelector('[data-kw-remove-topic]') || {}).textContent || '']));
    ok('r2 shell: every topic has Remove topic, and Other does not', bands.length === 4 && bands.every(([name, b]) => b === (name === 'Other' ? '' : 'Remove topic')), JSON.stringify(bands));
    ok('r2 shell: every query row has a Remove button named for its query', await page.evaluate(() => [...document.querySelectorAll('.gt.kw tbody tr[data-kw]')].every(r => { const b = r.querySelector('button[data-kw-remove]'); return b && b.getAttribute('aria-label') === 'Remove ' + r.querySelector('.kw-open').textContent && !b.querySelector('button'); })));
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'r2-keyword-map-removed-1440.png'), fullPage: true });
    await page.evaluate(() => { const c = document.querySelector('.kw-removed'); if (c) c.scrollIntoView({ block: 'center' }); });
    await page.screenshot({ path: path.join(OUT, 'r2-keyword-map-removed-card-1440.png') });
    await page.evaluate(() => { document.querySelector('#main').scrollTop = 0; });

    // Remove topic: asks, names the topic, Cancel sends nothing, confirm sends exactly its queries.
    const topicBtn = name => page.locator('.gt.kw tbody', { has: page.locator('.gh b', { hasText: new RegExp(`^${name}$`) }) }).locator('[data-kw-remove-topic]');
    await topicBtn('Repairs').click();
    const dlg = page.getByRole('dialog', { name: 'Remove 2 keywords?' }); await dlg.waitFor(); await page.waitForTimeout(350);
    const dt = await dlg.innerText();
    ok('r2 shell: Remove topic asks first, names the topic and says new searches can still appear', /Repairs/.test(dt) && /New searches on this topic can still appear\./.test(dt) && !/[\u2013\u2014]/.test(dt), dt);
    await page.screenshot({ path: path.join(OUT, 'r2-keyword-remove-topic-1440.png') });
    await dlg.getByRole('button', { name: 'Cancel' }).click(); await sheetGone();
    ok('r2 shell: Cancel sends nothing and focus returns to Remove topic', !s.kwWrites && await page.evaluate(() => document.activeElement.dataset.kwRemoveTopic === 'Repairs'));
    await topicBtn('Installation').click();
    const dlg3 = page.getByRole('dialog', { name: 'Remove 3 keywords?' }); await dlg3.waitFor(); await page.waitForTimeout(350);
    await dlg3.locator('[data-save]').click();
    ok('r2 shell: after Remove topic the status line says so', await saidIs('Removed 3 keywords on "Installation". They stay out, even after a refresh.'), await page.locator('#kw-said').allInnerTexts().then(String));
    ok('r2 shell: Remove topic sends one PUT with exactly the topic\'s queries, rank checkers included', s.kwWrites.length === 1 && last().query === '' && last().body.status === 'rejected' && JSON.stringify([...last().body.keywords].sort()) === JSON.stringify(['display wall installation dayton', 'display wall rank test', 'sample co']), JSON.stringify(s.kwWrites));
    ok('r2 shell: the topic is gone from the table and focus is on the status line', !/Installation/.test((await page.locator('.gt.kw .gh b').allInnerTexts()).join()) && await page.evaluate(() => { const e = document.querySelector('#kw-said'), r = e.getBoundingClientRect(); return document.activeElement === e && e.getAttribute('role') === 'status' && e.tabIndex === -1 && r.top >= 0 && r.bottom <= innerHeight; }));

    // Remove one row: one PUT, no sheet, the place stays.
    await sheetGone();
    await page.evaluate(() => { const m = document.querySelector('#main'); m.scrollTop = 500; });
    const top0 = await page.evaluate(() => document.querySelector('#main').scrollTop);
    await page.getByRole('button', { name: 'Remove display wall repair columbus' }).click();
    ok('r2 shell: Remove on a row says so', await saidIs('Removed "display wall repair columbus". It stays out, even after a refresh.'));
    ok('r2 shell: Remove on a row sends one PUT with that query and opens no sheet', s.kwWrites.length === 2 && JSON.stringify(last()) === JSON.stringify({ query: '', body: { status: 'rejected', keywords: ['display wall repair columbus'] } }) && await page.locator('.fx-host').count() === 0, JSON.stringify(last()));
    const top1 = await page.evaluate(() => ({ top: document.querySelector('#main').scrollTop, max: document.querySelector('#main').scrollHeight - document.querySelector('#main').clientHeight }));
    ok('r2 shell: the page keeps its place', top0 > 0 && (Math.abs(top1.top - top0) <= 2 || top1.top === top1.max), JSON.stringify([top0, top1]));
    await page.getByRole('button', { name: 'Put back wall panel recipes' }).click();
    ok('r2 shell: Put back sends open and says so', await saidIs('Put "wall panel recipes" back.') && JSON.stringify(last().body) === JSON.stringify({ status: 'open', keywords: ['wall panel recipes'] }) && await page.getByRole('button', { name: 'Put back wall panel recipes' }).count() === 0, JSON.stringify(last()));
    s.putStatus = 404;
    await page.getByRole('button', { name: 'Remove indoor display wall cost' }).click();
    ok('r2 shell: a refused removal says why and keeps the row', await saidIs('That keyword is not in this site\'s search data. Reload the page.') && await page.getByRole('button', { name: 'Remove indoor display wall cost' }).count() === 1);
    await ctx.close();
  }
  for (const scheme of ['light', 'dark']) {
    const v = [];
    for (const r2 of ['removed', 'all']) {
      const s = { signedIn: true, r2 };
      const { ctx, page } = await open(1440, 900, s, { scheme, url: BASE + '#/content/map' });
      await page.waitForSelector('.kw-removed'); await page.waitForTimeout(450);
      await page.addScriptTag({ content: AXE });
      const axeHere = async () => v.push(...(await page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS)).map(x => `${r2} ${x}`));
      await axeHere();
      if (r2 === 'all') {
        const t = await page.locator('.pg-kmap').innerText();
        ok(`r2 shell: with every query removed the map says so and still lists them (${scheme})`, /No queries to show\. The ones you removed are listed below\./.test(t) && !/No Search Console queries/.test(t) && await page.locator('[data-kw-restore]').count() === 2 && /1 search operator query is left out/.test(t), t);
        await page.screenshot({ path: path.join(OUT, `r2-keyword-map-all-removed-${scheme}.png`) });
        await page.getByRole('button', { name: 'Put back screen saver' }).click();
        await page.waitForFunction(() => /Put "screen saver" back/.test((document.querySelector('#kw-said') || {}).textContent || ''));
        ok(`r2 shell: Put back works there too (${scheme})`, JSON.stringify(s.kwWrites[0].body) === JSON.stringify({ status: 'open', keywords: ['screen saver'] }) && await page.evaluate(() => document.activeElement.id === 'kw-said'));
      } else {
        await page.locator('[data-kw-remove-topic]').first().click();
        await page.waitForSelector('.fx-host.fx-open .fx'); await page.waitForTimeout(450);
        await axeHere();
      }
      await ctx.close();
    }
    ok(`r2 shell: axe with the Removed card, Remove topic and every query removed, ${scheme}: 0 violations`, v.length === 0, v.join('; '));
  }
  for (const w of [390, 320]) {
    const { ctx, page } = await open(w, 844, { signedIn: true, r2: 'removed' }, { url: BASE + '#/content/map' });
    await page.waitForSelector('.kw-removed'); await page.waitForTimeout(300);
    const m = await page.evaluate(() => { const mn = document.querySelector('#main'), bs = [...document.querySelectorAll('.pg-kmap button, .pg-kmap summary')].filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().height));
      return { doc: document.documentElement.scrollWidth - innerWidth, main: mn.scrollWidth - mn.clientWidth, minH: Math.min(...bs), n: bs.length }; });
    ok(`r2 shell: at ${w} the map with Remove has no sideways scroll and every button is at least 24px`, m.doc <= 0 && m.main <= 0 && m.minH >= 24, JSON.stringify(m));
    await page.screenshot({ path: path.join(OUT, `r2-keyword-map-removed-${w}.png`), fullPage: true });
    if (w === 390) {
      await page.evaluate(() => document.querySelector('.gt.kw tr.grp').scrollIntoView());
      await page.screenshot({ path: path.join(OUT, 'r2-keyword-map-rows-390.png') });
      await page.evaluate(() => document.querySelector('.kw-removed').scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: path.join(OUT, 'r2-keyword-map-removed-card-390.png') });
      await page.locator('[data-kw-remove-topic]').first().click(); await page.waitForSelector('.fx-host.fx-open .fx'); await page.waitForTimeout(450);
      await page.screenshot({ path: path.join(OUT, 'r2-keyword-remove-topic-390.png') });
    }
    await ctx.close();
  }

  // The half ring's center number and label sit inside the score arc's inner edge, with no overlap.
  {
    for (const [w, r2] of [[1440, 'many'], [1440, 'one'], [390, 'many']]) {
      const { ctx, page } = await open(w, 900, { signedIn: true, r2 }, { url: BASE + '#/content/map' });
      await page.waitForSelector('.mp-hr .trk');
      const m = await page.evaluate(() => {
        const svg = document.querySelector('.mp-hr svg'), trk = svg.querySelector('.trk');
        const d = trk.getAttribute('d').match(/M\s*([\d.]+)\s+([\d.]+)\s+A\s*([\d.]+)/);
        const r = +d[3], cx = +d[1] + r, cy = +d[2], sw = parseFloat(getComputedStyle(trk).strokeWidth) || 0, inner = r - sw / 2;
        let worst = Infinity;
        for (const t of svg.querySelectorAll('.cn, .cs')) {
          const b = t.getBBox();
          for (const [x, y] of [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]) worst = Math.min(worst, inner - Math.hypot(x - cx, y - cy));
        }
        return { text: svg.querySelector('.cn').textContent, inner: +inner.toFixed(1), gap: +worst.toFixed(1) };
      });
      ok(`r2 shell: at ${w}px (${r2}) the half ring center text clears the score arc`, m.gap >= 2, JSON.stringify(m));
      await ctx.close();
    }
  }

  // The Queries table fits its card from 1100 to 1440, and every band reaches the table's right edge.
  {
    const res = [];
    for (const w of [1100, 1200, 1300, 1440]) {
      const { ctx, page } = await open(w, 900, { signedIn: true, r2: 'one' }, { url: BASE + '#/content/map' });
      await page.waitForSelector('.gt.kw tbody tr[data-kw]'); await page.waitForTimeout(150);
      res.push({ w, ...await page.evaluate(() => {
        const t = document.querySelector('.gt.kw'), card = t.closest('.card'), cs = getComputedStyle(card), cr = card.getBoundingClientRect();
        const inner = cr.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth), tr = t.getBoundingClientRect().right;
        let worst = Infinity, short = 0;
        t.querySelectorAll('tr').forEach(row => {
          row.querySelectorAll('*').forEach(el => { const r = el.getBoundingClientRect(); if (r.width) worst = Math.min(worst, inner - r.right); });
          if (row.classList.contains('grp')) short = Math.max(short, tr - row.lastElementChild.getBoundingClientRect().right);
        });
        return { gap: Math.round(worst * 10) / 10, bandShort: Math.round(short) };
      }) });
      await ctx.close();
    }
    ok('r2 shell: the Queries table fits its card at 1100, 1200, 1300 and 1440', res.every(r => r.gap >= 0 && r.bandShort <= 0), JSON.stringify(res));
  }

  // axe on the Keyword map and its canvas, light and dark.
  for (const scheme of ['light', 'dark']) {
    const v = [];
    for (const hash of ['#/content/map', '#/content/map?view=canvas']) {
      const { ctx, page } = await open(1440, 900, { signedIn: true, r2: 'one' }, { scheme, url: BASE + hash });
      await page.waitForSelector(hash.includes('canvas') ? '.mp-cv-svg .cv-pl' : '.gt.kw tbody tr[data-kw]'); await page.waitForTimeout(450);
      await page.addScriptTag({ content: AXE });
      v.push(...(await page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS)).map(x => `${hash} ${x}`));
      await ctx.close();
    }
    ok(`r2 shell: axe on the Keyword map and its canvas, ${scheme}: 0 violations`, v.length === 0, v.join('; '));
  }
}
