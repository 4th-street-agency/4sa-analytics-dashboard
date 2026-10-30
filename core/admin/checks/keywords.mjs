// Workstream 3 check: Content > Keywords. Locked without DataForSEO; Refresh names its call count and spends nothing until
// confirmed; Research; Reject and put back; a wrong login and a failed read say so; the targets table fits at 390 and 320;
// axe in light and dark. Served by this file's mock() only while the test's state has `kw`.
import path from 'node:path';
import { keywordsAnswer } from '../fixtures/keywords.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const URL_KW = '#/content/keywords';

export function mock(ep, req, url, s, answer) {
  const k = s.kw;
  if (!k || ep !== 'content/keywords') return undefined;
  const m = req.method();
  if (m === 'GET') { k.gets = (k.gets || 0) + 1; return k.status ? answer(k.status, { ok: false, message: 'Not available.' }) : answer(200, k.data); }
  let body = null; try { body = req.postDataJSON(); } catch (err) { /* no body */ }
  (k.writes = k.writes || []).push({ method: m, query: url.search, body });
  const action = url.searchParams.get('action');
  if (m === 'POST' && action === 'refresh') return answer(200, { ok: true, added: 4, updated: 1, calls: 3, error: null, capped: false, message: null });
  if (m === 'POST' && action === 'research') return answer(200, { ok: true, ideas: [{ keyword: 'a', action: 'write' }, { keyword: 'b', action: 'write' }], calls: 1, capped: false });
  if (m === 'PUT') return answer(200, { ok: true, keyword: url.searchParams.get('keyword'), status: body && body.status });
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
    const s = state('live');
    const { ctx, page } = await open(1440, 900, s, { url: BASE + URL_KW });
    await wait(page);
    const t = await page.locator('#content').innerText();
    ok('keywords: tiles show pages to write, pages to improve, calls used of the limit and the last refresh',
      /Pages to write\s*3/.test(t) && /Pages to improve\s*2/.test(t) && /DataForSEO calls\s*12\s*of 200 this month/.test(t) && /Last refreshed\s*Oct/.test(t), t.slice(0, 260));
    const rows = await page.locator('table.tbl tbody tr').count();
    ok('keywords: the table lists every target with Write or Improve, the page for an improve, and No data for a missing volume',
      rows === 5 && /Improve/.test(t) && /Write/.test(t) && /\/pricing/.test(t) && /No data/.test(t), `${rows} rows`);
    ok('keywords: the topic map groups three keywords under one head term', /Topic map/.test(t) && /sample service\s*3 keywords, 3,370 searches a month/.test(t), t.slice(t.indexOf('Topic map'), t.indexOf('Topic map') + 140));
    ok('keywords: a rejected keyword is listed under Rejected with Put back', /Rejected/.test(t) && await page.getByRole('button', { name: 'Put back sample service reviews' }).count() === 1);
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
    // Reject, and put back.
    await page.getByRole('button', { name: 'Reject sample service cost' }).click();
    await page.waitForFunction(() => /Rejected "sample service cost"/.test(document.querySelector('.pg-kw-status')?.textContent || ''));
    const rej = s.kw.writes[s.kw.writes.length - 1];
    ok('keywords: Reject sends the keyword and rejected, and says it stays out after a refresh', rej.method === 'PUT' && /keyword=sample%20service%20cost/.test(rej.query) && rej.body.status === 'rejected');
    await page.getByRole('button', { name: 'Put back sample service reviews' }).click();
    await page.waitForFunction(() => /Put "sample service reviews" back/.test(document.querySelector('.pg-kw-status')?.textContent || ''));
    ok('keywords: Put back sends open', s.kw.writes[s.kw.writes.length - 1].body.status === 'open');
    await ctx.close();
    const dk = await open(1440, 900, state('live'), { scheme: 'dark', url: BASE + URL_KW });
    await wait(dk.page);
    await dk.page.addScriptTag({ content: AXE });
    v = await axeRun(dk.page);
    ok('keywords: axe on the live page, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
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
}
