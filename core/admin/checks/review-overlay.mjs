// The on-site review overlay (files/review.js) and its loader, on an invented host page (fixtures/review-host.html,
// served at any path outside /admin with the loader from review.js's header put before the closing body tag). The
// review route is mocked exactly per core/server/review.ts and its upload half: GET ?page=, POST comment, resolve,
// delete, upload and part (409 resume, 415 on bad bytes), 401 and 429. At 1440 light and 390 phone, then one dark run:
// who sees it (no cookie, a direct visit, the page map marker kept in the tab), a pin, a quote, "Not found on this
// version", Resolve and Delete, attachments in parts, the session ending, the C shortcut, hostile text, axe, touch
// targets, the 30 second read and the read on focus, and the page map's link to it. Then what changed, from Preview
// (_4sa_changes=1): the marks on the blocks the server's own tokenizer (server/review-blocks.ts) names, the "Was:" tip,
// the removed chip, the Show changes switch, and a note left on the whole page.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mapFull } from '../fixtures/page-map.mjs';
import { blocksOf, TEXT_MAX } from '../../server/review-blocks.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOST = fs.readFileSync(path.join(here, '..', 'fixtures', 'review-host.html'), 'utf8');
const REVIEW_JS = fs.readFileSync(path.join(here, '..', 'files', 'review.js'), 'utf8');
const LOADER = (REVIEW_JS.match(/<script>\(function\(w,d\)[\s\S]*?<\/script>/) || [''])[0];
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const T = '2026-11-20T15:30:00.000Z';
const HOSTILE = '<img src=x onerror="window.__pwned = 1"> Move <b>this</b> & "that"';
// A 1x1 png, for the thumbnails the route serves.
const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PART = 3_000_000;
const sniff = b => (b.subarray(0, 4).equals(PNG_HEAD.subarray(0, 4)) ? 'image/png' : b.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : null);
// The host page's pictures: a flat tile, so the screenshots show where an image is.
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="#cfdcc8"/></svg>';

// ---- What changed on /garden, as GET ?action=changes&page= answers it on the review deploy (review.ts, PageResult) ----
const WAS_HOSTILE = '<img src=x onerror="window.__pwned = 1"> Tools <b>and</b> "kit"';
const RM_HOSTILE = '<img src=x onerror="window.__pwned = 2"> Old <i>tip</i> & "note"';
// Past TEXT_MAX: the server cuts the bullet, and the overlay matches it by prefix. Added to the page only in these runs.
const LONG = Array.from({ length: 40 }, (_, i) => `Sow a short row of salad leaves in week ${i + 1}, so there is always something to pick.`).join(' ');
const LONG_HTML = `<p id="long">${LONG}</p>`;
const bullet = (change, what, text, was, nth) => ({ change, what, text, ...(was === undefined ? {} : { was }), ...(nth === undefined ? {} : { nth }) });
// The filled button the marks must keep filled, and the fourth of four identical links (the bullet's nth is 3).
const FILLED = '#order';
const FOURTH = '.more a[href="/garden/chives"]';
/** In page order. The marked ones, the selector each should land on; the rest mark nothing. */
const MARKS = [
  [bullet('changed', 'heading', 'Tools & supplies', WAS_HOSTILE), 'section[data-part="supplies"] h2'],
  [bullet('changed', 'paragraph', 'A trowel, a fork and a good pair of gloves.', 'A trowel and gloves.'), '#kit'],
  [bullet('added', 'paragraph', 'Water deeply and let the top inch dry out.'), '#water'],
  [bullet('changed', 'image', 'Basil in a clay pot', 'basil.jpg'), 'img[alt="Basil in a clay pot"]'],
  [bullet('added', 'image', 'trellis net.png'), 'img[role="presentation"]'],
  [bullet('added', 'list item', 'Sow basil after the last frost and keep it warm.'), 'section[data-part="supplies"] li'],
  [bullet('added', 'paragraph', 'Cover it if a cold night comes.'), 'section[data-part="supplies"] blockquote'],
  [bullet('added', 'link', 'Tools'), 'nav a[href="/garden/tools"]'],
  [bullet('changed', 'paragraph', LONG.slice(0, TEXT_MAX), 'Sow every two weeks.'), '#long'],
  [bullet('added', 'paragraph', 'Don\u2019t crowd the pots: each plant\u2019s roots need room to spread.'), '#crowd'],
  [bullet('added', 'link', 'Learn more', undefined, 3), FOURTH],
  [bullet('added', 'button', 'Order a seed box'), FILLED]
];
const UNMARKED = [
  bullet('added', 'paragraph', 'A paragraph that is not on this version.'),
  // A link inside a paragraph is part of the paragraph, never a link block of its own.
  bullet('added', 'link', 'the tool list')
];
const REMOVED = [bullet('removed', 'button', 'See the old planner'), bullet('removed', 'paragraph', RM_HOSTILE)];
const changesOf = () => ({ '/garden': { state: 'ready', message: null, bullets: [MARKS[0][0], MARKS[1][0], REMOVED[0], MARKS[2][0], UNMARKED[0], MARKS[3][0], MARKS[4][0],
  MARKS[5][0], MARKS[6][0], REMOVED[1], MARKS[7][0], UNMARKED[1], MARKS[9][0], MARKS[10][0], MARKS[11][0], MARKS[8][0]], removed: 2, others: [], behind: false, comparedAt: T } });
const PAGE_NOTE = { id: 'pg1', page: '/garden', anchor: { type: 'page' }, body: 'Tighten the intro before this ships.', author: 'owner', mine: false, created_at: '2026-11-22T10:00:00.000Z' };

/** What the server holds for this check: the comments per page, the files, and every write. */
function seed() {
  return {
    seq: 0, gets: 0, writes: [], uploads: {}, uploadCalls: [], parts: [], commentFail: [], loseName: null, down: false, noTip: false, changes: null, changeGets: [], long: false,
    comments: {
      '/garden': [
        { id: 'h1', page: '/garden', anchor: { type: 'pin', path: '#intro > h1:nth-of-type(1)', xPct: 0.2, yPct: 0.5, text: 'Plant a small kitchen garden', ctx: { heading: '<i>Plant</i> & grow', route: '/garden' } },
          body: HOSTILE, author: '<b>ro</b>', mine: false, created_at: T,
          attachments: [
            { id: 'fa1', filename: '<i>shot</i>.png', type: 'image/png', size: 1200, url: '/admin/api/review?file=fa1' },
            { id: 'fa2', filename: 'brief <b>v2</b>.pdf', type: 'application/pdf', size: 90000, url: 'javascript:alert(1)' }
          ] },
        { id: 'q1', page: '/garden', anchor: { type: 'text', quote: 'Shelter from strong wind', path: 'section[data-part="spot"] > p:nth-of-type(2)', ctx: { heading: 'Choosing a spot' } },
          body: 'Say why wind matters.', author: 'sam', mine: false, created_at: '2026-11-21T09:00:00.000Z' }
      ],
      '/garden/tools': []
    }
  };
}

/** The route, as core/server/review.ts answers it. answer(status, body) as check.mjs builds it. */
function reviewAnswer(req, url, R, answer) {
  const m = req.method(), q = url.searchParams, action = q.get('action');
  if (R.down) return answer(500, { ok: false, message: 'Down.' });
  if (m === 'GET' && action === 'changes') { R.changeGets.push(q.get('page')); return answer(200, { ok: true, page: (R.changes || {})[q.get('page')] || null }); }
  if (m === 'GET') { R.gets++; return answer(200, { ok: true, comments: R.comments[q.get('page')] || [] }); }
  if (action === 'upload') {
    const filename = q.get('filename'), size = Number(q.get('size'));
    R.uploadCalls.push({ filename, size, body: (req.postDataBuffer() || Buffer.alloc(0)).length });
    if (!(size > 0)) return answer(400, { ok: false, message: 'Bad size.' });
    if (size > 10_000_000) return answer(413, { ok: false, message: 'Too big.' });
    const id = `u${++R.seq}`;
    R.uploads[id] = { id, filename, size, parts: Math.ceil(size / PART), received: 0, bytes: [], lost: false };
    return answer(201, { ok: true, id, parts: R.uploads[id].parts, partBytes: PART });
  }
  if (action === 'part') {
    const id = q.get('id'), n = Number(q.get('n')), U = R.uploads[id], buf = req.postDataBuffer() || Buffer.alloc(0);
    R.parts.push({ id, name: U && U.filename, n, len: buf.length, type: req.headers()['content-type'] || '' });
    if (!U) return answer(404, { ok: false });
    if (n !== U.received) return answer(409, { ok: false, received: U.received });
    U.bytes.push(buf);
    U.received++;
    // The answer to this part is lost once: the server has it, the browser sees a 500, and its retry gets 409.
    if (U.filename === R.loseName && n === 1 && !U.lost) { U.lost = true; return answer(500, { ok: false }); }
    if (U.received < U.parts) return answer(200, { ok: true, id, received: U.received });
    const all = Buffer.concat(U.bytes), type = sniff(all);
    if (!type) { delete R.uploads[id]; return answer(415, { ok: false, message: 'Only images and PDFs.' }); }
    Object.assign(U, { type, complete: true, total: all.length });
    return answer(200, { ok: true, id, received: U.received, complete: true, type, size: all.length });
  }
  const b = (() => { try { return req.postDataJSON(); } catch (e) { return null; } })() || {};
  R.writes.push({ action, body: b });
  if (action === 'comment') {
    if (R.commentFail.length) { const st = R.commentFail.shift(); return answer(st, st === 401 ? { ok: false, message: 'Sign in to review.' } : { ok: false, message: 'Not now.' }); }
    const atts = (b.attachments || []).map(id => R.uploads[id]).filter(Boolean).map(U => ({ id: U.id, filename: U.filename, type: U.type, size: U.total, url: `/admin/api/review?file=${U.id}` }));
    const c = { id: `n${++R.seq}`, page: b.page, anchor: b.anchor, body: b.body, author: 'owner', mine: true, created_at: new Date().toISOString(), ...(atts.length ? { attachments: atts } : {}) };
    (R.comments[b.page] = R.comments[b.page] || []).push(c);
    return answer(201, { ok: true, comment: c });
  }
  if (action === 'resolve' || action === 'delete') {
    for (const k of Object.keys(R.comments)) R.comments[k] = R.comments[k].filter(c => c.id !== b.id);
    return answer(200, action === 'resolve' ? { ok: true, id: b.id, resolved: true } : { ok: true, id: b.id, deleted: true });
  }
  return answer(400, { ok: false, message: 'Unknown action.' });
}

export function mock(ep, req, url, s, answer) {
  if (ep !== 'review' || !s.rvo) return undefined;
  return reviewAnswer(req, url, s.rvo, answer);
}

const hostHtml = R => {
  let html = R.noTip ? HOST.replace(/<!-- tip -->[\s\S]*?<!-- \/tip -->/, '') : HOST;
  if (R.long) html = html.replace('</main>', `${LONG_HTML}\n</main>`);
  return html.replace('</body>', `${LOADER}\n</body>`);
};
// The overlay's host. With marks, a <style data-review-ui> sits in the head too, so the host is named by its tag.
const SR = 'document.querySelector("div[data-review-ui]").shadowRoot';
const inShadow = (page, fn, arg) => page.evaluate(`(${fn})(document.querySelector("div[data-review-ui]") && ${SR}, ${JSON.stringify(arg === undefined ? null : arg)})`);
const axeRun = async page => {
  await page.waitForTimeout(300);
  if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: globalThis.__rvAxe });
  return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS);
};

