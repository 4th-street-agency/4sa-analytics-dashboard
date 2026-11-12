// Optimize, A/B tests (#/optimize/ab and #/optimize/ab?id=; page-ab.js over /admin/api/ab). The mock answers only when
// the state carries ab, from fixtures/optimize.mjs. Covers the list, the New test sheet by keyboard (opens on Enter,
// closes on Escape, focus back), client checks and the server's field errors shown on their field, the split, the
// Start, Stop, Declare winner and Delete draft confirms and the writes they send, the results in words (chance to be best,
// lift with its range, the verdict, what to do now, never a p-value), the chart, the 503 state, axe in light and dark,
// and 390 px with no sideways scroll.
import path from 'node:path';
import { abList, abResultsDraft, abResultsRunning, abResultsWinner, testDraft, testWon } from '../fixtures/optimize.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
const axeRun = async page => { await page.waitForTimeout(450); return page.evaluate(async tags => (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), AXE_TAGS); };
const wide = page => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
const MIGRATE = 'A/B tests need the database migration. Run it (INSTALL.md step 3), then reload.';
const RUNNING = 'k3x9q2m1za', DRAFT = 'd7f2p0w4hc', WON = 'w0n5t8r2ab';

export function mock(ep, req, url, s, answer) {
  if (!s.ab || ep !== 'ab') return undefined;
  const m = req.method(), id = url.searchParams.get('id'), action = url.searchParams.get('action');
  if (m === 'GET') {
    if (s.abStatus) return answer(s.abStatus, { ok: false, message: MIGRATE });
    if (!id) return answer(200, abList(s.abEmpty ? 'empty' : 'full'));
    if (id === RUNNING) return answer(200, s.abWinner ? abResultsWinner() : abResultsRunning(s));
    if (id === DRAFT) return answer(200, abResultsDraft());
    if (id === WON) return answer(200, { ...abResultsWinner(), test: testWon() });
    return answer(404, { ok: false, message: 'There is no test with that id.' });
  }
  let body = null; try { body = req.postDataJSON(); } catch (err) { /* no body */ }
  (s.abWrites = s.abWrites || []).push({ method: m, id, action, body });
  if (m === 'POST' && !id) {
    if (body && body.name === 'Field error') return answer(400, { ok: false, message: 'Variant B must be a different page from the original.', field: 'variants.1.path' });
    if (body && body.name === 'Busy page') return answer(409, { ok: false, message: 'Another test is already running on /pricing. Stop it first.', field: 'controlPath' });
    return answer(201, { ok: true, test: { ...testDraft(), name: body && body.name } });
  }
  if (m === 'POST' && action) return answer(200, { ok: true });
  if (m === 'DELETE') return answer(200, { ok: true });
  return answer(405, { ok: false, message: 'Use GET, POST or DELETE.' });
}

const dialog = page => page.locator('.fx-host.fx-open .fx').last();
const active = page => page.evaluate(() => { const a = document.activeElement; return a ? (a.id || a.getAttribute('aria-label') || a.textContent.trim()) : ''; });
const openSheet = async page => { await page.waitForSelector('.fx-host.fx-open .fx'); await page.waitForTimeout(80); };
const closed = page => page.waitForFunction(() => !document.querySelector('.fx-host:not(.fx-closing)'));

