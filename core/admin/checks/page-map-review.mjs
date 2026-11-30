// Review on the Page map (page-map.js over GET and POST /admin/api/review). The mock answers only when the state carries
// review, from fixtures/review.mjs: card counts and chips, the sheet's Review section (status, the sign-off switch, the
// open comments with their attachments, Resolve), the toolbar's "Not yet approved" and "Open items", optimistic writes that
// roll back with "Could not save", the approver label and open items from config, the 30 second read and the read on
// focus, and the route answering 503 (no review UI, no console error). Contrast of the chip and the count in both schemes.
import path from 'node:path';
import { mapFull } from '../fixtures/page-map.mjs';
import { reviewData, stateOf, queueData } from '../fixtures/review.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
const keyOf = p => String(p).split('#')[0].split('?')[0].toLowerCase().replace(/\/+$/, '') || '/';
// A 1x1 png, so the thumbnail in a comment has bytes to show.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const CONFIG = { approver: 'Alex', openItems: [{ title: 'Confirm opening hours', done: false }, { title: 'Add team photos', done: true }, { title: 'Send final copy', done: false }] };

export function mock(ep, req, url, s, answer) {
  if (ep !== 'review' || !s.review) return undefined;
  const m = req.method(), action = url.searchParams.get('action');
  if (m === 'GET') {
    if (action === 'state') s.rvStateGets = (s.rvStateGets || 0) + 1;
    if (s.review.down) return answer(s.review.down, { ok: false, message: 'The review tables are not there yet. Run the database migration.' });
    if (action === 'state') return answer(200, stateOf(s.rv));
    if (action === 'queue' && s.rq) return answer(200, { ok: true, rows: s.rq.rows, site: s.rq.site, reviewUrl: s.rq.reviewUrl });
    const page = url.searchParams.get('page');
    if (!page) return answer(200, { ok: true, comments: Object.values(s.rv.comments).flat() });
    return answer(200, { ok: true, comments: s.rv.comments[keyOf(page)] || [] });
  }
  const b = req.postDataJSON() || {};
  (s.rvWrites = s.rvWrites || []).push({ action, body: b, type: req.headers()['content-type'] || '' });
  if (s.rvFail) return answer(s.rvFail, { ok: false, message: 'Could not save.' });
  const now = new Date().toISOString();
  if (action === 'status') { const k = keyOf(b.page); s.rv.status[k] = { page: k, status: b.status, author: 'owner', created_at: now }; return answer(201, { ok: true, row: s.rv.status[k] }); }
  if (action === 'signoff') { const k = String(b.page).startsWith('/open-item/') ? b.page : keyOf(b.page); s.rv.signoff[k] = { page: k, approved: !!b.approved, author: 'owner', created_at: now }; return answer(201, { ok: true, row: s.rv.signoff[k] }); }
  if (action === 'resolve') { for (const k of Object.keys(s.rv.comments)) s.rv.comments[k] = s.rv.comments[k].filter(c => c.id !== b.id); return answer(200, { ok: true, id: b.id, resolved: true }); }
  if (action === 'approve' && s.rq) {
    const r = s.rq.rows.find(x => keyOf(x.path) === keyOf(b.path));
    if (!r) return answer(404, { ok: false, message: 'That page is not in the review queue.' });
    Object.assign(r, { approved: !!b.approved, approvedBy: b.approved ? 'owner' : null, approvedAt: b.approved ? now : null, approvedEarlier: false });
    return answer(200, { ok: true, row: r });
  }
  if (action === 'handoff' && s.rq) {
    if (s.rq.noSite) return answer(409, { ok: false, message: 'No review address is set.' });
    return answer(200, { ok: true, url: `https://review.sample.test/admin/api/handoff?token=t1&next=${encodeURIComponent(b.page)}` });
  }
  return answer(400, { ok: false, message: 'Unknown action.' });
}

