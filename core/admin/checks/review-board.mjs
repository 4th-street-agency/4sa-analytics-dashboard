// The Review board (page-review-board.js, #/page-map/board over GET ?action=board and ?action=changes, POST ?action=approve,
// ?action=handoff and ?action=move). The mock answers from fixtures/review.mjs (boardMock) when the state carries board, and
// /me here carries canApproveReview (true unless the state says canApprove: false). Covered: six lanes in order with their
// headings (empty ones too) and their colours in light and dark, a card's title, number, pages, tags (kind, Draft PR, Clash,
// Preview failed, comments; at most four) and reason, Preview by lane (handoff with the changes read first, the live page
// when shipped, disabled in Draft, none with no page), the side panel from anywhere on the card (one approval switch per page,
// what changed per page, the change log and the files, Retry), drag and Move to (the writes, the sheets, the refusals, a moved
// head, a card that goes back), the site status line and the token sentence, a failed read, axe in both schemes, and 375px
// with no sideways scroll.
import path from 'node:path';
import { boardData, boardMock, failedCard } from '../fixtures/review.mjs';

export function mock(ep, req, url, s, answer) {
  if (ep === 'me' && s.board && s.signedIn) return answer(200, { signedIn: true, email: 'owner@sample.test', env: 'production', canEditFunnels: false, canApproveReview: s.canApprove !== false });
  return boardMock(ep, req, url, s, answer);
}

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
const LANE_NAMES = ['Draft', 'On the review site', 'Needs changes', 'Approved', 'Shipped', 'No page to review'];
const state = mut => { const s = { signedIn: true, board: boardData() }; s.board.cards.push(failedCard()); if (mut) mut(s); return s; };
const card = (page, pr) => page.locator(`[data-rb-card="${pr}"]`);
const lane = (page, id) => page.locator(`[data-rb-lane="${id}"]`);
const laneOf = (page, pr) => card(page, pr).evaluate(n => n.closest('[data-rb-lane]').dataset.rbLane);
const writes = s => (s.boardWrites || []).map(w => `${w.action}:${JSON.stringify(w.body)}`);
const log = s => (s.boardLog || []).slice();
const REVIEW_PAGE = { status: 200, contentType: 'text/html', body: '<!doctype html><title>Review</title><p>Review site</p>' };
const HOSTILE = '<img src=x onerror="window.__pwned = 1"> Sample <b>bold</b> claim';
const LONG = 'Every project starts with a two week discovery sprint, so the work is grounded in what customers actually say, and the plan follows from it.';
const REFUSED = {
  draft: 'Draft comes from GitHub.',
  shipped: 'Shipped means the pull request is merged, which happens in GitHub on the Owner\'s yes.',
  no_page: 'No page to review comes from GitHub.'
};
// Each lane's ink (the dot and the card edge) and its heading fill, as CSS the probe resolves where the lane is.
const LANE_COLOURS = {
  light: {
    draft: ['var(--ink-2)', 'var(--t3)'], on_review_site: ['oklch(50% 0.14 250)', 'oklch(94% 0.04 250)'], needs_changes: ['var(--warn-ink)', 'var(--warn-soft)'],
    approved: ['oklch(40% 0.11 150)', 'var(--good-soft)'], shipped: ['oklch(52% 0.08 150)', 'transparent']
  },
  dark: {
    draft: ['var(--ink-2)', 'var(--t8)'], on_review_site: ['oklch(76% 0.12 250)', 'oklch(28% 0.05 250)'], needs_changes: ['var(--warn-ink)', 'var(--warn-soft)'],
    approved: ['var(--good)', 'var(--good-soft)'], shipped: ['oklch(70% 0.08 150)', 'transparent']
  }
};

// What each coloured lane shows, against what its tokens compute to in the same place.
async function colours(page, scheme) {
  return page.evaluate(table => {
    const out = {};
    for (const [id, [ink, soft]] of Object.entries(table)) {
      const l = document.querySelector(`[data-rb-lane="${id}"]`), h = l.querySelector('h2'), k = l.querySelector('.rb-card');
      const probe = css => { const d = document.createElement('i'); d.style.color = css; l.appendChild(d); const v = getComputedStyle(d).color; d.remove(); return v; };
      out[id] = { fill: getComputedStyle(h).backgroundColor, dot: getComputedStyle(h, '::before').backgroundColor, edge: k ? getComputedStyle(k, '::before').backgroundColor : null, edgeW: k ? getComputedStyle(k, '::before').width : null, ink: probe(ink), soft: probe(soft), text: getComputedStyle(h).color };
    }
    const none = document.querySelector('[data-rb-lane="no_page"]'), nk = none.querySelector('.rb-card');
    out.no_page = { fill: getComputedStyle(none.querySelector('h2')).backgroundColor, edge: nk ? getComputedStyle(nk, '::before').content : 'none', body: getComputedStyle(none).backgroundColor };
    out.body = getComputedStyle(document.querySelector('[data-rb-lane="approved"]')).backgroundColor;
    out.raised = (() => { const d = document.createElement('i'); d.style.color = 'var(--raised)'; document.querySelector('[data-rb-lane="approved"]').appendChild(d); const v = getComputedStyle(d).color; d.remove(); return v; })();
    return out;
  }, LANE_COLOURS[scheme]);
}
function coloursOk(c) {
  const lanes = ['draft', 'on_review_site', 'needs_changes', 'approved', 'shipped'];
  const each = lanes.every(id => c[id].fill === c[id].soft && c[id].dot === c[id].ink && c[id].edge === c[id].ink && c[id].edgeW === '3px' && c[id].text === c[id].ink);
  return each && c.needs_changes.fill !== c.approved.fill && c.needs_changes.ink !== c.approved.ink && c.body === c.raised && c.no_page.fill === 'rgba(0, 0, 0, 0)' && /none|normal/.test(c.no_page.edge);
}

