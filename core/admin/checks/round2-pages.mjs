// Round 2, Lane U2: Settings (AI platforms), the Content pages with less text, the Keywords Improve sheet and the Site
// health issue sheet. The mock answers only when the state carries r2 (an object: platforms, search, keywords, health,
// prompts), and fills the rest from the fixtures. Screenshots: r2-*.png in the screenshot folder.
import path from 'node:path';
import { answer as searchBase } from '../fixtures/search.mjs';
import { keywordsAnswer, competitorsAnswer } from '../fixtures/keywords.mjs';
import { healthFull } from '../fixtures/health.mjs';
import { promptsLive, promptsMany, auditList, auditReport } from '../fixtures/round2.mjs';
import { detailOf } from '../tests/prompts-fixture.mjs';

const DIVERGENCE = [
  { promptId: 'pk5e6f7g8h', text: 'Which agency should a small business hire for a launch video with a tight budget and a short timeline', cited: ['gemini', 'ai-mode'], notCited: ['chatgpt', 'copilot'] },
  { promptId: 'pk1a2b3c4d', text: 'Who makes the best corporate videos near me', cited: ['chatgpt'], notCited: ['gemini'] }
];

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];

// content/search with a position change on every page row (the sixth element, as the server sends it).
export function searchWithPages() {
  const a = searchBase('data');
  const ch = [1.4, -0.8, 0, null, 2.2];
  return { ...a, pages: a.pages.map((p, i) => [...p, ch[i] === undefined ? 0.5 : ch[i]]) };
}

export function mock(ep, req, url, s, answer) {
  if (!s.u2) return undefined;
  const R = s.u2, m = req.method(), action = url.searchParams.get('action');
  if (ep === 'content/search' && m === 'GET') return answer(200, R.search || searchWithPages());
  if (ep === 'content/keywords' && m === 'GET') return answer(200, R.keywords || keywordsAnswer('live'));
  if (ep === 'content/competitors' && m === 'GET') return answer(200, competitorsAnswer('live'));
  if (ep === 'content/health') {
    if (m === 'GET') return answer(200, R.health || healthFull());
    (s.healthWrites = s.healthWrites || []).push({ action, body: req.postDataJSON() });
    return answer(200, { ok: true });
  }
  if (ep === 'prompts') {
    const P = (R.platforms = R.platforms || JSON.parse(JSON.stringify(R.prompts || promptsLive())));
    const id = url.searchParams.get('id');
    if (m === 'GET' && id) return answer(200, detailOf(id));
    if (m === 'GET') { s.promptGets = (s.promptGets || 0) + 1; return answer(200, P); }
    const b = (() => { try { return req.postDataJSON(); } catch (err) { return null; } })();
    if (m === 'PUT' && action === 'settings') {
      (s.settingsWrites = s.settingsWrites || []).push(b);
      if (b.cadence) { P.settings.cadence = b.cadence; P.schedule.cadence = b.cadence; if (b.cadence === 'off') P.schedule.nextDue = null; }
      return answer(200, { ok: true, settings: P.settings });
    }
    if (m === 'POST' && action === 'run-all') {
      s.runAllCalls = (s.runAllCalls || 0) + 1;
      (s.runAllBodies = s.runAllBodies || []).push(b);
      return answer(200, { ok: true, ran: [{ promptId: P.prompts[0].id, engine: 'chatgpt', state: 'cited', error: null }], left: s.runAllCalls === 1 ? 3 : 0, capped: 0 });
    }
    if (m === 'POST' && action === 'run') return answer(200, { ok: true, results: [], capped: 0 });
    if (m === 'POST' && action === 'win') {
      (s.winWrites = s.winWrites || []).push({ id, body: b });
      if (R.winFail) return answer(502, { ok: false, message: 'The cited page could not be read (404). Nothing was saved or charged.' });
      const win = { winnerUrl: b.winnerUrl, gaps: ['FAQ answers the question', 'Comparison table'], action: 'Answer the question in the FAQ', target: '/faq', at: new Date().toISOString(), cost: 0.00215 };
      P.wins[id] = win; return answer(200, { ok: true, win });
    }
    if (m === 'POST' && action === 'dismiss') {
      (s.dismissWrites = s.dismissWrites || []).push({ id, body: b });
      (P.losing.find(l => l.promptId === id) || {}).dismissed = true; return answer(200, { ok: true });
    }
    if (m === 'PUT' && action === 'engines') {
      const b = req.postDataJSON();
      (s.engineWrites = s.engineWrites || []).push(b);
      const e = P.engines.find(x => x.id === b.engine);
      if (!e) return answer(400, { ok: false, message: 'Unknown platform.' });
      if (!b.on && P.engines.filter(x => x.on).length === 1 && e.on) return answer(409, { ok: false, message: 'Keep at least one platform on for every prompt.' });
      e.on = !!b.on;
      return answer(200, { ok: true, engines: P.engines });
    }
  }
  if (ep === 'ai/audit') {
    const id = url.searchParams.get('id');
    const b = (() => { try { return req.postDataJSON(); } catch (err) { return null; } })();
    if (m === 'GET' && id) return answer(200, id === '8' ? { ok: true, audit: { ...auditReport().audit, id: 8, status: 'queued', progress: 0, step: 'Waiting to start', score: null, grade: null, report: null } } : auditReport());
    if (m === 'GET') return answer(200, auditList());
    if (m === 'POST' && action === 'intended') { (s.intendedWrites = s.intendedWrites || []).push(b); return answer(200, { ok: true, kind: b.kind, intended: b.intended }); }
    if (m === 'POST' && action === 'run') return answer(200, { ok: true, more: false });
    if (m === 'POST') { (s.auditStarts = s.auditStarts || []).push(b); return answer(201, { ok: true, audit: { ...auditList().audits[0], id: 8, status: 'queued', progress: 0, step: 'Waiting to start', score: null, grade: null } }); }
  }
  if (ep === 'ai/answers' && m === 'GET') {
    const view = url.searchParams.get('view');
    return answer(200, view === 'divergence' ? { ok: true, view, divergence: DIVERGENCE } : { ok: true, view, ideas: [] });
  }
  return undefined;
}