const card = (page, p) => page.locator(`.pm-card[data-pm-card="${p}"]`);
const marks = (page, p) => card(page, p).evaluate(n => ({ chip: (n.querySelector('[data-pm-chip]') || {}).textContent || '', badge: (n.querySelector('[data-pm-badge]') || {}).textContent || '', cls: (n.querySelector('[data-pm-chip]') || {}).className || '' }));
const shown = page => page.evaluate(() => [...document.querySelectorAll('.pm-card')].filter(n => !n.hidden).map(n => n.dataset.pmCard));
const sheetText = page => page.locator('.fx-host .fx-body').innerText();
const closeSheet = async page => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.fx-host')); };
const openSheet = async (page, p) => { await card(page, p).click(); await page.waitForSelector('.fx-host.fx-open .pm-det'); };
// The lowest text contrast among the elements a selector matches: the text color over its own background, over the card.
const contrast = (page, sel) => page.evaluate(sel => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const g = cv.getContext('2d', { willReadFrequently: true });
  const px = (css, under) => { g.clearRect(0, 0, 1, 1); if (under) { g.fillStyle = under; g.fillRect(0, 0, 1, 1); } g.fillStyle = css; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]]; };
  const lum = ([r, gr, b]) => { const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(gr) + 0.0722 * f(b); };
  const out = [...document.querySelectorAll(sel)].map(n => {
    const cs = getComputedStyle(n), under = getComputedStyle(n.closest('.pm-card')).backgroundColor;
    const bg = px(cs.backgroundColor, under), fg = px(cs.color, `rgb(${bg.join(',')})`);
    const a = lum(bg), b = lum(fg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  return { n: out.length, min: out.length ? Math.min(...out) : 0 };
}, sel);
const stat = () => ({ signedIn: true, pageMap: true, review: {}, rv: reviewData() });

export async function run({ open: openAny, ok, BASE, OUT, AXE, errors }) {
  // Every page here loads config.js with the site's own pageMap groups left out and the given review block put in.
  const withConfig = review => async page => {
    await page.route('**/admin/config.js', async r => {
      const res = await r.fetch();
      await r.fulfill({ response: res, body: (await res.text()) + `\n;if (window.AdminConfig) { delete window.AdminConfig.pageMap; ${review ? `window.AdminConfig.review = ${JSON.stringify(review)};` : 'delete window.AdminConfig.review;'} }\n` });
    });
    await page.route(/\/admin\/api\/review\?file=/, r => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
  };
  const open = (w, h, s, o = {}) => openAny(w, h, s, { ...o, routes: withConfig('review' in o ? o.review : CONFIG) });
  const ready = page => page.waitForSelector('.pm-card');
  const writes = s => (s.rvWrites || []).map(w => `${w.action}:${JSON.stringify(w.body)}`);

  // ---- 1440 light: the cards, the sheet, the writes ----
  {
    const s = stat();
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
    await ready(page);
    const m = { root: await marks(page, '/'), about: await marks(page, '/about'), services: await marks(page, '/services'), contact: await marks(page, '/contact') };
    const hasRow = await card(page, '/contact').evaluate(n => !!n.querySelector('[data-pm-rv]'));
    ok('page map review: a card shows its status as a chip, and its open comment count as a badge only above 0',
      m.root.chip === 'Ready for review' && m.root.badge === '' && m.about.chip === 'In progress' && m.about.badge === '1 comment' && m.services.chip === 'Draft' && m.services.badge === '2 comments', JSON.stringify(m));
    ok('page map review: a page with no status row and no comments shows no chip and no badge', !hasRow && m.contact.chip === '' && m.contact.badge === '');
    ok('page map review: the chip kinds are good, warn and neutral, and the map still has 11 cards', /good/.test(m.root.cls) && /warn/.test(m.about.cls) && /neutral/.test(m.services.cls) && (await page.locator('.pm-card').count()) === 11, JSON.stringify(m));
    const overlap = await page.evaluate(() => { const r = [...document.querySelectorAll('.pm-card')].map(n => n.getBoundingClientRect()); let o = 0; for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (r[i].left < r[j].right - 1 && r[j].left < r[i].right - 1 && r[i].top < r[j].bottom - 1 && r[j].top < r[i].bottom - 1) o++; return o; });
    ok('page map review: the marks do not make cards overlap', overlap === 0, String(overlap));
    const cc = await contrast(page, '.pm-chip, .pm-badge');
    ok('page map review: the chip and badge text are 4.5:1 or more in light', cc.n === 5 && cc.min >= 4.5, JSON.stringify(cc));
    await page.screenshot({ path: path.join(OUT, 'page-map-review-1440.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('page map review: axe, light, the map with chips and badges: 0 violations', v.length === 0, v.join('; '));

    // The toolbar: the filter reads page keys only.
    const tb = await page.evaluate(() => ({ f: document.querySelector('[data-pm-unapproved]') && document.querySelector('[data-pm-unapproved]').textContent, p: document.querySelector('[data-pm-unapproved]') && document.querySelector('[data-pm-unapproved]').getAttribute('aria-pressed'), i: document.querySelector('[data-pm-items]') && document.querySelector('[data-pm-items]').textContent }));
    ok('page map review: the toolbar has "Not yet approved" and "Open items (2 left)", from config and the saved rows', tb.f === 'Not yet approved' && tb.p === 'false' && tb.i === 'Open items (2 left)', JSON.stringify(tb));
    await page.click('[data-pm-unapproved]');
    const un = await shown(page), st = await page.locator('[data-pm-status]').innerText();
    ok('page map review: "Not yet approved" hides the approved page and keeps the rest, and says how many match', un.length === 10 && !un.includes('/') && un.includes('/about') && st === '10 pages of 11 match.', JSON.stringify({ un: un.length, st }));
    await page.click('[data-pm-unapproved]');
    ok('page map review: pressing it again shows every card', (await shown(page)).length === 11 && (await page.locator('[data-pm-unapproved]').getAttribute('aria-pressed')) === 'false');

    // The open items sheet: config titles, saved rows beat done, a tick strikes the title.
    await page.click('[data-pm-items]');
    await page.waitForSelector('.fx-host.fx-open .pm-oi');
    const oi = await page.evaluate(() => [...document.querySelectorAll('.fx-host .pm-oit')].map(l => ({ t: l.textContent.trim(), on: l.querySelector('input').checked, line: getComputedStyle(l.querySelector('span')).textDecorationLine })));
    ok('page map review: the open items follow config: a saved row beats done (photos, done in config, is unticked) and a ticked title is struck through',
      oi.length === 3 && oi[0].t === 'Confirm opening hours' && oi[0].on && oi[0].line === 'line-through' && oi[1].t === 'Add team photos' && !oi[1].on && oi[1].line === 'none' && oi[2].t === 'Send final copy' && !oi[2].on, JSON.stringify(oi));
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, 'page-map-review-items-1440.png') });
    await page.locator('.fx-host .pm-oit').nth(2).locator('input').check();
    await page.waitForFunction(() => document.querySelector('[data-pm-items]').textContent === 'Open items (1 left)');
    ok('page map review: ticking an item sends its signoff under /open-item/<slug>, and the toolbar count follows',
      writes(s).pop() === 'signoff:{"page":"/open-item/send-final-copy","approved":true}' && s.rv.signoff['/open-item/send-final-copy'].approved, writes(s).join(' | '));
    s.rvFail = 500;
    await page.locator('.fx-host .pm-oit').nth(1).locator('input').check();
    await page.waitForFunction(() => /Could not save/.test(document.querySelector('[data-oi-note]').textContent));
    const rb = await page.evaluate(() => ({ on: document.querySelectorAll('.fx-host .pm-oit input')[1].checked, label: document.querySelector('[data-pm-items]').textContent, note: document.querySelector('[data-oi-note]').textContent }));
    ok('page map review: a failed tick rolls back and says "Could not save"', !rb.on && rb.label === 'Open items (1 left)' && rb.note === 'Could not save', JSON.stringify(rb));
    s.rvFail = 0;
    await closeSheet(page);

    // The sheet of /services: the Review section.
    await openSheet(page, '/services');
    await page.waitForSelector('.pm-rc');
    const sh = await page.evaluate(() => {
      const sec = document.querySelector('.fx-host [data-rv]'), cs = [...sec.querySelectorAll('.pm-rc')];
      const a = cs[0].querySelectorAll('.pm-rca');
      return {
        head: sec.querySelector('[data-rv-head]').textContent, sel: sec.querySelector('[data-rv-status]').value, opts: [...sec.querySelectorAll('[data-rv-status] option')].map(o => o.textContent).join(),
        label: document.querySelector('#pm-rv-apl').textContent, sw: sec.querySelector('[data-rv-approve]').getAttribute('aria-checked'), swName: sec.querySelector('[data-rv-approve]').getAttribute('aria-labelledby'),
        n: cs.length, who: cs.map(c => c.querySelector('.pm-rch b').textContent).join(), when: cs[0].querySelector('.pm-rch span').textContent,
        in1: (cs[0].querySelector('.pm-rcw') || {}).textContent || '', in2: (cs[1].querySelector('.pm-rcw') || {}).textContent || '', quote1: !!cs[0].querySelector('.pm-rcq'), quote2: (cs[1].querySelector('.pm-rcq') || {}).textContent || '',
        body1: cs[0].querySelector('.pm-rcb').textContent, body2: cs[1].querySelector('.pm-rcb').textContent,
        injected: sec.querySelectorAll('.pm-rcb img, .pm-rcb b, .pm-rcat b, .pm-rcat i, .pm-rcn b').length, pwned: window.__pwned || 0,
        att: [...a].map(x => ({ href: x.getAttribute('href'), target: x.target, rel: x.rel, img: x.querySelector('img') ? x.querySelector('img').getAttribute('alt') : null, text: x.textContent.trim(), pill: !!x.querySelector('.pill') })),
        pre: getComputedStyle(cs[1].querySelector('.pm-rcb')).whiteSpace, btns: cs.map(c => c.querySelector('[data-rv-resolve]').textContent + '|' + c.querySelector('[data-rv-resolve]').getAttribute('aria-label')).join(' ; ')
      };
    });
    ok('page map review: the sheet has a status selector (Draft, In progress, Ready for review, Live) on the saved status, and the switch is "Approved by Alex" and off',
      sh.sel === 'draft' && sh.opts === 'Draft,In progress,Ready for review,Live' && sh.label === 'Approved by Alex' && sh.sw === 'false' && sh.swName === 'pm-rv-apl', JSON.stringify(sh));
    ok('page map review: the open comments show author, time, "In: <heading>", the quote of a text anchor, the body, and a Resolve button',
      sh.head === 'Open comments (2)' && sh.n === 2 && sh.who === 'jo,riley' && /Nov \d+, \d+:\d\d/.test(sh.when) && sh.in1 === 'In: Our services' && sh.in2 === 'In: Pricing' && !sh.quote1 && sh.quote2 === 'Same day quotes for every job'
      && sh.pre === 'pre-wrap' && /^Resolve\|Resolve comment from jo ; Resolve\|Resolve comment from riley$/.test(sh.btns), JSON.stringify(sh));
    ok('page map review: comment text, author and file names are shown as text, never as HTML', sh.injected === 0 && !sh.pwned && sh.body1.includes('<img src=x onerror="window.__pwned = 1"> Move this <b>up</b> & check "quotes"')
      && sh.att[0].img === '<i>screenshot</i>.png' && sh.att[1].text.includes('brief <b>v2</b>.pdf'), JSON.stringify({ injected: sh.injected, body1: sh.body1, att: sh.att }));
    ok('page map review: an image is a thumbnail link and a PDF a labelled chip, each opening in a new tab',
      sh.att.length === 2 && sh.att[0].href === '/admin/api/review?file=f1' && sh.att[0].target === '_blank' && sh.att[0].rel === 'noopener' && sh.att[1].href === '/admin/api/review?file=f2' && sh.att[1].target === '_blank' && sh.att[1].rel === 'noopener' && sh.att[1].pill && /^PDF/.test(sh.att[1].text), JSON.stringify(sh.att));
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, 'page-map-review-sheet-1440.png') });
    await page.addScriptTag({ content: AXE }).catch(() => {});
    const v2 = await axeRun(page);
    ok('page map review: axe, light, the sheet with the Review section: 0 violations', v2.length === 0, v2.join('; '));

    // Status: the POST, the chip, then a failure that rolls back.
    await page.selectOption('[data-rv-status]', 'in_progress');
    await page.waitForFunction(() => document.querySelector('.pm-card[data-pm-card="/services"] [data-pm-chip]').textContent === 'In progress');
    ok('page map review: changing the status sends { page, status } and the chip on the card updates', writes(s).pop() === 'status:{"page":"/services","status":"in_progress"}' && s.rv.status['/services'].status === 'in_progress', writes(s).pop());
    s.rvFail = 500;
    await page.selectOption('[data-rv-status]', 'approved');
    await page.waitForFunction(() => /Could not save/.test(document.querySelector('[data-rv-note="status"]').textContent));
    const f1 = await page.evaluate(() => ({ chip: document.querySelector('.pm-card[data-pm-card="/services"] [data-pm-chip]').textContent, sel: document.querySelector('[data-rv-status]').value, note: document.querySelector('[data-rv-note="status"]').textContent, near: document.querySelector('[data-rv-note="status"]').previousElementSibling.contains(document.querySelector('[data-rv-status]')) }));
    ok('page map review: a failed status save (500) rolls the chip and the selector back and shows "Could not save" by the control', f1.chip === 'In progress' && f1.sel === 'in_progress' && f1.note === 'Could not save' && f1.near, JSON.stringify(f1));
    // The sign-off switch.
    await page.click('[data-rv-approve]');
    await page.waitForFunction(() => /Could not save/.test(document.querySelector('[data-rv-note="approve"]').textContent));
    ok('page map review: a failed sign-off rolls the switch back', (await page.getAttribute('[data-rv-approve]', 'aria-checked')) === 'false' && !(s.rv.signoff['/services']));
    s.rvFail = 0;
    await page.click('[data-rv-approve]');
    await page.waitForFunction(() => document.querySelector('[data-rv-approve]').getAttribute('aria-checked') === 'true' && !/Could not save/.test(document.querySelector('[data-rv-note="approve"]').textContent));
    ok('page map review: the switch sends { page, approved: true } and is on', writes(s).pop() === 'signoff:{"page":"/services","approved":true}' && s.rv.signoff['/services'].approved === true, writes(s).pop());

    // Resolve: a failure keeps the comment, a success removes it and lowers the count.
    s.rvFail = 500;
    await page.locator('[data-rv-resolve="c1"]').click();
    await page.waitForFunction(() => /Could not save/.test(document.querySelector('[data-rv-note="comments"]').textContent));
    const r0 = await page.evaluate(() => ({ n: document.querySelectorAll('.pm-rc').length, badge: document.querySelector('.pm-card[data-pm-card="/services"] [data-pm-badge]').textContent }));
    ok('page map review: a failed Resolve keeps the comment and the count', r0.n === 2 && r0.badge === '2 comments', JSON.stringify(r0));
    s.rvFail = 0;
    await page.locator('[data-rv-resolve="c1"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.pm-rc').length === 1);
    const r1 = await page.evaluate(() => ({ head: document.querySelector('[data-rv-head]').textContent, badge: document.querySelector('.pm-card[data-pm-card="/services"] [data-pm-badge]').textContent, gone: !document.querySelector('[data-rv-resolve="c1"]'), focus: document.activeElement && document.activeElement.getAttribute('data-rv-resolve') }));
    ok('page map review: Resolve sends { id }, removes the comment, lowers the card count (2 to 1) and moves focus on', writes(s).pop() === 'resolve:{"id":"c1"}' && r1.gone && r1.badge === '1 comment' && r1.head === 'Open comments (1)' && r1.focus === 'c2', JSON.stringify(r1));
    await page.locator('[data-rv-resolve="c2"]').click();
    await page.waitForFunction(() => !document.querySelector('.pm-card[data-pm-card="/services"] [data-pm-badge]'));
    ok('page map review: resolving the last comment removes the badge and says there are none', /No open comments/.test(await sheetText(page)) && (await marks(page, '/services')).badge === '');
    await closeSheet(page);
    // Reload: the saved status and sign-off are read back.
    await page.reload();
    await ready(page);
    const rl = await marks(page, '/services');
    ok('page map review: after a reload the saved status shows, and the resolved comments stay gone', rl.chip === 'In progress' && rl.badge === '', JSON.stringify(rl));
    ok('page map review: no page or console errors through all of it', errors.length === 0, errors.slice(0, 3).join(' | '));
    await ctx.close();
  }

  // ---- 1000 dark ----
  {
    const s = stat();
    const { ctx, page } = await open(1000, 800, s, { scheme: 'dark', url: BASE + '#/page-map' });
    await ready(page);
    const dark = await page.evaluate(() => document.querySelector('#app').classList.contains('dark'));
    const cc = await contrast(page, '.pm-chip, .pm-badge');
    ok('page map review: dark mode is on, and the chip and badge text are 4.5:1 or more', dark && cc.n === 5 && cc.min >= 4.5, JSON.stringify({ dark, ...cc }));
    await page.screenshot({ path: path.join(OUT, 'page-map-review-1000-dark.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('page map review: axe, dark, the map: 0 violations', v.length === 0, v.join('; '));
    await openSheet(page, '/services');
    await page.waitForSelector('.pm-rc');
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, 'page-map-review-sheet-1000-dark.png') });
    const v2 = await axeRun(page);
    ok('page map review: axe, dark, the sheet with the Review section: 0 violations', v2.length === 0, v2.join('; '));
    s.rvFail = 500;
    await page.click('[data-rv-approve]');
    await page.waitForFunction(() => /Could not save/.test(document.querySelector('[data-rv-note="approve"]').textContent));
    const note = await page.evaluate(() => { const n = document.querySelector('[data-rv-note="approve"]'); return { c: getComputedStyle(n).color, bg: getComputedStyle(document.querySelector('.fx')).backgroundColor }; });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, 'page-map-review-failed-1000-dark.png') });
    const v3 = await axeRun(page);
    ok('page map review: axe, dark, with the "Could not save" note showing: 0 violations', v3.length === 0, `${v3.join('; ')} ${JSON.stringify(note)}`);
    await closeSheet(page);
    await ctx.close();
    const light = stat(), l = await open(1440, 900, light, { url: BASE + '#/page-map' });
    await ready(l.page);
    await openSheet(l.page, '/services');
    await l.page.waitForSelector('.pm-rc');
    light.rvFail = 500;
    await l.page.click('[data-rv-approve]');
    await l.page.waitForFunction(() => /Could not save/.test(document.querySelector('[data-rv-note="approve"]').textContent));
    await l.page.addScriptTag({ content: AXE });
    const lv = await axeRun(l.page);
    ok('page map review: axe, light, with the "Could not save" note showing: 0 violations', lv.length === 0, lv.join('; '));
    await l.ctx.close();
  }

  // ---- No review block in config: the neutral label and no Open items ----
  {
    const s = stat();
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map', review: null });
    await ready(page);
    const has = await page.evaluate(() => !!document.querySelector('[data-pm-items]'));
    await openSheet(page, '/services');
    await page.waitForSelector('[data-rv-approve]');
    const label = await page.locator('#pm-rv-apl').innerText();
    ok('page map review: with no review block in config the label is "Approved by client" and there is no Open items button', label === 'Approved by client' && !has && (await page.locator('[data-pm-unapproved]').count()) === 1, `${label} ${has}`);
    await ctx.close();
  }

  // ---- A phone: the sheet fits ----
  {
    const s = stat();
    const { ctx, page } = await open(390, 844, s, { url: BASE + '#/page-map' });
    await ready(page);
    await openSheet(page, '/services');
    await page.waitForSelector('.pm-rc');
    const w = await page.evaluate(() => { const b = document.querySelector('.fx-host .fx-body'); return { doc: document.documentElement.scrollWidth, vw: innerWidth, body: b.scrollWidth, bw: b.clientWidth }; });
    ok('page map review: at 390 the sheet with comments has no sideways scroll', w.doc <= w.vw && w.body <= w.bw + 1, JSON.stringify(w));
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, 'page-map-review-sheet-390.png') });
    await ctx.close();
  }

  // ---- The read every 30 seconds and on focus, and not after leaving ----
  {
    const s = stat();
    // The timers are noted so the check can run the 30 second one now and see which are cleared on leaving.
    const init = () => {
      const si = window.setInterval.bind(window), ci = window.clearInterval.bind(window);
      window.__iv = []; window.__cleared = [];
      window.setInterval = (fn, ms, ...a) => { const id = si(fn, ms, ...a); window.__iv.push({ id, ms, fn }); return id; };
      window.clearInterval = id => { window.__cleared.push(id); return ci(id); };
    };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map', init });
    await ready(page);
    const iv = await page.evaluate(() => window.__iv.filter(t => t.ms === 30000).length);
    ok('page map review: one 30 second timer reads the state while the map is open', iv === 1, String(iv));
    const g0 = s.rvStateGets;
    s.rv.comments['/contact'] = [{ id: 'c9', page: '/contact', anchor: { type: 'pin', ctx: {} }, body: 'New note', author: 'riley', mine: false, created_at: '2026-11-22T10:00:00.000Z' }];
    s.rv.status['/contact'] = { page: '/contact', status: 'draft', author: 'riley', created_at: '2026-11-22T10:00:00.000Z' };
    await page.evaluate(() => window.__iv.find(t => t.ms === 30000).fn());
    await page.waitForFunction(() => document.querySelector('.pm-card[data-pm-card="/contact"] [data-pm-badge]'));
    const c1 = await marks(page, '/contact');
    ok('page map review: the 30 second read adds a new comment count and chip to the card', s.rvStateGets === g0 + 1 && c1.badge === '1 comment' && c1.chip === 'Draft', JSON.stringify(c1));
    s.rv.status['/about'] = { page: '/about', status: 'approved', author: 'sam', created_at: '2026-11-22T10:01:00.000Z' };
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('.pm-card[data-pm-card="/about"] [data-pm-chip]').textContent === 'Ready for review');
    ok('page map review: a window focus reads the state again', s.rvStateGets === g0 + 2, String(s.rvStateGets));
    // Leaving the page stops it.
    const id = await page.evaluate(() => window.__iv.find(t => t.ms === 30000).id);
    await page.evaluate(() => { location.hash = '#/traffic'; });
    await page.waitForFunction(() => !document.querySelector('.pm-card'));
    const before = s.rvStateGets;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(300);
    ok('page map review: leaving the page clears the timer and a focus no longer reads the state', (await page.evaluate(i => window.__cleared.includes(i), id)) && s.rvStateGets === before, `${before} ${s.rvStateGets}`);
    await ctx.close();
  }

  // ---- Live: the fourth status ----
  for (const scheme of ['light', 'dark']) {
    const s = stat();
    // /contact is live with no sign-off row at all; /about is live with its sign-off switch off.
    s.rv.status['/contact'] = { page: '/contact', status: 'live', author: 'sam', created_at: '2026-11-20T15:30:00.000Z' };
    s.rv.status['/about'] = { page: '/about', status: 'live', author: 'sam', created_at: '2026-11-20T15:30:00.000Z' };
    const { ctx, page } = await open(1440, 900, s, { scheme, url: BASE + '#/page-map' });
    await ready(page);
    const live = await marks(page, '/contact');
    const cc = await contrast(page, '.pm-card[data-pm-card="/contact"] [data-pm-chip]');
    ok(`page map review: Live shows as a chip (${scheme}) with 4.5:1 text contrast`, live.chip === 'Live' && /\bacc\b/.test(live.cls) && cc.n === 1 && cc.min >= 4.5, JSON.stringify({ live, cc }));
    await page.screenshot({ path: path.join(OUT, `page-map-review-live-chip-${scheme}.png`) });
    await page.click('[data-pm-unapproved]');
    const un = await shown(page);
    ok(`page map review: a live page with no sign-off, and a live page with its switch off, are hidden by "Not yet approved" (${scheme})`, !un.includes('/contact') && !un.includes('/about') && !un.includes('/') && un.length === 8, JSON.stringify(un));
    await page.click('[data-pm-unapproved]');
    if (scheme === 'light') {
      await openSheet(page, '/services');
      const opts = await page.$$eval('[data-rv-status] option', o => o.map(x => x.textContent).join(','));
      ok('page map review: the status select has Live after Ready for review', opts === 'Draft,In progress,Ready for review,Live', opts);
      await page.focus('[data-rv-status]');
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(OUT, 'page-map-review-live-select-open.png') });
      const n0 = writes(s).length;
      await page.selectOption('[data-rv-status]', 'live');
      await page.waitForFunction(() => document.querySelector('.pm-card[data-pm-card="/services"] [data-pm-chip]').textContent === 'Live');
      ok('page map review: selecting Live sends { page, status: "live" } and the chip updates', writes(s).length === n0 + 1 && writes(s).pop() === 'status:{"page":"/services","status":"live"}', writes(s).pop());
    }
    await ctx.close();
  }

  // ---- The route fails after the page has loaded: the review parts go away quietly ----
  {
    const s = stat();
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
    await ready(page);
    const e0 = errors.length;
    s.review.down = 503;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => !document.querySelector('[data-pm-rv]') && !document.querySelector('[data-pm-unapproved]'));
    ok('page map review: when a later read answers 503 the chips, badges and toolbar buttons go away and the map stays', (await page.locator('.pm-card').count()) === 11 && !(await page.locator('[data-pm-items]').count()) && errors.length === e0, errors.slice(e0).join(' | '));
    await ctx.close();
  }

  // ---- The route answering 503 or 401 from the start ----
  for (const code of [503, 401]) {
    const s = stat();
    s.review.down = code;
    const e0 = errors.length;
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
    await ready(page);
    const ui = await page.evaluate(() => ({ marks: document.querySelectorAll('[data-pm-rv], [data-pm-chip], [data-pm-badge]').length, tools: document.querySelectorAll('[data-pm-unapproved], [data-pm-items]').length, cards: document.querySelectorAll('.pm-card').length }));
    await openSheet(page, '/services');
    const sec = await page.locator('.fx-host [data-rv]').count(), txt = await sheetText(page);
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok(`page map review: with the review route answering ${code} there is no review UI (no chips, badges, toolbar buttons or Review section) and the map works`,
      ui.marks === 0 && ui.tools === 0 && ui.cards === 11 && sec === 0 && /Views\s+900/.test(txt) && !/Review|Approved by/.test(txt) && v.length === 0, JSON.stringify({ ui, sec, v }));
    ok(`page map review: with the review route answering ${code} there is no page or console error`, errors.length === e0, errors.slice(e0).join(' | '));
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, `page-map-review-down-${code}.png`) });
    await ctx.close();
  }

  await queueChecks({ open, ready, ok, BASE, OUT, AXE, errors, writes });
}

