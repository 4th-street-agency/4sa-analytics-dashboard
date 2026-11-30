// Workstream 3 check: Content > Keywords. Locked without Monid; Refresh names its lookup count and spends nothing until
// confirmed; Research; Remove and put back; a refused lookup and a failed read say so; the targets table fits at 390 and 320;
// axe in light and dark. Served by this file's mock() only while the test's state has `kw`.
import path from 'node:path';
import { competitorsAnswer, keywordCard, keywordsAnswer } from '../fixtures/keywords.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const URL_KW = '#/content/keywords';

const CARD_404 = 'That keyword is not a target. Reload the page.';
const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function mock(ep, req, url, s, answer) {
  const cp = s.cp;
  if (cp && ep === 'content/suggestions') {
    // Workstream 2 builds this endpoint; here it only records what the competitor sheet sends.
    let b = null; try { b = req.postDataJSON(); } catch (err) { /* no body */ }
    (cp.suggestions = cp.suggestions || []).push({ method: req.method(), body: b });
    return cp.suggestStatus ? answer(cp.suggestStatus, { ok: false, message: 'Not built yet.' }) : answer(201, { ok: true, suggestion: { id: 1 } });
  }
  if (cp && ep === 'content/competitors') {
    const m = req.method();
    if (m === 'GET') { cp.gets = (cp.gets || 0) + 1; return cp.status ? answer(cp.status, { ok: false, message: 'Not available.' }) : answer(200, cp.data); }
    let body = null; try { body = req.postDataJSON(); } catch (err) { /* no body */ }
    (cp.writes = cp.writes || []).push({ method: m, query: url.search, body });
    const action = url.searchParams.get('action');
    if (m === 'POST' && !action) {
      const domain = String(body.domain).trim().toLowerCase(), name = String(body.name || '').trim() || domain.replace(/\.[a-z.]+$/, '');
      const added = { domain, name, aliases: String(body.aliases || '').split(',').map(x => x.trim()).filter(Boolean), addedBy: 'owner@sample.test', addedAt: new Date().toISOString(), answers: 0, aiNamed: 0, aiCited: 0,
        aiNamedShare: null, aiCitedShare: null, organicKeywords: null, organicTraffic: null, snapshotAt: null, authority: null, gaps: [] };
      cp.data = { ...cp.data, competitors: [...cp.data.competitors, added], suggested: cp.data.suggested.filter(x => x.domain !== domain) };
      return answer(201, { ok: true, competitor: added });
    }
    if (m === 'POST' && action === 'refresh') return answer(200, { ok: true, results: [{ domain: 'rival.example', ok: true, keywords: 200, error: null }, ...(cp.refreshError ? [{ domain: 'fresh.example', ok: false, keywords: 0, error: cp.refreshError }] : [])], calls: 2, capped: false, skipped: 0 });
    if (m === 'POST' && action === 'authority') return answer(200, { ok: true, calls: 3, rows: [{ domain: 'sample.test', rank: 35 }, { domain: 'rival.example', rank: 52 }] });
    if (m === 'DELETE') { cp.data = { ...cp.data, competitors: cp.data.competitors.filter(x => x.domain !== url.searchParams.get('domain')) }; return answer(200, { ok: true }); }
    return answer(400, { ok: false, message: 'Not a competitors request.' });
  }
  const k = s.kw, m = req.method();
  // One keyword's card. The round 2 pages read the list from their own mock, and their card from here.
  if (ep === 'content/keywords' && m === 'GET' && url.searchParams.get('keyword') !== null && (k || s.u2)) {
    const kw = url.searchParams.get('keyword'), o = k || {};
    if (o.wait && o.wait[kw]) await sleep(o.wait[kw]);
    (s.cardGets = s.cardGets || []).push(kw);
    return o.cardStatus ? answer(o.cardStatus, { ok: false, message: o.cardStatus === 404 ? CARD_404 : 'Not available.' }) : answer(200, keywordCard(kw));
  }
  if (!k || ep !== 'content/keywords') return undefined;
  if (m === 'GET') { k.gets = (k.gets || 0) + 1; return k.status ? answer(k.status, { ok: false, message: 'Not available.' }) : answer(200, k.data); }
  let body = null; try { body = req.postDataJSON(); } catch (err) { /* no body */ }
  (k.writes = k.writes || []).push({ method: m, query: url.search, body });
  const action = url.searchParams.get('action');
  if (m === 'POST' && action === 'refresh') return answer(200, { ok: true, added: 4, updated: 265, calls: 3, error: k.refreshError || null, capped: false, message: null });
  if (m === 'POST' && action === 'research') return answer(200, { ok: true, ideas: [{ keyword: 'a', action: 'write' }, { keyword: 'b', action: 'write' }], calls: 1, capped: false });
  if (m === 'PUT') {
    // Remove and Put back, as core/server/keywords.ts answers: the keys changed, and 404 when none was.
    if (k.putStatus) return answer(k.putStatus, { ok: false, message: 'That keyword is not in this site\'s search data. Reload the page.' });
    const keys = (body && body.keywords) || [], all = keywordsAnswer('live').targets;
    const rejected = body.status === 'rejected' ? [...k.data.rejected, ...keys].sort() : k.data.rejected.filter(r => !keys.includes(r));
    const targets = [...k.data.targets.filter(t => !rejected.includes(t.keyword)), ...(body.status === 'open' ? all.filter(t => keys.includes(t.keyword)) : [])];
    k.data = { ...k.data, rejected, targets };
    return answer(200, { ok: true, keywords: keys, status: body.status });
  }
  return answer(400, { ok: false, message: 'Not a keywords request.' });
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
  const fit = page => page.evaluate(() => {
    const els = [...document.querySelectorAll('#content button, #content a[href], #content input')].filter(e => e.getClientRects().length);
    return { doc: document.documentElement.scrollWidth, vw: innerWidth, minH: Math.round(Math.min(...els.map(e => e.getBoundingClientRect().height))), n: els.length };
  });
  const state = (kind, extra = {}) => ({ signedIn: true, kw: { data: keywordsAnswer(kind), writes: [], ...extra } });
  const wait = page => page.waitForSelector('.pg-kw');

  // Wording: no provider name and no agent product name in any answer these two pages can draw, in calls or in dollars.
  {
    const { ctx, page } = await open(1440, 900, state('live'), { url: BASE + URL_KW });
    await wait(page);
    const via = [{}, { via: 'direct' }, { via: 'monid', month: 0.42, monthCap: 5 }];
    const xs = { keywords: ['locked', 'fresh', 'nodata', 'live', 'removed', 'login', 'capped'].map(keywordsAnswer), competitors: ['locked', 'empty', 'noanswers', 'fresh', 'live', 'login'].map(competitorsAnswer) };
    const found = await page.evaluate(([all, spends]) => Object.entries(all).flatMap(([pg, list]) => list.flatMap(x => spends.flatMap(sp => Proto.pages.content.pages[pg]({ c: Proto.c, x: { ...x, spend: { ...x.spend, ...sp } } }).match(/.{0,60}(dataforseo|firecrawl|claude).{0,30}/gi) || []))), [xs, via]);
    ok('keywords: no Keywords or Competitors page names DataForSEO, Firecrawl or Claude', found.length === 0, found.slice(0, 4).join(' | '));
    await ctx.close();
  }

  // Locked: no key set.
  {
    const s = state('locked');
    const { ctx, page } = await open(1440, 900, s, { url: BASE + URL_KW });
    await wait(page);
    const t = await page.locator('#content').innerText();
    ok('keywords: without Monid the page is locked and names MONID_API_KEY, the only setting', (t.match(/[A-Z]+_[A-Z_]+/g) || []).join() === 'MONID_API_KEY' && /Turn on keyword research/.test(t), t.slice(0, 160));
    ok('keywords: locked offers no Refresh or Research, and shows no period control or freshness line', await page.getByRole('button', { name: 'Refresh targets' }).count() === 0
      && await page.getByRole('button', { name: 'Research a keyword' }).count() === 0 && await page.locator('#period').isHidden() && await page.locator('#fresh').isHidden());
    ok('keywords: the page does not read the period data', !s.hits.some(h => / data[?]/.test(h)), s.hits.join(' | '));
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('keywords: axe on the locked page, light: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
  }

  // Live: tiles, table, Refresh with its cost, Research, Reject.
  {
    const s = { ...state('live'), r2: 'one' };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + URL_KW });
    await wait(page);
    const t = await page.locator('#content').innerText();
    ok('keywords: tiles show pages to write, pages to improve, lookups used of the limit and the last refresh',
      /Pages to write\s*3/.test(t) && /Pages to improve\s*2/.test(t) && /Keyword lookups\s*12\s*of 200 this month/.test(t) && /Last refreshed\s*Oct/.test(t), t.slice(0, 260));
    const rows = await page.locator('table.tbl tbody tr').count();
    ok('keywords: the table lists every target with Write or Improve, the page for an improve, and No data for a missing volume',
      rows === 5 && /Improve/.test(t) && /Write/.test(t) && /\/pricing/.test(t) && /No data/.test(t), `${rows} rows`);
    ok('keywords: the topic card is replaced by a link to the Keyword map', !/Topic map/.test(t) && await page.locator('a[data-go="content/map"]').count() >= 1, t.slice(0, 140));
    ok('keywords: a removed keyword is listed under Removed with Put back, and nothing says Reject', await page.getByRole('button', { name: 'Put back sample service reviews' }).count() === 1
      && /\nRemoved\s*1\n/.test(t) && !/reject/i.test(await page.evaluate(() => { const r = document.querySelector('#content'); return r.innerText + [...r.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label')).join(' '); })), t.slice(-400));
    ok('keywords: with no operator queries there is no line about them', !/search operator/.test(t));
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, 'keywords-1440.png'), fullPage: true });
    await page.addScriptTag({ content: AXE });
    let v = await axeRun(page);
    ok('keywords: axe on the live page, light: 0 violations', v.length === 0, v.join('; '));

    // Refresh: names the lookups, Cancel spends nothing, confirm sends one POST.
    await page.getByRole('button', { name: 'Refresh targets' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    const dlg = await page.locator('.fx').innerText();
    ok('keywords: the Refresh confirm names 3 keyword lookups, the monthly figures, and the button says up to 3 lookups',
      /up to 3 keyword lookups/.test(dlg) && /200 a month \(12 used so far\)/.test(dlg) && (await page.locator('.fx [data-save]').innerText()) === 'Refresh, up to 3 lookups', dlg);
    await page.screenshot({ path: path.join(OUT, 'keywords-refresh-confirm-1440.png') });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    ok('keywords: Escape closes the confirm and nothing is sent', !s.kw.writes.length, JSON.stringify(s.kw.writes));
    await page.getByRole('button', { name: 'Refresh targets' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    await page.locator('.fx [data-save]').click();
    await page.waitForFunction(() => /Refreshed with 3 keyword lookups/.test(document.querySelector('.pg-kw-status')?.textContent || ''));
    ok('keywords: confirming sends one refresh and the page says what it used and found',
      s.kw.writes.length === 1 && s.kw.writes[0].method === 'POST' && /action=refresh/.test(s.kw.writes[0].query) && /4 new targets, 265 updated\./.test(await page.locator('.pg-kw-status').innerText()), JSON.stringify(s.kw.writes));
    ok('keywords: after a write the page reads again', s.kw.gets >= 2, `${s.kw.gets} reads`);

    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    // Research.
    await page.getByRole('button', { name: 'Research a keyword' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    ok('keywords: Research says it uses 1 lookup and its button says so', /uses 1 keyword lookup/.test(await page.locator('.fx').innerText()) && (await page.locator('.fx [data-save]').innerText()) === 'Research, 1 lookup');
    await page.locator('.fx [data-save]').click();
    ok('keywords: an empty phrase is refused in the sheet, with nothing sent', /at least 3 characters/.test(await page.locator('.fx .err').innerText()) && s.kw.writes.length === 1);
    await page.locator('#kw-seed').fill('sample service');
    await page.locator('.fx [data-save]').click();
    await page.waitForFunction(() => /Researched "sample service" with 1 keyword lookup: 2 ideas/.test(document.querySelector('.pg-kw-status')?.textContent || ''));
    const last = s.kw.writes[s.kw.writes.length - 1];
    ok('keywords: Research posts the phrase once and the page reports the ideas kept', s.kw.writes.length === 2 && /action=research/.test(last.query) && last.body.seed === 'sample service', JSON.stringify(last));

    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    // Remove, and put back: one write each, the page says so, the status line has focus, the place and the sort stay.
    await page.evaluate(() => Proto.get('content/search?view=map'));
    ok('keywords: the map read is cached before a removal', await page.evaluate(() => Proto.peek('content/search?view=map') !== null));
    await page.locator('.pg-kw table thead .thb', { hasText: 'Keyword' }).first().click();
    const order = () => page.locator('.pg-kw table tbody tr td:first-child b').allInnerTexts();
    const sorted = await order();
    const rm = page.getByRole('button', { name: 'Remove sample service cost' });
    ok('keywords: each row has a Remove button named for its keyword', await rm.count() === 1 && (await rm.innerText()) === 'Remove');
    await rm.click();
    await page.waitForFunction(() => !/sample service cost/.test(document.querySelector('.pg-kw table').textContent));
    const rej = s.kw.writes[s.kw.writes.length - 1];
    ok('keywords: Remove sends one PUT to content/keywords with rejected and the keyword', rej.method === 'PUT' && rej.query === '' && JSON.stringify(rej.body) === JSON.stringify({ status: 'rejected', keywords: ['sample service cost'] }), JSON.stringify(rej));
    const said = await page.evaluate(() => { const e = document.querySelector('.pg-kw-status'), r = e.getBoundingClientRect(); return { text: e.textContent, role: e.getAttribute('role'), tab: e.getAttribute('tabindex'), focus: document.activeElement === e, seen: r.top >= 0 && r.bottom <= innerHeight }; });
    ok('keywords: the status line says so, is on screen and has focus', said.text === 'Removed "sample service cost". It stays out, even after a refresh.' && said.role === 'status' && said.tab === '-1' && said.focus && said.seen, JSON.stringify(said));
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(OUT, 'keywords-said-1440.png') });
    ok('keywords: the table keeps its sort after a removal', JSON.stringify(await order()) === JSON.stringify(sorted.filter(k => k !== 'sample service cost')), JSON.stringify([sorted, await order()]));
    ok('keywords: a removal drops the map\'s cached read', await page.evaluate(() => Proto.peek('content/search?view=map') === null));
    ok('keywords: the Removed card lists it', await page.getByRole('button', { name: 'Put back sample service cost' }).count() === 1);
    await page.getByRole('button', { name: 'Put back sample service reviews' }).click();
    await page.waitForFunction(() => /Put "sample service reviews" back/.test(document.querySelector('.pg-kw-status')?.textContent || ''));
    const back = s.kw.writes[s.kw.writes.length - 1];
    ok('keywords: Put back sends open and the keyword', back.method === 'PUT' && back.query === '' && JSON.stringify(back.body) === JSON.stringify({ status: 'open', keywords: ['sample service reviews'] }), JSON.stringify(back));
    s.kw.putStatus = 404;
    await page.getByRole('button', { name: 'Remove sample service near me' }).click();
    await page.waitForFunction(() => /not in this site's search data/.test(document.querySelector('.pg-kw-status')?.textContent || ''));
    ok('keywords: a refused removal says why and keeps the row', await page.getByRole('button', { name: 'Remove sample service near me' }).count() === 1 && await page.evaluate(() => document.activeElement === document.querySelector('.pg-kw-status')));
    await ctx.close();
    const dk = await open(1440, 900, state('live'), { scheme: 'dark', url: BASE + URL_KW });
    await wait(dk.page);
    await dk.page.addScriptTag({ content: AXE });
    v = await axeRun(dk.page);
    ok('keywords: axe on the live page, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
  }

  // A long Removed list and the operator line.
  for (const scheme of ['light', 'dark']) {
    const { ctx, page } = await open(1440, 900, state('removed'), { scheme, url: BASE + URL_KW });
    await wait(page);
    const card = page.locator('.pg-kw .card').last();
    const shown = () => card.locator('[data-kw-restore]').evaluateAll(els => els.filter(e => e.checkVisibility()).length);
    ok(`keywords: 14 removed shows 12 and Show 2 more opens the rest (${scheme})`, await shown() === 12 && (await card.locator('summary').allInnerTexts()).join() === 'Show 2 more', await card.innerText());
    if (await card.locator('summary').count()) await card.locator('summary').click();
    ok(`keywords: the rest are listed too (${scheme})`, await shown() === 14);
    ok(`keywords: the card says how many operator queries are left out (${scheme})`, /13 search operator queries are left out automatically\./.test(await card.innerText()));
    ok(`keywords: a removed keyword is shown as text (${scheme})`, await card.locator('img').count() === 0 && /<img src=x>/.test(await card.innerText()));
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok(`keywords: axe with the Removed list, ${scheme}: 0 violations`, v.length === 0, v.join('; '));
    if (scheme === 'light') {
      const one = await page.evaluate(() => Proto.c.removedList ? [Proto.c.removedList({ removed: [], operators: 1 }), Proto.c.removedList({ removed: [], operators: 0 }), Proto.c.removedList({})] : []);
      ok('keywords: one operator query reads in the singular, and nothing removed is an empty list', /1 search operator query is left out automatically\./.test(one[0]) && one[1] === '' && one[2] === '', JSON.stringify(one));
    }
    await ctx.close();
  }
  for (const w of [390, 320]) {
    const { ctx, page } = await open(w, 800, state('removed'), { url: BASE + URL_KW });
    await wait(page);
    if (await page.locator('.pg-kw summary').count()) await page.locator('.pg-kw summary').click();
    const m = await fit(page);
    const main = await page.evaluate(() => { const e = document.querySelector('#main'); return e.scrollWidth - e.clientWidth; });
    ok(`keywords: at ${w}px the Removed list fits and its buttons are at least 24px tall`, m.doc <= m.vw && main <= 0 && m.minH >= 24, JSON.stringify({ m, main }));
    if (w === 390) {
      await page.getByRole('button', { name: 'Remove sample service cost' }).click();
      await page.waitForFunction(() => /^Removed/.test(document.querySelector('.pg-kw-status').textContent));
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(OUT, 'keywords-said-390.png') });
      await page.evaluate(() => { const m = document.querySelector('#main'); m.scrollTop = m.scrollHeight; });
      await page.screenshot({ path: path.join(OUT, 'keywords-removed-390.png') });
    }
    await ctx.close();
  }

  // A refused lookup, no queries yet, the limit reached, and failed reads.
  {
    const s = state('login');
    const { ctx, page } = await open(1440, 900, s, { url: BASE + URL_KW });
    await wait(page);
    const t = await page.locator('#content').innerText();
    ok('keywords: a refused lookup shows the reason on the page and the volumes as No data, not 0', /Keyword data needs attention/.test(t) && /Monid refused the request \(422\)\./.test(t) && /No data/.test(t) && !/\b0 searches/.test(t), t.slice(0, 300));
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('keywords: axe with a refused lookup, light: 0 violations', v.length === 0, v.join('; '));
    s.kw.refreshError = 'Monid refused the request (422).';
    await page.getByRole('button', { name: 'Refresh targets' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    await page.locator('.fx [data-save]').click();
    await page.waitForFunction(() => /The lookup stopped: Monid refused the request \(422\)\./.test(document.querySelector('.pg-kw-status')?.textContent || ''));
    ok('keywords: a refresh that stopped says why', true);
    await ctx.close();
    const n = await open(1440, 900, state('nodata'), { url: BASE + URL_KW });
    await wait(n.page);
    const nt = await n.page.locator('#content').innerText();
    ok('keywords: with no Search Console queries yet it says so, and Refresh explains there is nothing to spend on', /Search Console has no queries to build them from yet/.test(nt));
    await n.page.getByRole('button', { name: 'Refresh targets' }).click();
    await n.page.waitForFunction(() => /nothing to expand from/.test(document.querySelector('.pg-kw-status')?.textContent || ''));
    ok('keywords: with a zero call plan no confirm opens', await n.page.locator('.fx-host').count() === 0);
    await n.ctx.close();
    const c = await open(1440, 900, state('capped'), { url: BASE + URL_KW });
    await wait(c.page);
    ok('keywords: with the limit reached the tile shows 200 of 200 and the confirm says lookups will stop', /200\s*of 200 this month/.test(await c.page.locator('#content').innerText()));
    await c.page.getByRole('button', { name: 'Refresh targets' }).click();
    await c.page.waitForSelector('.fx-host.fx-open .fx');
    ok('keywords: the confirm warns that no lookups are left', /Only 0 lookups are left this month/.test(await c.page.locator('.fx').innerText()));
    await c.ctx.close();
    for (const [status, rx, label] of [[500, /Could not load keywords/, 'a failed read'], [503, /database update/, 'before the migration']]) {
      const f = await open(1440, 900, state('live', { status }), { url: BASE + URL_KW });
      await f.page.waitForSelector('.pg-kw');
      ok(`keywords: ${label} says so`, rx.test(await f.page.locator('#content').innerText()) && (status === 503 || await f.page.getByRole('button', { name: 'Retry' }).count() === 1));
      await f.ctx.close();
    }
  }

  // Phone widths: the targets table fits.
  for (const w of [390, 320]) {
    const { ctx, page } = await open(w, 800, state('live'), { url: BASE + URL_KW });
    await wait(page);
    const m = await fit(page);
    ok(`keywords: at ${w}px the targets table does not scroll sideways and its controls are at least 24px tall`, m.doc <= m.vw && m.minH >= 24, JSON.stringify(m));
    if (w === 390) await page.screenshot({ path: path.join(OUT, 'keywords-390.png'), fullPage: true });
    if (w === 320) {
      await page.getByRole('button', { name: 'Refresh targets' }).click();
      await page.waitForSelector('.fx-host.fx-open .fx');
      const sm = await page.evaluate(() => { const r = document.querySelector('.fx').getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), vw: innerWidth }; });
      ok('keywords: at 320px the Refresh confirm fits the screen', sm.l >= 0 && sm.r <= sm.vw, JSON.stringify(sm));
    }
    await ctx.close();
  }

  await keywordCards({ open, ok, BASE, OUT, AXE, axeRun, state, wait });
  await competitors({ open, ok, BASE, OUT, AXE, axeRun, fit });
}

// ---------- The keyword card ----------
async function keywordCards({ open, ok, BASE, OUT, AXE, axeRun, state, wait }) {
  const FULL = 'sample service cost', BARE = 'sample service near me', WRITE = 'how long does a sample service take', LONG = 'sample service checklist for a very long winded kitchen table renovation project';
  const opener = (page, kw) => page.locator('.pg-kw [data-kw-card]', { hasText: kw }).first();
  const rowOf = (page, kw) => page.locator('.pg-kw tbody tr', { has: page.locator('b', { hasText: kw }) }).first();
  const ready = page => page.waitForSelector('.fx-host.fx-open .fx [data-copy]');
  const shut = async page => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.fx-host')); };
  const heads = page => page.locator('.fx-body h3').allInnerTexts();
  {
    const s = state('live');
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + URL_KW });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    await wait(page);
    const rows = await page.evaluate(() => [...document.querySelectorAll('.pg-kw tbody tr')].map(r => { const b = r.querySelector('button[data-kw-card]'); return !!b && b.getAttribute('aria-haspopup') === 'dialog' && b.getBoundingClientRect().height >= 24 && !r.querySelector('button button'); }));
    ok('keyword card: every row, Improve and Write, has its own button of 24px or more that opens a dialog', rows.length === 5 && rows.every(Boolean), JSON.stringify(rows));
    ok('keyword card: the Page column shows the path without a query string', /\/pricing/.test(await rowOf(page, FULL).innerText()) && !/utm_|\?/.test(await rowOf(page, FULL).innerText()), await rowOf(page, FULL).innerText());

    // Improve, everything.
    await opener(page, FULL).click(); await ready(page); await page.waitForTimeout(350);
    const t = await page.locator('.fx').innerText();
    ok('keyword card: it is the detail sheet, named for the keyword, with n of m', (await page.locator('.fx-detail h2').innerText()) === FULL && (await page.locator('.dsh-n').innerText()) === '1 of 5');
    ok('keyword card: an Improve has every section, in order', JSON.stringify(await heads(page)) === JSON.stringify(['Search traffic', 'Visits to the page', 'Your pages for this search', 'Why it is here', 'Related searches']), JSON.stringify(await heads(page)));
    ok('keyword card: the pills and facts', /Improve/.test(t) && /sample service/.test(t) && /Page\s*\/pricing/.test(t) && /Searches a month\s*1,900/.test(t) && /Difficulty\s*34 of 100/.test(t) && /Cost per click\s*\$4\.20/.test(t) && /Last refreshed\s*Oct 19, 2026/.test(t), t.slice(0, 400));
    const kv = await page.locator('.fx .kw-kv > div').allInnerTexts();
    ok('keyword card: impressions, clicks, click rate and position, each with its change', kv.length === 4 && /Impressions\s*1,240\s*▲\s*260/.test(kv[0]) && /Clicks\s*31\s*▼\s*3/.test(kv[1]) && /Click rate\s*2\.5%\s*▼\s*1 pt$/.test(kv[2]) && /Position\s*9\.2\s*▼\s*1\.4/.test(kv[3]), JSON.stringify(kv));
    ok('keyword card: it names its dates and draws 12 weeks of position', /Sep 21 to Oct 18/.test(t) && await page.locator('.fx .kw-spark').count() === 1 && /Average position by week: none, none, 12\.4/.test(await page.locator('.fx .kw-spark').getAttribute('aria-label')));
    ok('keyword card: visits to the page by source, with the total', /71 tracked visits/.test(t) && /Google 54%/.test(t) && /AI\s*6/.test(t) && await page.locator('.fx .kw-sbar i').count() === 5, t.slice(t.indexOf('Visits'), t.indexOf('Visits') + 200));
    ok('keyword card: the site\'s pages for the search, with their numbers', /\/pricing 1,100 impressions, 30 clicks, position 8\.9/.test(t) && /140 impressions, 1 click, position 14\.6/.test(t), t.slice(t.indexOf('Your pages'), t.indexOf('Your pages') + 300));
    ok('keyword card: the reasons, and related searches with their numbers', await page.locator('.fx .pg-kw-lacks li').count() === 6 && /Difficulty is medium \(34 of 100\)\./.test(t) && /Improve \/services\/design, position 14, 60 impressions/.test(t) && /Write a page, 590 searches a month/.test(t), t.slice(t.indexOf('Related')));
    ok('keyword card: outside text is shown as text', await page.locator('.fx img').count() === 0 && /<img src=x> sample/.test(t) && /<b>checklist<\/b>/.test(t));
    const copy = page.locator('.fx [data-copy]'), want = keywordCard(FULL).prompt;
    ok('keyword card: one Copy prompt for agent, last in the card, holding the server\'s prompt', await copy.count() === 1 && (await copy.innerText()) === 'Copy prompt for agent' && await copy.getAttribute('data-copy') === want && /list the files you changed\.$/.test(want) && await page.evaluate(() => { const b = document.querySelector('.fx-body'); return b.lastElementChild.contains(b.querySelector('[data-copy]')); }));
    await copy.click();
    const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => 'BLOCKED'));
    ok('keyword card: copying puts the prompt on the clipboard as text', clip === want, clip.slice(0, 200));
    ok('keyword card: nothing in it names a provider or Claude', !/dataforseo|firecrawl|claude/i.test(await page.locator('.fx').evaluate(e => e.outerHTML)));
    await page.evaluate(() => { document.querySelector('.fx-body').scrollTop = 0; }); await page.waitForTimeout(1700);
    await page.screenshot({ path: path.join(OUT, 'keyword-card-improve-1440.png') });
    await page.evaluate(() => { const b = document.querySelector('.fx-body'); b.scrollTop = b.scrollHeight; });
    await page.screenshot({ path: path.join(OUT, 'keyword-card-improve-end-1440.png') });
    await page.addScriptTag({ content: AXE });
    let v = await axeRun(page);
    ok('keyword card: axe on the Improve card, light: 0 violations', v.length === 0, v.join('; '));
    await shut(page);
    ok('keyword card: Escape closes it and focus returns to its row', await page.evaluate(k => document.activeElement.dataset.kwCard === k, FULL));

    // From anywhere else on the row, but not from Remove or a text selection; and from the keyboard.
    await rowOf(page, FULL).locator('td').nth(5).click(); await ready(page);
    ok('keyword card: a click anywhere else on the row opens it', (await page.locator('.fx-detail h2').innerText()) === FULL);
    await shut(page);
    ok('keyword card: and focus still returns to the row\'s button', await page.evaluate(k => document.activeElement.dataset.kwCard === k, FULL));
    await rowOf(page, WRITE).locator('td').nth(2).click(); await ready(page);
    ok('keyword card: a Write row opens too', (await page.locator('.fx-detail h2').innerText()) === WRITE);
    await shut(page);
    await page.evaluate(() => { const td = document.querySelector('.pg-kw tbody tr td:nth-child(3)'), r = document.createRange(); r.selectNodeContents(td); const g = getSelection(); g.removeAllRanges(); g.addRange(r); td.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await page.waitForTimeout(250);
    ok('keyword card: a click that ends a text selection does not open it', await page.locator('.fx-host').count() === 0);
    await page.evaluate(() => getSelection().removeAllRanges());
    await opener(page, BARE).focus(); await page.keyboard.press('Enter'); await ready(page);
    ok('keyword card: Enter on the row\'s button opens it', (await page.locator('.fx-detail h2').innerText()) === BARE);

    // Improve, bare.
    const bt = await page.locator('.fx').innerText();
    ok('keyword card: with nothing looked up and no click, only the sections with something to show', JSON.stringify(await heads(page)) === JSON.stringify(['Search traffic', 'Visits to the page', 'Why it is here']) && await page.locator('.fx .kw-spark').count() === 0 && !/Position, 12 weeks/.test(bt), JSON.stringify(await heads(page)));
    ok('keyword card: what was not looked up reads No data, never 0, and an unknown cost or date is left out', /Searches a month\s*No data/.test(bt) && /Difficulty\s*No data/.test(bt) && !/Cost per click|Last refreshed/.test(bt), bt.slice(0, 300));
    ok('keyword card: no visit says so, and no earlier number reads New', /No tracked visits/.test(bt) && /Position\s*14\.0\s*▬\s*New/.test(bt), bt);
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(OUT, 'keyword-card-bare-1440.png') });
    v = await axeRun(page);
    ok('keyword card: axe on the bare card, light: 0 violations', v.length === 0, v.join('; '));

    // Next to the Write.
    await page.locator('.fx [data-next]').click();
    await page.waitForFunction(k => document.querySelector('.fx h2').textContent === k && document.querySelector('.fx [data-copy]'), WRITE);
    const wt = await page.locator('.fx').innerText();
    ok('keyword card: Next moves to the next row', /3 of 5/.test(await page.locator('.dsh-n').innerText()));
    ok('keyword card: a Write says plainly that the site does not show, with no visits and no traffic numbers', /The site does not show for this search yet\./.test(wt) && await page.locator('.fx .kw-kv').count() === 0 && JSON.stringify(await heads(page)) === JSON.stringify(['Search traffic', 'Why it is here', 'Link to it from', 'Related searches']) && /Page\s*New page/.test(wt), JSON.stringify([await heads(page), wt]));
    ok('keyword card: a Write lists the pages to link from, each with its card on the Page map', JSON.stringify(await page.locator('.fx a.itemlink').evaluateAll(els => els.map(a => a.getAttribute('href')))) === JSON.stringify(['#/page-map?page=%2Fpricing', '#/page-map?page=%2Fservices%2Fdesign']));
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(OUT, 'keyword-card-write-1440.png') });
    v = await axeRun(page);
    ok('keyword card: axe on the Write card, light: 0 violations', v.length === 0, v.join('; '));
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(k => document.querySelector('.fx h2').textContent === k, BARE);
    ok('keyword card: the Left arrow goes back', /2 of 5/.test(await page.locator('.dsh-n').innerText()));
    await shut(page);

    // Previous and Next follow the table's order on screen.
    await page.locator('.pg-kw thead .thb', { hasText: 'Keyword' }).first().click();
    const order = await page.locator('.pg-kw tbody [data-kw-card]').evaluateAll(els => els.map(e => e.dataset.kwCard));
    await page.locator('.pg-kw tbody [data-kw-card]').first().click(); await ready(page);
    const seen = [];
    for (let i = 0; i < 5; i++) { seen.push(await page.locator('.fx h2').innerText()); if (i < 4) await page.locator('.fx [data-next]').click(); }
    ok('keyword card: Previous and Next walk the table in the order on screen', JSON.stringify(seen) === JSON.stringify(order) && order[0] !== FULL && await page.locator('.fx [data-next]').isDisabled(), JSON.stringify([order, seen]));
    await shut(page);

    // Remove never opens the card.
    await page.getByRole('button', { name: 'Remove ' + BARE }).click();
    await page.waitForFunction(() => /^Removed/.test(document.querySelector('.pg-kw-status').textContent));
    ok('keyword card: Remove does not open the card', await page.locator('.fx-host').count() === 0 && s.kw.writes.length === 1);

    // A page link leaves for the Page map.
    await opener(page, FULL).click(); await ready(page); await page.waitForTimeout(300);
    await page.locator('.fx a.itemlink').first().click();
    await page.waitForFunction(() => location.hash.startsWith('#/page-map'));
    ok('keyword card: a page in it goes to its card on the Page map', true);
    await ctx.close();
  }

  // Slow, late, failed and missing.
  {
    const s = state('live', { wait: { [FULL]: 1200 } });
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + URL_KW });
    await wait(page);
    await opener(page, FULL).click(); await page.waitForSelector('.fx-host.fx-open .fx'); await page.waitForTimeout(200);
    ok('keyword card: while it loads it shows a skeleton and says Loading', await page.locator('.fx .skbar').count() >= 4 && /Loading/.test(await page.locator('.fx [role="status"]').first().textContent()) && await page.locator('.fx [data-copy]').count() === 0);
    await page.screenshot({ path: path.join(OUT, 'keyword-card-loading-1440.png') });
    await page.locator('.fx [data-next]').click(); await ready(page);
    await page.waitForTimeout(1500);
    ok('keyword card: an answer that arrives after Next is not drawn over the next card', (await page.locator('.fx h2').innerText()) === BARE && /\/services\/design/.test(await page.locator('.fx-body').innerText()) && !/1,900/.test(await page.locator('.fx-body').innerText()) && s.cardGets.length === 2, JSON.stringify(s.cardGets));
    await shut(page);
    s.kw.cardStatus = 500;
    await opener(page, WRITE).click(); await page.waitForSelector('.fx [data-kw-retry]');
    ok('keyword card: a failed read says so with Retry', /Could not load this keyword\./.test(await page.locator('.fx-body').innerText()) && await page.locator('.fx [data-copy]').count() === 0);
    await page.waitForTimeout(350);
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('keyword card: axe on a failed card: 0 violations', v.length === 0, v.join('; '));
    s.kw.cardStatus = 0;
    await page.locator('.fx [data-kw-retry]').click(); await ready(page);
    ok('keyword card: Retry reads it again, with focus still in the sheet', /does not show for this search/.test(await page.locator('.fx-body').innerText()) && await page.evaluate(() => document.querySelector('.fx').contains(document.activeElement)));
    await shut(page);
    s.kw.cardStatus = 404;
    await opener(page, LONG).click(); await page.waitForSelector('.fx [data-kw-retry]');
    ok('keyword card: a keyword that is no longer a target says so', (await page.locator('.fx-body').innerText()).includes(CARD_404));
    await ctx.close();
  }

  // Dark, and phone widths.
  {
    const { ctx, page } = await open(1440, 1000, state('live'), { scheme: 'dark', url: BASE + URL_KW });
    await wait(page);
    await page.addScriptTag({ content: AXE });
    for (const [kw, name] of [[FULL, 'improve'], [BARE, 'bare'], [WRITE, 'write']]) {
      await opener(page, kw).click(); await ready(page); await page.waitForTimeout(350);
      await page.screenshot({ path: path.join(OUT, `keyword-card-${name}-dark-1440.png`) });
      const v = await axeRun(page);
      ok(`keyword card: axe on the ${name} card, dark: 0 violations`, v.length === 0, v.join('; '));
      await shut(page);
    }
    await ctx.close();
  }
  for (const [w, scheme] of [[390, 'light'], [390, 'dark'], [320, 'light']]) {
    const { ctx, page } = await open(w, 844, state('live'), { scheme, url: BASE + URL_KW });
    await wait(page);
    const bad = [];
    for (const [kw, name] of [[FULL, 'improve'], [BARE, 'bare'], [WRITE, 'write'], [LONG, 'long']]) {
      await opener(page, kw).click(); await ready(page); await page.waitForTimeout(350);
      const m = await page.evaluate(() => { const d = document.querySelector('.fx').getBoundingClientRect(), b = document.querySelector('.fx-body'), bs = [...document.querySelectorAll('.fx button, .fx a[href]')].filter(e => e.getClientRects().length).map(e => e.getBoundingClientRect());
        return { l: Math.round(d.left), r: Math.round(d.right), vw: innerWidth, over: b.scrollWidth - b.clientWidth, minH: Math.round(Math.min(...bs.map(r => r.height))), doc: document.documentElement.scrollWidth - innerWidth }; });
      if (m.l < 0 || m.r > m.vw || m.over > 0 || m.minH < 24 || m.doc > 0) bad.push(`${name} ${JSON.stringify(m)}`);
      if (w === 390 && name !== 'long') {
        const tag = `keyword-card-${name}${scheme === 'dark' ? '-dark' : ''}-390`;
        await page.screenshot({ path: path.join(OUT, `${tag}.png`) });
        if (name === 'improve') { await page.evaluate(() => { const b = document.querySelector('.fx-body'); b.scrollTop = b.scrollHeight; }); await page.screenshot({ path: path.join(OUT, `${tag}-end.png`) }); }
      }
      await shut(page);
    }
    ok(`keyword card: at ${w}px (${scheme}) every card fits, does not scroll sideways and has buttons of 24px or more`, !bad.length, bad.join(' | '));
    await ctx.close();
  }
}

