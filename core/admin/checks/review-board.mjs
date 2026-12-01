// The Review board (page-review-board.js, #/page-map/board over GET ?action=board, POST ?action=approve and ?action=handoff).
// The mock answers from fixtures/review.mjs (boardMock) when the state carries board: six lanes in order with their headings
// (empty ones too), a card's title, number, kind, pages, comments and reason, "Draft PR", the site-wide sentence, "Open to
// comment" only in the three lanes where a page is open, the side panel with one approval switch per page and its writes,
// the site status line and the token sentence, a failed read, axe in both schemes, and 375px with no sideways scroll.
import path from 'node:path';
import { boardData, boardMock } from '../fixtures/review.mjs';

export const mock = boardMock;

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
const LANE_NAMES = ['Draft', 'On the review site', 'Needs changes', 'Approved', 'Shipped', 'No page to review'];
const state = mut => { const s = { signedIn: true, board: boardData() }; if (mut) mut(s); return s; };
const card = (page, pr) => page.locator(`[data-rb-card="${pr}"]`);
const laneOf = (page, pr) => card(page, pr).evaluate(n => n.closest('[data-rb-lane]').dataset.rbLane);
const writes = s => (s.boardWrites || []).map(w => `${w.action}:${JSON.stringify(w.body)}`);

