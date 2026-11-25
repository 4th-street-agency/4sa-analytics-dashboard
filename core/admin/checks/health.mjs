// Workstream 4: Site health (content/health) and the AI audit (ai/audit). Mocks answer only when the state carries
// health (Site health) or audit (the AI audit), so other sections see the router stubs.
import fs from 'node:fs';
import path from 'node:path';
import { healthFull, healthEmpty, auditList, auditDone, auditRunning } from '../fixtures/health.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
const wide = page => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
// The whole page in one picture: the dashboard scrolls inside its own frame, so the viewport grows to fit, then shrinks back.
async function shot(page, file) {
  const size = page.viewportSize();
  const h = await page.evaluate(() => { const els = [document.documentElement, ...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 4 && getComputedStyle(e).overflowY !== 'visible'); els.forEach(e => { e.scrollTop = 0; }); return Math.max(innerHeight, ...els.map(e => e.scrollHeight + (innerHeight - e.clientHeight))); });
  await page.setViewportSize({ width: size.width, height: Math.min(h + 24, 12000) });
  await page.waitForTimeout(300);
  await page.screenshot({ path: file });
  await page.setViewportSize(size);
}
const smallTargets = page => page.evaluate(() => [...document.querySelectorAll('#content button, #content a, #content input, #content summary')]
  .filter(el => el.getClientRects().length && !el.closest('[hidden]')).map(el => { const r = el.getBoundingClientRect(); return { t: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }; })
  .filter(x => x.w < 24 || x.h < 24));

export function mock(ep, req, url, s, answer) {
  if (ep === 'content/health' && s.health) {
    if (req.method() === 'GET') { s.healthGets = (s.healthGets || 0) + 1; return answer(200, s.healthAnswer || healthFull()); }
    s.healthRuns = (s.healthRuns || 0) + 1;
    if (s.healthHeld) return answer(409, { ok: false, message: 'A site health check is already running. This click did nothing; the page updates when it finishes.' });
    return new Promise(r => setTimeout(() => r(answer(200, { ok: true, more: false, note: 'Checked 42 pages.' })), 300));
  }
  if (ep === 'ai/audit' && s.audit) {
    const A = s.au = s.au || { list: s.auditListAnswer || auditList({ audits: [] }), detail: null, runs: 0, created: null };
    const id = url.searchParams.get('id'), action = url.searchParams.get('action');
    if (req.method() === 'GET' && !id) return answer(200, A.list);
    if (req.method() === 'GET' && url.searchParams.get('md') === '1') return answer(200, { ok: true, markdown: MD, filename: 'ai-audit-sample.test-2026-10-21.md' });
    if (req.method() === 'GET') return A.detail && String(A.detail.id) === id ? answer(200, { ok: true, audit: A.detail }) : answer(404, { ok: false, message: 'That audit no longer exists.' });
    if (action === 'run') {
      A.runs++;
      const step = A.runs;
      // Each run is one batch: the first gets the audit to 40%, the second finishes it.
      return new Promise(r => setTimeout(() => {
        A.detail = step === 1 ? auditRunning(7, 40, 'Reading pages, 12 of 30') : auditDone(7);
        A.list = { ...A.list, audits: [{ ...auditList().audits[0], ...(step === 1 ? { status: 'running', progress: 40, step: 'Reading pages, 12 of 30', score: null, grade: null } : {}) }] };
        r(answer(200, { ok: true, more: step === 1, note: 'Batch.' }));
      }, 700));
    }
    A.created = req.postDataJSON();
    A.detail = { ...auditRunning(7, 0, 'Waiting to start'), status: 'queued' };
    return answer(201, { ok: true, audit: { ...auditList().audits[0], status: 'queued', progress: 0, step: 'Waiting to start', score: null, grade: null } });
  }
  return undefined;
}
const MD = '# AI audit: sample.test\n\nThis site. Audited 2026-10-21. Formula version 2.\n\n**Overall score: 71 of 100 (C)**\n\n## Pillars\n\n| Pillar | Score | Weight |\n| --- | --- | --- |\n| AI crawler access | 92 | 18 |\n';

export async function run(H) {
  await healthChecks(H);
  await auditChecks(H);
}