// The review queue on the Page map: the strip, the cards of new pages, the flag on live ones, the queued sheet.
async function queueChecks({ open, ready, ok, BASE, OUT, AXE, errors, writes }) {
  const qstate = mut => { const s = { ...stat(), rq: queueData() }; if (mut) mut(s); return s; };
  const rowOf = (page, p) => page.locator(`[data-pm-q-row="${p}"]`);
  const rowInfo = (page, p) => rowOf(page, p).evaluate(n => ({ text: n.innerText, title: n.querySelector('.pm-q-t').textContent, kind: n.querySelector('.pill').textContent, btn: n.querySelector('[data-pm-q-comment]').textContent }));
  const e0 = errors.length;

  // ---- 1440 light: the strip ----
  {
    const s = qstate();
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
    await ready(page);
    const strip = await page.evaluate(() => {
      const q = document.querySelector('[data-pm-q]'), bar = document.querySelector('.pm-bar');
      return { head: q.querySelector('h2').textContent.trim(), rows: [...q.querySelectorAll('[data-pm-q-row]')].map(r => r.dataset.pmQRow), site: q.querySelector('[data-pm-q-site]').textContent, above: q.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 1 };
    });
    ok('page map review: queue strip lists queued pages first: "Waiting for review" with the count, one row per page, above the toolbar',
      /^Waiting for review\s+5$/.test(strip.head) && strip.rows.length === 5 && strip.rows[0] === '/guides/sample-new-guide' && strip.above, JSON.stringify(strip));
    ok('page map review: the strip says when the review site was updated', strip.site === 'Review site updated 3 hours ago', strip.site);
    const a = await rowInfo(page, '/guides/sample-new-guide'), b = await rowInfo(page, '/services');
    ok('page map review: a row has title, kind, state, open comments, approval and an "Open to comment" button',
      a.title === 'Sample new guide' && a.kind === 'New page' && /Waiting for the review site/.test(a.text) && /2 open comments/.test(a.text) && a.btn === 'Open to comment'
      && b.kind === 'Change to a live page' && /On the review site/.test(b.text) && /1 open comment\b/.test(b.text) && /Approved by sam/.test(b.text), JSON.stringify({ a, b }));
    const clash = (await rowInfo(page, '/pricing-preview')).text, build = (await rowInfo(page, '/team-page')).text, miss = (await rowInfo(page, '/faq-draft')).text;
    ok('page map review: clash row names the other page', clash.includes('Not on the review site yet: it changes the same files as Sample new guide.'), clash);
    ok('page map review: the build and missing clashes say their reasons', build.includes('Not on the review site yet: the review site does not build with this page.') && miss.includes('Not on the review site yet: its branch was not found.'), build + ' | ' + miss);
    ok('page map review: approved earlier version is said', /Approved an earlier version/.test(clash) && !/Approved an earlier version/.test(a.text), clash);
    await page.screenshot({ path: path.join(OUT, 'page-map-queue-strip-1440.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('page map review: axe, light, the queue strip and the map: 0 violations', v.length === 0, v.join('; '));
    const tabs = await page.evaluate(() => [...document.querySelectorAll('[data-pm-q] button')].every(b => b.tabIndex >= 0 && b.getBoundingClientRect().height >= 24));
    ok('page map review: the strip buttons are keyboard reachable and at least 24px tall', tabs);

    // The cards: new pages in the group, the flag on the live page.
    const grp = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('.pm-head')].map(h => h.dataset.pmGroup);
      return { first: heads[0], cards: [...document.querySelectorAll('.pm-card[data-pm-in="Waiting for review"]')].map(n => n.dataset.pmCard + ' | ' + n.innerText.replace(/\n+/g, ' / ')), n: document.querySelector('.pm-head[data-pm-group="Waiting for review"] [data-pm-n]').textContent,
        flag: (document.querySelector('.pm-card[data-pm-card="/services"] .pm-flags') || {}).innerText || '', other: (document.querySelector('.pm-card[data-pm-card="/about"] .pm-flags') || {}).innerText || '', all: document.querySelectorAll('.pm-card').length };
    });
    ok('page map review: new queued page has a card in Waiting for review (the group comes first, four cards, none for the live page)',
      grp.first === 'Waiting for review' && grp.n === '4' && grp.cards.length === 4 && grp.cards.some(c => c.startsWith('/guides/sample-new-guide | ') && /Sample new guide/.test(c) && /2 comments/.test(c)) && !grp.cards.some(c => c.startsWith('/services')) && grp.all === 15, JSON.stringify(grp));
    ok('page map review: a live page with a queued change has the flag "Change waiting for review", and other live pages do not', /Change waiting for review/.test(grp.flag) && !/Change waiting for review/.test(grp.other), JSON.stringify(grp));
    const overlap = await page.evaluate(() => { const r = [...document.querySelectorAll('.pm-card')].map(n => n.getBoundingClientRect()); let o = 0; for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (r[i].left < r[j].right - 1 && r[j].left < r[i].right - 1 && r[i].top < r[j].bottom - 1 && r[j].top < r[i].bottom - 1) o++; return o; });
    ok('page map review: the cards of queued pages do not overlap the others', overlap === 0, String(overlap));

    // The title opens the sheet; the sheet has the queue part, the approval switch and the comments.
    s.rv.comments['/services'] = s.rv.comments['/services'].concat([{ id: 'c4', page: '/services', anchor: { type: 'pin', ctx: {} }, body: 'Check the new price table', author: 'riley', mine: false, created_at: '2026-11-30T09:00:00.000Z', onReview: true }]);
    s.rv.comments['/guides/sample-new-guide'] = [{ id: 'c5', page: '/guides/sample-new-guide', anchor: { type: 'pin', ctx: {} }, body: 'Shorter intro please', author: 'jo', mine: false, created_at: '2026-11-30T10:00:00.000Z', onReview: true }];
    await page.click('[data-pm-q-title="/services"]');
    await page.waitForSelector('.fx-host.fx-open .pm-qs');
    await page.waitForSelector('.fx-host .pm-rc');
    const sh = await page.evaluate(() => {
      const f = document.querySelector('.fx-host'), cs = [...f.querySelectorAll('.pm-rc')];
      return { q: f.querySelector('.pm-qs').innerText, sw: f.querySelector('[data-qv-approve]').getAttribute('aria-checked'), label: f.querySelector('#pm-qv-apl').textContent, n: cs.length,
        labelled: cs.filter(c => c.querySelector('[data-rc-review]')).map(c => c.dataset.rc), ids: cs.map(c => c.dataset.rc) };
    });
    ok('page map review: review comments are labelled "On the review site", live ones are not', sh.n === 3 && sh.labelled.join() === 'c4' && sh.ids.join() === 'c1,c2,c4', JSON.stringify(sh));
    ok('page map review: the queued sheet shows queue details and the approval switch, on for an approved row', /Change to a live page/.test(sh.q) && /page\/services-rewrite/.test(sh.q) && /Approved by sam/.test(sh.q) && sh.sw === 'true' && sh.label === 'Approved by Alex', JSON.stringify(sh));
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, 'page-map-queue-sheet-1440.png') });
    await page.addScriptTag({ content: AXE });
    const vs = await axeRun(page);
    ok('page map review: axe, light, the queued sheet: 0 violations', vs.length === 0, vs.join('; '));
    // The approval switch writes to the queue row.
    await page.click('[data-qv-approve]');
    await page.waitForFunction(() => document.querySelector('[data-qv-approve]').getAttribute('aria-checked') === 'false');
    ok('page map review: the approval switch writes action=approve with the path', writes(s).pop() === 'approve:{"path":"/services","approved":false}' && s.rq.rows[2].approved === false, writes(s).join(' | '));
    await page.waitForFunction(() => !/Approved by/.test(document.querySelector('[data-pm-q-row="/services"]').innerText));
    s.rvFail = 500;
    await page.click('[data-qv-approve]');
    await page.waitForFunction(() => /Could not save/.test(document.querySelector('[data-qv-note]').textContent));
    ok('page map review: a failed approval rolls the switch back and says "Could not save"', (await page.locator('[data-qv-approve]').getAttribute('aria-checked')) === 'false', '');
    s.rvFail = 0;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    // A new page's sheet: no status select, its comments.
    await page.click('[data-pm-q-title="/guides/sample-new-guide"]');
    await page.waitForSelector('.fx-host.fx-open .pm-qs');
    await page.waitForSelector('.fx-host .pm-rc');
    const ns = await page.evaluate(() => ({ status: !!document.querySelector('.fx-host [data-rv-status]'), n: document.querySelectorAll('.fx-host .pm-rc').length, lab: document.querySelectorAll('.fx-host [data-rc-review]').length, head: document.querySelector('.fx-host [data-rv-head]').textContent }));
    ok('page map review: the sheet of a new queued page has its review comments and no status select', !ns.status && ns.n === 1 && ns.lab === 1 && ns.head === 'Open comments (1)', JSON.stringify(ns));
    await ctx.close();
  }

  // ---- Open to comment: a blank tab at once, then the handoff url ----
  {
    const s = qstate();
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
    await ctx.route('https://review.sample.test/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Review</title><p>Review site</p>' }));
    await ready(page);
    const popup = page.waitForEvent('popup');
    await rowOf(page, '/guides/sample-new-guide').locator('[data-pm-q-comment]').click();
    const tab = await popup;
    await tab.waitForURL(/review\.sample\.test/);
    ok('page map review: open to comment asks for a handoff and opens its url', writes(s).pop() === 'handoff:{"page":"/guides/sample-new-guide"}' && tab.url() === 'https://review.sample.test/admin/api/handoff?token=t1&next=%2Fguides%2Fsample-new-guide', tab.url() + ' ' + writes(s).join(' | '));
    ok('page map review: the new tab cannot reach the dashboard', await tab.evaluate(() => window.opener === null), '');
    await tab.close();
    // The same from the sheet.
    await page.click('[data-pm-q-title="/services"]');
    await page.waitForSelector('.fx-host.fx-open [data-qv-comment]');
    const p2 = page.waitForEvent('popup');
    await page.click('.fx-host [data-qv-comment]');
    const t2 = await p2;
    await t2.waitForURL(/review\.sample\.test/);
    ok('page map review: the sheet has the same button and it opens the url for that page', t2.url().endsWith('next=%2Fservices'), t2.url());
    await t2.close();
    await ctx.close();
  }

  // ---- No review site set: the tab is closed and the row says so ----
  {
    const s = qstate(x => { x.rq.noSite = true; });
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
    await ready(page);
    const popup = page.waitForEvent('popup');
    await rowOf(page, '/guides/sample-new-guide').locator('[data-pm-q-comment]').click();
    const tab = await popup;
    await page.waitForFunction(() => /^No review site is set for this site yet\.$/.test(document.querySelector('[data-pm-q-row="/guides/sample-new-guide"] .pm-q-say').textContent));
    await page.waitForTimeout(200);
    const live = await rowOf(page, '/guides/sample-new-guide').locator('.pm-q-say').getAttribute('aria-live');
    ok('page map review: no review site set says so, and the blank tab is closed', tab.isClosed() && live === 'polite', `closed ${tab.isClosed()} ${live}`);
    await ctx.close();
  }

  // ---- The site line, and the screenshots ----
  for (const [name, mut, want] of [
    ['not built', x => { x.rq.site = { sha: null, builtAt: null, branches: [], deployed: false, note: null }; }, 'Review site not built yet'],
    ['not deployed', x => { x.rq.site = { sha: 'abc1234', builtAt: '2026-11-30T12:00:00.000Z', branches: [], deployed: false, note: 'the build timed out after 15 minutes' }; }, 'The last review build did not deploy: the build timed out after 15 minutes']
  ]) {
    const s = qstate(mut);
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
    await ready(page);
    const t = await page.locator('[data-pm-q-site]').innerText();
    ok(`page map review: the strip line when the review site is ${name}`, t === want, t);
    await ctx.close();
  }
  {
    const s = qstate(x => { x.rq.rows = x.rq.rows.filter(r => r.path === '/pricing-preview' || r.path === '/services'); });
    const { ctx, page } = await open(1440, 700, s, { url: BASE + '#/page-map' });
    await ready(page);
    await page.locator('[data-pm-q]').screenshot({ path: path.join(OUT, 'page-map-queue-strip-approved-earlier.png') });
    await ctx.close();
  }
  {
    const s = qstate(x => { x.rq.rows = x.rq.rows.filter(r => r.path !== '/services'); });
    const { ctx, page } = await open(1440, 700, s, { url: BASE + '#/page-map' });
    await ready(page);
    await page.locator('[data-pm-q]').screenshot({ path: path.join(OUT, 'page-map-queue-strip-clash.png') });
    await ctx.close();
  }

  // ---- Dark, and the narrow widths ----
  {
    const s = qstate();
    const { ctx, page } = await open(1440, 900, s, { scheme: 'dark', url: BASE + '#/page-map' });
    await ready(page);
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('page map review: axe, dark, the queue strip and the map: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
  }
  for (const w of [390, 320]) {
    const s = qstate();
    const { ctx, page } = await open(w, 800, s, { url: BASE + '#/page-map' });
    await ready(page);
    const m = await page.evaluate(() => { const q = document.querySelector('[data-pm-q]'); return { doc: document.documentElement.scrollWidth, vw: innerWidth, q: q.scrollWidth, qw: q.clientWidth, h: q.getBoundingClientRect().height, vh: innerHeight }; });
    ok(`page map review: at ${w} the strip has no sideways scroll and leaves room for the map`, m.doc <= m.vw && m.q <= m.qw + 1 && m.h <= m.vh * 0.45, JSON.stringify(m));
    if (w === 390) await page.screenshot({ path: path.join(OUT, 'page-map-queue-strip-390.png') });
    await ctx.close();
  }

  // ---- An empty queue and a failing queue read leave the map as it was ----
  for (const [name, mut] of [['empty', x => { x.rq.rows = []; }], ['failing', x => { x.rq = null; }]]) {
    const s = qstate(mut);
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
    await ready(page);
    const has = await page.evaluate(() => ({ strip: !!document.querySelector('[data-pm-q]'), group: !!document.querySelector('.pm-head[data-pm-group="Waiting for review"]'), cards: document.querySelectorAll('.pm-card').length }));
    ok(`page map review: a ${name} queue shows no strip and no group, and the map has its 11 cards`, !has.strip && !has.group && has.cards === 11, JSON.stringify(has));
    await ctx.close();
  }
  ok('page map review: the queue checks raised no page or console error', errors.length === e0, errors.slice(e0).join(' | '));
}