export async function run({ open, ok, BASE, OUT, AXE }) {
  const go = (page, hash) => page.evaluate(h => { location.hash = h; }, hash);

  // The list at 1440, and the New test sheet by keyboard.
  {
    const s = { signedIn: true, ab: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/optimize/ab' });
    await page.waitForSelector('.pg-ab-list tbody tr');
    const m = await page.evaluate(() => ({ title: document.querySelector('#title').textContent, period: !document.querySelector('#period').hidden, fresh: !document.querySelector('#fresh').hidden,
      rows: [...document.querySelectorAll('.pg-ab-list tbody tr')].map(r => r.innerText.replace(/\s+/g, ' ').trim()), text: document.querySelector('#content').innerText }));
    ok('ab: the list shows name, page, a status chip and the leading variant with its chance to be best',
      m.title === 'A/B tests' && m.rows.length === 3 && /Pricing headline \/pricing Running Variant B, 87% likely best/.test(m.rows[0]) && /Contact form length \/contact Draft Not started/.test(m.rows[1]) && /Home hero photo \/ Winner picked Variant B won/.test(m.rows[2]),
      m.rows.join(' | '));
    ok('ab: no period control and no freshness line (tests count from their own start)', !m.period && !m.fresh);
    ok('ab: the list says how many run of the most at once, and that variant pages are noindex with a canonical', /1 of 5 running/.test(m.text) && /noindex, with a canonical link to the original page/.test(m.text), m.text.slice(0, 400));
    ok('ab: never a p-value', !/p-value|p value|p =|significan/i.test(m.text), '');
    await page.screenshot({ path: path.join(OUT, 'ab-list-1440.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('ab: list axe, light: 0 violations', v.length === 0, v.join('; '));

    // New test opens on Enter, focus on Name; Escape closes it and focus goes back to New test.
    await page.locator('[data-ab-new]').focus();
    await page.keyboard.press('Enter');
    await openSheet(page);
    const d = dialog(page);
    ok('ab: New test opens by keyboard with focus on Name', (await d.locator('h2').innerText()) === 'New test' && /-name$/.test(await active(page)), await active(page));
    await page.keyboard.press('Escape');
    await closed(page);
    ok('ab: Escape closes the sheet and focus goes back to New test', /New test/.test(await active(page)), await active(page));

    // Client checks, then the split, then the server's field error on its field.
    await page.keyboard.press('Enter');
    await openSheet(page);
    await d.locator('[data-save]').click();
    const nameField = d.getByLabel('Name');
    ok('ab: saving with no name says so and marks the field', (await d.locator('.fx-foot .err').innerText()) === 'Give the test a name.' && await nameField.getAttribute('aria-invalid') === 'true');
    await nameField.fill('Field error');
    await d.getByLabel('Original page').fill('pricing');
    await d.locator('[data-save]').click();
    ok('ab: a path without its slash is caught before saving', /starts with one \//.test(await d.locator('.fx-foot .err').innerText()) && await d.getByLabel('Original page').getAttribute('aria-invalid') === 'true', await d.locator('.fx-foot .err').innerText());
    await d.getByLabel('Original page').fill('/pricing');
    await d.getByLabel('Variant B page').fill('/pricing-b');
    const split2 = await d.locator('[data-w]').evaluateAll(xs => xs.slice(0, 2).map(x => x.value).join('/'));
    await d.getByLabel('Variant C page (optional)').fill('/pricing-c');
    const split3 = await d.locator('[data-w]').evaluateAll(xs => xs.map(x => x.value).join('/'));
    await d.getByLabel('Variant C page (optional)').fill('');
    ok('ab: the split defaults to 50/50, and to 34/33/33 with a third page', split2 === '50/50' && split3 === '34/33/33', `${split2} then ${split3}`);
    await d.getByLabel('Original', { exact: true }).fill('60');
    ok('ab: with two pages, changing one share sets the other', (await d.getByLabel('Variant B', { exact: true }).inputValue()) === '40');
    await d.getByLabel('Original', { exact: true }).fill('50');
    await d.locator('[data-save]').click();
    await page.waitForFunction(() => /different page/.test(document.querySelector('.fx-host.fx-open .fx-foot .err').textContent));
    const bField = d.getByLabel('Variant B page');
    ok('ab: the server\'s field error shows on its field, with focus there', await bField.getAttribute('aria-invalid') === 'true' && /-b$/.test(await active(page)), await active(page));
    const sent = (s.abWrites || []).find(w => w.method === 'POST' && !w.id);
    ok('ab: New test sends name, controlPath and the variants with their weights',
      !!sent && sent.body.controlPath === '/pricing' && sent.body.variants.length === 2 && sent.body.variants[0].key === 'a' && sent.body.variants[0].path === '/pricing' && sent.body.variants[1].path === '/pricing-b' && sent.body.variants[0].weight + sent.body.variants[1].weight === 100,
      JSON.stringify(sent && sent.body));
    const ev = await axeRun(page);
    ok('ab: New test sheet axe, light: 0 violations', ev.length === 0, ev.join('; '));
    await nameField.fill('Hero copy');
    await d.locator('[data-save]').click();
    await page.waitForFunction(id => location.hash.includes('id=' + id), DRAFT);
    await page.waitForSelector('[data-ab-start]');
    ok('ab: a saved draft opens on its own page, with a message', /Draft saved/.test(await page.locator('.pg-ab-flash').innerText()));
    await ctx.close();
  }

  // A running test: results in words, the chart, Stop and Declare winner behind confirms.
  {
    const s = { signedIn: true, ab: true };
    const { ctx, page } = await open(1440, 1000, s, { url: BASE + `#/optimize/ab?id=${RUNNING}` });
    await page.waitForSelector('.pg-ab-verdict');
    const t = await page.locator('#content').innerText();
    ok('ab: per variant, visitors, leads and conversion rate', /Original\s*\/pricing\s*415\s*21\s*5\.1%/.test(t) && /Variant B\s*\/pricing-b\s*61\s*5\s*8\.2%/.test(t), t.slice(0, 600));
    ok('ab: chance to be best as a percent', /Chance to be best/.test(t) && /87%/.test(t) && /13%/.test(t), '');
    ok('ab: lift against the original with its 90% range, in words', t.includes('+62%, likely between -21% and +158%') && /Baseline/.test(t), '');
    ok('ab: the verdict in plain words', t.includes('Keep running: Variant B needs 39 more visitors; 2 more days; No variant is 95% likely to be best yet.') && !/not being split/.test(t), t.slice(0, 300));
    ok('ab: never a p-value, and the noindex note', !/p-value|p value|p =|significan/i.test(t) && /noindex, with a canonical link/.test(t), '');
    const chart = await page.evaluate(() => ({ lines: document.querySelectorAll('.ab-pa polyline').length, ends: [...document.querySelectorAll('.ab-end')].map(x => x.textContent), label: document.querySelector('.ab-plot').getAttribute('aria-label') }));
    ok('ab: a daily cumulative conversion chart, one line per variant', chart.lines === 2 && chart.ends.length === 2 && /Conversion rate from the start of the test to each day/.test(chart.label), JSON.stringify(chart).slice(0, 300));
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, 'ab-results-1440.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('ab: results axe, light: 0 violations', v.length === 0, v.join('; '));

    // Stop: the confirm, Escape leaves it, then Stop test sends the write.
    await page.locator('[data-ab-stop]').click();
    await openSheet(page);
    ok('ab: Stop asks first', (await dialog(page).locator('h2').innerText()) === 'Stop this test?');
    await page.keyboard.press('Escape');
    await closed(page);
    ok('ab: Escape on the confirm sends nothing, focus back on Stop', !(s.abWrites || []).length && /Stop test/.test(await active(page)), await active(page));
    await page.locator('[data-ab-stop]').click();
    await openSheet(page);
    await dialog(page).locator('[data-save]').click();
    await page.waitForSelector('.pg-ab-flash');
    ok('ab: Stop test sends action=stop and says so', s.abWrites.some(w => w.method === 'POST' && w.id === RUNNING && w.action === 'stop') && /stopped/.test(await page.locator('.pg-ab-flash').innerText()), JSON.stringify(s.abWrites));

    // Declare winner: a confirm with the leader picked, sends { key }.
    await page.locator('[data-ab-winner]').click();
    await openSheet(page);
    const d = dialog(page);
    ok('ab: Declare winner asks first, with the likely winner picked', (await d.locator('h2').innerText()) === 'Declare a winner?' && (await d.locator('input[name="ab-win"]:checked').getAttribute('value')) === 'b');
    const wv = await axeRun(page);
    ok('ab: Declare winner confirm axe, light: 0 violations', wv.length === 0, wv.join('; '));
    await d.locator('[data-save]').click();
    await page.waitForFunction(() => /marked as the winner/.test((document.querySelector('.pg-ab-flash') || {}).textContent || ''));
    ok('ab: Declare winner sends action=winner with the key', s.abWrites.some(w => w.action === 'winner' && w.body && w.body.key === 'b'), JSON.stringify(s.abWrites));
    await ctx.close();
  }

  // Visitors not split: middleware.ts is not matching the page. The warning names the page and the matcher line.
  {
    const s = { signedIn: true, ab: true, abSplitBad: true };
    const { ctx, page } = await open(390, 900, s, { url: BASE + `#/optimize/ab?id=${RUNNING}` });
    await page.waitForSelector('.pg-ab-warn');
    const w = await page.locator('.pg-ab-warn').innerText();
    ok('ab: a running test that is not splitting says so, with the count and the matcher to deploy',
      /Visitors to \/pricing are not being split\./.test(w) && /41 visitors saw it/.test(w) && w.includes("matcher: ['/pricing', '/pricing/']"), w);
    const fit = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    ok('ab: the warning fits at 390px', fit);
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('ab: not-splitting warning axe: 0 violations', v.length === 0, v.join('; '));
    await page.screenshot({ path: path.join(OUT, 'ab-not-split-390.png') });
    await ctx.close();
  }

  // A clear winner: the verdict and what to do now. Dark mode: axe and a screenshot.
  {
    const s = { signedIn: true, ab: true, abWinner: true };
    const { ctx, page } = await open(1440, 1000, s, { scheme: 'dark', url: BASE + `#/optimize/ab?id=${RUNNING}` });
    await page.waitForSelector('.pg-ab-verdict');
    const t = await page.locator('.pg-ab-verdict').innerText();
    ok('ab: a winner is named in plain words, with what to do now',
      /Variant B is the winner: 98% likely to be best\./.test(t) && t.includes('What to do now: make the winning page the control in your site\'s code and remove middleware.ts in the same deploy, then declare the winner here.'), t);
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, 'ab-results-1440-dark.png') });
    await page.addScriptTag({ content: AXE });
    const v = await axeRun(page);
    ok('ab: results axe, dark: 0 violations', v.length === 0, v.join('; '));
    await go(page, '#/optimize/ab'); await page.waitForSelector('.pg-ab-list tbody tr');
    const v2 = await axeRun(page);
    ok('ab: list axe, dark: 0 violations', v2.length === 0, v2.join('; '));
    await page.locator('[data-ab-new]').click(); await openSheet(page);
    const v3 = await axeRun(page);
    ok('ab: New test sheet axe, dark: 0 violations', v3.length === 0, v3.join('; '));
    await ctx.close();
  }

  // A draft: Start and Delete draft, each behind a confirm.
  {
    const s = { signedIn: true, ab: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + `#/optimize/ab?id=${DRAFT}` });
    await page.waitForSelector('[data-ab-start]');
    const su = await page.locator('.pg-ab-setup').innerText();
    ok('ab: a draft lists the site setup before Start, with the exact matcher line', /Before you start/.test(su) && su.includes("matcher: ['/contact', '/contact/']") && /noindex/.test(su), su);
    ok('ab: a draft offers Start and Delete draft, not Stop or Declare winner', await page.locator('[data-ab-delete]').count() === 1 && await page.locator('[data-ab-stop], [data-ab-winner]').count() === 0);
    await page.locator('[data-ab-start]').click(); await openSheet(page);
    const st = await dialog(page).innerText();
    ok('ab: Start asks first and names the pages', /Start this test\?/.test(st) && /\/contact-short/.test(st) && /canonical link/.test(st), st);
    await dialog(page).locator('[data-save]').click();
    await page.waitForSelector('.pg-ab-flash');
    ok('ab: Start test sends action=start', s.abWrites.some(w => w.id === DRAFT && w.action === 'start'), JSON.stringify(s.abWrites));
    await page.locator('[data-ab-delete]').click(); await openSheet(page);
    ok('ab: Delete draft asks first', (await dialog(page).locator('h2').innerText()) === 'Delete this draft?');
    await dialog(page).locator('[data-save]').click();
    await page.waitForFunction(() => /#\/optimize\/ab(\?|$)/.test(location.hash) && !/id=/.test(location.hash));
    await page.waitForSelector('.pg-ab-list');
    ok('ab: Delete draft sends DELETE and goes back to the list', s.abWrites.some(w => w.method === 'DELETE' && w.id === DRAFT) && /Deleted the draft/.test(await page.locator('.pg-ab-flash').innerText()), JSON.stringify(s.abWrites));
    await ctx.close();
  }

  // 390 px: list, results and the sheet, no sideways scroll.
  {
    const s = { signedIn: true, ab: true };
    const { ctx, page } = await open(390, 844, s, { url: BASE + '#/optimize/ab' });
    await page.waitForSelector('.pg-ab-list tbody tr');
    const a = await wide(page);
    await page.locator('[data-ab-new]').click(); await openSheet(page);
    const sh = await page.evaluate(() => { const r = document.querySelector('.fx-host.fx-open .fx').getBoundingClientRect(); return { l: r.left, r: r.right, vw: innerWidth }; });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'ab-new-390.png') });
    await page.keyboard.press('Escape'); await closed(page);
    await go(page, `#/optimize/ab?id=${RUNNING}`); await page.waitForSelector('.pg-ab-verdict');
    const b = await wide(page);
    await page.screenshot({ path: path.join(OUT, 'ab-results-390.png'), fullPage: true });
    ok('ab: 390 px wide, no sideways scroll on the list or results, and the sheet fits', a.doc <= a.vw && b.doc <= b.vw && sh.l >= 0 && sh.r <= sh.vw, JSON.stringify({ a, b, sh }));
    await ctx.close();
  }

  // Before the migration, and an empty list.
  {
    const s = { signedIn: true, ab: true, abStatus: 503 };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/optimize/ab' });
    await page.waitForSelector('.pg-ab .locked');
    const t = await page.locator('#content').innerText();
    ok('ab: before the migration, the page says it needs a database update', /A\/B tests need a database update/.test(t) && /INSTALL\.md step 3/.test(t), t);
    await ctx.close();
  }
  {
    const s = { signedIn: true, ab: true, abEmpty: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/optimize/ab' });
    await page.waitForSelector('.pg-ab-empty');
    const t = await page.locator('#content').innerText();
    ok('ab: no tests yet is a plain empty state with New test', /No tests yet/.test(t) && await page.locator('[data-ab-new]').count() === 1, t);
    await ctx.close();
  }
}