async function auditChecks({ open, ok, BASE, OUT, AXE }) {
  // Run an audit by keyboard, see its progress, open the report, then Copy and Download.
  {
    const s = { signedIn: true, audit: true };
    const init = () => { window.__copied = ''; try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.__copied = t; } }, configurable: true }); } catch (err) { /* left as is */ } };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/ai/audit', init });
    await page.waitForSelector('.pg-au-form');
    const form = await page.evaluate(() => ({ value: document.querySelector('#au-domain').value, picks: [...document.querySelectorAll('[data-au-pick]')].map(b => b.textContent.trim()), period: !document.querySelector('#period').hidden }));
    ok('audit: the domain field is prefilled with the site, and competitors are offered', form.value === 'sample.test' && form.picks.join() === 'This site,Rival Studio' && !form.period, JSON.stringify(form));
    await page.addScriptTag({ content: AXE });
    let v = await axeRun(page);
    ok('audit: axe on the form, light: 0 violations', v.length === 0, v.join('; '));
    await page.click('[data-au-pick="rival.example"]');
    ok('audit: picking a competitor fills its domain', await page.inputValue('#au-domain') === 'rival.example');
    await page.fill('#au-domain', 'sample.test');
    await page.focus('#au-domain');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /#\/ai\/audit\?id=7/.test(location.hash));
    ok('audit: Run audit posts the domain and opens the audit', s.au.created && s.au.created.domain === 'sample.test', JSON.stringify(s.au.created));
    await page.waitForSelector('.pg-au-bar[aria-valuenow="40"]', { timeout: 15000 });
    const prog = await page.locator('.pg-au-prog').innerText();
    ok('audit: progress shows while it runs, with the step', /Reading pages, 12 of 30\. 40% done\./.test(prog), prog);
    await page.waitForSelector('.pg-au-head .ring', { timeout: 15000 });
    ok('audit: the page drives the audit one batch at a time until it is done', s.au.runs === 2 && s.hits.filter(h => h === 'POST ai/audit?action=run').length === 2, `${s.au.runs} runs`);
    const rep = await page.evaluate(() => ({ text: document.querySelector('#content').textContent, scripts: document.querySelectorAll('#content script').length,
      cards: [...document.querySelectorAll('.pg-au .card .lab > span:first-child')].map(x => x.textContent.trim()) }));
    ok('audit: the report shows the score, pillars, top findings, AI visibility and pages', ['Pillars', 'Top findings', 'AI visibility', 'Pages'].every(t => rep.cards.includes(t)) && rep.text.includes('71'), rep.cards.join(', '));
    ok('audit: markup in a page title and an AI answer shows as text and runs nothing', rep.scripts === 0 && rep.text.includes('<script>alert("answer")</script>') && rep.text.includes('<script>alert("page")</script>'), `${rep.scripts} scripts`);
    // A transcript opens by keyboard.
    await page.focus('.pg-au-tr summary');
    await page.keyboard.press('Enter');
    ok('audit: a transcript opens by keyboard', await page.evaluate(() => document.querySelector('.pg-au-tr').open === true));
    await shot(page, path.join(OUT, 'ai-audit-report-1440.png'));
    await page.addScriptTag({ content: AXE });
    v = await axeRun(page);
    ok('audit: axe on the report, light: 0 violations', v.length === 0, v.join('; '));
    ok('audit: buttons, links and summaries are at least 24px', (await smallTargets(page)).length === 0, JSON.stringify(await smallTargets(page)));
    await page.click('[data-au-copy]');
    await page.waitForFunction(() => /Copied/.test(document.querySelector('.pg-au-actions .pg-au-msg').textContent));
    ok('audit: Copy report copies the Markdown report', await page.evaluate(() => window.__copied.startsWith('# AI audit: sample.test')));
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-au-dl]')]);
    const file = fs.readFileSync(await dl.path(), 'utf8');
    ok('audit: Download saves the report as a .md file', dl.suggestedFilename() === 'ai-audit-sample.test-2026-10-21.md' && file.includes('## Pillars'), dl.suggestedFilename());
    await page.click('[data-go="ai/audit?view=history"]');
    await page.waitForSelector('.pg-au-form');
    ok('audit: History opens the list, where the audit is listed', (await page.locator('.pg-au-open').allInnerTexts()).includes('sample.test'));
    await ctx.close();
  }
  // The report in dark, at 390 and 320, and the list on a phone.
  {
    const s = { signedIn: true, audit: true };
    s.au = { list: auditList(), detail: auditDone(7), runs: 9, created: null };
    const dk = await open(1440, 1000, s, { scheme: 'dark', url: BASE + '#/ai/audit?id=7' });
    await dk.page.waitForSelector('.pg-au-head .ring');
    await dk.page.addScriptTag({ content: AXE });
    const v = await axeRun(dk.page);
    ok('audit: axe on the report, dark: 0 violations', v.length === 0, v.join('; '));
    await dk.ctx.close();
    for (const w of [390, 320]) {
      const p = await open(w, 900, s, { url: BASE + '#/ai/audit?id=7' });
      await p.page.waitForSelector('.pg-au-head .ring');
      await p.page.evaluate(() => document.querySelectorAll('.pg-au details').forEach(d => { d.open = true; }));
      const m = await wide(p.page);
      ok(`audit: the report at ${w}px does not scroll sideways, with every transcript open`, m.doc <= m.vw, JSON.stringify(m));
      if (w === 390) await shot(p.page, path.join(OUT, 'ai-audit-report-390.png'));
      await p.page.evaluate(() => { location.hash = '#/ai/audit?view=history'; });
      await p.page.waitForSelector('.pg-au-form');
      const l = await wide(p.page);
      ok(`audit: the list at ${w}px does not scroll sideways`, l.doc <= l.vw, JSON.stringify(l));
      await p.ctx.close();
    }
  }
  // Locked without a site crawl route.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, audit: true, auditListAnswer: auditList({ configured: { firecrawl: false, monid: false }, audits: [] }) }, { url: BASE + '#/ai/audit' });
    await page.waitForSelector('.pg-au .locked');
    const t = await page.locator('.pg-au').innerText();
    ok('audit: without the key the page is locked and names MONID_API_KEY', t.includes('MONID_API_KEY') && !/firecrawl/i.test(t) && !(await page.locator('.pg-au-form').count()), t.slice(0, 200));
    await ctx.close();
  }
}