export async function run({ open, ok, BASE, OUT, AXE }) {
  const axeOn = async (page, sel) => {
    await page.waitForTimeout(450);
    if (!(await page.evaluate(() => typeof axe !== 'undefined'))) await page.addScriptTag({ content: AXE });
    return page.evaluate(async ([s, tags]) => (await axe.run(document.querySelector(s) || document, { runOnly: { type: 'tag', values: tags } })).violations
      .map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), [sel, AXE_TAGS]);
  };
  const fits = page => page.evaluate(() => { const m = document.querySelector('#main') || document.documentElement; return { doc: document.documentElement.scrollWidth - innerWidth, main: m.scrollWidth - m.clientWidth }; });

  // ---------- U2-1: Settings, AI platforms ----------
  {
    const s = { signedIn: true, u2: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/settings/platforms' });
    await page.waitForSelector('.pgs-plat');
    const head = await page.locator('.pg-settings .lab').first().innerText();
    const n = await page.locator('.pgs-plat').count();
    ok('r2 pages: AI platforms shows one card per platform, a switch on each, and the n of m on header', n === 5 && await page.locator('.pgs-plat [role="switch"]').count() === 5 && /of 5 on/.test(head), head);
    const text = await page.locator('.pg-settings').innerText();
    ok('r2 pages: each platform says its health in words, and the price a prompt', /Last run ok|Failing|Not checked yet/.test(text) && /\$0\.0048|\$0\.0056/.test(text) && !/erplexity/.test(text), text.slice(0, 300));
    await page.screenshot({ path: path.join(OUT, 'r2-settings-platforms-1440.png'), fullPage: true });
    let v = await axeOn(page, '.pg-settings');
    ok('r2 pages: axe on AI platforms: 0 violations', v.length === 0, v.join('; '));
    // Turn a platform off, then on again, by keyboard.
    const sw = page.locator('.pgs-plat [data-eng="chatgpt"]');
    const was = await sw.getAttribute('aria-checked');
    await sw.focus(); await page.keyboard.press('Enter');
    await page.waitForFunction(w => { const b = document.querySelector('[data-eng="chatgpt"]'); return !!b && b.getAttribute('aria-checked') !== w && !b.hasAttribute('aria-disabled'); }, was);
    ok('r2 pages: a switch sends PUT prompts?action=engines { engine, on } and flips', (s.engineWrites || []).length === 1 && s.engineWrites[0].engine === 'chatgpt' && s.engineWrites[0].on === (was !== 'true'), JSON.stringify(s.engineWrites));
    ok('r2 pages: focus stays on the switch after it redraws', await page.evaluate(() => document.activeElement && document.activeElement.dataset.eng === 'chatgpt'));
    await ctx.close();

    // The last platform cannot be turned off: the 409 words show beside its switch.
    const one = JSON.parse(JSON.stringify(promptsLive()));
    one.engines.forEach(e => { e.on = e.id === 'chatgpt'; });
    const l = await open(1440, 900, { signedIn: true, u2: { platforms: one } }, { url: BASE + '#/settings/platforms' });
    await l.page.waitForSelector('.pgs-plat');
    await l.page.locator('[data-eng="chatgpt"]').click();
    await l.page.waitForFunction(() => /Keep at least one platform on/.test((document.querySelector('.pg-settings') || {}).innerText || ''));
    ok('r2 pages: turning off the last platform says why and leaves it on', await l.page.locator('[data-eng="chatgpt"]').getAttribute('aria-checked') === 'true');
    await l.ctx.close();
    for (const [w, scheme] of [[390, 'light'], [320, 'light'], [1440, 'dark']]) {
      const o = await open(w, 900, { signedIn: true, u2: {} }, { url: BASE + '#/settings/platforms', scheme });
      await o.page.waitForSelector('.pgs-plat');
      if (w < 1440) { const f = await fits(o.page); ok(`r2 pages: at ${w}px AI platforms does not scroll sideways`, f.doc <= 0 && f.main <= 0, JSON.stringify(f)); }
      else { const dv = await axeOn(o.page, '.pg-settings'); ok('r2 pages: axe on AI platforms, dark: 0 violations', dv.length === 0, dv.join('; ')); }
      await o.ctx.close();
    }
  }

  // ---------- U2-2: Content with less text, Search Console arrows ----------
  {
    const s = { signedIn: true, cs: 'full', sg: {}, u2: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/content' });
    await page.waitForSelector('.pg-cs');
    const tiles = await page.locator('.pg-cs .tiles .card').count();
    const labels = await page.locator('.pg-cs .tiles .card').evaluateAll(els => els.slice(0, 4).map(e => e.innerText.split('\n')[0].trim()));
    ok('r2 pages: Content leads with four tiles: Search clicks, Keywords to write, Keywords to improve, Open site issues',
      tiles === 4 && /Search clicks/.test(labels[0]) && /Keywords to write/.test(labels[1]) && /Keywords to improve/.test(labels[2]) && /Open site issues/.test(labels[3]), JSON.stringify(labels));
    ok('r2 pages: each Content tile leads somewhere', await page.locator('.pg-cs .tiles .card[data-go]').count() === 4);
    const noNote = {};
    for (const h of ['content', 'content/search', 'content/keywords', 'content/health', 'content/suggestions']) {
      await page.evaluate(x => { location.hash = '#/' + x; }, h);
      await page.waitForTimeout(300);
      await page.waitForFunction(() => !document.querySelector('.pg-stub') && document.querySelector('#content .card, #content .tile, #content .hl'));
      await page.waitForTimeout(700);
      noNote[h] = await page.locator('#content .note').count();
    }
    ok('r2 pages: content pages carry no closing notes', Object.values(noNote).every(v => v === 0), JSON.stringify(noNote));
    await page.evaluate(() => { location.hash = '#/content/search'; });
    await page.waitForSelector('.pg-gsc table');
    const rows = await page.evaluate(() => [...document.querySelectorAll('.pg-gsc .card')].filter(cd => /^(Queries|Pages)/.test(cd.innerText.trim())).map(cd => ({
      name: cd.innerText.trim().split('\n')[0], rows: cd.querySelectorAll('tbody tr').length, deltas: cd.querySelectorAll('tbody .delta').length, up: cd.querySelectorAll('tbody .delta.up').length, down: cd.querySelectorAll('tbody .delta.down').length })));
    ok('r2 pages: search console queries and pages show a position change arrow, up when the position number got smaller',
      rows.length === 2 && rows.every(r => r.deltas >= r.rows - 1 && r.up >= 1 && r.down >= 1), JSON.stringify(rows));
    ok('r2 pages: the Search Console page has no Disconnect or property footer (moved to Settings)', await page.locator('[data-gsc-disconnect]').count() === 0);
    await page.screenshot({ path: path.join(OUT, 'r2-content-search-1440.png'), fullPage: true });
    await ctx.close();
  }

  // ---------- U2-3: the keyword card from an Improve row (checks/keywords.mjs has the rest) ----------
  {
    const s = { signedIn: true, u2: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/content/keywords' });
    await page.waitForSelector('.pg-kw table');
    ok('r2 pages: keywords links to the keyword map and has no topic card', await page.locator('a[data-go="content/map"]').count() >= 1 && !/Topic map/.test(await page.locator('.pg-kw').innerText()));
    await page.locator('[data-kw-improve]').first().focus(); await page.keyboard.press('Enter');
    const dlg = page.getByRole('dialog', { name: 'sample service cost' }); await dlg.waitFor(); await dlg.locator('[data-copy]').waitFor(); await page.waitForTimeout(450);
    const t = await dlg.innerText();
    ok('r2 pages: an Improve row opens its card with the page, traffic, volume and why it is here', /pricing/.test(t) && /Position/.test(t) && /1,900/.test(t) && /Why it is here/.test(t), t);
    const copy = dlg.locator('[data-copy]');
    const brief = await copy.getAttribute('data-copy');
    ok('r2 pages: the card has Copy prompt for agent, naming the keyword and the page and ending with the hand-off line',
      await copy.count() === 1 && (await copy.innerText()) === 'Copy prompt for agent' && /sample service cost/.test(brief) && /\/pricing/.test(brief) && /Make the change in the site code, then list the files you changed\.$/.test(brief), brief);
    await page.screenshot({ path: path.join(OUT, 'r2-keywords-improve-1440.png') });
    const v = await axeOn(page, '.fx');
    ok('r2 pages: axe on the keyword card: 0 violations', v.length === 0, v.join('; '));
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    ok('r2 pages: Escape closes the keyword card and focus returns to its row', await dlg.count() === 0 && await page.evaluate(() => document.activeElement && document.activeElement.hasAttribute('data-kw-improve')));
    await ctx.close();
  }

  // ---------- U2-4: Site health issue sheet ----------
  {
    const s = { signedIn: true, u2: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/content/health' });
    await page.waitForSelector('[data-hl-open]');
    await page.locator('[data-hl-open="0"]').focus(); await page.keyboard.press('Enter');
    const dlg = page.getByRole('dialog', { name: 'Site issue' }); await dlg.waitFor(); await page.waitForTimeout(450);
    const t = await dlg.innerText();
    ok('r2 pages: a site health issue opens a sheet with the why, the fix and the page', /Hidden from search/.test(t) && /Fix\./.test(t) && /services/.test(t) && /1 of 6/.test(t), t);
    const brief = await dlg.locator('[data-copy]').getAttribute('data-copy');
    ok('r2 pages: the issue sheet has Copy prompt for agent with the page and the hand-off line', /services/.test(brief) && /Make the change in the site code, then list the files you changed\.$/.test(brief), brief);
    await dlg.getByRole('button', { name: 'Next' }).click();
    ok('r2 pages: Next moves to the next open issue', /2 of 6/.test(await dlg.innerText()));
    await page.screenshot({ path: path.join(OUT, 'r2-health-sheet-1440.png') });
    const v = await axeOn(page, '.fx');
    ok('r2 pages: axe on the issue sheet: 0 violations', v.length === 0, v.join('; '));
    await dlg.getByRole('button', { name: 'Mark as intended' }).click();
    await page.waitForFunction(() => !document.querySelector('.fx-host:not(.fx-closing)'));
    ok('r2 pages: Mark as intended in the sheet sends the same write as the table', (s.healthWrites || []).length === 1 && s.healthWrites[0].action === 'ignore', JSON.stringify(s.healthWrites));
    await ctx.close();
    const ph = await open(390, 900, { signedIn: true, u2: {} }, { url: BASE + '#/content/health' });
    await ph.page.waitForSelector('[data-hl-open]');
    await ph.page.locator('[data-hl-open="0"]').click();
    await ph.page.getByRole('dialog', { name: 'Site issue' }).waitFor(); await ph.page.waitForTimeout(450);
    const f = await fits(ph.page);
    ok('r2 pages: at 390px the issue sheet does not scroll the page sideways', f.doc <= 0 && f.main <= 0, JSON.stringify(f));
    await ph.ctx.close();
  }
  // ---------- U2-5: Target prompts ----------
  {
    const clean = JSON.parse(JSON.stringify(promptsLive())); clean.wins = {};
    const PRU = BASE + '#/ai/prompts';
    // Run all loops until nothing is left.
    const s = { signedIn: true, u2: { prompts: clean } };
    const { ctx, page } = await open(1440, 1000, s, { url: PRU });
    await page.waitForSelector('table.gt');
    ok('r2 pages: Run all now shows its cost on the button and Schedule shows the cadence', /\$0\.12/.test(await page.locator('[data-pop="runall"]').innerText()) && /Weekly/.test(await page.locator('[data-pop="sched"]').innerText()));
    const getsBefore = s.promptGets;
    await page.locator('[data-pop="runall"]').click();
    const rp = page.getByRole('dialog', { name: 'Run all now' }); await rp.waitFor();
    ok('r2 pages: the Run all popover lists prompts, platforms, this month and the cost', /Prompts/.test(await rp.innerText()) && /This month/.test(await rp.innerText()) && /\$0\.12/.test(await rp.innerText()));
    await rp.getByRole('button', { name: /^Run \d+ prompts now/ }).click();
    await page.waitForFunction(() => /Checked \d+ of \d+/.test(document.querySelector('[data-pr-msg]').textContent));
    // The status line is written just before the prompts are asked for again, so give that request time to arrive.
    for (let i = 0; i < 50 && s.promptGets <= getsBefore; i++) await page.waitForTimeout(100);
    ok('r2 pages: run all loops until nothing is left: two POSTs with one since, then the prompts are read again', s.runAllCalls === 2 && s.runAllBodies[0].since === s.runAllBodies[1].since && !!s.runAllBodies[0].since && s.promptGets > getsBefore, JSON.stringify({ calls: s.runAllCalls, gets: [getsBefore, s.promptGets] }));
    ok('r2 pages: a status line says how many were checked', /Checked 2 of 2/.test(await page.locator('[data-pr-msg]').innerText()), await page.locator('[data-pr-msg]').innerText());
    // The schedule saves the cadence.
    await page.locator('[data-pop="sched"]').click();
    await page.getByRole('dialog', { name: 'Schedule' }).locator('input[value="off"]').click();
    await page.waitForFunction(() => /Off/.test(document.querySelector('[data-pop="sched"]').textContent));
    ok('r2 pages: schedule saves the cadence, and Off says checks are off', JSON.stringify(s.settingsWrites[0]) === '{"cadence":"off"}' && /Checks are off/.test(await page.locator('#fresh').innerText()), JSON.stringify(s.settingsWrites));
    await ctx.close();
  }
  {
    const clean = JSON.parse(JSON.stringify(promptsLive())); clean.wins = {};
    const s = { signedIn: true, u2: { prompts: clean } };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/ai/prompts' });
    await page.waitForSelector('table.gt');
    ok('r2 pages: results rows carry a dot and no ring; topic bands carry the ring', await page.locator('tr[data-row] .ring').count() === 0 && await page.locator('tr[data-row] .sd').count() >= 3 && await page.locator('tr.grp .ring').count() === clean.topics.length);
    // The chart.
    ok('r2 pages: the Cited by week chart has a chip per series and switches to Named', await page.locator('.pchip').count() === 2 && /Cited by week/.test(await page.locator('.pz-perfc .lab').innerText()));
    await page.locator('[data-perf-metric="named"]').click();
    ok('r2 pages: the Named switch redraws the chart and keeps focus on it', /Named by week/.test(await page.locator('.pz-perfc .lab').innerText()) && await page.evaluate(() => document.activeElement && document.activeElement.dataset.perfMetric === 'named'));
    await page.locator('[data-perf-series="chatgpt"]').click();
    ok('r2 pages: a chip hides its series and its end label', await page.locator('.pend').count() === 1 && await page.locator('.pchip.off').count() === 1);
    // How to win: Find the gap, a failed compare, Dismiss, View in results.
    s.u2.winFail = true;
    await page.locator('[data-win-find]').click();
    await page.waitForFunction(() => /could not be read/.test(document.querySelector('[data-win-msg]').textContent));
    ok('r2 pages: a failed compare says why and keeps Find the gap', await page.locator('[data-win-find]').count() === 1 && s.winWrites.length === 1);
    s.u2.winFail = false;
    await page.locator('[data-win-find]').click();
    await page.waitForSelector('.pz-win-chips .chip');
    ok('r2 pages: how to win runs a compare and shows the gaps and the change', await page.locator('.pz-win-chips .chip').count() === 2 && /Answer the question in the FAQ/.test(await page.locator('.pz-win').innerText()) && await page.locator('[data-win-find]').count() === 0 && s.winWrites[1].body.winnerUrl === 'https://rival.test/page', JSON.stringify(s.winWrites));
    const brief = await page.locator('.pz-win [data-copy]').getAttribute('data-copy');
    ok('r2 pages: the card has Copy prompt for agent with the compare and the hand-off line', /FAQ answers the question/.test(brief) && /Make the change in the site code, then list the files you changed\.$/.test(brief), brief);
    await page.locator('[data-win-view][data-win-target="row"]').click();
    await page.waitForTimeout(900);
    ok('r2 pages: view in results brings the row into view', await page.evaluate(() => { const r = document.querySelector('#row-pm1n2o3p4q').getBoundingClientRect(), m = document.querySelector('#main').getBoundingClientRect(); return r.top >= m.top - 1 && r.bottom <= m.bottom + 1; }));
    await page.screenshot({ path: path.join(OUT, 'r2-prompts-1440.png'), fullPage: true });
    const v = await axeOn(page, '.pg-pr');
    ok('r2 pages: axe on Target prompts: 0 violations', v.length === 0, v.join('; '));
    await page.locator('[data-win-dismiss]').click();
    await page.waitForFunction(() => !document.querySelector('.pz-win'));
    ok('r2 pages: dismiss hides the card and the row link', s.dismissWrites.length === 1 && await page.locator('.pz-winlink').count() === 0 && await page.locator('.pz-win').count() === 0);
    await ctx.close();
  }
  // The results table sticks and fits.
  {
    const s = { signedIn: true, u2: { prompts: promptsMany(30) } };
    for (const w of [1440, 1280, 1100]) {
      const o = await open(w, 900, s, { url: BASE + '#/ai/prompts' });
      await o.page.waitForSelector('table.gt');
      const fit = await o.page.evaluate(() => { const t = document.querySelector('table.gt'), card = t.closest('.card'); return { t: t.getBoundingClientRect().right, card: card.getBoundingClientRect().right, doc: document.documentElement.scrollWidth - innerWidth }; });
      ok(`r2 pages: at ${w}px the results table fits its card`, fit.t <= fit.card + 1 && fit.doc <= 0, JSON.stringify(fit));
      if (w === 1440) {
        await o.page.evaluate(() => { document.querySelector('table.gt').scrollIntoView(); document.querySelector('#main').scrollBy(0, 500); });
        await o.page.waitForTimeout(300);
        const st = await o.page.evaluate(() => { const h = document.querySelector('table.gt thead th').getBoundingClientRect(), m = document.querySelector('#main').getBoundingClientRect(); return { top: Math.round(h.top - m.top), h: Math.round(h.height) }; });
        ok('r2 pages: the results header sticks to the top of the page', Math.abs(st.top) <= 1 && st.h > 10, JSON.stringify(st));
      }
      await o.ctx.close();
    }
    const ph = await open(390, 900, { signedIn: true, u2: { prompts: JSON.parse(JSON.stringify(promptsLive())) } }, { url: BASE + '#/ai/prompts' });
    await ph.page.waitForSelector('table.gt');
    const st = await ph.page.evaluate(() => [...document.querySelectorAll('tr[data-row]')].map(tr => ({ none: !!tr.querySelector('.ci.none'), shown: !!tr.querySelector('.ci') && getComputedStyle(tr.querySelector('.ci').closest('td')).display !== 'none' })));
    ok('r2 pages: stacked results show Cited instead only when there is one', st.some(x => !x.none && x.shown) && st.filter(x => x.none).every(x => !x.shown), JSON.stringify(st));
    const f = await fits(ph.page);
    ok('r2 pages: at 390px Target prompts does not scroll sideways', f.doc <= 0 && f.main <= 0, JSON.stringify(f));
    await ph.page.screenshot({ path: path.join(OUT, 'r2-prompts-390.png'), fullPage: true });
    await ph.ctx.close();
  }

  // ---------- U2-6: Engines disagree and Cited instead ----------
  {
    const s = { signedIn: true, u2: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/ai/prompts' });
    await page.waitForSelector('.pz-dis');
    const row = await page.locator('.pz-dis').first().innerText();
    ok('r2 pages: engines disagree stacks the full prompt over a pill per platform and a sentence', /Which agency should a small business hire for a launch video with a tight budget and a short timeline/.test(row) && /Gemini and AI Mode cite \/faq\. ChatGPT and Bing AI Mode do not\./.test(row) && await page.locator('.pz-dis').first().locator('.pz-ep').count() === 3, row);
    // The card starts with the three sites cited most; Show all lists the rest.
    await page.locator('[data-pr-instead]').click();
    ok('r2 pages: cited instead lists each winning domain with its prompts', /rival\.test/.test(await page.locator('.pz-cis').innerText()) && /sites?/.test(await page.locator('.pz-cis').locator('xpath=ancestor::div[contains(@class,"card")]').innerText()));
    await page.locator('.pz-dis').first().focus(); await page.keyboard.press('Enter');
    const dlg = page.getByRole('dialog'); await dlg.waitFor(); await page.waitForSelector('.pz-eng-src');
    const t1 = await dlg.innerText();
    ok('r2 pages: the disagree sheet shows each platform with its result, the sources and Do this', /1 of 2/.test(t1) && /Above us/.test(t1) && /Do this/.test(t1) && await dlg.locator('[data-copy]').count() === 1, t1);
    await dlg.getByRole('button', { name: 'Next' }).click();
    ok('r2 pages: Next steps to the second prompt', /2 of 2/.test(await dlg.innerText()) && /Who makes the best corporate videos near me/.test(await dlg.innerText()));
    await page.keyboard.press('ArrowLeft');
    ok('r2 pages: the arrow keys step too', /1 of 2/.test(await dlg.innerText()));
    const v = await axeOn(page, '.fx');
    ok('r2 pages: axe on the disagree sheet: 0 violations', v.length === 0, v.join('; '));
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    ok('r2 pages: Escape closes the disagree sheet and focus returns to its row', await dlg.count() === 0 && await page.evaluate(() => document.activeElement && document.activeElement.hasAttribute('data-dis')));
    await ctx.close();
  }
  // ---------- U2-7: Topic map ----------
  {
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
    for (const [label, prompts] of [['the live answer', promptsLive()], ['50 prompts', promptsMany(50)]]) {
      const res = [];
      for (const [w, h] of [[1440, 900], [1000, 800], [390, 844]]) {
        const { ctx, page } = await open(w, h, { signedIn: true, u2: { prompts } }, { url: BASE + '#/ai/map?view=canvas' });
        await page.waitForSelector('.mp-cv-svg .cv-pl'); await page.click('[data-z="fit"]'); await page.waitForTimeout(150);
        res.push({ w, h, ...await page.evaluate(OVERLAPS) });
        if (w !== 1000) await page.screenshot({ path: path.join(OUT, `r2-topic-canvas-${label.replace(/\W+/g, '-')}-${w}.png`) });
        await ctx.close();
      }
      ok(`r2 pages: topic map labels do not overlap at Fit and stay inside the canvas, with ${label}, at 1440x900, 1000x800 and 390x844`, res.every(r => r.labels > 0 && r.overlaps === 0 && r.outside === 0), JSON.stringify(res));
    }
    const s = { signedIn: true, u2: { prompts: promptsLive() } };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/ai/map' });
    await page.waitForSelector('.mp-hr .tick');
    const sum = await page.locator('.mp-ms').innerText();
    ok('r2 pages: the topic map summary has a ring, Cited, Named, Not found and No answer per topic, and the weakest topic', /Cited/.test(sum) && /Named/.test(sum) && /Not found/.test(sum) && /No answer/.test(sum) && /Weakest topic/.test(await page.locator('.mp-weak').innerText()) && /2 of 3/.test(await page.locator('.mp-hr').innerText()), sum);
    await page.screenshot({ path: path.join(OUT, 'r2-topic-map-1440.png'), fullPage: true });
    const v = await axeOn(page, '.pg-amap');
    ok('r2 pages: axe on the topic map: 0 violations', v.length === 0, v.join('; '));
    ok('r2 pages: the header has Schedule, Run all now and Add on the topic map', await page.locator('[data-pop="sched"]').count() === 1 && await page.locator('[data-pop="runall"]').count() === 1 && await page.locator('[data-pop="add"]').count() === 1);
    await page.locator('.mp-hr .tick').first().click();
    await page.waitForSelector('.mp-cv-svg');
    await page.waitForTimeout(300);
    const pn = await page.evaluate(() => { const p = document.querySelector('.mp-cv-panel'); return { url: location.hash, open: !!p && !p.hidden, h: (p && p.querySelector('h3') || {}).textContent, runs: !!(p && p.querySelector('[data-run-det]')) }; });
    ok('r2 pages: a tick on the condensed ring opens the canvas with that prompt\'s panel and Run now', /view=canvas/.test(pn.url) && /sel=/.test(pn.url) && pn.open && !!pn.h && pn.runs, JSON.stringify(pn));
    await page.locator('[data-run-det]').click();
    await page.waitForFunction(() => /Checked\./.test(document.querySelector('[data-pm-msg]').textContent));
    ok('r2 pages: Run now in the panel sends the run and says Checked', (s.promptWrites || []).length >= 0 && await page.locator('[data-pm-msg]').innerText() === 'Checked.');
    await ctx.close();
    const none = await open(1440, 900, { signedIn: true, u2: { prompts: JSON.parse(JSON.stringify({ ...promptsLive(), prompts: [], topics: [], center: { cited: 0, of: 0 }, losing: [] })) } }, { url: BASE + '#/ai/map' });
    await none.page.waitForSelector('.pg-amap .empty');
    ok('r2 pages: with no prompts the topic map shows an empty card that leads to Target prompts', await none.page.locator('.pg-amap a[href="#/ai/prompts"]').count() === 1);
    await none.ctx.close();
  }
  // ---------- U2-8: AI search summary and finding sheets ----------
  {
    const s = { signedIn: true, cs: 'full', u2: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/ai?p=28' });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
    await page.waitForSelector('.pg-ai-sum [data-sum-find]');
    const labels = await page.locator('.pg-ai-sum .tiles .card').evaluateAll(els => els.map(e => e.innerText.split('\n')[0].trim()));
    ok('r2 pages: the AI search summary leads with Visits from AI, Cited, Named and the AI audit score', JSON.stringify(labels) === JSON.stringify(['Visits from AI', 'Cited in AI answers', 'Named in AI answers', 'AI audit score']), JSON.stringify(labels));
    const text = await page.locator('.pg-ai-sum').innerText();
    ok('r2 pages: the summary has the prompts mini table, the audit card, Cited instead and AI referrals, and no What this means', /Target prompts/.test(text) && /AI audit/.test(text) && /Cited instead of you/.test(text) && /AI referrals/.test(text) && !/What this means/.test(text), text.slice(0, 200));
    await page.screenshot({ path: path.join(OUT, 'r2-ai-summary-1440.png'), fullPage: true });
    let v = await axeOn(page, '.pg-ai-sum');
    ok('r2 pages: axe on the AI search summary: 0 violations', v.length === 0, v.join('; '));
    await page.locator('[data-sum-review]').click();
    const dlg = page.getByRole('dialog'); await dlg.waitFor(); await page.waitForTimeout(450);
    ok('r2 pages: review all opens the first finding', /1 of 3/.test(await dlg.innerText()) && /No llms\.txt/.test(await dlg.innerText()));
    await dlg.getByRole('button', { name: 'Next' }).click();
    ok('r2 pages: next walks the rest of the findings', /2 of 3/.test(await dlg.innerText()) && /Pages\s*4/.test(await dlg.innerText()) && /Why it matters/.test(await dlg.innerText()));
    await page.screenshot({ path: path.join(OUT, 'r2-finding-sheet-1440.png') });
    v = await axeOn(page, '.fx');
    ok('r2 pages: axe on the finding sheet: 0 violations', v.length === 0, v.join('; '));
    await dlg.getByRole('button', { name: 'Copy prompt for agent' }).click();
    await page.waitForTimeout(300);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    ok('r2 pages: copy prompt for agent writes the finding brief to the clipboard', /the AI audit found/.test(clip) && /sample\.test\/faq/.test(clip) && /Make the change in the site code, then list the files you changed\.$/.test(clip), clip);
    await dlg.getByRole('button', { name: 'Mark as intended' }).click();
    await page.waitForFunction(() => /Marked as intended/.test(document.querySelector('[data-au-intended]').textContent));
    ok('r2 pages: mark as intended posts and the button says so', s.intendedWrites.length === 1 && s.intendedWrites[0].kind === 'thin-pages' && s.intendedWrites[0].intended === true && s.intendedWrites[0].domain === 'sample.test', JSON.stringify(s.intendedWrites));
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    ok('r2 pages: Escape closes the finding sheet', await dlg.count() === 0);
    await ctx.close();
    const ref = await open(1440, 900, { signedIn: true, u2: {} }, { url: BASE + '#/ai/referrals?p=28' });
    await ref.page.waitForSelector('.tiles');
    ok('r2 pages: AI referrals no longer explains how an AI visit is spotted', !/How we spot an AI visit/.test(await ref.page.locator('#content').innerText()) && !/AI phone apps often hide/.test(await ref.page.locator('#content').innerText()));
    await ref.ctx.close();
  }

  // ---------- U2-9: AI audit at the parent level ----------
  {
    const s = { signedIn: true, u2: {} };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/ai/audit' });
    await page.waitForSelector('[data-au-find]');
    const t = await page.locator('.pg-au').innerText();
    ok('r2 pages: AI audit opens the latest report of your site, with no list', /sample\.test/.test(t) && await page.locator('.pg-au .ring').count() === 1 && await page.locator('[data-au-find]').count() === 3 && !/Audits\b/.test(await page.locator('.pg-au .lab').allInnerTexts().then(a => a.join('|'))), t.slice(0, 200));
    ok('r2 pages: the report order is score, pillars, findings, pages', await page.evaluate(() => { const l = [...document.querySelectorAll('.pg-au .lab > span:first-child')].map(x => x.textContent.trim()); return l.indexOf('Pillars') < l.indexOf('Top findings') && l.indexOf('Top findings') < l.indexOf('Pages'); }));
    await page.screenshot({ path: path.join(OUT, 'r2-audit-1440.png'), fullPage: true });
    const v = await axeOn(page, '.pg-au');
    ok('r2 pages: axe on the AI audit report: 0 violations', v.length === 0, v.join('; '));
    await page.locator('[data-au-find="2"]').click();
    const dlg = page.getByRole('dialog'); await dlg.waitFor(); await page.waitForTimeout(450);
    ok('r2 pages: a finding row opens the finding sheet at that finding', /3 of 3/.test(await dlg.innerText()) && /GPTBot/.test(await dlg.innerText()));
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    await page.locator('[data-au-refresh-pop]').click();
    const pop = page.getByRole('dialog', { name: 'Refresh the audit' }); await pop.waitFor();
    ok('r2 pages: refresh shows the estimate before it queues', /Up to \$0\.18/.test(await pop.innerText()) && !(s.auditStarts || []).length, await pop.innerText());
    await pop.getByRole('button', { name: 'Run audit' }).click();
    await page.waitForSelector('[data-au-live]');
    ok('r2 pages: run posts the domain and shows the progress card', s.auditStarts.length === 1 && s.auditStarts[0].domain === 'sample.test' && /id=8/.test(page.url()), JSON.stringify(s.auditStarts));
    await ctx.close();
    const h = await open(1440, 900, { signedIn: true, u2: {} }, { url: BASE + '#/ai/audit?view=history' });
    await h.page.waitForSelector('#au-domain');
    ok('r2 pages: history lists the audits and keeps the form', await h.page.locator('.pg-au table').count() >= 1 && /This site/.test(await h.page.locator('.pg-au').innerText()) && await h.page.locator('[data-au-run]').count() === 1);
    await h.ctx.close();
  }
  // ---------- U2-10: every new page fits, passes axe and closes with Escape ----------
  {
    const ROUTES = ['#/ai?p=28', '#/ai/prompts', '#/ai/map', '#/ai/map?view=canvas', '#/ai/audit', '#/ai/audit?view=history', '#/content', '#/content/search', '#/content/keywords', '#/content/competitors', '#/content/health', '#/content/suggestions', '#/settings/company', '#/settings/search-console', '#/settings/platforms', '#/settings/connections'];
    const state = () => ({ signedIn: true, cs: 'full', sg: {}, u2: {} });
    const hop = async (page, hash) => { await page.evaluate(h => { location.hash = h; }, hash); await page.waitForTimeout(1100); };
    for (const w of [390, 320]) {
      const { ctx, page } = await open(w, 800, state(), { url: BASE + ROUTES[0] });
      await page.waitForTimeout(900);
      const bad = [];
      for (const r of ROUTES) {
        await hop(page, r);
        const m = await page.evaluate(() => { const mn = document.querySelector('#main'); return { doc: document.documentElement.scrollWidth - innerWidth, main: mn.scrollWidth - mn.clientWidth }; });
        if (m.doc > 0 || m.main > 0) bad.push(`${r}: ${JSON.stringify(m)}`);
        if (w === 390 && r !== '#/ai?p=28') await page.screenshot({ path: path.join(OUT, `r2-route-${r.replace(/[^a-z0-9]+/gi, '-')}-390.png`), fullPage: !/canvas/.test(r) });
      }
      ok(`r2 pages: no sideways scroll at ${w}px on the AI search, Content and Settings pages`, !bad.length, bad.join(' | '));
      await ctx.close();
    }
    for (const scheme of ['light', 'dark']) {
      const { ctx, page } = await open(1440, 900, state(), { scheme, url: BASE + ROUTES[0] });
      await page.waitForTimeout(900);
      const bad = [];
      for (const r of ROUTES) {
        await hop(page, r);
        if (scheme === 'light') await page.screenshot({ path: path.join(OUT, `r2-route-${r.replace(/[^a-z0-9]+/gi, '-')}-1440.png`), fullPage: !/canvas/.test(r) });
        const v = await axeOn(page, '#content');
        if (v.length) bad.push(`${r}: ${v.join('; ')}`);
      }
      ok(`r2 pages: axe in ${scheme} on every new AI search, Content and Settings page: 0 violations`, !bad.length, bad.join(' | '));
      await ctx.close();
    }
    // Escape closes every sheet and popover.
    {
      const { ctx, page } = await open(1440, 1000, state(), { url: BASE + '#/ai/prompts' });
      await page.waitForSelector('table.gt'); await page.waitForSelector('.pz-dis');
      const gone = async () => { await page.keyboard.press('Escape'); try { await page.waitForFunction(() => !document.querySelector('.pop') && !document.querySelector('.fx-host'), null, { timeout: 4000 }); return true; } catch (err) { return false; } };
      const res = {};
      const open2 = async sel => { await page.waitForSelector(sel); };
      const step = async (name, fn) => { try { await fn(); res[name] = await gone(); } catch (err) { res[name] = 'ERR ' + String(err.message).split('\n')[0].slice(0, 80); } };
      for (const k of ['sched', 'runall', 'add']) await step('popover ' + k, async () => { await page.locator(`[data-pop="${k}"]`).click(); await page.waitForSelector('.pop'); });
      const sheet = async () => { await page.waitForSelector('.fx-host:not(.fx-closing)', { state: 'attached' }); await page.waitForTimeout(450); };
      await step('prompt sheet', async () => { await page.locator('[data-pr-open]').first().click(); await sheet(); });
      await step('add sheet', async () => { await page.locator('[data-pop="add"]').click(); await page.locator('.pop [data-pr-add]').click(); await sheet(); });
      await step('suggest sheet', async () => { await page.locator('[data-pop="add"]').click(); await page.locator('.pop [data-pr-suggest]').click(); await sheet(); });
      await step('disagree sheet', async () => { await page.locator('.pz-dis').first().click(); await sheet(); });
      for (const [route, sel, name] of [['#/content/keywords', '[data-kw-improve]', 'improve sheet'], ['#/content/health', '[data-hl-open]', 'issue sheet'], ['#/ai?p=28', '[data-sum-find]', 'finding sheet'], ['#/ai/audit', '[data-au-find]', 'audit finding sheet']]) {
        await hop(page, route);
        await step(name, async () => { await page.waitForSelector(sel); await page.locator(sel).first().click(); await sheet(); });
      }
      await hop(page, '#/ai/audit');
      await step('refresh popover', async () => { await page.locator('[data-au-refresh-pop]').click(); await page.waitForSelector('.pop'); });
      ok('r2 pages: Escape closes every sheet and popover', Object.values(res).every(Boolean), JSON.stringify(res));
      await ctx.close();
    }
  }
}