export async function run({ open, ok, BASE, OUT, AXE, errors }) {
  const e0 = errors.length;
  const URL_ = BASE + '#/page-map/board';
  const ready = page => page.waitForSelector('[data-rb-lane]');

  // ---- 1280 light: lanes, cards, buttons, status ----
  {
    const s = state();
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    const lanes = await page.evaluate(() => [...document.querySelectorAll('[data-rb-lane]')].map(l => ({ id: l.dataset.rbLane, h: l.querySelector('h2').firstChild.textContent.trim(), n: l.querySelector('h2 .pill').textContent, cards: [...l.querySelectorAll('[data-rb-card]')].map(c => c.dataset.rbCard) })));
    ok('review board: six lanes in order, Draft, On the review site, Needs changes, Approved, Shipped, No page to review', lanes.map(l => l.h).join('|') === LANE_NAMES.join('|'), JSON.stringify(lanes.map(l => l.h)));
    ok('review board: each PR is in the lane its column names, and the lane count matches',
      lanes.map(l => l.id + ':' + l.cards.join(',') + ':' + l.n).join(' ') === 'draft:101,102:2 on_review_site:103,107:2 needs_changes:104:1 approved:105:1 shipped:99:1 no_page:106:1', JSON.stringify(lanes));
    ok('review board: the page title is Review board', (await page.locator('#title').innerText()) === 'Review board', await page.locator('#title').innerText());

    const info = pr => card(page, pr).evaluate(n => ({ text: n.innerText.replace(/\s+/g, ' '), title: n.querySelector('.rb-t').textContent, num: n.querySelector('.rb-num').textContent, pills: [...n.querySelectorAll('.pill')].map(p => p.textContent), btn: (n.querySelector('[data-rb-comment]') || {}).textContent || '', reason: (n.querySelector('[data-rb-reason]') || {}).textContent || '' }));
    const a = await info(103), b = await info(104), d = await info(101), cl = await info(102), sw = await info(107), np = await info(106), sh = await info(99);
    ok('review board: a card shows its title, #number, new or changed, its pages and open comments',
      a.title === 'Sample new guide' && a.num === '#103' && a.pills.includes('New page') && /\/guides\/sample-new-guide/.test(a.text) && /\/guides\/second-guide/.test(a.text) && /No open comments/.test(a.text)
      && b.title === 'Services rewrite' && b.num === '#104' && b.pills.includes('Changed page') && /\/services/.test(b.text) && /2 open comments/.test(b.text), JSON.stringify({ a, b }));
    ok('review board: approval is counted on the card, and an earlier approval is said', /0 of 2 pages approved/.test(a.text) && /Approved an earlier version/.test(cl.text), JSON.stringify({ a: a.text, cl: cl.text }));
    ok('review board: a GitHub draft carries "Draft PR", and a PR that is not a draft does not', d.pills.includes('Draft PR') && !b.pills.includes('Draft PR'), JSON.stringify(d.pills));
    ok('review board: a draft card gives why it is not on the review site, and a clash names the other PR', d.reason === 'Its preview is still building' && cl.reason === 'Clashes with #103 in src/pages/pricing.astro', JSON.stringify({ d: d.reason, cl: cl.reason }));
    ok('review board: a site-wide PR says "Site-wide change: review any page" and lists no page', sw.pills.includes('Site-wide change: review any page') && !sw.text.includes('/guides'), JSON.stringify(sw));
    ok('review board: a PR with no page sits in the muted lane with its reason and no kind tag', np.reason === 'No page to review' && !np.pills.includes('New page') && !np.pills.includes('Changed page')
      && (await page.locator('[data-rb-lane="no_page"]').evaluate(n => n.classList.contains('rb-muted'))), JSON.stringify(np));
    ok('review board: a shipped card says when it shipped', /Shipped Nov 28/.test(sh.text), sh.text);
    const btns = await page.evaluate(() => [...document.querySelectorAll('[data-rb-comment]')].map(x => x.dataset.rbComment + ':' + x.textContent + ':' + x.closest('[data-rb-lane]').dataset.rbLane));
    ok('review board: "Open to comment" is on cards in On the review site, Needs changes and Approved only',
      btns.join(' ') === '103:Open to comment:on_review_site 107:Open to comment:on_review_site 104:Open to comment:needs_changes 105:Open to comment:approved', btns.join(' '));
    const line = await page.locator('[data-rb-site]').innerText();
    ok('review board: the site line says when the review site was built, and no status line shows when there is none', line === 'Review site updated 3 hours ago' && (await page.locator('[data-rb-status]').count()) === 0, line);
    await page.screenshot({ path: path.join(OUT, 'review-board-1280.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('review board: axe, light: 0 violations', v.length === 0, v.join('; '));
    const keys = await page.evaluate(() => [...document.querySelectorAll('[data-rb-lanes] button')].every(x => x.tabIndex >= 0 && x.getBoundingClientRect().height >= 24));
    ok('review board: every button is keyboard reachable and at least 24px tall', keys);
    const sc = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
    ok('review board: at 1280 the page has no sideways scroll (the lanes scroll in their own box)', sc.doc <= sc.vw, JSON.stringify(sc));

    // Open to comment: a blank tab at once, then the handoff url. The first page of the card, or / for a site-wide change.
    await ctx.route('https://review.sample.test/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Review</title><p>Review site</p>' }));
    const popup = page.waitForEvent('popup');
    await card(page, 103).locator('[data-rb-comment]').click();
    const tab = await popup;
    await tab.waitForURL(/review\.sample\.test/);
    ok('review board: open to comment asks for a handoff of the first page and opens its url',
      writes(s).pop() === 'handoff:{"page":"/guides/sample-new-guide"}' && tab.url() === 'https://review.sample.test/admin/api/handoff?token=t1&next=%2Fguides%2Fsample-new-guide', tab.url() + ' ' + writes(s).join(' | '));
    ok('review board: the new tab cannot reach the dashboard', await tab.evaluate(() => window.opener === null), '');
    await tab.close();
    const p2 = page.waitForEvent('popup');
    await card(page, 107).locator('[data-rb-comment]').click();
    const t2 = await p2;
    await t2.waitForURL(/review\.sample\.test/);
    ok('review board: a site-wide change opens the handoff on any page, /', writes(s).pop() === 'handoff:{"page":"/"}', writes(s).join(' | '));
    await t2.close();
    await ctx.close();
  }

  // ---- The side panel: one switch per page, the writes, the card moves ----
  {
    const s = state();
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    await card(page, 103).locator('.rb-t').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-panel="103"]');
    const pn = await page.evaluate(() => { const f = document.querySelector('.fx-host'); return { title: f.querySelector('.fx-head h2').textContent, sw: [...f.querySelectorAll('[data-rb-approve]')].map(x => x.dataset.rbApprove + '=' + x.getAttribute('aria-checked')), pr: !!f.querySelector('a[href^="https://github.sample.test/"]') } });
    ok('review board: the side panel has the PR title and one approval switch per page, off', pn.title === '#103 Sample new guide' && pn.sw.join() === '/guides/sample-new-guide=false,/guides/second-guide=false' && pn.pr, JSON.stringify(pn));
    await page.addScriptTag({ content: AXE });
    const vp = await axeRun(page);
    ok('review board: axe, light, the side panel: 0 violations', vp.length === 0, vp.join('; '));
    await page.locator('.fx-host [data-rb-approve="/guides/sample-new-guide"]').click();
    await page.waitForFunction(() => /1 of 2 pages approved/.test(document.querySelector('[data-rb-card="103"]').innerText));
    ok('review board: a switch calls approve with the pr, the page and approved, and the card counts it',
      writes(s).pop() === 'approve:{"pr":103,"path":"/guides/sample-new-guide","approved":true}' && (await page.locator('.fx-host [data-rb-approve="/guides/sample-new-guide"]').getAttribute('aria-checked')) === 'true'
      && /Approved by owner/.test(await page.locator('.fx-host [data-rb-pp="/guides/sample-new-guide"]').innerText()), writes(s).join(' | '));
    await page.locator('.fx-host [data-rb-approve="/guides/second-guide"]').click();
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="approved"] [data-rb-card="103"]'));
    ok('review board: with every page approved the card moves to Approved', (await laneOf(page, 103)) === 'approved', await laneOf(page, 103));
    await page.locator('.fx-host [data-rb-approve="/guides/second-guide"]').click();
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="on_review_site"] [data-rb-card="103"]'));
    ok('review board: switching one off sends approved false and the card moves back', writes(s).pop() === 'approve:{"pr":103,"path":"/guides/second-guide","approved":false}' && (await laneOf(page, 103)) === 'on_review_site', writes(s).join(' | '));
    s.boardFail = 500;
    await page.locator('.fx-host [data-rb-approve="/guides/second-guide"]').click();
    await page.waitForFunction(() => /Could not save/.test(document.querySelector('.fx-host [data-rb-note]').textContent));
    ok('review board: a failed approval rolls the switch back and says "Could not save"', (await page.locator('.fx-host [data-rb-approve="/guides/second-guide"]').getAttribute('aria-checked')) === 'false', '');
    s.boardFail = 0;
    const pc = page.waitForEvent('popup');
    await ctx.route('https://review.sample.test/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><p>r</p>' }));
    await page.click('.fx-host [data-rb-panel-comment]');
    const tabp = await pc; await tabp.waitForURL(/review\.sample\.test/);
    ok('review board: the panel has Open to comment too', writes(s).pop() === 'handoff:{"page":"/guides/sample-new-guide"}', writes(s).join(' | '));
    await tabp.close();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    ok('review board: focus returns to the card title after the panel closes', await page.evaluate(() => document.activeElement && document.activeElement.dataset.rbOpen === '103'), await page.evaluate(() => document.activeElement && document.activeElement.outerHTML.slice(0, 80)));
    // A site-wide PR with no page: one switch, path ''.
    await card(page, 107).locator('.rb-t').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-panel="107"]');
    await page.locator('.fx-host [data-rb-approve=""]').click();
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="approved"] [data-rb-card="107"]'));
    ok('review board: a site-wide PR with no page approves with path ""', writes(s).pop() === 'approve:{"pr":107,"path":"","approved":true}' && (await laneOf(page, 107)) === 'approved', writes(s).join(' | '));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    // Draft and shipped cards list their pages and offer no switch.
    for (const pr of [101, 99, 106]) {
      await card(page, pr).locator('.rb-t').click();
      await page.waitForSelector(`.fx-host.fx-open [data-rb-panel="${pr}"]`);
      const n = await page.evaluate(() => ({ sw: document.querySelectorAll('.fx-host [data-rb-approve]').length, cm: document.querySelectorAll('.fx-host [data-rb-panel-comment]').length }));
      ok(`review board: the panel of #${pr} has no approval switch and no Open to comment`, n.sw === 0 && n.cm === 0, JSON.stringify(n));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.fx-host'));
    }
    await ctx.close();
  }

  // ---- Empty lanes keep their headings ----
  {
    const s = state(x => { x.board.cards = x.board.cards.filter(k => k.pr === 104); });
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    const h = await page.evaluate(() => ({ heads: [...document.querySelectorAll('[data-rb-lane] h2')].map(x => x.firstChild.textContent.trim()), empties: document.querySelectorAll('.rb-empty').length }));
    ok('review board: empty lanes still show their heading', h.heads.join('|') === LANE_NAMES.join('|') && h.empties === 5, JSON.stringify(h));
    await ctx.close();
  }

  // ---- The site status line and the token sentence ----
  for (const [name, mut, want, cls] of [
    ['a build that failed', x => { x.board.site.status = 'failed'; x.board.site.statusNote = 'The review site did not build with these pages together'; }, 'The review site did not build with these pages together', 'warn'],
    ['a rejected token', x => { x.board.site.status = 'token'; x.board.site.statusNote = 'GitHub stopped accepting the token. Create a new one in Settings.'; }, 'GitHub stopped accepting the token. Create a new one in Settings.', 'bad'],
    ['a token with no note', x => { x.board.site.status = 'token'; x.board.site.statusNote = null; }, 'GitHub stopped accepting the token. Create a new one in Settings.', 'bad'],
    ['not built yet', x => { x.board.site.sha = null; x.board.site.builtAt = null; }, '', '']
  ]) {
    const s = state(mut);
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    const t = await page.locator('[data-rb-status]').count() ? await page.locator('[data-rb-status]').innerText() : '';
    const k = await page.locator('[data-rb-status]').count() ? await page.locator('[data-rb-status]').getAttribute('class') : '';
    const site = await page.locator('[data-rb-site]').innerText();
    ok(`review board: the status line for ${name}`, t === want && (!cls || k.includes(cls)) && (name !== 'not built yet' || site === 'Review site not built yet'), JSON.stringify({ t, k, site }));
    if (name === 'a rejected token') {
      await page.addScriptTag({ content: AXE });
      const v = await axeRun(page);
      ok('review board: axe, light, with the token sentence: 0 violations', v.length === 0, v.join('; '));
    }
    await ctx.close();
  }

  // ---- A read that fails ----
  for (const [name, fail, want] of [['before the migration', 503, /database migration/], ['another failure', 500, /Could not load the review board/]]) {
    const s = state(x => { x.board.fail = fail; });
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await page.waitForSelector('.rb .card.err');
    const t = await page.locator('.rb .card.err').innerText();
    ok(`review board: a read ${name} says so with Retry`, want.test(t) && (await page.locator('.rb [data-retry]').count()) === 1, t);
    await ctx.close();
  }

  // ---- Navigation: the sub page under Page map; #page-map is the canvas as before ----
  {
    const s = state();
    const { ctx, page } = await open(1280, 900, s, { url: BASE + '#/page-map' });
    await page.waitForSelector('.pm-card, .pm-stage, .pm-msg').catch(() => {});
    const nav = await page.evaluate(() => ({ canvas: document.getElementById('app').classList.contains('canvas'), grp: !!document.querySelector('[data-grp="page-map"] [data-nav="page-map/board"]'), href: (document.querySelector('[data-nav="page-map/board"]') || {}).getAttribute && document.querySelector('[data-nav="page-map/board"]').getAttribute('href'), kid: (document.querySelector('[data-nav="page-map/board"] .lbl') || {}).textContent }));
    ok('review board: Page map has a Review board sub page in the menu, and #page-map still opens the canvas', nav.canvas && nav.grp && /^#\/page-map\/board/.test(nav.href) && nav.kid === 'Review board', JSON.stringify(nav));
    await page.evaluate(() => { location.hash = '#/page-map/board'; });
    await page.waitForSelector('[data-rb-lane]');
    const on = await page.evaluate(() => ({ canvas: document.getElementById('app').classList.contains('canvas'), cur: (document.querySelector('[data-nav="page-map/board"]') || {}).getAttribute('aria-current'), period: document.getElementById('period').hidden }));
    ok('review board: #page-map/board is not a canvas, is marked current in the menu, and has no period control', !on.canvas && on.cur === 'page' && on.period, JSON.stringify(on));
    await ctx.close();
  }

  // ---- Dark ----
  {
    const s = state();
    const { ctx, page } = await open(1280, 900, s, { scheme: 'dark', url: URL_ });
    await ready(page);
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('review board: axe, dark: 0 violations', v.length === 0, v.join('; '));
    await card(page, 104).locator('.rb-t').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-panel="104"]');
    const vp = await axeRun(page);
    ok('review board: axe, dark, the side panel: 0 violations', vp.length === 0, vp.join('; '));
    await ctx.close();
  }

  // ---- 375: the lanes stack, the page has no sideways scroll ----
  for (const w of [375, 320]) {
    const s = state(x => { x.board.site.status = 'token'; x.board.site.statusNote = 'GitHub stopped accepting the token. Create a new one in Settings.'; });
    const { ctx, page } = await open(w, 812, s, { url: URL_ });
    await ready(page);
    const m = await page.evaluate(() => {
      const ls = [...document.querySelectorAll('[data-rb-lane]')].map(l => l.getBoundingClientRect()), box = document.querySelector('[data-rb-lanes]');
      return { doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, vw: innerWidth, box: box.scrollWidth, boxw: box.clientWidth, stacked: ls.every((r, i) => i === 0 || r.top >= ls[i - 1].bottom - 1), inside: ls.every(r => r.left >= 0 && r.right <= innerWidth + 1) };
    });
    ok(`review board: at ${w} the lanes stack and the page has no sideways scroll`, m.doc <= m.vw && m.body <= m.vw && m.box <= m.boxw + 1 && m.stacked && m.inside, JSON.stringify(m));
    if (w === 375) {
      await page.screenshot({ path: path.join(OUT, 'review-board-375.png') });
      await page.addScriptTag({ content: AXE });
      const v = await axeRun(page);
      ok('review board: axe at 375: 0 violations', v.length === 0, v.join('; '));
      await card(page, 103).locator('.rb-t').click();
      await page.waitForSelector('.fx-host.fx-open [data-rb-panel="103"]');
      const sw = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth, tog: [...document.querySelectorAll('.fx-host .tog')].every(t => t.getBoundingClientRect().width >= 24 && t.getBoundingClientRect().height >= 24) }));
      ok('review board: at 375 the side panel fits and its switches are at least 24px', sw.doc <= sw.vw && sw.tog, JSON.stringify(sw));
    }
    await ctx.close();
  }
  // ---- a poll that changes only a card's reason, and the site-wide approval fields ----
  {
    const s = state();
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    s.board.cards.find(k => k.pr === 101).reason = 'Its preview is ready to check';
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => (document.querySelector('[data-rb-card="101"] [data-rb-reason]') || {}).textContent === 'Its preview is ready to check', null, { timeout: 5000 }).catch(() => {});
    const t = await card(page, 101).locator('[data-rb-reason]').innerText();
    ok('review board: a poll that changes only a card\'s reason redraws the card', t === 'Its preview is ready to check', t);
    const k = s.board.cards.find(x => x.pr === 107);
    Object.assign(k, { column: 'approved', approvedBy: 'sam', approvedEarlier: false });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="approved"] [data-rb-card="107"]'), null, { timeout: 5000 }).catch(() => {});
    const m = await card(page, 107).locator('.rb-meta').innerText();
    await card(page, 107).locator('.rb-t').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-panel="107"]');
    const lab = await page.locator('.fx-host.fx-open [data-rb-swl]').innerText();
    ok('review board: a site-wide PR approved by someone shows "Approved by <name>" on the card and in the panel', /Approved by sam/.test(m) && lab === 'Approved by sam', JSON.stringify({ m, lab }));
    await ctx.close();
  }
  {
    const s = state(x => { Object.assign(x.board.cards.find(k => k.pr === 107), { approvedEarlier: true }); });
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    const m = await card(page, 107).locator('.rb-meta').innerText();
    await card(page, 107).locator('.rb-t').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-panel="107"]');
    const lab = await page.locator('.fx-host.fx-open [data-rb-swl]').innerText();
    ok('review board: a site-wide PR approved at an earlier version says so on the card and in the panel', /Approved an earlier version/.test(m) && lab === 'Approved an earlier version', JSON.stringify({ m, lab }));
    await ctx.close();
  }
  ok('review board: the board raised no page or console error', errors.length === e0, errors.slice(e0).join(' | '));
}
