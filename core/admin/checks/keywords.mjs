// Workstream 3 check: Content > Keywords. Locked without DataForSEO; Refresh names its call count and spends nothing until
// confirmed; Research; Remove and put back; a wrong login and a failed read say so; the targets table fits at 390 and 320;
// axe in light and dark. Served by this file's mock() only while the test's state has `kw`.
import path from 'node:path';
import { competitorsAnswer, keywordsAnswer } from '../fixtures/keywords.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const URL_KW = '#/content/keywords';

export function mock(ep, req, url, s, answer) {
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
    if (m === 'POST' && action === 'refresh') return answer(200, { ok: true, results: [{ domain: 'rival.example', ok: true, keywords: 200, error: null }], calls: 2, capped: false, skipped: 0 });
    if (m === 'POST' && action === 'authority') return answer(200, { ok: true, calls: 3, rows: [{ domain: 'sample.test', rank: 35 }, { domain: 'rival.example', rank: 52 }] });
    if (m === 'DELETE') { cp.data = { ...cp.data, competitors: cp.data.competitors.filter(x => x.domain !== url.searchParams.get('domain')) }; return answer(200, { ok: true }); }
    return answer(400, { ok: false, message: 'Not a competitors request.' });
  }
  const k = s.kw;
  if (!k || ep !== 'content/keywords') return undefined;
  const m = req.method();
  if (m === 'GET') { k.gets = (k.gets || 0) + 1; return k.status ? answer(k.status, { ok: false, message: 'Not available.' }) : answer(200, k.data); }
  let body = null; try { body = req.postDataJSON(); } catch (err) { /* no body */ }
  (k.writes = k.writes || []).push({ method: m, query: url.search, body });
  const action = url.searchParams.get('action');
  if (m === 'POST' && action === 'refresh') return answer(200, { ok: true, added: 4, updated: 1, calls: 3, error: null, capped: false, message: null });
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

  // Locked: no login set.
  {
    const s = state('locked');
    const { ctx, page } = await open(1440, 900, s, { url: BASE + URL_KW });
    await wait(page);
    const t = await page.locator('#content').innerText();
    ok('keywords: without DataForSEO the page is locked and names DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD', /DATAFORSEO_LOGIN/.test(t) && /DATAFORSEO_PASSWORD/.test(t) && /Turn on keyword research/.test(t), t.slice(0, 160));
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
    ok('keywords: tiles show pages to write, pages to improve, calls used of the limit and the last refresh',
      /Pages to write\s*3/.test(t) && /Pages to improve\s*2/.test(t) && /DataForSEO calls\s*12\s*of 200 this month/.test(t) && /Last refreshed\s*Oct/.test(t), t.slice(0, 260));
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

    // Refresh: names the calls, Cancel spends nothing, confirm sends one POST.
    await page.getByRole('button', { name: 'Refresh targets' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    const dlg = await page.locator('.fx').innerText();
    ok('keywords: the Refresh confirm names 3 DataForSEO calls, the monthly figures, and the button says up to 3 calls',
      /up to 3 DataForSEO calls/.test(dlg) && /200 a month \(12 used so far\)/.test(dlg) && (await page.locator('.fx [data-save]').innerText()) === 'Refresh, up to 3 calls', dlg);
    await page.screenshot({ path: path.join(OUT, 'keywords-refresh-confirm-1440.png') });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    ok('keywords: Escape closes the confirm and nothing is sent', !s.kw.writes.length, JSON.stringify(s.kw.writes));
    await page.getByRole('button', { name: 'Refresh targets' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    await page.locator('.fx [data-save]').click();
    await page.waitForFunction(() => /Refreshed with 3 DataForSEO calls/.test(document.querySelector('.pg-kw-status')?.textContent || ''));
    ok('keywords: confirming sends one refresh and the page says what it used and found',
      s.kw.writes.length === 1 && s.kw.writes[0].method === 'POST' && /action=refresh/.test(s.kw.writes[0].query) && /4 new targets, 1 updated/.test(await page.locator('.pg-kw-status').innerText()), JSON.stringify(s.kw.writes));
    ok('keywords: after a write the page reads again', s.kw.gets >= 2, `${s.kw.gets} reads`);

    await page.waitForFunction(() => !document.querySelector('.fx-host'));
    // Research.
    await page.getByRole('button', { name: 'Research a keyword' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    ok('keywords: Research says it uses 1 call and its button says so', /uses 1 DataForSEO call/.test(await page.locator('.fx').innerText()) && (await page.locator('.fx [data-save]').innerText()) === 'Research, 1 call');
    await page.locator('.fx [data-save]').click();
    ok('keywords: an empty phrase is refused in the sheet, with nothing sent', /at least 3 characters/.test(await page.locator('.fx .err').innerText()) && s.kw.writes.length === 1);
    await page.locator('#kw-seed').fill('sample service');
    await page.locator('.fx [data-save]').click();
    await page.waitForFunction(() => /Researched "sample service" with 1 DataForSEO call: 2 ideas/.test(document.querySelector('.pg-kw-status')?.textContent || ''));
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
    await ctx.close();
  }

  // A wrong login, no queries yet, the limit reached, and failed reads.
  {
    const s = state('login');
    const { ctx, page } = await open(1440, 900, s, { url: BASE + URL_KW });
    await wait(page);
    const t = await page.locator('#content').innerText();
    ok('keywords: a wrong login shows the reason on the page and the volumes as No data, not 0', /did not accept the login/.test(t) && /No data/.test(t) && !/\b0 searches/.test(t), t.slice(0, 300));
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('keywords: axe with a wrong login, light: 0 violations', v.length === 0, v.join('; '));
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
    ok('keywords: with the limit reached the tile shows 200 of 200 and the confirm says calls will stop', /200\s*of 200 this month/.test(await c.page.locator('#content').innerText()));
    await c.page.getByRole('button', { name: 'Refresh targets' }).click();
    await c.page.waitForSelector('.fx-host.fx-open .fx');
    ok('keywords: the confirm warns that no calls are left', /Only 0 calls are left this month/.test(await c.page.locator('.fx').innerText()));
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

  await competitors({ open, ok, BASE, OUT, AXE, axeRun, fit });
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
    ok('competitors: without DataForSEO the page names DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD, still shows the AI share, and offers Add', /DATAFORSEO_LOGIN/.test(t) && /DATAFORSEO_PASSWORD/.test(t)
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
    ok('competitors: tiles show competitors tracked, your cited share, your authority and the calls used', /Competitors tracked\s*3/.test(t) && /Your site cited\s*50\s*%/.test(t) && /Your authority\s*35\s*of 100/.test(t) && /DataForSEO calls\s*12\s*of 200 this month/.test(t), t.slice(0, 300));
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

    // Refresh keywords: names the calls, then spends once confirmed.
    await page.getByRole('button', { name: 'Refresh keywords' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    const dlg = await page.locator('.fx').innerText();
    ok('competitors: the Refresh keywords confirm names 8 calls, 2 for each of 4 competitors, with the monthly figures',
      /up to 8 DataForSEO calls/.test(dlg) && /2 for each of 4 competitors/.test(dlg) && /200 a month \(12 used so far\)/.test(dlg) && (await page.locator('.fx [data-save]').innerText()) === 'Refresh, up to 8 calls', dlg);
    await page.keyboard.press('Escape'); await gone(page);
    ok('competitors: cancelling spends nothing', !s.cp.writes.some(w => /action=refresh/.test(w.query)));
    await page.getByRole('button', { name: 'Refresh keywords' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    await page.locator('.fx [data-save]').click();
    await said(page, /Refreshed 1 competitor with 2 DataForSEO calls/);
    ok('competitors: confirming sends one refresh', s.cp.writes.filter(w => /action=refresh/.test(w.query)).length === 1);
    await gone(page);

    // Authority.
    await page.getByRole('button', { name: 'Refresh authority' }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    ok('competitors: the Refresh authority confirm names 3 calls', /uses 3 DataForSEO calls/.test(await page.locator('.fx').innerText()) && (await page.locator('.fx [data-save]').innerText()) === 'Refresh, 3 calls');
    await page.locator('.fx [data-save]').click();
    await said(page, /Looked up authority for 2 sites with 3 DataForSEO calls/);
    await gone(page);

    // One competitor: its own refresh names 2 calls. Remove it.
    await page.getByRole('button', { name: /Fresh\s*fresh\.example/ }).click();
    await page.waitForSelector('.fx-host.fx-open .fx');
    await page.getByRole('button', { name: 'Refresh keywords, 2 calls' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.fx-host').length === 2);
    ok('competitors: one competitor\'s refresh confirm names 2 calls', /up to 2 DataForSEO calls/.test(await page.locator('.fx-host:last-child .fx').innerText()));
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

  // Suggestions not built yet, an empty list, a wrong login, failed reads.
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
    ok('competitors: a wrong login shows the reason on the page', /did not accept the login/.test(await l.page.locator('#content').innerText()));
    await l.ctx.close();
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