export async function run({ open, ok, BASE, OUT, AXE, errors }) {
  globalThis.__rvAxe = AXE;
  const ORIGIN = BASE.replace(/\/admin$/, '');
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `review-overlay-${name}.png`) });
  ok('review overlay: review.js carries the canonical loader in its header', /^<script>\(function\(w,d\)/.test(LOADER) && LOADER.length < 600, String(LOADER.length));

  /** Host pages and the route for every page in a context, so tabs opened from a page are served too. */
  async function wire(ctx, s) {
    await ctx.route(u => u.origin === ORIGIN && !u.pathname.startsWith('/admin'), r => {
      if (/favicon/.test(r.request().url())) return r.fulfill({ status: 204, body: '' });
      if (/\.png$/.test(new URL(r.request().url()).pathname)) return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: PICTURE });
      return r.fulfill({ status: 200, contentType: 'text/html', body: hostHtml(s.rvo) });
    });
    await ctx.route('**/admin/api/review**', r => {
      const a = reviewAnswer(r.request(), new URL(r.request().url()), s.rvo, (status, body) => ({ status, body }));
      return r.fulfill({ status: a.status, contentType: 'application/json', body: JSON.stringify(a.body) });
    });
  }
  async function site(w, h, s, { cookie = true, url = '/garden?_4sa_review=1', scheme = 'light', clock = false } = {}) {
    const reqs = [];
    const o = await open(w, h, s, { scheme, url: ORIGIN + url, routes: async page => {
      const ctx = page.context();
      if (cookie) await ctx.addCookies([{ name: 'a_review', value: '1', url: ORIGIN }]);
      await wire(ctx, s);
      await page.route(/\/admin\/api\/review\?file=/, r => r.fulfill({ status: 200, contentType: 'image/png', body: PNG1 }));
      page.on('request', r => reqs.push(r.url()));
      if (clock) await page.clock.install();
    } });
    await o.page.waitForLoadState('load');
    return { ...o, reqs };
  }
  const stat = () => ({ signedIn: true, rvo: seed() });
  const ui = page => page.evaluate(() => !!document.querySelector('[data-review-ui]'));
  // Polled from here, not with waitForFunction, so it also works under the fake clock.
  const ready = async page => {
    const seen = await until(page, async () => /\(\d+\)/.test(await page.evaluate(() => { const x = document.querySelector('div[data-review-ui]'), t = x && x.shadowRoot.querySelector('.toggle'); return t ? t.textContent : ''; })), 10000);
    if (!seen) throw new Error('the overlay did not load its comments');
  };
  const toggleText = page => inShadow(page, sr => sr.querySelector('.toggle').textContent);
  const pinOf = (page, id) => page.locator(`[data-rv-pin="${id}"]`);
  const writes = R => R.writes.map(x => x.action);
  const lastWrite = (R, action) => [...R.writes].reverse().find(x => x.action === action);
  const waitWrites = (page, R, n) => until(page, () => R.writes.length >= n);
  const until = async (page, test, ms = 5000) => { for (let i = 0; i < ms / 50; i++) { if (await test()) return true; await page.waitForTimeout(50); } return false; };
  const clickAt = async (page, sel, fx = 0.3, fy = 0.5) => { await page.locator(sel).first().evaluate(el => el.scrollIntoView({ block: 'center' })); const b = await page.locator(sel).first().boundingBox(); await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy); return b; };
  const pickAt = async (page, sel) => {
    await page.locator(sel).first().evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.locator('.toggle').click();
    await page.locator('.panel button.pri').click();
    await page.locator('.banner').waitFor();
    await clickAt(page, sel);
    await page.locator('.comp textarea').waitFor();
  };
  const files = (name, mimeType, buffer) => ({ name, mimeType, buffer });
  const bigPng = Buffer.concat([PNG_HEAD, Buffer.alloc(7_000_000 - PNG_HEAD.length, 7)]);
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n', 'latin1');

  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const tag = `at ${w}px`;

    // ---- 1. No marker cookie: the loader reads one cookie and does nothing else ----
    {
      const s = stat();
      const a = await site(w, h, s, { cookie: false });
      await a.page.waitForTimeout(400);
      const st = await a.page.evaluate(() => ({ ss: sessionStorage.length, ls: localStorage.length, cookie: document.cookie }));
      const asked = a.reqs.filter(u => /\/admin\//.test(u));
      ok(`review overlay ${tag}: no marker cookie: no review.js request, no route call, no storage written, no [data-review-ui]`,
        !asked.length && st.ss === 0 && st.ls === 0 && st.cookie === '' && !(await ui(a.page)) && s.rvo.gets === 0, JSON.stringify({ asked, st }));
      await a.page.addScriptTag({ url: '/admin/files/review.js' });
      await a.page.waitForTimeout(200);
      ok(`review overlay ${tag}: review.js loaded by hand without the cookie does nothing`, !(await ui(a.page)) && s.rvo.gets === 0);
      await a.ctx.close();
    }

    // ---- 2. Cookie set, but a direct visit, a no-track URL, or a heatmap frame: nothing loads ----
    {
      const s = stat();
      const a = await site(w, h, s, { url: '/garden' });
      await a.page.waitForTimeout(400);
      const st = await a.page.evaluate(() => sessionStorage.length);
      ok(`review overlay ${tag}: signed in, direct visit: no review.js request and nothing stored`, !a.reqs.some(u => /review\.js/.test(u)) && st === 0 && !(await ui(a.page)), a.reqs.filter(u => /admin/.test(u)).join(' '));
      await a.page.addScriptTag({ url: '/admin/files/review.js' });
      await a.page.waitForTimeout(200);
      ok(`review overlay ${tag}: review.js loaded by hand on a direct visit does nothing`, !(await ui(a.page)) && s.rvo.gets === 0);
      a.reqs.length = 0;
      await a.page.goto(ORIGIN + '/garden?_4sa_nt=1');
      await a.page.waitForTimeout(300);
      ok(`review overlay ${tag}: a _4sa_nt=1 URL without the review marker loads nothing`, !a.reqs.some(u => /review\.js/.test(u)) && !(await ui(a.page)));
      await a.page.evaluate(() => new Promise(r => { const f = document.createElement('iframe'); f.name = '_4sa_nt'; f.title = 'Heatmap'; f.onload = r; f.src = '/garden?_4sa_review=1'; document.body.append(f); }));
      await a.page.waitForTimeout(400);
      const fr = a.page.frames().find(f => f.name() === '_4sa_nt');
      ok(`review overlay ${tag}: a frame named _4sa_nt never gets the overlay, even with the marker`, !!fr && !(await fr.evaluate(() => !!document.querySelector('[data-review-ui]'))) && !a.reqs.some(u => /review\.js/.test(u)));
      await a.ctx.close();
    }

    // ---- 3. Cookie and the page map marker: the overlay, kept in the tab; a fresh tab without the marker has none ----
    const s = stat(), R = s.rvo;
    const a = await site(w, h, s);
    const { page } = a;
    await ready(page);
    const st0 = await page.evaluate(() => ({ ss: sessionStorage.getItem('_4sa_review'), ls: localStorage.length }));
    ok(`review overlay ${tag}: signed in from the page map: review.js loads, the overlay shows Comments (2), the tab keeps the marker`,
      a.reqs.some(u => /\/admin\/files\/review\.js$/.test(u)) && (await toggleText(page)) === 'Comments (2)' && st0.ss === '1' && st0.ls === 0, JSON.stringify(st0));
    const iso = await inShadow(page, sr => { const t = sr.querySelector('.toggle'), cs = getComputedStyle(t); return { bg: cs.backgroundColor, font: cs.fontFamily, radius: cs.borderRadius }; });
    ok(`review overlay ${tag}: the site's CSS does not reach the overlay (its own button colour, font and radius)`, iso.bg !== 'rgb(122, 0, 64)' && !/Georgia/.test(iso.font) && iso.radius === '8px', JSON.stringify(iso));

    // ---- 11. Hostile text: the seeded comment's body, author, heading and file names are text ----
    await pinOf(page, 'h1').click();
    await page.locator('[data-rv-card="h1"]').waitFor();
    const card = await inShadow(page, sr => {
      const c = sr.querySelector('.pop');
      return { text: c.innerText, injected: c.querySelectorAll('.body *, .in *, .quote *, .chip *, .meta b *').length, alt: (c.querySelector('.thumb img') || {}).alt, chip: (c.querySelector('.chip') || {}).textContent,
        chipHref: (c.querySelector('.chip') || { getAttribute: () => '' }).getAttribute('href'), thumbHref: (c.querySelector('.thumb') || { getAttribute: () => '' }).getAttribute('href'),
        targets: [...c.querySelectorAll('.thumb, .chip')].map(x => `${x.target}|${x.rel}`).join(), del: !!c.querySelector('[data-rv-delete]'), res: !!c.querySelector('[data-rv-resolve]') };
    });
    const pwned = await page.evaluate(() => window.__pwned || 0);
    ok(`review overlay ${tag}: hostile comment text, author, heading and file names render as text`, card.injected === 0 && !pwned && card.text.includes(HOSTILE) && card.text.includes('<b>ro</b>') && card.text.includes('In: <i>Plant</i> & grow')
      && card.alt === '<i>shot</i>.png' && card.chip === 'PDF: brief <b>v2</b>.pdf', JSON.stringify(card));
    ok(`review overlay ${tag}: in the card an image is a thumbnail and a PDF a chip, each opening the route's file link in a new tab (never the row's own url)`,
      card.thumbHref === '/admin/api/review?file=fa1' && card.chipHref === '/admin/api/review?file=fa2' && card.targets === '_blank|noopener,_blank|noopener', JSON.stringify(card));
    ok(`review overlay ${tag}: the card has Resolve, and no Delete on someone else's comment (mine false)`, card.res && !card.del, JSON.stringify(card));
    await shot(page, `card-${w}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-review-ui]').shadowRoot.querySelector('[data-rv-card]'));
    ok(`review overlay ${tag}: Escape closes the card and focus goes back to its bubble`, await inShadow(page, sr => sr.activeElement && sr.activeElement.getAttribute('data-rv-pin')) === 'h1');

    // ---- 4. Pin on a heading ----
    await pickAt(page, '.tip h3');
    const draftShown = await inShadow(page, sr => ({ pin: !!sr.querySelector('.pin.draft'), focus: sr.activeElement && sr.activeElement.id }));
    await page.locator('.comp textarea').fill('Say how early.');
    await page.locator('.comp button[type=submit]').click();
    await waitWrites(page, R, 1);
    const pinPost = lastWrite(R, 'comment');
    const pa = pinPost && pinPost.body.anchor;
    const resolvesTo = pa && await page.evaluate(p => { const el = document.querySelector(p); return el ? el.textContent : null; }, pa.path);
    ok(`review overlay ${tag}: Add comment, then a click on a heading, opens the composer with a draft pin and the text box focused`, draftShown.pin && draftShown.focus === 'rv-body', JSON.stringify(draftShown));
    ok(`review overlay ${tag}: the comment POST carries a pin anchor: path to the heading, xPct and yPct in 0..1, its text and ctx`,
      !!pa && pa.type === 'pin' && resolvesTo === 'Water in the morning' && pa.xPct > 0 && pa.xPct < 1 && pa.yPct > 0 && pa.yPct < 1 && pa.text === 'Water in the morning'
      && pa.ctx.route === '/garden' && pa.ctx.url === ORIGIN + '/garden' && pinPost.body.page === '/garden' && pinPost.body.body === 'Say how early.' && pinPost.body.viewportWidth === w && !('attachments' in pinPost.body), JSON.stringify(pinPost));
    const newId = `n${R.seq}`;
    await page.locator(`[data-rv-card="${newId}"]`).waitFor();
    await page.waitForTimeout(100);
    const drawn = await page.evaluate(id => {
      const sr = document.querySelector('[data-review-ui]').shadowRoot, p = sr.querySelector(`[data-rv-pin="${id}"]`).getBoundingClientRect(), hd = document.querySelector('.tip h3').getBoundingClientRect();
      return { x: p.left + 8, y: p.top + 36, hd: { l: hd.left, r: hd.right, t: hd.top, b: hd.bottom } };
    }, newId);
    const at = { x: drawn.hd.l + pa.xPct * (drawn.hd.r - drawn.hd.l), y: drawn.hd.t + pa.yPct * (drawn.hd.b - drawn.hd.t) };
    ok(`review overlay ${tag}: the new bubble is drawn at the spot on the heading, and its card opens`,
      Math.abs(drawn.x - at.x) <= 1.5 && Math.abs(drawn.y - at.y) <= 1.5 && drawn.y >= drawn.hd.t - 1 && drawn.y <= drawn.hd.b + 1, JSON.stringify({ drawn, at }));
    ok(`review overlay ${tag}: Delete shows on the comment this person posted (mine true)`, await inShadow(page, (sr, id) => !!sr.querySelector(`[data-rv-card="${id}"] [data-rv-delete]`), newId));
    ok(`review overlay ${tag}: the count follows`, (await toggleText(page)) === 'Comments (3)');
    await page.keyboard.press('Escape');

    // ---- 5. Select text, comment: the card shows the quote ----
    await page.evaluate(() => { const t = document.querySelector('#sun').firstChild, r = document.createRange(), at = t.data.indexOf('six hours of sun'); r.setStart(t, at); r.setEnd(t, at + 'six hours of sun a day'.length); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
    await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
    await page.keyboard.press('c');
    await page.locator('.comp textarea').waitFor();
    const cq = await inShadow(page, sr => sr.querySelector('.comp .quote').textContent);
    await page.locator('.comp textarea').fill('Is six right for basil?');
    await page.locator('.comp textarea').press('Enter');
    await waitWrites(page, R, 2);
    const qPost = lastWrite(R, 'comment'), qa = qPost && qPost.body.anchor, qId = `n${R.seq}`;
    await page.locator(`[data-rv-card="${qId}"]`).waitFor();
    const qCard = await inShadow(page, (sr, id) => (sr.querySelector(`[data-rv-card="${id}"] .quote`) || {}).textContent, qId);
    ok(`review overlay ${tag}: with text selected, C opens the composer quoting it, Enter posts { type: 'text', quote, path, ctx }, and the card shows the quote`,
      cq === '"six hours of sun a day"' && !!qa && qa.type === 'text' && qa.quote === 'six hours of sun a day' && qa.path === '#sun' && qa.ctx.heading === 'Choosing a spot' && qCard === '"six hours of sun a day"', JSON.stringify({ cq, qa, qCard }));
    await page.keyboard.press('Escape');

    // ---- 6. Remove the pinned element and reload: listed under "Not found on this version", no bubble ----
    R.noTip = true;
    await page.reload();
    await ready(page);
    await page.waitForTimeout(200);
    await page.locator('.toggle').click();
    const nf = await inShadow(page, (sr, id) => {
      const m = sr.querySelector('.missing');
      return { shown: !m.hidden, title: m.querySelector('h3').textContent, ids: [...m.querySelectorAll('[data-rv-item]')].map(x => x.getAttribute('data-rv-item')).join(), pin: !!sr.querySelector(`[data-rv-pin="${id}"]`),
        listed: [...sr.querySelectorAll('.list:not(.missing .list) > [data-rv-item]')].map(x => x.getAttribute('data-rv-item')).join(), count: sr.querySelector('.toggle').textContent };
    }, newId);
    ok(`review overlay ${tag}: with the pinned element gone, the comment is listed under "Not found on this version" and has no bubble`,
      nf.shown && nf.title === 'Not found on this version' && nf.ids === newId && !nf.pin && !nf.listed.includes(newId) && nf.count === 'Comments (4)', JSON.stringify(nf));
    await shot(page, `panel-${w}`);
    // 12. axe on the open panel.
    const v1 = await axeRun(page);
    ok(`review overlay ${tag}: axe, light, the open panel: 0 violations`, v1.length === 0, v1.join('; '));
    if (w === 390) {
      const fit = await inShadow(page, () => {
        const out = []; const sr = document.querySelector('[data-review-ui]').shadowRoot;
        for (const el of sr.querySelectorAll('button, a')) { const r = el.getBoundingClientRect(); if (r.width && r.height && getComputedStyle(el).visibility !== 'hidden' && (r.width < 44 || r.height < 44)) out.push(`${el.className || el.tagName}:${Math.round(r.width)}x${Math.round(r.height)}`); }
        return { small: out, doc: document.documentElement.scrollWidth, vw: innerWidth, panel: sr.querySelector('.panel').getBoundingClientRect().width };
      });
      ok('review overlay at 390px: every button and link in the open panel is 44px or more, the panel fits, no sideways scroll', !fit.small.length && fit.doc <= fit.vw && fit.panel <= fit.vw, JSON.stringify(fit));
    }
    await page.locator('.head .btn.icon').click();
    R.noTip = false;
    await page.reload();
    await ready(page);
    ok(`review overlay ${tag}: back on this version, the comment has its bubble again`, await pinOf(page, newId).count() === 1);

    // ---- 7. Resolve and Delete ----
    await pinOf(page, newId).click();
    await page.locator(`[data-rv-card="${newId}"] [data-rv-resolve]`).click();
    await page.waitForFunction(id => !document.querySelector('[data-review-ui]').shadowRoot.querySelector(`[data-rv-pin="${id}"]`), newId);
    ok(`review overlay ${tag}: Resolve sends { id } to the route and the bubble is gone`, lastWrite(R, 'resolve').body.id === newId && (await toggleText(page)) === 'Comments (3)', writes(R).join());
    await pinOf(page, qId).click();
    await page.locator(`[data-rv-card="${qId}"] [data-rv-delete]`).click();
    await page.locator(`[data-rv-card="${qId}"] [data-rv-confirm]`).click();
    await page.waitForFunction(id => !document.querySelector('[data-review-ui]').shadowRoot.querySelector(`[data-rv-pin="${id}"]`), qId);
    ok(`review overlay ${tag}: Delete asks once, sends { id }, and the comment is gone`, lastWrite(R, 'delete').body.id === qId && (await toggleText(page)) === 'Comments (2)');

    // ---- 10. C, but not while typing ----
    await page.locator('#find').click();
    await page.keyboard.type('c');
    await page.locator('[contenteditable]').click();
    await page.keyboard.type('c');
    const typing = await inShadow(page, sr => ({ banner: !sr.querySelector('.banner').hidden, comp: !sr.querySelector('.comp').hidden }));
    const field = await page.evaluate(() => ({ find: document.querySelector('#find').value, notes: document.querySelector('[contenteditable]').textContent }));
    // A field in a closed shadow root (chat widgets often use one) hides itself from the event: C must still type there.
    await page.evaluate(() => {
      const x = document.createElement('div'); x.id = 'rv-closed'; document.body.append(x);
      const r = x.attachShadow({ mode: 'closed' }); r.innerHTML = '<textarea aria-label="Chat"></textarea>';
      window.__rvClosed = r; r.querySelector('textarea').focus();
    });
    await page.keyboard.type('cat');
    await page.waitForTimeout(50);
    const closed = await page.evaluate(() => ({ v: window.__rvClosed.querySelector('textarea').value, banner: !document.querySelector('[data-review-ui]').shadowRoot.querySelector('.banner').hidden }));
    await page.evaluate(() => { document.getElementById('rv-closed').remove(); delete window.__rvClosed; });
    await page.evaluate(() => { document.activeElement.blur(); getSelection().removeAllRanges(); });
    await page.keyboard.press('c');
    const picking = await until(page, () => inShadow(page, sr => !sr.querySelector('.banner').hidden), 2000);
    await clickAt(page, '#intro p');
    await page.locator('.comp textarea').waitFor();
    await page.locator('.comp textarea').type('c');
    const inComp = await inShadow(page, sr => ({ v: sr.querySelector('.comp textarea').value, banner: !sr.querySelector('.banner').hidden }));
    ok(`review overlay ${tag}: C starts a comment (pick a spot, then the composer), but not while typing in an input, a contenteditable, a field in a closed shadow root or the composer`,
      !typing.banner && !typing.comp && field.find === 'c' && field.notes.length === 'Jot ideas here.'.length + 1 && closed.v === 'cat' && !closed.banner && picking && inComp.v === 'c' && !inComp.banner, JSON.stringify({ typing, field, closed, picking, inComp }));

    // ---- 8. Attachments: a 7 MB png in 3 parts and a small pdf; a lost answer resumes on 409; a failed Post sends no file twice ----
    await page.locator('.comp textarea').fill('See the layout and the brief.');
    await page.locator('.comp input[type=file]').setInputFiles([files('layout.png', 'image/png', bigPng), files('brief.pdf', 'application/pdf', PDF)]);
    const tiles = await inShadow(page, sr => sr.querySelectorAll('.tile').length);
    R.loseName = 'layout.png';
    R.commentFail = [500];
    const before = R.writes.length;
    await page.locator('.comp button[type=submit]').click();
    await page.waitForFunction(() => { const e = document.querySelector('[data-review-ui]').shadowRoot.querySelector('.comp .err'); return e && !e.hidden; }, null, { timeout: 30000 });
    const up1 = { calls: R.uploadCalls.length, parts: R.parts.map(p => `${p.name}:${p.n}:${p.len}`) };
    const png = Object.values(R.uploads).find(U => U.filename === 'layout.png'), pdf = Object.values(R.uploads).find(U => U.filename === 'brief.pdf');
    ok(`review overlay ${tag}: picked files show as 2 tiles, then upload on Post: an upload call per file with its encoded name and size, and no body`,
      tiles === 2 && up1.calls === 2 && R.uploadCalls[0].filename === 'layout.png' && R.uploadCalls[0].size === 7_000_000 && R.uploadCalls[0].body === 0 && R.uploadCalls[1].filename === 'brief.pdf', JSON.stringify(R.uploadCalls));
    ok(`review overlay ${tag}: the png goes in 3 parts (n 0, 1, 2 of 3 MB, 3 MB, 1 MB) as application/octet-stream; the lost answer to part 1 is resent, the 409 resumes at 2`,
      up1.parts.join() === `layout.png:0:${PART},layout.png:1:${PART},layout.png:1:${PART},layout.png:2:1000000,brief.pdf:0:${PDF.length}` && png && png.complete && png.total === 7_000_000 && pdf && pdf.complete
      && R.parts.every(p => p.type === 'application/octet-stream'), up1.parts.join());
    const failMsg = await inShadow(page, sr => ({ err: sr.querySelector('.comp .err').textContent, v: sr.querySelector('.comp textarea').value }));
    ok(`review overlay ${tag}: a failed comment POST keeps the text and says so`, /not saved/.test(failMsg.err) && failMsg.v === 'See the layout and the brief.', JSON.stringify(failMsg));
    await page.locator('.comp button[type=submit]').click();
    await until(page, () => R.writes.length >= before + 2);
    const okPost = lastWrite(R, 'comment');
    ok(`review overlay ${tag}: Post again sends no file twice, and the comment POST carries both ids`,
      R.uploadCalls.length === 2 && R.parts.length === up1.parts.length && JSON.stringify(okPost.body.attachments) === JSON.stringify([png.id, pdf.id]), JSON.stringify({ calls: R.uploadCalls.length, att: okPost.body.attachments }));
    const fId = `n${R.seq}`;
    await page.locator(`[data-rv-card="${fId}"]`).waitFor();
    const th = await inShadow(page, (sr, id) => { const c = sr.querySelector(`[data-rv-card="${id}"]`); return { thumb: (c.querySelector('.thumb') || { getAttribute: () => '' }).getAttribute('href'), chip: (c.querySelector('.chip') || {}).textContent }; }, fId);
    ok(`review overlay ${tag}: in the thread the png is a thumbnail and the pdf a chip`, th.thumb === `/admin/api/review?file=${png.id}` && th.chip === 'PDF: brief.pdf', JSON.stringify(th));
    if (w === 1440) await shot(page, 'attachments-1440');
    await page.keyboard.press('Escape');

    // Paste and drop add files while the composer is open; a pdf whose bytes are not a pdf gets 415, a plain message and the draft is kept.
    await pickAt(page, '#intro p');
    await page.locator('.comp textarea').fill('Draft to keep.');
    await page.evaluate(b64 => {
      const sr = document.querySelector('[data-review-ui]').shadowRoot, bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      const dt = new DataTransfer(); dt.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
      sr.querySelector('.comp textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true, composed: true }));
      const dd = new DataTransfer(); dd.items.add(new File(['%PDF-1.4 x'], 'dropped.pdf', { type: 'application/pdf' }));
      document.querySelector('main').dispatchEvent(new DragEvent('drop', { dataTransfer: dd, bubbles: true, cancelable: true }));
    }, PNG1.toString('base64'));
    const pd = await inShadow(page, sr => [...sr.querySelectorAll('.tile')].map(t => t.querySelector('.rm').getAttribute('aria-label')).join());
    ok(`review overlay ${tag}: pasting and dropping add files to the composer`, pd === 'Remove pasted.png,Remove dropped.pdf', pd);
    await page.locator('.comp input[type=file]').setInputFiles([files('fake.pdf', 'application/pdf', Buffer.from('MZ not a pdf at all'))]);
    const wBefore = R.writes.length;
    await page.locator('.comp button[type=submit]').click();
    await page.waitForFunction(() => /fake\.pdf/.test(document.querySelector('[data-review-ui]').shadowRoot.querySelector('.comp .err').textContent), null, { timeout: 15000 });
    const f415 = await inShadow(page, sr => ({ err: sr.querySelector('.comp .err').textContent, v: sr.querySelector('.comp textarea').value, bad: sr.querySelectorAll('.tile.bad').length }));
    ok(`review overlay ${tag}: a 415 names the file in plain words, marks its tile, keeps the draft and posts nothing`,
      f415.err === 'fake.pdf is not a real photo or PDF. Remove it and press Post again.' && f415.v === 'Draft to keep.' && f415.bad === 1 && R.writes.length === wBefore, JSON.stringify(f415));
    // 429 on Post.
    await page.locator('.tile.bad .rm').click();
    R.commentFail = [429];
    await page.locator('.comp button[type=submit]').click();
    await page.waitForFunction(() => /Too many/.test(document.querySelector('[data-review-ui]').shadowRoot.querySelector('.comp .err').textContent));
    ok(`review overlay ${tag}: a 429 says "Too many changes in a minute. Try again shortly."`, (await inShadow(page, sr => sr.querySelector('.comp .err').textContent)) === 'Too many changes in a minute. Try again shortly.');
    await page.locator('.comp button').filter({ hasText: 'Cancel' }).click();

    // ---- 12. axe on the open card (with attachments), and keyboard focus is visible ----
    await pinOf(page, fId).click();
    await page.locator(`[data-rv-card="${fId}"]`).waitFor();
    const v2 = await axeRun(page);
    ok(`review overlay ${tag}: axe, light, the open card: 0 violations`, v2.length === 0, v2.join('; '));
    await page.keyboard.press('Tab');
    const ring = await inShadow(page, sr => { const a = sr.activeElement, cs = a && getComputedStyle(a); return cs ? `${cs.outlineStyle} ${cs.outlineWidth}` : 'none'; });
    ok(`review overlay ${tag}: keyboard focus in the card is visible`, /^solid [2-9]/.test(ring), ring);
    await page.keyboard.press('Escape');

    // The read on focus, and quiet when the route fails.
    const g0 = R.gets;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    ok(`review overlay ${tag}: a focus on the window reads the comments again`, await until(page, () => R.gets === g0 + 1));
    R.down = true;
    await page.reload();
    await page.waitForFunction(() => { const h = document.querySelector('[data-review-ui]'); return h && h.shadowRoot.querySelector('.toggle'); });
    await page.waitForTimeout(400);
    await page.locator('.toggle').click();
    const down = await inShadow(page, sr => ({ t: sr.querySelector('.toggle').textContent, s: sr.querySelector('.status').textContent, pins: sr.querySelectorAll('.pin').length }));
    ok(`review overlay ${tag}: with the route failing the overlay says so quietly in its panel and draws nothing`, down.t === 'Comments' && /could not be loaded/.test(down.s) && down.pins === 0, JSON.stringify(down));
    R.down = false;
    await page.locator('.head .btn.icon').click();

    // ---- 3 (continued). Follow an internal link: still there ----
    await page.locator('nav a', { hasText: 'Tools' }).click();
    await page.waitForURL(/\/garden\/tools$/);
    await ready(page);
    ok(`review overlay ${tag}: after following an internal link in that tab, the overlay is still there`, (await toggleText(page)) === 'Comments (0)');

    // ---- 9. The session ends: a 401 on Post ----
    await pickAt(page, 'h1');
    await page.locator('.comp textarea').fill('Keep this text.');
    R.commentFail = [401];
    await page.locator('.comp button[type=submit]').click();
    await page.waitForFunction(() => /Your sign-in ended/.test(document.querySelector('[data-review-ui]').shadowRoot.querySelector('.comp .err').textContent));
    const ended = await inShadow(page, sr => { const e = sr.querySelector('.comp .err'), a = e.querySelector('a'); return { t: e.textContent, href: a && a.getAttribute('href'), target: a && a.target, v: sr.querySelector('.comp textarea').value, cookie: document.cookie }; });
    const jar = (await a.ctx.cookies(ORIGIN)).filter(c => c.name === 'a_review');
    ok(`review overlay ${tag}: a 401 says "Your sign-in ended. Sign in again at /admin." with a link to /admin/, keeps the text, and clears a_review`,
      ended.t === 'Your sign-in ended. Sign in again at /admin.' && ended.href === '/admin/' && ended.target === '_blank' && ended.v === 'Keep this text.' && !/a_review/.test(ended.cookie) && !jar.length, JSON.stringify({ ended, jar }));
    await shot(page, `signed-out-${w}`);
    await a.ctx.close();

    // A fresh tab with the cookie and no marker shows nothing.
    {
      const f = await site(w, h, stat(), { url: '/garden/tools' });
      await f.page.waitForTimeout(400);
      ok(`review overlay ${tag}: a fresh tab with the cookie and no marker has no overlay`, !(await ui(f.page)) && !f.reqs.some(u => /review\.js/.test(u)));
      await f.ctx.close();
    }
  }

  // ---- Dark: the panel and the card, axe and a screenshot ----
  {
    const s = stat();
    const { ctx, page } = await site(1440, 900, s, { scheme: 'dark' });
    await ready(page);
    await page.locator('.toggle').click();
    await pinOf(page, 'q1').click();
    await page.locator('[data-rv-card="q1"]').waitFor();
    const dk = await inShadow(page, sr => ({ bg: getComputedStyle(sr.querySelector('.panel')).backgroundColor, fg: getComputedStyle(sr.querySelector('.panel')).color }));
    ok('review overlay dark: the panel and card follow prefers-color-scheme', dk.bg === 'rgb(30, 30, 32)' && dk.fg === 'rgb(242, 242, 242)', JSON.stringify(dk));
    const v = await axeRun(page);
    ok('review overlay dark: axe, the open panel and card: 0 violations', v.length === 0, v.join('; '));
    await shot(page, 'dark-1440');
    await ctx.close();
  }

  // ---- What changed, from Preview: marks, the Was: tip, the removed chip, the switch, a note on the whole page ----
  {
    // The bullets are what the server's own tokenizer reads from the same page, so a mark that lands proves the two agree.
    const served = blocksOf(hostHtml({ long: true })) || [];
    const has = b => served.some(x => x.what === b.what && (x.text === b.text || (b.text.length === TEXT_MAX && x.text.startsWith(b.text))));
    ok('review overlay changes: every bullet the check marks is a block the server reads from the host page (entity, no-break space, em, br, curly quotes as entities, both images, nested blocks), and the unmarked ones are not',
      MARKS.every(([b]) => has(b)) && !UNMARKED.some(has), JSON.stringify(MARKS.filter(([b]) => !has(b)).map(([b]) => b.text.slice(0, 60))));
    const more = served.filter(x => x.what === 'link' && x.text === 'Learn more').length;
    ok('review overlay changes: the server reads four identical "Learn more" links on the host page, so nth 3 is the fourth', more === 4, String(more));

    const CHG = '/garden?_4sa_review=1&_4sa_changes=1';
    const marked = page => page.evaluate(() => document.querySelectorAll('._4sa-rv-changed').length);
    const markedIs = (page, sels) => page.evaluate(list => {
      const got = [...document.querySelectorAll('._4sa-rv-changed')];
      return { n: got.length, want: list.length, same: list.every(sel => { const el = document.querySelector(sel); return !!el && got.includes(el); }),
        styles: document.head.querySelectorAll('style[data-review-ui]').length };
    }, sels);
    const boxes = page => page.evaluate(sels => sels.map(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return [r.left + scrollX, r.top + scrollY, r.width, r.height].map(v => Math.round(v * 100) / 100).join(); }), MARKS.map(m => m[1]));
    const changeState = () => { const s = stat(); s.rvo.changes = changesOf(); s.rvo.long = true; s.rvo.comments['/garden'].push(PAGE_NOTE); return s; };
    const waitMarks = page => until(page, async () => (await marked(page)) >= MARKS.length);
    const tipOf = page => inShadow(page, sr => { const t = sr.querySelector('.was'); return t ? { shown: !t.hidden && t.getBoundingClientRect().height > 0, text: t.textContent, kids: t.children.length, box: t.getBoundingClientRect().toJSON() } : null; });

    for (const [w, h, scheme] of [[1440, 900, 'light'], [390, 844, 'light'], [1440, 900, 'dark']]) {
      const tag = `changes at ${w}px ${scheme}`;
      // Before: the same page and width, opened without the flag.
      const s0 = changeState();
      const b0 = await site(w, h, s0, { scheme });
      await ready(b0.page);
      await b0.page.waitForTimeout(300);
      const before = await boxes(b0.page);
      const paint = page => page.evaluate(sels => sels.map(sel => { const c = getComputedStyle(document.querySelector(sel)); return { bg: c.backgroundColor, color: c.color, shadow: c.boxShadow }; }), ['section[data-part="supplies"] h2', FILLED]);
      const paintBefore = await paint(b0.page);
      if (w === 1440 && scheme === 'light') {
        const none = await b0.page.evaluate(() => ({ marks: document.querySelectorAll('._4sa-rv-changed').length, style: document.querySelectorAll('style[data-review-ui]').length }));
        const ui0 = await inShadow(b0.page, sr => ({ chip: !!sr.querySelector('.rmchip:not([hidden])'), sw: !!sr.querySelector('[role="switch"]:not([hidden])') }));
        ok('review overlay changes: without _4sa_changes=1 there is no action=changes request, no mark, no mark style, no chip and no switch',
          s0.rvo.changeGets.length === 0 && !b0.reqs.some(u => /action=changes/.test(u)) && none.marks === 0 && none.style === 0 && !ui0.chip && !ui0.sw, JSON.stringify({ gets: s0.rvo.changeGets, none, ui0 }));
      }
      await b0.ctx.close();

      const s = changeState(), R = s.rvo;
      const a = await site(w, h, s, { url: CHG, scheme });
      const { page } = a;
      await ready(page);
      await waitMarks(page);
      await page.waitForTimeout(200);
      const m = await markedIs(page, MARKS.map(x => x[1]));
      ok(`review overlay ${tag}: with _4sa_changes=1 the overlay asks for /garden's changes once, and marks the named blocks: the entity, the no-break space, em, br, curly quotes, both images, a list item and the block inside it, a nav link, the fourth "Learn more", a filled button, and a cut long paragraph`,
        R.changeGets.join() === '/garden' && m.same && m.n === m.want && m.styles === 1, JSON.stringify({ gets: R.changeGets, m }));
      ok(`review overlay ${tag}: a bullet not on the page and a link inside a paragraph mark nothing, and nothing breaks`,
        m.n === MARKS.length && !(await page.evaluate(() => document.querySelector('section[data-part="supplies"] p:nth-of-type(3)').matches('._4sa-rv-changed, ._4sa-rv-changed *'))));
      const after = await boxes(page);
      ok(`review overlay ${tag}: every marked block keeps the box it had before the marks`, JSON.stringify(after) === JSON.stringify(before), JSON.stringify({ before, after }));
      const lm = await page.evaluate(sel => [...document.querySelectorAll('.more a')].map(a => (a.matches(sel) ? 'want:' : '') + (a.classList.contains('_4sa-rv-changed') ? 'marked' : '-')), FOURTH);
      ok(`review overlay ${tag}: of four identical "Learn more" links, the bullet with nth 3 marks the fourth, not the first`, lm.join() === '-,-,-,want:marked', lm.join());
      const cs = await page.evaluate(() => { const c = getComputedStyle(document.querySelector('section[data-part="supplies"] h2')); return { o: `${c.outlineStyle} ${c.outlineWidth} ${c.outlineOffset}`, shadow: c.boxShadow }; });
      const paintAfter = await paint(page);
      ok(`review overlay ${tag}: a mark is a 2px solid outline 3px out and an inset tint, and never sets a background colour`,
        cs.o === 'solid 2px 3px' && /inset/.test(cs.shadow) && paintAfter.every((x, i) => x.bg === paintBefore[i].bg && x.color === paintBefore[i].color),
        JSON.stringify({ cs, paintBefore, paintAfter }));
      ok(`review overlay ${tag}: the marked filled button keeps its own fill and text colour`, paintAfter[1].bg === paintBefore[1].bg && paintAfter[1].bg !== 'rgba(0, 0, 0, 0)' && /inset/.test(paintAfter[1].shadow),
        JSON.stringify(paintAfter[1]));
      if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: globalThis.__rvAxe });
      const fc = await page.evaluate(async sel => { const r = await axe.run(document.querySelector(sel), { runOnly: { type: 'rule', values: ['color-contrast'] } }); return { pass: r.passes.length, fail: r.violations.length, unsure: r.incomplete.map(x => x.nodes.map(n => n.any.map(a => a.message).join(' ')).join(' ')) }; }, FILLED);
      ok(`review overlay ${tag}: the marked filled button's text passes axe color-contrast`, fc.pass === 1 && fc.fail === 0 && fc.unsure.length === 0, JSON.stringify(fc));

      // The Was: tip, on hover (and on a tap at phone width), as text.
      await page.locator('section[data-part="supplies"] h2').evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.hover('section[data-part="supplies"] h2');
      await until(page, async () => { const t = await tipOf(page); return t && t.shown; });
      const tip = await tipOf(page);
      const hb = await page.evaluate(() => document.querySelector('section[data-part="supplies"] h2').getBoundingClientRect().toJSON());
      ok(`review overlay ${tag}: hovering the changed heading shows "Was: <old wording>" just below it, as text`,
        !!tip && tip.shown && tip.text === 'Was: ' + WAS_HOSTILE && tip.kids === 0 && !(await page.evaluate(() => window.__pwned)) && tip.box.top > hb.bottom && tip.box.top - hb.bottom < 20 && tip.box.left < hb.right,
        JSON.stringify({ tip, hb }));
      if (w === 1440 && scheme === 'light') await shot(page, 'changes-tip-1440');
      // Near the bottom of the screen it goes above instead (at 1440, where nothing of the overlay sits under the heading).
      if (w === 1440) {
        await page.evaluate(() => { const r = document.querySelector('section[data-part="supplies"] h2').getBoundingClientRect(); scrollBy(0, r.bottom - innerHeight + 4); });
        await page.mouse.move(1, 1);
        await page.hover('section[data-part="supplies"] h2');
        const low = await tipOf(page);
        const lb = await page.evaluate(() => document.querySelector('section[data-part="supplies"] h2').getBoundingClientRect().toJSON());
        ok(`review overlay ${tag}: with the heading at the bottom of the screen the tip sits just above it`, !!low && low.shown && low.box.bottom < lb.top && lb.top - low.box.bottom < 20, JSON.stringify({ low, lb }));
      }
      await page.hover('#water');
      await page.waitForTimeout(100);
      const addedTip = await tipOf(page);
      ok(`review overlay ${tag}: an added block has no Was: tip`, !addedTip || !addedTip.shown, JSON.stringify(addedTip));
      if (w === 390) {
        await page.locator('#kit').scrollIntoViewIfNeeded();
        await page.locator('#kit').dispatchEvent('pointerover', { pointerType: 'touch', bubbles: true });
        await page.locator('#kit').dispatchEvent('pointerout', { pointerType: 'touch', bubbles: true });
        const tapped = await tipOf(page);
        await page.locator('#water').dispatchEvent('pointerover', { pointerType: 'touch', bubbles: true });
        const away = await tipOf(page);
        ok(`review overlay ${tag}: a tap on a changed paragraph shows its Was: tip and keeps it after the finger lifts; a tap elsewhere hides it`,
          tapped && tapped.shown && tapped.text === 'Was: A trowel and gloves.' && away && !away.shown, JSON.stringify({ tapped, away }));
      }

      // The removed chip and its list, as text.
      const chip = page.locator('.rmchip');
      const chipText = await chip.textContent();
      await chip.click();
      await page.locator('[data-rv-removed] li').first().waitFor();
      const rl = await inShadow(page, sr => { const l = sr.querySelector('[data-rv-removed]'); return { shown: !l.hidden, items: [...l.querySelectorAll('li')].map(x => x.textContent), kids: l.querySelectorAll('li *').length, exp: sr.querySelector('.rmchip').getAttribute('aria-expanded') }; });
      ok(`review overlay ${tag}: the chip says "2 removed" and opens both removed items as text`,
        chipText === '2 removed' && rl.shown && rl.exp === 'true' && JSON.stringify(rl.items) === JSON.stringify(['Removed button: "See the old planner"', `Removed paragraph: "${RM_HOSTILE}"`]) && rl.kids === 0 && !(await page.evaluate(() => window.__pwned)),
        JSON.stringify({ chipText, rl }));
      // At 390 the chip and the switch are big enough to tap and clear of the Comments button.
      const fit = await inShadow(page, sr => {
        const r = el => el.getBoundingClientRect(), t = r(sr.querySelector('.toggle'));
        const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        return [sr.querySelector('.rmchip'), sr.querySelector('[role="switch"]')].map(el => { const b = r(el); return { w: Math.round(b.width), h: Math.round(b.height), clear: !meet(b, t), inside: b.left >= 0 && b.right <= innerWidth }; });
      });
      ok(`review overlay ${tag}: the chip and the switch are at least 24px, inside the screen and clear of the Comments button`, fit.every(f => f.w >= 24 && f.h >= 24 && f.clear && f.inside), JSON.stringify(fit));
      if (w === 390) {
        await page.setViewportSize({ width: 320, height: h });
        const fit320 = await inShadow(page, sr => {
          const r = el => el.getBoundingClientRect(), t = r(sr.querySelector('.toggle'));
          const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
          return { items: [sr.querySelector('.rmchip'), sr.querySelector('[role="switch"]'), sr.querySelector('[data-rv-removed]')].map(el => { const b = r(el); return { clear: !meet(b, t), inside: b.left >= 0 && b.right <= innerWidth }; }), doc: document.documentElement.scrollWidth, vw: innerWidth };
        });
        ok('review overlay changes at 320px: the chip, the switch and the removed list stay on screen and clear of the Comments button', fit320.items.every(f => f.clear && f.inside), JSON.stringify(fit320));
        await page.setViewportSize({ width: w, height: h });
      }
      const va = await axeRun(page);
      ok(`review overlay ${tag}: axe with the marks, the chip and its list open: 0 violations`, va.length === 0, va.join('; '));
      await shot(page, `changes-${w}-${scheme}`);
      await page.keyboard.press('Escape');
      ok(`review overlay ${tag}: Escape closes the removed list and focus goes back to the chip`,
        await inShadow(page, sr => sr.querySelector('[data-rv-removed]').hidden && sr.activeElement === sr.querySelector('.rmchip')));

      // The switch: off takes the marks' style away, on brings it back.
      const sw = page.locator('[role="switch"]');
      const sw0 = { name: await sw.getAttribute('aria-checked'), text: await sw.textContent() };
      await sw.click();
      const off = await page.evaluate(() => getComputedStyle(document.querySelector('section[data-part="supplies"] h2')).outlineStyle);
      await page.hover('section[data-part="supplies"] h2');
      await page.waitForTimeout(100);
      const offTip = await tipOf(page);
      const swOff = await sw.getAttribute('aria-checked');
      await sw.click();
      const on = await page.evaluate(() => getComputedStyle(document.querySelector('section[data-part="supplies"] h2')).outlineStyle);
      ok(`review overlay ${tag}: "Show changes" starts on; off takes the outline away (no tip either), on brings it back`,
        sw0.name === 'true' && /Show changes/.test(sw0.text) && off === 'none' && swOff === 'false' && (!offTip || !offTip.shown) && on === 'solid' && (await sw.getAttribute('aria-checked')) === 'true',
        JSON.stringify({ sw0, off, swOff, offTip, on }));

      // A note on the whole page: at the top of the list, never under "Not found on this version", no bubble.
      await page.mouse.move(1, 1);
      await page.locator('.toggle').click();
      const pn = await inShadow(page, sr => ({
        first: (sr.querySelector('.list:not(.missing .list) > [data-rv-item]') || { getAttribute: () => null }).getAttribute('data-rv-item'),
        firstText: (sr.querySelector('.list:not(.missing .list) > [data-rv-item]') || {}).textContent || '',
        missing: [...sr.querySelectorAll('.missing [data-rv-item]')].map(x => x.getAttribute('data-rv-item')),
        missingShown: !sr.querySelector('.missing').hidden, pin: !!sr.querySelector('[data-rv-pin="pg1"]'), count: sr.querySelector('.toggle').textContent }));
      ok(`review overlay ${tag}: a comment anchored to the page is listed first as a note on the page, not under "Not found on this version", with no bubble`,
        pn.first === 'pg1' && pn.firstText.includes('Tighten the intro before this ships.') && !pn.missing.includes('pg1') && !pn.missingShown && !pn.pin && pn.count === 'Comments (3)', JSON.stringify(pn));
      const vp = await axeRun(page);
      ok(`review overlay ${tag}: axe with the panel open over the marks: 0 violations`, vp.length === 0, vp.join('; '));
      if (w === 1440 && scheme === 'light') await shot(page, 'changes-panel-1440');
      // The changes are read once: a focus reads the comments again, not the changes.
      const g0 = R.gets;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await until(page, () => R.gets > g0);
      ok(`review overlay ${tag}: the changes are read once on load, not again on focus`, R.changeGets.length === 1, R.changeGets.join());
      await a.ctx.close();
    }
  }

  // ---- The 30 second read ----
  {
    const s = stat();
    const { ctx, page } = await site(1440, 900, s, { clock: true });
    await ready(page);
    const g0 = s.rvo.gets;
    await page.clock.runFor(30_500);
    ok('review overlay: the comments are read again every 30 seconds', await until(page, () => s.rvo.gets === g0 + 1), `${g0} then ${s.rvo.gets}`);
    await ctx.close();
  }

  // ---- The page map's link: marker and no-track flag, on the dashboard's own host when it is the site's domain ----
  {
    const linkOf = async answerX => {
      const s = { signedIn: true, pageMap: true, pmAnswer: answerX };
      const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/page-map' });
      await page.waitForSelector('.pm-card');
      await page.locator('.pm-card[data-pm-card="/services"]').click();
      await page.waitForSelector('.fx-host.fx-open a.pm-open');
      const l = await page.evaluate(() => { const a = document.querySelector('.fx-host a.pm-open'); return { href: a.getAttribute('href'), text: a.textContent, target: a.target, rel: a.rel }; });
      await ctx.close();
      return l;
    };
    const other = await linkOf(mapFull());
    ok('review overlay: the page map links to the page with _4sa_review=1 and _4sa_nt=1, "Open the page to comment", in a new tab',
      other.href === 'https://sample.test/services?_4sa_review=1&_4sa_nt=1' && other.text === 'Open the page to comment' && other.target === '_blank' && other.rel === 'noopener', JSON.stringify(other));
    const own = await linkOf({ ...mapFull(), site: { domain: 'www.127.0.0.1', ok: true, message: null } });
    ok('review overlay: served from the site\'s own domain (www or not), the link stays on this origin, where the a_review cookie lives',
      own.href === `${ORIGIN}/services?_4sa_review=1&_4sa_nt=1`, JSON.stringify(own));
  }
  ok('review overlay: no page or console errors through all of it', errors.length === 0, errors.slice(0, 3).join(' | '));
}