// ---------- Competitors ----------
const URL_CP = '#/content/competitors';
const cstate = (kind, extra = {}) => ({ signedIn: true, cp: { data: competitorsAnswer(kind), writes: [], suggestions: [], ...extra } });
const gone = page => page.waitForFunction(() => !document.querySelector('.fx-host'));
const said = (page, rx) => page.waitForFunction(src => new RegExp(src).test(document.querySelector('.pg-kw-status')?.textContent || ''), rx.source);

async function competitors({ open, ok, BASE, OUT, AXE, axeRun, fit }) {
  const wait = page => page.waitForSelector('.pg-cp');

  // Locked: the free AI share still shows.
  {
    const s = cstate('locked');
    const { ctx, page } = await open(1440, 900, s, { url: BASE + URL_CP });
    await wait(page);
    const t = await page.locator('#content').innerText();
    ok('competitors: without Monid the page names MONID_API_KEY, still shows the AI share, and offers Add', (t.match(/[A-Z]+_[A-Z_]+/g) || []).join() === 'MONID_API_KEY'
      && /5 of 12 answers/.test(t) && await page.getByRole('button', { name: 'Add a competitor' }).count() === 1, t.slice(0, 200));
    ok('competitors: locked offers no paid refresh, and no period control or period data request', await page.getByRole('button', { name: 'Refresh keywords' }).count() === 0
      && await page.getByRole('button', { name: 'Refresh authority' }).count() === 0 && await page.locator('#period').isHidden() && !s.hits.some(h => / data[?]/.test(h)), s.hits.join(' | '));
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('competitors: axe on the locked page, light: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
  }

  // Live: the war room, Add, the sheet and Make a suggestion, Refresh, Authority, Remove.
  {
    const s = cstate('live');
    const { ctx, page } = await open(1440, 900, s, { url: BASE + URL_CP });
    await wait(page);
    const t = await page.locator('#content').innerText();
    ok('competitors: the war room lists each competitor with named and cited shares side by side, and No answers yet where there are none',
      await page.locator('table.tbl tbody tr').count() === 3 && /41\.7%\s*5 of 12 answers/.test(t) && /25%\s*3 of 12 answers/.test(t) && /No answers yet/.test(t), t.slice(t.indexOf('War room'), t.indexOf('War room') + 300));
    ok('competitors: tiles show competitors tracked, your cited share, your authority and the lookups used', /Competitors tracked\s*3/.test(t) && /Your site cited\s*50\s*%/.test(t) && /Your authority\s*35\s*of 100/.test(t) && /Keyword lookups\s*12\s*of 200 this month/.test(t), t.slice(0, 300));
    ok('competitors: suggested sites are listed with an Add button', /Cited most in answers/.test(t) && await page.getByRole('button', { name: 'Add cited.example as a competitor' }).count() === 1);
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, 'competitors-1440.png'), fullPage: true });
    await page.addScriptTag({ content: AXE });
    let v = await axeRun(page);
    ok('competitors: axe on the live page, light: 0 violations', v.length === 0, v.join('; '));

    // Add a competitor.
    await page.getByRole('button', { name: 'Add a competitor' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    await page.locator('.fx [data-save]').click();
    ok('competitors: Add with no website is refused in the sheet, nothing sent', /Write their website/.test(await page.locator('.fx .err').innerText()) && !s.cp.writes.length);
    await page.locator('#cp-domain').fill('https://www.New-Rival.example/');
    await page.locator('#cp-name').fill('New Rival');
    await page.locator('#cp-aliases').fill('NewRival, Nova');
    await page.locator('.fx [data-save]').click();
    await said(page, /Added New Rival/);
    ok('competitors: Add posts the website, name and other names, and the new competitor is in the table',
      s.cp.writes.length === 1 && s.cp.writes[0].method === 'POST' && s.cp.writes[0].body.domain === 'https://www.New-Rival.example/' && s.cp.writes[0].body.aliases === 'NewRival, Nova'
      && await page.locator('table.tbl tbody tr').count() === 4, JSON.stringify(s.cp.writes));
    await gone(page);

    // Open a competitor and make a suggestion.
    await page.getByRole('button', { name: /Rival Co\s*rival\.example/ }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    const sheet = await page.locator('.fx').innerText();
    ok('competitors: the sheet shows their share, size, authority and the keyword gaps with a Make a suggestion on each',
      /Named in AI answers\s*5 of 12 answers \(41\.7%\)/.test(sheet) && /Organic keywords\s*1,200/.test(sheet) && /52 of 100, 98,000 backlinks, 2,300 referring sites/.test(sheet)
      && await page.locator('.fx [data-cp-gap]').count() === 3 && /door spring repair/.test(sheet), sheet.slice(0, 400));
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, 'competitors-sheet-1440.png') });
    await page.getByRole('button', { name: 'Make a suggestion for door spring repair' }).click();
    await page.waitForFunction(() => /Suggested "door spring repair"/.test(document.querySelector('.fx .pg-kw-status')?.textContent || ''));
    const sent = s.cp.suggestions;
    const b = sent[0] && sent[0].body;
    ok('competitors: Make a suggestion posts the competitor-gap suggestion once, with its evidence', sent.length === 1 && sent[0].method === 'POST' && b.kind === 'competitor-gap' && b.title === 'Compete for "door spring repair"'
      && b.priority === 'p1' && /Rival Co ranks number 3 for "door spring repair"/.test(b.summary) && b.evidence.competitorDomain === 'rival.example' && b.evidence.competitorPosition === 3
      && b.evidence.volume === 900 && b.evidence.keyword === 'door spring repair' && b.path === undefined, JSON.stringify(b));
    ok('competitors: the button becomes Suggested', /Suggested/.test(await page.locator('.fx table').innerText()) && await page.locator('.fx [data-cp-gap]').count() === 2);
    await page.getByRole('button', { name: /^Make a suggestion for garage door opener/ }).click();
    await page.waitForFunction(() => /garage door opener installation/.test(document.querySelector('.fx .pg-kw-status')?.textContent || ''));
    ok('competitors: a smaller volume gets a lower priority (p1 from 500 searches a month, p2 from 150, else p3)', s.cp.suggestions[1].body.priority === 'p3', s.cp.suggestions[1].body.priority);
    await page.addScriptTag({ content: AXE });
    v = await axeRun(page);
    ok('competitors: axe on the competitor sheet, light: 0 violations', v.length === 0, v.join('; '));
    await page.keyboard.press('Escape');
    await gone(page);
    ok('competitors: Escape closes the sheet', await page.locator('.fx-host').count() === 0);

    // Refresh keywords: names the lookups, then spends once confirmed.
    await page.getByRole('button', { name: 'Refresh keywords' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    const dlg = await page.locator('.fx').innerText();
    ok('competitors: the Refresh keywords confirm names 8 lookups, 2 for each of 4 competitors, with the monthly figures',
      /up to 8 keyword lookups/.test(dlg) && /2 for each of 4 competitors/.test(dlg) && /200 a month \(12 used so far\)/.test(dlg) && (await page.locator('.fx [data-save]').innerText()) === 'Refresh, up to 8 lookups', dlg);
    await page.keyboard.press('Escape'); await gone(page);
    ok('competitors: cancelling spends nothing', !s.cp.writes.some(w => /action=refresh/.test(w.query)));
    await page.getByRole('button', { name: 'Refresh keywords' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    await page.locator('.fx [data-save]').click();
    await said(page, /Refreshed 1 competitor with 2 keyword lookups/);
    ok('competitors: confirming sends one refresh', s.cp.writes.filter(w => /action=refresh/.test(w.query)).length === 1);
    await gone(page);

    // Authority.
    await page.getByRole('button', { name: 'Refresh authority' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    ok('competitors: the Refresh authority confirm names 3 lookups and no other service or subscription', /uses 3 keyword lookups/.test(await page.locator('.fx').innerText()) && !/subscription|Backlinks/.test(await page.locator('.fx').innerText()) && (await page.locator('.fx [data-save]').innerText()) === 'Refresh, 3 lookups');
    await page.locator('.fx [data-save]').click();
    await said(page, /Looked up authority for 2 sites with 3 keyword lookups/);
    await gone(page);

    // One competitor: its own refresh names 2 lookups. Remove it.
    await page.getByRole('button', { name: /Fresh\s*fresh\.example/ }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    await page.getByRole('button', { name: 'Refresh keywords, 2 lookups' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.fx-host').length === 2);
    ok('competitors: one competitor\'s refresh confirm names 2 lookups', /up to 2 keyword lookups/.test(await page.locator('.fx-host:last-child .fx').innerText()));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('.fx-host:not(.fx-closing)').length === 1);
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.fx-host:not(.fx-closing)').length === 2);
    await page.locator('.fx-host:last-child [data-save]').click();
    await said(page, /Removed Fresh/);
    const del = s.cp.writes.find(w => w.method === 'DELETE');
    ok('competitors: Remove asks first, then deletes that competitor', !!del && /domain=fresh\.example/.test(del.query) && await page.locator('table.tbl tbody tr').count() === 3, JSON.stringify(del));

    // Add from the suggestions list.
    await page.getByRole('button', { name: 'Add cited.example as a competitor' }).click();
    await said(page, /Added cited/);
    ok('competitors: Add on a suggested site adds it', s.cp.writes.some(w => w.method === 'POST' && !w.query && w.body.domain === 'cited.example'));
    await ctx.close();

    const dk = await open(1440, 900, cstate('live'), { scheme: 'dark', url: BASE + URL_CP });
    await wait(dk.page);
    await dk.page.addScriptTag({ content: AXE });
    v = await axeRun(dk.page);
    ok('competitors: axe on the live page, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.page.getByRole('button', { name: /Rival Co\s*rival\.example/ }).click();
    await dk.page.waitForSelector('.fx-host.fx-open .fx');
    v = await axeRun(dk.page);
    ok('competitors: axe on the competitor sheet, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
  }

  // Suggestions not built yet, an empty list, a refused lookup, failed reads.
  {
    const s = cstate('live', { suggestStatus: 503 });
    const { ctx, page } = await open(1440, 900, s, { url: BASE + URL_CP });
    await wait(page);
    await page.getByRole('button', { name: /Rival Co\s*rival\.example/ }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    await page.getByRole('button', { name: 'Make a suggestion for door spring repair' }).click();
    await page.waitForFunction(() => /not available yet/.test(document.querySelector('.fx .pg-kw-status')?.textContent || ''));
    ok('competitors: a suggestion that cannot be made says so and the button stays', await page.locator('.fx [data-cp-gap]').count() === 3);
    await ctx.close();
    const e = await open(1440, 900, cstate('empty'), { url: BASE + URL_CP });
    await wait(e.page);
    const et = await e.page.locator('#content').innerText();
    ok('competitors: with none added it says so, offers Add, and lists the sites cited most', /No competitors yet/.test(et) && /cited\.example/.test(et) && await e.page.getByRole('button', { name: 'Add a competitor' }).count() === 1
      && await e.page.getByRole('button', { name: 'Refresh keywords' }).count() === 0, et.slice(0, 200));
    await e.page.addScriptTag({ content: AXE });
    const ev = await axeRun(e.page);
    ok('competitors: axe on the empty page, light: 0 violations', ev.length === 0, ev.join('; '));
    await e.ctx.close();
    const l = await open(1440, 900, cstate('login'), { url: BASE + URL_CP });
    await wait(l.page);
    ok('competitors: a refused lookup shows the reason on the page', /Keyword data needs attention\s*Monid refused the request \(422\)\./.test(await l.page.locator('#content').innerText()));
    await l.ctx.close();
    const es = cstate('live', { refreshError: 'Monid refused the request (422).' }), er = await open(1440, 900, es, { url: BASE + URL_CP });
    await wait(er.page);
    await er.page.getByRole('button', { name: 'Refresh keywords' }).click();
    await er.page.waitForSelector('.fx-host.fx-open .fx');
    await er.page.locator('.fx [data-save]').click();
    await said(er.page, /The lookup stopped: Monid refused the request \(422\)\./);
    ok('competitors: a refresh that stopped says why', true);
    await er.ctx.close();
    for (const [status, rx, label] of [[500, /Could not load competitors/, 'a failed read'], [503, /database update/, 'before the migration']]) {
      const f = await open(1440, 900, cstate('live', { status }), { url: BASE + URL_CP });
      await f.page.waitForSelector('.pg-cp');
      ok(`competitors: ${label} says so`, rx.test(await f.page.locator('#content').innerText()));
      await f.ctx.close();
    }
  }

  // Phone widths.
  for (const w of [390, 320]) {
    const { ctx, page } = await open(w, 800, cstate('live'), { url: BASE + URL_CP });
    await wait(page);
    const m = await fit(page);
    ok(`competitors: at ${w}px the war room does not scroll sideways and its controls are at least 24px tall`, m.doc <= m.vw && m.minH >= 24, JSON.stringify(m));
    await page.getByRole('button', { name: /Rival Co\s*rival\.example/ }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    const sm = await page.evaluate(() => { const r = document.querySelector('.fx').getBoundingClientRect(), b = document.querySelector('.fx-body'); return { l: Math.round(r.left), r: Math.round(r.right), vw: innerWidth, bodyScroll: b.scrollWidth <= b.clientWidth + 1 }; });
    ok(`competitors: at ${w}px the competitor sheet fits the screen and does not scroll sideways`, sm.l >= 0 && sm.r <= sm.vw && sm.bodyScroll, JSON.stringify(sm));
    if (w === 390) { await page.waitForTimeout(600); await page.screenshot({ path: path.join(OUT, 'competitors-sheet-390.png') }); }
    await ctx.close();
  }
}