async function healthChecks({ open, ok, BASE, OUT, AXE }) {
  // The full page at 1440, with a title that came back from a crawl with markup in it.
  {
    const s = { signedIn: true, health: true };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + '#/content/health' });
    await page.waitForSelector('.pg-hl .tbl');
    const m = await page.evaluate(() => ({
      tiles: [...document.querySelectorAll('.pg-hl .tiles .card .lab')].map(x => x.textContent.trim()),
      scripts: document.querySelectorAll('#content script').length,
      text: document.querySelector('#content').innerText,
      period: !document.querySelector('#period').hidden
    }));
    ok('health: four tiles (open issues, high severity, pages crawled, mobile performance)', m.tiles.join() === 'Open issues,High severity,Pages crawled,Mobile performance', m.tiles.join());
    ok('health: a crawled title with <script> in it shows as text and runs nothing', m.scripts === 0 && m.text.includes('<script>alert("title")</script>'), `${m.scripts} scripts`);
    ok('health: high severity issues lead, with their impressions', /Hidden from search \(noindex\)[\s\S]*High[\s\S]*1,240/.test(m.text), m.text.slice(0, 300));
    ok('health: a failed PageSpeed call reads No answer, not a score', m.text.includes('No answer') && m.text.includes('PAGESPEED_API_KEY'));
    ok('health: no period control on a Content page', !m.period);
    await shot(page, path.join(OUT, 'site-health-1440.png'));
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('health: axe, light: 0 violations', v.length === 0, v.join('; '));
    // Run now, by keyboard: one POST, the button says it is checking, then the page reads its answer again.
    const before = s.healthGets;
    await page.focus('[data-hl-run]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-hl-run]').getAttribute('aria-disabled') === 'true');
    const status = await page.locator('.pg-hl-status').innerText();
    await page.waitForFunction(() => document.querySelector('[data-hl-run]') && document.querySelector('[data-hl-run]').getAttribute('aria-disabled') !== 'true');
    ok('health: Run now posts once, says it is checking, then reads the page again', s.healthRuns === 1 && /Checking the site/.test(status) && s.healthGets === before + 1 && s.hits.includes('POST content/health?action=run'), `${s.healthRuns} runs, ${s.healthGets - before} reads, "${status}"`);
    // A second click while the scheduled crawl holds the lease says so.
    s.healthHeld = true;
    await page.click('[data-hl-run]');
    await page.waitForFunction(() => /already running/.test(document.querySelector('.pg-hl-status').textContent));
    ok('health: Run now while a check holds the lease says it is already running', await page.locator('[data-hl-run]').getAttribute('aria-disabled') === null);
    ok('health: buttons and links are at least 24px', (await smallTargets(page)).length === 0, JSON.stringify(await smallTargets(page)));
    await ctx.close();
  }
  // Dark, and narrow screens.
  {
    const { ctx, page } = await open(1440, 1000, { signedIn: true, health: true }, { scheme: 'dark', url: BASE + '#/content/health' });
    await page.waitForSelector('.pg-hl .tbl');
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('health: axe, dark: 0 violations', v.length === 0, v.join('; '));
    await ctx.close();
  }
  for (const w of [390, 320]) {
    const { ctx, page } = await open(w, 800, { signedIn: true, health: true }, { url: BASE + '#/content/health' });
    await page.waitForSelector('.pg-hl .tbl');
    const m = await wide(page);
    ok(`health: at ${w}px no sideways scroll, with a very long URL in the table`, m.doc <= m.vw, JSON.stringify(m));
    await ctx.close();
  }
  // Locked without the key, and the empty state.
  {
    const { ctx, page } = await open(1440, 900, { signedIn: true, health: true, healthAnswer: { ...healthEmpty(), configured: false } }, { url: BASE + '#/content/health' });
    await page.waitForSelector('.pg-hl .locked');
    const t = await page.locator('.pg-hl').innerText();
    ok('health: without the key the page is locked and names MONID_API_KEY', t.includes('MONID_API_KEY') && !/firecrawl/i.test(t) && !(await page.locator('[data-hl-run]').count()), t.slice(0, 200));
    await ctx.close();
    const e = await open(1440, 900, { signedIn: true, health: true, healthAnswer: healthEmpty() }, { url: BASE + '#/content/health' });
    await e.page.waitForSelector('.pg-hl .tiles');
    const et = await e.page.locator('.pg-hl').innerText();
    ok('health: configured but never checked says so, with Run now', /Not checked yet/.test(et) && await e.page.locator('[data-hl-run]').count() === 1, et.slice(0, 200));
    await e.ctx.close();
  }
}