// A drag held over a lane (the real mouse, so the browser runs its own drag), to see the lanes while it is held.
async function hold(page, pr, over) {
  const src = await card(page, pr).locator('.rb-num').boundingBox();
  await page.mouse.move(src.x + 8, src.y + src.height / 2);
  await page.mouse.down();
  await page.mouse.move(src.x + 30, src.y + src.height / 2 + 10, { steps: 4 });
  const t = await lane(page, over).boundingBox();
  await page.mouse.move(t.x + t.width / 2, t.y + 24, { steps: 6 });
}
const drag = (page, pr, to) => card(page, pr).locator('.rb-num').dragTo(lane(page, to).locator('h2'));
const dialogOf = (page, title) => page.locator('.fx-host.fx-open .fx').filter({ has: page.locator('.fx-head h2', { hasText: title }) });
const sayOf = (page, pr) => page.locator(`[data-rb-say="${pr}"]`).innerText().catch(() => '');

export async function run({ open, ok, BASE, OUT, AXE, errors }) {
  const e0 = errors.length;
  const URL_ = BASE + '#/page-map/board';
  const ORIGIN = new URL(BASE).origin;
  const ready = page => page.waitForSelector('[data-rb-lane]');

  // ---- 1280 light: lanes, colours, cards, tags, Preview, status ----
  {
    const s = state();
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    const lanes = await page.evaluate(() => [...document.querySelectorAll('[data-rb-lane]')].map(l => ({ id: l.dataset.rbLane, h: l.querySelector('h2').firstChild.textContent.trim(), n: l.querySelector('h2 .pill').textContent, cards: [...l.querySelectorAll('[data-rb-card]')].map(c => c.dataset.rbCard) })));
    ok('review board: six lanes in order, Draft, On the review site, Needs changes, Approved, Shipped, No page to review', lanes.map(l => l.h).join('|') === LANE_NAMES.join('|'), JSON.stringify(lanes.map(l => l.h)));
    ok('review board: each PR is in the lane its column names, and the lane count matches',
      lanes.map(l => l.id + ':' + l.cards.join(',') + ':' + l.n).join(' ') === 'draft:101,102,108:3 on_review_site:103,107:2 needs_changes:104:1 approved:105:1 shipped:99:1 no_page:106:1', JSON.stringify(lanes));
    ok('review board: the page title is Review board', (await page.locator('#title').innerText()) === 'Review board', await page.locator('#title').innerText());

    const cl = await colours(page, 'light');
    ok('review board: light, each lane\'s heading fill, dot and 3px card edge are its tokens; Needs changes and Approved differ; the lane body stays raised; No page to review has no colour', coloursOk(cl), JSON.stringify(cl));

    const info = pr => card(page, pr).evaluate(n => ({ text: n.innerText.replace(/\s+/g, ' '), title: n.querySelector('.rb-t').textContent, num: n.querySelector('.rb-num').textContent, pills: [...n.querySelectorAll('.pill')].map(p => p.textContent), kinds: [...n.querySelectorAll('.pill')].map(p => p.textContent + '=' + p.className.replace('pill ', '')), reason: (n.querySelector('[data-rb-reason]') || {}).textContent || '' }));
    const a = await info(103), b = await info(104), d = await info(101), c2 = await info(102), sw = await info(107), np = await info(106), sh = await info(99), f8 = await info(108), ap = await info(105);
    ok('review board: a card shows its title, #number, its pages, and New page (info) or Changed page (neutral)',
      a.title === 'Sample new guide' && a.num === '#103' && a.kinds.includes('New page=info') && /\/guides\/sample-new-guide/.test(a.text) && /\/guides\/second-guide/.test(a.text)
      && b.title === 'Services rewrite' && b.num === '#104' && b.kinds.includes('Changed page=neutral') && /\/services/.test(b.text), JSON.stringify({ a, b }));
    ok('review board: approval is counted on the card, and an earlier approval is said', /0 of 2 pages approved/.test(a.text) && /Approved an earlier version/.test(c2.text), JSON.stringify({ a: a.text, c2: c2.text }));
    ok('review board: a GitHub draft carries "Draft PR", and a PR that is not a draft does not', d.pills.includes('Draft PR') && !b.pills.includes('Draft PR'), JSON.stringify(d.pills));
    ok('review board: a draft card gives why it is not on the review site, and a clash names the other PR', d.reason === 'Its preview is still building' && c2.reason === 'Clashes with #103 in src/pages/pricing.astro', JSON.stringify({ d: d.reason, c2: c2.reason }));
    ok('review board: tags, a clash shows "Changed page" then "Clash" in warn', c2.kinds.join('|') === 'Changed page=neutral|Clash=warn', JSON.stringify(c2.kinds));
    ok('review board: tags, a failed preview shows "Preview failed" in bad, and keeps its reason', f8.kinds.includes('Preview failed=bad') && f8.reason === 'Its own preview build failed', JSON.stringify(f8));
    ok('review board: tags, open comments are a "2 comments" tag', b.kinds.includes('2 comments=neutral') && !a.pills.some(p => /comment/.test(p)), JSON.stringify(b.kinds));
    ok('review board: tags, a site-wide PR is tagged "Site-wide" and lists no page', sw.kinds.join('|') === 'Site-wide=neutral' && !sw.text.includes('/guides'), JSON.stringify(sw));
    const tagCounts = await page.evaluate(() => [...document.querySelectorAll('[data-rb-card]')].map(n => n.querySelectorAll('.rb-tags .pill').length));
    ok('review board: no card has more than four tags', tagCounts.every(n => n <= 4), JSON.stringify(tagCounts));
    const openText = await page.evaluate(() => [...document.querySelectorAll('[data-rb-card]')].filter(n => /open comment/i.test(n.innerText)).map(n => n.dataset.rbCard));
    ok('review board: no card shows the "open comments" line', openText.length === 0, JSON.stringify(openText));
    ok('review board: a PR with no page sits in the muted lane with its reason and no kind tag', np.reason === 'No page to review' && np.pills.length === 0
      && (await lane(page, 'no_page').evaluate(n => n.classList.contains('rb-muted'))), JSON.stringify(np));
    ok('review board: a shipped card says when it shipped', /Shipped Nov 28/.test(sh.text), sh.text);
    ok('review board: an approved card counts its approved pages', /1 of 1 page approved/.test(ap.text), ap.text);

    const pv = await page.evaluate(() => [...document.querySelectorAll('[data-rb-card]')].map(n => { const b = n.querySelector('[data-rb-preview], [data-rb-live], .rb-pv-off'); return n.dataset.rbCard + ':' + (b ? (b.matches('[disabled]') ? 'off' : b.tagName.toLowerCase()) + ':' + b.textContent : 'none'); }));
    ok('review board: Preview on every card but No page to review; a button in the open lanes, a link when shipped, disabled in Draft',
      pv.join(' ') === '101:off:Preview 102:off:Preview 108:off:Preview 103:button:Preview 107:button:Preview 104:button:Preview 105:button:Preview 99:a:Preview 106:none', pv.join(' '));
    const off = await card(page, 101).evaluate(n => { const b = n.querySelector('.rb-pv-off'), id = b.getAttribute('aria-describedby'); return { say: id ? (document.getElementById(id) || {}).textContent : '', text: n.innerText }; });
    ok('review board: a disabled Preview says "Preview opens once this is on the review site."', off.say === 'Preview opens once this is on the review site.', JSON.stringify(off));
    ok('review board: no "Open to comment" anywhere on the board', !/Open to comment/.test(await page.locator('[data-rb]').innerText()), '');
    const line = await page.locator('[data-rb-site]').innerText();
    ok('review board: the site line says when the review site was built, and no status line shows when there is none', line === 'Review site updated 3 hours ago' && (await page.locator('[data-rb-status]').count()) === 0, line);
    await page.screenshot({ path: path.join(OUT, 'review-board-1280.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('review board: axe, light: 0 violations', v.length === 0, v.join('; '));
    const keys = await page.evaluate(() => [...document.querySelectorAll('[data-rb-lanes] button, [data-rb-lanes] a')].every(x => x.tabIndex >= 0 && x.getBoundingClientRect().height >= 24));
    ok('review board: every button is keyboard reachable and at least 24px tall', keys);
    const sc = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
    ok('review board: at 1280 the page has no sideways scroll (the lanes scroll in their own box)', sc.doc <= sc.vw, JSON.stringify(sc));

    // Preview: a blank tab at once, the changes read, then the handoff with changes: true, then the url.
    await ctx.route('https://review.sample.test/**', r => r.fulfill(REVIEW_PAGE));
    const popup = page.waitForEvent('popup');
    await card(page, 103).locator('[data-rb-preview]').click();
    const tab = await popup;
    await tab.waitForURL(/review\.sample\.test/);
    ok('review board: Preview reads what changed, then asks for a handoff with changes: true, and the tab gets its url',
      log(s).slice(-2).join(' | ') === 'changes?pr=103&path=/guides/sample-new-guide | handoff:{"page":"/guides/sample-new-guide","changes":true}'
      && tab.url() === 'https://review.sample.test/admin/api/handoff?token=t1&next=%2Fguides%2Fsample-new-guide%3F_4sa_changes%3D1', tab.url() + ' ' + log(s).join(' | '));
    ok('review board: the new tab cannot reach the dashboard', await tab.evaluate(() => window.opener === null), '');
    ok('review board: a click on Preview does not open the side panel', (await page.locator('.fx-host').count()) === 0, '');
    await tab.close();
    const p2 = page.waitForEvent('popup');
    await card(page, 107).locator('[data-rb-preview]').click();
    const t2 = await p2;
    await t2.waitForURL(/review\.sample\.test/);
    ok('review board: a site-wide change previews the home page, /', log(s).slice(-2).join(' | ') === 'changes?pr=107&path=/ | handoff:{"page":"/","changes":true}', log(s).join(' | '));
    await t2.close();
    s.board.changes['103:/guides/sample-new-guide'] = { fail: 500 };
    const p3 = page.waitForEvent('popup');
    await card(page, 103).locator('[data-rb-preview]').click();
    const t3 = await p3;
    await t3.waitForURL(/review\.sample\.test/);
    ok('review board: a failed changes read still hands off', log(s).slice(-2).join(' | ') === 'changes?pr=103&path=/guides/sample-new-guide | handoff:{"page":"/guides/sample-new-guide","changes":true}', log(s).join(' | '));
    await t3.close();
    const n0 = writes(s).length, l0 = log(s).length;
    await ctx.route(ORIGIN + '/contact', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Live</title><p>Live</p>' }));
    const p4 = page.waitForEvent('popup');
    await card(page, 99).locator('[data-rb-live]').click();
    const t4 = await p4;
    await t4.waitForLoadState();
    ok('review board: a shipped card previews the live page, with no handoff and no read', t4.url() === ORIGIN + '/contact' && writes(s).length === n0 && log(s).length === l0, t4.url() + ' ' + log(s).slice(l0).join(' | '));
    await t4.close();
    await ctx.close();
  }

  // ---- The side panel: opened from the card, switches, what changed, the change log and the files ----
  {
    const s = state();
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    await card(page, 103).locator('.rb-pages').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-panel="103"]');
    await page.waitForFunction(() => [...document.querySelectorAll('.fx-host [data-rb-wc]')].every(n => n.dataset.rbState && n.dataset.rbState !== 'loading') && document.querySelector('.fx-host [data-rb-log] h3'));
    ok('review board: a click on the card\'s page list opens the side panel', true);
    const pn = await page.evaluate(() => { const f = document.querySelector('.fx-host'); return { title: f.querySelector('.fx-head h2').textContent, sw: [...f.querySelectorAll('[data-rb-approve]')].map(x => x.dataset.rbApprove + '=' + x.getAttribute('aria-checked')), pr: !!f.querySelector('a[href^="https://github.sample.test/"]'), stage: (f.querySelector('[data-rb-stage]') || {}).textContent } });
    ok('review board: the side panel has the PR title, its stage, and one approval switch per page, off', pn.title === '#103 Sample new guide' && pn.stage === 'On the review site' && pn.sw.join() === '/guides/sample-new-guide=false,/guides/second-guide=false' && pn.pr, JSON.stringify(pn));
    const wc = await page.evaluate(() => [...document.querySelectorAll('.fx-host [data-rb-wc]')].map(n => ({ path: n.dataset.rbWc, bullets: [...n.querySelectorAll('.rb-bul > li')].map(li => li.textContent), more: (n.querySelector('[data-rb-more]') || {}).textContent || '', others: (n.querySelector('[data-rb-others]') || {}).textContent || '', behind: (n.querySelector('[data-rb-behind]') || {}).textContent || '', at: (n.querySelector('[data-rb-at]') || {}).textContent || '' })));
    const [w1, w2] = wc;
    ok('review board: the panel lists what changed, as plain bullets',
      JSON.stringify(w1.bullets) === JSON.stringify(['Changed heading: "Old" is now "New"', `Added paragraph: "${LONG.slice(0, 120)}..."`, 'Removed button: "See pricing"', 'Changed image: a.jpg is now b.jpg']), JSON.stringify(w1.bullets));
    ok('review board: 14 changes show 12, then "and 2 more changes"', w2.bullets.length === 12 && w2.more === 'and 2 more changes', JSON.stringify(w2));
    ok('review board: the others note names the other PRs', w1.others === 'This page also has changes from #104 and #107' && w2.others === 'This page also has changes from #104', JSON.stringify({ a: w1.others, b: w2.others }));
    ok('review board: the behind sentence shows only when the review site is behind', w1.behind === 'The review site is catching up with the live site. Some changes below may be the live site\'s own.' && w2.behind === '', JSON.stringify({ a: w1.behind, b: w2.behind }));
    ok('review board: "Compared on <time>" under each page', /^Compared on Nov 30, \d{1,2}:00 (AM|PM)$/.test(w1.at) && /^Compared on /.test(w2.at), JSON.stringify([w1.at, w2.at]));
    ok('review board: the page changes were read one page at a time, in order', log(s).filter(x => x.startsWith('changes')).join(' | ') === 'changes?pr=103&path=/guides/sample-new-guide | changes?pr=103&path=/guides/second-guide', log(s).join(' | '));
    const lg = await page.evaluate(() => { const l = document.querySelector('.fx-host [data-rb-log]'); return { heads: [...l.querySelectorAll('h3')].map(h => h.textContent), commits: l.querySelectorAll('[data-rb-commits] > li').length, first: (l.querySelector('[data-rb-commits] > li') || {}).textContent, allc: (l.querySelector('[data-rb-allc]') || {}).getAttribute && l.querySelector('[data-rb-allc]').getAttribute('href'), files: l.querySelectorAll('[data-rb-files] > li').length, ffirst: (l.querySelector('[data-rb-files] > li') || {}).textContent, fmore: (l.querySelector('[data-rb-fmore]') || {}).textContent, diff: [...l.querySelectorAll('a')].filter(a => a.textContent === 'See the full diff on GitHub').map(a => a.getAttribute('href')) }; });
    ok('review board: Change log shows 20 of 22 commits and a link to the rest on GitHub', lg.heads.join('|') === 'Change log|Files changed' && lg.commits === 20 && lg.allc === 'https://github.sample.test/org/site/pull/103/commits', JSON.stringify(lg));
    ok('review board: Files changed shows 20 of 23 with +a −d, "and 3 more files" and "See the full diff on GitHub"', lg.files === 20 && lg.fmore === 'and 3 more files' && lg.diff.join() === 'https://github.sample.test/org/site/pull/103/files', JSON.stringify(lg));
    const f2 = await page.evaluate(() => document.querySelectorAll('.fx-host [data-rb-files] > li')[1].textContent);
    ok('review board: a file reads its path and "+a −d"', f2 === 'src/pages/sample-2.astro +2 −1', f2);
    const hostile = await page.evaluate(h => ({ pwned: window.__pwned, bullet: [...document.querySelectorAll('.fx-host .rb-bul > li')].some(li => li.textContent.includes(h)), commit: [...document.querySelectorAll('.fx-host [data-rb-commits] > li')].some(li => li.textContent.includes(h)), file: [...document.querySelectorAll('.fx-host [data-rb-files] > li')].some(li => li.textContent.includes(h)), img: document.querySelectorAll('.fx-host img').length }), HOSTILE);
    ok('review board: hostile HTML in a bullet, a commit message and a file name stays text', hostile.pwned === undefined && hostile.bullet && hostile.commit && hostile.file && hostile.img === 0, JSON.stringify(hostile));
    ok('review board: a commit reads its first line, its author and how long ago', lg.first === `${HOSTILE} jo, 1 hour ago`, lg.first);
    await page.addScriptTag({ content: AXE });
    const vp = await axeRun(page);
    ok('review board: axe, light, the side panel with what changed: 0 violations', vp.length === 0, vp.join('; '));
    await page.screenshot({ path: path.join(OUT, 'review-board-panel-1280.png') });

    // The panel's own Preview, per page.
    await ctx.route('https://review.sample.test/**', r => r.fulfill(REVIEW_PAGE));
    const pc = page.waitForEvent('popup');
    await page.locator('.fx-host [data-rb-pp="/guides/second-guide"] [data-rb-preview]').click();
    const tabp = await pc; await tabp.waitForURL(/review\.sample\.test/);
    ok('review board: each page in the panel has its own Preview', log(s).slice(-1)[0] === 'handoff:{"page":"/guides/second-guide","changes":true}' && /Preview \/guides\/second-guide/.test(await page.locator('.fx-host [data-rb-pp="/guides/second-guide"] [data-rb-preview]').innerText()), log(s).join(' | '));
    await tabp.close();
    ok('review board: no "Open to comment" in the panel', !/Open to comment/.test(await page.locator('.fx-host').innerText()), '');

    await page.locator('.fx-host [data-rb-approve="/guides/sample-new-guide"]').click();
    await page.waitForFunction(() => /1 of 2 pages approved/.test(document.querySelector('[data-rb-card="103"]').innerText));
    ok('review board: a switch calls approve with the pr, the page and approved, and the card counts it',
      writes(s).pop() === 'approve:{"pr":103,"path":"/guides/sample-new-guide","approved":true}' && (await page.locator('.fx-host [data-rb-approve="/guides/sample-new-guide"]').getAttribute('aria-checked')) === 'true'
      && /Approved by owner/.test(await page.locator('.fx-host [data-rb-pp="/guides/sample-new-guide"]').innerText()), writes(s).join(' | '));
    await page.locator('.fx-host [data-rb-approve="/guides/second-guide"]').click();
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="approved"] [data-rb-card="103"]'));
    ok('review board: with every page approved the card moves to Approved, and the panel names the stage', (await laneOf(page, 103)) === 'approved' && (await page.locator('.fx-host [data-rb-stage]').innerText()) === 'Approved', await laneOf(page, 103));
    await page.locator('.fx-host [data-rb-approve="/guides/second-guide"]').click();
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="on_review_site"] [data-rb-card="103"]'));
    ok('review board: switching one off sends approved false and the card moves back', writes(s).pop() === 'approve:{"pr":103,"path":"/guides/second-guide","approved":false}' && (await laneOf(page, 103)) === 'on_review_site', writes(s).join(' | '));
    s.boardFail = 500;
    await page.locator('.fx-host [data-rb-approve="/guides/second-guide"]').click();
    await page.waitForFunction(() => /Could not save/.test(document.querySelector('.fx-host [data-rb-note]').textContent));
    ok('review board: a failed approval rolls the switch back and says "Could not save"', (await page.locator('.fx-host [data-rb-approve="/guides/second-guide"]').getAttribute('aria-checked')) === 'false', '');
    s.boardFail = 0;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    ok('review board: focus returns to the card title after the panel closes', await page.evaluate(() => document.activeElement && document.activeElement.dataset.rbOpen === '103'), await page.evaluate(() => document.activeElement && document.activeElement.outerHTML.slice(0, 80)));

    // Each state's sentence.
    const panelText = async pr => {
      await card(page, pr).locator('.rb-t').click();
      await page.waitForSelector(`.fx-host.fx-open [data-rb-panel="${pr}"]`);
      await page.waitForFunction(() => [...document.querySelectorAll('.fx-host [data-rb-wc]')].every(n => n.dataset.rbState && n.dataset.rbState !== 'loading') && document.querySelector('.fx-host [data-rb-log] h3'));
      const t = await page.evaluate(() => ({ wc: [...document.querySelectorAll('.fx-host [data-rb-wc]')].map(n => n.innerText.replace(/\s+/g, ' ').trim()), log: document.querySelector('.fx-host [data-rb-log]').innerText.replace(/\s+/g, ' '), all: document.querySelector('.fx-host').innerText, sw: document.querySelectorAll('.fx-host [data-rb-approve]').length }));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.fx-host'));
      return t;
    };
    const t104 = await panelText(104), t105 = await panelText(105), t101 = await panelText(101), t102 = await panelText(102), t99 = await panelText(99);
    ok('review board: no wording changed says "No wording changed. Styling or layout changed."', /No wording changed\. Styling or layout changed\./.test(t104.wc[0]), JSON.stringify(t104.wc));
    ok('review board: a new page says "New page" and its main headings', /^What changed New page Added heading: "About the sample team"/i.test(t105.wc[0]), JSON.stringify(t105.wc));
    ok('review board: not built says "What changed shows once this page is on the review site."', /What changed shows once this page is on the review site\./.test(t101.wc[0]) && t101.sw === 0, JSON.stringify(t101));
    ok('review board: an error gives its sentence', /The review site could not be reached for this page\./.test(t102.wc[0]), JSON.stringify(t102.wc));
    ok('review board: a shipped card with no stored result shows the log only, and says GitHub could not be read', !/Loading/.test(t99.wc.join(' ')) && /The change log could not be read from GitHub\./.test(t99.log) && /The files changed could not be read from GitHub\./.test(t99.log) && t99.sw === 0, JSON.stringify(t99));
    for (const t of [t101, t99]) ok('review board: the panel of a draft or shipped card has no approval switch and no Open to comment', t.sw === 0 && !/Open to comment/.test(t.all), JSON.stringify(t.sw));
    // A site-wide card asks once, with no path.
    const l1 = log(s).length;
    await card(page, 107).locator('.rb-t').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-panel="107"] [data-rb-log] h3');
    ok('review board: a site-wide card asks once, with no path, and keeps "Site-wide change: review any page" as its line', log(s).slice(l1).join(' | ') === 'changes?pr=107'
      && /Site-wide change: review any page/.test(await page.locator('.fx-host').innerText()), log(s).slice(l1).join(' | '));
    await page.locator('.fx-host [data-rb-approve=""]').click();
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="approved"] [data-rb-card="107"]'));
    ok('review board: a site-wide PR with no page approves with path ""', writes(s).pop() === 'approve:{"pr":107,"path":"","approved":true}' && (await laneOf(page, 107)) === 'approved', writes(s).join(' | '));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    // A failed read says so, with Retry; the switches still work.
    s.board.changes['104:/services'] = { fail: 500 };
    await card(page, 104).locator('.rb-t').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-wc][data-rb-state="failed"] [data-rb-retry]');
    const fl = await page.locator('.fx-host [data-rb-wc]').innerText();
    await page.locator('.fx-host [data-rb-approve="/services"]').click();
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="approved"] [data-rb-card="104"]'));
    ok('review board: a failed read says so with Retry, and the switches still work', /Could not read what changed/.test(fl) && writes(s).pop() === 'approve:{"pr":104,"path":"/services","approved":true}', fl);
    delete s.board.changes['104:/services'];
    await page.locator('.fx-host [data-rb-retry]').click();
    await page.waitForSelector('.fx-host [data-rb-wc][data-rb-state="no_change"]');
    ok('review board: Retry reads it again', /No wording changed/.test(await page.locator('.fx-host [data-rb-wc]').innerText()), '');
    await ctx.close();
  }

  // ---- Drag: the writes, the sheets, the refusals, a moved head ----
  {
    const s = state(x => { x.moveDelay = 900; });
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    const dg = await page.evaluate(() => [...document.querySelectorAll('[data-rb-card]')].map(n => n.dataset.rbCard + ':' + (n.getAttribute('draggable') === 'true' ? 'drag' : '-')));
    ok('review board: cards drag only where they have a move (On the review site, Needs changes, Approved)', dg.join(' ') === '101:- 102:- 108:- 103:drag 107:drag 104:drag 105:drag 99:- 106:-', dg.join(' '));
    await hold(page, 103, 'approved');
    const held = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-rb-lane]')].map(l => [l.dataset.rbLane, { no: l.classList.contains('rb-no'), drop: l.classList.contains('rb-drop'), why: (l.querySelector('[data-rb-why]') || {}).textContent || '' }])));
    ok('review board: while dragging, lanes that refuse carry rb-no and say why; the lane under the card is highlighted',
      ['draft', 'shipped', 'no_page'].every(id => held[id].no) && held.draft.why === 'Draft comes from GitHub.' && held.shipped.why === REFUSED.shipped && held.no_page.why === REFUSED.no_page
      && !held.approved.no && held.approved.drop && !held.needs_changes.no && !held.on_review_site.no, JSON.stringify(held));
    const ds = await lane(page, 'draft').boundingBox();
    await page.mouse.move(ds.x + ds.width / 2, ds.y + 24, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    ok('review board: a drop on Draft writes nothing and the card stays; the lanes clear', writes(s).length === 0 && (await laneOf(page, 103)) === 'on_review_site' && (await page.locator('.rb-no, .rb-drop, [data-rb-why]').count()) === 0, JSON.stringify(writes(s)));

    await drag(page, 103, 'approved');
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="approved"] [data-rb-card="103"]'), null, { timeout: 600 }).catch(() => {});
    const before = await laneOf(page, 103), wrote = writes(s).slice();
    ok('review board: a drop on Approved moves the card at once and writes the move with the head', before === 'approved' && wrote.join() === 'move:{"pr":103,"head":"h103","to":"approved"}', JSON.stringify({ before, wrote }));
    await page.waitForTimeout(1200);
    ok('review board: after the answer the card is in Approved, as the board reads it', (await laneOf(page, 103)) === 'approved' && s.board.cards.find(k => k.pr === 103).column === 'approved', '');
    s.moveDelay = 0;

    // Needs changes: the note sheet. Send writes the note; Cancel writes nothing and the card goes back.
    await drag(page, 105, 'needs_changes');
    const dlg = dialogOf(page, 'What needs changing?');
    await dlg.waitFor();
    ok('review board: a drop on Needs changes opens "What needs changing?" and the card waits there', (await laneOf(page, 105)) === 'needs_changes' && writes(s).length === 1, writes(s).join(' | '));
    await dlg.locator('textarea').fill('Use the sample team photo.');
    await dlg.locator('[data-save]').click();
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="needs_changes"] [data-rb-card="105"] .rb-tags'));
    ok('review board: Send writes the note, and the card stays in Needs changes', writes(s).pop() === 'move:{"pr":105,"head":"h105","to":"needs_changes","note":"Use the sample team photo."}' && (await laneOf(page, 105)) === 'needs_changes', writes(s).join(' | '));
    const n1 = writes(s).length;
    await drag(page, 103, 'needs_changes');
    await dialogOf(page, 'What needs changing?').waitFor();
    await dialogOf(page, 'What needs changing?').locator('.fx-foot [data-close]').click();
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    ok('review board: Cancel writes nothing and the card is back', writes(s).length === n1 && (await laneOf(page, 103)) === 'approved', writes(s).join(' | '));

    // From Needs changes: a confirm that counts the open comments, and sends exactly their ids.
    await drag(page, 104, 'approved');
    const cf = dialogOf(page, 'Approve and mark 2 open comments resolved?');
    await cf.waitFor();
    await cf.locator('[data-save]').click();
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="approved"] [data-rb-card="104"]') && !document.querySelector('.fx-host'));
    await page.waitForTimeout(150);
    ok('review board: Needs changes to Approved confirms "Approve and mark 2 open comments resolved?" and sends the two comment ids',
      writes(s).pop() === 'move:{"pr":104,"head":"h104","to":"approved","commentIds":["cm-104-a","cm-104-b"]}' && (await laneOf(page, 104)) === 'approved', writes(s).join(' | '));
    await page.screenshot({ path: path.join(OUT, 'review-board-moved-1280.png') });
    await ctx.close();
  }
  {
    const s = state();
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    await drag(page, 104, 'on_review_site');
    const cf = dialogOf(page, 'Mark 2 open comments resolved?');
    await cf.waitFor();
    await cf.locator('[data-save]').click();
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="on_review_site"] [data-rb-card="104"]') && !document.querySelector('.fx-host'));
    ok('review board: Needs changes to On the review site confirms "Mark 2 open comments resolved?"', writes(s).pop() === 'move:{"pr":104,"head":"h104","to":"on_review_site","commentIds":["cm-104-a","cm-104-b"]}', writes(s).join(' | '));
    // A moved head: the card goes back, the board is read again, and the card says why.
    s.moveFail = 'head';
    const g0 = s.boardGets;
    await drag(page, 103, 'approved');
    await page.waitForFunction(() => /This pull request changed/.test((document.querySelector('[data-rb-say="103"]') || {}).textContent || ''));
    ok('review board: a moved head (409 head) puts the card back, reads the board again and says "This pull request changed. The board has refreshed."',
      (await laneOf(page, 103)) === 'on_review_site' && s.boardGets > g0 && (await sayOf(page, 103)) === 'This pull request changed. The board has refreshed.', JSON.stringify({ g0, g: s.boardGets }));
    s.moveFail = 'comments';
    s.board.cards.find(k => k.pr === 105).column = 'needs_changes';
    Object.assign(s.board.cards.find(k => k.pr === 105), { openComments: 1, openCommentIds: ['cm-105-a'] });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="needs_changes"] [data-rb-card="105"]'));
    const g1 = s.boardGets;
    await drag(page, 105, 'approved');
    const c1 = dialogOf(page, 'Approve and mark 1 open comment resolved?');
    await c1.waitFor();
    await c1.locator('[data-save]').click();
    await page.waitForFunction(() => /New comments came in/.test((document.querySelector('[data-rb-say="105"]') || {}).textContent || ''));
    ok('review board: one open comment reads "1 open comment"; a 409 comments answer reads the board again and says so', (await laneOf(page, 105)) === 'needs_changes' && s.boardGets > g1, '');
    s.moveFail = 500;
    await drag(page, 103, 'approved');
    await page.waitForFunction(() => /Could not save/.test((document.querySelector('[data-rb-say="103"]') || {}).textContent || ''));
    ok('review board: any other failure puts the card back with the message', (await laneOf(page, 103)) === 'on_review_site', '');
    s.moveFail = 0;
    await ctx.close();
  }

  // ---- Move to, by keyboard; and nobody without canApproveReview drags ----
  {
    const s = state();
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    const mv = await page.evaluate(() => [...document.querySelectorAll('[data-rb-move]')].map(b => b.dataset.rbMove));
    ok('review board: Move to is on each card that can move', mv.join() === '103,107,104,105', mv.join());
    await card(page, 105).locator('[data-rb-move]').focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-rb-card="105"] [role="menu"]');
    const items = await page.evaluate(() => ({ items: [...document.querySelectorAll('[data-rb-card="105"] [role="menuitem"]')].map(x => x.textContent), focus: document.activeElement.textContent, exp: document.querySelector('[data-rb-card="105"] [data-rb-move]').getAttribute('aria-expanded') }));
    ok('review board: Move to opens a menu of the lanes it may go to, focus on the first', items.items.join('|') === 'Move to On the review site|Move to Needs changes' && items.focus === 'Move to On the review site' && items.exp === 'true', JSON.stringify(items));
    await page.addScriptTag({ content: AXE });
    const vm = await axeRun(page);
    ok('review board: axe, light, with the Move to menu open: 0 violations', vm.length === 0, vm.join('; '));
    await page.keyboard.press('Escape');
    const esc = await page.evaluate(() => ({ menu: !!document.querySelector('[role="menu"]'), focus: document.activeElement.dataset.rbMove }));
    ok('review board: Escape closes the menu and focus returns to Move to', !esc.menu && esc.focus === '105', JSON.stringify(esc));
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-rb-card="105"] [role="menu"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-rb-lane="on_review_site"] [data-rb-card="105"]'));
    await page.waitForTimeout(150);
    ok('review board: "Move to On the review site" by keyboard writes the move', writes(s).pop() === 'move:{"pr":105,"head":"h105","to":"on_review_site"}' && (await laneOf(page, 105)) === 'on_review_site', writes(s).join(' | '));
    await ctx.close();
  }
  {
    const s = state(x => { x.canApprove = false; });
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    const n = await page.evaluate(() => ({ drag: document.querySelectorAll('[draggable="true"]').length, move: document.querySelectorAll('[data-rb-move]').length }));
    ok('review board: when /me says canApproveReview is false, no card drags and no Move to shows', n.drag === 0 && n.move === 0, JSON.stringify(n));
    await ctx.close();
  }

  // ---- A redraw during a drag, or with Move to open, never leaves the board held: the next poll still redraws ----
  for (const during of ['drag', 'menu']) {
    const s = state(x => { x.moveDelay = 500; x.moveFail = 500; });
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    // Card 105's move fails after a moment. Meanwhile a drag starts on card 103, or its Move to menu opens; the failed
    // move's redraw takes that card away.
    await card(page, 105).locator('[data-rb-move]').click();
    await page.locator('[data-rb-card="105"] [data-rb-to="on_review_site"]').click();
    if (during === 'drag') await page.evaluate(() => document.querySelector('[data-rb-card="103"]').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })));
    else { await card(page, 103).locator('[data-rb-move]').click(); await page.waitForSelector('[data-rb-card="103"] [role="menu"]'); }
    await page.waitForFunction(() => /Could not save/.test((document.querySelector('[data-rb-say="105"]') || {}).textContent || '') && document.querySelector('[data-rb-lane="approved"] [data-rb-card="105"]'));
    const held = await page.locator('.rb-no, .rb-drop, .rb-lifting, [data-rb-why], [role="menu"]').count();
    // A reason no fixture card has, so only a redraw can show it.
    const t = `Waiting on the next build (${during})`;
    s.board.cards.find(k => k.pr === 101).reason = t;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const redrawn = await page.waitForFunction(x => (document.querySelector('[data-rb-card="101"] [data-rb-reason]') || {}).textContent === x, t, { timeout: 3000 }).then(() => true, () => false);
    ok(`review board: a move that fails while ${during === 'drag' ? 'another card is being dragged' : 'Move to is open on another card'} redraws with nothing left held, and the next poll redraws again`,
      redrawn && held === 0, JSON.stringify({ redrawn, held }));
    await ctx.close();
  }
  // ---- A shipped page path that another host could read (a backslash after the slash) gets no live link ----
  {
    const s = state(x => { x.board.cards.find(k => k.pr === 99).pages[0].path = '/\\evil.test'; });
    const { ctx, page } = await open(1280, 900, s, { url: URL_ });
    await ready(page);
    const onCard = await card(page, 99).locator('[data-rb-live]').count();
    await card(page, 99).locator('.rb-t').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-panel="99"]');
    const hrefs = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')).filter(h => /^\/[\\/]/.test(h)));
    ok('review board: a shipped card whose page is /\\evil.test has no live Preview on the card or in the panel, and no link starts /\\ or //', onCard === 0 && hrefs.length === 0, JSON.stringify({ onCard, hrefs }));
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
    const cd = await colours(page, 'dark');
    ok('review board: dark, each lane\'s heading fill, dot and card edge are its tokens; Needs changes and Approved differ', coloursOk(cd), JSON.stringify(cd));
    await page.screenshot({ path: path.join(OUT, 'review-board-1280-dark.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('review board: axe, dark: 0 violations', v.length === 0, v.join('; '));
    await card(page, 103).locator('.rb-t').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-panel="103"] [data-rb-log] h3');
    const vp = await axeRun(page);
    ok('review board: axe, dark, the side panel: 0 violations', vp.length === 0, vp.join('; '));
    await page.screenshot({ path: path.join(OUT, 'review-board-panel-1280-dark.png') });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    await card(page, 104).locator('[data-rb-move]').click();
    await page.waitForSelector('[data-rb-card="104"] [role="menu"]');
    const vm = await axeRun(page);
    ok('review board: axe, dark, with the Move to menu open: 0 violations', vm.length === 0, vm.join('; '));
    await ctx.close();
  }

  // ---- 375: the lanes stack, the page has no sideways scroll; Move to and the panel work ----
  for (const w of [375, 320]) {
    for (const scheme of w === 375 ? ['light', 'dark'] : ['light']) {
      const s = state(x => { x.board.site.status = 'token'; x.board.site.statusNote = 'GitHub stopped accepting the token. Create a new one in Settings.'; });
      const { ctx, page } = await open(w, 812, s, { url: URL_, scheme });
      await ready(page);
      const m = await page.evaluate(() => {
        const ls = [...document.querySelectorAll('[data-rb-lane]')].map(l => l.getBoundingClientRect()), box = document.querySelector('[data-rb-lanes]');
        return { doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, vw: innerWidth, box: box.scrollWidth, boxw: box.clientWidth, stacked: ls.every((r, i) => i === 0 || r.top >= ls[i - 1].bottom - 1), inside: ls.every(r => r.left >= 0 && r.right <= innerWidth + 1) };
      });
      ok(`review board: at ${w} (${scheme}) the lanes stack and the page has no sideways scroll`, m.doc <= m.vw && m.body <= m.vw && m.box <= m.boxw + 1 && m.stacked && m.inside, JSON.stringify(m));
      if (w !== 375) { await ctx.close(); continue; }
      const sfx = scheme === 'dark' ? '-dark' : '';
      await page.screenshot({ path: path.join(OUT, `review-board-375${sfx}.png`) });
      await page.screenshot({ path: path.join(OUT, `review-board-375${sfx}-full.png`), fullPage: true });
      await page.addScriptTag({ content: AXE });
      const v = await axeRun(page);
      ok(`review board: axe at 375 (${scheme}): 0 violations`, v.length === 0, v.join('; '));
      const small = await page.evaluate(() => [...document.querySelectorAll('[data-rb-lanes] button, [data-rb-lanes] a')].filter(b => b.getClientRects().length && b.getBoundingClientRect().height < 24).map(b => b.textContent));
      ok(`review board: at 375 (${scheme}) every button is at least 24px tall`, small.length === 0, JSON.stringify(small));
      await card(page, 103).locator('[data-rb-move]').click();
      await page.waitForSelector('[data-rb-card="103"] [role="menu"]');
      await card(page, 103).locator('[role="menu"]').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(OUT, `review-board-375-menu${sfx}.png`) });
      const vm = await axeRun(page);
      const mw = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth, items: [...document.querySelectorAll('[role="menuitem"]')].every(b => b.getBoundingClientRect().height >= 24) }));
      ok(`review board: at 375 (${scheme}) the Move to menu fits, its items are at least 24px, axe 0`, vm.length === 0 && mw.doc <= mw.vw && mw.items, vm.join('; ') + JSON.stringify(mw));
      await card(page, 103).locator('[role="menuitem"]', { hasText: 'Move to Approved' }).click();
      await page.waitForFunction(() => document.querySelector('[data-rb-lane="approved"] [data-rb-card="103"]'));
      ok(`review board: at 375 (${scheme}) Move to works`, scheme === 'dark' || writes(s).pop() === 'move:{"pr":103,"head":"h103","to":"approved"}', writes(s).join(' | '));
      await card(page, 103).locator('.rb-t').click();
      await page.waitForSelector('.fx-host.fx-open [data-rb-panel="103"] [data-rb-log] h3');
      await page.waitForTimeout(450);
      const sw = await page.evaluate(() => { const b = document.querySelector('.fx-body'); return { doc: document.documentElement.scrollWidth, vw: innerWidth, side: b.scrollWidth > b.clientWidth + 1, tog: [...document.querySelectorAll('.fx-host .tog')].every(t => t.getBoundingClientRect().width >= 24 && t.getBoundingClientRect().height >= 24), btn: [...document.querySelectorAll('.fx-host button')].filter(t => t.getClientRects().length).every(t => t.getBoundingClientRect().height >= 24) }; });
      ok(`review board: at 375 (${scheme}) the side panel fits, and its switches and buttons are at least 24px`, sw.doc <= sw.vw && !sw.side && sw.tog && sw.btn, JSON.stringify(sw));
      await page.screenshot({ path: path.join(OUT, `review-board-panel-375${sfx}.png`) });
      const vp = await axeRun(page);
      ok(`review board: axe at 375 (${scheme}) with the panel open: 0 violations`, vp.length === 0, vp.join('; '));
      await ctx.close();
    }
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
    const m = await card(page, 107).locator('.rb-meta').first().innerText();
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
    const m = await card(page, 107).locator('.rb-meta').first().innerText();
    await card(page, 107).locator('.rb-t').click();
    await page.waitForSelector('.fx-host.fx-open [data-rb-panel="107"]');
    const lab = await page.locator('.fx-host.fx-open [data-rb-swl]').innerText();
    ok('review board: a site-wide PR approved at an earlier version says so on the card and in the panel', /Approved an earlier version/.test(m) && lab === 'Approved an earlier version', JSON.stringify({ m, lab }));
    await ctx.close();
  }
  ok('review board: the board raised no page or console error', errors.length === e0, errors.slice(e0).join(' | '));
}
